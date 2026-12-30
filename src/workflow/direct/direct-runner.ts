// Runs squad workflows directly through OpenClaw agent sessions across sandbox backends.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import type { WorkboardCardRecord, WorkboardPort } from "../../host/host-port.js";
import { withWriteLock } from "../../memory/fact-file.js";
import { listFirstClassMembers, listProjects, type SquadManifest, type SquadWorkflow, type SquadWorkflowStep } from "../../manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../../runners/claws-add-runner.js";
import { extractWorkerReply, WORKER_RESULT_INSTRUCTION } from "../../workboard/worker-result.js";
import { ensureVisibleRunSession } from "../../runners/run-session.js";
import { executionOwner, executionOwnerExited } from "../../runners/execution-owner.js";
import type { GatewayRpcCaller } from "../../runners/gateway-rpc.js";
import { failureText } from "../../values.js";
import type { AgentRunPort, LedgerStatus } from "../../ledger/ledger-types.js";
import { squadBudgetRefusal } from "../../ledger/member-budget.js";
import { verifyWorkflowRoutes } from "../../squad/routing/model-routing.js";
import { authorizedSharedHome, type SquadRegistry } from "../../squad/squad-registry.js";
import { deletedHostAgentReason, deletedWorkflowRunnerReason, usesOpenShellHandoff } from "../../host/host-sandbox.js";
import { boardPortFor } from "../../workboard/adapters/index.js";
import { buildBoardUpsert } from "../../workboard/board-spec.js";
import { missingRequiredOutputs } from "../../workboard/internal-board-attachments.js";
import { missingHandoffInputs } from "../../workboard/handoff-receipts.js";
import { artifactName, boardSupportsAttachments, directArtifactTransferIssue, INTERNAL_BOARD_HANDOFF_INSTRUCTION, transferNames } from "../artifacts.js";
import { workflowDirForAgent } from "../workflow-dirs.js";
import { directProjectIsolationError, isDirectApprovalStep, validateDirectWorkflow } from "./direct-validation.js";
import { submitPendingDecision, type PromptDeps } from "../approval-prompt.js";
import { DIRECT_WORKFLOW_CARD_LABEL, isDirectWorkflowCard, workflowHandoffLink, workflowLinkOfCard } from "../workflow-card-link.js";
import { workflowStartConflict } from "../workflow-revision.js";
import {
  DEFAULT_STEP_TIMEOUT_SECONDS, DIRECT_INTERRUPTED_MESSAGE, SAFE_RUN_ID_RE,
  directRunBinding, directRunStale, loadDirectWorkflowRun,
  readDirectRunCheckpointsForWorkflow, recoverDirectRun, runStatePath, saveRunState, saveRunStateIfActive,
  type DirectPendingApproval, type DirectStepState, type DirectWorkflowRunState,
} from "./direct-state.js";
import {
  WORKFLOW_APPROVAL_LABEL, activeWorkflowRunConflict, buildWorkflowStepCardSpec, isWorkflowApprovalHeld,
  latestWorkflowCards, openLobsterRunConflict, requiresWorkflowBoardCheck, withWorkflowRunLock, workflowCardLabels,
} from "../workflow-run.js";

export { directRunsDir, latestDirectRunNumber, loadDirectWorkflowRun } from "./direct-state.js";
export { validateDirectWorkflow } from "./direct-validation.js";
export type { DirectPendingApproval, DirectStepState, DirectWorkflowRunState } from "./direct-state.js";

const PRIOR_OUTPUT_CLIP_CHARS = 4000;

export type DirectStepRunResult =
  | { ok: true; stepId: string; runner: string; sessionKey: string; text: string; durationMs: number }
  | { ok: false; stepId: string; runner: string; sessionKey: string; error: string; durationMs: number };

export type DirectWorkflowResult =
  | {
      ok: true;
      engine: "direct";
      status: "ok" | "needs_approval" | "cancelled";
      runId: string;
      run: number;
      workflowId: string;
      steps: Record<string, DirectStepState>;
      completedSteps: string[];
      pendingApprovals: DirectPendingApproval[];
      decisionSent?: true;
      guidance: Array<{ stepId: string; runner: string; reason: string }>;
    }
  | {
      ok: false;
      engine: "direct";
      errors: string[];
      runId?: string;
      steps?: Record<string, DirectStepState>;
    };

