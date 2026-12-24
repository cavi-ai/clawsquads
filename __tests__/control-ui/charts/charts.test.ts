import { describe, expect, it } from "vitest";

import { barRight, niceMax, tokenWords } from "../../../src/control-ui/charts/frame.js";
import { outcomesChart, routingChart, versionCompareChart } from "../../../src/control-ui/charts/share-charts.js";
import { tokensByDayChart, tokensByMemberChart, tokensByModelChart, workflowRunCharts } from "../../../src/control-ui/charts/token-charts.js";
import { buildWorkflowRunRecord, type TaskRecord } from "../../../src/ledger/quality.js";
import type { StampSummary } from "../../../src/ledger/report.js";

const countOf = (html: string, needle: string): number => html.split(needle).length - 1;

/** The cells of every body row of a figure's table. */
function tableRows(html: string): string[][] {
  const body = html.slice(html.indexOf("<tbody>") + 7, html.indexOf("</tbody>"));
  return body
    .split("</tr>")
    .filter(Boolean)
    .map((row) => [...row.matchAll(/<t[hd][^>]*>([^<]*)<\/t[hd]>/g)].map((cell) => cell[1]!));
}

const number = (text: string): number => Number(text.replace(/,/g, ""));

const NAMES: Record<string, string> = { atlas: "Atlas", brick: "Brick", quill: "Quill" };
const nameOf = (member: string): string => NAMES[member] ?? member;
const PERIOD = "in the last 30 days";

const members = [
  { member: "atlas", tasks: 3, tokens: 150_000, inputTokens: 120_000, outputTokens: 30_000 },
  { member: "brick", tasks: 5, tokens: 400_000, inputTokens: 310_000, outputTokens: 90_000 },
  { member: "quill", tasks: 1, tokens: 5_000, inputTokens: 0, outputTokens: 0 },
];

describe("chart numbers and shapes", () => {
  it("rounds a scale up to 1, 2, 2.5 or 5 times a power of ten", () => {
    expect([412_000, 1000, 0, 2400, 7].map(niceMax)).toEqual([500_000, 1000, 1, 2500, 10]);
  });

  it("writes tokens in thousands and millions", () => {
    expect([950, 1500, 412_000, 999_600, 2_340_000].map(tokenWords)).toEqual(["950", "2K", "412K", "1.0M", "2.3M"]);
  });

  it("draws a bar square on the baseline and rounded at its end", () => {
    expect(barRight(150, 6, 40, 16)).toBe("M150 6H186Q190 6 190 10V18Q190 22 186 22H150Z");
  });
});

