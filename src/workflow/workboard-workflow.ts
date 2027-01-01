// Starts a workflow as linked Workboard cards and records the operator's approval of a gated step.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { submitPendingDecision, workboardApprovalId } from "./approval-prompt.js";
import { createHash } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { str } from "../actions/helpers.js";
import { asRecord, fail, failureText } from "../values.js";
import type { PanelActionDeps, PanelActionResult } from "../actions/types.js";
import { cliGitPort, type GitPort } from "../host/git-port.js";
import { deletedHostAgentReason, deletedWorkflowRunnerReason } from "../host/host-sandbox.js";
import { atomicWrite } from "../memory/fact-file.js";
import { squadBudgetRefusal } from "../ledger/member-budget.js";
import type { CardBranchPort } from "../ledger/ports/card-branches.js";
import type { LedgerStatus } from "../ledger/ledger-types.js";
import { listProjects, listWorkflows, type SquadManifest, type SquadWorkflow, type SquadWorkflowStep } from "../manifest/squad-manifest.js";
import { verifyLocalCardRunners, verifyWorkflowRoutes } from "../squad/routing/model-routing.js";
import { authorizedSharedHome } from "../squad/squad-registry.js";
import { computeWaves, workboardDependencyErrors } from "../tab-rules/workflow-waves.js";
import { resolveBoardPort } from "../workboard/adapters/index.js";
import type { SquadCardSpec } from "../workboard/card-spec.js";
import { cardConfinementIssue } from "../workboard/dispatch-confinement.js";
import { createCardInWorktree } from "../workboard/card-worktree.js";
import { archiveCardAndDiscardBranch, cardBranchActions } from "../workboard/branch-review.js";
import { createSquadCard, startSquadCardViaGateway } from "../workboard/workboard-runner.js";
import { directArtifactTransferIssue } from "./artifacts.js";
import { readDirectRunCheckpointsForWorkflow } from "./direct/direct-state.js";
import { loadWorkflowRun } from "./workflow-gates.js";
import { isDirectWorkflowCard, workflowLinkOfCard } from "./workflow-card-link.js";
import { workflowStartConflict } from "./workflow-revision.js";
import {
  activeWorkflowRunConflict,
  approvalBinding,
  approvalKey,
  heldApproval,
  openLobsterRunConflict,
  recordedWorkflowRevision,
  workflowRevision,
  type WorkflowBoardCard,
  type WorkflowRunState,
  type WorkflowStepCard,
  type WorkflowStepGate,
  buildWorkflowStepCardSpec,
  holdWorkflowStepCard,
  isQueuedStatus,
  latestWorkflowCards,
  readBoardCards,
  releaseWorkflowStepCard,
  workflowCardHandoff,
  workflowHoldStatus,
  workflowRunPath,
  withWorkflowRunLock,
} from "./workflow-run.js";

export const WORKFLOW_PROJECT_ID_MAX = 48;

async function workflowRouteFailure(deps: PanelActionDeps, manifest: SquadManifest, workflow: SquadWorkflow): Promise<PanelActionResult | undefined> {
  const errors = workboardDependencyErrors(workflow.steps, new Set(manifest.ephemerals.map((profile) => profile.id)));
  if (errors.length) return { ok: false, errors };
  const hostConfig = deps.readHostConfig?.();
  const missingRunner = deletedWorkflowRunnerReason(hostConfig, workflow.steps, manifest.ephemerals);
  if (missingRunner) return { ok: false, errors: [missingRunner] };
  try {
    await verifyWorkflowRoutes(manifest, workflow, deps.run, hostConfig, deps.callGateway, deps.registry);
  } catch (error) {
    return { ok: false, errors: [formatErrorMessage(error)] };
  }
}

