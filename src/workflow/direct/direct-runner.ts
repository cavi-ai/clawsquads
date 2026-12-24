// Runs squad workflows directly through OpenClaw agent sessions with zero Workboard dependency.
// Works on OpenShell, Docker, Podman, or unsandboxed hosts without invoking workspace-authority.ts.
import fs from "node:fs/promises";
import path from "node:path";

import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { resolveStateDir } from "../../../api.js";
import type { WorkboardPort } from "../../host/host-port.js";
import { atomicWrite, withWriteLock } from "../../memory/fact-file.js";
import {
  listFirstClassMembers,
  listProjects,
  type SquadManifest,
  type SquadWorkflow,
  type SquadWorkflowStep,
} from "../../manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../../runners/claws-add-runner.js";
import { extractAgentReply } from "../../runners/ask-coordinator.js";
import type { GatewayRpcCaller } from "../../runners/gateway-rpc.js";
import { acpDispatchIssue, needsDispatchCheck } from "../../squad/member-runtime.js";
import { verifyWorkflowRoutes } from "../../squad/routing/model-routing.js";
import { computeWaves, workboardDependencyErrors } from "../../tab-rules/workflow-waves.js";
import { buildBoardUpsert } from "../../workboard/board-spec.js";
import { directArtifactTransferIssue } from "../artifacts.js";
import type { WorkflowEngineValidation } from "../engine-adapter.js";
import { DIRECT_WORKFLOW_CARD_LABEL, isDirectWorkflowCard, workflowLinkOfCard } from "../workflow-card-link.js";
import {
  WORKFLOW_APPROVAL_LABEL,
  buildWorkflowStepCardSpec,
  isWorkflowApprovalHeld,
  latestWorkflowCards,
  recordedWorkflowRevision,
  withWorkflowRunLock,
  workflowCardLabels,
  workflowRevision,
} from "../workflow-run.js";

const DEFAULT_STEP_TIMEOUT_SECONDS = 600;
const PRIOR_OUTPUT_CLIP_CHARS = 4000;
const OWNER_ONLY = { mode: 0o600, dirMode: 0o700 } as const;
const SAFE_RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export type DirectStepState = {
  status: "done" | "failed" | "skipped";
  runner: string;
  sessionKey?: string;
  text?: string;
  error?: string;
  durationMs?: number;
};

export type DirectPendingApproval = {
  stepId: string;
  title: string;
  prompt: string;
  runner: string;
};

export type DirectWorkflowRunState = {
  runId: string;
  squadId: string;
  workflowId: string;
  revision: string;
  run: number;
  status: "running" | "needs_approval" | "ok" | "failed" | "cancelled";
  /** This run started without a board and has no mirrors to update. */
  mirrorBoard?: false;
  approvedSteps: string[];
  pendingApproval?: DirectPendingApproval;
  steps: Record<string, DirectStepState>;
  createdAt: number;
  updatedAt: number;
};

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
  workflow: SquadWorkflow;
  run: ClawCommandRunner;
  callGateway?: GatewayRpcCaller;
  hostConfig?: unknown;
  /** Optional board port to mirror direct workflow step statuses and approval holds into. */
  board?: WorkboardPort;
  stateDir?: string;
  timeoutSeconds?: number;
  now?: () => number;
};

export type ResumeDirectWorkflowOptions = DirectWorkflowOptions & {
  runId: string;
  stepId?: string;
  approved: boolean;
};

/** Non-main, agent-scoped session key for one direct workflow step. */
export function directStepSessionKey(squadId: string, workflowId: string, run: number | string, stepId: string): string {
  return `clawsquads:${squadId}:wf:${workflowId}:r${run}:${stepId}`;
}

export function directRunsDir(squadId: string, stateDirOverride?: string): string {
  return path.join(stateDirOverride ?? path.join(resolveStateDir(), "clawsquads", "direct"), squadId);
}

function runStatePath(squadId: string, runId: string, stateDirOverride?: string): string {
  return path.join(directRunsDir(squadId, stateDirOverride), `${runId}.json`);
}

