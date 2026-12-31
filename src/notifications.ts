// OpenClaw owns approval delivery, reviewer authorization, session routing and channel retries.
// Only a host-supplied tool or turn context may select the originating conversation.
import type { OpenClawPluginApi, OpenClawPluginToolContext } from "../api.js";
import type { PanelActionResult } from "./actions/types.js";
import { sha256 } from "./ledger/ledger-rows.js";
import type { NoticeGeneration, NoticeTarget, NotificationState, PendingNotice } from "./ledger/ports/notification-state.js";
import type { Ledger } from "./ledger/store.js";
import { listFirstClassMembers, listWorkflows, type SquadManifest, type SquadWorkflow } from "./manifest/squad-manifest.js";
import type { ClawCommandRunner } from "./runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "./runners/gateway-rpc.js";
import type { SquadRegistry } from "./squad/squad-registry.js";
import { isChatSessionKey } from "./squad/squad-registry.js";
import { boardPortFor, resolveBoardAdapterId } from "./workboard/adapters/index.js";
import { createBoardAdvancer } from "./workboard/advance-hook.js";
import { cardContext, cardOutcome } from "./workboard/card-outcome.js";
import { buildSquadNotice, type NoticeTone } from "./workboard/notice-format.js";
import { onInternalBoardWrite } from "./workboard/internal-board-observers.js";
import { createNotificationReconciler, watchesWorkflowApprovals } from "./workboard/notification-reconciler.js";
import { resumeDirectWorkflow } from "./workflow/direct/direct-runner.js";
import type { SavedDirectApproval } from "./workflow/direct/direct-state.js";
import { workflowReviewQueue } from "./workflow/workflow-gates.js";
import { formatWorkflowProposalDetail, proposalDigest, type PendingWorkflowProposal } from "./workflow/workflow-proposals.js";
import { approvalTitle, hasWorkflowApprovalLabel, readBoardCards, withWorkflowRunLock, workflowApprovalRequest, workflowRevision, type PendingWorkflowApproval, type WorkflowBoardCard } from "./workflow/workflow-run.js";
import { approvalPromptTarget, bindingFor, decisionKey, type ReviewGate } from "./workflow/approval-prompt.js";
export { bindingFor, type ReviewGate } from "./workflow/approval-prompt.js";

type Origin = Pick<OpenClawPluginToolContext, "agentId" | "sessionKey" | "sessionId" | "backgroundRun" | "inputProvenance">;
type NotificationDeps = {
  registry: SquadRegistry;
  ledger: Ledger;
  run: ClawCommandRunner;
  callGateway: GatewayRpcCaller;
  readHostConfig?: () => unknown;
  approveGate: (manifest: SquadManifest, gate: ReviewGate) => Promise<PanelActionResult>;
  denyGate?: (manifest: SquadManifest, gate: ReviewGate) => Promise<PanelActionResult>;
  approveWorkflowProposal?: (manifest: SquadManifest, entry: PendingWorkflowProposal, digest: string, expectedRevision: string | null) => Promise<PanelActionResult>;
  rejectWorkflowProposal?: (manifest: SquadManifest, workflowId: string, digest: string) => Promise<boolean>;
  expireLive: (manifest: SquadManifest) => void;
};
export type SquadNotifications = ReturnType<typeof registerSquadNotifications>;

const APPROVAL_MS = 600_000;
const APPROVAL_DETAIL_MAX = 16_384;

async function cancelDirectGate(rt: NoticeRuntime, manifest: SquadManifest, gate: SavedDirectApproval): Promise<PanelActionResult> {
  if (rt.deps.denyGate) return rt.deps.denyGate(manifest, gate);
  const workflow = listWorkflows(manifest).find((entry) => entry.id === gate.workflowId);
  if (!workflow) return { ok: false, errors: [`no workflow ${JSON.stringify(gate.workflowId)} in squad ${manifest.id}`] };
  const hostConfig = rt.deps.readHostConfig?.();
  const board = boardPortFor(manifest, { run: rt.deps.run, callGateway: rt.deps.callGateway, hostConfig, ledger: rt.deps.ledger, squadForMember: (id) => rt.deps.registry.byMember?.(id)?.manifest });
  const res = await resumeDirectWorkflow({ manifest, registry: rt.deps.registry, workflow, runId: gate.runId, stepId: gate.stepId, approved: false, run: rt.deps.run, callGateway: rt.deps.callGateway, hostConfig, board });
  return res.ok ? { ok: true } : { ok: false, errors: res.errors };
}
type ApprovalReply = { id: string; status?: string; decision?: string | null; createdAtMs?: number; expiresAtMs?: number };
type CardEvent = { id: string; kind: string; createdAt: number; message?: string };
type NoticeParams = Parameters<OpenClawPluginApi["runtime"]["system"]["postSessionNotice"]>[0];
type NoticeResult = Awaited<ReturnType<OpenClawPluginApi["runtime"]["system"]["postSessionNotice"]>>;
const RETRY_MS = [15_000, 60_000, 300_000];
const RECONCILE_MS = 30_000;

