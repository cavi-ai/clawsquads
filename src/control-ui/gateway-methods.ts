import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import type { GatewayRequestHandlerOptions } from "openclaw/plugin-sdk/gateway-runtime";
import type { OpenClawPluginApi } from "../../api.js";
import { compareWorkflowGrades, latestWorkflowGrade } from "../audit/workflow-trends.js";
import { currentBuildInfo } from "../build-info.js";
import type { Ledger } from "../ledger/store.js";
import type { WorkflowProposalStore } from "../workflow/workflow-proposals.js";
import { workflowReviewQueue } from "../workflow/workflow-gates.js";
import { listFirstClassMembers, listSharedMembers, listWorkflows, type SquadManifest } from "../manifest/squad-manifest.js";
import { profilesForCaller } from "../profiles/ephemeral/ephemeral-profile.js";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";
import type { setMemberIdentity } from "../runners/identity-set.js";
import { runStartedAt, workboardExecution, workboardSessionBoardLookup, type WorkboardSessionBoardLookup } from "../host/host-port.js";
import { isDirectWorkflowCard, workflowLinkOfCard } from "../workflow/workflow-card-link.js";
import { agentEntry } from "../host/host-sandbox.js";
import { configuredAgentModel } from "../host/catalog/model-catalog.js";
import { explainMemberModel } from "../squad/routing/member-model.js";
import { authorizedSharedHome, authorizedSharedIds, lookupNativeWorkboardBoard, memberSessionSquad, routerFor, sessionSquadId, type SquadRegistry } from "../squad/squad-registry.js";
import { cardOutcome } from "../workboard/card-outcome.js";
import { bindingFor } from "../notifications.js";
import { computeWaves } from "../squad/squad-workflow.js";
import type { GatewayRpcCaller } from "../runners/gateway-rpc.js";
import type { KeyedMutex } from "../util/concurrency.js";
import type { createSquadCard, upsertBoard } from "../workboard/workboard-runner.js";
import {
  buildDashboardDesignPrompt,
  MAX_DESIGN_PROMPT_CHARS,
  resolveSquadSkin,
  seedSquadDashboard,
} from "../squad/lifecycle/dashboard-seed.js";
import { liveCardRecord, summarizeBoardCards, type LiveData } from "./data/live-data.js";
import type { SquadLiveCardPayload } from "./native/payloads.js";
import { assignmentAuthority, panelDepsFor, runBoardWrite } from "./gateway-board-actions.js";
import { runPanelAction, type PanelActionResult } from "./panel/panel-actions.js";
import { resolveSkinShape } from "../manifest/skins.js";
import { failureText, handlerError, trimmedString } from "../values.js";

export { buildDashboardDesignPrompt };

export const CLAWSQUADS_GATEWAY_METHODS = [
  "clawsquads.squad.status",
  "clawsquads.squad.forSession",
  "clawsquads.workflows.list",
  "clawsquads.usage.summary",
  "clawsquads.workflow.start",
  "clawsquads.workflow.approve",
  "clawsquads.workflow.grades",
  "clawsquads.workflow.grade",
  "clawsquads.workflow.rate",
  "clawsquads.workflow.gradeSuggestion",
  "clawsquads.card.assign",
  "clawsquads.card.approve",
  "clawsquads.card.retry",
  "clawsquads.card.cancel",
  "clawsquads.dashboard.design",
  "clawsquads.dashboard.seed",
] as const;

export type ClawsquadsGatewayMethod = (typeof CLAWSQUADS_GATEWAY_METHODS)[number];

export type SquadGatewayMethodDeps = {
  workboardSessionBoard?: WorkboardSessionBoardLookup;
  callGateway?: GatewayRpcCaller;
  squadWriteMutex?: KeyedMutex;
  checkBoard?: (squadId: string) => void;
  readHostConfig?: () => unknown;
  registry: SquadRegistry;
  ledger: Ledger;
  workflowProposals?: WorkflowProposalStore;
  run: ClawCommandRunner;
  getLive?: (manifest: SquadManifest) => Promise<LiveData>;
  getLiveCached?: (manifest: SquadManifest) => LiveData | undefined;
  expireLive: (manifest: SquadManifest) => void;
  expireWorkshop?: (squadId: string) => void;
  expireAgentSkills?: (agentId: string) => void;
  createCard: typeof createSquadCard;
  createLinkedCard: typeof createSquadCard;
  upsertBoard: typeof upsertBoard;
  identitySet: typeof setMemberIdentity;
  memoryDir?: string;
};

