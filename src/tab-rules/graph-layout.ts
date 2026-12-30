// Graph text fitting, and the layout of one workflow's step graph: one column per wave, left to
// right, each column's steps stacked at one width and centred on the tallest column. The waves come
// from computeWaves, which refuses a cyclic workflow, so one never reaches the layout. A node grows
// with its content up to a cap, and a title that still does not fit wraps onto a second line.
import type { SquadWorkflow } from "../manifest/squad-manifest.js";

export type WorkflowGraphNode = {
  id: string;
  runner: string;
  /** The step's title, pre-wrapped to fit `w` at the title font size — one entry unless even the
   * widest box could not fit it on one line, in which case there are exactly two. */
  titleLines: string[];
  /** The runner's label, pre-fit to the room the runner row leaves it. */
  runnerLabel: string;
  x: number;
  y: number;
  w: number;
  h: number;
};
export type WorkflowGraphEdge = { from: string; to: string; d: string };
/** `vertical` marks a layout stacked top to bottom because the width it was given could not hold one column per wave. */
export type WorkflowGraph = { width: number; height: number; nodes: WorkflowGraphNode[]; edges: WorkflowGraphEdge[]; vertical?: true };

/** Average visible width of one character in the `--font-display` stack at `fontSizePx`: bold,
 * uppercase, 0.06em letter-spacing — wider than a typical lowercase estimate, so 0.7em keeps the
 * cap conservative under both the shipped monospace and the proportional sans a skin can set. */
const CHAR_WIDTH_EM = 0.7;
/** Left text inset plus a matching right margin inside the box. */
const ROW_INSET_PX = 24;

const WORKFLOW_NODE_W_MIN = 168;
const WORKFLOW_NODE_W_MAX = 340;
const WORKFLOW_WIDTH_STEP = 6;
const WORKFLOW_GAP_X = 40;
const WORKFLOW_GAP_Y = 16;
const WORKFLOW_PAD = 16;
const WORKFLOW_TITLE_FONT = 14;
export const WORKFLOW_RUNNER_FONT = 12;
const WORKFLOW_TITLE_LINE_H = 18;
const WORKFLOW_RUNNER_LINE_H = 24;
/** The runner row also holds the runner's face and the step's state: their width, and that width in title characters. */
const WORKFLOW_RUNNER_ROW_PX = 90;
const WORKFLOW_RUNNER_ROW_CHARS = 9;
const WORKFLOW_HEADER_PAD = 14;
const WORKFLOW_FOOTER_PAD = 10;

/** How many characters of `fontSizePx` text fit inside a `boxWidthPx`-wide node box, after the
 * inset on both sides. Never less than 1, so a pathologically narrow box still gets a character. */
export function maxRowChars(boxWidthPx: number, fontSizePx: number): number {
  const charWidth = fontSizePx * CHAR_WIDTH_EM;
  return Math.max(1, Math.floor((boxWidthPx - ROW_INSET_PX) / charWidth));
}

/** Truncates `text` to at most `maxChars`, replacing its last character with a single-character
 * ellipsis when it would otherwise overflow — never returns a string longer than `maxChars`. */
export function fitRow(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= 1) return text.slice(0, Math.max(0, maxChars));
  return text.slice(0, maxChars - 1) + "…";
}

/** The narrowest width between the node minimum and maximum that fits `chars` characters at `fontSizePx`. */
function workflowWidthForChars(chars: number, fontSizePx: number): number {
  let width = WORKFLOW_NODE_W_MIN;
  while (width < WORKFLOW_NODE_W_MAX && maxRowChars(width, fontSizePx) < chars) {
    width += WORKFLOW_WIDTH_STEP;
  }
  return Math.min(width, WORKFLOW_NODE_W_MAX);
}

/** `title` on one line when it fits `boxWidthPx`; otherwise wrapped onto exactly two lines (a
 * word boundary preferred for the split, an ellipsis on the second line only if the remainder
 * still does not fit) rather than truncated to one. */