function isChatOrigin(origin: Origin) {
  return !origin.backgroundRun && isChatSessionKey(origin.sessionKey) &&
    (!origin.inputProvenance || origin.inputProvenance.kind === "external_user");
}

function sameSession(left: PendingNotice["target"], right?: PendingNotice["target"]) {
  return right !== undefined && left.agentId === right.agentId && left.sessionKey === right.sessionKey &&
    left.sessionId === right.sessionId && left.lifecycleRevision === right.lifecycleRevision;
}

export function recordNoticeResult(db: NotificationState, id: string, result: NoticeResult, mode: "channel" | "transcript" | "fallback") {
  if (result.status === "failed") {
    return result.stage === "delivery" && mode === "channel" && db.delivery(id) !== "transcript" ? "fallback" : "retry";
  }
  if (result.status === "skipped") db.complete(id, "skipped");
  else if (mode === "fallback" && !result.delivered) {
    db.transcript(id);
    return "retry";
  } else db.complete(id, result.delivered ? "channel" : "transcript");
  return "complete";
}

/** A rotated, deleted or remapped conversation cannot inherit an earlier session's delivery. */
export function sessionNotice(
  id: string,
  { target, text, local, systemEvent, noticeType, viewVersion, data, presentation }: PendingNotice,
  generation: NoticeGeneration | undefined,
): NoticeParams | undefined {
  if (!generation || !sameSession(target, generation)) return undefined;
  return {
    generation,
    idempotencyKey: sha256(`clawsquads:${id}`),
    notice: { type: noticeType, viewVersion, text, data, presentation },
    ...(systemEvent ? { systemEvent } : {}),
    ...(local || target.localOnly ? {} : { deliver: {} }),
  };
}

type NoticeRuntime = {
  api: OpenClawPluginApi;
  deps: NotificationDeps;
  active: Set<string>;
  activeProposals: Set<string>;
  retries: Map<string, ReturnType<typeof setTimeout>>;
  warn: (message: string) => void;
  state: () => NotificationState | undefined;
  isStopped: () => boolean;
  retry: (key: string, delay: number, action: () => void) => void;
  capture: (origin: Origin) => Promise<PendingNotice["target"] | undefined>;
  deliver: (db: NotificationState, id: string, notice: PendingNotice, attempt?: number) => Promise<void>;
  postFormatted: (
    db: NotificationState,
    id: string,
    target: PendingNotice["target"],
    local: boolean,
    input: Parameters<typeof buildSquadNotice>[0],
    extra?: { squad?: string; systemEvent?: string },
  ) => void;
  enqueueQuietEvent: (
    db: NotificationState,
    id: string,
    target: PendingNotice["target"],
    systemEvent: string | undefined,
    contextKey: string,
  ) => Promise<void>;
  decided: (squad: string, gate: ReviewGate) => boolean;
  trackDecision: (promise: Promise<unknown>) => void;
  checkBoard: (squad: string) => void;
  onSettled: (squadId: string) => void;
};