async function runGradeSuggestionMethod(
  deps: SquadGatewayMethodDeps,
  squad: (id: string) => SquadManifest,
  params: Record<string, unknown> | undefined,
) {
  const squadId = trimmedString(params?.squadId);
  const gradeId = trimmedString(params?.gradeId);
  const suggestionId = trimmedString(params?.suggestionId);
  const decision = params?.decision;
  if (!squadId || !gradeId || !suggestionId || (decision !== "apply" && decision !== "dismiss")) {
    throw invalid("squadId, gradeId, suggestionId, and decision (apply|dismiss) are required");
  }
  const run = async () => {
    const result = await runPanelAction(panelDepsFor(deps, squad(squadId)), "grade-suggestion", { gradeId, suggestionId, decision });
    if (result.ok) {
      if (result.kind === "skill_patch" && typeof result.member === "string" && result.member.trim()) {
        deps.expireAgentSkills?.(result.member.trim());
      }
      deps.expireWorkshop?.(squadId);
    }
    return accepted(result);
  };
  return deps.squadWriteMutex ? await deps.squadWriteMutex.runExclusive(squadId, run) : await run();
}

async function runDashboardSeedMethod(
  deps: SquadGatewayMethodDeps,
  squad: (id: string) => SquadManifest,
  params: MethodParams,
) {
  const squadId = trimmedString(params?.squadId);
  if (!squadId) throw invalid("squadId is required");
  const manifest = squad(squadId);
  const result = await seedSquadDashboard({
    manifest,
    run: deps.run,
    registry: deps.registry,
    sessionKey: params?.sessionKey,
    force: params?.force === true,
  });
  if (!result.ok) {
    const message = failureText(result);
    if (result.unavailable) throw new MethodFailure("UNAVAILABLE", message);
    if (result.invalidRequest) throw invalid(message);
    throw new Error(message);
  }
  return result;
}

const USAGE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

function extractAgentId(params: Record<string, unknown> | undefined): string | undefined {
  const sessionKey = trimmedString(params?.sessionKey);
  return sessionKey?.match(/^agent:([^:]+):/)?.[1] ?? trimmedString(params?.agentId);
}

function safeComputeWaves(steps: SquadManifest["workflows"] extends Array<{ steps: infer S }> | undefined ? S : never): string[][] {
  try {
    return computeWaves(steps);
  } catch {
    // Steps that do not order have no waves to show.
    return [];
  }
}

