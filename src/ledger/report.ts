// Ledger reporting: pure aggregation over arrays already read from the ledger store (./store.js).
// No I/O here, so `clawsquads ledger report`/`compare`, a control-UI dashboard tile, and a test all
// get the exact same numbers from the exact same runs/stamps.

import type { LedgerRun, LedgerStamp, SquadStamp } from "./store.js";

export type MemberSummary = {
  member: string;
  runs: number;
  completed: number;
  failed: number;
  tokens: number;
  tokensPerRun: number;
  cost: number | null;
  costPerRun: number | null;
  missingCost: number;
  medianDurationMs: number;
  toolCallsPerRun: number;
  latestStamp?: { id: string; at: number; skills: number };
};

export type SummarizeTotals = {
  runs: number;
  completed: number;
  failed: number;
  tokens: number;
  cost: number | null;
  missingCost: number;
};

export type RoutingSummary = {
  localRuns: number;
  cloudRuns: number;
  unknownRuns: number;
  localSharePct: number;
  localTokens: number;
  cloudTokens: number;
};

export type SummarizeResult = { members: MemberSummary[]; totals: SummarizeTotals; routing?: RoutingSummary };

export type ModelLocality = ReadonlyMap<string, boolean | null>;

export type SummarizeOptions = {
  since?: number;
  until?: number;
  /** Optional explicit set of local model keys from the host catalog. */
  localModels?: ReadonlySet<string>;
  /** Native catalog facts, including endpoints known to be remote and unresolved entries. */
  modelLocality?: ModelLocality;
  /** Include local-vs-cloud routing breakdown in the returned summary. */
  includeRouting?: boolean;
};

const LOCAL_MODEL_RE = /^(mlx|ollama|vllm|lmstudio|local|llama-?cpp|nim-local)\//i;

/** Reporting only. Use the historical provider heuristic only without native catalog evidence. */
export function isLocalModelKey(model: string | undefined, facts?: ModelLocality | ReadonlySet<string>): boolean | undefined {
  const key = model?.trim();
  if (!key) return undefined;
  if (facts && "get" in facts) return facts.get(key) ?? undefined;
  if (facts?.has(key)) return true;
  if (!/^[^/\s]+\/\S+$/.test(key)) return undefined;
  return LOCAL_MODEL_RE.test(key);
}

export type StampSummary = {
  stampId: string;
  at: number;
  skillsDigest: string;
  /** The squad the stamp was taken in, when it was recorded. */
  squad?: SquadStamp;
  runs: number;
  completed: number;
  successRate: number;
  tokensPerRun: number;
  costPerRun: number | null;
  medianDurationMs: number;
};

export type CompareVerdict = "better" | "worse" | "mixed" | "insufficient";

export type CompareResult = {
  successRate: number;
  tokensPerRun: number;
  costPerRun: number | null;
  medianDurationMs: number;
  runs: { before: number; after: number };
  verdict: CompareVerdict;
};

/** A run's timestamp for `--since`/`--until`: when it finished, or (still open) when it was sampled. */
function runTimestamp(run: LedgerRun): number {
  return run.completedAt ?? run.sampledAt;
}

function inRange(run: LedgerRun, options: SummarizeOptions): boolean {
  const at = runTimestamp(run);
  if (options.since !== undefined && at < options.since) {
    return false;
  }
  if (options.until !== undefined && at > options.until) {
    return false;
  }
  return true;
}

function median(values: number[]): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

type Aggregate = {
  runs: number;
  completed: number;
  failed: number;
  tokens: number;
  tokensPerRun: number;
  cost: number | null;
  missingCost: number;
  medianDurationMs: number;
  toolCallsPerRun: number;
};

/** Every derived number for one bucket of runs — a member's runs, a stamp's runs, or the grand total. */
function aggregate(runs: readonly LedgerRun[]): Aggregate {
  const count = runs.length;
  const completed = runs.filter((r) => r.status === "completed").length;
  const failed = runs.filter((r) => r.status === "failed").length;
  const tokens = runs.reduce((sum, r) => sum + r.tokens, 0);
  const missingCost = runs.filter((r) => r.missingCost).length;
  const cost = missingCost > 0 ? null : runs.reduce((sum, r) => sum + (r.cost ?? 0), 0);
  const durations = runs
    .map((r) => r.durationMs)
    .filter((d): d is number => typeof d === "number");
  const toolCalls = runs.reduce((sum, r) => sum + (r.toolCalls ?? 0), 0);
  return {
    runs: count,
    completed,
    failed,
    tokens,
    tokensPerRun: count > 0 ? tokens / count : 0,
    cost,
    missingCost,
    medianDurationMs: median(durations),
    toolCallsPerRun: count > 0 ? toolCalls / count : 0,
  };
}