async function promptForGate(rt: NoticeRuntime, db: NotificationState, manifest: SquadManifest, gate: ReviewGate): Promise<void> {
  const squad = manifest.id;
  const key = bindingFor(squad, gate);
  if (rt.active.has(key)) return;
  const existing = db.prompt(key);
  const settle = (latest?: SquadManifest | null) => {
    db.settled(key);
    rt.deps.expireLive(latest ?? manifest);
    rt.onSettled(squad);
  };
  if (rt.decided(squad, gate)) {
    if (existing?.id) settle();
    return;
  }
  const now = Date.now();
  if (existing && !existing.id) {
    if (existing.attempts !== 1) return;
    if (existing.expires > now) return rt.retry(key, existing.expires - now, () => rt.checkBoard(squad));
  }
  const promptRoute = `gate:${key}`;
  let bound = approvalPromptTarget(db, squad, gate, key);
  // An internal write publishes the card before the assigning transaction binds its session.
  if (!bound && !("runId" in gate) && gate.cardId) {
    bound = await withWorkflowRunLock(squad, gate.workflowId, async () => db.target(`card:${gate.cardId}`, squad)?.target);
    if (rt.isStopped() || rt.active.has(key)) return;
  }
  const fallback = bound || existing ? undefined : db.target(`squad:${squad}`, squad)?.target;
  const liveFallback = fallback && await rt.capture(fallback);
  if (rt.isStopped() || rt.active.has(key)) return;
  const origin = bound ?? (fallback && sameSession(fallback, liveFallback) ? {
    ...fallback, localOnly: fallback.localOnly || liveFallback?.localOnly,
  } : undefined);
  const local = manifest.modelRouting === "local-only" || !!origin?.localOnly;
  const title = gate.title || gate.stepId;
  const postGateNotice = (prefix: string, isLocal: boolean, tone: NoticeTone, status: string, event: string, body?: string) => {
    if (origin) rt.postFormatted(db, `${prefix}:${key}`, origin, isLocal, {
      kind: "gate", tone, status, title, squadId: squad, squadName: manifest.name ?? squad, cardId: gate.cardId, body,
    }, { squad, systemEvent: gate.cardId ? cardContext(squad, gate.cardId, event) : undefined });
  };
  const review = () => postGateNotice(
    "review", local, "warning", "Review required", "pending",
    [gate.prompt, local ? "Local-only review required." : "No decision recorded."].filter(Boolean).join("\n\n"),
  );
  if (local || (existing?.id && existing.expires <= now)) {
    if (existing?.id) settle();
    return review();
  }
  let expires = existing?.id ? existing.expires : now + APPROVAL_MS;
  if (!existing?.id && !db.reserve(key, expires, now)) return;
  rt.active.add(key);
  try {
    const options = { scopes: ["operator.approvals" as const], fallbackToCli: false };
    const session = bound ? await rt.capture(bound) : origin && liveFallback;
    const current = rt.deps.registry.get(squad)?.manifest;
    if (rt.isStopped()) return;
    if (!current || current.modelRouting === "local-only" || rt.decided(squad, gate) ||
        (origin && !sameSession(origin, session))) return settle(current);
    if (origin && !bound) db.remember(promptRoute, squad, origin, now);
    let reply: ApprovalReply = existing?.id ? { status: "accepted", id: existing.id } : await db.registerPrompt(key, async () => {
      const request = workflowApprovalRequest(squad, gate);
      const registered = await rt.deps.callGateway<ApprovalReply>("plugin.approval.request", {
        pluginId: "clawsquads",
        ...request,
        description: "runId" in gate ? request.description : `${request.description} Deny cancels the held step and dependent cards and deletes their unmerged work, including worktrees.`,
        ...(session ? { agentId: session.agentId, sessionKey: session.sessionKey } : {}),
        timeoutMs: APPROVAL_MS,
        twoPhase: true,
      }, options);
      if (!registered?.id) throw new Error("Missing approval ID");
      if (registered.status === "accepted") {
        if (typeof registered.expiresAtMs === "number" && Number.isSafeInteger(registered.expiresAtMs)) expires = registered.expiresAtMs;
        db.accepted(key, registered.id, registered.createdAtMs, expires);
      }
      return registered;
    });
    if (rt.isStopped()) return;
    if (reply.status === "accepted" && expires > Date.now()) {
      const id = reply.id;
      reply = await rt.deps.callGateway<ApprovalReply>("plugin.approval.waitDecision", { id },
        { ...options, timeoutMs: Math.max(0, expires - Date.now()) + 5000 });
      if (reply?.id !== id) throw new Error("Mismatched approval ID");
    }
    if (rt.isStopped()) return;
    const rotated = origin && !sameSession(origin, await rt.capture(origin));
    if (rt.isStopped()) return;
    const latest = rt.deps.registry.get(squad)?.manifest;
    if (rotated || !latest || latest.modelRouting === "local-only" || rt.decided(squad, gate)) return settle(latest);
    if (reply.decision === "allow-once") {
      const result = await rt.deps.approveGate(latest, gate);
      const failures = result.ok && Array.isArray(result.startFailures) ? result.startFailures : [];
      if (!result.ok || failures.length) {
        postGateNotice("failed", local, "danger", failures.length ? "Approved · Start failed" : "Action failed", "unresolved",
          failures.length ? failures.map(({ stepId, error }) => `${stepId}: ${error}`).join("\n") :
            "Could not apply the decision. Check the latest task status here before trying again.");
        rt.warn(`could not apply approved action for ${squad}`);
      } else {
        postGateNotice("applied", true, "success", "Approved", "approved");
      }
    } else if (reply.decision === "deny") {
      const cancelled = "runId" in gate
        ? await cancelDirectGate(rt, latest, gate)
        : rt.deps.denyGate ? await rt.deps.denyGate(latest, gate) : { ok: true as const };
      if (!cancelled.ok) {
        postGateNotice("failed", local, "danger", "Action failed", "unresolved",
          "Could not cancel the denied step. Check the latest task status here before trying again.");
        rt.warn(`could not cancel denied ${"runId" in gate ? "direct " : ""}gate for ${squad}`);
        return settle(latest);
      }
      rt.deps.ledger.recordWorkflowApproval({
        squad, workflow: gate.workflowId, run: gate.run, step: gate.stepId, binding: decisionKey(gate),
        decision: "denied", via: "prompt", requested_by: null, at: Date.now(),
      });
    } else if (Date.now() >= expires) {
      settle(latest);
      return review();
    } else {
      review();
      rt.warn(`no decision for ${squad}`);
    }
    settle(latest);
  } catch (error) {
    if (!rt.isStopped()) {
      review();
      const receipt = db.prompt(key);
      if (receipt?.id && expires <= Date.now()) settle();
      else if (receipt?.id) rt.retry(key, Math.min(60_000, expires - Date.now()), () => rt.checkBoard(squad));
      else if (receipt?.attempts === 1 && !receipt.id) rt.retry(key, Math.max(0, expires - Date.now()), () => rt.checkBoard(squad));
    }
    throw error;
  } finally {
    rt.active.delete(key);
  }
}

