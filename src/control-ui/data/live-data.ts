// Live data behind the panel: what the gateway knows, what Workboard holds, what the members burned.
// A plugin cannot call another plugin's gateway methods, so each source is one CLI call through the
// injected runner, exactly like `assign` does. Sources run in parallel, each with its own timeout,
// and each degrades on its own: a disabled Workboard must not hide the roster.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import type { ClawCommandRunner } from "../../runners/claws-add-runner.js";
import { runStartedAt, workboardExecution, type WorkboardPort } from "../../host/host-port.js";
import { boardPortFor } from "../../workboard/adapters/index.js";
import { listHostAgents, type HostAgent } from "../../host/host-roster.js";
import { byStamp, summarize, type ModelLocality, type StampSummary, type SummarizeResult } from "../../ledger/report.js";
import type { RunActivity } from "../../ledger/hooks.js";
import { readBudgetUsage, type MemberBudgetState, type SquadBudgetState } from "../../ledger/member-budget.js";
import type { FinishedCard, LedgerSampler, SampleCardsResult } from "../../ledger/sampler.js";
import type { Ledger, LedgerWorkflowApproval } from "../../ledger/store.js";
import { listFirstClassMembers, listSharedMembers, listWorkflows, type SquadManifest } from "../../manifest/squad-manifest.js";
import { ephemeralPromotions, type EphemeralPromotion } from "../../profiles/ephemeral/ephemeral-promotions.js";
import { nativeAgentClaims } from "../../squad/squad-registry.js";
import { libraryStatus, libraryStoreKey, type HostLibraryConfig } from "../../library/knowledge-setup.js";
import { readHostLibraryConfig } from "../../library/library-run.js";
import { reconcileDirectMirrors } from "../../workflow/direct/direct-runner.js";
import { readDirectRunCheckpoints, type DirectRunIdentity, type SavedDirectApproval } from "../../workflow/direct/direct-state.js";
import { workflowReviewQueue } from "../../workflow/workflow-gates.js";
import { readLangGraphApprovals } from "../../workflow/adapters/langgraph-checkpoints.js";
import { errorSummary, type SummarySubject } from "./error-summary.js";
import { createSwrCache } from "./stores/swr-cache.js";
import { memberMatrix } from "./views/member-matrix.js";
import { approvalKey, isWorkflowApprovalHeld, latestWorkflowCards, parseWorkflowCardKey, pendingWorkflowApprovals, workflowRevision, workflowStepKey, type PendingWorkflowApproval } from "../../workflow/workflow-run.js";
import type { GuardData } from "../../host/openshell/openshell-guard.js";
import { parentIds, stringList } from "../../workboard/card-links.js";
import type { PanelReviewItem } from "../../workboard/review-queue.js";
import { readRunReadiness, type ImageProbe, type OpenShellProbe, type RunReadiness } from "../../host/run-readiness.js";
import { asRecord, failureText } from "../../values.js";
import { SQUAD_IDLE_MS, suggestIdleMembers } from "../../workshop/squad-suggest.js";

/** A failed source keeps the raw host message in `reason` and adds `errorSummary`, the plain sentence the tab shows. */
export type LiveSource<T> = { ok: true; data: T; ms: number } | { ok: false; reason: string; errorSummary: string; ms: number };
/** What the library setup status reports for the live read; `error` + `errorSummary` when the host config cannot be read. */
export type KnowledgeLive =
  | { enabled: boolean; memorySlot: string | null; store: { key: string; label: string; members: string[] } | null; missing: string[]; isolated: boolean }
  | { error: string; errorSummary: string };
export type GatewayMemberIdentity = { name?: string; emoji?: string; avatarUrl?: string };
export type GatewayRoster = Record<string, { known: boolean; workspaceMatches: boolean; model?: string; workspace?: string; identity?: GatewayMemberIdentity; shared?: true; homeSquad?: string }>;
export type CardBrief = { id: string; title: string; status: string; priority: string; updatedAt: number; stranded: boolean };
/** One live (not archived) card on the squad's board, for the BOARD kanban. */
export type BoardCard = { id: string; title: string; status: string; priority: string; agentId?: string; updatedAt: number; createdAt?: number; startedAt?: number; completedAt?: number; labels?: string[]; parents?: string[]; sessionKey?: string; stranded: boolean; awaitingApproval?: boolean; /** This held card mirrors a current Direct approval checkpoint. */ awaitingDirectApproval?: true; /** The workflow run the card is a step of, and the name that run shows. */ run?: string; runName?: string; /** `metadata.automation.workspace.path` of a `dir` card: the project folder it runs in. */ workspacePath?: string };
export type CardsByMember = { boardId: string; byMember: Record<string, { counts: Record<string, number>; current?: CardBrief; stranded: number; lastEventAt?: number }>; finished: FinishedCard[]; list: BoardCard[]; /** Counts and preview across all nonarchived cards, before the Board list limit. */ summary: ReturnType<typeof summarizeBoardCards>; /** Step statuses of the displayed workflow run, including archived cards. */ workflowStatuses?: Record<string, string>; /** The displayed run, prioritizing actionable Workboard approvals, by workflow id. */ workflowRuns?: Record<string, number>; /** The newest decision per step of that run, keyed by workflow step key. */ workflowApprovals?: Record<string, { decision: LedgerWorkflowApproval["decision"]; via: LedgerWorkflowApproval["via"]; requestedBy?: string; at: number }>; /** Card ids of that run, keyed by workflow step key. */ workflowCardIds?: Record<string, string>; pendingApprovals?: PendingWorkflowApproval[] };
export type UsageByMember = Record<string, { tokens30d: number; cost30d: number | null; missingCostEntries: number; lastActivityAt?: number; model?: string; source: "ledger"; budget?: Omit<MemberBudgetState, "member">; shared?: true; homeSquad?: string }>;
/** The ledger sampling result, grown with the last-30-days summary and each member's bounded stamp
 * history — both computed on the server from the same pure functions `clawsquads ledger
 * report`/`compare` use, so the panel's RESULTS view and the CLI never disagree. */
