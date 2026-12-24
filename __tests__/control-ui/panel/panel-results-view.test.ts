import { describe, expect, it } from "vitest";

import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { PANEL_STYLE } from "../../../src/control-ui/panel/panel-style.js";
import { fns } from "../../helpers/panel-function.js";

const run = (params: string[], values: unknown[], body: string) => new Function(...params, body)(...values);
const varLine = (name: string) => {
  const m = new RegExp("var " + name + " = [^;]+;").exec(PANEL_APP_SOURCE);
  if (!m) throw new Error("no var " + name);
  return m[0];
};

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
  const body =
    fns(["esc", "faceMarkup", "manifestSpecialist", "workspaceBasename", "memberCard", "memberStatus", "cardRoleLine", "capitalize", "roleLineOf", "firstClassIds",
      "ageWords", "ago", "fmtTokens", "findMember", "displayNameOf", "durationWords", "compareStamps", "renderStampCompare", "ledgerMemberSummary", "ledgerStampsFor",
      "resultsTotals", "guardEvents", "resultsHeroMarkup", "agoSaid", "memberLive", "resultsFinishedMarkup", "renderResultsTable", "renderRoiStrip", "renderStampTimeline", "stampsWithRuns", "renderResults"]) +
    "\nreturn renderResults;";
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
  const durationWords = run([], [], fns(["durationWords"]) + "\nreturn durationWords;") as (ms: number) => string;
  it("reads a duration in plain words", () => {
    expect(durationWords(500)).toBe("under a second");
    expect(durationWords(42000)).toBe("42 s");
    expect(durationWords(840000)).toBe("14 min");
    expect(durationWords(5400000)).toBe("1 h 30 min");
    expect(durationWords(7200000)).toBe("2 h");
  });
});

describe("BOARD dashboards", () => {
  const body =
    varLine("KANBAN_STATUSES") + "\n" + varLine("KANBAN_DONE_SHOWN") + "\n" +
    PANEL_APP_SOURCE.slice(PANEL_APP_SOURCE.indexOf("var KANBAN_LABELS"), PANEL_APP_SOURCE.indexOf("\n", PANEL_APP_SOURCE.indexOf("var KANBAN_DOTS"))) + "\n" +
    fns(["esc", "capitalize", "kanbanLabel", "statTileMarkup", "faceMarkup", "findMember", "displayNameOf", "dashTileWords", "dashStatusPill", "dashIsStatusSeries", "dashStatusBar", "dashTaskRows",
      "renderTile", "findResolvedDashboard", "renderDashboards"]) +
    "\nreturn renderDashboards;";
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

describe("JOURNEY who is doing what", () => {
  const body = fns(["humanizeId", "findMember", "displayNameOf", "ageWords", "journeyWhoWord", "journeyWhoCard", "journeyWhoRows"]) + "\nreturn journeyWhoRows;";
  const NOW = Date.now();
  const rows = (list: unknown[], heroes: string[]) =>
    run(["state", "SNAPSHOT"], [{ live: { cards: { ok: true, data: { list } } } }, { members: [] }], body)({
      worlds: [{ nodes: (list as { id: string; agentId: string }[]).map((c) => ({ id: c.id, agentId: c.agentId })) }],
      heroes: heroes.map((id) => ({ memberId: id, nodeId: "", mode: "camp" })),
    }) as { memberId: string; nodeId: string; text: string }[];

  it("shows a member's newest card whatever its status, and a running card first", () => {
    const list = [
      { id: "b1", title: "Old", status: "blocked", agentId: "atlas", updatedAt: NOW - 3 * 3600000, createdAt: NOW - 9 * 3600000 },
      { id: "d1", title: "New", status: "done", agentId: "atlas", updatedAt: NOW - 600000, createdAt: NOW - 8 * 3600000 },
      { id: "r1", title: "Live", status: "running", agentId: "vale", startedAt: NOW - 1200000, updatedAt: NOW - 100000, createdAt: NOW - 3600000 },
      { id: "d2", title: "Later done", status: "done", agentId: "vale", updatedAt: NOW - 1000, createdAt: NOW - 2 * 3600000 },
    ];
    const out = rows(list, ["atlas", "vale", "idle"]);
    expect(out[0]).toMatchObject({ memberId: "atlas", nodeId: "d1", text: "Finished · 10 min" });
    expect(out[1]).toMatchObject({ memberId: "vale", nodeId: "r1", text: "On it · 20 min" });
    expect(out[2]).toMatchObject({ memberId: "idle", text: "Nothing yet." });
  });

  it("puts a card in review ahead of an older finished one and words every status", () => {
    const list = [
      { id: "d1", title: "Done", status: "done", agentId: "atlas", updatedAt: NOW - 100000, createdAt: 1 },
      { id: "v1", title: "Review", status: "review", agentId: "atlas", updatedAt: NOW - 7200000, createdAt: 1 },
    ];
    expect(rows(list, ["atlas"])[0]!.text).toBe("Waiting for your review · 2 h");
    expect(rows([{ id: "t1", title: "T", status: "todo", agentId: "atlas", updatedAt: NOW, createdAt: NOW - 86400000 * 2 }], ["atlas"])[0]!.text).toBe("Up next · 2 d");
    expect(rows([{ id: "x1", title: "X", status: "blocked", agentId: "atlas", updatedAt: NOW - 60000, createdAt: 1 }], ["atlas"])[0]!.text).toBe("Stopped · 1 min");
  });
});

describe("JOURNEY road layout", () => {
  const H = Number(/var JOURNEY_H = (\d+);/.exec(PANEL_APP_SOURCE)![1]);
  const STACK = 110;
  const nodeY = run([], [], varLine("JOURNEY_LABEL_STACK") + "\n" + fns(["journeyNodeY"]) + "\nreturn journeyNodeY;") as (k: number, h: number) => number;

  it("leaves room under the lowest node for its title, status and member chip", () => {
    for (let count = 1; count <= 12; count++) {
      for (let k = 0; k < count; k++) expect(nodeY(k, H) + STACK).toBeLessThanOrEqual(H);
    }
    expect(nodeY(1, H)).toBeGreaterThan(nodeY(0, H));
  });

  it("clamps a node in a shorter strip so its labels still fit", () => {
    for (let k = -1; k < 40; k++) expect(nodeY(k, 300) + STACK).toBeLessThanOrEqual(300);
  });

  it("keeps the strip at least as tall as the road", () => {
    expect(PANEL_STYLE).toMatch(new RegExp("\\.jstrip \\{[^}]*min-height: " + H + "px"));
  });
});
