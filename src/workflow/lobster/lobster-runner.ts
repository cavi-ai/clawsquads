// Executes and resumes squad `.lobster` workflows through the embedded `@clawdbot/lobster/core`
// runtime against OpenClaw's `/tools/invoke` HTTP endpoint.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import fs from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { Readable, Writable } from "node:stream";

import { coerceSecretRef, resolveSecretRefValues, type OpenClawPluginApi } from "../../../api.js";
import { atomicWrite, withWriteLock } from "../../memory/fact-file.js";
import type { AgentRunPort, LedgerStatus, WorkflowApprovalPort } from "../../ledger/ledger-types.js";
import { squadBudgetRefusal } from "../../ledger/member-budget.js";
import { executionOwner, executionOwnerExited } from "../../runners/execution-owner.js";
import { listProjects, listWorkflows, type SquadManifest, type SquadWorkflow, type SquadWorkflowStep } from "../../manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../../runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "../../runners/gateway-rpc.js";
import { verifySharedRunnerRoutes, verifyWorkflowRoutes } from "../../squad/routing/model-routing.js";
import { authorizedSharedHome, type SquadRegistry } from "../../squad/squad-registry.js";
import { acpDispatchIssue, needsDispatchCheck } from "../../squad/member-runtime.js";
import type { WorkboardPort } from "../../host/host-port.js";
import { deletedWorkflowRunnerReason, usesOpenShellHandoff } from "../../host/host-sandbox.js";
import { boardPortFor, resolveBoardAdapterId, resolveBoardPort } from "../../workboard/adapters/index.js";
import { missingRequiredOutputs } from "../../workboard/internal-board-attachments.js";
import { shouldBypassWorkboardForWorkflow } from "../../workboard/dispatch-confinement.js";
import { missingHandoffInputs } from "../../workboard/handoff-receipts.js";
import { boardSupportsAttachments, directArtifactTransferIssue, INTERNAL_BOARD_HANDOFF_INSTRUCTION, transferNames } from "../artifacts.js";
import { DIRECT_LOBSTER_STEP_COMMAND, validateSquadPipeline, type RenderPipelineOptions } from "./lobster-pipeline.js";
import { DIRECT_INTERRUPTED_MESSAGE, readDirectRunCheckpointsForWorkflow } from "../direct/direct-state.js";
import { directStepSessionKey, runDirectWorkflowStep } from "../direct/direct-runner.js";
import { writeSquadPipelineFile } from "../pipeline-file.js";
import { DIRECT_WORKFLOW_CARD_LABEL, lobsterWorkflowCardKey, workflowHandoffLink, workflowLinkOfCard } from "../workflow-card-link.js";
import { loadWorkflowRun } from "../workflow-gates.js";
import { activeLobsterMarkerPath, activeWorkflowRunConflict, approvalBinding, approvalKey, buildWorkflowStepCardSpec, heldApproval, openLobsterRunConflict, readBoardCards, requiresWorkflowBoardCheck, squadLobsterStateDir, withLobsterCheckpointWrite, withWorkflowRunLock, workflowCardLabels, workflowRevision } from "../workflow-run.js";
import { workflowStartConflict } from "../workflow-revision.js";
import { asRecord, fail, failureText, type Failure } from "../../values.js";

const DEFAULT_GATEWAY_PORT = 18789;
const DEFAULT_MAX_OUTPUT_BYTES = 512_000;

export type LobsterApprovalRequest = {
  type: "approval_request";
  prompt: string;
  items: unknown[];
  resumeToken?: string;
  approvalId?: string;
};

export type LobsterEnvelope = {
  ok: boolean;
  status?: "ok" | "needs_approval" | "needs_input" | "cancelled";
  output?: unknown[];
  requiresApproval?: {
    prompt: string;
    items: unknown[];
    resumeToken?: string;
    approvalId?: string;
  } | null;
  requiresInput?: unknown;
  error?: { message: string };
};

export type LobsterToolContext = {
  cwd?: string;
  env?: Record<string, string | undefined>;
  mode?: "tool" | "human" | "sdk";
  stdin?: NodeJS.ReadableStream;
  stdout?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
  signal?: AbortSignal;
  registry?: ReturnType<typeof directStepRegistry>;
};

export type LobsterRuntime = {
  runToolRequest: (params: {
    pipeline?: string;
    filePath?: string;
    args?: Record<string, unknown>;
    ctx?: LobsterToolContext;
  }) => Promise<LobsterEnvelope>;
  resumeToolRequest: (params: {
    token?: string;
    approvalId?: string;
    approved?: boolean;
    response?: unknown;
    cancel?: boolean;
    ctx?: LobsterToolContext;
  }) => Promise<LobsterEnvelope>;
  parsePipeline?: (input: string) => unknown;
};

export type LobsterRunResult =
  | {
      ok: true;
      status: "ok" | "needs_approval" | "needs_input" | "cancelled";
      pipelinePath: string;
      output: unknown[];
      requiresApproval: LobsterApprovalRequest | null;
      requiresInput?: unknown;
    }
  | (Failure & { pipelinePath?: string });