async function processCardEvents(rt: NoticeRuntime, db: NotificationState, manifest: SquadManifest, card: WorkflowBoardCard, adapter: () => string): Promise<void> {
  const metadata = card.metadata as { archivedAt?: number; notifications?: CardEvent[]; stale?: { detectedAt: number } } | undefined;
  const internalResult = card.execution && (card.status === "done" || card.status === "blocked") &&
    !metadata?.notifications?.length && adapter() === "internal";
  if (typeof card.id !== "string" || metadata?.archivedAt || hasWorkflowApprovalLabel(card) ||
      (!internalResult && card.status !== "review" && card.status !== "blocked" && !metadata?.notifications?.length && !metadata?.stale)) return;
  const route = db.target(`card:${card.id}`, manifest.id);
  if (!route) return;
  const local = manifest.modelRouting === "local-only";
  const outcome = cardOutcome(card);
  const memberId = typeof card.agentId === "string" ? card.agentId : undefined;
  const owner = memberId
    ? listFirstClassMembers(manifest).find((m) => m.id === memberId)?.identity?.name ?? memberId
    : manifest.name ?? manifest.id;
  const squadName = manifest.name ?? manifest.id;
  const cardNoticeBase = {
    kind: "card" as const, title: outcome.title, squadId: manifest.id, squadName,
    memberId, memberName: owner, cardId: card.id, body: outcome.result, update: outcome.update,
  };
  if (card.status === "review") {
    const attempt = `review-sent:${card.id}:${outcome.startedAt ?? outcome.runId ?? card.createdAt ?? card.updatedAt}`;
    if (!db.hasNotice(attempt) && typeof card.updatedAt === "number" && card.updatedAt >= route.created) {
      rt.postFormatted(db, attempt, route.target, true, {
        ...cardNoticeBase, body: outcome.reviewSummary ?? outcome.result, tone: "info", status: "Ready for review",
      }, { squad: manifest.id, systemEvent: cardContext(manifest.id, card.id, "review") });
    }
  }
  const cardId = card.id;
  const queue = async (id: string, event: CardEvent) => {
    if (!event.id || !(event.createdAt >= route.created) || !["completed", "failed", "stale"].includes(event.kind)) return;
    if (db.hasNotice(id)) return;
    if (event.kind === "stale" || (event.kind === "completed" && !outcome.result && !outcome.update)) {
      await rt.enqueueQuietEvent(db, id, route.target, cardContext(manifest.id, cardId, event.kind), `clawsquads:card:${cardId}:${event.kind}`);
      return;
    }
    const failed = event.kind === "failed";
    const tone: NoticeTone = failed ? "danger" : "success";
    rt.postFormatted(db, id, route.target, failed ? local : true, {
      ...cardNoticeBase, tone, status: failed ? "Blocked" : "Completed",
    }, { squad: manifest.id, systemEvent: cardContext(manifest.id, cardId, event.kind) });
  };
  const event = outcome.event;
  if (event && (internalResult || metadata?.notifications?.includes(event))) {
    const id = `card:${cardId}:${event.id}`;
    if (outcome.updateAt && outcome.updateAt > event.createdAt && event.createdAt >= route.created) {
      const updateId = `${id}:update:${outcome.updateAt}`;
      if (!db.hasNotice(id)) db.included(updateId, Date.now());
      else await rt.enqueueQuietEvent(db, updateId, route.target, cardContext(manifest.id, cardId, "updated"), `clawsquads:card:${cardId}:update`);
    }
    await queue(id, event);
    return;
  }
  if (card.status === "blocked" && !internalResult && !metadata?.notifications?.length) {
    const at = typeof card.updatedAt === "number" ? card.updatedAt : (typeof card.startedAt === "number" ? card.startedAt : 0);
    const id = `blocked:${cardId}:${at}`;
    if (at >= route.created && !db.hasNotice(id)) {
      rt.postFormatted(db, id, route.target, local, {
        ...cardNoticeBase, tone: "danger", status: "Blocked",
      }, { squad: manifest.id, systemEvent: cardContext(manifest.id, cardId, "blocked") });
    }
    return;
  }
  const at = metadata?.stale?.detectedAt;
  if (!at || at < route.created || at < (outcome.startedAt ?? 0) || adapter() !== "openclaw") return;
  const id = `stale:${card.id}:${at}`;
  if (db.hasNotice(id)) return;
  const { events } = await rt.deps.callGateway<{ events: CardEvent[] }>(
    "workboard.notifications.events", { cardId: card.id }, { scopes: ["operator.read"] },
  );
  const stale = events.find((item) => item.kind === "stale" && item.createdAt === at);
  if (stale) await queue(id, stale);
}

