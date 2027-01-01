import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { STYLE_CHROME_AND_DRAWER } from "../../../src/control-ui/panel/panel-style/chrome-and-drawer.js";
import { tabFnPlainJobs as makeFn } from "../../helpers/tab-script.js";

const ROOT = path.resolve(import.meta.dirname, "../../..");

describe("card brief progressive disclosure and embedded JSON formatting", () => {
  const body = "return { renderBriefBody: renderBriefBody, cardBriefMarkup: cardBriefMarkup, renderCardDrawer: renderCardDrawer };";
  const load = () =>
    makeFn("state", "SNAPSHOT", "KANBAN_DOTS", "parent", body)(
      { cardDetail: { id: "c1", card: { id: "c1", title: "Task", status: "todo", agentId: "runner", updatedAt: Date.now(), events: [] } }, teachFor: null },
      { members: [{ id: "runner", displayName: "Runner" }], ephemerals: [] },
      { running: "cyan", review: "gold", blocked: "hot", done: "lime" },
      {},
    ) as {
      renderBriefBody: (text: string) => string;
      cardBriefMarkup: (c: Record<string, unknown>) => string;
      renderCardDrawer: () => string;
    };

  it("folds long multi-step numbered markdown briefs cleanly without duplicating steps and decorates tokens", () => {
    const { renderBriefBody } = load();
    const longBrief = [
      "Coordinate the asset audit across the media workspace before publishing.",
      "",
      "1. Ask eph:scout-1 -> write /srv/teams/media-lab/productions/sample/storyboard.md with full scene notes and timing cues for the editor team.",
      "2. Ask eph:scout-2 -> verify (/srv/teams/media-lab/productions/sample/manifest.json) and notify agent:runner:main with any missing asset entries.",
      "3. Ask eph:reviewer-1 -> run check_assets on (/srv/teams/media-lab/productions/sample/checklist.md) and report back to agent:ops:main when complete.",
      "4. Summarize all verified assets, confirm no stale links remain, and prepare the final release manifest for approval in the studio workboard.",
      "5. Archive temporary scratch logs and publish the verified summary to the production index for downstream consumers.",
    ].join("\n");
    expect(longBrief.length).toBeGreaterThan(700);
    const html = renderBriefBody(longBrief);
    expect(html).toContain('<details class="cbrief-more">');
    expect(html).toMatch(/<summary>Show remaining \d+ steps?<\/summary>/);
    expect(html).toContain('<div class="cbrief-more-body">');

    const toggleIdx = html.indexOf('<details class="cbrief-more">');
    const preview = html.slice(0, toggleIdx);
    const expanded = html.slice(toggleIdx);
    expect(preview).toContain("Coordinate the asset audit across the media workspace before publishing.");
    expect(preview).not.toContain("Archive temporary scratch logs");
    expect(expanded).toContain("Archive temporary scratch logs");
    expect(html.split("Archive temporary scratch logs").length - 1).toBe(1);
    expect(html.split("verify (").length - 1).toBe(1);

    expect(html).toContain('<span class="cchip eph">eph:scout-1</span>');
    expect(html).toContain('<code class="cagent">agent:runner:main</code>');
    expect(html).toContain('<code class="cagent">agent:ops:main</code>');
    expect(html).toContain('<code class="cpath" title="/srv/teams/media-lab/productions/sample/storyboard.md">…/sample/storyboard.md</code>');
    expect(html).toContain('(<code class="cpath" title="/srv/teams/media-lab/productions/sample/manifest.json">…/sample/manifest.json</code>)');
  });

  it("renders pure JSON briefs and embedded fenced json blocks with structured rows and collapsible raw JSON", () => {
    const { renderBriefBody } = load();
    const pure = JSON.stringify({
      taskId: "task-42",
      targetFile: "/srv/teams/media-lab/productions/sample/storyboard.md",
      checks: ["lint", "preview"],
      owner: "runner",
      notes: "Escaped <tag>",
    });
    const pureHtml = renderBriefBody(pure);
    expect(pureHtml).toContain('<div class="cbrief-json">');
    expect(pureHtml).toContain('<div class="cbrief-dl">');
    expect(pureHtml).toContain('<dl class="cbrief-kv">');
    expect(pureHtml).toContain("<dt>Task id</dt>");
    expect(pureHtml).toContain('<details class="cbrief-raw"><summary>Raw JSON</summary>');
    expect(pureHtml).toContain('<pre class="lib-code"><code>');
    expect(pureHtml).toContain('data-copy="');
    expect(pureHtml).toContain("Escaped &lt;tag&gt;");

    const mdWithJson = [
      "Run the verification pass with the following payload:",
      "",
      "```json",
      JSON.stringify({ environment: "staging", retries: 2, flags: ["strict"] }, null, 2),
      "```",
      "",
      "And leave invalid json fenced blocks as raw code:",
      "",
      "```json",
      "{not valid json",
      "```",
    ].join("\n");
    const mdHtml = renderBriefBody(mdWithJson);
    expect(mdHtml).toContain('<div class="cbrief-json">');
    expect(mdHtml).toContain('<div class="cbrief-dl">');
    expect(mdHtml).toContain("<dt>Environment</dt><dd>");
    expect(mdHtml).toContain('<details class="cbrief-raw"><summary>Raw JSON</summary>');
    expect(mdHtml).toContain('<pre class="lib-code">{not valid json</pre>');
  });

  it("renders a standalone long fenced brief as code when it contains labeled fields", () => {
    const { renderBriefBody } = load();
    const yaml = ["Name: Workspace audit", "Owner: Planner", "Notes: " + "Check each workspace for the expected files. ".repeat(9).trim()].join("\n");
    const html = renderBriefBody(["```yaml", yaml, "```"].join("\n"));
    expect(html).toContain('<pre class="lib-code">' + yaml + "</pre>");
    expect(html).not.toContain("<dl");
  });

  it("never slices inside fenced code blocks when folding long markdown briefs", () => {
    const { renderBriefBody } = load();
    const fenced = [
      "Inspect the configuration block below and apply the matching flags.",
      "",
      "```bash",
      "echo step-1",
      "echo step-2",
      "echo step-3",
      "echo step-4",
      "echo step-5 --flag-one --flag-two --flag-three --flag-four --flag-five --flag-six --flag-seven --flag-eight",
      "echo step-6 --extra-argument-padding-to-exceed-threshold-cleanly-without-splitting-inside-the-fence",
      "```",
      "",
      "Confirm the exit code is zero after running the command.",
    ].join("\n");
    const html = renderBriefBody(fenced);
    expect(html).toContain('<details class="cbrief-more">');
    const preMatches = html.match(/<pre class="lib-code">[\s\S]*?<\/pre>/g) || [];
    expect(preMatches).toHaveLength(1);
    expect(preMatches[0]).toContain("echo step-1");
    expect(preMatches[0]).toContain("echo step-6");
  });

  it("renders short briefs inline without a toggle and folds long plain-text briefs", () => {
    const { renderBriefBody } = load();
    const shortHtml = renderBriefBody("Update README.md and run the unit tests.");
    expect(shortHtml).toContain("<p>Update ");
    expect(shortHtml).not.toContain("cbrief-more");

    const longProse =
      "First sentence explains the primary goal for the release team. " +
      "Second sentence lists the target workspace files that need inspection. " +
      "Third sentence confirms the verification command that must pass locally. " +
      "Fourth sentence reminds the owner to update the checklist before review. " +
      "Fifth sentence describes the final handoff note to post on the card. " +
      "Sixth sentence wraps up the archival requirement after approval.";
    expect(longProse.length).toBeGreaterThan(360);
    const longHtml = renderBriefBody(longProse);
    expect(longHtml).toContain('<details class="cbrief-more"><summary>Show full brief</summary><div class="cbrief-more-body">');
  });
});

