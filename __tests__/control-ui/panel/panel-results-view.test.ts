import { describe, expect, it } from "vitest";

import { tabFn } from "../../helpers/tab-script.js";

const run = (params: string[], values: unknown[], body: string) => tabFn(...params, body)(...values);

const summaryRow = (member: string, runs: number, completed: number, failed: number) => ({
  member, runs, completed, failed, tokens: runs * 230000, tokensPerRun: runs ? 230000 : 0, cost: null, costPerRun: null,
  missingCost: 0, medianDurationMs: 840000, toolCallsPerRun: 12.4, latestStamp: runs ? { id: "s1", at: 1, skills: 7 } : undefined,
});

describe("RESULTS as one hero and one table", () => {
  const SNAP = {
    manifest: { coordinator: { id: "atlas" }, specialists: [] },
    members: [{ id: "atlas", displayName: "Atlas", tier: "coordinator" }, { id: "vale", displayName: "Vale", tier: "specialist", role: "builder" }],
    ephemerals: [],
  };
  const body = "return renderResults;";
  const load = (ledger: unknown) => run(["state", "SNAPSHOT", "degradedNote"], [{ live: { ledger, gateway: { ok: false }, usage: { ok: false }, cards: { ok: false } }, catalog: null }, SNAP, () => ""], body) as () => string;

  it("opens with the finished sentence, a proportional bar, the facts and what a run is, then one table row per member", () => {
    const html = load({ ok: true, data: { summary: { members: [summaryRow("atlas", 3, 2, 1), summaryRow("vale", 0, 0, 0)] }, stamps: {} } })();
    expect(html).toContain("<b>2 of 3</b> runs finished in the last 30 days.");
    expect(html).toContain('<i class="lime" style="flex-grow:2"></i><i class="hot" style="flex-grow:1"></i>');
    expect(html).toContain("<b>690K</b> tokens");
    expect(html).toContain("<b>1</b> stopped");
    expect(html).toContain("A run is one card a member worked. It finishes when the member hands the card in, before your review.");
    expect((html.match(/<tr><th scope="row">/g) || []).length).toBe(2);
    expect(html).toContain('<td class="num">2</td><td class="num bad">1</td><td class="num">230K</td><td class="num">14 min</td><td class="num">12</td>');
    expect(html).toContain('<span class="rt-name">Vale</span><span class="rt-role">Builder</span></span></th><td class="num">—</td>');
    for (const gone of ["ms<", "no price", "Tok/run", "per-member measurements", "res-card", "Cost a run"]) expect(html).not.toContain(gone);
  });

  it("says nothing finished yet and shows no bar when no member has a run", () => {
    const html = load({ ok: true, data: { summary: { members: [] }, stamps: {} } })();
    expect(html).toContain("No finished runs in the last 30 days. Results appear here when a member finishes a card.");
    expect(html).not.toContain("res-bar");
    expect(html).not.toContain("res-facts");
    expect(html).not.toContain("<table");
  });

  it("prints a cost only when it is a number", () => {
    const row = { ...summaryRow("atlas", 2, 2, 0), costPerRun: 0.4219 };
    const html = load({ ok: true, data: { summary: { members: [row, summaryRow("vale", 1, 1, 0)] }, stamps: {} } })();
    expect((html.match(/Cost a run/g) || []).length).toBe(1);
    expect(html).toContain('<td class="num">$0.42</td>');
    expect(html).toMatch(/Vale<\/span>[\s\S]*<td class="num">—<\/td><td class="use">/);
  });
});

describe("durationWords", () => {
  const durationWords = run([], [], "return durationWords;") as (ms: number) => string;
  it("reads a duration in plain words", () => {
    expect(durationWords(500)).toBe("under a second");
    expect(durationWords(42000)).toBe("42 s");
    expect(durationWords(840000)).toBe("14 min");
    expect(durationWords(5400000)).toBe("1 h 30 min");
    expect(durationWords(7200000)).toBe("2 h");
  });
});

describe("BOARD dashboards", () => {
  const body = "return renderDashboards;";
  const tiles = [
    { kind: "number", title: "Standing", unit: "members", value: 3 },
    { kind: "number", title: "Spawnable", unit: "aspects", value: 2 },
    { kind: "number", title: "Gateway known", value: "1/1" },
    { kind: "bars", title: "Cards by status", series: [{ label: "todo", value: 2 }, { label: "running", value: 1 }, { label: "done", value: 3 }] },
    { kind: "table", title: "Current tasks", rows: [{ member: "atlas", title: "Draft the notes", status: "running", age: "6 min" }] },
  ];
  const html = run(
    ["state", "SNAPSHOT", "progressMarkup"],
    [{ dashboardTab: "overview", live: { dashboards: [{ id: "overview", label: "Overview", tiles }] } }, { dashboardsEnabled: [{ id: "overview", label: "Overview" }], members: [{ id: "atlas", displayName: "Atlas" }] }, () => ""],
    body,
  ) as () => string;

  it("uses the page's own words and tile markup", () => {
    const out = html();
    for (const word of ["On-demand profiles", "Members", "On this gateway", "1 of 1", "To do", "Doing", "Done"]) expect(out).toContain(word);
    for (const gone of ["aspects", "todo", "Standing", "Spawnable", "Gateway known", "1/1"]) expect(out).not.toContain(gone);
    expect(out).toContain('<div class="btile"><b>3</b><small>Members</small></div>');
  });

  it("draws cards by status as one segmented bar with a legend, and current tasks as Right now rows", () => {
    const out = html();
    expect(out).toContain('<div class="res-bar"');
    expect(out).toContain('style="flex-grow:3"');
    expect(out).toContain('class="frow"');
    expect(out).toContain("Draft the notes");
    expect(out).toContain("6 min");
    expect(out).not.toContain("<table");
  });
});