function createNotificationTransport(
  api: OpenClawPluginApi,
  deps: NotificationDeps,
  state: () => NotificationState | undefined,
  isStopped: () => boolean,
  warn: (message: string) => void,
) {
  const retries = new Map<string, ReturnType<typeof setTimeout>>();

  function retry(key: string, delay: number, action: () => void) {
    if (isStopped() || retries.has(key)) return;
    const timer = setTimeout(() => { retries.delete(key); if (!isStopped()) action(); }, delay);
    timer.unref();
    retries.set(key, timer);
  }
  function clearRetries() { for (const timer of retries.values()) clearTimeout(timer); retries.clear(); }

  async function capture({ agentId, sessionKey, sessionId }: Origin): Promise<PendingNotice["target"] | undefined> {
    if (!agentId || !sessionKey) return undefined;
    const current = await api.runtime.system.captureSessionGeneration({ agentId, sessionKey });
    if (!current || current.agentId !== agentId || current.sessionKey !== sessionKey ||
        (sessionId && sessionId !== current.sessionId)) return undefined;
    const { storePath: _, ...target } = current;
    return target;
  }

  async function send(db: NotificationState, id: string, noticeInput: PendingNotice) {
    const { target } = noticeInput;
    const generation = await api.runtime.system.captureSessionGeneration({ agentId: target.agentId, sessionKey: target.sessionKey });
    if (isStopped()) return true;
    const manifest = noticeInput.squad === undefined ? undefined : deps.registry.get(noticeInput.squad)?.manifest;
    const local = noticeInput.local || (noticeInput.squad !== undefined && (!manifest || manifest.modelRouting === "local-only"));
    const notice = sessionNotice(id, { ...noticeInput, local, systemEvent: db.delivery(id) ? undefined : noticeInput.systemEvent }, generation);
    if (!notice) { db.complete(id, "skipped"); return true; }
    const result = await api.runtime.system.postSessionNotice(notice);
    const action = recordNoticeResult(db, id, result, notice.deliver ? "channel" : "transcript");
    if (action === "fallback") {
      const { deliver: _, systemEvent: _event, ...localParams } = notice;
      const fallback = await api.runtime.system.postSessionNotice(localParams);
      return recordNoticeResult(db, id, fallback, "fallback") === "complete";
    }
    if (notice.deliver && result.status === "posted" && !result.delivered) {
      api.logger.debug?.("clawsquads: OpenClaw posted the notice to the session transcript only");
    }
    return action === "complete";
  }

  async function deliver(db: NotificationState, id: string, notice: PendingNotice, attempt = 0) {
    if (isStopped()) return;
    try {
      if (id.startsWith("proposal:") && !id.endsWith(":result") && db.hasNotice(id.replace(/:[^:]+$/, ":result"))) {
        db.complete(id, "superseded");
        return;
      }
      if (await send(db, id, notice)) return;
    } catch {
      // A transport interruption leaves the same durable idempotency key pending.
    }
    const delay = RETRY_MS[attempt];
    if (delay !== undefined) retry(id, delay, () => void deliver(db, id, notice, attempt + 1));
    else warn("session notification retained for recovery");
  }

  function postFormatted(
    db: NotificationState,
    id: string,
    target: PendingNotice["target"],
    local: boolean,
    input: Parameters<typeof buildSquadNotice>[0],
    extra: { squad?: string; systemEvent?: string } = {},
  ) {
    const notice: PendingNotice = { target, local, ...extra, ...buildSquadNotice(input) };
    if (db.queue(id, notice, Date.now()) && !isStopped()) void deliver(db, id, notice);
  }

  async function enqueueQuietEvent(db: NotificationState, id: string, target: PendingNotice["target"], systemEvent: string | undefined, contextKey: string) {
    if (!systemEvent || db.hasNotice(id)) return;
    const generation = await api.runtime.system.captureSessionGeneration({ agentId: target.agentId, sessionKey: target.sessionKey });
    if (isStopped() || db.hasNotice(id) || !generation || !sameSession(target, generation)) return;
    api.runtime.system.enqueueSystemEvent(systemEvent, {
      agentId: generation.agentId, sessionKey: generation.sessionKey, contextKey, replace: true,
    });
    db.included(id, Date.now());
  }

  async function notify(action: (db: NotificationState) => Promise<void>) {
    try {
      const db = state();
      if (db && !isStopped()) await action(db);
    } catch {
      warn("session notification unavailable, review the ClawSquads tab");
    }
  }

  return { retries, retry, clearRetries, capture, deliver, postFormatted, enqueueQuietEvent, notify };
}