function costPerRun(agg: Aggregate): number | null {
  return agg.cost === null ? null : agg.runs > 0 ? agg.cost / agg.runs : 0;
}

/**
 * Per-member run outcomes, filtered to `[since, until]` by completion time (a still-open run falls
 * back to when it was sampled). `latestStamp` comes from `stamps` regardless of the filter — it is
 * the member's current installed state, not a fact about the filtered run window.
 */
export function summarize(
  runs: readonly LedgerRun[],
  stamps: readonly LedgerStamp[],
  options: SummarizeOptions = {},
): SummarizeResult {
  const filtered = runs.filter((r) => inRange(r, options));

  const byMember = new Map<string, LedgerRun[]>();
  for (const run of filtered) {
    const list = byMember.get(run.member);
    if (list) {
      list.push(run);
    } else {
      byMember.set(run.member, [run]);
    }
  }

  const latestByMember = new Map<string, LedgerStamp>();
  for (const stamp of stamps) {
    const current = latestByMember.get(stamp.member);
    if (!current || stamp.at > current.at) {
      latestByMember.set(stamp.member, stamp);
    }
  }

  const members = [...byMember.keys()]
    .sort()
    .map((member): MemberSummary => {
      const agg = aggregate(byMember.get(member)!);
      const latest = latestByMember.get(member);
      return {
        member,
        runs: agg.runs,
        completed: agg.completed,
        failed: agg.failed,
        tokens: agg.tokens,
        tokensPerRun: agg.tokensPerRun,
        cost: agg.cost,
        costPerRun: costPerRun(agg),
        missingCost: agg.missingCost,
        medianDurationMs: agg.medianDurationMs,
        toolCallsPerRun: agg.toolCallsPerRun,
        ...(latest
          ? {
              latestStamp: {
                id: latest.id,
                at: latest.at,
                skills: latest.skills.length,
              },
            }
          : {}),
      };
    });

  const totals = aggregate(filtered);
  let routing: RoutingSummary | undefined;
  if (options.includeRouting || options.localModels !== undefined || options.modelLocality !== undefined) {
    let localRuns = 0;
    let cloudRuns = 0;
    let unknownRuns = 0;
    let localTokens = 0;
    let cloudTokens = 0;
    for (const run of filtered) {
      const local = isLocalModelKey(run.model, options.modelLocality ?? options.localModels);
      if (local === true) {
        localRuns += 1;
        localTokens += run.tokens;
      } else if (local === false) {
        cloudRuns += 1;
        cloudTokens += run.tokens;
      } else {
        unknownRuns += 1;
      }
    }
    const classified = localRuns + cloudRuns;
    routing = {
      localRuns,
      cloudRuns,
      unknownRuns,
      localSharePct: classified > 0 ? Math.round((localRuns / classified) * 1000) / 10 : 0,
      localTokens,
      cloudTokens,
    };
  }
  return {
    members,
    totals: {
      runs: totals.runs,
      completed: totals.completed,
      failed: totals.failed,
      tokens: totals.tokens,
      cost: totals.cost,
      missingCost: totals.missingCost,
    },
    ...(routing ? { routing } : {}),
  };
}

/** One member's stamps, oldest first, each with the outcomes of the runs recorded under it. */
export function byStamp(
  runs: readonly LedgerRun[],
  stamps: readonly LedgerStamp[],
  member: string,
): StampSummary[] {
  const memberStamps = stamps.filter((s) => s.member === member).sort((a, b) => a.at - b.at);
  const buckets = new Map(memberStamps.map((stamp) => [stamp.id, [] as LedgerRun[]]));
  for (const run of runs) {
    if (run.stampId) buckets.get(run.stampId)?.push(run);
  }
  return memberStamps.map((stamp): StampSummary => {
    // A stamp id already encodes the member (src/ledger/store.ts `stampId`), so matching on it
    // alone is enough — no run.member check needed.
    const bucket = buckets.get(stamp.id)!;
    const agg = aggregate(bucket);
    return {
      stampId: stamp.id,
      at: stamp.at,
      skillsDigest: stamp.skillsDigest,
      ...(stamp.squad ? { squad: stamp.squad } : {}),
      runs: agg.runs,
      completed: agg.completed,
      successRate: agg.runs > 0 ? (agg.completed / agg.runs) * 100 : 0,
      tokensPerRun: agg.tokensPerRun,
      costPerRun: costPerRun(agg),
      medianDurationMs: agg.medianDurationMs,
    };
  });
}

export { compareStamps } from "../tab-rules/compare-stamps.js";
