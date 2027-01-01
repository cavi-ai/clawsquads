import type { WorkboardPort } from "../host/host-port.js";
import { listWorkflows, type SquadManifest } from "../manifest/squad-manifest.js";
import { failureText } from "../values.js";
import { readDirectRunCheckpoints } from "./direct/direct-state.js";
import { langGraphCheckpointPath, langGraphRevision, loadLangGraphCheckpoint } from "./adapters/langgraph-checkpoints.js";
import { isDirectWorkflowCard, workflowHandoffLink } from "./workflow-card-link.js";
import { workflowContextChanged } from "./workflow-revision.js";
import {
  isActiveEngineCard,
  latestWorkflowCards,
  openLobsterRunConflict,
  recordedWorkflowRevision,
  workflowRevision,
  WORKFLOW_DONE_STATUSES,
  type WorkflowBoardCard,
} from "./workflow-run.js";

export class WorkflowEditError extends Error {}

export type WorkflowEditConflict = { workflow: string; step: string; run: number | string };

/** Workflows present in `current` whose revision changes or which are removed in `next`. */
export function changedWorkflowRevisions(current: SquadManifest, next: SquadManifest): Map<string, string | undefined> {
  const changes = new Map<string, string | undefined>();
  const nextWorkflows = listWorkflows(next);
  for (const workflow of listWorkflows(current)) {
    const replacement = nextWorkflows.find((candidate) => candidate.id === workflow.id);
    if (!replacement || workflowContextChanged(current, next, workflow, replacement)) {
      changes.set(workflow.id, undefined);
    } else {
      const target = workflowRevision(replacement);
      if (workflowRevision(workflow) !== target) changes.set(workflow.id, target);
    }
  }
  return changes;
}

const blocksLangGraph = (current: SquadManifest, next: SquadManifest): boolean =>
  current.modelRouting !== "local-only" && next.modelRouting === "local-only";

/** Sorted run locks needed before checking and writing a manifest edit. */
export function changedWorkflowIds(current: SquadManifest, next: SquadManifest): string[] {
  // LangGraph can run as an explicit engine override on any workflow.
  if (blocksLangGraph(current, next)) return listWorkflows(current).map(({ id }) => id).sort();
  return [...changedWorkflowRevisions(current, next).keys()].sort();
}

const isDoneCard = (status: unknown): boolean => typeof status === "string" && WORKFLOW_DONE_STATUSES.includes(status);

/**
 * Check every unfinished run across Workboard cards, Direct mirror cards, Lobster handoff cards,
 * and partially-carded Workboard runs (where earlier steps are done and later steps have no card yet).
 * A restore to the revision already on the board is a valid way to recover.
 */
export function conflictingWorkflow(
  squadId: string,
  changes: Map<string, string | undefined>,
  cards: readonly WorkflowBoardCard[],
  previous?: Pick<SquadManifest, "workflows" | "ephemerals">,
): WorkflowEditConflict | undefined {
  for (const card of cards) {
    if ((card.metadata as { archivedAt?: unknown } | undefined)?.archivedAt !== undefined) continue;
    if (isDoneCard(card.status)) continue;
    const link = workflowHandoffLink(card);
    if (!link || link.squadId !== squadId || !changes.has(link.workflowId)) continue;
    // Direct mirror and Lobster handoff cards stay blocked after terminal failure/cancellation;
    // ignore non-held blocked cards and rely on Direct/Lobster checkpoint checks for active runs.
    const externalEngine = !("run" in link) || isDirectWorkflowCard(card, link);
    if (externalEngine && !isActiveEngineCard(card)) continue;
    const target = changes.get(link.workflowId);
    if (!target || recordedWorkflowRevision([card]) !== target) {
      return { workflow: link.workflowId, step: link.stepId, run: "run" in link ? link.run : link.runKey };
    }
  }
  if (!previous) return undefined;
  const ephemerals = new Set((previous.ephemerals ?? []).map((entry) => entry.id));
  const newestAll = latestWorkflowCards(squadId, cards);
  const newestWorkboard = latestWorkflowCards(squadId, cards, "workboard");
  for (const workflow of previous.workflows ?? []) {
    if (!changes.has(workflow.id)) continue;
    const latest = newestWorkboard.get(workflow.id);
    if (!latest) continue;
    const newest = newestAll.get(workflow.id);
    if (newest && newest.run > latest.run) continue;
    const states = [...latest.cards.values()];
    if (states.every((card) => card.archived) || states.some((card) => card.archived && !isDoneCard(card.status))) continue;
    const recorded = recordedWorkflowRevision(states);
    if (recorded !== workflowRevision(workflow)) continue;
    const target = changes.get(workflow.id);
    if (target && recorded === target) continue;
    const missing = workflow.steps.find((step) => !ephemerals.has(step.runner) && !latest.cards.has(step.id));
    if (missing) return { workflow: workflow.id, step: missing.id, run: latest.run };
  }
  return undefined;
}

/** Check that manifest edits keep active runs and decisions reachable. */
export async function guardWorkflowEdit(
  current: SquadManifest,
  next: SquadManifest,
  workboard?: Pick<WorkboardPort, "listCards">,
  options?: { directStateDir?: string; lobsterStateDir?: string; langGraphStateDir?: string; now?: number },
): Promise<void> {
  const changes = changedWorkflowRevisions(current, next);
  const blockLangGraph = blocksLangGraph(current, next);
  if (changes.size) {
    const checkpoints = await readDirectRunCheckpoints(current, options?.directStateDir, options?.now);
    for (const [workflowId, error] of checkpoints.unverified) {
      if (changes.has(workflowId)) throw new WorkflowEditError(error);
    }
    for (const active of checkpoints.active) {
      if (!changes.has(active.workflowId)) continue;
      const target = changes.get(active.workflowId);
      if (target && active.revision === target) continue;
      throw new WorkflowEditError(
        `Finish or cancel the active Direct run ${active.runId} of ${active.workflowId} (${active.status}) before changing this workflow.`,
      );
    }
  }
  const checkpointIds = blockLangGraph ? listWorkflows(current).map(({ id }) => id) : changes.keys();
  for (const workflowId of checkpointIds) {
    const target = changes.get(workflowId);
    if (changes.has(workflowId)) {
      const lobsterConflict = await openLobsterRunConflict(options?.lobsterStateDir, current.id, workflowId, target);
      if (lobsterConflict) throw new WorkflowEditError(lobsterConflict);
    }
    const file = langGraphCheckpointPath(current.id, workflowId, options?.langGraphStateDir);
    const saved = await loadLangGraphCheckpoint(file);
    if (!saved || saved.closed) continue;
    const replacement = listWorkflows(next).find((entry) => entry.id === workflowId);
    if (!blockLangGraph && target && replacement && saved.revision === langGraphRevision(next, replacement)) continue;
    throw new WorkflowEditError(`Resolve the pending LangGraph run of ${workflowId} before changing this workflow.`);
  }
  if (!changes.size) return;
  const board = await workboard?.listCards(current.id, { snapshot: true, includeArchived: true });
  if (!board?.ok) throw new WorkflowEditError("Cannot verify active workflow runs. " + (board ? failureText(board) : "Workboard unavailable."));
  const conflict = conflictingWorkflow(current.id, changes, board.value, current);
  if (conflict) {
    throw new WorkflowEditError(`Finish or archive the remaining cards of ${conflict.workflow} run ${conflict.run} before changing this workflow.`);
  }
}