export type LedgerLiveData = SampleCardsResult & {
  summary: SummarizeResult;
  stamps: Record<string, StampSummary[]>;
  /** Present on the first poll of a gateway process only: what the once-per-start stamp did. */
  autoStamp?: string;
};
/** What a running card's member has done so far in this run. */
export type CardActivity = { calls: number; tokens: number; tools: number; lastAt: number; tool?: string; toolAt?: number; thinkingSince?: number };
export type LiveData = { squadBudget?: SquadBudgetState; idleMembers?: Array<{ memberId: string; title: string; detail: string }>; promotions?: EphemeralPromotion[]; matrix?: ReturnType<typeof memberMatrix>; activity?: Record<string, CardActivity>; directApprovals?: SavedDirectApproval[]; interruptedDirectRuns?: DirectRunIdentity[]; langGraphApprovals?: Awaited<ReturnType<typeof readLangGraphApprovals>>; at: number; gateway: LiveSource<GatewayRoster>; cards: LiveSource<CardsByMember>; usage: LiveSource<UsageByMember>; knowledge: KnowledgeLive; ledger?: LiveSource<LedgerLiveData>; /** Card branches that are not merged yet, the most important first. */ reviews?: PanelReviewItem[]; runs?: LiveSource<Record<string, RunReadiness>>; guard?: LiveSource<GuardData> };
export type LiveDataDeps = {
  modelLocality?: ModelLocality;
  run: ClawCommandRunner;
  /** Where the card list is read; defaults to one `workboard list` process per read through `run`. */
  workboard?: WorkboardPort;
  onBoardRead?: import("../../notifications.js").SquadNotifications["onBoardRead"];
  now?: () => number;
  timeoutMs?: number;
  /** Enables the ledger source: `sampler` (one per process, so its backoff and once-per-start stamp
   * hold across polls) samples `cards.finished` into `store` once `cards` resolves. Omitted skips it entirely. */
  ledger?: { store: Ledger; sampler: LedgerSampler };
  /** The manifest's file, so ledger stamps record the squad's version and manifest revision. */
  manifestPath?: string;
  /** Reads the host agent roster without spawning `agents list`; falls back to CLI when omitted. */
  readHostAgents?: () => Promise<HostAgent[]> | HostAgent[];
  /** When false, stamp and sample in the background while serving the current ledger. */
  autoStamp?: boolean;
  /** Reads the host's Knowledge config for `knowledge`; defaults to `config get` through `run`. */
  readLibraryConfig?: () => Promise<HostLibraryConfig>;
  /** Enable the `runs` source (whether each member's sandbox image exists) when both are given. */
  hostConfig?: () => unknown;
  probeImage?: ImageProbe;
  /** Asks whether the OpenShell gateway answers; read only for members whose sandbox backend is openshell. */
  probeOpenShell?: OpenShellProbe;
  /** Reads the actions OpenShell blocked for these members; used only when a member's sandbox backend is openshell. */
  readGuard?: (memberIds: string[]) => Promise<GuardData>;
  /** The squad's recorded workflow approvals, oldest first. */
  readWorkflowApprovals?: (squadId: string) => LedgerWorkflowApproval[];
  /** The squad's card branches that are not merged yet, ranked for the review queue. */
  readReviews?: (squadId: string) => PanelReviewItem[];
};

const GUARD_TTL_MS = 60_000;
/** Guard reads per reader and squad, so a 30-second poll does not spawn the CLI each time. */
const guardCache = new WeakMap<object, Map<string, { at: number; roster: string; data: GuardData }>>();

/** Drops a squad's cached guard read, so the next live build reads again. */
export function expireGuard(readGuard: object, squadId: string): void {
  guardCache.get(readGuard)?.delete(squadId);
}

