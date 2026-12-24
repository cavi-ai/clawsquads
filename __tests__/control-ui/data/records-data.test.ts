import { describe, expect, it, vi } from "vitest";

import { REPORT_TOKENS } from "../../../src/control-ui/charts/report-page.js";
import { readRecordView, readRecordsView, readRunReport, type RecordsSources } from "../../../src/control-ui/data/views/records-data.js";
import { STYLE_TOKENS_AND_BASE } from "../../../src/control-ui/panel/panel-style/tokens-and-base.js";
import { openLedger, type Ledger, type LedgerRun } from "../../../src/ledger/store.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";
import type { ClawCommandResult } from "../../../src/runners/claws-add-runner.js";
import { workflowCardKey } from "../../../src/workflow/workflow-run.js";

const NOW = new Date(2026, 11, 20, 15, 0, 0).getTime();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function squad(): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "crew",
    sharedDir: "/srv/crew/shared",
    privateRoot: "/srv/crew/private",
    coordinator: { id: "atlas", role: "coordinator" },
    specialists: [
      { id: "brick", role: "builder", domain: "delivery" },
      { id: "quill", role: "reviewer", domain: "review" },
    ],
    workflows: [
      {
        id: "ship",
        steps: [
          { id: "build", title: "Build it", runner: "brick" },
          { id: "review", title: "Review it", runner: "quill", needs: ["build"] },
          { id: "release", title: "Release it", runner: "atlas", needs: ["review"] },
        ],
      },
    ],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

const stepCard = (id: string, title: string, step: string) => ({
  id,
  title,
  status: "done",
  metadata: { automation: { idempotencyKey: workflowCardKey("crew", "ship", 1, step) } },
});

const BOARD: ClawCommandResult = {
  code: 0,
  stdout: JSON.stringify({
    cards: [
      stepCard("c-build", "Build the signup form", "build"),
      stepCard("c-review", "Review the signup form", "review"),
      { id: "c-notes", title: "Write the release notes", status: "done" },
    ],
  }),
  stderr: "",
};

const run = (cardId: string, member: string, at: number, tokens: number, extra: Partial<LedgerRun> = {}): LedgerRun => ({
  cardId,
  member,
  boardId: "crew",
  status: "completed",
  startedAt: at - 10 * MIN,
  completedAt: at,
  durationMs: 10 * MIN,
  tokens,
  sampledAt: at,
  ...extra,
});

function ledgerWithTasks(): Ledger {
  const ledger = openLedger(":memory:");
  ledger.recordRun(run("c-build", "brick", NOW - 2 * HOUR, 120_000, { inputTokens: 100_000, outputTokens: 20_000, model: "anthropic/claude-opus-5-5", toolCalls: 12 }));
  ledger.recordRun(run("c-review", "quill", NOW - HOUR, 30_000, { inputTokens: 24_000, outputTokens: 6_000, model: "mlx/qwen-coder" }));
  ledger.recordRun(run("c-notes", "atlas", NOW - 3 * DAY, 50_000, { status: "failed", inputTokens: 40_000, outputTokens: 10_000, model: "anthropic/claude-opus-5-5" }));
  ledger.recordRun(run("c-old", "atlas", NOW - 45 * DAY, 999_000));
  ledger.recordRun(run("c-other", "zed", NOW - HOUR, 777_000, { boardId: "other" }));
  ledger.recordReviewOutcome({ cardId: "c-build", squad: "crew", member: "brick", decision: "sent-back", at: NOW - 100 * MIN });
  ledger.recordReviewOutcome({ cardId: "c-build", squad: "crew", member: "brick", decision: "accepted", at: NOW - 90 * MIN });
  return ledger;
}

const NAMES: Record<string, string> = { atlas: "Atlas", brick: "Brick", quill: "Quill" };

function sources(ledger: Ledger, board: ClawCommandResult = BOARD): RecordsSources & { run: ReturnType<typeof vi.fn> } {
  return { ledger, run: vi.fn(async () => board), now: () => NOW, nameOf: (member) => NAMES[member] ?? member };
}

