// Workflow step keys, run numbers, the approval gate and the step card, shared by the tab,
// squad_assign, the tool-call gate and the Lobster export.
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { resolveStateDir } from "../../api.js";
import { workboardPort, type WorkboardPort } from "../host/host-port.js";
import { usesOpenShellHandoff } from "../host/host-sandbox.js";
import type { TaskLink } from "../ledger/quality.js";
import type { LedgerWorkflowApproval } from "../ledger/store.js";
import { manifestReadDigest } from "../manifest/squad-manifest-file.js";
import { withWriteLock } from "../memory/fact-file.js";
import { listProjects, listWorkflows, type SquadManifest, type SquadWorkflow, type SquadWorkflowStep } from "../manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";
import { executionOwnerExited } from "../runners/execution-owner.js";
import type { GatewayRpcCaller } from "../runners/gateway-rpc.js";
import { formatStepCardNotes, type HandoffInstructionMode } from "../squad/squad-workflow.js";
import { referenceArtifacts, textArtifacts, transferNames } from "./artifact-names.js";
import { lobsterCheckpointError, parseLobsterCheckpoint } from "./lobster/lobster-checkpoint.js";
import { workflowDirForAgent } from "./workflow-dirs.js";
import { workboardDependencyErrors } from "../tab-rules/workflow-waves.js";
import { resolveBoardAdapterId } from "../workboard/adapters/index.js";
import { buildSquadCardSpec, type BuildSquadCardSpecResult, type SquadCardSpec } from "../workboard/card-spec.js";
import { asRecord, fail, type Failure } from "../values.js";
import { isDirectWorkflowCard, parseWorkflowCardKey, workflowCardKey, workflowHandoffLink, workflowLinkOfCard, type WorkflowBoardCard } from "./workflow-card-link.js";
import type { DirectActiveRun } from "./direct/direct-state.js";
import { recordedWorkflowRevision, staleWorkflowCard, workflowRevision, WORKFLOW_REVISION_PREFIX } from "./workflow-revision.js";

export { parseWorkflowCardKey, workflowCardKey, type WorkflowBoardCard } from "./workflow-card-link.js";
export { recordedWorkflowRevision, staleWorkflowCard, workflowRevision } from "./workflow-revision.js";

export const WORKFLOW_DONE_STATUSES = ["done"];

/** Marks a step's card that Workboard holds until the step's approval is recorded. */
export const WORKFLOW_APPROVAL_LABEL = "clawsquads:awaiting-approval";

export function workflowCardLabels(workflow: SquadWorkflow, stepId: string, held: boolean): string[] {
  return [workflowStepLabel(workflow.id, stepId), WORKFLOW_REVISION_PREFIX + workflowRevision(workflow), ...(held ? [WORKFLOW_APPROVAL_LABEL] : [])];
}

export function hasWorkflowApprovalLabel(card: { labels?: unknown }): boolean {
  return Array.isArray(card.labels) && card.labels.includes(WORKFLOW_APPROVAL_LABEL);
}

export function isWorkflowApprovalHeld(card: { status?: unknown; labels?: unknown }): boolean {
  return (card.status === "blocked" || card.status === "scheduled" || card.status === "triage" || isQueuedStatus(card.status)) &&
    hasWorkflowApprovalLabel(card);
}

/** A card Workboard can still start: not begun and not blocked. */
export const isQueuedStatus = (status: unknown): boolean => status === "todo" || status === "ready" || status === "backlog";

/** True when a Direct mirror or Lobster handoff card represents an active (non-terminal) step. */
export function isActiveEngineCard(card: WorkflowBoardCard): boolean {
  return card.status === "running" || isWorkflowApprovalHeld(card) || isQueuedStatus(card.status) ||
    card.status === "triage" || card.status === "review";
}

/** Workboard accepts unfinished parents on scheduled cards and keeps them held without a dispatch time. */
export function workflowHoldStatus(parents: readonly string[], doneCardIds: ReadonlySet<string>): NonNullable<SquadCardSpec["status"]> {
  return parents.every((id) => doneCardIds.has(id)) ? "blocked" : "scheduled";
}

