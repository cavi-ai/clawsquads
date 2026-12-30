// The before/after verdict between two stamps of one member.
import type { CompareResult, CompareVerdict, StampSummary } from "../ledger/report.js";

/** Minimum runs on each side before a verdict means anything. */
const MIN_RUNS_FOR_VERDICT = 3;
/** "Fell/rose >= 10%" as a ratio of the before value. */
const TOKENS_BETTER_RATIO = 0.9;
const TOKENS_WORSE_RATIO = 1.1;
/** "Rose/dropped >= 10 points" on the 0-100 success-rate scale. */
const SUCCESS_RATE_POINTS = 10;

/**
 * Deltas (`after - before`) between two stamps of the same member, plus a verdict. `insufficient`
 * when either side has fewer than 3 runs — too little signal either way. Otherwise `better` when
 * the success rate did not drop and either tokens per run fell >= 10% or the success rate rose >= 10
 * points; `worse` on the mirror of that; else `mixed`.
 */
export function compareStamps(before: StampSummary, after: StampSummary): CompareResult {
  const successRateDelta = after.successRate - before.successRate;
  const tokensPerRunDelta = after.tokensPerRun - before.tokensPerRun;
  const costPerRunDelta =
    before.costPerRun == null || after.costPerRun == null
      ? null
      : after.costPerRun - before.costPerRun;
  const medianDurationMsDelta = after.medianDurationMs - before.medianDurationMs;

  let verdict: CompareVerdict;
  if (before.runs < MIN_RUNS_FOR_VERDICT || after.runs < MIN_RUNS_FOR_VERDICT) {
    verdict = "insufficient";
  } else {
    const tokensFellEnough = before.tokensPerRun > 0 && after.tokensPerRun <= before.tokensPerRun * TOKENS_BETTER_RATIO;
    const tokensRoseEnough = before.tokensPerRun > 0 && after.tokensPerRun >= before.tokensPerRun * TOKENS_WORSE_RATIO;
    const better = successRateDelta >= 0 && (tokensFellEnough || successRateDelta >= SUCCESS_RATE_POINTS);
    const worse = successRateDelta <= 0 && (tokensRoseEnough || successRateDelta <= -SUCCESS_RATE_POINTS);
    verdict = better ? "better" : worse ? "worse" : "mixed";
  }

  return {
    successRate: successRateDelta,
    tokensPerRun: tokensPerRunDelta,
    costPerRun: costPerRunDelta,
    medianDurationMs: medianDurationMsDelta,
    runs: { before: before.runs, after: after.runs },
    verdict,
  };
}

export const COMPARE_STAMPS_RULES = {
  constants: { MIN_RUNS_FOR_VERDICT, TOKENS_BETTER_RATIO, TOKENS_WORSE_RATIO, SUCCESS_RATE_POINTS },
  functions: [compareStamps],
};