export type DirectWorkflowOptions = {
  manifest: SquadManifest;
  manifestPath?: string;
  registry?: Pick<SquadRegistry, "byMember">;
  workflow: SquadWorkflow;
  run: ClawCommandRunner;
  callGateway?: GatewayRpcCaller;
  hostConfig?: unknown;
  /** Optional board port to mirror direct workflow step statuses and approval holds into. */
  board?: WorkboardPort;
  stateDir?: string;
  timeoutSeconds?: number;
  now?: () => number;
  ledger?: AgentRunPort & LedgerStatus;
  rememberRunRoute?: (runId: string, startedAt: number) => void;
};

export type ResumeDirectWorkflowOptions = DirectWorkflowOptions & PromptDeps & {
  runId: string;
  stepId?: string;
  approved: boolean;
};

/** Non-main, agent-scoped session key for one direct workflow step. */
export function directStepSessionKey(squadId: string, workflowId: string, run: number | string, stepId: string): string {
  return `clawsquads:${squadId}:wf:${workflowId}:r${run}:${stepId}`;
}

async function syncDirectStepCard(
  options: DirectWorkflowOptions,
  state: DirectWorkflowRunState,
  step: SquadWorkflowStep,
  update: { status: string; held?: boolean; summary?: string; sessionKey?: string; parents?: string[]; startedAt?: number },
  boardCardIds: Map<string, string>,
): Promise<boolean> {
  const board = options.board;
  if (!board) return false;
  try {
    const needs = update.parents ?? step.needs ?? [];
    const parentIds = needs
      .map((need) => boardCardIds.get(need))
      .filter((id): id is string => typeof id === "string");
    const handoff = boardSupportsAttachments(board) && usesOpenShellHandoff(options.manifest, options.hostConfig, options.workflow)
      ? "internal"
      : false;
    if (handoff && step.inputs?.length && parentIds.length !== needs.length) return false;
    const built = buildWorkflowStepCardSpec({
      manifest: options.manifest,
      hostConfig: options.hostConfig,
      sharedHome: authorizedSharedHome(options.registry, options.manifest, step.runner),
      workflow: options.workflow,
      step,
      run: state.run,
      parents: parentIds,
      holdStatus: update.held ? "blocked" : undefined,
      handoff,
      engine: "direct",
    });
    if (!built.ok) return false;
    let cardId = boardCardIds.get(step.id);
    if (!cardId) {
      const created = await board.createCard({ ...built.spec, status: update.status as typeof built.spec.status });
      if (!created.ok) return false;
      cardId = created.value.cardId;
      boardCardIds.set(step.id, cardId);
    }
    const labels = [...workflowCardLabels(options.workflow, step.id, Boolean(update.held)), DIRECT_WORKFLOW_CARD_LABEL];
    const patch: Record<string, unknown> = { status: update.status, labels };
    if (update.sessionKey) patch.sessionKey = update.sessionKey;
    if (update.startedAt !== undefined) patch.startedAt = update.startedAt;
    if (update.summary !== undefined) {
      patch.metadata = { automation: { summary: update.summary.slice(0, PRIOR_OUTPUT_CLIP_CHARS) } };
    }
    return (await board.updateCard({ id: cardId, patch })).ok;
  } catch {
    return false;
  }
}

async function ensureBoardReady(options: DirectWorkflowOptions): Promise<void> {
  if (!options.board) return;
  try {
    await options.board.upsertBoard(buildBoardUpsert(options.manifest, options.manifest.id));
  } catch {
    // Best-effort board naming.
  }
}

/** A Workboard run can use the same workflow, run number and step. Only the Direct key proves ownership. */
function directRunMirrorCards(state: DirectWorkflowRunState, cards: readonly WorkboardCardRecord[]): Map<string, string> {
  const ids = new Map<string, string>();
  for (const card of cards) {
    if ((card.metadata as { archivedAt?: unknown } | undefined)?.archivedAt !== undefined) continue;
    const link = workflowLinkOfCard(card);
    if (link?.engine !== "direct" || link.squadId !== state.squadId || link.workflowId !== state.workflowId || link.run !== state.run || typeof card.id !== "string") continue;
    ids.set(link.stepId, card.id);
  }
  return ids;
}

async function resumeBoardCards(options: DirectWorkflowOptions, state: DirectWorkflowRunState): Promise<Map<string, string>> {
  const listed = await options.board?.listCards(state.squadId, { includeArchived: false }).catch(() => undefined);
  return listed?.ok ? directRunMirrorCards(state, listed.value) : new Map();
}