// Workboard rejects labels over 40 characters and two ids can reach 96, so the label is a truncated
// "workflowId:stepId" plus a hash of the full pair.
const STEP_LABEL_MAX_LENGTH = 40;
const STEP_LABEL_PREFIX = "clawsquads:s:";
const STEP_LABEL_HASH_LENGTH = 10;
const STEP_LABEL_READABLE_BUDGET = STEP_LABEL_MAX_LENGTH - STEP_LABEL_PREFIX.length - 1 - STEP_LABEL_HASH_LENGTH;

/** The label a workflow step's card carries, so it is greppable on the board. */
export function workflowStepLabel(workflowId: string, stepId: string): string {
  const pair = `${workflowId}:${stepId}`;
  const hash = createHash("sha256").update(pair).digest("hex").slice(0, STEP_LABEL_HASH_LENGTH);
  return `${STEP_LABEL_PREFIX}${pair.slice(0, STEP_LABEL_READABLE_BUDGET)}-${hash}`;
}

/** A step's identity on the wire to the tab; never a card key. */
export function workflowStepKey(squadId: string, workflowId: string, stepId: string): string {
  return `clawsquads:${squadId}:${workflowId}:${stepId}`;
}

/** Serialize allocation across the Gateway and CLI, including when they select different engines. */
export function withWorkflowRunLock<T>(squadId: string, workflowId: string, run: () => Promise<T>): Promise<T> {
  return withWriteLock(workflowRunPath(squadId, workflowId), run);
}

export function workflowRunPath(squadId: string, workflowId: string): string {
  return path.join(resolveStateDir(), "clawsquads", "workflow-runs", squadId, workflowId);
}

/** A saved workflow can have runs on a board even when the selected engine does not mirror to it. */
export function requiresWorkflowBoardCheck(manifest: SquadManifest, workflow: SquadWorkflow, manifestPath?: string, board?: WorkboardPort): boolean {
  return (!!board || Boolean(manifestPath && manifestReadDigest(manifest))) &&
    listWorkflows(manifest).some((entry) => entry.id === workflow.id);
}

/** The squad board's cards, archived ones included: every page through the gateway call when one is given, else one CLI run. */
export async function readBoardCards(
  run: ClawCommandRunner,
  squadId: string,
  callGateway?: GatewayRpcCaller,
  options?: { share?: boolean; includeArchived?: boolean; board?: WorkboardPort },
): Promise<{ ok: true; cards: WorkflowBoardCard[] } | Failure> {
  const listed = await (options?.board ?? workboardPort(run, callGateway)).listCards(squadId, options);
  return listed.ok ? { ok: true, cards: listed.value } : fail(...listed.errors);
}

/** `awaitingApproval`: the card carries an approval hold. A queued hold is restored before dispatch. */
export type WorkflowStepCard = {
  id: string; createdAt?: number; completedAt?: number; updatedAt?: number;
  status: unknown; archived: boolean; labels: string[]; awaitingApproval: boolean; direct?: true;
};
type WorkflowCards = { run: number; cards: Map<string, WorkflowStepCard> };
export type WorkflowRunState = { run: number; cards: Map<string, WorkflowStepCard>; doneCardIds: Set<string>; stale?: string };

/** Selects each workflow's newest run, optionally limiting the result to Workboard cards. */
export function latestWorkflowCards(squadId: string, cards: readonly WorkflowBoardCard[], engine?: "workboard"): Map<string, WorkflowCards> {
  const workflows = new Map<string, WorkflowCards>();
  for (const card of cards) {
    const metadata = card.metadata as { archivedAt?: unknown } | undefined;
    if (typeof card.id !== "string") continue;
    const parsed = workflowLinkOfCard(card);
    if (!parsed || parsed.squadId !== squadId) continue;
    const direct = isDirectWorkflowCard(card, parsed);
    if (engine === "workboard" && direct) continue;
    let latest = workflows.get(parsed.workflowId);
    if (latest && parsed.run < latest.run) continue;
    if (!latest || parsed.run > latest.run) {
      latest = { run: parsed.run, cards: new Map() };
      workflows.set(parsed.workflowId, latest);
    }
    const labels = Array.isArray(card.labels) ? card.labels.filter((label): label is string => typeof label === "string") : [];
    const awaitingApproval = isWorkflowApprovalHeld(card);
    latest.cards.set(parsed.stepId, {
      id: card.id,
      ...(typeof card.createdAt === "number" ? { createdAt: card.createdAt } : {}),
      ...(typeof card.completedAt === "number" ? { completedAt: card.completedAt } : {}),
      ...(typeof card.updatedAt === "number" && Number.isSafeInteger(card.updatedAt) ? { updatedAt: card.updatedAt } : {}),
      status: card.status,
      archived: metadata?.archivedAt !== undefined,
      labels,
      awaitingApproval,
      ...(direct ? { direct: true as const } : {}),
    });
  }
  return workflows;
}

