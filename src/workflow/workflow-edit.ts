import type { WorkboardPort } from "../host/host-port.js";
import { listWorkflows, type SquadManifest } from "../manifest/squad-manifest.js";
import { failureText } from "../values.js";
import { recordedWorkflowRevision, workflowCardLinks, workflowRevision, WORKFLOW_DONE_STATUSES, type WorkflowBoardCard } from "./workflow-run.js";

export class WorkflowEditError extends Error {}

/** Check every unfinished run, including an older run reopened from review. A
 * restore to the revision already on the board is a valid way to recover. */
export function conflictingWorkflow(squadId: string, changes: Map<string, string | undefined>, cards: readonly WorkflowBoardCard[]) {
  const links = workflowCardLinks(squadId, cards);
  for (const card of cards) {
    const link = typeof card.id === "string" ? links.get(card.id) : undefined;
    if (!link || !changes.has(link.workflow) || (card.metadata as { archivedAt?: number })?.archivedAt !== undefined ||
        (typeof card.status === "string" && WORKFLOW_DONE_STATUSES.includes(card.status))) continue;
    const target = changes.get(link.workflow);
    if (!target || recordedWorkflowRevision([card]) !== target) return link;
  }
  return undefined;
}

/** Only replacing or removing a saved workflow needs a live board read. */
export async function guardWorkflowEdit(current: SquadManifest, next: SquadManifest, workboard?: Pick<WorkboardPort, "listCards">) {
  const changes = new Map<string, string | undefined>();
  for (const workflow of listWorkflows(current)) {
    const replacement = listWorkflows(next).find(candidate => candidate.id === workflow.id);
    const target = replacement && workflowRevision(replacement);
    if (!target || workflowRevision(workflow) !== target) changes.set(workflow.id, target);
  }
  if (!changes.size) return;
  const board = await workboard?.listCards(current.id);
  if (!board?.ok) throw new WorkflowEditError("Cannot verify active workflow runs. " + (board ? failureText(board) : "Workboard unavailable."));
  const conflict = conflictingWorkflow(current.id, changes, board.value);
  if (conflict) {
    throw new WorkflowEditError(`Finish or archive the remaining cards of ${conflict.workflow} run ${conflict.run} before changing this workflow.`);
  }
}