async function promptForWorkflowProposal(
  rt: NoticeRuntime,
  db: NotificationState,
  origin: Origin,
  entry: PendingWorkflowProposal,
  manifest: SquadManifest,
  previous?: SquadWorkflow,
): Promise<"requested" | "saved" | "rejected" | "workshop"> {
  const digest = proposalDigest(entry);
  const proposalKey = `${manifest.id}:${digest}`;
  if (rt.activeProposals.has(proposalKey)) return "requested";
  rt.activeProposals.add(proposalKey);
  const wf = entry.workflow;
  const title = wf.name ?? wf.id;
  let noticeTarget: PendingNotice["target"] | undefined;
  const postFallback = () => {
    if (noticeTarget && !rt.isStopped()) rt.postFormatted(db, `workflow:${manifest.id}:${digest}`, noticeTarget, true, {
      kind: "workflow", tone: "warning", status: "Workflow change", title,
      squadId: manifest.id, squadName: manifest.name ?? manifest.id, body: "Review this change in the Workshop.",
    }, { squad: manifest.id });
    return "workshop" as const;
  };
  let waitTracked = false;
  try {
    const detail = formatWorkflowProposalDetail(manifest, wf, previous, entry.submittedBy);
    const expectedRevision = previous ? workflowRevision(previous) : null;
    const fromChat = isChatOrigin(origin);
    noticeTarget = fromChat && origin.sessionId ? await rt.capture(origin) : undefined;
    const latest = () => rt.deps.registry.get(manifest.id)?.manifest;
    const current = latest();
    const apply = rt.deps.approveWorkflowProposal;
    if (rt.isStopped() || !current || (fromChat && !noticeTarget) || manifest.modelRouting === "local-only" || current.modelRouting === "local-only" ||
        noticeTarget?.localOnly || !apply || detail.length > APPROVAL_DETAIL_MAX) return postFallback();
    const settle = async (reply: ApprovalReply, expires: number) => {
      const session = noticeTarget && await rt.capture(noticeTarget);
      const live = latest();
      if (rt.isStopped() || !live || live.modelRouting === "local-only" || session?.localOnly ||
          (noticeTarget && !sameSession(noticeTarget, session)) || Date.now() >= expires) return postFallback();
      if (reply.decision === "allow-once") {
        const result = await apply(live, entry, digest, expectedRevision);
        rt.deps.expireLive(live);
        rt.onSettled(live.id);
        if (noticeTarget) rt.postFormatted(db, `workflow:${live.id}:${digest}:${result.ok ? "approved" : "failed"}`, noticeTarget, true, {
          kind: "workflow", tone: result.ok ? "success" : "danger", status: result.ok ? "Approved" : "Apply failed",
          title, squadId: live.id, squadName: live.name ?? live.id, body: result.ok ? "Workflow saved." : result.errors.join("; "),
        }, { squad: live.id });
        return result.ok ? "saved" as const : "workshop" as const;
      }
      if (reply.decision === "deny" && await rt.deps.rejectWorkflowProposal?.(live, wf.id, digest)) {
        rt.deps.expireLive(live);
        rt.onSettled(live.id);
        if (noticeTarget) rt.postFormatted(db, `workflow:${live.id}:${digest}:rejected`, noticeTarget, true, {
          kind: "workflow", tone: "neutral", status: "Rejected", title, squadId: live.id, squadName: live.name ?? live.id,
        }, { squad: live.id });
        return "rejected" as const;
      }
      return postFallback();
    };
    const options = { scopes: ["operator.approvals" as const], fallbackToCli: false };
    const deadline = Date.now() + APPROVAL_MS;
    const reply = await rt.deps.callGateway<ApprovalReply>("plugin.approval.request", {
      pluginId: "clawsquads",
      title: approvalTitle(`Workflow change: ${title}`),
      description: previous ? "Approve saving these changes to the workflow." : "Approve adding this workflow to the squad.",
      detail, severity: "warning", allowedDecisions: ["allow-once", "deny"],
      ...(noticeTarget ? { agentId: noticeTarget.agentId, sessionKey: noticeTarget.sessionKey } : {}),
      timeoutMs: APPROVAL_MS, twoPhase: true,
    }, options);
    if (!reply?.id || rt.isStopped()) return postFallback();
    const expires = typeof reply.expiresAtMs === "number" && Number.isSafeInteger(reply.expiresAtMs) ? reply.expiresAtMs : deadline;
    if (reply.status !== "accepted") return await settle(reply, expires);
    if (expires <= Date.now()) return postFallback();
    rt.trackDecision(rt.deps.callGateway<ApprovalReply>("plugin.approval.waitDecision", { id: reply.id },
      { ...options, timeoutMs: expires - Date.now() + 5000 })
      .then((decision) => rt.isStopped() ? "workshop" as const : decision?.id === reply.id ? settle(decision, expires) : postFallback())
      .catch(() => postFallback())
      .finally(() => rt.activeProposals.delete(proposalKey)));
    waitTracked = true;
    return "requested";
  } catch {
    return postFallback();
  } finally {
    if (!waitTracked) rt.activeProposals.delete(proposalKey);
  }
}

