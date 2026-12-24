// Shared pieces of the Records charts: number words, bar shapes, and the figure with its legend and table.
import { esc } from "../panel/panel-html.js";
import { clipText as clipLabel } from "../../values.js";

export const CHART_WIDTH = 720;

/** s1, s2, s3 and s7 are series colours; good, warn and crit are states; rest is what has no series. */
export type Tone = "s1" | "s2" | "s3" | "s7" | "good" | "warn" | "crit" | "rest";

export type LegendEntry = { tone: Tone; label: string; value?: string; icon?: string };

/** The first column names the row; every other column is a number. */
export type ChartTable = { head: string[]; rows: string[][] };

export type BarSegment = { value: number; tone: Tone; tip: string };

export type BarRow = { label: string; segments: BarSegment[]; valueLabel: string; tip: string };

const LABEL_WIDTH = 150;
const VALUE_WIDTH = 90;
const ROW_HEIGHT = 28;
const BAR_HEIGHT = 16;
const SEGMENT_GAP = 2;
const MIN_MARK = 3;

const point = (value: number): string => String(Math.round(value * 10) / 10);

export function tokenWords(value: number): string {
  if (value >= 999_500) return `${(value / 1e6).toFixed(1)}M`;
  if (value >= 1000) return `${Math.round(value / 1000)}K`;
  return String(Math.round(value));
}

export const countWords = (value: number): string => Math.round(value).toLocaleString("en-US");

/** A recorded amount as drawn: zero for anything that is not a positive number. */
export const positive = (value: number): number => (Number.isFinite(value) && value > 0 ? value : 0);

/** Whole percents of the parts that add up to 100: the largest remainders take the points rounding left over. */
export function sharePercents(values: readonly number[]): number[] {
  const parts = values.map(positive);
  const whole = parts.reduce((sum, part) => sum + part, 0);
  if (!(whole > 0)) return parts.map(() => 0);
  const exact = parts.map((part) => (100 * part) / whole);
  const percents = exact.map(Math.floor);
  const order = exact.map((value, index) => ({ index, rest: value - Math.floor(value) })).sort((a, b) => b.rest - a.rest || a.index - b.index);
  let left = 100 - percents.reduce((sum, percent) => sum + percent, 0);
  for (const { index } of order) {
    if (left <= 0) break;
    percents[index] = (percents[index] ?? 0) + 1;
    left -= 1;
  }
  return percents;
}

export { clipLabel };

/** The smallest of 1, 2, 2.5, 5 or 10 times a power of ten that is not below the value. */
export function niceMax(value: number): number {
  if (!(value > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5]) {
    if (value <= step * power) return step * power;
  }
  return 10 * power;
}

/** A bar growing right from x: the left end square on the baseline, the right end rounded. */
export function barRight(x: number, y: number, width: number, height: number, radius = 4): string {
  const r = Math.min(radius, width, height / 2);
  const right = x + width;
  return `M${point(x)} ${point(y)}H${point(right - r)}Q${point(right)} ${point(y)} ${point(right)} ${point(y + r)}V${point(y + height - r)}Q${point(right)} ${point(y + height)} ${point(right - r)} ${point(y + height)}H${point(x)}Z`;
}

/** A column growing up from its base: the base square on the baseline, the top rounded. */
export function barUp(x: number, base: number, width: number, height: number, radius = 4): string {
  const r = Math.min(radius, height, width / 2);
  const top = base - height;
  return `M${point(x)} ${point(base)}V${point(top + r)}Q${point(x)} ${point(top)} ${point(x + r)} ${point(top)}H${point(x + width - r)}Q${point(x + width)} ${point(top)} ${point(x + width)} ${point(top + r)}V${point(base)}Z`;
}

export function svg(height: number, label: string, inner: string): string {
  return `<svg class="viz-svg" viewBox="0 0 ${CHART_WIDTH} ${point(height)}" role="img" aria-label="${esc(label)}">${inner}</svg>`;
}

/** Drawn widths of one row's segments: each at least MIN_MARK, and with their gaps never past the plot. */
function segmentWidths(values: readonly number[], scale: number, plot: number): number[] {
  const sum = values.reduce((total, value) => total + value, 0);
  const gaps = SEGMENT_GAP * (values.length - 1);
  const least = MIN_MARK * values.length;
  const bar = Math.min(plot, Math.max(sum * scale, least + gaps));
  const spare = Math.max(bar - gaps - least, 0);
  return values.map((value) => Math.floor((MIN_MARK + (spare * value) / sum) * 10) / 10);
}

