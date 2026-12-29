// OpenClaw owns approval delivery, reviewer authorization, session routing and channel retries.
// Only a host-supplied tool or turn context may select the originating conversation.
import type { OpenClawPluginApi } from "../api.js";
import type { PanelActionResult } from "./actions/types.js";
import { sha256 } from "./ledger/ledger-rows.js";
import type { NoticeGeneration, NotificationState, PendingNotice } from "./ledger/ports/notification-state.js";
import type { Ledger } from "./ledger/store.js";
import { listFirstClassMembers, listWorkflows, type SquadManifest } from "./manifest/squad-manifest.js";
import type { ClawCommandRunner } from "./runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "./runners/gateway-rpc.js";
import type { SquadRegistry } from "./squad/squad-registry.js";
import { boardPortFor, resolveBoardAdapterId } from "./workboard/adapters/index.js";
import { createBoardAdvancer } from "./workboard/advance-hook.js";
import { cardContext, cardDecision, cardOutcome, outcomeText, type CardDecision } from "./workboard/card-outcome.js";
import { buildSquadNotice, type NoticeTone } from "./workboard/notice-format.js";
import { onInternalBoardWrite } from "./workboard/internal-board-observers.js";
import { readDirectRunCheckpoints, type SavedDirectApproval } from "./workflow/direct/direct-state.js";
import { workflowReviewQueue } from "./workflow/workflow-gates.js";
import {
  approvalKey, approvalTitle, hasWorkflowApprovalLabel, latestWorkflowCards, pendingWorkflowApprovals, readBoardCards, workflowApprovalRequest,
  type PendingWorkflowApproval, type WorkflowBoardCard,
} from "./workflow/workflow-run.js";

type Origin = { agentId?: string; sessionKey?: string; sessionId?: string };
export type ReviewGate = PendingWorkflowApproval | SavedDirectApproval;
type CardPrompt = CardDecision & { title: string; prompt: string };
type Decision = ReviewGate | CardPrompt;
type NotificationDeps = {
  registry: SquadRegistry;
  ledger: Ledger;
  run: ClawCommandRunner;
  callGateway: GatewayRpcCaller;
  readHostConfig?: () => unknown;
  approveGate: (manifest: SquadManifest, gate: ReviewGate) => Promise<PanelActionResult>;
  decideCard: (manifest: SquadManifest, decision: CardDecision) => Promise<PanelActionResult>;
  expireLive: (manifest: SquadManifest) => void;
};
export type SquadNotifications = ReturnType<typeof registerSquadNotifications>;

const APPROVAL_MS = 600_000;
const decisionKey = (gate: ReviewGate) => "runId" in gate
  ? JSON.stringify(["direct", gate.runId, gate.stepId, gate.requestedAt])
  : approvalKey(gate);
export const bindingFor = (squad: string, gate: ReviewGate | CardDecision) => "action" in gate
  ? JSON.stringify([squad, gate.action, gate.cardId, gate.updatedAt])
  : JSON.stringify([squad, gate.workflowId, gate.stepId, decisionKey(gate)]);

/** Candidate IDs only. The current card must still match the entire binding before exposing an action. */
export function pendingTaskIds(squad: string, bindings: Iterable<string>) {
  const ids = new Set<string>();
  for (const key of bindings) {
    let parts: unknown;
    try { parts = JSON.parse(key); } catch { continue; }
    if (!Array.isArray(parts) || parts[0] !== squad || typeof parts[2] !== "string" || typeof parts[3] !== "number") continue;
    if (parts[1] === "card-approve" || parts[1] === "card-retry") ids.add(parts[2]);
  }
  return ids;
}