export async function runWorkflowStart(deps: PanelActionDeps, manifest: SquadManifest, args: Record<string, unknown>): Promise<PanelActionResult> {
  const workflowId = str(args.workflowId)?.trim();
  const workflows = listWorkflows(manifest);
  const workflow = workflowId ? workflows.find((wf) => wf.id === workflowId) : undefined;
  if (!workflowId) {
    return { ok: false, errors: ["workflow-start needs workflowId"] };
  }
  if (!workflow) {
    const known = workflows.map((wf) => wf.id);
    return {
      ok: false,
      errors: [
        `no workflow ${JSON.stringify(workflowId)} in squad ${manifest.id}` +
          (known.length ? ` (known: ${known.join(", ")})` : " (this squad declares none)"),
      ],
    };
  }
  const failure = await workflowRouteFailure(deps, manifest, workflow);
  if (failure) return failure;
  return withWorkflowRunLock(manifest.id, workflow.id, async () => {
    const conflict = await workflowStartConflict(manifest, deps.registry?.get(manifest.id)?.path ?? deps.manifestPath);
    return conflict ? fail(conflict) : startVerifiedWorkflow(deps, manifest, workflow);
  });
}

function planWorkflowHolds(input: {
  orderedSteps: SquadWorkflow["steps"];
  state: WorkflowRunState;
  gateFor: (step: SquadWorkflowStep) => WorkflowStepGate;
  manualSteps: ReadonlySet<string>;
  pauseNewCards: boolean;
}) {
  const { orderedSteps, state, gateFor, manualSteps, pauseNewCards } = input;
  const heldSteps = new Set<string>();
  const awaitingApproval = new Set<string>();
  const pendingApprovals: Array<{ stepId: string; title: string; prompt: string; runner: string; waitingOn: string[] }> = [];
  let unavailableApproval: string | undefined;
  for (const step of orderedSteps) {
    const { id: stepId, needs = [] } = step;
    const card = state.cards.get(stepId);
    if ((pauseNewCards && !card && !manualSteps.has(stepId)) || (card?.archived && !state.doneCardIds.has(card.id))) {
      heldSteps.add(stepId);
      continue;
    }
    if (needs.some((need) => heldSteps.has(need))) {
      heldSteps.add(stepId);
      if (step.approval && !manualSteps.has(stepId)) awaitingApproval.add(stepId);
      continue;
    }
    if (!step.approval) continue;
    const gate = gateFor(step);
    if (gate.state === "stale") return fail(gate.error);
    if (gate.state === "unavailable") unavailableApproval ??= gate.error;
    if (manualSteps.has(stepId) || gate.state !== "open") {
      heldSteps.add(stepId);
      if (!manualSteps.has(stepId)) awaitingApproval.add(stepId);
      pendingApprovals.push({
        stepId,
        title: step.title,
        prompt: step.approval.prompt,
        runner: step.runner,
        waitingOn: gate.state === "waiting" ? gate.waitingOn : [],
      });
    }
  }
  return { ok: true as const, heldSteps, awaitingApproval, pendingApprovals, unavailableApproval };
}

async function prepareExistingStepCard(input: {
  deps: PanelActionDeps;
  port: ReturnType<typeof resolveBoardPort>["port"];
  usePort: boolean;
  hostConfig: unknown;
  step: SquadWorkflowStep;
  existing: WorkflowRunState["cards"] extends Map<string, infer V> ? V : never;
  card: WorkflowBoardCard | undefined;
  parents: string[];
  doneCardIds: ReadonlySet<string>;
  held: boolean;
  approved: ReadonlySet<string>;
  rememberCard: (cardId: string) => void;
}): Promise<
  | { ok: false; error: string }
  | { ok: true; startFailure?: string; startable?: { stepId: string; cardId: string; parents: string[]; agentId?: string } }