async function closeDirectApprovalMirror(board: WorkboardPort | undefined, cardId: string | undefined, summary: string): Promise<void> {
  if (!board || !cardId) return;
  try {
    const shown = await board.showCard(cardId);
    if (!shown.ok || !isWorkflowApprovalHeld(shown.value) || typeof shown.value.updatedAt !== "number") return;
    const labels = Array.isArray(shown.value.labels) ? shown.value.labels.filter((label) => label !== WORKFLOW_APPROVAL_LABEL) : [];
    await board.updateCard({
      id: cardId, expectedUpdatedAt: shown.value.updatedAt,
      patch: { status: "blocked", labels: [...new Set([...labels, DIRECT_WORKFLOW_CARD_LABEL])], metadata: { automation: { summary } } },
    });
  } catch {
    // The saved run is already terminal. The board mirror is best-effort.
  }
}

export async function reconcileDirectMirrors(
  board: WorkboardPort, squadId: string, cards: WorkboardCardRecord[], interruptedRun?: DirectWorkflowRunState,
): Promise<WorkboardCardRecord[]> {
  const checkpoints = new Map<string, ReturnType<typeof loadDirectWorkflowRun>>();
  return Promise.all(cards.map(async (card) => {
    const metadata = card.metadata as { archivedAt?: unknown; automation?: Record<string, unknown> } | undefined;
    const recovered = card.status === "blocked" && metadata?.automation?.summary === DIRECT_INTERRUPTED_MESSAGE;
    if ((card.status !== "running" && !recovered) || typeof card.id !== "string" ||
        typeof card.updatedAt !== "number" || metadata?.archivedAt !== undefined) return card;
    const link = workflowLinkOfCard(card);
    if (!link && !recovered && !interruptedRun && isDirectWorkflowCard(card) && workflowHandoffLink(card)?.squadId === squadId) {
      const exec = card.execution as { ownerPid?: unknown; ownerStartedAt?: unknown } | undefined;
      if (!exec || !executionOwnerExited(exec)) return card;
      const at = Date.now(), patch = { status: "blocked", execution: { ...exec, finishedAt: at, error: DIRECT_INTERRUPTED_MESSAGE }, metadata: { automation: { summary: DIRECT_INTERRUPTED_MESSAGE } } };
      const updated = await board.updateCard({ id: card.id, expectedUpdatedAt: card.updatedAt, patch }).catch(() => undefined);
      return updated?.ok ? { ...card, ...patch, updatedAt: at > card.updatedAt ? at : card.updatedAt + 1, metadata: { ...(card.metadata as Record<string, unknown> | undefined), automation: { ...((card.metadata as { automation?: Record<string, unknown> } | undefined)?.automation), ...patch.metadata.automation } } } : card;
    }
    if (link?.engine !== "direct" || link.squadId !== squadId) return card;
    const runId = `${link.workflowId}-r${link.run}`;
    if (interruptedRun && interruptedRun.runId !== runId) return card;
    let checkpoint = checkpoints.get(runId);
    if (!checkpoint) {
      checkpoint = interruptedRun ? Promise.resolve(interruptedRun) : loadDirectWorkflowRun(squadId, runId).catch(() => undefined);
      checkpoints.set(runId, checkpoint);
    }
    const state = await checkpoint;
    if (state?.squadId !== squadId || state.runId !== runId ||
        (state.status !== "cancelled" && (recovered || state.status !== "interrupted"))) return card;
    const summary = state.status === "cancelled" ? "Cancelled by operator." : DIRECT_INTERRUPTED_MESSAGE;
    const at = Date.now(), patch = { status: "blocked", metadata: { automation: { summary } } };
    const updated = await board.updateCard({ id: card.id, expectedUpdatedAt: card.updatedAt, patch }).catch(() => undefined);
    return updated?.ok ? { ...card, status: patch.status, updatedAt: at > card.updatedAt ? at : card.updatedAt + 1, metadata: { ...metadata, automation: { ...metadata?.automation, ...patch.metadata.automation } } } : card;
  }));
}