function summarizeLive(live: LiveData | undefined) {
  if (!live) return null;
  const summary = live.cards.ok ? live.cards.data.summary : summarizeBoardCards([]);
  const describe = (item: SquadLiveCardPayload, raw = liveCardRecord(live, item.id)): SquadLiveCardPayload => {
    if (!raw) return item;
    const { sessionKey } = workboardExecution(raw);
    const startedAt = runStartedAt(raw);
    const priority = typeof raw.priority === "string" && raw.priority !== "normal" ? raw.priority : undefined;
    const meta = raw.metadata as { attempts?: unknown[] } | undefined;
    const attempts = Array.isArray(meta?.attempts) && meta.attempts.length > 0 ? meta.attempts.length : undefined;
    const link = workflowLinkOfCard(raw);
    const base: SquadLiveCardPayload = {
      ...item,
      ...(typeof sessionKey === "string" && sessionKey ? { sessionKey } : {}),
      ...(startedAt !== undefined ? { startedAt } : {}),
      ...(priority ? { priority } : {}),
      ...(attempts !== undefined ? { attempts } : {}),
      ...(link ? { workflowId: link.workflowId, stepId: link.stepId } : {}),
      ...(isDirectWorkflowCard(raw, link) ? { workflowManaged: true } : {}),
    };
    if (item.awaitingApproval || !["running", "done", "review", "blocked"].includes(item.status)) return base;
    const { title, result, update, event, updateAt } = cardOutcome(raw);
    const eventAt = event?.createdAt ?? updateAt;
    return {
      ...base,
      title: base.title || title,
      ...(item.status !== "running" && result !== undefined ? { result } : {}),
      ...(update !== undefined ? { update } : {}),
      ...(eventAt !== undefined ? { eventAt } : {}),
    };
  };
  const memberStates: Record<string, boolean> = {};
  if (live.gateway.ok) {
    for (const [id, entry] of Object.entries(live.gateway.data)) {
      memberStates[id] = Boolean(entry.known);
    }
  }
  const guardBlocked = live.guard?.ok ? live.guard.data.events.length : 0;
  return {
    ...summary,
    activeCards: summary.activeCards.map((item) => describe(item)),
    recent: summary.recent.map((item) => describe(item)),
    guardBlocked,
    memberStates,
  };
}

function listSquadSummaries(registry: SquadRegistry) {
  return registry
    .list()
    .filter((entry): entry is typeof entry & { manifest: SquadManifest } => Boolean(entry.manifest))
    .map((entry) => ({
      id: entry.manifest.id,
      name: entry.manifest.name ?? entry.manifest.id,
      memberCount: listFirstClassMembers(entry.manifest).length + authorizedSharedIds(registry, entry.manifest).length,
      workflowCount: listWorkflows(entry.manifest).length,
    }));
}

/** The session header needs the match and its appearance, without starting a board read. */
async function squadHeader(manifest: SquadManifest) {
  const skin = await resolveSquadSkin(manifest);
  return {
    id: manifest.id,
    name: manifest.name ?? manifest.id,
    skin: { id: skin.id, label: skin.label, tokens: skin.tokens, shape: resolveSkinShape(skin) },
  };
}