> {
  const { deps, port, usePort, hostConfig, step, existing, card, parents, doneCardIds, held, approved, rememberCard } = input;
  if (!existing.archived && !doneCardIds.has(existing.id)) rememberCard(existing.id);
  if (held || existing.archived) return { ok: true };
  if (existing.awaitingApproval && !approved.has(step.id)) return { ok: false, error: "The held card no longer matches this workflow approval." };
  const cardAgentId = typeof card?.agentId === "string" && card.agentId.trim() ? card.agentId.trim() : step.runner;
  const missingAgent = deletedHostAgentReason(hostConfig, cardAgentId);
  if (missingAgent && (existing.awaitingApproval || isQueuedStatus(existing.status))) {
    return { ok: false, error: `step ${step.id}: ${missingAgent}` };
  }
  if (!usePort && (existing.awaitingApproval || (isQueuedStatus(existing.status) && parents.every((id) => doneCardIds.has(id))))) {
    const issue = cardConfinementIssue(card, hostConfig);
    if (issue) return { ok: true, startFailure: issue };
  }
  if (existing.awaitingApproval) {
    const released = await releaseWorkflowStepCard(deps.run, existing, deps.callGateway, port);
    if (!released.ok) return { ok: false, error: `step ${step.id}: ${failureText(released)}` };
  }
  if (existing.awaitingApproval || isQueuedStatus(existing.status)) {
    const access = asRecord(asRecord(asRecord(card?.metadata)?.automation)?.workspaceAccess);
    const agentId = access?.unrestricted !== false && typeof card?.agentId === "string" ? card.agentId : undefined;
    return { ok: true, startable: { stepId: step.id, cardId: existing.id, parents, agentId } };
  }
  return { ok: true };
}