async function observeBoardState(
  rt: NoticeRuntime,
  reconciler: ReturnType<typeof createNotificationReconciler>,
  manifest: SquadManifest,
  cards: WorkflowBoardCard[] | undefined,
  pending?: PendingWorkflowApproval[],
  force = false,
  direct?: SavedDirectApproval[],
  changed = cards,
) {
  if (rt.isStopped()) return;
  const db = rt.state();
  if (!db) return;
  for (const gate of pending ?? []) {
    const receipt = db.prompt(bindingFor(manifest.id, gate));
    if (receipt?.requestedAt) gate.requestedAt = receipt.requestedAt;
  }
  const gates = cards && reconciler.inspect(manifest, cards, pending, force);
  const squad = manifest.id;
  const checkpoints = direct ?? await reconciler.directApprovals(manifest, force);
  if (rt.isStopped()) return;
  for (const gate of workflowReviewQueue(gates, checkpoints).all) {
    void promptForGate(rt, db, manifest, gate).catch(() => rt.warn(`approval unavailable for ${squad}/${gate.workflowId}/${gate.stepId}, review the board`));
  }
  if (!cards || !gates || !changed) return;
  let complete = true;
  if (db.watching(squad)) {
    let adapterId: string | undefined;
    const adapter = () => adapterId ??= resolveBoardAdapterId(manifest, rt.deps.readHostConfig?.());
    for (const card of changed) {
      try { await processCardEvents(rt, db, manifest, card, adapter); }
      catch { complete = false; rt.warn(`could not check card events for ${squad}`); }
    }
  }
  if (complete) reconciler.complete(manifest, cards);
}
export function registerSquadNotifications(api: OpenClawPluginApi, deps: NotificationDeps) {
  const active = new Set<string>();
  const activeProposals = new Set<string>();
  const pendingDecisions = new Set<Promise<unknown>>();
  const trackDecision = (p: Promise<unknown>) => { pendingDecisions.add(p); void p.finally(() => pendingDecisions.delete(p)); };
  const warn = (message: string) => api.logger.warn(`clawsquads: ${message}`);
  const state = () => deps.ledger.notificationState();
  let stopped = false;
  let signalApprovalSettled: ((squadId: string) => void) | undefined;
  const { retries, retry, clearRetries, capture, deliver, postFormatted, enqueueQuietEvent, notify } =
    createNotificationTransport(api, deps, state, () => stopped, warn);
  const reconciler = createNotificationReconciler();
  const decided = (squad: string, gate: ReviewGate) =>
    deps.ledger.listWorkflowApprovals({ squad, workflow: gate.workflowId, run: gate.run })
      .some((row) => row.step === gate.stepId && row.binding === decisionKey(gate));
  const explicit = new Set<string>();
  const checks = createBoardAdvancer(async (squad) => {
    const force = explicit.delete(squad);
    const manifest = deps.registry.get(squad)?.manifest;
    if (!manifest || stopped) return;
    const db = state();
    if (!db) return;
    if (!watchesWorkflowApprovals(manifest, db) && !db.watching(squad)) return;
    const board = boardPortFor(manifest, { run: deps.run, callGateway: deps.callGateway, hostConfig: deps.readHostConfig?.(), ledger: deps.ledger, squadForMember: (id) => deps.registry.byMember?.(id)?.manifest });
    const result = await readBoardCards(deps.run, squad, deps.callGateway, { share: true, board });
    await observeBoardState(rt, reconciler, manifest, result.ok ? result.cards : undefined, undefined, force);
  }, (squad) => warn(`could not check notifications for ${squad}`));
  function checkBoard(squad: string) { if (!stopped) { explicit.add(squad); checks.request(squad); } }
  const rt: NoticeRuntime = {
    api, deps, active, activeProposals, retries, warn, state, isStopped: () => stopped, retry, capture, deliver,
    postFormatted, enqueueQuietEvent, decided, trackDecision, checkBoard, onSettled: (squadId) => signalApprovalSettled?.(squadId),
  };
  const observe = (manifest: SquadManifest, cards: WorkflowBoardCard[] | undefined, pending?: PendingWorkflowApproval[], force = false, direct?: SavedDirectApproval[], changed = cards) =>
    observeBoardState(rt, reconciler, manifest, cards, pending, force, direct, changed);
  const reconcile = (db: NotificationState) => {
    const manifests = deps.registry.list().flatMap(({ manifest }) => manifest ? [manifest] : []);
    for (const squad of reconciler.tick(manifests, db)) checks.request(squad, { ifIdle: true });
  };
  let stopScope: (() => Promise<void>) | undefined;
  let stopWatching: (() => void) | undefined;
  api.registerService?.({
    id: "clawsquads-board-notifications",
    apiVersion: 2,
    start(ctx) {
      const events = ctx.gatewayEvents;
      signalApprovalSettled = events && ((squadId) => events.emit("approval-settled", { squadId }, { scope: "operator.read" }));
      if (deps.run) stopWatching = onInternalBoardWrite(deps.run, (squadId, cards, changed) => {
        if (stopped) return;
        const manifest = deps.registry.get(squadId)?.manifest;
        if (!manifest || resolveBoardAdapterId(manifest, deps.readHostConfig?.()) !== "internal") return;
        deps.expireLive(manifest);
        void observe(manifest, cards, undefined, false, [], changed).catch(() => warn(`could not check notifications for ${squadId}`));
        events?.emit("board-changed", { squadId }, { scope: "operator.read" });
      });
      const scope = ctx.scheduler.scope();
      stopScope = () => scope.stop();
      scope.schedule({
        id: "board-notifications", delayMs: RECONCILE_MS, everyMs: RECONCILE_MS,
        run: () => notify(async (db) => { if (!scope.signal.aborted) reconcile(db); }),
      });
    },
    async stop() {
      stopWatching?.(); stopWatching = undefined; signalApprovalSettled = undefined;
      await stopScope?.(); stopScope = undefined;
    },
  });
  api.on("gateway_start", () => {
    stopped = false;
    void notify(async (db) => { db.prune(Date.now()); reconcile(db); for (const { id, notice } of db.pending()) await deliver(db, id, notice); });
  });
  api.on("gateway_stop", () => { stopped = true; clearRetries(); pendingDecisions.clear(); activeProposals.clear(); });
  return {
    checkBoard,
    captureSession: capture,
    async resolveWorkflowPrompt(id: string, approved: boolean, target: NoticeTarget | undefined): Promise<PanelActionResult> {
      if (target && !sameSession(target, await capture(target))) {
        return { ok: false, errors: ["The conversation for this approval has changed. Try again after the request expires."] };
      }
      await deps.callGateway("approval.resolve", { kind: "plugin", id, decision: approved ? "allow-once" : "deny" },
        { scopes: ["operator.approvals"], fallbackToCli: false });
      return { ok: true, decisionSent: true };
    },
    async canDecideCard(origin: Origin, squad: string, cardId: string) {
      const route = state()?.target(`card:${cardId}`, squad)?.target;
      if (!route || !isChatOrigin(origin) || stopped) return false;
      const current = await capture(origin);
      return !stopped && sameSession(route, current);
    },
    onBoardRead(manifest: SquadManifest, cards: WorkflowBoardCard[] | undefined, pending: PendingWorkflowApproval[], direct?: SavedDirectApproval[]) {
      void observe(manifest, cards, pending, false, direct).catch(() => warn(`could not check notifications for ${manifest.id}`));
    },
    hasPendingApproval(squad: string, gate: PendingWorkflowApproval) {
      const key = bindingFor(squad, gate);
      if (active.has(key)) return true;
      const pending = state()?.prompt(key);
      return Boolean(pending?.id && pending.expires > Date.now());
    },
    onAssignment: (origin: Origin, squad: string, cardId: string, assignedAt = Date.now(), parents?: readonly string[]) => notify(async (db) => {
      try {
        const localOnly = deps.registry.get(squad)?.manifest?.modelRouting === "local-only";
        if (isChatOrigin(origin) && origin.sessionId) {
          const target = await capture(origin);
          if (target) {
            const isLocal = localOnly || !!target.localOnly;
            db.rememberAssignment(squad, cardId, target, isLocal, assignedAt);
            db.rememberSquadRoute(squad, target, isLocal, assignedAt);
            return;
          }
        }
        const parentTargets = parents?.map((p) => db.target(`card:${p}`, squad)?.target);
        const inherited = parentTargets?.[0];
        if (inherited && parentTargets?.every((target) => sameSession(inherited, target))) {
          db.rememberAssignment(squad, cardId, inherited, localOnly || parentTargets.some((target) => !!target?.localOnly), assignedAt);
        }
      } finally { checkBoard(squad); }
    }),
    proposal: (origin: Origin, id: string, squad: string, local: boolean) => notify(async (db) => {
      const target = await capture(origin);
      if (!target) return;
      db.remember(`proposal:${id}`, null, { ...target, localOnly: local }, Date.now());
      postFormatted(db, `proposal:${id}:pending`, target, local, {
        kind: "proposal", tone: "info", status: "Proposed squad", title: squad, squadId: squad, squadName: squad,
        body: `Review the proposed squad ${squad} in ClawSquads.`,
      });
    }),
    outcome: (id: string, text: string, local: boolean, stage: "result" | "pending-review" | "apply-failed" = "result") => notify(async (db) => {
      const target = db.target(`proposal:${id}`)?.target;
      if (!target) return;
      const tone: NoticeTone = stage === "apply-failed" ? "danger" : stage === "pending-review" ? "warning" : "success";
      const status = stage === "apply-failed" ? "Apply failed" : stage === "pending-review" ? "Pending review" : "Proposal update";
      postFormatted(db, `proposal:${id}:${stage}`, target, local, { kind: "proposal", tone, status, title: id, body: text });
    }),
    async workflow(origin: Origin, entry: PendingWorkflowProposal, manifest: SquadManifest, previous?: SquadWorkflow) {
      try {
        const db = state();
        if (db && !stopped) return await promptForWorkflowProposal(rt, db, origin, entry, manifest, previous);
      } catch {
        warn("workflow notification unavailable, review the Workshop");
      }
      return "workshop" as const;
    },
  };
}