async function serializeSquad(
  manifest: SquadManifest,
  deps: SquadGatewayMethodDeps,
  options?: { preferCachedLive?: boolean },
) {
  const header = await squadHeader(manifest);
  let live: LiveData | undefined;
  if (options?.preferCachedLive && deps.getLiveCached) {
    live = deps.getLiveCached(manifest);
  } else if (deps.getLive) {
    try {
      live = await deps.getLive(manifest);
    } catch {
      // Live data is optional here: the answer is the squad without it.
      live = undefined;
    }
  }
  const { all: pendingApprovals } = workflowReviewQueue(live?.cards.ok ? live.cards.data.pendingApprovals : [], live?.directApprovals);
  const notifications = pendingApprovals.length ? deps.ledger.notificationState() : undefined;
  if (notifications) await notifications.waitForPromptRegistrations(pendingApprovals.map((gate) => bindingFor(manifest.id, gate)));
  const prompts = notifications?.activePrompts(manifest.id, Date.now());
  const liveSummary = summarizeLive(live);
  let hostConfig: unknown;
  try {
    hostConfig = deps.readHostConfig?.();
  } catch {
    // Settings can be unavailable while the gateway reloads.
  }
  const modelFor = (owner: SquadManifest, id: string) => {
    const observed = live?.gateway.ok ? live.gateway.data[id]?.model : undefined;
    if (agentEntry(hostConfig, id)) return configuredAgentModel(hostConfig, id) ?? null;
    return observed ?? explainMemberModel(owner, id, hostConfig).model ?? null;
  };
  const owned = listFirstClassMembers(manifest).map((m) => ({
    id: m.id,
    name: m.identity?.name ?? m.id,
    emoji: m.identity?.emoji ?? null,
    tier: m.tier,
    role: m.role ?? (m.tier === "coordinator" ? "coordinator" : "specialist"),
    domain: m.domain ?? null,
    model: modelFor(manifest, m.id),
    laneCount: profilesForCaller(manifest, m.id).length,
    known: liveSummary ? Boolean(liveSummary.memberStates[m.id]) : null,
  }));
  const shared = listSharedMembers(manifest).flatMap(ref => {
    const home = authorizedSharedHome(deps.registry, manifest, ref.id);
    if (!home) return [];
    return [{
      id: ref.id, name: ref.id, emoji: null, tier: "specialist", role: ref.role ?? "specialist",
      domain: ref.domain ?? null, homeSquad: home.id, model: modelFor(home, ref.id), laneCount: 0,
      known: liveSummary ? Boolean(liveSummary.memberStates[ref.id]) : null,
    }];
  });
  const members = [...owned, ...shared];
  const latestGrades = deps.ledger.unavailable
    ? []
    : deps.ledger.listWorkflowGrades({ squad: manifest.id, limit: 100 });
  const workflows = listWorkflows(manifest).map((wf) => {
    const latest = latestWorkflowGrade(latestGrades.filter((g) => g.workflow === wf.id));
    return {
      id: wf.id,
      name: wf.name ?? wf.id,
      goal: wf.goal ?? null,
      project: wf.project ?? null,
      stepCount: wf.steps.length,
      waves: safeComputeWaves(wf.steps),
      hasApproval: wf.steps.some((step) => Boolean(step.approval)),
      ...(latest
        ? {
            latestGrade: {
              id: latest.id,
              runNumber: latest.runNumber,
              overallScore: latest.overallScore,
              auditorModel: latest.auditorModel,
              impartiality: latest.impartiality,
              scoredAt: latest.scoredAt,
              ...(latest.userScore !== undefined ? { userScore: latest.userScore } : {}),
              ...(latest.userComment !== undefined ? { userComment: latest.userComment } : {}),
            },
          }
        : {}),
    };
  });
  const approvalError = live && !live.cards.ok && workflows.some((wf) => wf.hasApproval)
    ? live.cards.errorSummary
    : undefined;
  return {
    ...header,
    panelUrl: `/plugins/clawsquads/panel?squad=${encodeURIComponent(manifest.id)}`,
    sandbox: manifest.sandbox,
    matrix: live?.matrix,
    members,
    ephemerals: manifest.ephemerals.map((e) => ({
      id: e.id,
      name: e.identity?.name ?? null,
      role: e.role ?? null,
      purpose: e.purpose,
      emoji: e.identity?.emoji ?? null,
      owner: e.owner ?? null,
      domain: e.domain ?? null,
      model: e.model ?? null,
      toolCount: e.tools?.allow?.length ?? 0,
    })),
    workflows,
    pendingApprovals: pendingApprovals.map((gate) => ({ ...gate, ...prompts?.byBinding.get(bindingFor(manifest.id, gate)) })),
    ...(approvalError ? { approvalError } : {}),
    live: liveSummary
      ? {
          cardsRunning: liveSummary.cardsRunning,
          cardsQueued: liveSummary.cardsQueued,
          cardsReview: liveSummary.cardsReview,
          cardsBlocked: liveSummary.cardsBlocked,
          cardsDone: liveSummary.cardsDone,
          guardBlocked: liveSummary.guardBlocked,
          activeCards: liveSummary.activeCards,
          recent: liveSummary.recent,
        }
      : null,
  };
}

function resolveTargetManifest(registry: SquadRegistry, squadId: string | undefined): SquadManifest | null {
  if (squadId) {
    return registry.get(squadId)?.manifest ?? null;
  }
  return registry.list().find((entry) => entry.manifest)?.manifest ?? null;
}

type MethodParams = Record<string, unknown> | undefined;
type MethodErrorCode = "INVALID_REQUEST" | "NOT_FOUND" | "UNAVAILABLE" | "INTERNAL";

/** Thrown inside a method to answer with that code. Anything else thrown answers INTERNAL with one plain sentence. */
class MethodFailure extends Error {
  readonly code: MethodErrorCode;
  constructor(code: MethodErrorCode, message: string, readonly details?: { discardConfirmationRequired: true }) {
    super(message);
    this.code = code;
  }
}