async function directRunFiles(squadId: string, stateDir?: string): Promise<string[]> {
  try {
    return (await fs.readdir(directRunsDir(squadId, stateDir))).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export async function latestDirectRunNumber(squadId: string, workflowId: string, stateDir?: string): Promise<number> {
  const prefix = `${workflowId}-r`;
  let latest = 0;
  for (const id of await directRunFiles(squadId, stateDir)) {
    if (!id.startsWith(prefix)) continue;
    const run = Number(id.slice(prefix.length));
    if (Number.isSafeInteger(run) && run > latest) latest = run;
  }
  return latest;
}

async function saveRunState(state: DirectWorkflowRunState, stateDirOverride?: string): Promise<void> {
  await atomicWrite(runStatePath(state.squadId, state.runId, stateDirOverride), `${JSON.stringify(state, null, 2)}\n`, OWNER_ONLY);
}

async function syncDirectStepCard(
  options: DirectWorkflowOptions,
  state: DirectWorkflowRunState,
  step: SquadWorkflowStep,
  update: { status: string; held?: boolean; summary?: string; sessionKey?: string; parents?: string[] },
  boardCardIds: Map<string, string>,
): Promise<void> {
  const board = options.board;
  if (!board) return;
  try {
    const parentIds = (update.parents ?? step.needs ?? [])
      .map((need) => boardCardIds.get(need))
      .filter((id): id is string => typeof id === "string");
    const built = buildWorkflowStepCardSpec({
      manifest: options.manifest,
      workflow: options.workflow,
      step,
      run: state.run,
      parents: parentIds,
      holdStatus: update.held ? "blocked" : undefined,
      handoff: false,
      engine: "direct",
    });
    if (!built.ok) return;
    let cardId = boardCardIds.get(step.id);
    if (!cardId) {
      const created = await board.createCard({ ...built.spec, status: update.status as typeof built.spec.status });
      if (!created.ok) return;
      cardId = created.value.cardId;
      boardCardIds.set(step.id, cardId);
    }
    const labels = [...workflowCardLabels(options.workflow, step.id, Boolean(update.held)), DIRECT_WORKFLOW_CARD_LABEL];
    const patch: Record<string, unknown> = { status: update.status, labels };
    if (update.sessionKey) patch.sessionKey = update.sessionKey;
    if (update.summary !== undefined) {
      patch.metadata = { automation: { summary: update.summary.slice(0, PRIOR_OUTPUT_CLIP_CHARS) } };
    }
    await board.updateCard({ id: cardId, patch });
  } catch {
    // Mirroring step progress onto the board is best-effort and must never abort a direct run.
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

export async function loadDirectWorkflowRun(
  squadId: string,
  runId: string,
  stateDirOverride?: string,
): Promise<DirectWorkflowRunState | undefined> {
  if (!SAFE_RUN_ID_RE.test(runId)) return undefined;
  try {
    return JSON.parse(await fs.readFile(runStatePath(squadId, runId, stateDirOverride), "utf8")) as DirectWorkflowRunState;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export type SavedDirectApproval = DirectPendingApproval & { workflowId: string; runId: string; run: number; stale: boolean };

/** The same approval checkpoint survives both a browser reload and a run without board mirrors. */
export async function readDirectApprovals(manifest: SquadManifest, stateDir?: string): Promise<SavedDirectApproval[]> {
  const workflows = new Map((manifest.workflows ?? []).map((workflow) => [workflow.id, workflowRevision(workflow)]));
  if (!workflows.size) return [];
  const pending: SavedDirectApproval[] = [];
  for (const id of await directRunFiles(manifest.id, stateDir)) {
    const state = await loadDirectWorkflowRun(manifest.id, id, stateDir).catch(error => {
      // A damaged checkpoint must not hide approvals belonging to other runs.
      if (error instanceof SyntaxError) return undefined;
      throw error;
    });
    const revision = state && workflows.get(state.workflowId);
    if (!state || !revision || state.squadId !== manifest.id || state.runId !== id || state.status !== "needs_approval" || !state.pendingApproval) continue;
    pending.push({ ...state.pendingApproval, workflowId: state.workflowId, runId: id, run: state.run, stale: state.revision !== revision });
  }
  return pending.sort((a, b) => b.run - a.run);
}

/** Find mirrors owned by this checkpoint. A legacy held card was written after the checkpoint. */
async function resumeBoardCards(options: DirectWorkflowOptions, state: DirectWorkflowRunState): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  const listed = await options.board?.listCards(state.squadId, { includeArchived: false }).catch(() => undefined);
  if (!listed?.ok) return ids;
  for (const card of listed.value) {
    const link = workflowLinkOfCard(card);
    if (!link || link.squadId !== state.squadId || link.workflowId !== state.workflowId || link.run !== state.run || typeof card.id !== "string") continue;
    const legacyHold = state.pendingApproval?.stepId === link.stepId && card.agentId === state.pendingApproval.runner &&
      isWorkflowApprovalHeld(card) && typeof card.createdAt === "number" && card.createdAt >= state.updatedAt &&
      recordedWorkflowRevision([card]) === state.revision;
    if (isDirectWorkflowCard(card, link) || (legacyHold && !ids.has(link.stepId))) ids.set(link.stepId, card.id);
  }
  return ids;
}

async function cancelDirectMirror(board: WorkboardPort | undefined, cardId: string | undefined): Promise<void> {
  if (!board || !cardId) return;
  try {
    const shown = await board.showCard(cardId);
    if (!shown.ok || !isWorkflowApprovalHeld(shown.value) || typeof shown.value.updatedAt !== "number") return;
    const labels = Array.isArray(shown.value.labels) ? shown.value.labels.filter((label) => label !== WORKFLOW_APPROVAL_LABEL) : [];
    await board.updateCard({
      id: cardId, expectedUpdatedAt: shown.value.updatedAt,
      patch: { status: "blocked", labels: [...new Set([...labels, DIRECT_WORKFLOW_CARD_LABEL])], metadata: { automation: { summary: "Cancelled by operator." } } },
    });
  } catch {
    // The saved run is already cancelled. The board mirror is best-effort.
  }
}

export function formatDirectStepPrompt(params: {
  manifest: SquadManifest;
  workflow: SquadWorkflow;
  step: SquadWorkflowStep;
  priorOutputs: Record<string, string>;
}): string {
  const { manifest, workflow, step, priorOutputs } = params;
  const project = workflow.project ? listProjects(manifest).find((entry) => entry.id === workflow.project) : undefined;
  const lines: string[] = [
    `Direct workflow step for squad \`${manifest.id}\`, workflow \`${workflow.id}\`, step \`${step.id}\`.`,
    `Task: ${step.title}`,
  ];
  if (project) lines.push(`Project folder: ${project.path}`);
  if (step.ephemeral) {
    lines.push(
      step.ephemeralMode === "context"
        ? `Consult lane \`${step.ephemeral}\` for private context via sessions_spawn (label "eph:${step.ephemeral}"), wait for its reply, then finish the step yourself.`
        : `Delegate this step to lane \`${step.ephemeral}\` via sessions_spawn (label "eph:${step.ephemeral}") with all inputs and output paths, wait for its reply, and verify what it produced.`,
    );
  }
  if (step.notes) lines.push(`Notes: ${step.notes}`);
  if (step.inputs?.length) lines.push(`Inputs: ${step.inputs.join(", ")}`);
  if (step.outputs?.length) lines.push(`Outputs: ${step.outputs.join(", ")}`);
  if (step.check) lines.push(`Verify: ${step.check}`);
  const deps = Object.entries(priorOutputs).filter(([, text]) => text.trim().length > 0);
  if (deps.length) {
    lines.push("Prior step results:");
    for (const [depId, text] of deps) {
      const clipped = text.length > PRIOR_OUTPUT_CLIP_CHARS ? `${text.slice(0, PRIOR_OUTPUT_CLIP_CHARS)}…` : text;
      lines.push(`- ${depId}: ${clipped}`);
    }
  }
  lines.push("Reply concisely with what you produced, including any file paths or verification results. No Workboard calls are needed.");
  return lines.join("\n");
}

/** Runs one standing member's workflow step directly via `openclaw agent --json`. */
export async function runDirectWorkflowStep(
  deps: { run: ClawCommandRunner; timeoutSeconds?: number; now?: () => number },
  params: {
    manifest: SquadManifest;
    workflow: SquadWorkflow;
    step: SquadWorkflowStep;
    runNumber: number | string;
    priorOutputs?: Record<string, string>;
  },
): Promise<DirectStepRunResult> {
  const { manifest, workflow, step, runNumber } = params;
  const startedAt = (deps.now ?? Date.now)();
  const bareKey = directStepSessionKey(manifest.id, workflow.id, runNumber, step.id);
  const sessionKey = `agent:${step.runner}:${bareKey}`;
  if (!listFirstClassMembers(manifest).some((member) => member.id === step.runner)) {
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
    workflow,
    step,
    priorOutputs: params.priorOutputs ?? {},
  });
  const timeoutSeconds = deps.timeoutSeconds ?? DEFAULT_STEP_TIMEOUT_SECONDS;
  try {
    const result = await deps.run([
      "agent",
      "--agent", step.runner,
      "--session-key", bareKey,
      "--message", message,
      "--json",
      "--timeout", String(timeoutSeconds),
    ]);
    const durationMs = Math.max(0, (deps.now ?? Date.now)() - startedAt);
    const reply = extractAgentReply(result, `step "${step.id}" (${step.runner})`);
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

/** Dry run, initial dispatch and approval all check the same graph and roster. */
export function validateDirectWorkflow(manifest: SquadManifest, workflow: SquadWorkflow): WorkflowEngineValidation {
  const ephemeralIds = new Set(manifest.ephemerals.map((profile) => profile.id));
  const errors = workboardDependencyErrors(workflow.steps, ephemeralIds);
  if (workflow.steps.length === 0) errors.push(`workflow ${JSON.stringify(workflow.id)} has no steps`);
  const standing = new Set(listFirstClassMembers(manifest).map(member => member.id));
  for (const step of workflow.steps) {
    if (!standing.has(step.runner) && !ephemeralIds.has(step.runner)) {
      errors.push(`step ${JSON.stringify(step.id)} names unknown runner ${JSON.stringify(step.runner)} in squad ${manifest.id}`);
    }
  }
  if (workflow.project && !listProjects(manifest).some((entry) => entry.id === workflow.project)) {
    errors.push(`workflow ${JSON.stringify(workflow.id)} names unknown project ${JSON.stringify(workflow.project)}`);
  }
  if (errors.length) return { ok: false, errors };
  let waves: string[][];
  try {
    waves = computeWaves(workflow.steps);
  } catch (error) {
    return { ok: false, errors: [formatErrorMessage(error)] };
  }
  const stepById = new Map(workflow.steps.map((step) => [step.id, step]));
  const runnableSteps = waves.flat().filter((id) => !ephemeralIds.has(stepById.get(id)!.runner));
  const approvalSteps = runnableSteps.filter((id) => Boolean(stepById.get(id)?.approval));
  const warnings = workflow.steps
    .filter((step) => ephemeralIds.has(step.runner))
    .map((step) => `step ${JSON.stringify(step.id)} uses ephemeral profile ${JSON.stringify(step.runner)} and runs manually`);
  return { ok: true, waves, approvalSteps, runnableSteps, ...(warnings.length ? { warnings } : {}) };
}

async function preflight(options: DirectWorkflowOptions): Promise<{ waves: string[][] } | { errors: string[] }> {
  const { manifest, workflow } = options;
  const checked = validateDirectWorkflow(manifest, workflow);
  if (!checked.ok) return { errors: checked.errors };
  const transfer = directArtifactTransferIssue(manifest, workflow, options.hostConfig);
  if (transfer) return { errors: [transfer.message] };
  if (needsDispatchCheck(manifest)) {
    try {
      if (manifest.modelRouting === "local-only") {
        await verifyWorkflowRoutes(manifest, workflow, options.run, options.hostConfig, options.callGateway);
      } else {
        const issue = await acpDispatchIssue(manifest, workflow.steps.map((step) => step.runner), options.hostConfig, "config");
        if (issue) return { errors: [issue] };
      }
    } catch (error) {
      return { errors: [formatErrorMessage(error)] };
    }
  }
  return { waves: checked.waves };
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
  await ensureBoardReady(options);

  for (const wave of waves) {
    const remaining = wave.filter((id) => !Object.hasOwn(state.steps, id));
    if (!remaining.length) continue;

    const gated = remaining.find((id) => {
      const step = stepById.get(id)!;
      return Boolean(step.approval) && !ephemeralIds.has(step.runner) && !approved.has(id);
    });
    if (gated) {
      const step = stepById.get(gated)!;
      const pendingApproval: DirectPendingApproval = {
        stepId: step.id,
        title: step.title,
        prompt: step.approval!.prompt,
        runner: step.runner,
      };
      state.status = "needs_approval";
      state.pendingApproval = pendingApproval;
      state.updatedAt = now();
      // A resume can see this checkpoint immediately. Finish mirroring the hold before
      // letting it claim the step, or a slow board can overwrite the completed card.
      const file = runStatePath(state.squadId, state.runId, options.stateDir);
      await withWriteLock(file, async () => {
        await saveRunState(state, options.stateDir);
        // Another gate can hold this wave after a peer was already approved.
        const previous = state.approvedSteps.at(-1);
        if (previous && remaining.includes(previous)) {
          await syncDirectStepCard(options, state, stepById.get(previous)!, { status: "blocked" }, boardCardIds);
        }
        await syncDirectStepCard(options, state, step, { status: "blocked", held: true }, boardCardIds);
      });
      return {
        ok: true,
        engine: "direct",
        status: "needs_approval",
        runId: state.runId,
        run: state.run,
        workflowId: workflow.id,
        steps: { ...state.steps },
        completedSteps: Object.keys(state.steps).filter((id) => state.steps[id]?.status === "done"),
        pendingApprovals: [pendingApproval],
        guidance,
      };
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

    await Promise.all(
      runnable.map((step) => {
        const bareKey = directStepSessionKey(manifest.id, workflow.id, state.run, step.id);
        return syncDirectStepCard(
          options,
          state,
          step,
          { status: "running", held: false, sessionKey: `agent:${step.runner}:${bareKey}` },
          boardCardIds,
        );
      }),
    );

    const results = await Promise.all(
      runnable.map((step) => {
        const priorOutputs: Record<string, string> = {};
        for (const need of step.needs ?? []) {
          const text = state.steps[need]?.text;
          if (text) priorOutputs[need] = text;
        }
        return runDirectWorkflowStep(
          { run: options.run, timeoutSeconds: options.timeoutSeconds, now },
          { manifest, workflow, step, runNumber: state.run, priorOutputs },
        );
      }),
    );

    const errors: string[] = [];
    for (const res of results) {
      const step = stepById.get(res.stepId)!;
      if (res.ok) {
        state.steps[res.stepId] = {
          status: "done",
          runner: res.runner,
          sessionKey: res.sessionKey,
          text: res.text,
          durationMs: res.durationMs,
        };
        await syncDirectStepCard(
          options,
          state,
          step,
          { status: "done", held: false, sessionKey: res.sessionKey, summary: res.text },
          boardCardIds,
        );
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
    state.updatedAt = now();
    if (errors.length) {
      state.status = "failed";
      delete state.pendingApproval;
      await saveRunState(state, options.stateDir);
      return { ok: false, engine: "direct", errors, runId: state.runId, steps: { ...state.steps } };
    }
    await saveRunState(state, options.stateDir);
  }

  state.status = "ok";
  delete state.pendingApproval;
  state.updatedAt = now();
  await saveRunState(state, options.stateDir);
  return {
    ok: true,
    engine: "direct",
    status: "ok",
    runId: state.runId,
    run: state.run,
    workflowId: workflow.id,
    steps: { ...state.steps },
    completedSteps: Object.keys(state.steps).filter((id) => state.steps[id]?.status === "done"),
    pendingApprovals: [],
    guidance,
  };
}

/** Starts a new direct (Workboard-free) workflow run. */
export async function runDirectWorkflow(options: DirectWorkflowOptions): Promise<DirectWorkflowResult> {
  const checked = await preflight(options);
  if ("errors" in checked) return { ok: false, engine: "direct", errors: checked.errors };
  const now = (options.now ?? Date.now)();
  const { manifest, workflow, board, stateDir } = options;
  const state = await withWorkflowRunLock(manifest.id, workflow.id, async () => {
    const listed = await board?.listCards(manifest.id, { includeArchived: true }).catch(() => undefined);
    const boardRun = listed?.ok ? latestWorkflowCards(manifest.id, listed.value).get(workflow.id)?.run ?? 0 : 0;
    const run = Math.max(boardRun, await latestDirectRunNumber(manifest.id, workflow.id, stateDir)) + 1;
    const started: DirectWorkflowRunState = {
      runId: `${options.workflow.id}-r${run}`,
      squadId: options.manifest.id,
      workflowId: options.workflow.id,
      revision: workflowRevision(options.workflow),
      run,
      status: "running",
      ...(!listed?.ok ? { mirrorBoard: false as const } : {}),
      approvedSteps: [],
      steps: {},
      createdAt: now,
      updatedAt: now,
    };
    await saveRunState(started, options.stateDir);
    return started;
  });
  return executeWaves(options, state, checked.waves);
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
  if (state.status !== "needs_approval" || !state.pendingApproval) {
    return { ok: false, engine: "direct", errors: [`Run ${JSON.stringify(options.runId)} is not waiting for approval (status: ${state.status})`] };
  }
  if (options.stepId && options.stepId !== state.pendingApproval.stepId) {
    return { ok: false, engine: "direct", errors: [`Run ${JSON.stringify(options.runId)} is waiting on step ${state.pendingApproval.stepId}, not ${options.stepId}`] };
  }
  if (options.approved && state.revision !== workflowRevision(options.workflow)) {
    return { ok: false, engine: "direct", errors: ["The workflow changed. Cancel this run and review the updated workflow."] };
  }
  const boardCardIds = state.mirrorBoard === false ? new Map<string, string>() : await resumeBoardCards(options, state);
  const now = (options.now ?? Date.now)();
  if (!options.approved) {
    const mirrorId = boardCardIds.get(state.pendingApproval.stepId);
    state.status = "cancelled";
    delete state.pendingApproval;
    state.updatedAt = now;
    await saveRunState(state, options.stateDir);
    await cancelDirectMirror(options.board, mirrorId);
    return {
      ok: true,
      engine: "direct",
      status: "cancelled",
      runId: state.runId,
      run: state.run,
      workflowId: options.workflow.id,
      steps: { ...state.steps },
      completedSteps: Object.keys(state.steps).filter((id) => state.steps[id]?.status === "done"),
      pendingApprovals: [],
      guidance: [],
    };
  }
  const checked = await preflight(options);
  if ("errors" in checked) return { ok: false, engine: "direct", errors: checked.errors };
  state.approvedSteps = [...new Set([...state.approvedSteps, state.pendingApproval.stepId])];
  delete state.pendingApproval;
  state.status = "running";
  state.updatedAt = now;
  await saveRunState(state, options.stateDir);
  return { state, waves: checked.waves, boardCardIds };
}