async function startVerifiedWorkflow(
  deps: PanelActionDeps,
  manifest: SquadManifest,
  workflow: SquadWorkflow,
  verifiedCards?: WorkflowBoardCard[],
  decision?: { stepId: string; record?: () => void },
): Promise<PanelActionResult> {
  const workflowId = workflow.id;
  // computeWaves throws on a cycle rather than looping; the doctor's workflow-cycle rule (error
  // severity) already refuses to save a manifest with one, so this only guards a hand-edited file.
  let waves: string[][];
  try {
    waves = computeWaves(workflow.steps);
  } catch (error) {
    return { ok: false, errors: [formatErrorMessage(error)] };
  }

  const hostConfig = deps.readHostConfig?.();
  const { adapterId, port } = resolveBoardPort(manifest, {
    run: deps.run,
    callGateway: deps.callGateway,
    hostConfig,
    readHostConfig: deps.readHostConfig,
    squadForMember: (id) => deps.registry?.byMember(id)?.manifest,
    ledger: deps.ledger,
    workboard: deps.workboard,
    boardRegistry: deps.boardAdapters,
    stateDir: deps.boardStateDir,
    now: deps.now,
  });
  const usePort = adapterId !== "openclaw" || deps.workboard !== undefined;
  const transfer = usePort ? directArtifactTransferIssue(manifest, workflow, hostConfig, { board: port, nativeWorkboard: adapterId === "openclaw", registry: deps.registry }) : undefined;
  if (transfer) return fail(transfer.message);
  const createCard = usePort || deps.createLinkedCard === createSquadCard
    ? (spec: SquadCardSpec) => createSquadCard(spec, deps.run, deps.callGateway, port)
    : deps.createLinkedCard;

  const board = verifiedCards ? { ok: true as const, cards: verifiedCards } : await readBoardCards(deps.run, manifest.id, deps.callGateway, { board: port, includeArchived: true });
  if (!board.ok) {
    return { ok: false, errors: board.errors };
  }
  const lobsterConflict = await openLobsterRunConflict(undefined, manifest.id, workflow.id);
  if (lobsterConflict) return { ok: false, errors: [lobsterConflict] };
  const conflict = activeWorkflowRunConflict(
    manifest, workflow, board.cards,
    await readDirectRunCheckpointsForWorkflow(manifest, workflow, undefined, (deps.now ?? Date.now)()),
    { allowWorkboard: true },
  );
  if (conflict) return { ok: false, errors: [conflict] };
  const workflowRun = await loadWorkflowRun(manifest, workflow, board.cards);
  const { state } = workflowRun;
  if (state.stale) return { ok: false, errors: [state.stale] };
  if (manifest.modelRouting === "local-only") {
    const pending = new Set([...state.cards.values()].filter((card) => !card.archived && isQueuedStatus(card.status)).map((card) => card.id));
    try {
      verifyLocalCardRunners(manifest, board.cards.filter((card) => typeof card.id === "string" && pending.has(card.id)),
        (id) => deps.registry?.byMember(id)?.manifest);
    } catch (error) {
      return { ok: false, errors: [formatErrorMessage(error)] };
    }
  }
  const { doneCardIds } = state;

  // A hand-edited file can name a missing project; its cards must not run in the member workspace.
  if (workflow.project && !listProjects(manifest).some((entry) => entry.id === workflow.project)) {
    return { ok: false, errors: [`workflow ${JSON.stringify(workflowId)} names project ${JSON.stringify(workflow.project)}, which is not in projects`] };
  }

  const stepById = new Map(workflow.steps.map((step) => [step.id, step]));
  const orderedSteps = waves.flat().map((id) => stepById.get(id)!);
  const handoff = workflowCardHandoff(manifest, workflow, hostConfig, adapterId);
  const byCardId = new Map(board.cards.map((card) => [card.id, card]));
  const ephemeralIds = new Set(manifest.ephemerals.map((ephemeral) => ephemeral.id));
  const manualSteps = new Set(workflow.steps.filter((step) => ephemeralIds.has(step.runner)).map((step) => step.id));

  // Check the entire new-card batch before writing. Existing cards can continue on their own.
  const newRunners = new Set(workflow.steps
    .filter(step => !manualSteps.has(step.id) && !state.cards.has(step.id))
    .map(step => step.runner));
  const refusal = squadBudgetRefusal(manifest, deps.ledger, (deps.now ?? Date.now)(), newRunners, (id) => deps.registry?.byMember(id)?.manifest);
  if (refusal && (!state.cards.size || (decision && !state.cards.has(decision.stepId)))) return fail(refusal);
  const initialGates = workflowRun.gates(deps.ledger);
  const gateForHold = decision?.record
    ? (step: SquadWorkflowStep) => step.id === decision.stepId ? ({ state: "open" } as const) : initialGates.gateFor(step)
    : initialGates.gateFor;

  // Held steps are not started this pass. A held step Workboard can run gets its card now, blocked until
  // its approval is recorded; its descendants get theirs too and wait on it as parents.
  const holds = planWorkflowHolds({ orderedSteps, state, gateFor: gateForHold, manualSteps, pauseNewCards: Boolean(refusal) });
  if (!holds.ok) return holds;
  const { heldSteps, awaitingApproval, pendingApprovals, unavailableApproval } = holds;

  const origin = await deps.authorizeAssignment?.();
  if (deps.authorizeAssignment && !origin) return fail("OpenClaw could not verify this conversation. Reopen it and try again.");
  const notices = origin && deps.ledger?.notificationState();
  if (origin && !notices) return fail("Session notifications are unavailable.");
  const assignedAt = (deps.now ?? Date.now)();
  const localOnly = manifest.modelRouting === "local-only" || !!origin?.localOnly;
  let squadRouteSaved = false;
  const rememberCard = (cardId: string) => {
    if (!origin || !notices) return;
    notices.rememberAssignment(manifest.id, cardId, origin, localOnly, assignedAt);
    if (!squadRouteSaved) {
      notices.rememberSquadRoute(manifest.id, origin, localOnly, assignedAt);
      squadRouteSaved = true;
    }
  };

  // Restore existing holds even when the approval record cannot be read.
  for (const stepId of awaitingApproval) {
    const card = state.cards.get(stepId);
    if (!card || card.archived || (!isQueuedStatus(card.status) && card.status !== "triage")) continue;
    const reheld = await holdWorkflowStepCard(deps.run, card, deps.callGateway, port);
    if (!reheld.ok) return fail(`step ${stepId}: ${failureText(reheld)}`);
  }
  if (unavailableApproval) return fail(unavailableApproval);
  decision?.record?.();
  const { approved } = workflowRun.gates(deps.ledger);

  const cardIdByStep = new Map<string, string>();
  const created: { stepId: string; cardId: string; runner: string; parents: string[] }[] = [];
  const startable: { stepId: string; cardId: string; parents: string[]; agentId?: string }[] = [];
  const reused: string[] = [];
  const startFailures: { stepId: string; error: string }[] = [];
  const guidance: { stepId: string; runner: string; reason: string }[] = [];

  for (const wave of waves) {
    for (const stepId of wave) {
      const step = stepById.get(stepId)!;
      const held = heldSteps.has(stepId);
      if (manualSteps.has(stepId)) {
        // Preflight rules out dependents of a manual step, so its absence cannot drop a parent.
        guidance.push({
          stepId,
          runner: step.runner,
          reason: `runner ${JSON.stringify(step.runner)} is an ephemeral profile; Workboard dispatches agents only. Spawn it manually when its needs are done.`,
        });
        continue;
      }
      // Every prerequisite has a card in an earlier wave.
      const parents = (step.needs ?? []).map((need) => cardIdByStep.get(need)!);
      const existing = state.cards.get(stepId);
      if (existing) {
        cardIdByStep.set(stepId, existing.id);
        reused.push(stepId);
        const prepared = await prepareExistingStepCard({
          deps, port, usePort, hostConfig, step, existing, card: byCardId.get(existing.id),
          parents, doneCardIds, held, approved, rememberCard,
        });
        if (!prepared.ok) return { ok: false, errors: [prepared.error] };
        if (prepared.startFailure) startFailures.push({ stepId, error: prepared.startFailure });
        if (prepared.startable) startable.push(prepared.startable);
        continue;
      }
      if (refusal) {
        startFailures.push({ stepId, error: refusal });
        continue;
      }
      const holdStatus = awaitingApproval.has(stepId) ? workflowHoldStatus(parents, doneCardIds) : undefined;
      const built = buildWorkflowStepCardSpec({ manifest, hostConfig, workflow, step, run: state.run, parents, holdStatus, handoff,
        sharedHome: authorizedSharedHome(deps.registry, manifest, step.runner) });
      if (!built.ok) {
        return { ok: false, errors: [`step ${stepId}: ${failureText(built)}`] };
      }
      const result = await createCardInWorktree({ run: deps.run, callGateway: deps.callGateway, board: port, create: createCard, git: deps.git ?? cliGitPort(), ledger: deps.ledger, now: deps.now }, manifest, built.spec);
      if (!result.ok) {
        return { ok: false, errors: [`step ${stepId}: ${failureText(result)}`] };
      }
      rememberCard(result.cardId);
      cardIdByStep.set(stepId, result.cardId);
      const entry = { stepId, cardId: result.cardId, runner: step.runner, parents };
      created.push(entry);
      if (!held) startable.push({ ...entry, agentId: built.spec.agentId });
    }
  }

  // Start cards whose parents are done, including queued cards left by a previous attempt.
  const started: string[] = [];
  for (const entry of startable) {
    if (entry.parents.length && !entry.parents.every((parentId) => doneCardIds.has(parentId))) continue;
    const result = !usePort && deps.startCard
      ? await deps.startCard(entry.cardId, deps.run, deps.callGateway)
      : await startSquadCardViaGateway(entry.cardId, deps.run, deps.callGateway, port, usePort ? undefined : entry.agentId);
    if (result.ok) started.push(entry.stepId);
    else startFailures.push({ stepId: entry.stepId, error: failureText(result) });
  }

  return {
    ok: true,
    workflowId,
    run: state.run,
    created,
    reused,
    guidance,
    started,
    startFailures,
    ...(pendingApprovals.length ? { pendingApprovals } : {}),
  };
}