function optionalExpectedUpdatedAt(params: MethodParams): number | undefined {
  if (params?.expectedUpdatedAt === undefined) return undefined;
  if (typeof params.expectedUpdatedAt !== "number" || !Number.isSafeInteger(params.expectedUpdatedAt)) {
    throw invalid("expectedUpdatedAt must be a safe integer");
  }
  return params.expectedUpdatedAt;
}

const invalid = (message: string) => new MethodFailure("INVALID_REQUEST", message);

/** A refused action answers INVALID_REQUEST with its reasons. */
function accepted(result: PanelActionResult): Extract<PanelActionResult, { ok: true }> {
  if (!result.ok) {
    const details = result.discardConfirmationRequired ? { discardConfirmationRequired: true as const } : undefined;
    throw new MethodFailure("INVALID_REQUEST", result.errors.join("; "), details);
  }
  return result;
}

/** The request protocol every method shares: the answer, the error codes and the squad lookup. */
function methodKit(api: OpenClawPluginApi, registry: SquadRegistry) {
  return {
    /** Registers one method: it answers what `run` returns, and what `run` throws picks the error code. */
    method(name: ClawsquadsGatewayMethod, scope: "operator.read" | "operator.write",
      run: (params: MethodParams, authorize: GatewayRequestHandlerOptions["withSessionTurnAuthority"]) => Promise<unknown>): void {
      api.registerGatewayMethod?.(
        name,
        async ({ params, respond, withSessionTurnAuthority }) => {
          try {
            respond(true, await run(params, withSessionTurnAuthority));
          } catch (error) {
            if (error instanceof MethodFailure) {
              const { code, message, details } = error;
              return respond(false, undefined, { code, message, ...(details ? { details } : {}) });
            }
            api.logger?.warn?.(`clawsquads: ${name} did not finish: ${formatErrorMessage(error)}`);
            respond(false, undefined, { code: "INTERNAL", message: handlerError(`${name} did not finish`, error) });
          }
        },
        { scope },
      );
    },
    /** The squad with this id; NOT_FOUND when no squad has it. */
    squad(squadId: string): SquadManifest {
      const manifest = registry.get(squadId)?.manifest;
      if (!manifest) throw new MethodFailure("NOT_FOUND", `Unknown squad: ${squadId}`);
      return manifest;
    },
    /** The squad `params.squadId` names, or the first squad when it names none; null when there is no squad. */
    squadOrFirst(params: MethodParams): SquadManifest | null {
      const squadId = trimmedString(params?.squadId);
      const manifest = resolveTargetManifest(registry, squadId);
      if (squadId && !manifest) throw new MethodFailure("NOT_FOUND", `Unknown squad: ${squadId}`);
      return manifest;
    },
  };
}

function summarizeUsage(manifest: SquadManifest, ledger: Ledger) {
  if (ledger.unavailable) {
    return { squadId: manifest.id, available: false, reason: ledger.unavailable, runs: 0, tokens: 0, byMember: {} };
  }
  const members = listFirstClassMembers(manifest);
  const usage = ledger.usageByMember(Date.now() - USAGE_WINDOW_MS, { members: members.map((member) => member.id) });
  const byMember: Record<string, { tokens: number; inputTokens: number; outputTokens: number; runs: number; lastActivityAt?: number; model?: string }> = {};
  let runs = 0;
  let tokens = 0;
  for (const member of members) {
    const entry = usage[member.id];
    if (!entry) continue;
    byMember[member.id] = entry;
    runs += entry.runs;
    tokens += entry.tokens;
  }
  return { squadId: manifest.id, available: true, windowDays: 30, runs, tokens, byMember };
}