function createSink(maxBytes: number, label: string): Writable {
  let bytes = 0;
  return new Writable({
    write(chunk, _encoding, callback) {
      bytes += Buffer.byteLength(String(chunk), "utf8");
      if (bytes > maxBytes) {
        callback(new Error(`lobster ${label} exceeded ${maxBytes} bytes`));
        return;
      }
      callback();
    },
  });
}

function loopbackOrigin(urlText: string): string | undefined {
  try {
    const parsed = new URL(urlText);
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    if (parsed.username || parsed.password) return undefined;
    return host === "127.0.0.1" || host === "localhost" || host === "[::1]" ? parsed.origin : undefined;
  } catch {
    // Not a URL.
    return undefined;
  }
}

/** Loads `@clawdbot/lobster/core` (or `OPENCLAW_LOBSTER_MODULE`), unless an override is injected. */
export async function loadLobsterRuntime(override?: LobsterRuntime): Promise<LobsterRuntime> {
  if (override) return override;
  const specifier = process.env.OPENCLAW_LOBSTER_MODULE?.trim() || ["@clawdbot", "lobster", "core"].join("/");
  try {
    const mod = (await import(specifier)) as Partial<LobsterRuntime>;
    if (typeof mod.runToolRequest !== "function" || typeof mod.resumeToolRequest !== "function") {
      throw new Error(`module ${specifier} does not export runToolRequest and resumeToolRequest`);
    }
    return mod as LobsterRuntime;
  } catch (error) {
    const message = formatErrorMessage(error);
    throw new Error(`Lobster runtime unavailable (${specifier}): ${message}`);
  }
}

type GatewayInvokeOptions = {
  gatewayUrl?: string;
  gatewayToken?: string;
  hostConfig?: unknown;
  env?: NodeJS.ProcessEnv;
};