/** The workflow, run and step of every workflow step card on the squad's board, by card id. */
export function workflowCardLinks(squadId: string, cards: readonly WorkflowBoardCard[]): Map<string, TaskLink> {
  const links = new Map<string, TaskLink>();
  for (const card of cards) {
    const metadata = card.metadata as { automation?: { idempotencyKey?: unknown } } | undefined;
    const idempotencyKey = metadata?.automation?.idempotencyKey;
    if (typeof card.id !== "string" || typeof idempotencyKey !== "string") continue;
    const parsed = parseWorkflowCardKey(idempotencyKey);
    if (!parsed || parsed.squadId !== squadId) continue;
    links.set(card.id, { workflow: parsed.workflowId, run: parsed.run, step: parsed.stepId });
  }
  return links;
}

function ephemeralStepIds(manifest: SquadManifest, workflow: SquadWorkflow): Set<string> {
  const ephemerals = new Set(manifest.ephemerals.map((ephemeral) => ephemeral.id));
  return new Set(workflow.steps.filter((step) => ephemerals.has(step.runner)).map((step) => step.id));
}

const isDone = (card: WorkflowStepCard): boolean => typeof card.status === "string" && WORKFLOW_DONE_STATUSES.includes(card.status);
function currentRun(latest: WorkflowCards, workflow: SquadWorkflow): WorkflowRunState {
  const cards = [...latest.cards.values()];
  const state: WorkflowRunState = { ...latest, doneCardIds: new Set(cards.filter(isDone).map((card) => card.id)) };
  if (recordedWorkflowRevision(cards) !== workflowRevision(workflow)) {
    state.stale = `Run ${latest.run} of ${workflow.id} no longer matches this workflow. Restore its revision or archive the remaining cards before restarting.`;
  }
  return state;
}

/** Continue open Workboard work, or allocate a number beyond both engines' runs. */
export function workflowRunState(manifest: SquadManifest, workflow: SquadWorkflow, cards: readonly WorkflowBoardCard[], reservedRun = 0): WorkflowRunState {
  const newest = latestWorkflowCards(manifest.id, cards).get(workflow.id);
  const latest = newest && [...newest.cards.values()].some((card) => card.direct)
    ? latestWorkflowCards(manifest.id, cards, "workboard").get(workflow.id)
    : newest;
  const lastRun = Math.max(newest?.run ?? 0, reservedRun);
  const next = (): WorkflowRunState => ({ run: lastRun + 1, cards: new Map(), doneCardIds: new Set() });
  if (!latest) return next();
  const found = latest.cards;
  const states = [...found.values()];
  if (states.some((card) => !isDone(card) && !card.archived)) return currentRun(latest, workflow);
  if (reservedRun >= latest.run || lastRun > latest.run) return next();
  if (states.some((card) => card.archived && !isDone(card))) return next();
  // A newly approved step belongs to a fresh run. Never append it to the finished baseline.
  const revision = recordedWorkflowRevision(states);
  if (revision !== workflowRevision(workflow)) return next();
  const manual = ephemeralStepIds(manifest, workflow);
  return workflow.steps.every((step) => manual.has(step.id) || found.has(step.id)) ? next() : currentRun(latest, workflow);
}

export type DirectCheckpointsSnapshot = {
  unverified: ReadonlyMap<string, string>;
  active: readonly DirectActiveRun[];
};