function approvalRequest(squad: string, gate: Decision) {
  if (!("action" in gate)) return workflowApprovalRequest(squad, gate);
  const retry = gate.action === "card-retry";
  return {
    title: approvalTitle(`${retry ? "Retry" : "Accept"} ${gate.title}`),
    description: retry ? "Restart this task once. Work already performed may repeat."
      : "Accept this result and mark the task done. Dependent work may start.",
    detail: `${squad} · ${gate.title}\n${gate.prompt}`.trim(),
    severity: "warning", allowedDecisions: ["allow-once", "deny"],
  };
}
type ApprovalReply = { id: string; status?: string; decision?: string | null; createdAtMs?: number; expiresAtMs?: number };
type CardEvent = { id: string; kind: string; createdAt: number; message?: string };
type NoticeParams = Parameters<OpenClawPluginApi["runtime"]["system"]["postSessionNotice"]>[0];
type NoticeResult = Awaited<ReturnType<OpenClawPluginApi["runtime"]["system"]["postSessionNotice"]>>;
const RETRY_MS = [15_000, 60_000, 300_000];
const RECONCILE_MS = 30_000;
const BOARDS_PER_PASS = 4;

function gated(manifest: SquadManifest) {
  return listWorkflows(manifest).some((workflow) => workflow.steps.some((step) => step.approval));
}

/** A host-confirmed unchanged revision returns the same cards, including on a closed panel. */
export function createNotificationReconciler(readHostConfig?: () => unknown) {
  let cursor: string | undefined;
  const observed = new WeakMap<WorkflowBoardCard[], SquadManifest>();
  return {
    tick(manifests: readonly SquadManifest[], db: NotificationState) {
      // Rotate even on read failures, so a slow board cannot starve other squads.
      const start = manifests.findIndex(({ id }) => id === cursor) + 1;
      const boards: string[] = [];
      for (let offset = 0; offset < manifests.length && boards.length < BOARDS_PER_PASS; offset++) {
        const manifest = manifests[(start + offset) % manifests.length]!;
        if ((manifest.modelRouting !== "local-only" && gated(manifest)) || db.watching(manifest.id)) boards.push(manifest.id);
      }
      cursor = boards.at(-1);
      return boards;
    },
    inspect(manifest: SquadManifest, cards: WorkflowBoardCard[], pending?: PendingWorkflowApproval[], force = false) {
      // New routes and expired requests must be checked even at the same board revision.
      if (force) observed.delete(cards);
      else if (observed.get(cards) === manifest) return undefined;
      return pending ?? (gated(manifest) ? pendingWorkflowApprovals(manifest, latestWorkflowCards(manifest.id, cards, "workboard"), readHostConfig?.()) : []);
    },
    complete(manifest: SquadManifest, cards: WorkflowBoardCard[]) {
      observed.set(cards, manifest);
    },
  };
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
  if (!generation || generation.agentId !== target.agentId || generation.sessionKey !== target.sessionKey ||
      generation.sessionId !== target.sessionId || generation.lifecycleRevision !== target.lifecycleRevision) return undefined;
  return {
    generation,
    idempotencyKey: sha256(`clawsquads:${id}`),
    notice: {
      type: noticeType ?? "clawsquads",
      text,
      data: data ?? {},
      ...(viewVersion !== undefined ? { viewVersion } : {}),
      ...(presentation ? { presentation: presentation as NoticeParams["notice"]["presentation"] } : {}),
    },
    ...(systemEvent ? { systemEvent } : {}),
    ...(local || target.localOnly ? {} : { deliver: {} }),
  };
}