export function formatDirectStepPrompt(params: {
  manifest: SquadManifest;
  hostConfig?: unknown;
  workflow: SquadWorkflow;
  step: SquadWorkflowStep;
  priorOutputs: Record<string, string>;
  cardId?: string;
  handoffInstruction?: string;
}): string {
  const { manifest, workflow, step, priorOutputs, cardId, handoffInstruction } = params;
  const describeFiles = (files: string[]) => (handoffInstruction
    ? files.map((file) => artifactName(manifest, file.replace(/\/$/, "")) ?? file)
    : files).join(", ");
  const project = workflow.project ? listProjects(manifest).find((entry) => entry.id === workflow.project) : undefined;
  const lines: string[] = [
    `Direct workflow step for squad \`${manifest.id}\`, workflow \`${workflow.id}\`, step \`${step.id}\`.`,
    `Task: ${step.title}`,
  ];
  if (cardId) lines.push(`Card ID: ${cardId}`);
  if (project) lines.push(`Project folder: ${project.path}`);
  if (!handoffInstruction) {
    const folder = workflowDirForAgent(manifest, workflow, params.hostConfig, step.runner);
    lines.push(`Workflow folder: ${folder} (briefs/, inputs/, runs/)`);
  }
  if (step.ephemeral) {
    lines.push(
      step.ephemeralMode === "context"
        ? `Consult lane \`${step.ephemeral}\` for private context via sessions_spawn (label "eph:${step.ephemeral}"), wait for its reply, then finish the step yourself.`
        : `Delegate this step to lane \`${step.ephemeral}\` via sessions_spawn (label "eph:${step.ephemeral}") with all inputs and output paths, wait for its reply, and verify what it produced.`,
    );
  }
  if (step.notes) lines.push(`Notes: ${step.notes}`);
  if (step.inputs?.length) lines.push(`Inputs: ${describeFiles(step.inputs)}`);
  if (step.outputs?.length) lines.push(`Outputs: ${describeFiles(step.outputs)}`);
  if (handoffInstruction) lines.push(handoffInstruction);
  if (step.check) lines.push(`Verify: ${step.check}`);
  const deps = Object.entries(priorOutputs).filter(([, text]) => text.trim().length > 0);
  if (deps.length) {
    lines.push("Prior step results:");
    for (const [depId, text] of deps) lines.push(`- ${depId}: ${text.length > PRIOR_OUTPUT_CLIP_CHARS ? `${text.slice(0, PRIOR_OUTPUT_CLIP_CHARS)}…` : text}`);
  }
  lines.push(handoffInstruction ? "Reply concisely with what you produced, including any file paths or verification results." : "Reply concisely with what you produced, including any file paths or verification results. No Workboard calls are needed.");
  lines.push(WORKER_RESULT_INSTRUCTION);
  return lines.join("\n");
}

/** Runs one standing member's workflow step directly via `openclaw agent --json`. */
export async function runDirectWorkflowStep(
  deps: Pick<DirectWorkflowOptions, "run" | "callGateway" | "timeoutSeconds" | "now" | "registry" | "hostConfig">,
  params: {
    manifest: SquadManifest;
    workflow: SquadWorkflow;
    step: SquadWorkflowStep;
    runNumber: number | string;
    priorOutputs?: Record<string, string>;
    cardId?: string;
    handoffInstruction?: string;
  },
): Promise<DirectStepRunResult> {
  const { manifest, workflow, step, runNumber } = params;
  const startedAt = (deps.now ?? Date.now)();
  const bareKey = directStepSessionKey(manifest.id, workflow.id, runNumber, step.id);
  const sessionKey = `agent:${step.runner}:${bareKey}`;
  const isolationError = directProjectIsolationError(manifest, workflow);
  if (isolationError) return { ok: false, stepId: step.id, runner: step.runner, sessionKey, error: isolationError, durationMs: 0 };
  const missingAgent = deletedHostAgentReason(deps.hostConfig, step.runner);
  if (missingAgent) return { ok: false, stepId: step.id, runner: step.runner, sessionKey, error: missingAgent, durationMs: 0 };
  if (!listFirstClassMembers(manifest).some((member) => member.id === step.runner) &&
      !authorizedSharedHome(deps.registry, manifest, step.runner)) {
    return {
      ok: false,
      stepId: step.id,
      runner: step.runner,
      sessionKey,
      error: `${JSON.stringify(step.runner)} is not a standing member of squad ${manifest.id}`,
      durationMs: Math.max(0, (deps.now ?? Date.now)() - startedAt),
    };
  }
  const message = formatDirectStepPrompt({
    manifest,
    hostConfig: deps.hostConfig,
    workflow,
    step,
    priorOutputs: params.priorOutputs ?? {},
    ...(params.cardId ? { cardId: params.cardId } : {}),
    ...(params.handoffInstruction ? { handoffInstruction: params.handoffInstruction } : {}),
  });
  const timeoutSeconds = deps.timeoutSeconds ?? DEFAULT_STEP_TIMEOUT_SECONDS;
  try {
    await ensureVisibleRunSession(deps.callGateway, { sessionKey, agentId: step.runner, prefix: workflow.name ?? workflow.id, title: step.title || step.id });
    const result = await deps.run(["agent", "--agent", step.runner, "--session-key", bareKey, "--message", message, "--json", "--timeout", String(timeoutSeconds)]);
    const durationMs = Math.max(0, (deps.now ?? Date.now)() - startedAt);
    const reply = extractWorkerReply(result, `step "${step.id}" (${step.runner})`);
    if ("error" in reply) {
      return { ok: false, stepId: step.id, runner: step.runner, sessionKey, error: reply.error, durationMs };
    }
    return { ok: true, stepId: step.id, runner: step.runner, sessionKey, text: reply.text, durationMs };
  } catch (error) {
    return {
      ok: false,
      stepId: step.id,
      runner: step.runner,
      sessionKey,
      error: formatErrorMessage(error),
      durationMs: Math.max(0, (deps.now ?? Date.now)() - startedAt),
    };
  }
}