function directCheckpointConflict(workflowId: string, checkpoints: DirectCheckpointsSnapshot): string | undefined {
  const unverified = checkpoints.unverified.get(workflowId);
  if (unverified) return unverified;
  const active = checkpoints.active.find((entry) => entry.workflowId === workflowId);
  if (!active) return undefined;
  if (active.status === "running") return `Workflow ${workflowId} already has an active Direct run (${active.runId}). Wait for it to finish before starting another run.`;
  if (active.status === "needs_approval") return `Workflow ${workflowId} already has a Direct run awaiting approval (${active.runId}). Approve or cancel it before starting another run.`;
  return `Workflow ${workflowId} has an interrupted Direct run (${active.runId}). Review and cancel it before starting another run.`;
}

/**
 * Checks whether `(manifest.id, workflow.id)` already has an unfinished run on any engine:
 * non-terminal Direct checkpoints, open Lobster handoff cards, active Direct mirror cards,
 * or (unless `allowWorkboard` is set) unfinished / partially-carded Workboard runs.
 */
export function activeWorkflowRunConflict(
  manifest: SquadManifest,
  workflow: SquadWorkflow,
  cards: readonly WorkflowBoardCard[],
  directCheckpoints: DirectCheckpointsSnapshot,
  options?: { allowWorkboard?: boolean },
): string | undefined {
  const checkpointConflict = directCheckpointConflict(workflow.id, directCheckpoints);
  if (checkpointConflict) return checkpointConflict;
  for (const card of cards) {
    if ((card.metadata as { archivedAt?: unknown } | undefined)?.archivedAt !== undefined) continue;
    if (typeof card.status === "string" && WORKFLOW_DONE_STATUSES.includes(card.status)) continue;
    const handoff = workflowHandoffLink(card);
    if (!handoff || handoff.squadId !== manifest.id || handoff.workflowId !== workflow.id) continue;
    if (!("run" in handoff)) {
      if (isActiveEngineCard(card)) {
        return `Workflow ${workflow.id} already has an open Lobster run (${handoff.runKey}, step ${handoff.stepId}). Finish or archive it before starting another run.`;
      }
      continue;
    }
    const direct = isDirectWorkflowCard(card, handoff);
    if (direct) {
      if (isActiveEngineCard(card)) {
        return `Workflow ${workflow.id} already has an active Direct run (run ${handoff.run}, step ${handoff.stepId}). Finish or cancel it before starting another run.`;
      }
      continue;
    }
    if (!options?.allowWorkboard) {
      return `Workflow ${workflow.id} already has an unfinished Workboard run (run ${handoff.run}, step ${handoff.stepId}). Finish or archive it before starting another run.`;
    }
  }
  if (!options?.allowWorkboard) {
    const state = workflowRunState(manifest, workflow, cards);
    if ([...state.cards.values()].some((card) => !card.archived)) {
      return `Workflow ${workflow.id} already has an unfinished Workboard run (run ${state.run}). Finish or archive its remaining steps before starting another run.`;
    }
  }
  return undefined;
}

export type WorkflowStepGate =
  | { state: "open" }
  | { state: "waiting"; waitingOn: string[] }
  | { state: "needs-approval" }
  | { state: "stale"; error: string }
  | { state: "unavailable"; error: string };

export function workflowStepGate(input: {
  manifest: SquadManifest;
  workflow: SquadWorkflow;
  step: SquadWorkflowStep;
  state: WorkflowRunState;
  approved: ReadonlySet<string>;
}): WorkflowStepGate {
  const { manifest, workflow, step, state, approved } = input;
  if (state.stale) return { state: "stale", error: state.stale };
  if (!step.approval) return { state: "open" };
  const card = state.cards.get(step.id);
  if (card && !card.awaitingApproval) {
    if (hasWorkflowApprovalLabel(card)) {
      return { state: "stale", error: `The card for step ${step.id} advanced while awaiting approval. Review the run before continuing.` };
    }
    const error = staleWorkflowCard(workflow, step, card);
    return error ? { state: "stale", error } : { state: "open" };
  }
  const manual = ephemeralStepIds(manifest, workflow);
  const waitingOn = (step.needs ?? []).filter((need) => {
    if (manual.has(need)) return false;
    const card = state.cards.get(need);
    return !card || !state.doneCardIds.has(card.id);
  });
  if (waitingOn.length) return { state: "waiting", waitingOn };
  return approved.has(step.id) ? { state: "open" } : { state: "needs-approval" };
}