export function registerSquadNotifications(api: OpenClawPluginApi, deps: NotificationDeps) {
  const active = new Set<string>();
  const retries = new Map<string, ReturnType<typeof setTimeout>>();
  const warn = (message: string) => api.logger.warn(`clawsquads: ${message}`);
  const state = () => deps.ledger.notificationState();
  let stopped = false;
  let signalApprovalSettled: ((squadId: string) => void) | undefined;

  function retry(key: string, delay: number, action: () => void) {
    if (stopped || retries.has(key)) return;
    const timer = setTimeout(() => {
      retries.delete(key);
      if (!stopped) action();
    }, delay);
    timer.unref();
    retries.set(key, timer);
  }

  async function capture({ agentId, sessionKey, sessionId }: Origin) {
    if (!agentId || !sessionKey) return undefined;
    const current = await api.runtime.system.captureSessionGeneration({ agentId, sessionKey });
    if (!current || (sessionId && sessionId !== current.sessionId)) return undefined;
    const { storePath: _, ...target } = current;
    return target;
  }

  async function deliver(db: NotificationState, id: string, notice: PendingNotice, attempt = 0) {
    if (stopped) return;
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

  async function send(db: NotificationState, id: string, notice: PendingNotice) {
    const { target } = notice;
    const generation = await api.runtime.system.captureSessionGeneration({ agentId: target.agentId, sessionKey: target.sessionKey });
    if (stopped) return true;
    const manifest = notice.squad === undefined ? undefined : deps.registry.get(notice.squad)?.manifest;
    const local = notice.local || (notice.squad !== undefined && (!manifest || manifest.modelRouting === "local-only"));
    const params = sessionNotice(id, { ...notice, local, systemEvent: db.delivery(id) ? undefined : notice.systemEvent }, generation);
    if (!params) {
      db.complete(id, "skipped");
      return true;
    }
    const result = await api.runtime.system.postSessionNotice(params);
    const action = recordNoticeResult(db, id, result, params.deliver ? "channel" : "transcript");
    if (action === "fallback") {
      // OpenClaw sends to the channel before appending the transcript. Keep the same
      // idempotency key so a successful channel retry cannot duplicate this local copy.
      const { deliver: _, systemEvent: _event, ...localParams } = params;
      const fallback = await api.runtime.system.postSessionNotice(localParams);
      return recordNoticeResult(db, id, fallback, "fallback") === "complete";
    }
    if (params.deliver && result.status === "posted" && !result.delivered) {
      api.logger.debug?.("clawsquads: OpenClaw posted the notice to the session transcript only");
    }
    return action === "complete";
  }

  function post(db: NotificationState, id: string, notice: PendingNotice) {
    // Persist before returning, without holding a tool or a write lock open on channel I/O.
    if (db.queue(id, notice, Date.now()) && !stopped) {
      void deliver(db, id, notice);
    }
  }

  function postFormatted(
    db: NotificationState,
    id: string,
    target: PendingNotice["target"],
    local: boolean,
    input: Parameters<typeof buildSquadNotice>[0],
    extra: { squad?: string; systemEvent?: string } = {},
  ) {
    const built = buildSquadNotice(input);
    post(db, id, {
      target,
      local,
      ...(extra.squad !== undefined ? { squad: extra.squad } : {}),
      ...(extra.systemEvent ? { systemEvent: extra.systemEvent } : {}),
      text: built.text,
      noticeType: built.noticeType,
      viewVersion: built.viewVersion,
      data: built.data as unknown as Record<string, unknown>,
      presentation: built.presentation as unknown as Record<string, unknown>,
    });
  }

  async function enqueueQuietEvent(
    db: NotificationState,
    id: string,
    target: PendingNotice["target"],
    systemEvent: string | undefined,
    contextKey: string,
  ) {
    if (!systemEvent || db.hasNotice(id)) return;
    db.included(id, Date.now());
    const generation = await api.runtime.system.captureSessionGeneration({ agentId: target.agentId, sessionKey: target.sessionKey });
    if (stopped || !generation || generation.agentId !== target.agentId || generation.sessionKey !== target.sessionKey ||
        generation.sessionId !== target.sessionId || generation.lifecycleRevision !== target.lifecycleRevision) return;
    api.runtime.system.enqueueSystemEvent?.(systemEvent, {
      agentId: generation.agentId,
      sessionKey: generation.sessionKey,
      contextKey,
      replace: true,
    });
  }

  // The source commits before notifying. Delivery failure must never turn a successful write into a retry.
  async function notify(action: (db: NotificationState) => Promise<void>) {
    try {
      const db = state();
      if (db && !stopped) await action(db);
    } catch {
      warn("session notification unavailable, review the ClawSquads tab");
    }
  }

  const decided = (squad: string, gate: Decision) => !("action" in gate) &&
    deps.ledger.listWorkflowApprovals({ squad, workflow: gate.workflowId, run: gate.run })
      .some((row) => row.step === gate.stepId && row.binding === decisionKey(gate));

  async function prompt(db: NotificationState, manifest: SquadManifest, gate: Decision) {
    const squad = manifest.id;
    const key = bindingFor(squad, gate);
    if (active.has(key)) return;
    const existing = db.prompt(key);
    const settle = (latest?: SquadManifest | null) => {
      db.settled(key);
      deps.expireLive(latest ?? manifest);
      signalApprovalSettled?.(squad);
    };
    if (decided(squad, gate)) {
      if (existing?.id) settle();
      return;
    }
    const now = Date.now();
    if (existing && !existing.id) {
      if (existing.attempts !== 1) return;
      if (existing.expires > now) return retry(key, existing.expires - now, () => checkBoard(squad));
    }
    const origin = gate.cardId ? db.target(`card:${gate.cardId}`, squad)?.target : undefined;
    const task = "action" in gate;
    if (task && !origin) return;
    const local = manifest.modelRouting === "local-only" || !!origin?.localOnly;
    const title = gate.title || (task ? "Task" : gate.stepId);
    const review = () => {
      if (origin) postFormatted(db, `review:${key}`, origin, local, {
        kind: "gate", tone: "warning", status: "Review required", title,
        squadId: squad, squadName: manifest.name ?? squad, cardId: gate.cardId,
        body: [gate.prompt, local ? "Local-only review required." : "No decision recorded. Ask me here for a new approval request."].filter(Boolean).join("\n\n"),
      }, { squad, systemEvent: gate.cardId ? cardContext(squad, gate.cardId, "pending") : undefined });
    };
    if (local || (existing?.id && existing.expires <= now)) {
      if (existing?.id) settle();
      return review();
    }
    let expires = existing?.id ? existing.expires : now + APPROVAL_MS;
    if (!existing?.id && !db.reserve(key, expires, now)) return;
    active.add(key);
    try {
      const options = { scopes: ["operator.approvals" as const], fallbackToCli: false };
      const session = origin && await capture(origin);
      const current = deps.registry.get(squad)?.manifest;
      if (stopped) return;
      if (!current || current.modelRouting === "local-only" || decided(squad, gate) ||
          (origin && session?.lifecycleRevision !== origin.lifecycleRevision)) {
        return settle(current);
      }
      let reply: ApprovalReply;
      if (existing?.id) {
        reply = { status: "accepted", id: existing.id };
      } else {
        reply = await deps.callGateway<ApprovalReply>("plugin.approval.request", {
          pluginId: "clawsquads",
          ...approvalRequest(squad, gate),
          ...(session ? { agentId: session.agentId, sessionKey: session.sessionKey } : {}),
          timeoutMs: APPROVAL_MS,
          twoPhase: true,
        }, options);
        if (!reply?.id) throw new Error("Missing approval ID");
        if (reply.status === "accepted") {
          if (typeof reply.expiresAtMs === "number" && Number.isSafeInteger(reply.expiresAtMs)) expires = reply.expiresAtMs;
          db.accepted(key, reply.id, reply.createdAtMs, expires);
        } else if (!existing && reply.decision === null && !stopped && !decided(squad, gate)) {
          // A two-phase request with no available reviewer returns immediately without acceptance.
          // Keep the card held and check once more after the original request window.
          review();
          retry(key, Math.max(0, expires - Date.now()), () => checkBoard(squad));
          return;
        }
      }
      if (stopped) return;
      if (reply.status === "accepted" && expires > Date.now()) {
        const id = reply.id;
        reply = await deps.callGateway<ApprovalReply>("plugin.approval.waitDecision", { id },
          { ...options, timeoutMs: Math.max(0, expires - Date.now()) + 5000 });
        if (reply?.id !== id) throw new Error("Mismatched approval ID");
      }
      if (stopped) return;
      const rotated = origin && (await capture(origin))?.lifecycleRevision !== origin.lifecycleRevision;
      if (stopped) return;
      const latest = deps.registry.get(squad)?.manifest;
      if (rotated || !latest || latest.modelRouting === "local-only" || decided(squad, gate)) return settle(latest);
      if (Date.now() >= expires) {
        settle(latest);
        return review();
      }
      if (reply.decision === "allow-once") {
        // The same action used by the panel rechecks the run, workflow revision and live card version.
        const result = task ? await deps.decideCard(latest, gate) : await deps.approveGate(latest, gate);
        if (!result.ok) {
          if (origin) postFormatted(db, `failed:${key}`, origin, local, {
            kind: "gate", tone: "danger", status: "Action failed", title,
            squadId: squad, squadName: manifest.name ?? squad, cardId: gate.cardId,
            body: "Could not apply the decision. Check the latest task status here before trying again.",
          }, { squad, systemEvent: gate.cardId ? cardContext(squad, gate.cardId, "unresolved") : undefined });
          warn(`could not apply approved action for ${squad}`);
        } else if (origin) {
          const retrying = task && gate.action === "card-retry";
          const label = retrying ? result.started ? "Restarted" : "Queued" : task ? "Accepted" : "Approved";
          const failedStart = Boolean(retrying && !result.started);
          postFormatted(db, `applied:${key}`, origin, local || !failedStart, {
            kind: "gate", tone: failedStart ? "warning" : "success", status: label, title,
            squadId: squad, squadName: manifest.name ?? squad, cardId: gate.cardId,
            body: failedStart ? "Could not start the task." : undefined,
          }, { squad, systemEvent: gate.cardId ? cardContext(squad, gate.cardId, label.toLowerCase()) : undefined });
        }
      } else if (reply.decision === "deny" && !task) {
        deps.ledger.recordWorkflowApproval({
          squad, workflow: gate.workflowId, run: gate.run, step: gate.stepId, binding: decisionKey(gate),
          decision: "denied", via: "prompt", requested_by: null, at: Date.now(),
        });
      } else if (reply.decision !== "deny") {
        review();
        warn(`no decision for ${squad}`);
      }
      settle(latest);
    } catch (error) {
      if (!stopped) {
        review();
        const receipt = db.prompt(key);
        if (receipt?.id && expires <= Date.now()) settle();
        else if (receipt?.id) {
          // A dropped read may resume against the same host ID. Never submit a second request.
          retry(key, Math.min(60_000, expires - Date.now()), () => checkBoard(squad));
        } else if (receipt?.attempts === 1 && !receipt.id) {
          retry(key, Math.max(0, expires - Date.now()), () => checkBoard(squad));
        }
      }
      throw error;
    } finally {
      active.delete(key);
    }
  }

  function taskPrompt(manifest: SquadManifest, card: WorkflowBoardCard, outcome = cardOutcome(card)): CardPrompt | undefined {
    const action = cardDecision(card);
    if (!action || (action.action === "card-approve" &&
        deps.ledger.listCardBranches({ squad: manifest.id, cardId: action.cardId }).length)) return;
    return { ...action, title: outcome.title, prompt: outcomeText(outcome) || "No result was supplied." };
  }

  // A follow-up can request another host decision, never record one on behalf of the operator.
  async function requestDecision(origin: Origin, manifest: SquadManifest, card: WorkflowBoardCard) {
    const db = state();
    const route = db?.target(`card:${card.id}`, manifest.id)?.target;
    const current = route && await capture(origin);
    if (!db || !current || !route || route.agentId !== current.agentId || route.sessionKey !== current.sessionKey ||
        route.sessionId !== current.sessionId || route.lifecycleRevision !== current.lifecycleRevision) {
      return "Only the original assignment session can request this decision.";
    }
    if (manifest.modelRouting === "local-only" || route.localOnly) return "Local-only review required.";
    let gate: Decision | undefined;
    if (hasWorkflowApprovalLabel(card)) {
      const hostConfig = deps.readHostConfig?.();
      const board = boardPortFor(manifest, { run: deps.run, callGateway: deps.callGateway, hostConfig });
      const result = await readBoardCards(deps.run, manifest.id, deps.callGateway, { board });
      if (!result.ok) return "Could not verify the pending step.";
      gate = pendingWorkflowApprovals(manifest, latestWorkflowCards(manifest.id, result.cards, "workboard"), hostConfig)
        .find((entry) => entry.cardId === card.id && entry.updatedAt === card.updatedAt);
    } else gate = taskPrompt(manifest, card);
    if (!gate || decided(manifest.id, gate)) return "No eligible decision for this task.";
    const key = bindingFor(manifest.id, gate);
    if (active.has(key)) return "A decision is already pending.";
    db.reopen(key, Date.now());
    if (db.prompt(key)) return "This request was already submitted.";
    void prompt(db, manifest, gate).catch(() => warn("could not request a task decision"));
    return "Requested an OpenClaw decision. Wait for the operator.";
  }

  async function cardEvents(db: NotificationState, manifest: SquadManifest, card: WorkflowBoardCard, adapter: () => string) {
    const metadata = card.metadata as { archivedAt?: number; notifications?: CardEvent[]; stale?: { detectedAt: number } } | undefined;
    const internalResult = card.execution && (card.status === "done" || card.status === "blocked") &&
      !metadata?.notifications?.length && adapter() === "internal";
    if (typeof card.id !== "string" || metadata?.archivedAt || hasWorkflowApprovalLabel(card) ||
        (!internalResult && card.status !== "review" && !metadata?.notifications?.length && !metadata?.stale)) return;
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
      kind: "card" as const,
      title: outcome.title,
      squadId: manifest.id,
      squadName,
      memberId,
      memberName: owner,
      cardId: card.id,
      body: outcome.result,
      update: outcome.update,
    };
    if (card.status === "review" || card.status === "blocked") {
      const task = taskPrompt(manifest, card, outcome);
      const receipt = task && db.prompt(bindingFor(manifest.id, task));
      const review = card.status === "review";
      const attempt = `review-sent:${card.id}:${outcome.startedAt ?? outcome.runId ?? card.createdAt ?? card.updatedAt}`;
      // Progress comments bump updatedAt. Keep the request bound to its original version and
      // let the user ask for a fresh decision instead of opening prompts on every comment.
      if (review && !receipt && db.hasNotice(attempt)) return;
      // Review is an operator decision. A stopped task only gets a retry prompt on explicit request.
      if (task && task.updatedAt >= route.created && (review || receipt?.id)) {
        if (review && !receipt) db.included(attempt, Date.now());
        void prompt(db, manifest, task).catch(() => warn("task approval unavailable"));
      } else if (!task && review && typeof card.updatedAt === "number" && card.updatedAt >= route.created) {
        postFormatted(db, attempt, route.target, local, {
          ...cardNoticeBase, tone: "warning", status: "Ready for review",
        }, { squad: manifest.id, systemEvent: cardContext(manifest.id, card.id, "review") });
      }
    }
    const cardId = card.id;
    const queue = async (id: string, event: CardEvent) => {
      if (!event.id || !(event.createdAt >= route.created) || !["completed", "failed", "stale"].includes(event.kind)) return;
      if (db.hasNotice(id)) return;
      // Stale nudges and empty generic completions are context, not chat interruptions.
      if (event.kind === "stale" || (event.kind === "completed" && !outcome.result && !outcome.update)) {
        await enqueueQuietEvent(db, id, route.target, cardContext(manifest.id, cardId, event.kind), `clawsquads:card:${cardId}:${event.kind}`);
        return;
      }
      const failed = event.kind === "failed";
      const tone: NoticeTone = failed ? "danger" : "success";
      const status = failed ? "Blocked" : "Completed";
      postFormatted(db, id, route.target, failed ? local : true, {
        ...cardNoticeBase, tone, status,
      }, { squad: manifest.id, systemEvent: cardContext(manifest.id, cardId, event.kind) });
    };
    // Do not announce failures from earlier attempts on a card that has since restarted.
    const event = outcome.event;
    if (event && (internalResult || metadata?.notifications?.includes(event))) {
      const id = `card:${cardId}:${event.id}`;
      if (outcome.updateAt && outcome.updateAt > event.createdAt && event.createdAt >= route.created) {
        const updateId = `${id}:update:${outcome.updateAt}`;
        if (!db.hasNotice(id)) db.included(updateId, Date.now());
        else await enqueueQuietEvent(db, updateId, route.target, cardContext(manifest.id, cardId, "updated"), `clawsquads:card:${cardId}:update`);
      }
      await queue(id, event);
      return;
    }
    const at = metadata?.stale?.detectedAt;
    if (!at || at < route.created || at < (outcome.startedAt ?? 0)) return;
    if (adapter() !== "openclaw") return;
    const id = `stale:${card.id}:${at}`;
    if (db.hasNotice(id)) return;
    const { events } = await deps.callGateway<{ events: CardEvent[] }>(
      "workboard.notifications.events", { cardId: card.id }, { scopes: ["operator.read"] },
    );
    const stale = events.find((event) => event.kind === "stale" && event.createdAt === at);
    if (stale) await queue(id, stale);
  }

  const reconciler = createNotificationReconciler(deps.readHostConfig);
  async function observeBoard(
    manifest: SquadManifest, cards: WorkflowBoardCard[] | undefined, pending?: PendingWorkflowApproval[], force = false,
    direct?: SavedDirectApproval[], changed = cards,
  ) {
    if (stopped) return;
    const db = state();
    if (!db) return;
    // Keep the original host timestamp even after its prompt expires. Comments can change updatedAt.
    for (const gate of pending ?? []) {
      const receipt = db.prompt(bindingFor(manifest.id, gate));
      if (receipt?.requestedAt) gate.requestedAt = receipt.requestedAt;
    }
    const gates = cards && reconciler.inspect(manifest, cards, pending, force);
    if (cards && !gates && !direct?.length) return;
    const squad = manifest.id;
    const checkpoints = direct ?? (gated(manifest) ? (await readDirectRunCheckpoints(manifest)).approvals : []);
    if (stopped) return;
    for (const gate of workflowReviewQueue(gates, checkpoints).all) {
      void prompt(db, manifest, gate).catch(() => warn(`approval unavailable for ${squad}/${gate.workflowId}/${gate.stepId}, review the board`));
    }
    if (!cards || !gates || !changed) return;
    let complete = true;
    if (db.watching(squad)) {
      let adapterId: string | undefined;
      const adapter = () => adapterId ??= resolveBoardAdapterId(manifest, deps.readHostConfig?.());
      for (const card of changed) {
        try {
          await cardEvents(db, manifest, card, adapter);
        } catch {
          complete = false;
          warn(`could not check card events for ${squad}`);
        }
      }
    }
    if (complete) reconciler.complete(manifest, cards);
  }

  const explicit = new Set<string>();
  function checkBoard(squad: string) {
    if (stopped) return;
    explicit.add(squad);
    checks.request(squad);
  }
  const checks = createBoardAdvancer(async (squad) => {
    const force = explicit.delete(squad);
    const manifest = deps.registry.get(squad)?.manifest;
    if (!manifest || stopped) return;
    const db = state();
    if (!db) return;
    const watching = db.watching(squad);
    const gates = (watching || manifest.modelRouting !== "local-only") && gated(manifest);
    if (!gates && !watching) return;
    const board = boardPortFor(manifest, { run: deps.run, callGateway: deps.callGateway, hostConfig: deps.readHostConfig?.() });
    const result = await readBoardCards(deps.run, squad, deps.callGateway, { share: true, board });
    await observeBoard(manifest, result.ok ? result.cards : undefined, undefined, force);
  }, (squad) => warn(`could not check notifications for ${squad}`));

  // The SDK exposes session event subscriptions. Workboard changes require a revision check.
  function reconcile(db: NotificationState) {
    const manifests = deps.registry.list().flatMap(({ manifest }) => manifest ? [manifest] : []);
    for (const squad of reconciler.tick(manifests, db)) {
      checks.request(squad, { ifIdle: true });
    }
  }
  let stopScope: (() => Promise<void>) | undefined;
  let stopWatching: (() => void) | undefined;
  api.registerService?.({
    id: "clawsquads-board-notifications",
    apiVersion: 2,
    start(ctx) {
      const events = ctx.gatewayEvents;
      signalApprovalSettled = events && (squadId => events.emit("approval-settled", { squadId }, { scope: "operator.read" }));
      // Internal boards do not emit Workboard revisions. Reuse the committed snapshot
      // and the same session reconciler without a second disk read or a client timer.
      if (deps.run) stopWatching = onInternalBoardWrite(deps.run, (squadId, cards, changed) => {
        if (stopped) return;
        const manifest = deps.registry.get(squadId)?.manifest;
        if (!manifest || resolveBoardAdapterId(manifest, deps.readHostConfig?.()) !== "internal") return;
        deps.expireLive(manifest);
        void observeBoard(manifest, cards, undefined, false, [], changed)
          .catch(() => warn(`could not check notifications for ${squadId}`));
        events?.emit("board-changed", { squadId }, { scope: "operator.read" });
      });
      const scope = ctx.scheduler.scope();
      stopScope = () => scope.stop();
      scope.schedule({
        id: "board-notifications", delayMs: RECONCILE_MS, everyMs: RECONCILE_MS,
        run: () => notify(async (db) => {
          if (!scope.signal.aborted) reconcile(db);
        }),
      });
    },
    async stop() {
      stopWatching?.();
      stopWatching = undefined;
      signalApprovalSettled = undefined;
      await stopScope?.();
      stopScope = undefined;
    },
  });

  api.on("gateway_start", () => {
    stopped = false;
    void notify(async (db) => {
      db.prune(Date.now());
      reconcile(db);
      for (const { id, notice } of db.pending()) await deliver(db, id, notice);
    });
  });
  api.on("gateway_stop", () => {
    stopped = true;
    for (const timer of retries.values()) clearTimeout(timer);
    retries.clear();
  });

  return {
    checkBoard,
    requestDecision,
    onBoardRead(manifest: SquadManifest, cards: WorkflowBoardCard[] | undefined, pending: PendingWorkflowApproval[], direct?: SavedDirectApproval[]) {
      void observeBoard(manifest, cards, pending, false, direct).catch(() => warn(`could not check notifications for ${manifest.id}`));
    },
    hasPendingApproval(squad: string, gate: PendingWorkflowApproval) {
      const key = bindingFor(squad, gate);
      if (active.has(key)) return true;
      const pending = state()?.prompt(key);
      return Boolean(pending?.id && pending.expires > Date.now());
    },
    onAssignment: (origin: Origin, squad: string, cardId: string, assignedAt = Date.now()) => notify(async (db) => {
      try {
        const target = await capture(origin);
        const localOnly = deps.registry.get(squad)?.manifest?.modelRouting === "local-only";
        if (target) db.rememberAssignment(squad, cardId, target, localOnly, assignedAt);
      } finally {
        checkBoard(squad);
      }
    }),
    proposal: (origin: Origin, id: string, squad: string, local: boolean) => notify(async (db) => {
      const target = await capture(origin);
      if (!target) return;
      db.remember(`proposal:${id}`, null, { ...target, localOnly: local }, Date.now());
      postFormatted(db, `proposal:${id}:pending`, target, local, {
        kind: "proposal", tone: "info", status: "Proposed squad", title: squad,
        squadId: squad, squadName: squad,
        body: `Review the proposed squad ${squad} in ClawSquads.`,
      });
    }),
    outcome: (id: string, text: string, local: boolean, stage: "result" | "pending-review" | "apply-failed" = "result") => notify(async (db) => {
      const target = db.target(`proposal:${id}`)?.target;
      if (!target) return;
      const tone: NoticeTone = stage === "apply-failed" ? "danger" : stage === "pending-review" ? "warning" : "success";
      const status = stage === "apply-failed" ? "Apply failed" : stage === "pending-review" ? "Pending review" : "Proposal update";
      postFormatted(db, `proposal:${id}:${stage}`, target, local, {
        kind: "proposal", tone, status, title: id, body: text,
      });
    }),
    workflow: (origin: Origin, id: string, manifest: SquadManifest, workflow: string) => notify(async (db) => {
      const target = await capture(origin);
      if (!target) return;
      postFormatted(db, `workflow:${manifest.id}:${id}`, target, manifest.modelRouting === "local-only", {
        kind: "workflow", tone: "info", status: "Proposed workflow", title: workflow,
        squadId: manifest.id, squadName: manifest.name ?? manifest.id,
        body: `Review the proposed workflow ${workflow} for ${manifest.id} in ClawSquads.`,
      }, { squad: manifest.id });
    }),
  };
}
