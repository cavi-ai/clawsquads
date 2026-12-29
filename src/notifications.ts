// OpenClaw owns approval delivery, reviewer authorization, session routing and channel retries.
// Only a host-supplied tool or turn context may select the originating conversation.
import type { OpenClawPluginApi } from "../api.js";
import type { PanelActionResult } from "./actions/types.js";
import { sha256 } from "./ledger/ledger-rows.js";
import type { NoticeGeneration, NotificationState, PendingNotice } from "./ledger/ports/notification-state.js";
import type { Ledger } from "./ledger/store.js";
import { listWorkflows, type SquadManifest } from "./manifest/squad-manifest.js";
import type { ClawCommandRunner } from "./runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "./runners/gateway-rpc.js";
import type { SquadRegistry } from "./squad/squad-registry.js";
import { boardPortFor, resolveBoardAdapterId } from "./workboard/adapters/index.js";
import { createBoardAdvancer } from "./workboard/advance-hook.js";
import { readDirectRunCheckpoints, type SavedDirectApproval } from "./workflow/direct/direct-state.js";
import { workflowReviewQueue } from "./workflow/workflow-gates.js";
import {
  approvalKey, latestWorkflowCards, pendingWorkflowApprovals, readBoardCards, workflowApprovalRequest,
  type PendingWorkflowApproval, type WorkflowBoardCard,
} from "./workflow/workflow-run.js";

type Origin = { agentId?: string; sessionKey?: string; sessionId?: string };
export type ReviewGate = PendingWorkflowApproval | SavedDirectApproval;
type NotificationDeps = {
  registry: SquadRegistry;
  ledger: Ledger;
  run: ClawCommandRunner;
  callGateway: GatewayRpcCaller;
  readHostConfig?: () => unknown;
  approveGate: (manifest: SquadManifest, gate: ReviewGate) => Promise<PanelActionResult>;
  expireLive: (manifest: SquadManifest) => void;
};
export type SquadNotifications = ReturnType<typeof registerSquadNotifications>;

const APPROVAL_MS = 600_000;
const decisionKey = (gate: ReviewGate) => "runId" in gate
  ? JSON.stringify(["direct", gate.runId, gate.stepId, gate.requestedAt])
  : approvalKey(gate);
const bindingFor = (squad: string, gate: ReviewGate) =>
  JSON.stringify([squad, gate.workflowId, gate.stepId, decisionKey(gate)]);
type ApprovalReply = { id: string; status?: string; decision?: string | null; createdAtMs?: number };
type CardEvent = { id: string; kind: string; createdAt: number };
type NoticeParams = Parameters<OpenClawPluginApi["runtime"]["system"]["postSessionNotice"]>[0];
type NoticeResult = Awaited<ReturnType<OpenClawPluginApi["runtime"]["system"]["postSessionNotice"]>>;
const RETRY_MS = [15_000, 60_000, 300_000];
const RECONCILE_MS = 30_000;
const BOARDS_PER_PASS = 4;

function gated(manifest: SquadManifest) {
  return listWorkflows(manifest).some((workflow) => workflow.steps.some((step) => step.approval));
}