export type WorkflowApprovalBinding = { run: number; revision: string; cardId: string | null; updatedAt?: number };
export type PendingWorkflowApproval = WorkflowApprovalBinding & {
  workflowId: string; stepId: string; cardId: string; updatedAt: number; title: string; prompt: string; agentId: string;
  readyAt?: number; requestedAt?: number;
};

export function approvalTitle(stepTitle: string): string {
  return `Approve: ${stepTitle}`.replace(/\s+/g, " ").slice(0, 80).replace(/[\uD800-\uDBFF]$/, "");
}

/** Share the decision policy and displayed context between tool hooks and saved workflow holds. */
export function workflowApprovalRequest(squad: string, gate: Pick<PendingWorkflowApproval, "workflowId" | "run" | "prompt" | "title">) {
  return {
    title: approvalTitle(gate.title),
    description: `${squad} · ${gate.workflowId} · Run ${gate.run}. Approve once to release this step.`,
    detail: gate.prompt,
    severity: "warning" as const,
    allowedDecisions: ["allow-once", "deny"] as ("allow-once" | "deny")[],
  };
}

/** A decision before a card exists must never release a later, separately created hold. */
export function approvalBinding(workflow: SquadWorkflow, state: WorkflowCards, stepId: string): WorkflowApprovalBinding {
  const card = state.cards.get(stepId);
  return { run: state.run, revision: workflowRevision(workflow), cardId: card?.id ?? null, updatedAt: card?.updatedAt };
}

export function approvalKey(binding: WorkflowApprovalBinding): string {
  return JSON.stringify([binding.run, binding.revision, binding.cardId, binding.updatedAt]);
}

export function heldApproval(workflow: SquadWorkflow, state: WorkflowCards, step: SquadWorkflowStep, expectedRevision?: string): PendingWorkflowApproval | undefined {
  const card = state.cards.get(step.id);
  if (!step.approval || !card?.awaitingApproval || card.direct || card.archived || card.updatedAt === undefined) return undefined;
  const revision = recordedWorkflowRevision([card]);
  if (!revision || revision !== (expectedRevision ?? workflowRevision(workflow))) return undefined;
  return {
    workflowId: workflow.id, stepId: step.id, run: state.run, revision, cardId: card.id, updatedAt: card.updatedAt,
    title: step.title, prompt: step.approval.prompt, agentId: step.runner,
  };
}

function workflowProject(manifest: SquadManifest, workflow: SquadWorkflow) {
  return workflow.project ? listProjects(manifest).find((project) => project.id === workflow.project) : undefined;
}

export function workflowCardHandoff(manifest: SquadManifest, workflow: SquadWorkflow, hostConfig: unknown, adapterId = resolveBoardAdapterId(manifest, hostConfig)): HandoffInstructionMode {
  const transfer = usesOpenShellHandoff(manifest, hostConfig, workflow);
  if (adapterId === "openclaw") return transfer;
  return transfer ? "internal" : "internal-shared";
}

/** Held cards the operator can release now, including a retry after a recorded approval failed to release its card. */
export function pendingWorkflowApprovals(manifest: SquadManifest, latestWorkflows: ReadonlyMap<string, WorkflowCards>): PendingWorkflowApproval[] {
  const pending: PendingWorkflowApproval[] = [];
  const ephemerals = new Set(manifest.ephemerals.map(({ id }) => id));
  const approved = new Set<string>();
  for (const workflow of listWorkflows(manifest)) {
    const latest = latestWorkflows.get(workflow.id);
    if (!latest || workboardDependencyErrors(workflow.steps, ephemerals).length) continue;
    const state = currentRun(latest, workflow);
    if (state.stale) continue;
    let revision: string | undefined;
    for (const step of workflow.steps) {
      if (!step.approval || !state.cards.get(step.id)?.awaitingApproval || ephemerals.has(step.runner)) continue;
      const held = heldApproval(workflow, state, step, revision ??= workflowRevision(workflow));
      if (!held) continue;
      if (workflowStepGate({ manifest, workflow, step, state, approved }).state === "waiting") continue;
      const times = [state.cards.get(step.id)?.createdAt, ...(step.needs ?? []).map(id => state.cards.get(id)?.completedAt)];
      pending.push(times.every((at): at is number => !!at && Number.isSafeInteger(at)) ? { ...held, readyAt: Math.max(...times) } : held);
    }
  }
  return pending;
}