/** Horizontal bars on one scale from zero to max, one row per entry, starting at top. */
export function barRows(rows: readonly BarRow[], max: number, top = 0): { marks: string; height: number } {
  const plot = CHART_WIDTH - LABEL_WIDTH - VALUE_WIDTH;
  const scale = positive(max) > 0 ? plot / max : 0;
  const height = rows.length * ROW_HEIGHT;
  let marks = "";
  rows.forEach((row, index) => {
    const rowTop = top + index * ROW_HEIGHT;
    const y = rowTop + (ROW_HEIGHT - BAR_HEIGHT) / 2;
    const middle = point(y + BAR_HEIGHT / 2);
    marks += `<rect class="viz-hit" x="0" y="${point(rowTop)}" width="${CHART_WIDTH}" height="${ROW_HEIGHT}" data-tip="${esc(row.tip)}"/>`;
    marks += `<text class="viz-label" x="${LABEL_WIDTH - 8}" y="${middle}" text-anchor="end" dominant-baseline="central">${esc(clipLabel(row.label, 20))}</text>`;
    const filled = row.segments.filter((segment) => positive(segment.value) > 0);
    const widths = segmentWidths(filled.map((segment) => segment.value), scale, plot);
    let x = LABEL_WIDTH;
    let end = LABEL_WIDTH;
    filled.forEach((segment, position) => {
      const width = widths[position] ?? MIN_MARK;
      if (position === filled.length - 1) {
        marks += `<path class="viz-mark viz-${segment.tone}" d="${barRight(x, y, width, BAR_HEIGHT)}" data-tip="${esc(segment.tip)}"/>`;
      } else {
        marks += `<rect class="viz-mark viz-${segment.tone}" x="${point(x)}" y="${point(y)}" width="${point(width)}" height="${BAR_HEIGHT}" data-tip="${esc(segment.tip)}"/>`;
      }
      end = x + width;
      x = end + SEGMENT_GAP;
    });
    marks += `<text class="viz-value" x="${point(end + 8)}" y="${middle}" dominant-baseline="central">${esc(row.valueLabel)}</text>`;
  });
  marks += `<line class="viz-axis" x1="${LABEL_WIDTH}" y1="${point(top)}" x2="${LABEL_WIDTH}" y2="${point(top + height)}"/>`;
  return { marks, height };
}

/** One whole as a tall bar cut into its parts, widest share first as given. */
export function segmentedBar(parts: readonly BarSegment[], label: string): string {
  const filled = parts.filter((part) => positive(part.value) > 0);
  const segments = filled
    .map((part) => `<i class="viz-mark viz-${part.tone}" style="flex-grow:${point(part.value)}" data-tip="${esc(part.tip)}"></i>`)
    .join("");
  return `<div class="viz-seg" role="img" aria-label="${esc(label)}">${segments}</div>`;
}

export function tableMarkup(table: ChartTable): string {
  const head = table.head.map((cell, column) => `<th scope="col"${column ? ' class="num"' : ""}>${esc(cell)}</th>`).join("");
  const rows = table.rows
    .map((row) => `<tr>${row.map((cell, column) => (column ? `<td class="num">${esc(cell)}</td>` : `<th scope="row">${esc(cell)}</th>`)).join("")}</tr>`)
    .join("");
  return `<table class="viz-table"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`;
}

export function figure(parts: { id: string; title: string; note?: string; legend?: readonly LegendEntry[]; body: string; table?: ChartTable }): string {
  const legend = parts.legend?.length
    ? `<div class="viz-legend">${parts.legend
        .map(
          (entry) =>
            `<span class="viz-key"><i class="viz-sw viz-${entry.tone}">${entry.icon ? esc(entry.icon) : ""}</i>${esc(entry.label)}${entry.value ? `<b>${esc(entry.value)}</b>` : ""}</span>`,
        )
        .join("")}</div>`
    : "";
  const table = parts.table
    ? `<details class="viz-data" data-keep="viz-${esc(parts.id)}"><summary>Table</summary>${tableMarkup(parts.table)}</details>`
    : "";
  const note = parts.note ? `<span class="viz-note">${esc(parts.note)}</span>` : "";
  return `<figure class="viz" data-viz="${esc(parts.id)}"><figcaption><b class="viz-title">${esc(parts.title)}</b>${note}</figcaption>${legend}${parts.body}${table}</figure>`;
}

/** A chart with nothing to draw says so in the place the chart would take. */
export function emptyFigure(id: string, title: string, text: string): string {
  return figure({ id, title, body: `<p class="viz-empty">${esc(text)}</p>` });
}