describe("readRecordsView", () => {
  it("lists the squad's tasks of the last 30 days, newest first, with the board's titles", async () => {
    const from = sources(ledgerWithTasks());
    const view = await readRecordsView(from, squad());
    expect(view.tasks).toBe(3);
    expect(view.notes).toEqual([]);
    const order = ["c-review", "c-build", "c-notes"].map((id) => view.html.indexOf(`data-record="${id}"`));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(view.html).toContain('data-record="c-build">Build the signup form</button>');
    expect(view.html).not.toContain("c-old");
    expect(view.html).not.toContain("c-other");
    expect(view.html).toContain("<b>3</b>tasks");
    expect(view.html).toContain("<b>200K</b>tokens");
    expect(from.run).toHaveBeenCalledTimes(1);
    expect(from.run).toHaveBeenCalledWith(["workboard", "list", "--board", "crew", "--json"]);
  });

  it("charts how the tasks ended, where the tokens ran, who used them and when", async () => {
    const { html } = await readRecordsView(sources(ledgerWithTasks()), squad());
    expect(html).toContain("1 of 3 finished tasks were never sent back");
    expect(html).toContain('<i class="viz-sw viz-warn">↩</i>Sent back<b>1 · 33%</b>');
    expect(html).toContain("15% of tokens ran on local models");
    expect(html).toContain("Brick used the most tokens: 120K of 200K");
    expect(html).toContain("Busiest day: Dec 20 with 150K tokens");
    for (const id of ["outcomes", "routing", "tokens-by-member", "tokens-by-day"]) expect(html).toContain(`data-viz="${id}"`);
  });

  it("uses the host endpoint facts in the routing chart without another command", async () => {
    const from = sources(ledgerWithTasks());
    from.modelLocality = new Map([["mlx/qwen-coder", false], ["anthropic/claude-opus-5-5", true]]);
    const { html } = await readRecordsView(from, squad());
    expect(html).toContain("85% of tokens ran on local models");
    expect(from.run).toHaveBeenCalledTimes(1);
  });

  it("lists a failed task and a task waiting for review, which carry no finish time", async () => {
    const ledger = openLedger(":memory:");
    ledger.recordRun(run("c-notes", "atlas", NOW - 3 * HOUR, 9_000));
    ledger.recordRun({ cardId: "c-stuck", member: "brick", boardId: "crew", status: "failed", startedAt: NOW - 2 * HOUR, tokens: 40_000, sampledAt: NOW - HOUR });
    ledger.recordRun({ cardId: "c-wait", member: "quill", boardId: "crew", status: "completed", startedAt: NOW - 2 * HOUR, tokens: 5_000, sampledAt: NOW - 30 * MIN });
    ledger.recordRun({ cardId: "c-gone", member: "brick", boardId: "crew", status: "failed", tokens: 1_000, sampledAt: NOW - 45 * DAY });
    const board = { ...BOARD, stdout: JSON.stringify({ cards: [{ id: "c-wait", status: "review" }] }) };
    const from = sources(ledger, board);
    const view = await readRecordsView(from, squad());
    expect(view.tasks).toBe(3);
    expect([...view.html.matchAll(/data-record="([^"]+)"/g)].map((match) => match[1])).toEqual(["c-wait", "c-stuck", "c-notes"]);
    expect(view.html).toContain("1 of 2 finished tasks were never sent back");
    expect(view.html).toContain('<span class="rec-end"><i class="viz-sw viz-rest">…</i>In review</span>');
    expect(view.html).toContain("<b>54K</b>tokens");
    const detail = await readRecordView(from, squad(), "c-wait");
    expect(detail.ok && detail.html).toContain('<span class="rec-end"><i class="viz-sw viz-rest">…</i>In review</span>');
  });

  it("compares a member's skill sets only on this squad's tasks of the last 30 days", async () => {
    const ledger = openLedger(":memory:");
    const before = ledger.recordStamp({ member: "brick", at: NOW - 100 * DAY, skills: [{ name: "build", sha256: "one" }] });
    const after = ledger.recordStamp({ member: "brick", at: NOW - 2 * DAY, skills: [{ name: "build", sha256: "two" }] });
    ledger.recordRun(run("c-far", "brick", NOW - 90 * DAY, 999_000, { stampId: before.id }));
    ledger.recordRun(run("c-else", "brick", NOW - 5 * DAY, 999_000, { stampId: before.id, boardId: "other" }));
    ledger.recordRun(run("c-b", "brick", NOW - DAY, 80_000, { stampId: after.id }));
    const alone = await readRecordsView(sources(ledger), squad());
    expect(alone.tasks).toBe(1);
    expect(alone.html).not.toContain('data-viz="versions"');
    ledger.recordRun(run("c-a", "brick", NOW - 5 * DAY, 100_000, { stampId: before.id }));
    const both = await readRecordsView(sources(ledger), squad());
    expect(both.html).toContain("Brick uses 20% fewer tokens a task since the Dec 18 change");
  });

  it("still answers when the board cannot be read, with card ids for titles and a note", async () => {
    const view = await readRecordsView(sources(ledgerWithTasks(), { code: 1, stdout: "", stderr: "gateway down" }), squad());
    expect(view.tasks).toBe(3);
    expect(view.notes).toHaveLength(1);
    expect(view.notes[0]).toContain("gateway down");
    expect(view.html).toContain('data-record="c-build">c-build</button>');
    expect(view.html).toContain("Card titles and workflow steps were not read");
  });

  it("says so when nothing is recorded, with no chart", async () => {
    const view = await readRecordsView(sources(openLedger(":memory:")), squad());
    expect(view.tasks).toBe(0);
    expect(view.html).toContain("No task is recorded in the last 30 days.");
    expect(view.html).not.toContain("<figure");
  });
});

describe("readRecordView", () => {
  it("gives one workflow step its facts, its tokens by model and its whole run by step", async () => {
    const view = await readRecordView(sources(ledgerWithTasks()), squad(), "c-build");
    if (!view.ok) throw new Error(view.errors.join("; "));
    expect(view.html).toContain("<h2>Build the signup form</h2>");
    expect(view.html).toContain("<dt>Member</dt><dd>Brick</dd>");
    expect(view.html).toContain("<dt>Review</dt><dd>sent back 1×, then accepted</dd>");
    expect(view.html).toContain("<dt>Workflow step</dt><dd>ship run 1, step build</dd>");
    expect(view.html).toContain("<dt>Tokens</dt><dd>120,000 (100,000 in, 20,000 out)</dd>");
    expect(view.html).toContain('data-viz="tokens-by-model"');
    expect(view.html).toContain("ship run 1: build used the most tokens: 120K of 150K");
    expect(view.html).toContain("Not recorded yet: release.");
    const runTokens = view.html.slice(view.html.indexOf('data-viz="run-tokens"'));
    expect(runTokens.indexOf(">build</text>")).toBeLessThan(runTokens.indexOf(">review</text>"));
  });

  it("gives a task outside any workflow its record without a run chart", async () => {
    const view = await readRecordView(sources(ledgerWithTasks()), squad(), "c-notes");
    if (!view.ok) throw new Error(view.errors.join("; "));
    expect(view.html).toContain("<h2>Write the release notes</h2>");
    expect(view.html).toContain('<i class="viz-sw viz-crit">✕</i>Failed');
    expect(view.html).not.toContain('data-viz="run-tokens"');
  });

  it("refuses a card with no record and a card of another squad", async () => {
    const from = sources(ledgerWithTasks());
    expect(await readRecordView(from, squad(), "nope")).toEqual({ ok: false, errors: ["No task is recorded for card nope in squad crew."] });
    expect(await readRecordView(from, squad(), "c-other")).toEqual({ ok: false, errors: ["No task is recorded for card c-other in squad crew."] });
    expect(from.run).not.toHaveBeenCalled();
  });

  it("uses board membership to scope tasks recorded without a board id", async () => {
    const ledger = ledgerWithTasks();
    ledger.recordRun(run("c-boardless", "brick", NOW - HOUR, 1_000, { boardId: undefined }));
    ledger.recordRun(run("c-unscoped", "brick", NOW - HOUR, 2_000, { boardId: undefined }));
    const board = { ...BOARD, stdout: JSON.stringify({ cards: [{ id: "c-boardless", status: "done" }] }) };
    const from = sources(ledger, board);
    const view = await readRecordsView(from, squad());
    expect(view.tasks).toBe(4);
    expect(view.html).toContain('data-record="c-boardless"');
    expect(view.html).not.toContain('data-record="c-unscoped"');
    expect((await readRecordView(from, squad(), "c-boardless")).ok).toBe(true);
    expect((await readRecordView(from, squad(), "c-unscoped")).ok).toBe(false);
  });

  it("includes recorded steps removed from the workflow since that run", async () => {
    const ledger = ledgerWithTasks();
    ledger.recordRun(run("c-test", "brick", NOW - HOUR, 10_000));
    const board = {
      ...BOARD,
      stdout: JSON.stringify({
        cards: [stepCard("c-build", "Build it", "build"), stepCard("c-test", "Test it", "test")],
      }),
    };
    const view = await readRecordView(sources(ledger, board), squad(), "c-build");
    expect(view.ok && view.html).toContain("build used the most tokens: 120K of 130K");
  });
});

describe("readRunReport", () => {
  it("makes one page for a workflow run: its totals, its steps in the workflow's order and its charts", async () => {
    const report = await readRunReport(sources(ledgerWithTasks()), squad(), "ship", 1);
    if (!report.ok) throw new Error(report.errors.join("; "));
    expect(report.filename).toBe("crew-ship-run-1.html");
    const page = report.content;
    expect(page.startsWith("<!doctype html>")).toBe(true);
    expect(page).toContain("<title>ship run 1</title>");
    expect(page).toContain("<h1>ship run 1</h1>");
    expect(page).toContain("<b>2 of 3</b>steps recorded");
    expect(page).toContain("<b>1</b>first pass");
    expect(page).toContain("<b>1</b>send-back");
    expect(page).toContain("<b>150K</b>tokens");
    expect(page).toContain("<b>20m 0s</b>worked");
    expect(page).toContain("Not recorded yet: Release it.");
    expect(page).toContain('<th scope="row">Build it</th><td class="rep-task">Build the signup form</td><td>Brick</td>');
    expect(page).toContain("Tokens by model in this run.");
    expect(page).toContain("Tokens by member, in this run.");
    expect(page).toContain("<td>sent back 1×, then accepted</td>");
    expect(page.indexOf(">Build it</th>")).toBeLessThan(page.indexOf(">Review it</th>"));
    for (const id of ["run-tokens", "run-time", "tokens-by-member", "tokens-by-model"]) expect(page).toContain(`data-viz="${id}"`);
    expect(page).toContain("ClawSquads run report, made Dec 20");
  });

  it("is one document that fetches nothing and runs no script", async () => {
    const report = await readRunReport(sources(ledgerWithTasks()), squad(), "ship", 1);
    if (!report.ok) throw new Error(report.errors.join("; "));
    expect(report.content).not.toMatch(/<script|<link|<img|<iframe|\ssrc=|\shref=|url\(|@import|https?:\/\//i);
    expect(report.content.match(/<style>/g)).toHaveLength(1);
    expect(report.content.trimEnd().endsWith("</html>")).toBe(true);
  });

  it("escapes a card's title", async () => {
    const board = { ...BOARD, stdout: JSON.stringify({ cards: [stepCard("c-build", '<img src=x onerror="go()">', "build")] }) };
    const report = await readRunReport(sources(ledgerWithTasks(), board), squad(), "ship", 1);
    if (!report.ok) throw new Error(report.errors.join("; "));
    expect(report.content).toContain("&lt;img src=x onerror=&quot;go()&quot;&gt;");
    expect(report.content).not.toContain("<img");
  });

  it("says so for a run with no recorded task, and for a run number that is not one", async () => {
    const from = sources(ledgerWithTasks());
    expect(await readRunReport(from, squad(), "ship", 7)).toEqual({ ok: false, errors: ["No task is recorded for run 7 of workflow ship in squad crew."] });
    expect(await readRunReport(from, squad(), "nope", 1)).toEqual({ ok: false, errors: ["No task is recorded for run 1 of workflow nope in squad crew."] });
    expect(await readRunReport(from, squad(), "ship", Number.NaN)).toEqual({ ok: false, errors: ["The run must be a positive whole number."] });
    expect(await readRunReport(from, squad(), "ship", 0)).toEqual({ ok: false, errors: ["The run must be a positive whole number."] });
  });

  it("draws the page on the tab's own inks and surfaces", () => {
    for (const name of ["--bg", "--bg2", "--ink", "--dim", "--tile", "--cyan"]) {
      const value = REPORT_TOKENS.match(new RegExp(`${name}: (#[0-9a-f]{6});`))?.[1];
      expect(STYLE_TOKENS_AND_BASE, name).toContain(`${name}: ${value};`);
    }
  });
});

describe("readRecordView for a workflow step", () => {
  it("offers that run's report", async () => {
    const view = await readRecordView(sources(ledgerWithTasks()), squad(), "c-build");
    if (!view.ok) throw new Error(view.errors.join("; "));
    expect(view.html).toContain('<button type="button" class="quiet" data-run-report="ship" data-run="1">Download run report</button>');
    const loose = await readRecordView(sources(ledgerWithTasks()), squad(), "c-notes");
    if (!loose.ok) throw new Error(loose.errors.join("; "));
    expect(loose.html).not.toContain("data-run-report");
  });
});