function registerSquadStatusMethods(
  deps: SquadGatewayMethodDeps,
  { method, squad, squadOrFirst }: ReturnType<typeof methodKit>,
): void {
  const build = currentBuildInfo();
  const boardChanges = new Map<string, { epoch: string; cardsRevision: number }>();
  const router = routerFor(deps.registry);
  const boardFor = deps.workboardSessionBoard ?? (deps.callGateway && workboardSessionBoardLookup(deps.callGateway));

  method("clawsquads.squad.status", "operator.read", async (params) => {
    const manifest = squadOrFirst(params);
    const change = params?.workboardChange as { epoch?: unknown; cardsRevision?: unknown } | undefined;
    if (manifest && typeof change?.epoch === "string" && change.epoch.length <= 128 &&
        typeof change.cardsRevision === "number" && Number.isSafeInteger(change.cardsRevision)) {
      const previous = boardChanges.get(manifest.id);
      if (previous?.epoch !== change.epoch || previous.cardsRevision < change.cardsRevision) {
        boardChanges.set(manifest.id, { epoch: change.epoch, cardsRevision: change.cardsRevision });
        deps.expireLive(manifest);
      }
    }
    return {
      squad: manifest ? await serializeSquad(manifest, deps) : null,
      squads: listSquadSummaries(deps.registry),
      build,
    };
  });

  method("clawsquads.squad.forSession", "operator.read", async (params) => {
    const agentId = extractAgentId(params);
    const squadId = trimmedString(params?.squadId);
    const sessionKey = trimmedString(params?.sessionKey);
    const home = agentId ? router.squadFor(agentId) : null;
    const matched = !squadId && home && agentId
      ? memberSessionSquad(home, agentId, sessionKey, router, await lookupNativeWorkboardBoard(sessionKey, boardFor))
      : home;
    if (!squadId && params?.headerOnly === true) {
      return { matched: Boolean(matched), squad: matched ? await squadHeader(matched) : null };
    }
    const fallback = !squadId && !home && !sessionSquadId(sessionKey);
    const manifest = squadId ? squad(squadId) : fallback ? resolveTargetManifest(deps.registry, undefined) : matched;
    return {
      matched: Boolean(matched),
      agentId: agentId ?? null,
      squad: manifest ? await serializeSquad(manifest, deps, { preferCachedLive: params?.preferCachedLive === true }) : null,
      squads: listSquadSummaries(deps.registry),
    };
  });
}