function budgetRefusal(options: DirectWorkflowOptions, steps: SquadWorkflowStep[]): string | undefined {
  const runners = new Set(steps.map((step) => step.runner));
  return squadBudgetRefusal(options.manifest, options.ledger, (options.now ?? Date.now)(), runners, (id) => options.registry?.byMember(id)?.manifest);
}

/** `done` holds steps a resumed run already finished; their runners are not charged again. */
async function preflight(options: DirectWorkflowOptions, done: Record<string, unknown> = {}): Promise<{ waves: string[][] } | { errors: string[] }> {
  const { manifest, workflow } = options;
  const checked = validateDirectWorkflow(manifest, workflow);
  if (!checked.ok) return { errors: checked.errors };
  // Direct steps call agents without squad_assign, so the assign gate's budget check never sees them.
  const runnable = new Set(checked.runnableSteps);
  const pending = workflow.steps.filter((step) => runnable.has(step.id) && !Object.hasOwn(done, step.id));
  const missingRunner = deletedWorkflowRunnerReason(options.hostConfig, pending);
  if (missingRunner) return { errors: [missingRunner] };
  const budget = budgetRefusal(options, pending);
  if (budget) return { errors: [budget] };
  const transfer = directArtifactTransferIssue(manifest, workflow, options.hostConfig, { board: options.board, registry: options.registry });
  if (transfer) return { errors: [transfer.message] };
  try {
    await verifyWorkflowRoutes(manifest, workflow, options.run, options.hostConfig, options.callGateway, options.registry,
      manifest.modelRouting === "local-only" ? "gateway" : "config");
  } catch (error) {
    return { errors: [formatErrorMessage(error)] };
  }
  return { waves: checked.waves };
}

function runResult(
  state: DirectWorkflowRunState,
  status: "ok" | "cancelled" | "needs_approval",
  guidance: Array<{ stepId: string; runner: string; reason: string }>,
): Extract<DirectWorkflowResult, { ok: true }> {
  return {
    ok: true,
    engine: "direct",
    status,
    runId: state.runId,
    run: state.run,
    workflowId: state.workflowId,
    steps: { ...state.steps },
    completedSteps: Object.keys(state.steps).filter((id) => state.steps[id]?.status === "done"),
    pendingApprovals: status === "needs_approval" && state.pendingApproval ? [state.pendingApproval] : [],
    guidance,
  };
}

async function holdForApproval(
  options: DirectWorkflowOptions,
  state: DirectWorkflowRunState,
  step: SquadWorkflowStep,
  remaining: string[],
  stepById: Map<string, SquadWorkflowStep>,
  boardCardIds: Map<string, string>,
  guidance: Array<{ stepId: string; runner: string; reason: string }>,
  now: () => number,
): Promise<DirectWorkflowResult> {
  const pendingApproval: DirectPendingApproval = {
    stepId: step.id,
    title: step.title,
    prompt: step.approval!.prompt,
    runner: step.runner,
  };
  state.status = "needs_approval";
  state.pendingApproval = pendingApproval;
  state.updatedAt = now();
  const saved = await saveRunStateIfActive(state, options.stateDir, async () => {
    const previous = state.approvedSteps.at(-1);
    if (previous && remaining.includes(previous)) {
      await syncDirectStepCard(options, state, stepById.get(previous)!, { status: "blocked" }, boardCardIds);
    }
    await syncDirectStepCard(options, state, step, { status: "blocked", held: true }, boardCardIds);
  });
  return runResult(state, saved ? "needs_approval" : "cancelled", guidance);
}

