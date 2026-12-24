// Token charts for the Records view: who used them, when, and where one workflow run spent them.
import { formatDuration, type MemberUsage, type ModelUsage, type WorkflowRunRecord } from "../../ledger/quality.js";
import {
  CHART_WIDTH,
  barRows,
  barUp,
  countWords,
  emptyFigure,
  figure,
  niceMax,
  positive,
  svg,
  tokenWords,
  type BarRow,
  type BarSegment,
  type LegendEntry,
} from "./frame.js";
import { esc } from "../panel/panel-html.js";

/** short is the name beside the bar when the full label is too long to tell rows apart there. */
export type TokenRow = { label: string; short?: string; tokens: number; inputTokens: number; outputTokens: number };

export type DayTokens = { label: string; tokens: number; tasks: number };

/** A row's bar parts, which never add up to more than the row's tokens. */
function splitOf(row: TokenRow): { input: number; output: number; rest: number } {
  const tokens = positive(row.tokens);
  const input = Math.min(positive(row.inputTokens), tokens);
  const output = Math.min(positive(row.outputTokens), tokens - input);
  return { input, output, rest: tokens - input - output };
}

function tokenSegments(row: TokenRow): BarSegment[] {
  const split = splitOf(row);
  return [
    { value: split.input, tone: "s1", tip: `${row.label}: ${countWords(split.input)} input tokens` },
    { value: split.output, tone: "s2", tip: `${row.label}: ${countWords(split.output)} output tokens` },
    { value: split.rest, tone: "rest", tip: `${row.label}: ${countWords(split.rest)} tokens with no input and output split` },
  ];
}

function tokenLegend(rows: readonly TokenRow[]): LegendEntry[] {
  return [
    { tone: "s1", label: "Input" },
    { tone: "s2", label: "Output" },
    ...(rows.some((row) => splitOf(row).rest > 0) ? [{ tone: "rest" as const, label: "Not split" }] : []),
  ];
}

/** Rows of input and output tokens stacked on one scale, in the order given. */
function tokenRowsFigure(parts: { id: string; title: string; note?: string; head: string; rows: readonly TokenRow[] }): string {
  const max = Math.max(...parts.rows.map((row) => positive(row.tokens)));
  const bars: BarRow[] = parts.rows.map((row) => ({
    label: row.short ?? row.label,
    segments: tokenSegments(row),
    valueLabel: tokenWords(row.tokens),
    tip: `${row.label}: ${countWords(row.tokens)} tokens`,
  }));
  const { marks, height } = barRows(bars, max);
  const total = parts.rows.reduce((sum, row) => sum + row.tokens, 0);
  return figure({
    id: parts.id,
    title: parts.title,
    ...(parts.note ? { note: parts.note } : {}),
    legend: tokenLegend(parts.rows),
    body: svg(height, parts.title, marks),
    table: {
      head: [parts.head, "Input", "Output", "Total"],
      rows: [
        ...parts.rows.map((row) => [row.label, countWords(row.inputTokens), countWords(row.outputTokens), countWords(row.tokens)]),
        ["Total", countWords(parts.rows.reduce((sum, row) => sum + row.inputTokens, 0)), countWords(parts.rows.reduce((sum, row) => sum + row.outputTokens, 0)), countWords(total)],
      ],
    },
  });
}

function leaderTitle(rows: readonly TokenRow[], what: string): string {
  const total = rows.reduce((sum, row) => sum + row.tokens, 0);
  const top = rows.reduce((best, row) => (row.tokens > best.tokens ? row : best), rows[0]!);
  return rows.length === 1
    ? `${top.label} ${what} ${tokenWords(total)} tokens`
    : `${top.label} ${what} the most tokens: ${tokenWords(top.tokens)} of ${tokenWords(total)}`;
}

/** Tokens by member, input and output stacked, the largest first. */
export function tokensByMemberChart(members: readonly MemberUsage[], nameOf: (member: string) => string, period: string): string {
  const rows = members
    .filter((member) => member.tokens > 0)
    .map((member) => ({ label: nameOf(member.member), tokens: member.tokens, inputTokens: member.inputTokens, outputTokens: member.outputTokens }))
    .sort((a, b) => b.tokens - a.tokens || (a.label < b.label ? -1 : 1));
  if (!rows.length) return emptyFigure("tokens-by-member", "Tokens by member", `No tokens are recorded ${period}.`);
  return tokenRowsFigure({ id: "tokens-by-member", title: leaderTitle(rows, "used"), note: `Tokens by member, ${period}.`, head: "Member", rows });
}

/** One task's tokens by model, the largest first. */
export function tokensByModelChart(models: readonly ModelUsage[], scope = "for this task"): string {
  const rows = models
    .filter((usage) => usage.tokens > 0)
    .map((usage) => ({ label: usage.model, short: usage.model.slice(usage.model.lastIndexOf("/") + 1), tokens: usage.tokens, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens }))
    .sort((a, b) => b.tokens - a.tokens || (a.label < b.label ? -1 : 1));
  if (!rows.length) return emptyFigure("tokens-by-model", "Tokens by model", `No tokens are recorded ${scope}.`);
  return tokenRowsFigure({ id: "tokens-by-model", title: leaderTitle(rows, "took"), note: `Tokens by model ${scope}.`, head: "Model", rows });
}