/** Approves or cancels the exact gated step the operator reviewed. */
export async function runWorkflowApprove(deps: PanelActionDeps, manifest: SquadManifest, args: Record<string, unknown>, approve = true): Promise<PanelActionResult> {
  const workflowId = str(args.workflowId)?.trim();
  const stepId = str(args.stepId)?.trim();
  const workflow = listWorkflows(manifest).find((wf) => wf.id === workflowId);
  if (!workflow) {
    return { ok: false, errors: [`no workflow ${JSON.stringify(workflowId ?? "")} in squad ${manifest.id}`] };
  }
  const step = workflow.steps.find((entry) => entry.id === stepId);
  if (!step) {
    return { ok: false, errors: [`no step ${JSON.stringify(stepId ?? "")} in workflow ${workflow.id}`] };
  }
  if (!step.approval) {
    return { ok: false, errors: [`step ${step.id} of workflow ${workflow.id} has no approval`] };
  }
  if (manifest.ephemerals.some((ephemeral) => ephemeral.id === step.runner)) {
    return { ok: false, errors: [`${step.title} is run by an ephemeral profile; Workboard cannot run it.`] };
  }
  const failure = approve ? await workflowRouteFailure(deps, manifest, workflow) : undefined;
  if (failure) return failure;
  return withWorkflowRunLock(manifest.id, workflow.id, () => decideWorkflowGate(deps, manifest, workflow, step, args, approve));
}