async function executeWaves(
  options: DirectWorkflowOptions,
  state: DirectWorkflowRunState,
  waves: string[][],
  boardCardIds = new Map<string, string>(),
): Promise<DirectWorkflowResult> {
  const { manifest, workflow } = options;
  if (state.mirrorBoard === false) options = { ...options, board: undefined };
  const now = options.now ?? Date.now;
  const stepById = new Map(workflow.steps.map((step) => [step.id, step]));
  const ephemeralIds = new Set(manifest.ephemerals.map((profile) => profile.id));
  const approved = new Set(state.approvedSteps);
  const guidance: Array<{ stepId: string; runner: string; reason: string }> = [];
  const failWave = async (errors: string[], afterSave?: () => Promise<void>): Promise<DirectWorkflowResult> => {
    state.status = "failed";
    state.updatedAt = now();
    delete state.pendingApproval;
    if (!(await saveRunStateIfActive(state, options.stateDir, afterSave))) return runResult(state, "cancelled", guidance);
    return { ok: false, engine: "direct", errors, runId: state.runId, steps: { ...state.steps } };
  };
  await ensureBoardReady(options);

  for (const wave of waves) {
    const remaining = wave.filter((id) => !Object.hasOwn(state.steps, id));
    if (!remaining.length) continue;

    const gated = remaining.find((id) => {
      const step = stepById.get(id)!;
      return isDirectApprovalStep(step, ephemeralIds) && !approved.has(id);
    });
    if (gated) {
      return holdForApproval(options, state, stepById.get(gated)!, remaining, stepById, boardCardIds, guidance, now);
    }

    const runnable: SquadWorkflowStep[] = [];
    for (const id of remaining) {
      const step = stepById.get(id)!;
      if (ephemeralIds.has(step.runner)) {
        const reason = `runner ${JSON.stringify(step.runner)} is an ephemeral profile; spawn it manually with sessions_spawn.`;
        state.steps[id] = { status: "skipped", runner: step.runner, text: reason };
        guidance.push({ stepId: id, runner: step.runner, reason });
      } else {
        runnable.push(step);
      }
    }

    // The preceding wave can exhaust the budget after preflight but before this dispatch.
    const budget = budgetRefusal(options, runnable);
    if (budget) {
      const previousApproval = state.approvedSteps.at(-1);
      const mirrorId = previousApproval && boardCardIds.get(previousApproval);
      return failWave([budget], () => closeDirectApprovalMirror(options.board, mirrorId, budget));
    }
    const useHandoff = usesOpenShellHandoff(manifest, options.hostConfig, workflow);
    const waveStartedAt = now();
    const ready = await Promise.all(
      runnable.map((step) => {
        const bareKey = directStepSessionKey(manifest.id, workflow.id, state.run, step.id);
        return syncDirectStepCard(
          options,
          state,
          step,
          { status: "running", held: false, sessionKey: `agent:${step.runner}:${bareKey}`, startedAt: waveStartedAt },
          boardCardIds,
        );
      }),
    );

    const results = await Promise.all(
      runnable.map(async (step, index): Promise<DirectStepRunResult> => {
        const handoff = useHandoff && Boolean(step.inputs?.length || step.outputs?.length);
        if (handoff && !ready[index]) {
          const bareKey = directStepSessionKey(manifest.id, workflow.id, state.run, step.id);
          return {
            ok: false, stepId: step.id, runner: step.runner, sessionKey: `agent:${step.runner}:${bareKey}`,
            error: "Could not initialize the required handoff card.", durationMs: 0,
          };
        }
        const priorOutputs: Record<string, string> = {};
        for (const need of step.needs ?? []) {
          const text = Object.hasOwn(state.steps, need) ? state.steps[need]?.text : undefined;
          if (text) priorOutputs[need] = text;
        }
        const cardId = boardCardIds.get(step.id);
        const handoffInstruction = handoff ? INTERNAL_BOARD_HANDOFF_INSTRUCTION : undefined;
        return runDirectWorkflowStep(
          { run: options.run, callGateway: options.callGateway, timeoutSeconds: options.timeoutSeconds, now, registry: options.registry, hostConfig: options.hostConfig },
          { manifest, workflow, step, runNumber: state.run, priorOutputs, ...(cardId ? { cardId } : {}), ...(handoffInstruction ? { handoffInstruction } : {}) },
        );
      }),
    );

    const errors: string[] = [];
    for (const raw of results) {
      const step = stepById.get(raw.stepId)!;
      let res = raw;
      const cardId = boardCardIds.get(raw.stepId);
      if (raw.ok && useHandoff && options.board && cardId && (step.inputs?.length || step.outputs?.length)) {
        const shown = await options.board.showCard(cardId).catch(() => undefined);
        const inputs = transferNames(manifest, step.inputs);
        const unread = shown?.ok ? missingHandoffInputs(shown.value, inputs) : inputs;
        const missing = shown?.ok ? missingRequiredOutputs(shown.value, waveStartedAt) : step.outputs ?? [];
        if (unread.length || missing.length) {
          res = {
            ok: false,
            stepId: raw.stepId,
            runner: raw.runner,
            sessionKey: raw.sessionKey,
            error: unread.length
              ? `Read required handoff input(s) with squad_handoff: ${unread.join(", ")}.`
              : `Missing required handoff output(s): ${missing.join(", ")}. Publish them with squad_handoff (action="write").`,
            durationMs: raw.durationMs,
          };
        }
      }
      if (res.ok) {
        const synced = await syncDirectStepCard(
          options,
          state,
          step,
          { status: "done", held: false, sessionKey: res.sessionKey, summary: res.text },
          boardCardIds,
        );
        if (!synced && useHandoff && step.outputs?.length) {
          res = { ...res, ok: false, error: "Could not finish the required handoff card." };
        }
      }
      if (res.ok) {
        state.steps[res.stepId] = {
          status: "done",
          runner: res.runner,
          sessionKey: res.sessionKey,
          text: res.text,
          durationMs: res.durationMs,
        };
      } else {
        state.steps[res.stepId] = {
          status: "failed",
          runner: res.runner,
          sessionKey: res.sessionKey,
          error: res.error,
          durationMs: res.durationMs,
        };
        errors.push(`${res.stepId}: ${res.error}`);
        await syncDirectStepCard(
          options,
          state,
          step,
          { status: "blocked", held: false, sessionKey: res.sessionKey, summary: res.error },
          boardCardIds,
        );
      }
    }
    if (errors.length) return failWave(errors);
    state.updatedAt = now();
    if (!(await saveRunStateIfActive(state, options.stateDir))) return runResult(state, "cancelled", guidance);
  }

  state.status = "ok";
  delete state.pendingApproval;
  state.updatedAt = now();
  const saved = await saveRunStateIfActive(state, options.stateDir);
  return runResult(state, saved ? "ok" : "cancelled", guidance);
}