/** The steps whose newest decision is "approved"; `rows` are one run's, oldest first. */
export function approvedSteps(rows: readonly Pick<LedgerWorkflowApproval, "step" | "decision" | "binding">[], workflow: SquadWorkflow, state: WorkflowCards): Set<string> {
  const approved = new Set<string>();
  if (!rows.length) return approved;
  const revision = workflowRevision(workflow);
  for (const row of rows) {
    const card = state.cards.get(row.step);
    if (card && (card.updatedAt === undefined || card.archived || recordedWorkflowRevision([card]) !== revision)) continue;
    if (row.binding !== approvalKey({ run: state.run, revision, cardId: card?.id ?? null, updatedAt: card?.updatedAt })) continue;
    if (row.decision === "approved") approved.add(row.step);
    else approved.delete(row.step);
  }
  return approved;
}

/** Assignments and workflow dispatch must ask for exactly the evidence the selected board checks. */
export function workflowCardDelivery(
  manifest: SquadManifest, step: SquadWorkflowStep, handoff?: HandoffInstructionMode, workflowDir?: string,
): Pick<SquadCardSpec, "notes" | "handoffInputs" | "handoffOutputs"> {
  const notes = formatStepCardNotes(step, manifest, handoff, workflowDir);
  if (handoff !== "internal") return { notes };
  const text = textArtifacts(manifest, step.outputs);
  const references = referenceArtifacts(manifest, step.outputs);
  const inputs = transferNames(manifest, step.inputs);
  return {
    notes,
    ...(text.length || references.length ? { handoffOutputs: { text, references } } : {}),
    ...(inputs.length ? { handoffInputs: inputs } : {}),
  };
}

/** The card a workflow step gets in one run; a project workflow's card runs in the project folder. */
export function buildWorkflowStepCardSpec(input: {
  manifest: SquadManifest;
  hostConfig?: unknown;
  sharedHome?: SquadManifest;
  workflow: SquadWorkflow;
  step: SquadWorkflowStep;
  run: number;
  parents: string[];
  holdStatus?: SquadCardSpec["status"];
  handoff?: HandoffInstructionMode;
  engine?: "direct";
}): BuildSquadCardSpecResult {
  const { manifest, workflow, step, run, parents, holdStatus } = input;
  const project = workflowProject(manifest, workflow);
  const handoff = input.engine === "direct" && !input.handoff ? "internal-shared" : input.handoff;
  const { notes, ...evidence } = workflowCardDelivery(
    manifest,
    step,
    handoff,
    workflowDirForAgent(manifest, workflow, input.hostConfig, step.runner),
  );
  const built = buildSquadCardSpec({
    manifest,
    sharedHome: input.sharedHome,
    member: step.runner,
    task: step.title,
    notes,
    priority: step.priority,
    labels: workflowCardLabels(workflow, step.id, !!holdStatus),
    parents,
    idempotencyKey: workflowCardKey(manifest.id, workflow.id, run, step.id, input.engine),
    ...(project ? { workspace: { kind: "dir", path: project.path } } : {}),
  });
  if (!built.ok) return built;
  const spec: SquadCardSpec = {
    ...built.spec,
    ...evidence,
    ...(holdStatus ? { status: holdStatus } : {}),
  };
  return { ok: true, spec };
}

export function squadLobsterStateDir(squadId: string): string {
  return path.join(resolveStateDir(), "clawsquads", "lobster", squadId);
}

export function activeLobsterMarkerPath(stateDir: string, workflowId: string): string {
  return path.join(stateDir, "active", `${createHash("sha256").update(workflowId).digest("hex")}.json`);
}

/** Serialize checkpoint replacement with discard without taking the resume decision lock twice. */
export function withLobsterCheckpointWrite<T>(file: string, write: () => Promise<T>): Promise<T> {
  return withWriteLock(`${file}.write`, write);
}