function workflowFitTitleLines(title: string, boxWidthPx: number, fontSizePx: number): string[] {
  const cap = maxRowChars(boxWidthPx, fontSizePx);
  if (title.length <= cap) return [title];
  let first = title.slice(0, cap);
  const splitAt = first.lastIndexOf(" ");
  if (splitAt > cap * 0.4) first = title.slice(0, splitAt);
  let rest = title.slice(first.length);
  while (rest.charAt(0) === " ") rest = rest.slice(1);
  return [first, fitRow(rest, cap)];
}

/**
 * Lays `workflow`'s steps out over the wave layering `waves` gives. `labelOf` names a runner; without
 * it a runner is labelled by its id. A wave id with no matching step, or a step absent from every
 * wave, is skipped rather than crashing. `available` is the width the graph has to fit: columns narrow
 * to it, and below a readable column width the waves stack top to bottom instead.
 */
export function workflowLayoutGraph(
  workflow: SquadWorkflow,
  waves: string[][],
  labelOf?: (runnerId: string) => string,
  available?: number,
): WorkflowGraph {
  if (!waves.length) {
    return { width: WORKFLOW_NODE_W_MIN + WORKFLOW_PAD * 2, height: WORKFLOW_PAD * 2, nodes: [], edges: [] };
  }
  const nodes: WorkflowGraphNode[] = [];
  const columns: { nodes: WorkflowGraphNode[]; height: number }[] = [];
  const gap = available ? 26 : WORKFLOW_GAP_X;
  let limit = available ? Math.floor((available - WORKFLOW_PAD * 2 + gap) / waves.length) - gap : WORKFLOW_NODE_W_MAX;
  const vertical = limit < 190;
  let nodesPerRow = 1;
  if (vertical && available) {
    const widest = Math.max(...waves.map((wave) => wave.length));
    const room = available - WORKFLOW_PAD * 2;
    nodesPerRow = Math.max(1, Math.min(widest, Math.floor((room + gap) / (WORKFLOW_NODE_W_MIN + gap))));
    limit = Math.floor((room + gap) / nodesPerRow) - gap;
  }
  limit = Math.max(WORKFLOW_NODE_W_MIN, Math.min(WORKFLOW_NODE_W_MAX, limit));
  let x = WORKFLOW_PAD;
  let tallest = 0;

  for (const wave of waves) {
    let y = WORKFLOW_PAD;
    let colWidth = 0;
    const colNodes: WorkflowGraphNode[] = [];
    for (const id of wave) {
      const step = workflow.steps.find((candidate) => candidate.id === id);
      if (!step) continue;
      const runnerLabel = labelOf ? labelOf(step.runner) : step.runner;
      const w = Math.min(workflowWidthForChars(Math.max(step.title.length, runnerLabel.length + WORKFLOW_RUNNER_ROW_CHARS), WORKFLOW_TITLE_FONT), limit);
      const titleLines = workflowFitTitleLines(step.title, w, WORKFLOW_TITLE_FONT);
      const fittedRunner = fitRow(runnerLabel, maxRowChars(w - WORKFLOW_RUNNER_ROW_PX, WORKFLOW_RUNNER_FONT));
      const h = WORKFLOW_HEADER_PAD + titleLines.length * WORKFLOW_TITLE_LINE_H + WORKFLOW_RUNNER_LINE_H + WORKFLOW_FOOTER_PAD;
      colNodes.push({ id: step.id, runner: step.runner, titleLines, runnerLabel: fittedRunner, x, y, w, h });
      y += h + WORKFLOW_GAP_Y;
      if (w > colWidth) colWidth = w;
    }
    if (colNodes.length) {
      for (const node of colNodes) node.w = colWidth;
      const colHeight = y - WORKFLOW_GAP_Y + WORKFLOW_PAD;
      if (colHeight > tallest) tallest = colHeight;
      columns.push({ nodes: colNodes, height: colHeight });
      x += colWidth + gap;
    }
  }
  for (const column of columns) {
    const shift = Math.round((tallest - column.height) / 2);
    for (const node of column.nodes) {
      node.y += shift;
      nodes.push(node);
    }
  }

  let width = Math.max(x - gap + WORKFLOW_PAD, WORKFLOW_NODE_W_MIN + WORKFLOW_PAD * 2);
  let height = Math.max(tallest, WORKFLOW_PAD * 2);
  if (vertical) {
    width = nodesPerRow * (limit + gap) - gap + WORKFLOW_PAD * 2;
    let top = WORKFLOW_PAD;
    for (const column of columns) {
      for (let start = 0; start < column.nodes.length; start += nodesPerRow) {
        const row = column.nodes.slice(start, start + nodesPerRow);
        const rowHeight = Math.max(...row.map((node) => node.h));
        const left = (width - row.length * (limit + gap) + gap) / 2;
        row.forEach((node, index) => {
          node.x = left + index * (limit + gap);
          node.y = top;
          node.h = rowHeight;
          node.w = limit;
        });
        top += rowHeight + gap;
      }
    }
    height = top - gap + WORKFLOW_PAD;
  }

  const nodeById = new Map(nodes.map((node) => [node.id, node] as const));
  const edges: WorkflowGraphEdge[] = [];
  let bypass = 0;
  for (const step of workflow.steps) {
    const to = nodeById.get(step.id);
    if (!to) continue;
    for (const need of step.needs ?? []) {
      const from = nodeById.get(need);
      if (!from) continue;
      let fx = from.x + from.w;
      let fy = from.y + from.h / 2;
      let tx = to.x;
      let ty = to.y + to.h / 2;
      const midX = Math.round((fx + tx) / 2);
      let path = "M" + fx + " " + fy + " C" + midX + " " + fy + " " + midX + " " + ty + " " + tx + " " + ty;
      if (vertical) {
        fx = from.x + from.w / 2;
        fy = from.y + from.h;
        tx = to.x + to.w / 2;
        ty = to.y;
        const midY = (fy + ty) / 2;
        path = "M" + fx + " " + fy + " C" + fx + " " + midY + " " + tx + " " + midY + " " + tx + " " + ty;
      }
      // Long dependencies go around intervening steps, including an approval before delivery.
      if (available && (vertical ? ty - fy : tx - fx) > gap) {
        const near = bypass++ % 2 === 0;
        const rail = near ? 6 : (vertical ? width : height) - 6;
        path = vertical
          ? "M" + (from.x + (near ? 0 : from.w)) + " " + (from.y + from.h / 2) + " H" + rail + " V" + (to.y + to.h / 2) + " H" + (to.x + (near ? 0 : to.w))
          : "M" + (from.x + from.w / 2) + " " + (from.y + (near ? 0 : from.h)) + " V" + rail + " H" + (to.x + to.w / 2) + " V" + (to.y + (near ? 0 : to.h));
      }
      edges.push({ from: need, to: step.id, d: path });
    }
  }
  return { width, height, nodes, edges, ...(vertical ? { vertical: true as const } : {}) };
}

export const GRAPH_LAYOUT_RULES = {
  constants: {
    CHAR_WIDTH_EM, ROW_INSET_PX,
    WORKFLOW_NODE_W_MIN, WORKFLOW_NODE_W_MAX, WORKFLOW_WIDTH_STEP, WORKFLOW_GAP_X, WORKFLOW_GAP_Y, WORKFLOW_PAD,
    WORKFLOW_TITLE_FONT, WORKFLOW_RUNNER_FONT, WORKFLOW_TITLE_LINE_H, WORKFLOW_RUNNER_LINE_H,
    WORKFLOW_RUNNER_ROW_PX, WORKFLOW_RUNNER_ROW_CHARS, WORKFLOW_HEADER_PAD, WORKFLOW_FOOTER_PAD,
  },
  functions: [maxRowChars, fitRow, workflowWidthForChars, workflowFitTitleLines, workflowLayoutGraph],
};
