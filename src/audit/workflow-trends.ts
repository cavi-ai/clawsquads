// Pure multi-run trend and regression calculations over stored workflow grades.
import type { LedgerWorkflowGrade, WorkflowGradeMetrics } from "../ledger/ports/workflow-grades.js";

export type WorkflowGradeComparison = {
  fromRun: number;
  before: WorkflowGradeMetrics;
  change?: string;
};

export type WorkflowModelTrendSummary = {
  model: string;
  runs: number;
  avgScore: number;
  failRatePct: number;
  avgTokens: number;
};

export type WorkflowGradeTrend = {
  workflow: string;
  count: number;
  latestScore: number;
  rollingAvgScore: number;
  scoreDelta: number | null;
  avgUserScore: number | null;
  latestUserScore: number | null;
  tokenTrendPct: number | null;
  byModel: WorkflowModelTrendSummary[];
  modelChanged?: string;
  regressionAlert?: string;
  comparison?: WorkflowGradeComparison;
};

const SCORE_REGRESSION_PTS = -10;
const TOKEN_SPIKE_PCT = 25;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** Re-grading an old run never makes it the newest execution. */
export function latestWorkflowGrade(grades: readonly LedgerWorkflowGrade[]): LedgerWorkflowGrade | undefined {
  return grades.reduce<LedgerWorkflowGrade | undefined>((latest, row) =>
    !latest || row.runNumber > latest.runNumber ||
      (row.runNumber === latest.runNumber && row.scoredAt > latest.scoredAt) ? row : latest, undefined);
}

function comparisonFor(latest: LedgerWorkflowGrade, earlier: readonly LedgerWorkflowGrade[]): WorkflowGradeComparison | undefined {
  const revision = latest.metrics.revision;
  if (!revision) return undefined;
  for (const grade of earlier) {
    if (!grade.metrics.revision) continue;
    if (grade.metrics.revision === revision) return { fromRun: grade.runNumber, before: grade.metrics };
    const matched = grade.suggestions.find((suggestion) =>
      suggestion.status === "applied" && suggestion.proposal?.sourceRevision === grade.metrics.revision &&
      suggestion.proposal?.revision === revision);
    if (matched) return { fromRun: grade.runNumber, before: grade.metrics, change: matched.summary };
  }
  return undefined;
}

function modelsByStep(grade: LedgerWorkflowGrade): Map<string, string[]> {
  const map = new Map<string, string[]>();
  const clean = (models: readonly string[]) =>
    [...new Set(models.map((m) => m.trim()).filter((m) => m && m !== "unknown"))].sort();
  if (grade.metrics.modelsUsed) {
    for (const [stepId, models] of Object.entries(grade.metrics.modelsUsed)) {
      const list = clean(models);
      if (list.length) map.set(stepId, list);
    }
  } else if (grade.metrics.steps) {
    for (const step of grade.metrics.steps) {
      if (!step.models?.length) continue;
      const list = clean(step.models);
      if (list.length) map.set(step.id, list);
    }
  }
  return map;
}

function modelsInGrade(grade: LedgerWorkflowGrade): string[] {
  const all = new Set<string>();
  for (const models of modelsByStep(grade).values()) {
    for (const model of models) all.add(model);
  }
  return [...all].sort();
}

function summarizeByModel(grades: readonly LedgerWorkflowGrade[]): WorkflowModelTrendSummary[] {
  const buckets = new Map<string, { runs: number; scoreSum: number; failedRuns: number; tokenSum: number }>();
  for (const grade of grades) {
    for (const model of modelsInGrade(grade)) {
      const bucket = buckets.get(model) ?? { runs: 0, scoreSum: 0, failedRuns: 0, tokenSum: 0 };
      bucket.runs += 1;
      bucket.scoreSum += grade.overallScore;
      if (grade.metrics.failed > 0) bucket.failedRuns += 1;
      bucket.tokenSum += grade.metrics.tokens;
      buckets.set(model, bucket);
    }
  }
  return [...buckets.entries()]
    .map(([model, bucket]) => ({
      model,
      runs: bucket.runs,
      avgScore: round1(bucket.scoreSum / bucket.runs),
      failRatePct: round1((bucket.failedRuns / bucket.runs) * 100),
      avgTokens: Math.round(bucket.tokenSum / bucket.runs),
    }))
    .sort((a, b) => b.runs - a.runs || b.avgScore - a.avgScore || a.model.localeCompare(b.model));
}