/** Starts a new direct (Workboard-free) workflow run. */
export async function runDirectWorkflow(options: DirectWorkflowOptions): Promise<DirectWorkflowResult> {
  const checked = await preflight(options);
  if ("errors" in checked) return { ok: false, engine: "direct", errors: checked.errors };
  const now = (options.now ?? Date.now)();
  const { manifest, workflow, board, stateDir } = options;
  const allocated = await withWorkflowRunLock(manifest.id, workflow.id, async () => {
    const stale = await workflowStartConflict(manifest, options.manifestPath);
    if (stale) return { ok: false as const, error: stale };
    const lobsterConflict = await openLobsterRunConflict(undefined, manifest.id, workflow.id);
    if (lobsterConflict) return { ok: false as const, error: lobsterConflict };
    const checkBoard = board ?? boardPortFor(manifest, {
      run: options.run, callGateway: options.callGateway, hostConfig: options.hostConfig, readOnly: true,
    });
    const listed = await checkBoard.listCards(manifest.id, { includeArchived: true, snapshot: true }).catch(() => undefined);
    if ((!board || !listed?.ok) && usesOpenShellHandoff(manifest, options.hostConfig, workflow) &&
        workflow.steps.some((step) => step.inputs?.length || step.outputs?.length)) {
      return { ok: false as const, error: "The board is unavailable for this workflow's artifact handoffs." };
    }
    if (!listed?.ok && requiresWorkflowBoardCheck(manifest, workflow, options.manifestPath, board)) {
      return { ok: false as const, error: "Cannot verify active workflow runs. " + (listed ? failureText(listed) : "Workboard unavailable.") };
    }
    const checkpoints = await readDirectRunCheckpointsForWorkflow(manifest, workflow, stateDir, now);
    const conflict = activeWorkflowRunConflict(manifest, workflow, listed?.ok ? listed.value : [], checkpoints);
    if (conflict) return { ok: false as const, error: conflict };
    const boardRun = listed?.ok ? latestWorkflowCards(manifest.id, listed.value).get(workflow.id)?.run ?? 0 : 0;
    const run = Math.max(boardRun, (await checkpoints.latestRunNumbers()).get(workflow.id) ?? 0) + 1;
    const started: DirectWorkflowRunState = {
      runId: `${options.workflow.id}-r${run}`,
      squadId: options.manifest.id,
      workflowId: options.workflow.id,
      ...directRunBinding(manifest, workflow),
      run,
      status: "running",
      ...executionOwner,
      ...(!board || !listed?.ok ? { mirrorBoard: false as const } : {}),
      approvedSteps: [],
      steps: {},
      createdAt: now,
      updatedAt: now,
    };
    await saveRunState(started, options.stateDir);
    options.rememberRunRoute?.(started.runId, now);
    return { ok: true as const, state: started };
  });
  if (!allocated.ok) return { ok: false, engine: "direct", errors: [allocated.error] };
  return executeWaves(options, allocated.state, checked.waves);
}