/** A file removed by a completed run is absent. Any other failure leaves its ownership uncertain. */
export async function readLobsterJson(file: string): Promise<Record<string, unknown> | null | undefined> {
  try {
    return asRecord(JSON.parse(await fs.readFile(file, "utf8"))) ?? null;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : null;
  }
}

export async function readLobsterActiveMarker(file: string): Promise<Record<string, unknown> | null | undefined> {
  const record = await readLobsterJson(file);
  if (record === undefined) return undefined;
  if (!record || typeof record.squadId !== "string" || !record.squadId || typeof record.workflowId !== "string" || !record.workflowId) return null;
  return record;
}

/** Detects an active in-flight Lobster run marker (live process) or open Lobster approval checkpoint. */
export async function openLobsterRunConflict(
  stateDir: string | undefined,
  squadId: string,
  workflowId: string,
  allowedRevision?: string,
): Promise<string | undefined> {
  const dir = stateDir ?? squadLobsterStateDir(squadId);
  const markerPath = activeLobsterMarkerPath(dir, workflowId);
  const marker = await readLobsterActiveMarker(markerPath);
  if (marker !== undefined) {
    if (!marker || marker.squadId !== squadId || marker.workflowId !== workflowId) {
      return `Cannot verify the active Lobster run for ${workflowId}. Check the run marker before retrying.`;
    }
    if (!executionOwnerExited(marker)) return `Workflow ${workflowId} already has an active Lobster run. Wait for it to finish before starting another run.`;
    await fs.rm(markerPath, { force: true }).catch(() => undefined);
  }
  const checkpointDir = path.join(dir, "checkpoints");
  const files = await fs.readdir(checkpointDir).catch((error: NodeJS.ErrnoException) => error.code === "ENOENT" ? [] : null);
  if (!files) return `Cannot verify Lobster checkpoints for squad ${squadId}. Check the directory permissions before retrying.`;
  for (const name of files) {
    if (!name.endsWith(".json")) continue;
    const cp = await readLobsterJson(path.join(checkpointDir, name));
    if (cp === undefined) continue;
    if (!cp || typeof cp.workflowId !== "string" || !cp.workflowId.trim()) {
      return lobsterCheckpointError(name, squadId);
    }
    if (typeof cp.squadId === "string" && cp.squadId && cp.squadId !== squadId) continue;
    if (cp.workflowId !== workflowId) continue;
    const checkpoint = parseLobsterCheckpoint(cp);
    if (!checkpoint) return lobsterCheckpointError(name, squadId);
    if (allowedRevision && checkpoint.revision === allowedRevision) continue;
    return `Workflow ${workflowId} already has a Lobster run awaiting approval (${name}). Approve or cancel it before starting another run.`;
  }
  return undefined;
}

/** Releases a held step's card once its approval is recorded: back to todo, without the approval label. */
export async function releaseWorkflowStepCard(
  run: ClawCommandRunner,
  card: WorkflowStepCard,
  callGateway?: GatewayRpcCaller,
  board?: WorkboardPort,
): Promise<{ ok: true } | Failure> {
  if (card.updatedAt === undefined) return fail("Workboard did not report the held card's revision.");
  const patch = { status: "todo", labels: card.labels.filter((label) => label !== WORKFLOW_APPROVAL_LABEL) };
  const updated = await (board ?? workboardPort(run, callGateway)).updateCard({ id: card.id, expectedUpdatedAt: card.updatedAt, patch });
  return updated.ok ? { ok: true } : fail(...updated.errors);
}
/** Restores a hold when a card carrying the approval label was moved back into the queue. */
export async function holdWorkflowStepCard(
  run: ClawCommandRunner,
  card: WorkflowStepCard,
  callGateway?: GatewayRpcCaller,
  board?: WorkboardPort,
): Promise<{ ok: true } | Failure> {
  if (card.updatedAt === undefined) return fail("Workboard did not report the held card's revision.");
  const updated = await (board ?? workboardPort(run, callGateway)).updateCard({ id: card.id, expectedUpdatedAt: card.updatedAt, patch: { status: "blocked" } });
  return updated.ok ? { ok: true } : fail(...updated.errors);
}