function detectModelChange(previous: LedgerWorkflowGrade | undefined, latest: LedgerWorkflowGrade): string | undefined {
  if (!previous) return undefined;
  const prevByStep = modelsByStep(previous);
  const nextByStep = modelsByStep(latest);
  const stepChanges: string[] = [];
  for (const stepId of [...prevByStep.keys()].sort()) {
    const before = prevByStep.get(stepId)!;
    const after = nextByStep.get(stepId);
    if (after && before.join(",") !== after.join(",")) {
      stepChanges.push(`${stepId}: ${before.join(", ")} -> ${after.join(", ")}`);
    }
  }
  if (stepChanges.length) {
    const shown = stepChanges.slice(0, 4).join("; ");
    const extra = stepChanges.length > 4 ? ` (+${stepChanges.length - 4} more)` : "";
    return `model changed vs run #${previous.runNumber}: ${shown}${extra}`;
  }
  return undefined;
}

export function compareWorkflowGrades(grades: readonly LedgerWorkflowGrade[]): WorkflowGradeTrend | null {
  if (!grades.length) return null;
  const latest = latestWorkflowGrade(grades)!;
  const earlier = grades.filter((grade) =>
    grade.squad === latest.squad && grade.workflow === latest.workflow && grade.runNumber < latest.runNumber)
    .sort((a, b) => b.runNumber - a.runNumber || b.scoredAt - a.scoredAt);
  const comparison = comparisonFor(latest, earlier);
  const distinct = new Map<number, LedgerWorkflowGrade>();
  for (const grade of earlier) {
    if (grade.metrics.revision !== latest.metrics.revision && grade.metrics !== comparison?.before) continue;
    if (!distinct.has(grade.runNumber)) distinct.set(grade.runNumber, grade);
  }
  const prior = [...distinct.values()].reverse();
  const sorted = [...prior, latest];

  const avgScore = round1(sorted.reduce((sum, g) => sum + g.overallScore, 0) / sorted.length);
  const scoreDelta = prior.length ? round1(latest.overallScore - prior.at(-1)!.overallScore) : null;

  const userScores = sorted
    .map((g) => g.userScore)
    .filter((s): s is number => typeof s === "number" && Number.isFinite(s));
  const avgUserScore = userScores.length
    ? round1(userScores.reduce((sum, s) => sum + s, 0) / userScores.length)
    : null;
  const latestUserScore = latest.userScore ?? null;

  const priorTokens = prior.map((g) => g.metrics.tokens).filter((t) => t > 0);
  const priorTokenAvg = priorTokens.length
    ? priorTokens.reduce((sum, t) => sum + t, 0) / priorTokens.length
    : null;
  const tokenTrendPct =
    priorTokenAvg !== null && priorTokenAvg > 0
      ? round1(((latest.metrics.tokens - priorTokenAvg) / priorTokenAvg) * 100)
      : null;

  const byModel = summarizeByModel(sorted);
  const modelChanged = detectModelChange(prior.at(-1), latest);

  const alerts: string[] = [];
  if (scoreDelta !== null && scoreDelta <= SCORE_REGRESSION_PTS) {
    alerts.push(`score dropped ${Math.abs(scoreDelta)} pts`);
  }
  if (tokenTrendPct !== null && tokenTrendPct >= TOKEN_SPIKE_PCT) {
    alerts.push(`token usage rose ${tokenTrendPct}%`);
  }
  if (prior.length && prior.at(-1)!.metrics.failed === 0 && latest.metrics.failed > 0) {
    alerts.push(`${latest.metrics.failed} failed step(s) after a clean run`);
  }
  if (alerts.length && modelChanged) alerts.push(modelChanged);

  return {
    workflow: latest.workflow,
    count: sorted.length,
    latestScore: latest.overallScore,
    rollingAvgScore: avgScore,
    scoreDelta,
    avgUserScore,
    latestUserScore,
    tokenTrendPct,
    byModel,
    ...(modelChanged ? { modelChanged } : {}),
    ...(comparison ? { comparison } : {}),
    ...(alerts.length ? { regressionAlert: alerts.join("; ") } : {}),
  };
}