/** Statuses a card is "finished" at — the ones the ledger sampler ever turns into a run row. */
const FINISHED_CARD_STATUSES = new Set(["done", "review", "blocked"]);
/** How many of the board's live cards the BOARD kanban receives per poll, newest first. */
const MAX_BOARD_CARDS = 200;
const MAX_ACTIVE_CARDS = 6;
const MAX_RECENT_RESULTS = 3;
/** How many of the most recently updated finished cards the sampler sees per poll. */
const MAX_FINISHED_CARDS = 200;
/** The `summary` block's window: last 30 days by completion time. */
const SUMMARY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
/** How many of a member's most recent stamps `stamps` carries — enough for a timeline, not the
 * whole history. */
const MAX_STAMPS_PER_MEMBER = 8;

export const WORKBOARD_DONE_STATUSES = ["done"] as const;
const DONE_STATUSES = new Set<string>(WORKBOARD_DONE_STATUSES);
const DEFAULT_TIMEOUT_MS = 25_000;

function cardUrgency(card: BoardCard, actionableApproval: boolean): number {
  if (card.status === "running") return 0;
  if (actionableApproval) return 1;
  if (card.status === "blocked") return 2;
  if (card.status === "review") return 3;
  if (card.status === "ready") return 4;
  return 5;
}

function previewCard({ id, title, status, agentId, updatedAt }: BoardCard) {
  return { id, title, status, ...(agentId ? { agentId } : {}), updatedAt };
}

/** The live board is already newest first. Only keep the top few cards per urgency. */
export function summarizeBoardCards(cards: readonly BoardCard[], pendingApprovals: readonly { cardId: string }[] = []) {
  let cardsRunning = 0;
  let cardsQueued = 0;
  let cardsReview = 0;
  let cardsBlocked = 0;
  let cardsDone = 0;
  const pendingIds = new Set(pendingApprovals.map((gate) => gate.cardId));
  const recent: ReturnType<typeof previewCard>[] = [];
  const byUrgency: Array<Array<{ card: BoardCard; actionableApproval: boolean }>> = [];
  for (const card of cards) {
    if (DONE_STATUSES.has(card.status)) {
      cardsDone += 1;
      if (recent.length < MAX_RECENT_RESULTS) recent.push(previewCard(card));
      continue;
    }
    const actionableApproval = card.awaitingApproval === true && (card.awaitingDirectApproval === true || pendingIds.has(card.id));
    if (card.status === "running") cardsRunning += 1;
    else if (card.status === "review" || actionableApproval) cardsReview += 1;
    else if (card.status === "blocked") cardsBlocked += 1;
    else cardsQueued += 1;
    const group = byUrgency[cardUrgency(card, actionableApproval)] ??= [];
    if (group.length < MAX_ACTIVE_CARDS) group.push({ card, actionableApproval });
  }
  const activeCards = byUrgency.flat().slice(0, MAX_ACTIVE_CARDS).map(({ card, actionableApproval }) => ({
    ...previewCard(card),
    ...(actionableApproval ? { awaitingApproval: true } : {}),
    ...(card.runName ? { runName: card.runName } : {}),
  }));
  return { cardsRunning, cardsQueued, cardsReview, cardsBlocked, cardsDone, activeCards, recent };
}