function transitiveDependents(steps: SquadWorkflow["steps"], rootStepId: string): string[] {
  const dependents = new Set<string>();
  const queue = [rootStepId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const candidate of steps) {
      if (candidate.id === rootStepId || dependents.has(candidate.id)) continue;
      if (candidate.needs?.includes(current)) {
        dependents.add(candidate.id);
        queue.push(candidate.id);
      }
    }
  }
  return [...dependents];
}

async function cancelHeldGateAndDependents(
  port: ReturnType<typeof resolveBoardPort>["port"],
  dependents: ReadonlyMap<string, WorkflowStepCard>,
  stepId: string,
  run: number,
  cardId: string,
  updatedAt: number,
  intent: { file: string; key: string; gateArchived: boolean },
  branchCleanup: { ledger: CardBranchPort & LedgerStatus; git: GitPort; now: () => number; squadId: string },
  discardOnly: readonly { stepId: string; cardId: string }[],
  confirmDiscard: boolean,
): Promise<PanelActionResult> {
  const { ledger, git, now, squadId } = branchCleanup;
  const cancelCard = (targetCardId: string, expectedUpdatedAt?: number) =>
    cardBranchActions.runExclusive(targetCardId, async () => {
      const branch = ledger.listCardBranches({ squad: squadId, cardId: targetCardId })[0];
      if (!confirmDiscard && branch && branch.state !== "merged" && branch.state !== "discarded") {
        return discardConfirmationRequired();
      }
      return archiveCardAndDiscardBranch({ git, ledger, now }, port, targetCardId, expectedUpdatedAt, branch);
    });
  if (!intent.gateArchived) {
    // Bind recovery to this snapshot before the first archive, including a lost response.
    await atomicWrite(intent.file, intent.key, { mode: 0o600 });
  }
  const errors: string[] = [];
  const gate = await cancelCard(cardId, intent.gateArchived ? undefined : updatedAt);
  if (!gate.ok) {
    if (!("archived" in gate) || !gate.archived) return gate;
    errors.push(`step ${stepId}: ${failureText(gate)}`);
  }
  const archivedDependents: string[] = [];
  for (const [depStepId, depCard] of dependents) {
    const res = await cancelCard(depCard.id, depCard.updatedAt);
    if (!res.ok) {
      errors.push(`step ${depStepId}: ${failureText(res)}`);
      continue;
    }
    archivedDependents.push(depStepId);
  }
  for (const dep of discardOnly) {
    const res = await cancelCard(dep.cardId);
    if (!res.ok) errors.push(`step ${dep.stepId}: ${failureText(res)}`);
  }
  if (errors.length) return fail(...errors);
  await rm(intent.file, { force: true });
  return { ok: true, stepId, run, ...(archivedDependents.length ? { archivedDependents } : {}) };
}

function discardConfirmationRequired() {
  return { ok: false as const, errors: ["Confirm cancellation to discard this workflow's worktrees and unmerged commits."], discardConfirmationRequired: true as const };
}

function cancellationPath(squadId: string, workflowId: string, cardId: string): string {
  const cardHash = createHash("sha256").update(cardId).digest("hex");
  return `${workflowRunPath(squadId, workflowId)}.cancel-${cardHash}`;
}