function configuredGatewayOrigin(env: NodeJS.ProcessEnv, configuredPort: number | undefined): string {
  const port = Number(env.OPENCLAW_GATEWAY_PORT || configuredPort || DEFAULT_GATEWAY_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid OpenClaw gateway port");
  return `http://127.0.0.1:${port}`;
}

/** The embedded runtime inherits credentials only for the configured local gateway. */
export function resolveGatewayInvokeConfig(options: GatewayInvokeOptions): { url: string; token?: string } {
  const env = options.env ?? process.env;
  const gateway = (options.hostConfig as OpenClawPluginApi["config"] | undefined)?.gateway;
  const origin = configuredGatewayOrigin(env, gateway?.port);
  const url = loopbackOrigin(options.gatewayUrl?.trim() || origin);
  if (!url) throw new Error("Lobster requires a loopback OpenClaw gateway URL");
  const configuredToken = gateway?.auth?.token;
  const token = options.gatewayToken?.trim() || (url === origin
    ? env.OPENCLAW_GATEWAY_TOKEN?.trim() || (typeof configuredToken === "string" ? configuredToken.trim() : undefined)
    : undefined);
  return { url, token };
}

/** Resolves `gateway.auth.token` SecretRef objects for the configured local gateway origin only. */
export async function resolveGatewayInvokeConfigAsync(
  options: GatewayInvokeOptions,
): Promise<{ url: string; token?: string }> {
  const invoke = resolveGatewayInvokeConfig(options);
  if (options.gatewayToken?.trim()) return invoke;
  const env = options.env ?? process.env;
  const config = options.hostConfig as OpenClawPluginApi["config"] | undefined;
  const auth = config?.gateway?.auth;
  if (!config || (auth?.mode && auth.mode !== "token") || invoke.url !== configuredGatewayOrigin(env, config.gateway?.port)) return invoke;
  const ref = coerceSecretRef(auth?.token, config.secrets?.defaults);
  if (!ref) return invoke;
  let value: unknown;
  try {
    const resolved = await resolveSecretRefValues([ref], { config, env });
    value = resolved.values().next().value;
  } catch {
    throw new Error("Failed to resolve gateway.auth.token SecretRef. Check the configured secret provider.");
  }
  if (typeof value !== "string" || !value.trim()) throw new Error("gateway.auth.token SecretRef must resolve to a non-empty string.");
  return { url: invoke.url, token: value.trim() };
}

/** Writes the validated `.lobster` YAML for `workflow` into `<sharedDir>/pipelines/<workflowId>.lobster`. */
export async function ensureSquadPipelineFile(
  manifest: SquadManifest,
  workflow: SquadWorkflow,
  options?: RenderPipelineOptions,
): Promise<{ ok: true; pipelinePath: string; waves: string[][]; approvalSteps: string[]; runnableSteps: string[] } | { ok: false; errors: string[] }> {
  const validated = validateSquadPipeline(manifest, workflow, options);
  if (!validated.ok) return validated;
  const file = await writeSquadPipelineFile(manifest.sharedDir, workflow.id, validated.yaml);
  if (!file.ok) return fail(...file.errors);
  return {
    ok: true,
    pipelinePath: file.path,
    waves: validated.waves,
    approvalSteps: validated.approvalSteps,
    runnableSteps: validated.runnableSteps,
  };
}

function normalizeEnvelope(envelope: LobsterEnvelope, pipelinePath: string): LobsterRunResult {
  if (!envelope.ok) {
    return { ...fail(envelope.error?.message ?? "lobster runtime failed"), pipelinePath };
  }
  return {
    ok: true,
    status: envelope.status ?? "ok",
    pipelinePath,
    output: Array.isArray(envelope.output) ? envelope.output : [],
    requiresApproval: envelope.requiresApproval
      ? {
          type: "approval_request",
          prompt: envelope.requiresApproval.prompt,
          items: Array.isArray(envelope.requiresApproval.items) ? envelope.requiresApproval.items : [],
          ...(envelope.requiresApproval.resumeToken?.trim() ? { resumeToken: envelope.requiresApproval.resumeToken.trim() } : {}),
          ...(envelope.requiresApproval.approvalId?.trim() ? { approvalId: envelope.requiresApproval.approvalId.trim() } : {}),
        }
      : null,
    ...(envelope.requiresInput !== undefined ? { requiresInput: envelope.requiresInput } : {}),
  };
}

function buildContext(options: { cwd: string; url: string; token?: string; stateDir: string; env?: NodeJS.ProcessEnv; signal?: AbortSignal; maxOutputBytes?: number; registry?: LobsterToolContext["registry"] }): LobsterToolContext {
  const maxBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const env: Record<string, string | undefined> = { ...(options.env ?? process.env), OPENCLAW_URL: options.url, OPENCLAW_TOKEN: options.token ?? "", LOBSTER_STATE_DIR: options.stateDir };
  return { cwd: options.cwd, env, mode: "tool", stdin: Readable.from([]), stdout: createSink(maxBytes, "stdout"), stderr: createSink(maxBytes, "stderr"), ...(options.registry ? { registry: options.registry } : {}), ...(options.signal ? { signal: options.signal } : {}) };
}

function directBoardFor(
  options: Pick<RunSquadLobsterOptions, "manifest" | "hostConfig" | "board" | "registry" | "approvals">,
  run: ClawCommandRunner | undefined,
): WorkboardPort | undefined {
  if (options.board) return options.board;
  if (!run || resolveBoardAdapterId(options.manifest, options.hostConfig) === "openclaw") return undefined;
  return resolveBoardPort(options.manifest, {
    run,
    callGateway: options.approvals?.callGateway,
    hostConfig: options.hostConfig,
    ledger: options.approvals?.ledger as (AgentRunPort & LedgerStatus) | undefined,
    squadForMember: (id) => options.registry?.byMember(id)?.manifest,
  }).port;
}

export async function reconcileLobsterHandoffs(board: WorkboardPort, squadId: string, cards: readonly Record<string, unknown>[]): Promise<void> {
  for (const card of cards) {
    if (card.status !== "running" || typeof card.id !== "string" || typeof card.updatedAt !== "number" ||
        asRecord(card.metadata)?.archivedAt !== undefined || workflowLinkOfCard(card)) continue;
    if (workflowHandoffLink(card)?.squadId !== squadId) continue;
    const exec = asRecord(card.execution);
    if (!exec || !executionOwnerExited(exec)) continue;
    await board.updateCard({
      id: card.id, expectedUpdatedAt: card.updatedAt,
      patch: { status: "blocked", execution: { ...exec, finishedAt: Date.now(), error: DIRECT_INTERRUPTED_MESSAGE }, metadata: { automation: { summary: DIRECT_INTERRUPTED_MESSAGE } } },
    }).catch(() => undefined);
  }
}

async function prepareLobsterHandoff(
  board: WorkboardPort, manifest: SquadManifest, workflow: SquadWorkflow, step: SquadWorkflowStep, runKey: string, startedAt: number,
  sharedHome?: SquadManifest,
): Promise<string> {
  const parents: string[] = [];
  if (step.needs?.length) {
    const listed = await board.listCards(manifest.id, { includeArchived: false });
    if (!listed.ok) throw new Error(listed.errors.join("\n"));
    await reconcileLobsterHandoffs(board, manifest.id, listed.value);
    const parentCards = new Map<string, string>();
    for (const card of listed.value) {
      const link = workflowHandoffLink(card);
      if (link?.squadId === manifest.id && link.workflowId === workflow.id && link.runKey === runKey &&
          card.status === "done" && typeof card.id === "string" && asRecord(card.metadata)?.archivedAt === undefined) {
        parentCards.set(link.stepId, card.id);
      }
    }
    for (const id of step.needs) {
      const parent = parentCards.get(id);
      if (!parent) throw new Error(`Missing completed handoff card for step ${id}.`);
      parents.push(parent);
    }
  }
  const built = buildWorkflowStepCardSpec({ manifest, sharedHome, workflow, step, run: 1, parents, handoff: "internal", engine: "direct" });
  if (!built.ok) throw new Error(built.errors.join("\n"));
  const created = await board.createCard({ ...built.spec, idempotencyKey: lobsterWorkflowCardKey(manifest.id, workflow.id, runKey, step.id), status: "blocked" });
  if (!created.ok) throw new Error(created.errors.join("\n"));
  const id = created.value.cardId;
  const sessionKey = `agent:${step.runner}:${directStepSessionKey(manifest.id, workflow.id, runKey, step.id)}`;
  const updated = await board.updateCard({
    id, patch: { status: "running", startedAt, sessionKey, execution: { sessionKey, runId: `lobster_${runKey}`, startedAt, ...executionOwner }, labels: [...workflowCardLabels(workflow, step.id, false), DIRECT_WORKFLOW_CARD_LABEL] },
  });
  if (!updated.ok) throw new Error(updated.errors.join("\n"));
  return id;
}

function directStepRegistry(
  options: Pick<RunSquadLobsterOptions, "manifest" | "registry" | "hostConfig" | "approvals">,
  workflow: SquadWorkflow,
  run: ClawCommandRunner,
  runKey: string,
  handoff?: WorkboardPort,
  onDispatch?: () => void,
) {
  const { manifest, registry, hostConfig, approvals } = options;
  const callGateway = approvals?.callGateway;
  const board = handoff && boardSupportsAttachments(handoff) && usesOpenShellHandoff(manifest, hostConfig, workflow) &&
    workflow.steps.some((step) => step.inputs?.length || step.outputs?.length) ? handoff : undefined;
  const command = {
    name: DIRECT_LOBSTER_STEP_COMMAND,
    meta: {
      description: "Run a declared step of the admitted ClawSquads workflow.",
      argsSchema: {
        type: "object",
        properties: { step: { type: "string" }, prior: { type: "string" } },
        required: ["step", "prior"],
      },
      sideEffects: ["calls_clawd_tool"],
    },
    help: () => "Run a declared ClawSquads step.",
    async run({ args, input, ctx }: {
      args: { step: string; prior: string };
      input: AsyncIterable<unknown>;
      ctx: { assertInvocationCurrent?: () => void; onNonRetryableSideEffect?: () => void };
    }) {
      // Lobster marks this command's dispatch as consuming the resume capability.
      onDispatch?.();
      const step = workflow.steps.find((entry) => entry.id === args.step);
      if (!step) throw new Error("Lobster requested a step outside this workflow.");
      for await (const _item of input) { /* Drain the preceding pipeline stage. */ }
      const prior = asRecord(JSON.parse(args.prior));
      if (!prior) throw new Error("Lobster step inputs are unreadable.");
      const priorOutputs = Object.fromEntries((step.needs ?? []).flatMap((id) =>
        typeof prior[id] === "string" ? [[id, Buffer.from(prior[id], "base64").toString("utf8")]] : []));
      ctx.assertInvocationCurrent?.();
      const budget = directBudgetRefusal(manifest, workflow, [step.id], registry, approvals?.ledger);
      if (budget) throw new Error(budget);
      ctx.onNonRetryableSideEffect?.();
      const startedAt = Date.now();
      const sharedHome = authorizedSharedHome(registry, manifest, step.runner);
      const cardId = board ? await prepareLobsterHandoff(board, manifest, workflow, step, runKey, startedAt, sharedHome) : undefined;
      const handoffInstruction = board && (step.inputs?.length || step.outputs?.length) ? INTERNAL_BOARD_HANDOFF_INSTRUCTION : undefined;
      const raw = await runDirectWorkflowStep({ run, callGateway, registry, hostConfig }, { manifest, workflow, step, runNumber: runKey, priorOutputs, ...(cardId ? { cardId } : {}), ...(handoffInstruction ? { handoffInstruction } : {}) });
      let result = raw;
      if (raw.ok && board && cardId && (step.inputs?.length || step.outputs?.length)) {
        const shown = await board.showCard(cardId).catch(() => undefined);
        const inputs = transferNames(manifest, step.inputs);
        const unread = shown?.ok ? missingHandoffInputs(shown.value, inputs) : inputs;
        const missing = shown?.ok ? missingRequiredOutputs(shown.value, startedAt) : step.outputs ?? [];
        if (unread.length) {
          result = { ...raw, ok: false, error: `Read required handoff input(s) with squad_handoff: ${unread.join(", ")}.` };
        } else if (missing.length) {
          result = { ...raw, ok: false, error: `Missing required handoff output(s): ${missing.join(", ")}. Publish them with squad_handoff (action="write").` };
        }
      }
      if (board && cardId) {
        const updated = await board.updateCard({
          id: cardId, patch: { status: result.ok ? "done" : "blocked", metadata: { automation: { summary: result.ok ? result.text : result.error } } },
        }).catch(() => undefined);
        if (result.ok && !updated?.ok) throw new Error(`Could not finish the handoff card for step ${step.id}.`);
      }
      if (!result.ok) throw new Error(`Direct step ${step.id} failed: ${result.error}`);
      return { output: Readable.from([{ details: { step: { ...result, status: "done", textBase64: Buffer.from(result.text, "utf8").toString("base64") } } }]) };
    },
  };
  return {
    get: (name: string) => name === command.name ? command : undefined,
    list: () => [command.name],
  };
}

function checkpointFile(stateDir: string, id: string): string {
  const key = createHash("sha256").update(id).digest("hex");
  return path.join(stateDir, "checkpoints", `${key}.json`);
}

type Checkpoint = {
  pipelinePath: string;
  gatewayUrl: string;
  squadId: string;
  workflowId: string;
  revision: string;
  projectPath?: string;
  pendingSteps: string[];
  runNumber?: number;
  binding?: string;
  direct?: boolean;
  directRunKey?: string;
  resumeToken?: string;
  approvalId?: string;
};

type ApprovalContext = {
  run: ClawCommandRunner;
  callGateway?: GatewayRpcCaller;
  ledger?: WorkflowApprovalPort & Partial<AgentRunPort> & LedgerStatus;
};
async function recordCheckpoint(
  stateDir: string,
  result: LobsterRunResult,
  details: Omit<Checkpoint, "resumeToken" | "approvalId">,
): Promise<void> {
  if (!result.ok || result.status !== "needs_approval") return;
  if (!result.requiresApproval?.resumeToken && !result.requiresApproval?.approvalId) {
    throw new Error("Lobster returned an approval without a resume token or approval ID.");
  }
  const { resumeToken, approvalId } = result.requiresApproval;
  const checkpoint: Checkpoint = { ...details, resumeToken, approvalId };
  for (const id of new Set([resumeToken, approvalId].filter((value) => value !== undefined))) {
    const file = checkpointFile(stateDir, id);
    await withLobsterCheckpointWrite(file, () => atomicWrite(file, JSON.stringify(checkpoint), { mode: 0o600, dirMode: 0o700 }));
  }
}
export type RunSquadLobsterOptions = GatewayInvokeOptions & {
  manifest: SquadManifest;
  manifestPath?: string;
  registry?: Pick<SquadRegistry, "byMember">;
  workflow: SquadWorkflow;
  direct?: boolean;
  args?: Record<string, unknown>;
  stateDir?: string;
  approvals?: ApprovalContext;
  board?: WorkboardPort;
  runtime?: LobsterRuntime;
  signal?: AbortSignal;
};

async function verifyPipelineRoutes(options: RunSquadLobsterOptions | ResumeSquadLobsterOptions, workflow?: SquadWorkflow) {
  const missingRunner = workflow && deletedWorkflowRunnerReason(options.hostConfig, workflow.steps, options.manifest.ephemerals);
  if (missingRunner) throw new Error(missingRunner);
  if (options.manifest.modelRouting !== "local-only") {
    if (!workflow) {
      if (needsDispatchCheck(options.manifest)) throw new Error("Cannot verify the ACP runners of a removed workflow.");
      return;
    }
    const runners = workflow.steps.map(step => step.runner);
    await verifySharedRunnerRoutes(options.manifest, workflow, {
      registry: options.registry, run: options.approvals?.run, hostConfig: options.hostConfig,
      callGateway: options.approvals?.callGateway, check: "config",
    });
    // Lobster can run in a CLI process. squad_assign checks live availability on the target Gateway.
    const issue = await acpDispatchIssue(options.manifest, runners, options.hostConfig, "config");
    if (issue) throw new Error(issue);
    return;
  }
  if (resolveGatewayInvokeConfig(options).url !== resolveGatewayInvokeConfig({ ...options, gatewayUrl: undefined }).url) {
    throw new Error("Local only requires the configured OpenClaw Gateway.");
  }
  if (!workflow || !options.approvals) throw new Error("Local only requires a workflow with native OpenClaw route verification.");
  await verifyWorkflowRoutes(options.manifest, workflow, options.approvals.run, options.hostConfig, options.approvals.callGateway, options.registry);
}

function directBudgetRefusal(
  manifest: SquadManifest,
  workflow: SquadWorkflow,
  stepIds: readonly string[],
  registry: RunSquadLobsterOptions["registry"],
  ledger: ApprovalContext["ledger"],
): string | undefined {
  const wanted = new Set(stepIds);
  const runners = new Set(workflow.steps.filter((s) => wanted.has(s.id)).map((s) => s.runner));
  return squadBudgetRefusal(manifest, ledger as (AgentRunPort & LedgerStatus) | undefined, Date.now(), runners, (id) => registry?.byMember(id)?.manifest);
}

export async function runSquadLobsterWorkflow(options: RunSquadLobsterOptions): Promise<LobsterRunResult> {
  const direct = options.direct ?? shouldBypassWorkboardForWorkflow(options.manifest, options.workflow, options.hostConfig).bypass;
  const directBoard = direct ? directBoardFor(options, options.approvals?.run) : undefined;
  const transfer = direct ? directArtifactTransferIssue(options.manifest, options.workflow, options.hostConfig, { board: directBoard, registry: options.registry }) : undefined;
  if (transfer) return fail(transfer.message);
  const validated = validateSquadPipeline(options.manifest, options.workflow, { direct });
  if (!validated.ok) return fail(...validated.errors);
  const stateDir = options.stateDir ?? squadLobsterStateDir(options.manifest.id);
  const pipelinePath = path.join(stateDir, "pipelines", `${createHash("sha256").update(validated.yaml).digest("hex")}.lobster`);

  try {
    // Direct pipeline commands contain step IDs, not their instructions, runners or project folder.
    const revision = workflowRevision(options.workflow);
    const projectPath = listProjects(options.manifest).find(project => project.id === options.workflow.project)?.path;
    await verifyPipelineRoutes(options, options.workflow);
    if (direct) {
      const budget = directBudgetRefusal(options.manifest, options.workflow, validated.runnableSteps, options.registry, options.approvals?.ledger);
      if (budget) return fail(budget);
    }
    const runtime = await loadLobsterRuntime(options.runtime);
    const invoke = await resolveGatewayInvokeConfigAsync(options);
    const directRun = direct ? options.approvals?.run : undefined;
    if (direct && (!directRun || invoke.url !== resolveGatewayInvokeConfig({ ...options, gatewayUrl: undefined }).url)) {
      return fail("Direct Lobster workflows require the configured OpenClaw Gateway and command runner.");
    }
    const directRunKey = directRun ? randomUUID() : undefined;
    const needsWorkboardApproval = !direct && validated.approvalSteps.length > 0 && Boolean(options.approvals);
    if (needsWorkboardApproval) {
      if (!options.approvals!.ledger || options.approvals!.ledger.unavailable) {
        return fail("The Workboard approval ledger is unavailable");
      }
      if (invoke.url !== resolveGatewayInvokeConfig({ ...options, gatewayUrl: undefined }).url) {
        return fail("Workflows with approval steps require the configured OpenClaw gateway");
      }
    }
    const markerPath = activeLobsterMarkerPath(stateDir, options.workflow.id);
    const claim = await withWorkflowRunLock(options.manifest.id, options.workflow.id, async () => {
      const stale = await workflowStartConflict(options.manifest, options.manifestPath);
      if (stale) return { ok: false as const, error: stale };
      const openLobster = await openLobsterRunConflict(stateDir, options.manifest.id, options.workflow.id);
      if (openLobster) return { ok: false as const, error: openLobster };
      const checkBoard = options.board ?? directBoard ?? (options.approvals?.run
        ? boardPortFor(options.manifest, { run: options.approvals.run, callGateway: options.approvals.callGateway, hostConfig: options.hostConfig, readOnly: true })
        : resolveBoardAdapterId(options.manifest, options.hostConfig) === "internal"
          ? boardPortFor(options.manifest, { run: async () => ({ code: 1, stdout: "", stderr: "unavailable" }), hostConfig: options.hostConfig, readOnly: true })
          : undefined);
      const board = checkBoard ? await checkBoard.listCards(options.manifest.id, { includeArchived: true, snapshot: true }).catch(() => undefined) : undefined;
      if (needsWorkboardApproval && !board?.ok) return { ok: false as const, error: board ? board.errors.join("; ") : "The Workboard is unavailable" };
      if (!board?.ok && requiresWorkflowBoardCheck(options.manifest, options.workflow, options.manifestPath, options.board ?? directBoard)) {
        return { ok: false as const, error: "Cannot verify active workflow runs. " + (board ? failureText(board) : "Workboard unavailable.") };
      }
      const directCheckpoints = await readDirectRunCheckpointsForWorkflow(options.manifest, options.workflow);
      const conflict = activeWorkflowRunConflict(options.manifest, options.workflow, board?.ok ? board.value : [], directCheckpoints);
      if (conflict) return { ok: false as const, error: conflict };
      let runNumber: number | undefined;
      let binding: string | undefined;
      if (needsWorkboardApproval && board?.ok) {
        const { state } = await loadWorkflowRun(options.manifest, options.workflow, board.value);
        if (state.stale) return { ok: false as const, error: state.stale };
        runNumber = state.run;
        binding = approvalKey(approvalBinding(options.workflow, state, validated.approvalSteps[0]!));
      }
      await atomicWrite(markerPath, JSON.stringify({ squadId: options.manifest.id, workflowId: options.workflow.id, ...executionOwner }), { mode: 0o600, dirMode: 0o700 });
      return { ok: true as const, runNumber, binding };
    });
    if (!claim.ok) return fail(claim.error);
    try {
      await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
      await atomicWrite(pipelinePath, validated.yaml);
      const registry = directRun && directRunKey
        ? directStepRegistry(options, options.workflow, directRun, directRunKey, directBoard)
        : undefined;
      const ctx = buildContext({ ...invoke, cwd: path.dirname(pipelinePath), stateDir, env: options.env, signal: options.signal, registry });
      const envelope = await runtime.runToolRequest({
        filePath: pipelinePath,
        ...(options.args ? { args: options.args } : {}),
        ctx,
      });
      const result = normalizeEnvelope(envelope, pipelinePath);
      await recordCheckpoint(stateDir, result, {
        pipelinePath, gatewayUrl: invoke.url, squadId: options.manifest.id, workflowId: options.workflow.id,
        revision, projectPath, pendingSteps: validated.approvalSteps, runNumber: claim.runNumber, binding: claim.binding,
        ...(directRunKey ? { direct: true, directRunKey } : {}),
      });
      return result;
    } finally {
      await fs.rm(markerPath, { force: true }).catch(() => undefined);
    }
  } catch (error) {
    return { ...fail(formatErrorMessage(error)), pipelinePath };
  }
}

export type ResumeSquadLobsterOptions = GatewayInvokeOptions & {
  manifest: SquadManifest;
  registry?: Pick<SquadRegistry, "byMember">;
  /** A token-only resume has no selection. Otherwise the checkpoint must name this workflow. */
  workflowId?: string;
  token?: string;
  approvalId?: string;
  approve?: boolean;
  cancel?: boolean;
  stateDir?: string;
  approvals?: ApprovalContext;
  board?: WorkboardPort;
  runtime?: LobsterRuntime;
  signal?: AbortSignal;
};

export async function resumeSquadLobsterWorkflow(options: ResumeSquadLobsterOptions): Promise<LobsterRunResult> {
  const token = options.token?.trim() || undefined;
  const approvalId = options.approvalId?.trim() || undefined;
  if (!token && !approvalId) return fail("resume requires token or approvalId");

  const stateDir = options.stateDir ?? squadLobsterStateDir(options.manifest.id);
  const file = checkpointFile(stateDir, (approvalId ?? token)!);
  try {
    const raw = await fs.readFile(file, "utf8");
    const checkpoint = JSON.parse(raw) as Checkpoint;
    if ((token && token !== checkpoint.resumeToken) || (approvalId && approvalId !== checkpoint.approvalId)) {
      return fail("Lobster checkpoint identifiers do not match");
    }
    if (checkpoint.squadId !== options.manifest.id) return fail("No matching Lobster checkpoint in this squad");
    if (options.workflowId && checkpoint.workflowId !== options.workflowId) {
      return fail("This Lobster checkpoint belongs to a different workflow.");
    }
    // Both IDs name one decision. A queued request must not consume a replacement checkpoint.
    const lock = checkpointFile(stateDir, (checkpoint.resumeToken ?? checkpoint.approvalId)!);
    return await withWriteLock(lock, async () => {
      if (await fs.readFile(file, "utf8") !== raw) return fail("This Lobster checkpoint has changed.");
      return resumeCheckpoint(options, stateDir, checkpoint);
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fail("No matching Lobster checkpoint in this squad");
    return fail(formatErrorMessage(error));
  }
}

async function resumeCheckpoint(options: ResumeSquadLobsterOptions, stateDir: string, checkpoint: Checkpoint): Promise<LobsterRunResult> {
  try {
    const workflow = listWorkflows(options.manifest).find((entry) => entry.id === checkpoint.workflowId);
    if (!options.cancel && options.approve !== false) {
      if (!workflow || workflowRevision(workflow) !== checkpoint.revision || listProjects(options.manifest).find(p => p.id === workflow.project)?.path !== checkpoint.projectPath) {
        return fail("This workflow has changed. Cancel the checkpoint and run the updated workflow.");
      }
      const deleted = deletedWorkflowRunnerReason(options.hostConfig, workflow.steps, options.manifest.ephemerals);
      if (deleted) return fail(deleted);
      await verifyPipelineRoutes(options, workflow);
    }
    const runtime = await loadLobsterRuntime(options.runtime);
    const invoke = await resolveGatewayInvokeConfigAsync(options);
    if (invoke.url !== checkpoint.gatewayUrl) return fail("Use the gateway that started this Lobster workflow");
    if (!options.cancel && options.approve !== false && (checkpoint.direct || checkpoint.runNumber !== undefined) &&
        invoke.url !== resolveGatewayInvokeConfig({ ...options, gatewayUrl: undefined }).url) {
      return fail("Lobster approval requires the configured OpenClaw Gateway that started this workflow.");
    }
    let registry: LobsterToolContext["registry"];
    let dispatched = false, nextBinding: string | undefined;
    let rollbackApproval: (() => void) | undefined;
    if (checkpoint.direct && !options.cancel && options.approve !== false) {
      const run = options.approvals?.run;
      if (!workflow || !run || !checkpoint.directRunKey) return fail("Cancel this checkpoint and start a new direct Lobster workflow.");
      const directBoard = directBoardFor(options, run);
      const transfer = directArtifactTransferIssue(options.manifest, workflow, options.hostConfig, { board: directBoard, registry: options.registry });
      if (transfer) return fail(transfer.message);
      const validated = validateSquadPipeline(options.manifest, workflow, { direct: true });
      if (!validated.ok || path.basename(checkpoint.pipelinePath) !== `${createHash("sha256").update(validated.yaml).digest("hex")}.lobster`) {
        return fail("This workflow has changed. Cancel the checkpoint and run the updated workflow.");
      }
      const nextStepIndex = validated.runnableSteps.indexOf(checkpoint.pendingSteps[0]!);
      if (nextStepIndex < 0) return fail("This Lobster approval has changed. Cancel the checkpoint and run the updated workflow.");
      const budget = directBudgetRefusal(options.manifest, workflow, validated.runnableSteps.slice(nextStepIndex), options.registry, options.approvals?.ledger);
      if (budget) return fail(budget);
      registry = directStepRegistry(options, workflow, run, checkpoint.directRunKey, directBoard, () => { dispatched = true; });
    }
    if (!checkpoint.direct && !options.cancel && options.approve !== false && checkpoint.runNumber !== undefined) {
      const approvals = options.approvals;
      const ledger = approvals?.ledger;
      if (!approvals || !ledger || ledger.unavailable) return fail("The Workboard approval ledger is unavailable");
      const step = workflow?.steps.find((entry) => entry.id === checkpoint.pendingSteps[0]);
      if (!workflow || !step?.approval) return fail("This workflow approval has changed. Cancel the checkpoint and run the updated workflow.");
      const validated = validateSquadPipeline(options.manifest, workflow, { direct: false });
      if (!validated.ok || path.basename(checkpoint.pipelinePath) !== `${createHash("sha256").update(validated.yaml).digest("hex")}.lobster`) {
        return fail("This workflow has changed. Cancel the checkpoint and run the updated workflow.");
      }
      const boardPort = boardPortFor(options.manifest, { run: approvals.run, callGateway: approvals.callGateway, hostConfig: options.hostConfig, workboard: options.board });
      const board = await readBoardCards(approvals.run, options.manifest.id, approvals.callGateway, { board: boardPort, includeArchived: true });
      if (!board.ok) return fail(...board.errors);
      const workflowRun = await loadWorkflowRun(options.manifest, workflow, board.cards);
      const { state } = workflowRun;
      if (state.run !== checkpoint.runNumber) return fail("This workflow run has ended. Cancel its Lobster checkpoint.");
      const binding = approvalKey(approvalBinding(workflow, state, step.id));
      if (binding !== checkpoint.binding) return fail("The held card has changed. Cancel the checkpoint and review the current approval.");
      const nextStep = checkpoint.pendingSteps[1];
      if (nextStep) nextBinding = approvalKey(approvalBinding(workflow, state, nextStep));
      const filter = { squad: options.manifest.id, workflow: workflow.id, run: state.run };
      const gate = workflowRun.gates(ledger).gateFor(step);
      if (gate.state === "stale" || gate.state === "unavailable") return fail(gate.error);
      if (gate.state === "waiting") return fail(`${step.title} waits on: ${gate.waitingOn.join(", ")}`);
      if (gate.state === "needs-approval") {
        if (state.cards.has(step.id) && !heldApproval(workflow, state, step)) return fail("The held card no longer matches this workflow approval.");
        const recordedApproval = { ...filter, binding, step: step.id, decision: "approved", via: "lobster", requested_by: null, at: Date.now() } as const;
        ledger.recordWorkflowApproval(recordedApproval);
        rollbackApproval = () => ledger.deleteWorkflowApproval(recordedApproval);
      }
    }
    let result: LobsterRunResult | undefined, recorded = false;
    try {
      const ctx = buildContext({ ...invoke, cwd: path.dirname(checkpoint.pipelinePath), stateDir, env: options.env, signal: options.signal, registry });
      const envelope = await runtime.resumeToolRequest({ ...(checkpoint.resumeToken ? { token: checkpoint.resumeToken } : {}), ...(checkpoint.approvalId ? { approvalId: checkpoint.approvalId } : {}), ...(options.cancel ? { cancel: true } : { approved: options.approve ?? true }), ctx });
      result = normalizeEnvelope(envelope, checkpoint.pipelinePath);
      await recordCheckpoint(stateDir, result, { ...checkpoint, binding: nextBinding, pendingSteps: checkpoint.pendingSteps.slice(1) });
      recorded = true;
      return result;
    } finally {
      if (!result?.ok) rollbackApproval?.();
      if ((recorded && result?.ok) || (!result?.ok && dispatched)) {
        const next = result?.ok && result.status === "needs_approval" ? result.requiresApproval : null;
        for (const id of new Set([checkpoint.resumeToken, checkpoint.approvalId])) if (id && id !== next?.resumeToken && id !== next?.approvalId) await fs.rm(checkpointFile(stateDir, id), { force: true });
      }
    }
  } catch (error) {
    return { ...fail(formatErrorMessage(error)), pipelinePath: checkpoint.pipelinePath };
  }
}
