// Pure career & monthly season stats aggregation for the futuristic agent card modal.
// Strictly inside src/ledger/ so import-direction stays downward-only.
import type { AgentRunPort, GuardDenialPort, LedgerAgentRun, LedgerGuardDenial, LedgerRun, RunPort } from "./ledger-types.js";
import { usageModelKey } from "./model-key.js";
import type { LedgerReviewOutcome, ReviewOutcomePort } from "./ports/review-outcomes.js";

export type SeasonStats = {
  id: string;
  label: string;
  runs: number;
  completed: number;
  failed: number;
  successRatePct: number | null;
  reviewAccepted: number;
  reviewSentBack: number;
  tokens: number;
  cost: number | null;
  medianDurationMs: number;
  toolCalls: number | null;
};

export type LifetimeStats = {
  runs: number;
  cardRuns: number;
  agentRuns: number;
  completed: number;
  failed: number;
  successRatePct: number | null;
  reviewAccepted: number;
  reviewSentBack: number;
  approvalRatePct: number | null;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  totalCost: number | null;
  medianDurationMs: number;
  totalToolCalls: number | null;
  guardDenials: number;
  firstActiveAt: number | null;
  lastActiveAt: number | null;
  topModels: Array<{ model: string; runs: number }>;
  tierLabel: "Rookie" | "Active" | "Veteran" | "Legend";
};

export type MemberCardStats = {
  memberId: string;
  squadId: string;
  generatedAt: number;
  currentSeasonId: string;
  lifetime: LifetimeStats;
  seasons: SeasonStats[];
  recentCards: Array<{ id: string; title: string; status: string; updatedAt: number }>;
};

export type ComputeMemberCardStatsInput = {
  memberId: string;
  squadId: string;
  backingId?: string;
  isEphemeral?: boolean;
  legacyMemberIds?: readonly string[];
  runs: readonly LedgerRun[];
  agentRuns: readonly LedgerAgentRun[];
  reviews: readonly LedgerReviewOutcome[];
  denials?: readonly LedgerGuardDenial[];
  guardDenialCount?: number;
  recentCards?: ReadonlyArray<{ id: string; title: string; status: string; updatedAt: number }>;
  now?: number;
  maxSeasons?: number;
};

const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const MAX_SEASONS_DEFAULT = 12;