describe("teach evidence usage summary", () => {
  const body = "return { formatCardUsageSummary: formatCardUsageSummary, teachEvidenceDraft: teachEvidenceDraft };";
  const load = () =>
    makeFn("state", "SNAPSHOT", body)({}, {}) as {
      formatCardUsageSummary: (usage: unknown) => string;
      teachEvidenceDraft: (c: Record<string, unknown>) => string;
    };

  it("formats recognized usage metrics into human-readable text without raw JSON", () => {
    const { formatCardUsageSummary, teachEvidenceDraft } = load();
    const usage = {
      totalTokens: 14200,
      inputTokens: 10000,
      outputTokens: 4200,
      turns: 4,
      toolCalls: 6,
      model: "gpt-5-mini",
      costUsd: 0.04,
    };
    const summary = formatCardUsageSummary(usage);
    expect(summary).toBe("14,200 tokens (10,000 in / 4,200 out) · 4 turns · 6 tool calls · gpt-5-mini · $0.04");
    const draft = teachEvidenceDraft({ notes: "Verified fix", events: [], usage });
    expect(draft).toContain("usage: 14,200 tokens (10,000 in / 4,200 out) · 4 turns · 6 tool calls · gpt-5-mini · $0.04");
    expect(draft).not.toContain('{"');
  });

  it("handles input/output-only objects, strings, and unknown scalar fields cleanly", () => {
    const { formatCardUsageSummary } = load();
    expect(formatCardUsageSummary({ inputTokens: 10000, outputTokens: 4200 })).toBe("10,000 in / 4,200 out tokens");
    expect(formatCardUsageSummary("  fast run  ")).toBe("fast run");
    expect(formatCardUsageSummary({ durationMs: 850, cached: true })).toBe("durationMs: 850 · cached: true");
    expect(formatCardUsageSummary(null)).toBe("");
  });
});

