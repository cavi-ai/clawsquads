// Workflow step keys, run numbers, the approval gate and the step card, shared by the tab,
// squad_assign, the tool-call gate and the Lobster export.
import { createHash } from "node:crypto";
import path from "node:path";

import { resolveStateDir } from "../../api.js";
import { workboardPort, type WorkboardPort } from "../host/host-port.js";
import type { TaskLink } from "../ledger/quality.js";
import type { LedgerWorkflowApproval } from "../ledger/store.js";
import { withWriteLock } from "../memory/fact-file.js";
import { listProjects, listWorkflows, squadWorkflowSchema, type SquadManifest, type SquadWorkflow, type SquadWorkflowStep } from "../manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "../runners/gateway-rpc.js";
import { formatStepCardNotes } from "../squad/squad-workflow.js";
import { workboardDependencyErrors } from "../tab-rules/workflow-waves.js";
import { buildSquadCardSpec, type BuildSquadCardSpecResult, type SquadCardSpec } from "../workboard/card-spec.js";
import { fail, type Failure } from "../values.js";

export const WORKFLOW_DONE_STATUSES = ["done"];

/** Marks a step's card that Workboard holds until the step's approval is recorded. */
export const WORKFLOW_APPROVAL_LABEL = "clawsquads:awaiting-approval";
export const DIRECT_WORKFLOW_CARD_LABEL = "clawsquads:engine:direct";
const REVISION_PREFIX = "clawsquads:v:";

/** Canonical schema order and omitted empty needs are stable across the approval editor. */
export function workflowRevision(workflow: SquadWorkflow): string {
  const parsed = squadWorkflowSchema.parse(workflow);
  for (const step of parsed.steps) if (!step.needs?.length) delete step.needs;
  return createHash("sha256").update(JSON.stringify(parsed)).digest("hex").slice(0, 24);
}

export function workflowCardLabels(workflow: SquadWorkflow, stepId: string, held: boolean): string[] {
  return [workflowStepLabel(workflow.id, stepId), REVISION_PREFIX + workflowRevision(workflow), ...(held ? [WORKFLOW_APPROVAL_LABEL] : [])];
}

function revisionTags(card: WorkflowBoardCard) {
  return Array.isArray(card.labels)
    ? card.labels.filter((label): label is string => typeof label === "string" && label.startsWith(REVISION_PREFIX))
    : [];
}