async function source<T>(subject: SummarySubject, deps: LiveDataDeps, work: () => Promise<T>): Promise<LiveSource<T>> {
  const now = deps.now ?? Date.now;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const started = now();
  let timer: NodeJS.Timeout | undefined;
  try {
    const data = await Promise.race([
      work(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs}ms`)), timeoutMs); }),
    ]);
    return { ok: true, data, ms: now() - started };
  } catch (error) {
    const reason = formatErrorMessage(error);
    return { ok: false, reason, errorSummary: errorSummary(subject, reason), ms: now() - started };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The same facts `clawsquads library status` reports, for the tab's library step. */
async function readKnowledge(manifest: SquadManifest, deps: LiveDataDeps): Promise<KnowledgeLive> {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let timer: NodeJS.Timeout | undefined;
  try {
    const host = await Promise.race([
      (deps.readLibraryConfig ?? (() => readHostLibraryConfig(deps.run)))(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs}ms`)), timeoutMs); }),
    ]);
    const status = libraryStatus(manifest, host);
    const key = libraryStoreKey(manifest.id);
    const stores = host.plugins?.entries?.knowledge?.config?.stores ?? {};
    const squadMembers = new Set(listFirstClassMembers(manifest).map((member) => member.id));
    const store = status.storePresent ? {
      key,
      label: stores[key]?.label ?? key,
      members: status.storeMembers.filter((member) => squadMembers.has(member)),
    } : null;
    const isolated = status.knowledgeEnabled && !store && !Object.values(stores).some((entry) =>
      entry?.agents?.some((member) => squadMembers.has(member)),
    );
    return { enabled: status.knowledgeEnabled, memorySlot: status.memorySlot ?? null, store, missing: status.missingMembers, isolated };
  } catch (error) {
    const message = formatErrorMessage(error);
    return { error: message, errorSummary: errorSummary("library", message) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

type RawBoardCard = {
  id?: unknown;
  title?: unknown;
  status?: unknown;
  priority?: unknown;
  agentId?: unknown;
  updatedAt?: unknown;
  createdAt?: unknown;
  labels?: unknown;
  parents?: unknown;
  events?: Array<{ at?: unknown }>;
  metadata?: {
    links?: Array<{ type?: unknown; targetCardId?: unknown }>;
    diagnostics?: Array<{ kind?: unknown }>;
    archivedAt?: unknown;
    automation?: { idempotencyKey?: unknown; workspace?: { kind?: unknown; path?: unknown } };
  };
  sessionKey?: unknown;
  runId?: unknown;
  startedAt?: unknown;
  completedAt?: unknown;
  execution?: { model?: unknown };
};

async function readGatewayRoster(
  members: string[],
  sharedById: Map<string, ReturnType<typeof listSharedMembers>[number]>,
  workspaces: Record<string, string>,
  deps: LiveDataDeps,
): Promise<GatewayRoster> {
  const list = await (deps.readHostAgents ? deps.readHostAgents() : listHostAgents(deps.run));
  const roster: GatewayRoster = {};
  for (const id of members) {
    const sharedRef = sharedById.get(id);
    const sharedTag = sharedRef ? { shared: true as const, homeSquad: sharedRef.homeSquad } : {};
    const hit = list.find((a) => a.id === id);
    if (!hit) {
      roster[id] = { known: false, workspaceMatches: false, ...sharedTag };
      continue;
    }
    const identity: GatewayMemberIdentity = {
      ...(typeof hit.identityName === "string" ? { name: hit.identityName } : {}),
      ...(typeof hit.identityEmoji === "string" ? { emoji: hit.identityEmoji } : {}),
      ...(typeof hit.identityAvatarUrl === "string" ? { avatarUrl: hit.identityAvatarUrl } : {}),
    };
    roster[id] = {
      known: true,
      workspaceMatches: sharedRef ? true : typeof hit.workspace === "string" && hit.workspace === workspaces[id],
      ...(typeof hit.model === "string" ? { model: hit.model } : {}),
      ...(typeof hit.workspace === "string" ? { workspace: hit.workspace } : {}),
      ...(Object.keys(identity).length ? { identity } : {}),
      ...sharedTag,
    };
  }
  return roster;
}

async function readCardsData(
  manifest: SquadManifest,
  members: string[],
  deps: LiveDataDeps,
  directRuns: Promise<LiveSource<Awaited<ReturnType<typeof readDirectRunCheckpoints>>>>,
  records: Map<string, Record<string, unknown>>,
): Promise<CardsByMember> {
  const hostConfig = deps.hostConfig?.();
  const port = boardPortFor(manifest, {
    run: deps.run, hostConfig, readHostConfig: deps.hostConfig, workboard: deps.workboard,
  });
  const listed = await port.listCards(manifest.id, { share: true });
  if (!listed.ok) throw new Error(failureText(listed));
  const direct = await directRuns;
  const boardCards = direct.ok ? await reconcileDirectMirrors(port, manifest.id, listed.value) : listed.value;
  const byMember: CardsByMember["byMember"] = {};
  for (const id of members) byMember[id] = { counts: {}, stranded: 0 };
  const finishedCandidates: Array<{ updatedAt: number; card: FinishedCard }> = [];
  const list: BoardCard[] = [];
  const workflowsById = new Map((manifest.workflows ?? []).map((w) => [w.id, w]));
  const workflowRunOf = (c: RawBoardCard): { run?: string; runName?: string } => {
    const key = c.metadata?.automation?.idempotencyKey;
    const parsed = typeof key === "string" ? parseWorkflowCardKey(key) : undefined;
    if (!parsed || parsed.squadId !== manifest.id) return {};
    const name = workflowsById.get(parsed.workflowId)?.name ?? parsed.workflowId;
    return { run: `${parsed.workflowId}:r${parsed.run}`, runName: parsed.run > 1 ? `${name}, run ${parsed.run}` : name };
  };
  for (const c of (boardCards as RawBoardCard[])) {
    const boardId = asRecord(c.metadata?.automation)?.boardId;
    if ((boardId !== undefined && boardId !== manifest.id) || ("boardId" in c && c.boardId !== manifest.id)) continue;
    const { sessionKey, runId } = workboardExecution(c);
    const startedAt = runStartedAt(c);
    if (typeof c.id === "string" && typeof c.status === "string" && c.metadata?.archivedAt === undefined) {
      records.set(c.id, c as Record<string, unknown>);
      const held = isWorkflowApprovalHeld(c);
      const key = c.metadata?.automation?.idempotencyKey;
      const gate = held && direct.ok && typeof key === "string" ? direct.data.pendingMirrors.get(key) : undefined;
      if (gate) gate.cardId = c.id;
      list.push({
        id: c.id,
        title: typeof c.title === "string" ? c.title : "",
        status: c.status,
        priority: typeof c.priority === "string" ? c.priority : "normal",
        ...(typeof c.agentId === "string" ? { agentId: c.agentId } : {}),
        updatedAt: typeof c.updatedAt === "number" ? c.updatedAt : 0,
        ...(typeof c.createdAt === "number" ? { createdAt: c.createdAt } : {}),
        ...(startedAt !== undefined ? { startedAt } : {}),
        ...(typeof c.completedAt === "number" ? { completedAt: c.completedAt } : {}),
        ...(stringList(c.labels) ? { labels: stringList(c.labels) } : {}),
        ...(held ? { awaitingApproval: true } : {}),
        ...(gate ? { awaitingDirectApproval: true as const } : {}),
        ...workflowRunOf(c),
        ...(parentIds(c) ? { parents: parentIds(c) } : {}),
        ...(typeof sessionKey === "string" ? { sessionKey } : {}),
        stranded: (c.metadata?.diagnostics ?? []).some((d) => d.kind === "stranded_ready"),
        ...(c.metadata?.automation?.workspace?.kind === "dir" && typeof c.metadata.automation.workspace.path === "string"
          ? { workspacePath: c.metadata.automation.workspace.path }
          : {}),
      });
    }
    if (typeof c.id === "string" && typeof c.agentId === "string" && typeof c.status === "string" && FINISHED_CARD_STATUSES.has(c.status) && typeof sessionKey === "string") {
      finishedCandidates.push({
        updatedAt: typeof c.updatedAt === "number" ? c.updatedAt : 0,
        card: {
          id: c.id,
          agentId: c.agentId,
          status: c.status,
          sessionKey,
          ...(typeof runId === "string" ? { runId } : {}),
          ...(startedAt !== undefined ? { startedAt } : {}),
          ...(typeof c.completedAt === "number" ? { completedAt: c.completedAt } : {}),
          ...(typeof c.execution?.model === "string" ? { model: c.execution.model } : {}),
        },
      });
    }
    if (typeof c.agentId !== "string" || !byMember[c.agentId] || typeof c.id !== "string" || typeof c.status !== "string") continue;
    const entry = byMember[c.agentId]!;
    entry.counts[c.status] = (entry.counts[c.status] ?? 0) + 1;
    const stranded = (c.metadata?.diagnostics ?? []).some((d) => d.kind === "stranded_ready");
    if (stranded) entry.stranded += 1;
    const updatedAt = typeof c.updatedAt === "number" ? c.updatedAt : 0;
    let lastEvent = updatedAt;
    for (const e of c.events ?? []) {
      if (typeof e.at === "number" && e.at > lastEvent) lastEvent = e.at;
    }
    if (lastEvent && (!entry.lastEventAt || lastEvent > entry.lastEventAt)) entry.lastEventAt = lastEvent;
    if (!DONE_STATUSES.has(c.status) && (!entry.current || updatedAt > entry.current.updatedAt)) {
      entry.current = { id: c.id, title: typeof c.title === "string" ? c.title : "", status: c.status, priority: typeof c.priority === "string" ? c.priority : "normal", updatedAt, stranded };
    }
  }
  const finished = finishedCandidates.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_FINISHED_CARDS).map((f) => f.card);
  list.sort((a, b) => b.updatedAt - a.updatedAt);
  const workflowStatuses: Record<string, string> = {};
  const workflowCardIds: Record<string, string> = {};
  const workflowRuns: Record<string, number> = {};
  const latestWorkflows = latestWorkflowCards(manifest.id, boardCards as RawBoardCard[]);
  const latestWorkboard = latestWorkflowCards(manifest.id, boardCards as RawBoardCard[], "workboard");
  const { workboard: pendingApprovals } = workflowReviewQueue(
    pendingWorkflowApprovals(manifest, latestWorkboard),
    direct.ok ? direct.data.approvals : [],
  );
  for (const gate of pendingApprovals) {
    const workboard = latestWorkboard.get(gate.workflowId);
    if (workboard) latestWorkflows.set(gate.workflowId, workboard);
  }
  for (const [workflowId, latest] of latestWorkflows) {
    workflowRuns[workflowId] = latest.run;
    for (const [stepId, card] of latest.cards) {
      const stepKey = workflowStepKey(manifest.id, workflowId, stepId);
      if (typeof card.status === "string") workflowStatuses[stepKey] = card.awaitingApproval ? "awaiting-approval" : card.status;
      workflowCardIds[stepKey] = card.id;
    }
  }
  const workflowApprovals: NonNullable<CardsByMember["workflowApprovals"]> = {};
  deps.onBoardRead?.(manifest, boardCards, pendingApprovals, direct.ok ? direct.data.approvals : []);
  const pendingKeys = new Map(pendingApprovals.map((target) => [target.cardId, approvalKey(target)]));
  const revisions = new Map<string, string>();
  for (const row of deps.readWorkflowApprovals?.(manifest.id) ?? []) {
    if (row.run !== workflowRuns[row.workflow]) continue;
    const card = latestWorkflows.get(row.workflow)?.cards.get(row.step);
    if (card?.awaitingApproval && row.binding !== pendingKeys.get(card.id)) continue;
    if (!card) {
      if (!revisions.has(row.workflow)) {
        const flow = listWorkflows(manifest).find((entry) => entry.id === row.workflow);
        if (!flow) continue;
        revisions.set(row.workflow, workflowRevision(flow));
      }
      if (row.binding !== approvalKey({ run: row.run, revision: revisions.get(row.workflow)!, cardId: null })) continue;
    }
    workflowApprovals[workflowStepKey(manifest.id, row.workflow, row.step)] = {
      decision: row.decision,
      via: row.via,
      ...(row.requested_by ? { requestedBy: row.requested_by } : {}),
      at: row.at,
    };
  }
  return {
    boardId: manifest.id, byMember, finished, list: list.slice(0, MAX_BOARD_CARDS), summary: summarizeBoardCards(list, pendingApprovals),
    workflowStatuses, workflowCardIds, workflowRuns, workflowApprovals, pendingApprovals,
  };
}

function readUsageData(
  manifest: SquadManifest,
  ownedMembers: string[],
  sharedRefs: ReturnType<typeof listSharedMembers>,
  deps: LiveDataDeps,
): { result: UsageByMember; squadBudget: SquadBudgetState | undefined; idleMembers: LiveData["idleMembers"] } {
  if (!deps.ledger) throw new Error("ledger unavailable");
  const now = (deps.now ?? Date.now)();
  const store = deps.ledger.store;
  const { usage: byMember, members: states, squad: squadBudget } = readBudgetUsage(manifest, store, now, { live: true });
  let idleMembers: LiveData["idleMembers"];
  const idleCutoff = now - SQUAD_IDLE_MS;
  if (ownedMembers.some((id) => (byMember[id]?.lastActivityAt ?? 0) >= idleCutoff)) {
    const missing = ownedMembers.slice(1).filter((id) => byMember[id]?.lastActivityAt === undefined);
    const older = missing.length ? store.usageByMember(0, { members: missing, squadId: manifest.id }) : {};
    const lastRunAt: Record<string, number> = Object.create(null);
    const knownSince: Record<string, number> = Object.create(null);
    for (const id of ownedMembers) {
      const last = byMember[id]?.lastActivityAt ?? older[id]?.lastActivityAt;
      if (last !== undefined) lastRunAt[id] = last;
      else if (id !== manifest.coordinator.id) {
        const stamp = store.listStamps(id)[0];
        if (stamp) knownSince[id] = stamp.at;
      }
    }
    idleMembers = suggestIdleMembers({ manifest, now, lastRunAt, knownSince }).flatMap((entry) =>
      entry.member ? [{ memberId: entry.member.id, title: entry.title, detail: entry.why[0]! }] : []);
  }
  const budgets = new Map(states.map(({ member, ...budget }) => [member, budget]));
  const result: UsageByMember = {};
  for (const id of ownedMembers) {
    const entry = byMember[id];
    const budget = budgets.get(id);
    result[id] = {
      tokens30d: entry?.tokens ?? 0,
      cost30d: null,
      missingCostEntries: entry?.runs ?? 0,
      ...(entry?.lastActivityAt !== undefined ? { lastActivityAt: entry.lastActivityAt } : {}),
      ...(entry?.model !== undefined ? { model: entry.model } : {}),
      source: "ledger",
      ...(budget ? { budget } : {}),
    };
  }
  for (const ref of sharedRefs) {
    const scoped = byMember[ref.id];
    result[ref.id] = {
      tokens30d: scoped?.tokens ?? 0,
      cost30d: null,
      missingCostEntries: scoped?.runs ?? 0,
      ...(scoped?.lastActivityAt !== undefined ? { lastActivityAt: scoped.lastActivityAt } : {}),
      ...(scoped?.model !== undefined ? { model: scoped.model } : {}),
      source: "ledger",
      shared: true,
      homeSquad: ref.homeSquad,
    };
  }
  return { result, squadBudget, idleMembers };
}

async function readLedgerLive(
  manifest: SquadManifest,
  ownedMembers: string[],
  sharedIds: string[],
  members: string[],
  cardsOk: boolean,
  finished: FinishedCard[],
  records: Map<string, Record<string, unknown>>,
  deps: LiveDataDeps & { ledger: NonNullable<LiveDataDeps["ledger"]> },
): Promise<{ data: LedgerLiveData; grades: Parameters<typeof memberMatrix>[3]; promotions: EphemeralPromotion[] }> {
  const { store: ledgerStore, sampler } = deps.ledger;
  const stamp = sampler.stampOncePerProcess(manifest, deps.manifestPath);
  const sample = () => sampler.sampleCards(manifest, finished);
  let autoStamp: string | undefined;
  let sampled: SampleCardsResult | undefined;
  if (stamp && deps.autoStamp === false) {
    void stamp.then(sample).catch(() => undefined);
  } else {
    autoStamp = await stamp;
    sampled = await sample();
  }
  const nowMs = (deps.now ?? Date.now)();
  const since = nowMs - SUMMARY_WINDOW_MS;
  const ownedStamps = ownedMembers.flatMap((member) => ledgerStore.listStamps(member, MAX_STAMPS_PER_MEMBER));
  const sharedBoardRuns = sharedIds.length
    ? ledgerStore.listRuns({ panel: { members: sharedIds, boardId: manifest.id, since, stampIds: [] } })
    : [];
  const sharedStampIds = [...new Set(sharedBoardRuns.flatMap((run) => (run.stampId ? [run.stampId] : [])))];
  const sharedStamps = sharedStampIds.length ? ledgerStore.listStamps({ ids: sharedStampIds }) : [];
  const allStamps = [...ownedStamps, ...sharedStamps];
  const allRuns = ledgerStore.listRuns({
    panel: { members, boardId: manifest.id, since, stampIds: allStamps.map((s) => s.id) },
  });
  const summary = summarize(allRuns, allStamps, { since, includeRouting: true, modelLocality: deps.modelLocality });
  const stamps: Record<string, StampSummary[]> = {};
  for (const member of members) stamps[member] = byStamp(allRuns, allStamps, member);
  const grades = ledgerStore.listWorkflowGrades({ squad: manifest.id, limit: 100 });
  const promotions = cardsOk && !ledgerStore.unavailable
    ? ephemeralPromotions(manifest, records, allRuns, allStamps, { since, now: nowMs })
    : [];
  return {
    data: {
      ...(sampled ?? { runs: allRuns.length, sampledNow: 0, deferred: 0, errors: [] }),
      summary, stamps, ...(autoStamp !== undefined ? { autoStamp } : {}),
    },
    grades,
    promotions,
  };
}

export async function buildLiveData(manifest: SquadManifest, workspaces: Record<string, string>, deps: LiveDataDeps): Promise<LiveData> {
  const ownedMembers = listFirstClassMembers(manifest).map((m) => m.id);
  const sharedRefs = listSharedMembers(manifest);
  const sharedById = new Map(sharedRefs.map((ref) => [ref.id, ref]));
  const sharedIds = sharedRefs.map((ref) => ref.id);
  const members = [...ownedMembers, ...sharedIds];
  const roles = new Map(nativeAgentClaims(manifest).map(({ agentId, member }) => [agentId, member.id]));
  const agents = [...roles.keys()];
  const records = new Map<string, Record<string, unknown>>();

  const gateway = source("roster", deps, () => readGatewayRoster(members, sharedById, workspaces, deps));
  const directRuns = source("workboard", deps, () => readDirectRunCheckpoints(manifest, undefined, (deps.now ?? Date.now)()));
  const langGraph = readLangGraphApprovals(manifest);
  const cards = source("workboard", deps, () => readCardsData(manifest, members, deps, directRuns, records));
  let squadBudget: SquadBudgetState | undefined;
  let idleMembers: LiveData["idleMembers"];
  const usage = source("usage", deps, async () => {
    const out = readUsageData(manifest, ownedMembers, sharedRefs, deps);
    squadBudget = out.squadBudget;
    idleMembers = out.idleMembers;
    return out.result;
  });
  const knowledge = readKnowledge(manifest, deps);

  let runtimeConfig: unknown;
  const runs =
    deps.hostConfig && deps.probeImage
      ? (() => {
          const hostConfig = deps.hostConfig;
          const probe = deps.probeImage;
          return source("runs", deps, () => {
            runtimeConfig = hostConfig();
            return readRunReadiness(runtimeConfig, agents, probe, deps.probeOpenShell);
          });
        })()
      : undefined;

  const [g, c, u, k, r, d, l] = await Promise.all([gateway, cards, usage, knowledge, runs, directRuns, langGraph]);
  if (!c.ok && d.ok && d.data.approvals.length) deps.onBoardRead?.(manifest, undefined, [], d.data.approvals);

  const readGuard = deps.readGuard;
  const guard =
    readGuard && r?.ok && Object.values(r.data).some((m) => m.backend === "openshell")
      ? await source("runs", deps, async () => {
          const now = (deps.now ?? Date.now)();
          const perSquad = guardCache.get(readGuard) ?? new Map();
          guardCache.set(readGuard, perSquad);
          const hit = perSquad.get(manifest.id);
          const roster = JSON.stringify([...roles]);
          if (hit && hit.roster === roster && now - hit.at < GUARD_TTL_MS) return hit.data;
          const raw = await readGuard(agents);
          const data = { ...raw, events: raw.events.flatMap((event) => {
            const member = roles.get(event.member);
            return member ? [{ ...event, member }] : [];
          }) };
          perSquad.set(manifest.id, { at: now, roster, data });
          return data;
        })
      : undefined;

  let ledger: LiveSource<LedgerLiveData> | undefined;
  let grades: Parameters<typeof memberMatrix>[3];
  let promotions: EphemeralPromotion[] = [];
  if (deps.ledger) {
    const ledgerDeps = { ...deps, ledger: deps.ledger };
    const finished = c.ok ? c.data.finished : [];
    const wrapped = await source("ledger", deps, () =>
      readLedgerLive(manifest, ownedMembers, sharedIds, members, c.ok, finished, records, ledgerDeps),
    );
    if (wrapped.ok) {
      ledger = { ok: true, data: wrapped.data.data, ms: wrapped.ms };
      grades = wrapped.data.grades;
      promotions = wrapped.data.promotions;
    } else {
      ledger = wrapped;
    }
  }

  const reviews = deps.readReviews?.(manifest.id) ?? [];
  const live = {
    at: (deps.now ?? Date.now)(), gateway: g, cards: c, usage: u, knowledge: k,
    ...(squadBudget ? { squadBudget } : {}), ...(ledger ? { ledger } : {}),
    ...(reviews.length ? { reviews } : {}), ...(r ? { runs: r } : {}), ...(guard ? { guard } : {}),
  };
  const activity = {
    ...live,
    ...(idleMembers?.length ? { idleMembers } : {}),
    ...(d.ok ? { directApprovals: d.data.approvals } : {}),
    ...(d.ok && d.data.interrupted.length ? { interruptedDirectRuns: d.data.interrupted } : {}),
    ...(l.length ? { langGraphApprovals: l } : {}),
    ...(ledger?.ok && promotions.length ? { promotions } : {}),
  };
  const snapshot = { ...activity, matrix: memberMatrix(manifest, runtimeConfig, activity, grades) };
  boardRecords.set(snapshot, records);
  return snapshot;
}

/** Each live read's full card records, kept beside it and never sent with it. */
const boardRecords = new WeakMap<LiveData, Map<string, Record<string, unknown>>>();

/** The whole Workboard record of a live card, as the board list of this read returned it. */
export function liveCardRecord(live: LiveData, cardId: string): Record<string, unknown> | undefined {
  return boardRecords.get(live)?.get(cardId);
}

/** Each running card's activity, matched to the unfinished run in its session; a card with no such run is left out. */
export function cardActivity(live: LiveData, inFlight: RunActivity[]): Record<string, CardActivity> {
  const out: Record<string, CardActivity> = {};
  if (!live.cards.ok) return out;
  for (const card of live.cards.data.list) {
    if (card.status !== "running" || !card.sessionKey) continue;
    const run = inFlight.find((a) => a.sessionKey === card.sessionKey);
    if (run) {
      out[card.id] = {
        calls: run.calls,
        tokens: run.tokens,
        tools: run.tools,
        lastAt: run.lastAt,
        ...(run.tool !== undefined ? { tool: run.tool } : {}),
        ...(run.toolAt !== undefined ? { toolAt: run.toolAt } : {}),
        ...(run.thinkingSince !== undefined ? { thinkingSince: run.thinkingSince } : {}),
      };
    }
  }
  return out;
}

export function createLiveDataCache(ttlMs: number, build: (m: SquadManifest) => Promise<LiveData>, now: () => number = Date.now) {
  // The build closes over the manifest of the call that triggered it: a stale rebuild is keyed by
  // squad id and rebuilt from the manifest the latest caller passed.
  const latest = new Map<string, SquadManifest>();
  // A good snapshot is served stale for 4 TTLs; past that a gateway that stays down shows as down.
  // An older snapshot (a tab back in view) is served once more while its rebuild runs: the tab
  // shows the board at once and reads again in two seconds.
  const cache = createSwrCache<LiveData>(ttlMs, (id) => build(latest.get(id)!), now, (data) => data.gateway.ok, 4 * ttlMs, true);
  const get = (manifest: SquadManifest): Promise<LiveData> => {
    latest.set(manifest.id, manifest);
    return cache.get(manifest.id);
  };
  /** The squad's last good live data, never triggering a build (a page load must not wait on the CLI). */
  const peek = (manifest: SquadManifest): LiveData | undefined => cache.peek(manifest.id);
  /** The squad's next read waits for a build that starts now; call after anything that changes the board. */
  const expire = (manifest: SquadManifest): void => cache.expire(manifest.id);
  const getFresh = (manifest: SquadManifest) => {
    latest.set(manifest.id, manifest);
    return cache.getFresh(manifest.id);
  };
  return Object.assign(get, { peek, expire, getFresh, peekFresh: (manifest: SquadManifest) => cache.peekFresh(manifest.id) });
}