describe("structured manifest history diff", () => {
  const SNAPSHOT = { nonce: "n1", manifestDigest: "d1", squad: { id: "sample-squad" } };
  const rows = [
    { rev: 3, actor: "tab", at: "2026-12-23T10:00:00.000Z", summary: "updated model" },
    { rev: 2, actor: "cli", at: "2026-12-22T10:00:00.000Z", summary: "initial" },
  ];
  const load = () =>
    makeFn("SNAPSHOT", "ago", "return { historyMarkup: historyMarkup };")(SNAPSHOT, () => "6 min") as {
      historyMarkup: (history: unknown, busy?: boolean) => string;
    };

  it("renders structured diff lines with add/del/hunk classes, omits ---/+++ headers, and removes inline pre styling", () => {
    const { historyMarkup } = load();
    const html = historyMarkup({
      squad: "sample-squad",
      rows,
      diffRev: 3,
      diff: [
        "--- a/squad.yaml",
        "+++ b/squad.yaml",
        "@@ -10,3 +10,3 @@",
        " name: Sample",
        "-model: old-model <1>",
        "+model: new-model <2>",
      ],
    });
    expect(html).toContain('<div class="hist-diff" role="region" aria-label="Revision changes">');
    expect(html).toContain('<div class="hist-line hist-hunk">@@ -10,3 +10,3 @@</div>');
    expect(html).toContain('<div class="hist-line hist-ctx"> name: Sample</div>');
    expect(html).toContain('<div class="hist-line hist-del">-model: old-model &lt;1&gt;</div>');
    expect(html).toContain('<div class="hist-line hist-add">+model: new-model &lt;2&gt;</div>');
    expect(html).not.toContain("--- a/squad.yaml");
    expect(html).not.toContain("+++ b/squad.yaml");
    expect(html).not.toContain("<pre style=");
  });

  it("shows empty comparison notice inside .hist-diff when diff is empty", () => {
    const { historyMarkup } = load();
    const html = historyMarkup({ squad: "sample-squad", rows, diffRev: 3, diff: [] });
    expect(html).toContain('<div class="hist-diff" role="region" aria-label="Revision changes"><div class="hist-line hist-ctx dim">Nothing to compare: no earlier change is kept.</div></div>');
  });
});

describe("chrome-and-drawer styles", () => {
  it("defines .cbrief-more, .cbrief-json, and .hist-diff styles within the 460-line limit", () => {
    expect(STYLE_CHROME_AND_DRAWER).toContain(".cbrief-more");
    expect(STYLE_CHROME_AND_DRAWER).toContain(".cbrief-json");
    expect(STYLE_CHROME_AND_DRAWER).toContain(".hist-diff");
    expect(STYLE_CHROME_AND_DRAWER).toContain(".hist-line.hist-add");
    expect(STYLE_CHROME_AND_DRAWER).toContain(".hist-line.hist-del");
    expect(STYLE_CHROME_AND_DRAWER).toContain(".hist-line.hist-hunk");
    const lines = fs.readFileSync(path.join(ROOT, "src/control-ui/panel/panel-style/chrome-and-drawer.ts"), "utf8").split("\n").length - 1;
    expect(lines).toBeLessThanOrEqual(460);
  });
});