describe("tokensByMemberChart", () => {
  it("names the largest member in the title and stacks input and output, largest first", () => {
    const html = tokensByMemberChart(members, nameOf, PERIOD);
    expect(html).toContain("Brick used the most tokens: 400K of 555K");
    expect(html.indexOf(">Brick</text>")).toBeLessThan(html.indexOf(">Atlas</text>"));
    expect(html.indexOf(">Atlas</text>")).toBeLessThan(html.indexOf(">Quill</text>"));
    expect(countOf(html, 'class="viz-mark')).toBe(5);
    expect(countOf(html, 'class="viz-mark viz-s1"')).toBe(2);
    expect(countOf(html, 'class="viz-mark viz-s2"')).toBe(2);
    expect(countOf(html, 'class="viz-mark viz-rest"')).toBe(1);
    expect(html).toContain("Not split");
    expect(html).toContain('data-tip="Brick: 310,000 input tokens"');
  });

  it("keeps a stacked bar inside the plot and every part at least 3 wide", () => {
    const html = tokensByMemberChart(
      [
        { member: "brick", tasks: 1, tokens: 10_000_000, inputTokens: 9_999_999, outputTokens: 1 },
        { member: "atlas", tasks: 1, tokens: 2, inputTokens: 1, outputTokens: 1 },
      ],
      nameOf,
      PERIOD,
    );
    const first = [...html.matchAll(/<rect class="viz-mark[^>]* x="([\d.]+)"[^>]* width="([\d.]+)"/g)].map((match) => Number(match[2]));
    const last = [...html.matchAll(/<path class="viz-mark[^>]* d="M([\d.]+) [\d.]+H[\d.]+Q([\d.]+) /g)].map((match) => ({ left: Number(match[1]), right: Number(match[2]) }));
    expect(first).toHaveLength(2);
    expect(last).toHaveLength(2);
    for (const width of first) expect(width).toBeGreaterThanOrEqual(3);
    for (const part of last) {
      expect(part.right - part.left).toBeGreaterThanOrEqual(3);
      expect(part.right).toBeLessThanOrEqual(630);
    }
    expect(Math.max(...last.map((part) => part.right))).toBeGreaterThan(629);
  });

  it("carries the same numbers as a table whose rows add up to its total", () => {
    const rows = tableRows(tokensByMemberChart(members, nameOf, PERIOD));
    expect(rows).toEqual([
      ["Brick", "310,000", "90,000", "400,000"],
      ["Atlas", "120,000", "30,000", "150,000"],
      ["Quill", "0", "0", "5,000"],
      ["Total", "430,000", "120,000", "555,000"],
    ]);
    const total = rows.at(-1)!;
    for (const column of [1, 2, 3]) {
      expect(rows.slice(0, -1).reduce((sum, row) => sum + number(row[column]!), 0)).toBe(number(total[column]!));
    }
  });

  it("has no legend entry for unsplit tokens when every row is split, and one sentence for one member", () => {
    const html = tokensByMemberChart(members.slice(0, 1), nameOf, PERIOD);
    expect(html).toContain("Atlas used 150K tokens");
    expect(html).not.toContain("Not split");
  });

  it("says so when no tokens are recorded, and escapes names", () => {
    expect(tokensByMemberChart([], nameOf, PERIOD)).toContain('<p class="viz-empty">No tokens are recorded in the last 30 days.</p>');
    const html = tokensByMemberChart(members.slice(0, 1), () => "<img src=x>", PERIOD);
    expect(html).toContain("&lt;img src=x&gt;");
    expect(html).not.toContain("<img");
  });
});

describe("tokensByModelChart", () => {
  it("names the model that took the most tokens", () => {
    const html = tokensByModelChart([
      { model: "mlx/qwen-coder", runs: 1, tokens: 20_000, inputTokens: 15_000, outputTokens: 5_000 },
      { model: "anthropic/claude-opus-5-5", runs: 2, tokens: 100_000, inputTokens: 80_000, outputTokens: 20_000 },
    ]);
    expect(html).toContain("anthropic/claude-opus-5-5 took the most tokens: 100K of 120K");
    expect(countOf(html, 'class="viz-mark')).toBe(4);
    expect(html).toContain(">claude-opus-5-5</text>");
    expect(html).toContain('data-tip="anthropic/claude-opus-5-5: 100,000 tokens"');
    expect(tableRows(html)[0]![0]).toBe("anthropic/claude-opus-5-5");
  });
});

describe("tokensByDayChart", () => {
  const days = Array.from({ length: 14 }, (_, index) => ({ label: `Dec ${10 + index}`, tokens: 0, tasks: 0 }));
  days[2] = { label: "Dec 12", tokens: 120_000, tasks: 2 };
  days[9] = { label: "Dec 19", tokens: 412_000, tasks: 6 };
  days[12] = { label: "Dec 22", tokens: 90_000, tasks: 1 };

  it("draws one column per day with tokens and labels only the busiest", () => {
    const html = tokensByDayChart(days);
    expect(html).toContain("Busiest day: Dec 19 with 412K tokens");
    expect(countOf(html, 'class="viz-mark viz-s1"')).toBe(3);
    expect(countOf(html, 'class="viz-hit"')).toBe(14);
    expect(html.match(/<text class="viz-value"[^>]*>([^<]*)<\/text>/g)).toHaveLength(1);
    expect(html).toMatch(/<text class="viz-value"[^>]*>412K<\/text>/);
    expect(html).toMatch(/<text class="viz-tick"[^>]*>500K<\/text>/);
    expect(html).toMatch(/<text class="viz-tick"[^>]*>250K<\/text>/);
    expect(html).toContain('data-tip="Dec 19: 412,000 tokens in 6 tasks"');
  });

  it("names the month on the first day and where it changes", () => {
    const html = tokensByDayChart([
      { label: "Dec 30", tokens: 1000, tasks: 1 },
      { label: "Dec 31", tokens: 0, tasks: 0 },
      { label: "Jan 1", tokens: 3000, tasks: 1 },
      { label: "Jan 2", tokens: 0, tasks: 0 },
    ]);
    expect([...html.matchAll(/<text class="viz-tick" x="[^"]*" y="[^"]*" text-anchor="middle">([^<]*)<\/text>/g)].map((tick) => tick[1])).toEqual(["Dec 30", "31", "Jan 1", "2"]);
  });

  it("adds up to the total in its table, and says so when no day has tokens", () => {
    const rows = tableRows(tokensByDayChart(days));
    expect(rows).toHaveLength(15);
    expect(rows.at(-1)).toEqual(["Total", "9", "622,000"]);
    expect(tokensByDayChart(days.map((day) => ({ ...day, tokens: 0 })))).toContain("No tokens are recorded in the last 14 days.");
  });
});

describe("workflowRunCharts", () => {
  const task = (step: string, member: string, inputTokens: number, outputTokens: number, minutes: number): TaskRecord => ({
    cardId: `c-${step}`,
    squad: "crew",
    member,
    link: { workflow: "ship", run: 2, step },
    outcome: "completed",
    accepted: true,
    sentBack: 0,
    firstPass: true,
    durationMs: minutes * 60_000,
    tokens: inputTokens + outputTokens,
    inputTokens,
    outputTokens,
    byModel: [],
    cost: null,
    toolCalls: 4,
    approvals: [],
    denials: 0,
  });
  const record = buildWorkflowRunRecord({
    squad: "crew",
    workflow: "ship",
    run: 2,
    stepOrder: ["plan", "build", "review", "ship"],
    tasks: [task("review", "quill", 30_000, 6_000, 9), task("plan", "atlas", 20_000, 5_000, 4), task("build", "brick", 80_000, 16_000, 14)],
  });

  it("draws tokens and time by step as two charts in step order", () => {
    const html = workflowRunCharts(record);
    expect(countOf(html, "<figure")).toBe(2);
    expect(html).toContain("ship run 2: build used the most tokens: 96K of 157K");
    expect(html).toContain("ship run 2: build took the longest, 14m 0s of 27m 0s");
    expect(html).toContain("Not recorded yet: ship.");
    const tokens = html.slice(0, html.indexOf('data-viz="run-time"'));
    expect(tokens.indexOf(">plan</text>")).toBeLessThan(tokens.indexOf(">build</text>"));
    expect(tokens.indexOf(">build</text>")).toBeLessThan(tokens.indexOf(">review</text>"));
    expect(countOf(tokens, 'class="viz-mark')).toBe(6);
    expect(countOf(html.slice(html.indexOf('data-viz="run-time"')), 'class="viz-mark viz-s1"')).toBe(3);
  });

  it("says so for a run with no recorded step", () => {
    const empty = buildWorkflowRunRecord({ squad: "crew", workflow: "ship", run: 3, stepOrder: ["plan"], tasks: [] });
    expect(workflowRunCharts(empty)).toContain("No step of this run has a recorded task.");
  });
});

describe("outcomesChart and routingChart", () => {
  it("cuts one bar into first pass, sent back and failed, each with an icon and a label", () => {
    const html = outcomesChart({ firstPass: 18, sentBack: 4, failed: 2, open: 3 }, PERIOD);
    expect(html).toContain("18 of 24 finished tasks were never sent back");
    expect(html).toContain("3 still open are not counted.");
    expect(html).toContain('<i class="viz-mark viz-good" style="flex-grow:18"');
    expect(html).toContain('<i class="viz-mark viz-warn" style="flex-grow:4"');
    expect(html).toContain('<i class="viz-mark viz-crit" style="flex-grow:2"');
    expect(html).toContain('<i class="viz-sw viz-good">✓</i>First pass<b>18 · 75%</b>');
    expect(html).toContain('<i class="viz-sw viz-warn">↩</i>Sent back<b>4 · 17%</b>');
    expect(html).toContain('<i class="viz-sw viz-crit">✕</i>Failed<b>2 · 8%</b>');
    expect(tableRows(html)).toEqual([
      ["First pass", "18", "75%"],
      ["Sent back", "4", "17%"],
      ["Failed", "2", "8%"],
      ["Total", "24", "100%"],
    ]);
  });

  it("writes shares as whole percents that add up to 100", () => {
    const html = outcomesChart({ firstPass: 1, sentBack: 1, failed: 1, open: 0 }, PERIOD);
    expect(tableRows(html).map((row) => row[2])).toEqual(["34%", "33%", "33%", "100%"]);
    expect(html).toContain("First pass<b>1 · 34%</b>");
    expect(html).toContain('data-tip="Failed: 1 task, 33%"');
  });

  it("draws no part for an outcome that did not happen, and no bar when nothing finished", () => {
    const html = outcomesChart({ firstPass: 5, sentBack: 0, failed: 1, open: 0 }, PERIOD);
    expect(countOf(html, 'class="viz-mark')).toBe(2);
    expect(html).not.toContain("<i class=\"viz-sw viz-warn\">");
    expect(outcomesChart({ firstPass: 0, sentBack: 0, failed: 0, open: 2 }, PERIOD)).toContain("No task finished in the last 30 days.");
  });

  it("states the local share of tokens", () => {
    const html = routingChart({ local: 300_000, cloud: 100_000, unknown: 0 }, PERIOD);
    expect(html).toContain("75% of tokens ran on local models");
    expect(countOf(html, 'class="viz-mark')).toBe(2);
    expect(html).toContain('<i class="viz-sw viz-s3"></i>Local<b>300K · 75%</b>');
    expect(tableRows(html).at(-1)).toEqual(["Total", "400,000", "100%"]);
    expect(routingChart({ local: 0, cloud: 0, unknown: 0 }, PERIOD)).toContain("No tokens are recorded in the last 30 days.");
  });
});

describe("versionCompareChart", () => {
  const stamp = (at: number, runs: number, successRate: number, tokensPerRun: number, medianDurationMs: number): StampSummary => ({
    stampId: `s${at}`,
    at,
    skillsDigest: `d${at}`,
    runs,
    completed: runs,
    successRate,
    tokensPerRun,
    costPerRun: null,
    medianDurationMs,
  });
  const dayOf = (at: number): string => (at === 1 ? "Dec 12" : "Dec 20");

  it("puts before and after side by side for three measures and states the token change", () => {
    const html = versionCompareChart("Brick", stamp(1, 5, 80, 50_000, 600_000), stamp(2, 4, 100, 41_000, 480_000), dayOf);
    expect(html).toContain("Brick uses 18% fewer tokens a task since the Dec 20 change");
    expect(html).toContain("5 runs before, 4 after.");
    expect(countOf(html, 'class="viz-mark viz-rest"')).toBe(3);
    expect(countOf(html, 'class="viz-mark viz-s1"')).toBe(3);
    expect(html).toContain(">Before · Dec 12</text>");
    expect(tableRows(html)).toEqual([
      ["Runs finished", "80%", "100%"],
      ["Tokens a task", "50K", "41K"],
      ["Typical time", "10m 0s", "8m 0s"],
    ]);
  });

  it("names the squad's versions when they differ, and its manifest revisions when only those do", () => {
    const under = (summary: StampSummary, version: string, rev: number): StampSummary => ({ ...summary, squad: { version, digest: `d${rev}`, rev } });
    const before = stamp(1, 5, 80, 50_000, 600_000);
    const after = stamp(2, 4, 100, 41_000, 480_000);

    const versions = versionCompareChart("Brick", under(before, "0.1.0", 3), under(after, "0.2.0", 4), dayOf);
    expect(versions).toContain("Brick uses 18% fewer tokens a task since version 0.2.0");
    expect(versions).toContain(">v0.1.0 · Dec 12</text>");
    expect(versions).toContain(">v0.2.0 · Dec 20</text>");
    expect(versions).toContain("</i>Version 0.1.0</span>");
    expect(versions).toContain("</i>Version 0.2.0</span>");
    expect(versions).not.toContain(">Before");

    const revisions = versionCompareChart("Brick", under(before, "0.2.0", 3), under(after, "0.2.0", 4), dayOf);
    expect(revisions).toContain("Brick uses 18% fewer tokens a task since revision 4");
    expect(revisions).toContain(">Rev 3 · Dec 12</text>");
    expect(revisions).toContain(">Rev 4 · Dec 20</text>");
    expect(revisions).toContain("</i>Revision 4</span>");

    const skills = versionCompareChart("Brick", under(before, "0.2.0", 3), under(after, "0.2.0", 3), dayOf);
    expect(skills).toContain("Brick uses 18% fewer tokens a task since the Dec 20 change");
    expect(skills).toContain(">Before · Dec 12</text>");
  });

  it("says more when tokens a task went up", () => {
    expect(versionCompareChart("Brick", stamp(1, 5, 80, 40_000, 1), stamp(2, 4, 80, 50_000, 1), dayOf)).toContain("Brick uses 25% more tokens a task since the Dec 20 change");
  });
});