async function findCancellationBinding(
  squadId: string, workflow: SquadWorkflow, stepId: string, cards: readonly WorkflowBoardCard[], approvalId: string,
) {
  const revision = workflowRevision(workflow);
  for (const card of cards) {
    if (typeof card.id !== "string" || (card.metadata as { archivedAt?: unknown } | undefined)?.archivedAt === undefined) continue;
    const link = workflowLinkOfCard(card);
    if (!link || link.squadId !== squadId || link.workflowId !== workflow.id || link.stepId !== stepId || isDirectWorkflowCard(card, link)) continue;
    const stored = await readFile(cancellationPath(squadId, workflow.id, card.id), "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (!stored) continue;
    const saved: unknown = JSON.parse(stored);
    const updatedAt: unknown = Array.isArray(saved) ? saved[3] : undefined;
    if (typeof updatedAt !== "number" || !Number.isSafeInteger(updatedAt)) continue;
    const binding = { workflowId: workflow.id, stepId, run: link.run, revision, cardId: card.id, updatedAt };
    if (stored === approvalKey(binding) && workboardApprovalId(squadId, binding) === approvalId) return binding;
  }
}

async function decideWorkflowGate(
  deps: PanelActionDeps, manifest: SquadManifest, workflow: SquadWorkflow, step: SquadWorkflow["steps"][number], args: Record<string, unknown>, approve: boolean,
): Promise<PanelActionResult> {
  const ledger = deps.ledger;
  if (approve && (!ledger || ledger.unavailable)) {
    return { ok: false, errors: [`The approval record is unavailable: ${ledger?.unavailable ?? "no ledger"}`] };
  }
  const hostConfig = deps.readHostConfig?.();
  const { port } = resolveBoardPort(manifest, {
    run: deps.run,
    callGateway: deps.callGateway,
    hostConfig,
    readHostConfig: deps.readHostConfig,
    squadForMember: (id) => deps.registry?.byMember(id)?.manifest,
    ledger,
    workboard: deps.workboard,
    boardRegistry: deps.boardAdapters,
    stateDir: deps.boardStateDir,
    now: deps.now,
  });
  const board = await readBoardCards(deps.run, manifest.id, deps.callGateway, { board: port, includeArchived: true });
  if (!board.ok) {
    return { ok: false, errors: board.errors };
  }
  const stale = () => fail("This approval is out of date. Refresh the workflow to see the current step.");
  const retryId = str(args.approvalId);
  if (!approve && retryId) {
    try {
      const original = await findCancellationBinding(manifest.id, workflow, step.id, board.cards, retryId);
      if (!original) return stale();
      args = { ...args, ...original };
    } catch (error) {
      return fail(formatErrorMessage(error));
    }
  }
  const { state, gates } = await loadWorkflowRun(manifest, workflow, board.cards);
  const requestedRun = !approve && args.run !== state.run && Number.isSafeInteger(args.run)
    ? latestWorkflowCards(manifest.id, board.cards.filter((card) => workflowLinkOfCard(card)?.run === args.run), "workboard").get(workflow.id)
    : undefined;
  const decisionState = requestedRun?.cards.get(step.id)?.archived ? requestedRun : state;
  const binding = approvalBinding(workflow, decisionState, step.id);
  if ((typeof args.run === "number" && args.run !== binding.run) ||
      (typeof args.revision === "string" && args.revision !== binding.revision)) {
    return stale();
  }
  const gate = approve ? gates(ledger).gateFor(step) : undefined;
  if (gate?.state === "stale" || gate?.state === "unavailable") return { ok: false, errors: [gate.error] };
  if (gate?.state === "waiting") {
    return { ok: false, errors: [`${step.title} waits on: ${gate.waitingOn.join(", ")}`] };
  }
  const current = deps.getManifest();
  const latest = current?.id === manifest.id && listWorkflows(current).find((entry) => entry.id === workflow.id);
  const held = heldApproval(workflow, decisionState, step, binding.revision);
  if (!latest || workflowRevision(latest) !== binding.revision ||
      args.run !== binding.run || args.revision !== binding.revision || args.cardId !== binding.cardId) return stale();
  if (approve && held && args.updatedAt === binding.updatedAt && gate?.state === "needs-approval" && manifest.modelRouting !== "local-only") {
    const submitted = await submitPendingDecision(deps, manifest.id, held, true);
    if (submitted) return submitted;
  }
  if (!approve) {
    const card = decisionState.cards.get(step.id);
    const updatedAt = args.updatedAt;
    if (!card) return fail("Workboard could not find the held card to cancel.");
    if (typeof updatedAt !== "number" || !Number.isSafeInteger(updatedAt)) return stale();
    const file = cancellationPath(manifest.id, workflow.id, card.id);
    const key = approvalKey({ ...binding, updatedAt });
    try {
      if (card.archived && card.awaitingApproval && !card.direct && recordedWorkflowRevision([card]) === binding.revision) {
        if (await readFile(file, "utf8") !== key) return stale();
      } else if (!held || updatedAt !== binding.updatedAt) {
        return stale();
      }
      if (!ledger || ledger.unavailable) {
        return fail("The ledger that tracks branches is unavailable. Try again when it reconnects.");
      }
      const dependents = new Map<string, WorkflowStepCard>();
      const discardOnly: { stepId: string; cardId: string }[] = [];
      for (const id of transitiveDependents(workflow.steps, step.id)) {
        const dependent = decisionState.cards.get(id);
        if (!dependent) continue;
        if (decisionState !== state && !dependent.archived) return stale();
        if (dependent.archived) {
          const branch = ledger.listCardBranches({ squad: manifest.id, cardId: dependent.id })[0];
          if (branch?.state === "discarding") discardOnly.push({ stepId: id, cardId: dependent.id });
          continue;
        }
        if (dependent.updatedAt === undefined || dependent.status === "running" || dependent.status === "done") {
          return fail(`Step ${id} cannot be cancelled at its current revision and status. Refresh the workflow.`);
        }
        dependents.set(id, dependent);
      }
      const targets = [{ stepId: step.id, cardId: card.id }, ...Array.from(dependents, ([stepId, card]) => ({ stepId, cardId: card.id })), ...discardOnly];
      let needsDiscardConfirmation = false;
      for (const target of targets) {
        const branch = ledger.listCardBranches({ squad: manifest.id, cardId: target.cardId })[0];
        if (branch?.state === "merged") return fail(`Step ${target.stepId}: The branch has already merged; there is nothing to cancel.`);
        if (args.confirm !== true && branch && branch.state !== "discarded") needsDiscardConfirmation = true;
      }
      // A caller with a prompt resolver may submit a cancellation only after discard confirmation.
      if (held && manifest.modelRouting !== "local-only" && (!needsDiscardConfirmation || !deps.resolveWorkflowPrompt)) {
        const submitted = await submitPendingDecision(deps, manifest.id, held, false);
        if (submitted) return submitted;
      }
      if (needsDiscardConfirmation) return discardConfirmationRequired();
      return await cancelHeldGateAndDependents(
        port, dependents, step.id, binding.run, card.id, updatedAt,
        { file, key, gateArchived: card.archived },
        { ledger, git: deps.git ?? cliGitPort(), now: deps.now ?? Date.now, squadId: manifest.id },
        discardOnly, args.confirm === true,
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" && card.archived) return stale();
      return fail(formatErrorMessage(error));
    }
  }
  if (args.updatedAt !== binding.updatedAt || (binding.cardId !== null && !held)) return stale();
  const started = await startVerifiedWorkflow(deps, manifest, workflow, board.cards, {
    stepId: step.id,
    record: gate?.state === "needs-approval" ? () => ledger?.recordWorkflowApproval({
      squad: manifest.id,
      workflow: workflow.id,
      run: state.run,
      step: step.id,
      decision: "approved",
      binding: approvalKey(binding),
      via: deps.approvalVia ?? "tab",
      requested_by: null,
      at: (deps.now ?? Date.now)(),
    }) : undefined,
  });
  return started.ok ? { ...started, approved: { stepId: step.id, run: state.run } } : started;
}