/** Approves or cancels a paused direct workflow run and continues remaining waves. */
export async function resumeDirectWorkflow(options: ResumeDirectWorkflowOptions): Promise<DirectWorkflowResult> {
  if (!SAFE_RUN_ID_RE.test(options.runId)) return { ok: false, engine: "direct", errors: ["Invalid direct workflow run ID."] };
  const file = runStatePath(options.manifest.id, options.runId, options.stateDir);
  const claim = await withWriteLock(file, () => claimDirectWorkflow(options));
  return "waves" in claim ? executeWaves(options, claim.state, claim.waves, claim.boardCardIds) : claim;
}

async function claimDirectWorkflow(
  options: ResumeDirectWorkflowOptions,
): Promise<DirectWorkflowResult | { state: DirectWorkflowRunState; waves: string[][]; boardCardIds: Map<string, string> }> {
  const state = await loadDirectWorkflowRun(options.manifest.id, options.runId, options.stateDir);
  if (!state) return { ok: false, engine: "direct", errors: [`No direct workflow run ${JSON.stringify(options.runId)} in squad ${options.manifest.id}`] };
  if (state.workflowId !== options.workflow.id) {
    return { ok: false, engine: "direct", errors: [`Run ${JSON.stringify(options.runId)} belongs to workflow ${state.workflowId}, not ${options.workflow.id}`] };
  }
  const now = (options.now ?? Date.now)();
  await recoverDirectRun(state, now, options.stateDir);
  const interrupted = state.status === "interrupted";
  const pending = state.pendingApproval;
  if (interrupted && options.approved) return { ok: false, engine: "direct", errors: [DIRECT_INTERRUPTED_MESSAGE], runId: state.runId };
  if (!interrupted && (state.status !== "needs_approval" || !pending)) {
    return { ok: false, engine: "direct", errors: [`Run ${JSON.stringify(options.runId)} is not waiting for approval (status: ${state.status})`] };
  }
  if (pending && options.stepId && options.stepId !== pending.stepId) {
    return { ok: false, engine: "direct", errors: [`Run ${JSON.stringify(options.runId)} is waiting on step ${pending.stepId}, not ${options.stepId}`] };
  }
  const stale = directRunStale(state, directRunBinding(options.manifest, options.workflow));
  if (options.approved && stale) {
    return { ok: false, engine: "direct", errors: ["The workflow changed. Cancel this run and review the updated workflow."] };
  }
  // A retry addressed only to the run could release the next approval in the same wave.
  if (options.approved && !options.stepId) {
    const ephemeralIds = new Set(options.manifest.ephemerals.map((profile) => profile.id));
    if (options.workflow.steps.filter((step) => isDirectApprovalStep(step, ephemeralIds)).length > 1) {
      return { ok: false, engine: "direct", errors: [`This run has multiple gates. Review and specify the pending step ${pending!.stepId}.`] };
    }
  }
  // Bind the validated decision to the checkpoint under the same lock as the claim.
  if (pending && !interrupted && !stale && options.manifest.modelRouting !== "local-only") {
    const submitted = await submitPendingDecision(options, state.squadId, {
      ...pending, runId: state.runId, run: state.run, workflowId: state.workflowId, requestedAt: state.updatedAt, stale,
    }, options.approved);
    if (submitted) return submitted.ok
      ? { ...runResult(state, "needs_approval", []), decisionSent: true }
      : { ...submitted, engine: "direct" };
  }
  const board = state.mirrorBoard === false ? undefined : options.board;
  const boardCardIds = !board || interrupted ? new Map<string, string>() : await resumeBoardCards(options, state);
  if (!options.approved) {
    const mirrorId = pending && boardCardIds.get(pending.stepId);
    state.status = "cancelled";
    delete state.pendingApproval;
    state.updatedAt = now;
    await saveRunState(state, options.stateDir);
    if (interrupted && board) {
      const listed = await board.listCards(state.squadId, { includeArchived: false }).catch(() => undefined);
      if (listed?.ok) await reconcileDirectMirrors(board, state.squadId, listed.value, state);
    }
    await closeDirectApprovalMirror(options.board, mirrorId, "Cancelled by operator.");
    return runResult(state, "cancelled", []);
  }
  const checked = await preflight(options, state.steps);
  if ("errors" in checked) return { ok: false, engine: "direct", errors: checked.errors };
  state.approvedSteps = [...new Set([...state.approvedSteps, pending!.stepId])];
  delete state.pendingApproval;
  state.status = "running";
  Object.assign(state, executionOwner);
  state.updatedAt = now;
  await saveRunState(state, options.stateDir);
  return { state, waves: checked.waves, boardCardIds };
}