/** Mixed, missing or ambiguous provenance must never imply a specific revision. */
export function recordedWorkflowRevision(cards: readonly WorkflowBoardCard[]): string | undefined {
  let revision: string | undefined;
  for (const card of cards) {
    const tags = revisionTags(card);
    if (tags.length !== 1) return undefined;
    const value = tags[0]!.slice(REVISION_PREFIX.length);
    if (!/^[a-f0-9]{24}$/.test(value) || (revision && revision !== value)) return undefined;
    revision = value;
  }
  return revision;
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

/** The Workboard idempotency key of a step's card in one run; runs count from 1. */
export function workflowCardKey(squadId: string, workflowId: string, run: number, stepId: string, engine?: "direct"): string {
  return `clawsquads:${squadId}:${workflowId}:${engine === "direct" ? "d" : "r"}${run}:${stepId}`;
}

const CARD_KEY_RE = /^clawsquads:([^:]+):([^:]+):([rd])([1-9]\d*):([^:]+)$/;

type WorkflowCardLink = { squadId: string; workflowId: string; run: number; stepId: string; engine?: "direct" };

export function parseWorkflowCardKey(key: string): WorkflowCardLink | undefined {
  const match = CARD_KEY_RE.exec(key);
  if (!match) return undefined;
  const run = Number(match[4]);
  if (!Number.isSafeInteger(run)) return undefined;
  return { squadId: match[1]!, workflowId: match[2]!, run, stepId: match[5]!, ...(match[3] === "d" ? { engine: "direct" } : {}) };
}

export type WorkflowBoardCard = Record<string, unknown>;

export function workflowLinkOfCard(card: WorkflowBoardCard): WorkflowCardLink | undefined {
  const key = (card.metadata as { automation?: { idempotencyKey?: unknown } } | undefined)?.automation?.idempotencyKey;
  return typeof key === "string" ? parseWorkflowCardKey(key) : undefined;
}

export function isDirectWorkflowCard(card: WorkflowBoardCard, link = workflowLinkOfCard(card)): boolean {
  if (!link) return false;
  if (link.engine === "direct" || (Array.isArray(card.labels) && card.labels.includes(DIRECT_WORKFLOW_CARD_LABEL))) return true;
  return typeof card.agentId === "string" && card.sessionKey ===
    `agent:${card.agentId}:clawsquads:${link.squadId}:wf:${link.workflowId}:r${link.run}:${link.stepId}`;
}

/** Serialize allocation across the Gateway and CLI, including when they select different engines. */
export function withWorkflowRunLock<T>(squadId: string, workflowId: string, run: () => Promise<T>): Promise<T> {
  return withWriteLock(path.join(resolveStateDir(), "clawsquads", "workflow-runs", squadId, workflowId), run);
}

/** The squad board's cards, archived ones included: every page through the gateway call when one is given, else one CLI run. */
export async function readBoardCards(
  run: ClawCommandRunner,
  squadId: string,
  callGateway?: GatewayRpcCaller,
  options?: { share?: boolean; board?: WorkboardPort },
): Promise<{ ok: true; cards: WorkflowBoardCard[] } | Failure> {
  const listed = await (options?.board ?? workboardPort(run, callGateway)).listCards(squadId, options);
  return listed.ok ? { ok: true, cards: listed.value } : fail(...listed.errors);
}

/** `awaitingApproval`: the card carries an approval hold. A queued hold is restored before dispatch. */
export type WorkflowStepCard = { id: string; updatedAt?: number; status: unknown; archived: boolean; labels: string[]; awaitingApproval: boolean; direct?: true };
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
    latest.cards.set(parsed.stepId, {
      id: card.id,
      ...(typeof card.updatedAt === "number" && Number.isSafeInteger(card.updatedAt) ? { updatedAt: card.updatedAt } : {}),
      status: card.status,
      archived: metadata?.archivedAt !== undefined,
      labels,
      awaitingApproval: isWorkflowApprovalHeld(card),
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
  const tagged = cards.filter(card => revisionTags(card).length);
  if (tagged.length && recordedWorkflowRevision(tagged) !== workflowRevision(workflow)) {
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
  if (revision && revision !== workflowRevision(workflow)) return next();
  const manual = ephemeralStepIds(manifest, workflow);
  return workflow.steps.every((step) => manual.has(step.id) || found.has(step.id)) ? next() : currentRun(latest, workflow);
}

export type WorkflowStepGate = { state: "open" } | { state: "waiting"; waitingOn: string[] } | { state: "needs-approval" } | { state: "stale"; error: string };

/** A tagged card can only restart against its own definition. A queued card
 * without provenance still cannot inherit a new or changed approval gate. */
export function staleWorkflowCard(workflow: SquadWorkflow | undefined, step: SquadWorkflowStep | undefined, card: WorkflowBoardCard): string | undefined {
  if (!revisionTags(card).length) {
    if (step?.approval && (isQueuedStatus(card.status) || card.status === "blocked")) {
      return `The card for step ${step.id} no longer matches this workflow approval.`;
    }
    return;
  }
  if (!workflow || !step || recordedWorkflowRevision([card]) !== workflowRevision(workflow)) {
    return "This card no longer matches the saved workflow. Restore its revision before restarting.";
  }
}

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
};

export function approvalTitle(stepTitle: string): string {
  return `Approve: ${stepTitle}`.replace(/\s+/g, " ").slice(0, 80).replace(/[\uD800-\uDBFF]$/, "");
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
      pending.push(held);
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

/** The card a workflow step gets in one run; a project workflow's card runs in the project folder. */
export function buildWorkflowStepCardSpec(input: {
  manifest: SquadManifest;
  workflow: SquadWorkflow;
  step: SquadWorkflowStep;
  run: number;
  parents: string[];
  holdStatus?: SquadCardSpec["status"];
  handoff?: boolean;
  engine?: "direct";
}): BuildSquadCardSpecResult {
  const { manifest, workflow, step, run, parents, holdStatus } = input;
  const project = workflow.project ? listProjects(manifest).find((entry) => entry.id === workflow.project) : undefined;
  const built = buildSquadCardSpec({
    manifest,
    member: step.runner,
    task: step.title,
    notes: formatStepCardNotes(step, manifest, input.handoff),
    priority: step.priority,
    labels: workflowCardLabels(workflow, step.id, !!holdStatus),
    parents,
    idempotencyKey: workflowCardKey(manifest.id, workflow.id, run, step.id, input.engine),
    ...(project ? { workspace: { kind: "dir", path: project.path } } : {}),
  });
  return built.ok && holdStatus ? { ok: true, spec: { ...built.spec, status: holdStatus } } : built;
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