function seasonIdOf(timestampMs: number): string {
  const d = new Date(timestampMs);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

function seasonLabelOf(seasonId: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(seasonId);
  if (!match) return seasonId;
  const monthIdx = Number(match[2]) - 1;
  return `${MONTH_LABELS[monthIdx] ?? match[2]} ${match[1]}`;
}

function medianOf(values: readonly number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? Math.round((sorted[mid - 1]! + sorted[mid]!) / 2) : Math.round(sorted[mid]!);
}

function pct(part: number, whole: number): number | null {
  return whole > 0 ? Math.round((part / whole) * 1000) / 10 : null;
}

function careerTier(totalRuns: number): LifetimeStats["tierLabel"] {
  if (totalRuns >= 100) return "Legend";
  if (totalRuns >= 25) return "Veteran";
  if (totalRuns >= 5) return "Active";
  return "Rookie";
}

function isLegacyProfileRun(run: LedgerAgentRun, profileId: string): boolean {
  if (run.squadId !== undefined || !run.sessionKey) return false;
  const [scope, member, kind, marker, id] = run.sessionKey.toLowerCase().split(":");
  const target = profileId.toLowerCase();
  return scope === "agent" && member === run.member.toLowerCase() && kind === "subagent" &&
    ((marker === "eph" && id === target) || marker === `eph-${target}`);
}

type UnifiedRun = {
  at: number;
  completed: boolean;
  failed: boolean;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cost: number | null;
  missingCost: boolean;
  durationMs?: number;
  toolCalls?: number;
  model?: string;
};

/** Pure aggregation over ledger rows into lifetime totals and monthly seasons (newest first). */
export function computeMemberCardStats(input: ComputeMemberCardStatsInput): MemberCardStats {
  const now = input.now ?? Date.now();
  const maxSeasons = input.maxSeasons ?? MAX_SEASONS_DEFAULT;
  const memberIds = new Set(input.isEphemeral ? (input.backingId ? [input.backingId] : []) : [input.memberId]);

  const matchedCardRuns = input.runs.filter((run) => {
    if (!memberIds.has(run.member)) return false;
    return run.boardId === input.squadId || (!input.isEphemeral && !run.boardId);
  });
  const cardSessionKeys = new Set(matchedCardRuns.map((r) => r.sessionKey).filter((k): k is string => Boolean(k)));

  const matchedAgentRuns = input.agentRuns.filter((run) => {
    const memberMatch = input.isEphemeral
      ? (run.squadId === input.squadId && run.profileId === input.memberId) ||
        (isLegacyProfileRun(run, input.memberId) && (!input.legacyMemberIds || input.legacyMemberIds.includes(run.member)))
      : memberIds.has(run.member) && run.profileId === undefined &&
        (run.squadId === undefined || run.squadId === input.squadId);
    if (!memberMatch) return false;
    // Deduplicate runs already represented in `runs` by sessionKey so totals are never double-counted.
    if (run.sessionKey && cardSessionKeys.has(run.sessionKey)) return false;
    return true;
  });

  const unified: UnifiedRun[] = [];
  for (const r of matchedCardRuns) {
    unified.push({
      at: r.completedAt ?? r.sampledAt,
      completed: r.status === "done" || r.status === "completed",
      failed: r.status === "failed" || r.status === "blocked",
      tokens: r.tokens,
      inputTokens: r.inputTokens ?? 0,
      outputTokens: r.outputTokens ?? 0,
      cost: r.cost ?? null,
      missingCost: Boolean(r.missingCost || r.cost == null),
      ...(typeof r.durationMs === "number" ? { durationMs: r.durationMs } : {}),
      toolCalls: r.toolCalls,
      ...(r.model ? { model: r.model } : {}),
    });
  }
  for (const r of matchedAgentRuns) {
    const model = usageModelKey(r.model, r.provider);
    unified.push({
      at: r.endedAt,
      completed: r.success,
      failed: !r.success,
      tokens: r.tokens,
      inputTokens: r.inputTokens,
      outputTokens: r.outputTokens,
      cost: null,
      missingCost: true,
      ...(typeof r.durationMs === "number" ? { durationMs: r.durationMs } : {}),
      toolCalls: r.toolCalls,
      ...(model ? { model } : {}),
    });
  }

  const matchedReviews = input.reviews.filter((rev) => rev.squad === input.squadId && rev.member && memberIds.has(rev.member));
  const guardDenials = input.guardDenialCount ?? input.denials?.filter((d) => memberIds.has(d.member)).length ?? 0;

  const seasonBuckets = new Map<string, { runs: UnifiedRun[]; accepted: number; sentBack: number }>();
  const ensureSeason = (id: string) => {
    let bucket = seasonBuckets.get(id);
    if (!bucket) seasonBuckets.set(id, (bucket = { runs: [], accepted: 0, sentBack: 0 }));
    return bucket;
  };

  let completed = 0;
  let failed = 0;
  let totalTokens = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let costSum = 0;
  let anyMissingCost = false;
  let anyCostRow = false;
  let firstActiveAt: number | null = null;
  let lastActiveAt: number | null = null;
  const durations: number[] = [];
  const modelCounts = new Map<string, number>();

  for (const r of unified) {
    if (r.completed) completed += 1;
    if (r.failed) failed += 1;
    totalTokens += r.tokens;
    inputTokens += r.inputTokens;
    outputTokens += r.outputTokens;
    if (r.missingCost || r.cost === null) anyMissingCost = true;
    else { costSum += r.cost; anyCostRow = true; }
    if (typeof r.durationMs === "number") durations.push(r.durationMs);
    if (firstActiveAt === null || r.at < firstActiveAt) firstActiveAt = r.at;
    if (lastActiveAt === null || r.at > lastActiveAt) lastActiveAt = r.at;
    if (r.model) modelCounts.set(r.model, (modelCounts.get(r.model) ?? 0) + 1);
    ensureSeason(seasonIdOf(r.at)).runs.push(r);
  }

  let reviewAccepted = 0;
  let reviewSentBack = 0;
  for (const rev of matchedReviews) {
    if (rev.decision === "accepted") {
      reviewAccepted += 1;
      ensureSeason(seasonIdOf(rev.at)).accepted += 1;
    } else if (rev.decision === "sent-back") {
      reviewSentBack += 1;
      ensureSeason(seasonIdOf(rev.at)).sentBack += 1;
    }
  }

  const seasons: SeasonStats[] = [...seasonBuckets.entries()]
    .sort(([a], [b]) => (a < b ? 1 : a > b ? -1 : 0))
    .slice(0, maxSeasons)
    .map(([id, bucket]) => {
      const sCompleted = bucket.runs.filter((r) => r.completed).length;
      const sFailed = bucket.runs.filter((r) => r.failed).length;
      const sTokens = bucket.runs.reduce((sum, r) => sum + r.tokens, 0);
      const sTools = countTools(bucket.runs);
      const sDurations = bucket.runs.map((r) => r.durationMs).filter((d): d is number => typeof d === "number");
      const sMissingCost = bucket.runs.some((r) => r.missingCost || r.cost === null);
      const sCost = !sMissingCost && bucket.runs.length > 0 ? bucket.runs.reduce((sum, r) => sum + (r.cost ?? 0), 0) : null;
      return {
        id,
        label: seasonLabelOf(id),
        runs: bucket.runs.length,
        completed: sCompleted,
        failed: sFailed,
        successRatePct: pct(sCompleted, bucket.runs.length),
        reviewAccepted: bucket.accepted,
        reviewSentBack: bucket.sentBack,
        tokens: sTokens,
        cost: sCost,
        medianDurationMs: medianOf(sDurations),
        toolCalls: sTools,
      };
    });

  const topModels = [...modelCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 4)
    .map(([model, runs]) => ({ model, runs }));

  const totalCost = !anyMissingCost && anyCostRow ? costSum : null;
  const totalRuns = unified.length;
  return {
    memberId: input.memberId,
    squadId: input.squadId,
    generatedAt: now,
    currentSeasonId: seasonIdOf(now),
    lifetime: {
      runs: totalRuns,
      cardRuns: matchedCardRuns.length,
      agentRuns: matchedAgentRuns.length,
      completed,
      failed,
      successRatePct: pct(completed, totalRuns),
      reviewAccepted,
      reviewSentBack,
      approvalRatePct: pct(reviewAccepted, reviewAccepted + reviewSentBack),
      totalTokens,
      inputTokens,
      outputTokens,
      totalCost,
      medianDurationMs: medianOf(durations),
      totalToolCalls: countTools(unified),
      guardDenials,
      firstActiveAt,
      lastActiveAt,
      topModels,
      tierLabel: careerTier(totalRuns),
    },
    seasons,
    recentCards: (input.recentCards ?? []).slice(0, 5),
  };
}

function countTools(runs: readonly UnifiedRun[]): number | null {
  return runs.some((run) => run.toolCalls === undefined)
    ? null
    : runs.reduce((sum, run) => sum + (run.toolCalls ?? 0), 0);
}

/** Reads the ledger rows for one squad member or ephemeral and aggregates career + monthly stats. */
export function readMemberCardStats(
  ledger: RunPort & AgentRunPort & ReviewOutcomePort & GuardDenialPort,
  options: {
    memberId: string;
    squadId: string;
    backingId?: string;
    isEphemeral?: boolean;
    legacyMemberIds?: readonly string[];
    recentCards?: ReadonlyArray<{ id: string; title: string; status: string; updatedAt: number }>;
    now?: number;
  },
): MemberCardStats {
  const memberIds = options.isEphemeral ? (options.backingId ? [options.backingId] : []) : [options.memberId];
  const runs = memberIds.flatMap((id) => ledger.listRuns({ member: id }));
  const agentRuns = options.isEphemeral
    ? [
      ...ledger.listAgentRuns({ squadId: options.squadId, profileId: options.memberId }),
      ...(options.legacyMemberIds ?? []).flatMap((member) =>
        ledger.listAgentRuns({ member }).filter((run) => isLegacyProfileRun(run, options.memberId))),
    ]
    : memberIds.flatMap((id) => ledger.listAgentRuns({ member: id }));
  const reviews = ledger.listReviewOutcomes({ squad: options.squadId });
  const guardDenialCount = ledger.countGuardDenials(memberIds, 0);
  return computeMemberCardStats({
    ...options,
    runs,
    agentRuns,
    reviews,
    guardDenialCount,
  });
}
