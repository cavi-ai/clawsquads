// Share charts for the Records view: how tasks ended, where tokens ran, and a member before and after a change.
import { formatDuration } from "../../ledger/quality.js";
import type { StampSummary } from "../../ledger/report.js";
import { barRows, countWords, emptyFigure, figure, positive, segmentedBar, sharePercents, svg, tokenWords, type BarRow, type LegendEntry, type Tone } from "./frame.js";
import { esc } from "../panel/panel-html.js";

export type OutcomeCounts = { firstPass: number; sentBack: number; failed: number; open: number };

export type RoutingTokens = { local: number; cloud: number; unknown: number };

type Part = { tone: Tone; label: string; icon?: string; value: number };

function shareFigure(parts: { id: string; title: string; note: string; unit: string; head: string; shares: readonly Part[]; words: (value: number) => string }): string {
  const percents = sharePercents(parts.shares.map((share) => share.value));
  const shares = parts.shares.map((share, index) => ({ ...share, value: positive(share.value), percent: `${percents[index] ?? 0}%` }));
  const whole = shares.reduce((sum, share) => sum + share.value, 0);
  const legend: LegendEntry[] = shares
    .filter((share) => share.value > 0)
    .map((share) => ({
      tone: share.tone,
      label: share.label,
      value: `${parts.words(share.value)} · ${share.percent}`,
      ...(share.icon ? { icon: share.icon } : {}),
    }));
  return figure({
    id: parts.id,
    title: parts.title,
    note: parts.note,
    legend,
    body: segmentedBar(
      shares.map((share) => ({
        value: share.value,
        tone: share.tone,
        tip: `${share.label}: ${countWords(share.value)} ${share.value === 1 ? parts.unit.slice(0, -1) : parts.unit}, ${share.percent}`,
      })),
      parts.title,
    ),
    table: {
      head: [parts.head, parts.unit === "tokens" ? "Tokens" : "Tasks", "Share"],
      rows: [
        ...shares.map((share) => [share.label, countWords(share.value), share.percent]),
        ["Total", countWords(whole), whole > 0 ? "100%" : "0%"],
      ],
    },
  });
}

/** Finished tasks by how they ended: never sent back, sent back, or failed. */
export function outcomesChart(counts: OutcomeCounts, period: string): string {
  const finished = counts.firstPass + counts.sentBack + counts.failed;
  if (!finished) return emptyFigure("outcomes", "How tasks ended", `No task finished ${period}.`);
  const open = counts.open ? ` ${counts.open} still open ${counts.open === 1 ? "is" : "are"} not counted.` : "";
  return shareFigure({
    id: "outcomes",
    title: `${counts.firstPass} of ${finished} finished tasks were never sent back`,
    note: `How tasks ended, ${period}.${open}`,
    unit: "tasks",
    head: "Outcome",
    words: countWords,
    shares: [
      { tone: "good", label: "First pass", icon: "✓", value: counts.firstPass },
      { tone: "warn", label: "Sent back", icon: "↩", value: counts.sentBack },
      { tone: "crit", label: "Failed", icon: "✕", value: counts.failed },
    ],
  });
}

/** Tokens by where the model ran. */
export function routingChart(tokens: RoutingTokens, period: string): string {
  const whole = tokens.local + tokens.cloud + tokens.unknown;
  if (!whole) return emptyFigure("routing", "Local and cloud models", `No tokens are recorded ${period}.`);
  return shareFigure({
    id: "routing",
    title: `${sharePercents([tokens.local, tokens.cloud, tokens.unknown])[0] ?? 0}% of tokens ran on local models`,
    note: `Tokens by where the model ran, ${period}.`,
    unit: "tokens",
    head: "Model",
    words: tokenWords,
    shares: [
      { tone: "s3", label: "Local", value: tokens.local },
      { tone: "s7", label: "Cloud", value: tokens.cloud },
      { tone: "rest", label: "Model not recorded", value: tokens.unknown },
    ],
  });
}

function changeTitle(name: string, before: StampSummary, after: StampSummary, since: string): string {
  if (!(before.tokensPerRun > 0)) return `${name} before and after ${since}`;
  const change = Math.round((100 * (after.tokensPerRun - before.tokensPerRun)) / before.tokensPerRun);
  if (change === 0) return `${name} uses the same tokens a task since ${since}`;
  return `${name} uses ${Math.abs(change)}% ${change < 0 ? "fewer" : "more"} tokens a task since ${since}`;
}

type SideNames = { before: string; after: string; beforeRow: string; afterRow: string; since: string };

/** What each side is called, in full and as a bar's label: the squad's versions when they differ, its manifest revisions when only those do. */
function sideNames(before: StampSummary, after: StampSummary, day: string): SideNames {
  const from = before.squad;
  const to = after.squad;
  if (from && to && from.version !== to.version) {
    return { before: `Version ${from.version}`, after: `Version ${to.version}`, beforeRow: `v${from.version}`, afterRow: `v${to.version}`, since: `version ${to.version}` };
  }
  if (from && to && from.rev !== to.rev) {
    return { before: `Revision ${from.rev}`, after: `Revision ${to.rev}`, beforeRow: `Rev ${from.rev}`, afterRow: `Rev ${to.rev}`, since: `revision ${to.rev}` };
  }
  return { before: "Before", after: "After", beforeRow: "Before", afterRow: "After", since: `the ${day} change` };
}

/** One member before and after a change to its skills or its squad, side by side: runs finished, tokens a task and typical time, each on its own scale. */
export function versionCompareChart(name: string, before: StampSummary, after: StampSummary, dayOf: (at: number) => string): string {
  const side = sideNames(before, after, dayOf(after.at));
  const beforeLabel = `${side.beforeRow} · ${dayOf(before.at)}`;
  const afterLabel = `${side.afterRow} · ${dayOf(after.at)}`;
  const metrics = [
    { name: "Runs finished", before: before.successRate, after: after.successRate, words: (value: number) => `${Math.round(value)}%` },
    { name: "Tokens a task", before: before.tokensPerRun, after: after.tokensPerRun, words: (value: number) => tokenWords(value) },
    { name: "Typical time", before: before.medianDurationMs, after: after.medianDurationMs, words: (value: number) => formatDuration(value) },
  ];
  let marks = "";
  let y = 0;
  for (const metric of metrics) {
    marks += `<text class="viz-head" x="0" y="${y + 10}">${esc(metric.name)}</text>`;
    const rows: BarRow[] = [
      { label: beforeLabel, segments: [{ value: metric.before, tone: "rest", tip: `${metric.name}, before: ${metric.words(metric.before)}` }], valueLabel: metric.words(metric.before), tip: `${metric.name}, before: ${metric.words(metric.before)}` },
      { label: afterLabel, segments: [{ value: metric.after, tone: "s1", tip: `${metric.name}, after: ${metric.words(metric.after)}` }], valueLabel: metric.words(metric.after), tip: `${metric.name}, after: ${metric.words(metric.after)}` },
    ];
    const drawn = barRows(rows, Math.max(metric.before, metric.after), y + 18);
    marks += drawn.marks;
    y += 18 + drawn.height + 10;
  }
  const title = changeTitle(name, before, after, side.since);
  return figure({
    id: "versions",
    title,
    note: `${before.runs} ${before.runs === 1 ? "run" : "runs"} before, ${after.runs} after.`,
    legend: [
      { tone: "rest", label: side.before },
      { tone: "s1", label: side.after },
    ],
    body: svg(y, title, marks),
    table: { head: ["Measure", side.before, side.after], rows: metrics.map((metric) => [metric.name, metric.words(metric.before), metric.words(metric.after)]) },
  });
}