/** Tokens a day as columns, the oldest day first; only the busiest day carries its number. */
export function tokensByDayChart(days: readonly DayTokens[]): string {
  const peak = days.reduce((best, day) => (day.tokens > best.tokens ? day : best), days[0] ?? { label: "", tokens: 0, tasks: 0 });
  if (!(peak.tokens > 0)) return emptyFigure("tokens-by-day", "Tokens a day", `No tokens are recorded in the last ${days.length} days.`);
  const left = 44;
  const top = 22;
  const plotHeight = 140;
  const base = top + plotHeight;
  const slot = (CHART_WIDTH - left - 8) / days.length;
  const width = Math.min(24, slot - 6);
  const max = niceMax(peak.tokens);
  let marks = "";
  for (const fraction of [0, 0.5, 1]) {
    const y = base - plotHeight * fraction;
    marks += `<line class="${fraction ? "viz-grid" : "viz-axis"}" x1="${left}" y1="${y}" x2="${CHART_WIDTH - 8}" y2="${y}"/>`;
    marks += `<text class="viz-tick" x="${left - 6}" y="${y}" text-anchor="end" dominant-baseline="central">${esc(tokenWords(max * fraction))}</text>`;
  }
  days.forEach((day, index) => {
    const x = left + index * slot + (slot - width) / 2;
    const tip = `${day.label}: ${countWords(day.tokens)} tokens in ${day.tasks} ${day.tasks === 1 ? "task" : "tasks"}`;
    marks += `<rect class="viz-hit" x="${left + index * slot}" y="${top}" width="${slot}" height="${plotHeight + 20}" data-tip="${esc(tip)}"/>`;
    if (day.tokens > 0) {
      const height = Math.max((day.tokens / max) * plotHeight, 2);
      marks += `<path class="viz-mark viz-s1" d="${barUp(x, base, width, height)}" data-tip="${esc(tip)}"/>`;
      if (day === peak) {
        marks += `<text class="viz-value" x="${x + width / 2}" y="${base - height - 8}" text-anchor="middle">${esc(tokenWords(day.tokens))}</text>`;
      }
    }
    const month = day.label.split(" ")[0] ?? "";
    const previous = index ? (days[index - 1]!.label.split(" ")[0] ?? "") : "";
    const text = month !== previous ? day.label : (day.label.split(" ")[1] ?? day.label);
    marks += `<text class="viz-tick" x="${x + width / 2}" y="${base + 14}" text-anchor="middle">${esc(text)}</text>`;
  });
  const total = days.reduce((sum, day) => sum + day.tokens, 0);
  return figure({
    id: "tokens-by-day",
    title: `Busiest day: ${peak.label} with ${tokenWords(peak.tokens)} tokens`,
    note: `Tokens a day over the last ${days.length} days, ${tokenWords(total)} in all.`,
    body: svg(base + 22, `Tokens a day over the last ${days.length} days`, marks),
    table: {
      head: ["Day", "Tasks", "Tokens"],
      rows: [
        ...days.map((day) => [day.label, countWords(day.tasks), countWords(day.tokens)]),
        ["Total", countWords(days.reduce((sum, day) => sum + day.tasks, 0)), countWords(total)],
      ],
    },
  });
}

/** One workflow run in step order: a tokens chart and a time chart, each on its own scale. */
export function workflowRunCharts(record: WorkflowRunRecord): string {
  const name = `${record.workflow} run ${record.run}`;
  if (!record.steps.length) return emptyFigure("run-tokens", `${name}: tokens by step`, "No step of this run has a recorded task.");
  const pending = record.pendingSteps.length ? ` Not recorded yet: ${record.pendingSteps.join(", ")}.` : "";
  const tokenRows: TokenRow[] = record.steps.map((task) => ({
    label: task.link?.step ?? task.cardId,
    tokens: task.tokens,
    inputTokens: task.inputTokens,
    outputTokens: task.outputTokens,
  }));
  const tokens = record.totals.tokens > 0
    ? tokenRowsFigure({ id: "run-tokens", title: `${name}: ${leaderTitle(tokenRows, "used")}`, note: `Tokens by step, in step order.${pending}`, head: "Step", rows: tokenRows })
    : emptyFigure("run-tokens", `${name}: tokens by step`, "No tokens are recorded for this run.");
  const timed = record.steps.map((task) => ({ label: task.link?.step ?? task.cardId, ms: task.durationMs ?? 0 }));
  const longest = timed.reduce((best, row) => (row.ms > best.ms ? row : best), timed[0]!);
  if (!(longest.ms > 0)) return tokens + emptyFigure("run-time", `${name}: time by step`, "No step of this run has a recorded time.");
  const bars: BarRow[] = timed.map((row) => ({
    label: row.label,
    segments: [{ value: row.ms, tone: "s1", tip: `${row.label}: ${formatDuration(row.ms)}` }],
    valueLabel: row.ms > 0 ? formatDuration(row.ms) : "n/a",
    tip: `${row.label}: ${row.ms > 0 ? formatDuration(row.ms) : "no time recorded"}`,
  }));
  const { marks, height } = barRows(bars, longest.ms);
  const time = figure({
    id: "run-time",
    title: `${name}: ${longest.label} took the longest, ${formatDuration(longest.ms)} of ${formatDuration(record.totals.durationMs)}`,
    note: "Time by step, in step order.",
    body: svg(height, `Time by step of ${name}`, marks),
    table: {
      head: ["Step", "Time"],
      rows: [...timed.map((row) => [row.label, row.ms > 0 ? formatDuration(row.ms) : "n/a"]), ["Total", formatDuration(record.totals.durationMs)]],
    },
  });
  return tokens + time;
}