/** A host-confirmed unchanged revision returns the same cards, including on a closed panel. */
export function createNotificationReconciler() {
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
      return pending ?? (gated(manifest) ? pendingWorkflowApprovals(manifest, latestWorkflowCards(manifest.id, cards, "workboard")) : []);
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
export function sessionNotice(id: string, { target, text, local }: PendingNotice, generation: NoticeGeneration | undefined): NoticeParams | undefined {
  if (!generation || generation.agentId !== target.agentId || generation.sessionKey !== target.sessionKey ||
      generation.sessionId !== target.sessionId || generation.lifecycleRevision !== target.lifecycleRevision) return undefined;
  return {
    generation,
    idempotencyKey: sha256(`clawsquads:${id}`),
    notice: { type: "clawsquads", text, data: {} },
    ...(local || target.localOnly ? {} : { deliver: {} }),
  };
}

export function registerSquadNotifications(api: OpenClawPluginApi, deps: NotificationDeps) {
  const active = new Set<string>();
  const retries = new Map<string, ReturnType<typeof setTimeout>>();
  const warn = (message: string) => api.logger.warn(`clawsquads: ${message}`);
  const state = () => deps.ledger.notificationState();
  let stopped = false;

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
    const params = sessionNotice(id, { ...notice, local }, generation);
    if (!params) {
      db.complete(id, "skipped");
      return true;
    }
    const result = await api.runtime.system.postSessionNotice(params);
    const action = recordNoticeResult(db, id, result, params.deliver ? "channel" : "transcript");
    if (action === "fallback") {
      // OpenClaw sends to the channel before appending the transcript. Keep the same
      // idempotency key so a successful channel retry cannot duplicate this local copy.
      const { deliver: _, ...localParams } = params;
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

  // The source commits before notifying. Delivery failure must never turn a successful write into a retry.
  async function notify(action: (db: NotificationState) => Promise<void>) {
    try {
      const db = state();
      if (db && !stopped) await action(db);
    } catch {
      warn("session notification unavailable, review the ClawSquads tab");
    }
  }

  const decided = (squad: string, gate: ReviewGate) =>
    deps.ledger.listWorkflowApprovals({ squad, workflow: gate.workflowId, run: gate.run })
      .some((row) => row.step === gate.stepId && row.binding === decisionKey(gate));

  async function prompt(db: NotificationState, manifest: SquadManifest, gate: ReviewGate) {
    const squad = manifest.id;
    const key = bindingFor(squad, gate);
    if (active.has(key) || decided(squad, gate)) return;
    const existing = db.prompt(key);
    const now = Date.now();
    if (existing && !existing.id) {
      if (existing.attempts !== 1) return;
      if (existing.expires > now) return retry(key, existing.expires - now, () => checkBoard(squad));
    }
    if (existing?.id && existing.expires <= now) return;
    const origin = gate.cardId ? db.target(`card:${gate.cardId}`)?.target : undefined;
    const review = () => {
      if (origin) post(db, `review:${key}`, {
        target: origin, squad, local: manifest.modelRouting === "local-only",
        text: `Review step ${gate.stepId} of workflow ${gate.workflowId} in ClawSquads.`,
      });
    };
    if (manifest.modelRouting === "local-only" || origin?.localOnly) return review();
    const expires = existing?.id ? existing.expires : now + APPROVAL_MS;
    if (!existing?.id && !db.reserve(key, expires, now)) return;
    active.add(key);
    try {
      const options = { scopes: ["operator.approvals" as const], fallbackToCli: false };
      const session = origin && await capture(origin);
      const current = deps.registry.get(squad)?.manifest;
      if (stopped || decided(squad, gate)) return;
      if (!current || current.modelRouting === "local-only" || (origin && session?.lifecycleRevision !== origin.lifecycleRevision)) {
        db.settled(key);
        return;
      }
      let reply: ApprovalReply;
      if (existing?.id) {
        reply = { status: "accepted", id: existing.id };
      } else {
        reply = await deps.callGateway<ApprovalReply>("plugin.approval.request", {
          pluginId: "clawsquads",
          ...workflowApprovalRequest(squad, gate),
          ...(session ? { agentId: session.agentId, sessionKey: session.sessionKey } : {}),
          timeoutMs: APPROVAL_MS,
          twoPhase: true,
        }, options);
        if (!reply?.id) throw new Error("Missing approval ID");
        if (reply.status === "accepted") db.accepted(key, reply.id, reply.createdAtMs);
        else if (!existing && reply.decision === null && !stopped && !decided(squad, gate)) {
          // A two-phase request with no available reviewer returns immediately without acceptance.
          // Keep the card held and check once more after the original request window.
          review();
          retry(key, Math.max(0, expires - Date.now()), () => checkBoard(squad));
          return;
        }
      }
      if (reply.status === "accepted") {
        const id = reply.id;
        reply = await deps.callGateway<ApprovalReply>("plugin.approval.waitDecision", { id },
          { ...options, timeoutMs: Math.max(0, expires - Date.now()) + 5000 });
        if (reply?.id !== id) throw new Error("Mismatched approval ID");
      }
      if (stopped || decided(squad, gate)) return;
      if (origin && (await capture(origin))?.lifecycleRevision !== origin.lifecycleRevision) {
        db.settled(key);
        return;
      }
      if (stopped || decided(squad, gate)) return;
      const latest = deps.registry.get(squad)?.manifest;
      if (!latest || latest.modelRouting === "local-only") return;
      if (Date.now() >= expires) {
        db.settled(key);
        return review();
      }
      if (reply.decision === "allow-once") {
        // The same action used by the panel rechecks the run, workflow revision and live card version.
        const result = await deps.approveGate(latest, gate);
        if (!result.ok) {
          review();
          warn(`could not release approved step ${squad}/${gate.workflowId}/${gate.stepId}, review the board`);
        }
      } else if (reply.decision === "deny") {
        deps.ledger.recordWorkflowApproval({
          squad, workflow: gate.workflowId, run: gate.run, step: gate.stepId, binding: decisionKey(gate),
          decision: "denied", via: "prompt", requested_by: null, at: Date.now(),
        });
      } else {
        review();
        warn(`no decision for ${squad}/${gate.workflowId}/${gate.stepId}, review the board`);
      }
      db.settled(key);
      deps.expireLive(latest);
    } catch (error) {
      if (!stopped) {
        review();
        const receipt = db.prompt(key);
        if (receipt?.id && expires > Date.now() + 60_000) {
          // A dropped read may resume against the same host ID. Never submit a second request.
          retry(key, 60_000, () => checkBoard(squad));
        } else if (receipt?.attempts === 1 && !receipt.id) {
          retry(key, Math.max(0, expires - Date.now()), () => checkBoard(squad));
        }
      }
      throw error;
    } finally {
      active.delete(key);
    }
  }

  async function cardEvents(db: NotificationState, manifest: SquadManifest, card: WorkflowBoardCard) {
    const metadata = card.metadata as { archivedAt?: number; notifications?: CardEvent[]; stale?: { detectedAt: number } } | undefined;
    if (typeof card.id !== "string" || !metadata || metadata.archivedAt || (!metadata.notifications?.length && !metadata.stale)) return;
    const route = db.target(`card:${card.id}`);
    if (!route) return;
    const queue = (id: string, event: CardEvent) => {
      if (!event.id || !(event.createdAt >= route.created) || !["completed", "failed", "stale"].includes(event.kind)) return;
      if (db.hasNotice(id)) return;
      post(db, id, {
        target: route.target, squad: manifest.id, local: manifest.modelRouting === "local-only",
        text: `ClawSquads · ${manifest.id} · Card ${card.id} ${event.kind}. Review it on the board.`,
      });
    };
    // Card list metadata already includes terminal events. Only stale events are synthesized by the feed.
    for (const event of metadata.notifications ?? []) queue(`card:${card.id}:${event.id}`, event);
    const at = metadata.stale?.detectedAt;
    if (!at || at < route.created) return;
    if (resolveBoardAdapterId(manifest, deps.readHostConfig?.()) !== "openclaw") return;
    const id = `stale:${card.id}:${at}`;
    if (db.hasNotice(id)) return;
    const { events } = await deps.callGateway<{ events: CardEvent[] }>(
      "workboard.notifications.events", { cardId: card.id }, { scopes: ["operator.read"] },
    );
    const stale = events.find((event) => event.kind === "stale" && event.createdAt === at);
    if (stale) queue(id, stale);
  }

  const reconciler = createNotificationReconciler();
  async function observeBoard(
    manifest: SquadManifest, cards: WorkflowBoardCard[] | undefined, pending?: PendingWorkflowApproval[], force = false,
    direct?: SavedDirectApproval[],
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
    if (!cards || !gates) return;
    let complete = true;
    if (db.watching(squad)) {
      for (const card of cards) {
        try {
          await cardEvents(db, manifest, card);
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
  api.registerService?.({
    id: "clawsquads-board-notifications",
    apiVersion: 2,
    start(ctx) {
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
        if (target) db.remember(`card:${cardId}`, squad, { ...target, localOnly }, assignedAt);
      } finally {
        checkBoard(squad);
      }
    }),
    proposal: (origin: Origin, id: string, squad: string, local: boolean) => notify(async (db) => {
      const target = await capture(origin);
      if (!target) return;
      db.remember(`proposal:${id}`, null, { ...target, localOnly: local }, Date.now());
      post(db, `proposal:${id}:pending`, { target, local, text: `Review the proposed squad ${squad} in ClawSquads.` });
    }),
    outcome: (id: string, text: string, local: boolean, stage: "result" | "pending-review" | "apply-failed" = "result") => notify(async (db) => {
      const target = db.target(`proposal:${id}`)?.target;
      if (target) post(db, `proposal:${id}:${stage}`, { target, text, local });
    }),
    workflow: (origin: Origin, id: string, manifest: SquadManifest, workflow: string) => notify(async (db) => {
      const target = await capture(origin);
      if (target) post(db, `workflow:${manifest.id}:${id}`, {
        target, squad: manifest.id, local: manifest.modelRouting === "local-only", text: `Review the proposed workflow ${workflow} for ${manifest.id} in ClawSquads.`,
      });
    }),
  };
}