/** Registers ClawSquads' official Gateway RPC methods for native Sessions panels and dashboard widgets. */
export function registerSquadGatewayMethods(api: OpenClawPluginApi, deps: SquadGatewayMethodDeps): void {
  if (typeof api.registerGatewayMethod !== "function") return;

  const methods = methodKit(api, deps.registry);
  const { method, squad, squadOrFirst } = methods;
  registerSquadStatusMethods(deps, methods);

  method("clawsquads.workflows.list", "operator.read", async (params) => {
    const manifest = squadOrFirst(params);
    if (!manifest) return { squadId: null, workflows: [] };
    const workflows = listWorkflows(manifest).map((wf) => ({
      id: wf.id,
      name: wf.name ?? wf.id,
      goal: wf.goal ?? null,
      project: wf.project ?? null,
      waves: safeComputeWaves(wf.steps),
      steps: wf.steps,
    }));
    return { squadId: manifest.id, workflows };
  });

  method("clawsquads.usage.summary", "operator.read", async (params) => {
    const manifest = squadOrFirst(params);
    return manifest ? summarizeUsage(manifest, deps.ledger) : { squadId: null, available: false, runs: 0, tokens: 0, byMember: {} };
  });

  method("clawsquads.workflow.start", "operator.write", async (params, authorize) => {
    const squadId = trimmedString(params?.squadId);
    const workflowId = trimmedString(params?.workflowId);
    const engine = trimmedString(params?.engine);
    if (!squadId || !workflowId) throw invalid("squadId and workflowId are required");
    const options = params?.session === undefined ? {} : { authorizeAssignment: assignmentAuthority(params.session, authorize) };
    return accepted(await runBoardWrite(deps, squad(squadId), "workflow-start", {
      workflowId,
      ...(engine ? { engine } : {}),
    }, options));
  });

  method("clawsquads.workflow.approve", "operator.write", async (params) => {
    const squadId = trimmedString(params?.squadId);
    const workflowId = trimmedString(params?.workflowId);
    const stepId = trimmedString(params?.stepId);
    const engine = trimmedString(params?.engine);
    const runId = trimmedString(params?.runId);
    const token = trimmedString(params?.token);
    const approvalId = trimmedString(params?.approvalId);
    const threadId = trimmedString(params?.threadId);
    const workboardRetry = engine?.toLowerCase() === "workboard" && approvalId !== undefined;
    const isAdapterResume = Boolean(engine || runId || token || approvalId || threadId);
    if (!squadId || !workflowId) throw invalid("squadId and workflowId are required");
    if (workboardRetry && (!stepId || !/^[a-f0-9]{24}$/.test(approvalId) || (params?.cancel !== true && params?.approved !== false))) {
      throw invalid("Workboard cancellation recovery requires a stepId and the reviewed approvalId");
    }
    if (isAdapterResume && (engine?.toLowerCase() !== "workboard" || workboardRetry)) {
      return accepted(await runBoardWrite(deps, squad(squadId), "workflow-approve", {
        workflowId,
        ...(stepId ? { stepId } : {}),
        ...(engine ? { engine } : {}),
        ...(runId ? { runId } : {}),
        ...(token ? { token } : {}),
        ...(approvalId ? { approvalId } : {}),
        ...(threadId ? { threadId } : {}),
        ...(typeof params?.approved === "boolean" ? { approved: params.approved } : {}),
        ...(params?.cancel === true ? { cancel: true } : {}),
      }));
    }
    const cardId = trimmedString(params?.cardId);
    const run = params?.run;
    const revision = trimmedString(params?.revision);
    const updatedAt = params?.updatedAt;
    if (!stepId || !cardId || typeof run !== "number" || !Number.isSafeInteger(run) || run < 1 || !revision || typeof updatedAt !== "number" || !Number.isSafeInteger(updatedAt) || updatedAt < 0) {
      throw invalid("squadId, workflowId, stepId, cardId, run, revision and updatedAt are required");
    }
    return accepted(await runBoardWrite(deps, squad(squadId), "workflow-approve", {
      workflowId, stepId, cardId, run, revision, updatedAt,
      ...(typeof params?.approved === "boolean" ? { approved: params.approved } : {}),
      ...(params?.cancel === true ? { cancel: true } : {}),
      ...(params?.confirm === true ? { confirm: true } : {}),
    }));
  });

  method("clawsquads.workflow.grades", "operator.read", async (params) => {
    const workflowId = trimmedString(params?.workflowId);
    const limit = typeof params?.limit === "number" && Number.isInteger(params.limit) ? params.limit : 20;
    const manifest = squadOrFirst(params);
    if (!manifest) return { squadId: null, grades: [], trend: null };
    const grades = deps.ledger.unavailable
      ? []
      : deps.ledger.listWorkflowGrades({ squad: manifest.id, workflow: workflowId, limit });
    const trend = workflowId ? compareWorkflowGrades(grades) : null;
    return { squadId: manifest.id, grades, trend };
  });

  method("clawsquads.workflow.grade", "operator.write", async (params) => {
    const squadId = trimmedString(params?.squadId);
    const workflowId = trimmedString(params?.workflowId);
    if (!squadId || !workflowId) throw invalid("squadId and workflowId are required");
    return accepted(await runPanelAction(panelDepsFor(deps, squad(squadId)), "workflow-grade", {
      workflowId,
      ...(params?.runNumber !== undefined ? { runNumber: params.runNumber } : {}),
      ...(trimmedString(params?.auditorModel) ? { auditorModel: trimmedString(params?.auditorModel) } : {}),
    }));
  });

  method("clawsquads.workflow.rate", "operator.write", async (params) => {
    const squadId = trimmedString(params?.squadId);
    const gradeId = trimmedString(params?.gradeId);
    if (!squadId || !gradeId) throw invalid("squadId and gradeId are required");
    return accepted(await runPanelAction(panelDepsFor(deps, squad(squadId)), "workflow-rate", {
      gradeId,
      ...(params?.score !== undefined ? { score: params.score } : {}),
      ...(params?.comment !== undefined ? { comment: params.comment } : {}),
    }));
  });

  method("clawsquads.workflow.gradeSuggestion", "operator.write", (params) =>
    runGradeSuggestionMethod(deps, squad, params),
  );

  method("clawsquads.card.assign", "operator.write", async (params, authorize) => {
    const squadId = trimmedString(params?.squadId);
    const member = trimmedString(params?.member);
    const task = trimmedString(params?.task);
    const notes = trimmedString(params?.notes);
    if (!squadId || !member || !task) throw invalid("squadId, member, and task are required");
    const options = params?.session === undefined ? {} : { authorizeAssignment: assignmentAuthority(params.session, authorize) };
    return accepted(await runBoardWrite(deps, squad(squadId), "assign", { member, task, ...(notes ? { notes } : {}) }, options));
  });

  method("clawsquads.card.approve", "operator.write", async (params) => {
    const squadId = trimmedString(params?.squadId);
    const cardId = trimmedString(params?.cardId);
    if (!squadId || !cardId) throw invalid("squadId and cardId are required");
    const expectedUpdatedAt = optionalExpectedUpdatedAt(params);
    return accepted(await runBoardWrite(deps, squad(squadId), "card-approve", {
      cardId,
      ...(expectedUpdatedAt !== undefined ? { expectedUpdatedAt } : {}),
    }));
  });

  method("clawsquads.card.retry", "operator.write", async (params) => {
    const squadId = trimmedString(params?.squadId);
    const cardId = trimmedString(params?.cardId);
    if (!squadId || !cardId) throw invalid("squadId and cardId are required");
    const expectedUpdatedAt = optionalExpectedUpdatedAt(params);
    return accepted(await runBoardWrite(deps, squad(squadId), "card-retry", {
      cardId,
      ...(expectedUpdatedAt !== undefined ? { expectedUpdatedAt } : {}),
    }));
  });

  method("clawsquads.card.cancel", "operator.write", async (params) => {
    const squadId = trimmedString(params?.squadId);
    const cardId = trimmedString(params?.cardId);
    if (!squadId || !cardId) throw invalid("squadId and cardId are required");
    const expectedUpdatedAt = optionalExpectedUpdatedAt(params);
    return accepted(await runBoardWrite(deps, squad(squadId), "card-cancel", {
      cardId,
      ...(expectedUpdatedAt !== undefined ? { expectedUpdatedAt } : {}),
      ...(params?.archiveRunning === true ? { archiveRunning: true } : {}),
      ...(params?.confirm === true ? { confirm: true } : {}),
    }));
  });

  method("clawsquads.dashboard.design", "operator.write", async (params, authorize) => {
    const squadId = trimmedString(params?.squadId);
    const userPrompt = trimmedString(params?.prompt);
    if (!squadId || !userPrompt) throw invalid("squadId and prompt are required");
    if (userPrompt.length > MAX_DESIGN_PROMPT_CHARS) throw invalid(`prompt must be at most ${MAX_DESIGN_PROMPT_CHARS} characters`);
    const manifest = squad(squadId);
    const instructions = buildDashboardDesignPrompt(manifest, await resolveSquadSkin(manifest), userPrompt);
    const options = params?.session === undefined ? {} : { authorizeAssignment: assignmentAuthority(params.session, authorize) };
    const result = accepted(await runBoardWrite(deps, manifest, "assign", {
      member: manifest.coordinator.id,
      task: `Design custom dashboard: ${userPrompt.slice(0, 80)}`,
      notes: instructions,
      labels: ["dashboard"],
    }, options));
    return {
      ok: true,
      squadId: manifest.id,
      coordinatorId: manifest.coordinator.id,
      cardId: result.cardId,
      started: result.started,
      startError: result.startError,
      prompt: instructions,
    };
  });

  method("clawsquads.dashboard.seed", "operator.write", (params) =>
    runDashboardSeedMethod(deps, squad, params),
  );
}
