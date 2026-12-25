import { describe, expect, it, vi } from "vitest";

import type { ClawCommandResult } from "../../../src/runners/claws-add-runner.js";
import { buildLiveData } from "../../../src/control-ui/data/live-data.js";
import { buildJourney, diffJourney, type JourneyCard } from "../../../src/tab-rules/journey.js";
import { TAB_RULES_SOURCE } from "../../../src/tab-rules/index.js";
import { renderPanelHtml } from "../../../src/control-ui/panel/panel-html.js";
import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { PANEL_STYLE } from "../../../src/control-ui/panel/panel-style.js";
import { parseSquadManifest } from "../../../src/manifest/squad-manifest.js";
import { card, members, node, loadRuntime, okCards } from "../../helpers/journey-runtime.js";

describe("buildJourney nodes", () => {
  it("makes a card another card lists as a parent a boss, and blocked or bug cards enemies, boss first", () => {
    const j = buildJourney({
      cards: [
        card("boss", { status: "blocked" }),
        card("a", { parents: ["boss"] }),
        card("b", { status: "blocked" }),
        card("c", { labels: ["bug"] }),
        card("d"),
      ],
      members,
    });
    expect(node(j, "boss").kind).toBe("boss");
    expect(node(j, "a").kind).toBe("level");
    expect(node(j, "b").kind).toBe("enemy");
    expect(node(j, "c").kind).toBe("enemy");
    expect(node(j, "d").kind).toBe("level");
  });

  it("maps statuses to cleared, active, blocked and ahead", () => {
    const states = ["done", "running", "review", "blocked", "ready", "queued", "backlog"].map((status) => buildJourney({ cards: [card("x", { status })], members }).worlds[0]!.nodes[0]!.state);
    expect(states).toEqual(["cleared", "active", "active", "blocked", "ahead", "ahead", "ahead"]);
  });

  it("ignores a parent id that is not on the board and a card that lists itself", () => {
    const j = buildJourney({ cards: [card("a", { parents: ["ghost", "a"] })], members });
    expect(node(j, "a").kind).toBe("level");
    expect(j.worlds.map((w) => w.name)).toEqual(["Open road"]);
  });

  it("numbers nodes per kind for the aria label", () => {
    const j = buildJourney({ cards: [card("l1", { createdAt: 1 }), card("l2", { createdAt: 2 }), card("e", { createdAt: 3, labels: ["bug"] })], members });
    expect([node(j, "l1").seq, node(j, "l2").seq, node(j, "l1").ofKind]).toEqual([1, 2, 2]);
    expect([node(j, "e").seq, node(j, "e").ofKind]).toEqual([1, 1]);
  });
});

describe("buildJourney worlds", () => {
  it("builds one world per boss with its children by createdAt then id and the boss last, Open road first", () => {
    const j = buildJourney({
      cards: [
        card("boss-b", { title: "Ship B", createdAt: 30 }),
        card("b2", { parents: ["boss-b"], createdAt: 12 }),
        card("b1", { parents: ["boss-b"], createdAt: 11 }),
        card("boss-a", { title: "Ship A", createdAt: 20 }),
        card("a-z", { parents: ["boss-a"], createdAt: 5 }),
        card("a-y", { parents: ["boss-a"], createdAt: 5 }),
        card("loose-2", { createdAt: 9 }),
        card("loose-1", { createdAt: 8 }),
      ],
      members,
    });
    expect(j.worlds.map((w) => w.name)).toEqual(["Open road", "Ship A", "Ship B"]);
    expect(j.worlds.map((w) => w.nodes.map((n) => n.id))).toEqual([["loose-1", "loose-2"], ["a-y", "a-z", "boss-a"], ["b1", "b2", "boss-b"]]);
    expect(j.worlds.flatMap((w) => w.nodes).map((n) => n.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it("puts a card with several parents in the world of the parent created first", () => {
    const j = buildJourney({ cards: [card("late", { createdAt: 50 }), card("early", { createdAt: 10 }), card("kid", { parents: ["late", "early"], createdAt: 60 })], members });
    expect(j.worlds.find((w) => w.nodes.some((n) => n.id === "kid"))!.nodes.map((n) => n.id)).toEqual(["kid", "early"]);
  });

  it("omits Open road when every card belongs to a boss, and returns no worlds for no cards", () => {
    const j = buildJourney({ cards: [card("boss"), card("kid", { parents: ["boss"] })], members });
    expect(j.worlds.map((w) => w.id)).toEqual(["world-boss"]);
    expect(buildJourney({ cards: [], members })).toEqual({ worlds: [], heroes: [{ memberId: "atlas", nodeId: null, mode: "camp" }, { memberId: "vale", nodeId: null, mode: "camp" }], totals: { levelsCleared: 0, levelsTotal: 0, bossesDefeated: 0, bossesTotal: 0, enemiesOpen: 0, cleared: 0, total: 0, percent: 0 } });
  });

  it("survives a parent cycle", () => {
    const j = buildJourney({ cards: [card("a", { parents: ["b"] }), card("b", { parents: ["a"] })], members });
    expect(j.totals.total).toBe(2);
  });
});

describe("buildJourney workflow runs", () => {
  const run = { run: "launch:r1", runName: "Launch" };
  const runCards = (): JourneyCard[] => [
    card("concept", { ...run, createdAt: 1, status: "done" }),
    card("score", { ...run, createdAt: 2, parents: ["concept"], status: "running" }),
    card("visuals", { ...run, createdAt: 3, parents: ["concept"] }),
    card("publish", { ...run, createdAt: 4, parents: ["assembly"], status: "blocked", awaitingApproval: true }),
    card("assembly", { ...run, createdAt: 5, parents: ["score", "visuals"] }),
    card("loose", { createdAt: 6 }),
  ];

  it("keeps one run in one world, steps after the steps they need, only the last step a boss", () => {
    const j = buildJourney({ cards: runCards(), members });
    expect(j.worlds.map((w) => [w.id, w.name, w.nodes.map((n) => n.id)])).toEqual([
      ["open-road", "Open road", ["loose"]],
      ["run-launch:r1", "Launch", ["concept", "score", "visuals", "assembly", "publish"]],
    ]);
    expect(j.worlds[1]!.nodes.map((n) => n.kind)).toEqual(["level", "level", "level", "level", "boss"]);
    expect(j.totals).toMatchObject({ bossesTotal: 1, levelsTotal: 5, enemiesOpen: 0 });
  });

  it("treats a card held for approval as a step ahead, not an enemy, and stands no hero on it", () => {
    const j = buildJourney({ cards: [card("gate", { status: "triage", awaitingApproval: true, labels: ["bug"], agentId: "atlas", updatedAt: 9 }), card("cut", { status: "done", agentId: "atlas", updatedAt: 1 })], members });
    expect(node(j, "gate")).toMatchObject({ kind: "level", state: "ahead" });
    expect(j.totals.enemiesOpen).toBe(0);
    expect(j.heroes.find((h) => h.memberId === "atlas")).toEqual({ memberId: "atlas", nodeId: "cut", mode: "cleared" });
  });

  it("orders worlds after the open road by their first card and gives two runs two worlds", () => {
    const j = buildJourney({
      cards: [
        card("epic", { createdAt: 5 }),
        card("part", { createdAt: 6, parents: ["epic"] }),
        card("r2", { run: "launch:r2", runName: "Launch, run 2", createdAt: 7 }),
        card("r1", { run: "launch:r1", runName: "Launch", createdAt: 1 }),
      ],
      members,
    });
    expect(j.worlds.map((w) => [w.id, w.name])).toEqual([["run-launch:r1", "Launch"], ["world-epic", "T-epic"], ["run-launch:r2", "Launch, run 2"]]);
  });

  it("builds the same journey in the runtime source the tab runs", () => {
    const runtime = new Function(TAB_RULES_SOURCE + "\nreturn buildJourney;")() as typeof buildJourney;
    expect(runtime({ cards: runCards(), members })).toEqual(buildJourney({ cards: runCards(), members }));
  });
});

describe("buildJourney heroes", () => {
  it("stands a member on its most recently updated active node", () => {
    const j = buildJourney({
      cards: [card("old", { status: "running", agentId: "atlas", updatedAt: 5 }), card("new", { status: "review", agentId: "atlas", updatedAt: 9 }), card("done", { status: "done", agentId: "atlas", updatedAt: 99 })],
      members,
    });
    expect(j.heroes[0]).toEqual({ memberId: "atlas", nodeId: "new", mode: "active" });
  });

  it("stands a member on its blocked node when nothing of its is active, ahead of its cleared ones", () => {
    const j = buildJourney({
      cards: [card("done", { status: "done", agentId: "atlas", updatedAt: 99 }), card("stuck", { status: "blocked", agentId: "atlas", updatedAt: 4 }), card("go", { status: "running", agentId: "vale" })],
      members,
    });
    expect(j.heroes).toEqual([{ memberId: "atlas", nodeId: "stuck", mode: "blocked" }, { memberId: "vale", nodeId: "go", mode: "active" }]);
  });

  it("falls back to the most recently cleared node, then to the camp", () => {
    const j = buildJourney({
      cards: [card("c1", { status: "done", agentId: "atlas", updatedAt: 3 }), card("c2", { status: "done", agentId: "atlas", updatedAt: 8 }), card("q", { status: "ready", agentId: "vale" })],
      members,
    });
    expect(j.heroes).toEqual([{ memberId: "atlas", nodeId: "c2", mode: "cleared" }, { memberId: "vale", nodeId: null, mode: "camp" }]);
  });

  it("gives one hero per standing member and none for an assignee outside the roster", () => {
    const j = buildJourney({ cards: [card("g", { status: "running", agentId: "guest" })], members });
    expect(j.heroes.map((h) => h.memberId)).toEqual(["atlas", "vale"]);
  });
});

describe("buildJourney totals", () => {
  it("counts levels, bosses, open enemies and the percent cleared", () => {
    const j = buildJourney({
      cards: [
        card("boss", { status: "done" }),
        card("l1", { parents: ["boss"], status: "done" }),
        card("l2", { parents: ["boss"], status: "running" }),
        card("l3", { status: "done" }),
        card("bug-open", { labels: ["bug"] }),
        card("bug-done", { labels: ["bug"], status: "done" }),
        card("stuck", { status: "blocked" }),
      ],
      members,
    });
    expect(j.totals).toEqual({ levelsCleared: 2, levelsTotal: 3, bossesDefeated: 1, bossesTotal: 1, enemiesOpen: 2, cleared: 4, total: 7, percent: 57 });
  });
});

describe("diffJourney", () => {
  const build = (cards: JourneyCard[]) => buildJourney({ cards, members });

  it("reports nothing on the first build", () => {
    expect(diffJourney(null, build([card("a", { status: "done" })]))).toEqual([]);
    expect(diffJourney(undefined, build([card("a", { status: "blocked" })]))).toEqual([]);
  });

  it("reports nothing when no card changed state", () => {
    const j = build([card("a", { status: "running" }), card("b", { status: "done" })]);
    expect(diffJourney(j, build([card("a", { status: "running" }), card("b", { status: "done" })]))).toEqual([]);
  });

  it("level-clear when a level reaches done, with its assignee", () => {
    const prev = build([card("a", { status: "running", agentId: "vale" })]);
    expect(diffJourney(prev, build([card("a", { status: "done", agentId: "vale" })]))).toEqual([{ type: "level-clear", cardId: "a", title: "T-a", memberId: "vale" }]);
  });

  it("boss-defeated when a parent card reaches done", () => {
    const kids = [card("k", { parents: ["boss"], status: "done" })];
    const prev = build([...kids, card("boss", { status: "review" })]);
    expect(diffJourney(prev, build([...kids, card("boss", { status: "done" })]))).toEqual([{ type: "boss-defeated", cardId: "boss", title: "T-boss" }]);
  });

  it("enemy-appeared for a card that turns blocked and for a new blocked or bug card", () => {
    const prev = build([card("a", { status: "running" })]);
    const next = build([card("a", { status: "blocked" }), card("b", { labels: ["bug"] })]);
    expect(diffJourney(prev, next).map((e) => [e.type, e.cardId])).toEqual([["enemy-appeared", "a"], ["enemy-appeared", "b"]]);
  });

  it("enemy-defeated when a blocked or bug card reaches done", () => {
    const prev = build([card("a", { status: "blocked" }), card("b", { labels: ["bug"], status: "running" })]);
    const next = build([card("a", { status: "done" }), card("b", { labels: ["bug"], status: "done" })]);
    expect(diffJourney(prev, next).map((e) => [e.type, e.cardId])).toEqual([["enemy-defeated", "a"], ["enemy-defeated", "b"]]);
  });

  it("stays quiet when a blocked card resumes and when a new card arrives already done", () => {
    const prev = build([card("a", { status: "blocked" })]);
    expect(diffJourney(prev, build([card("a", { status: "running" }), card("z", { status: "done" })]))).toEqual([]);
  });
});

describe("live data carries the card fields the journey needs", () => {
  it("passes labels, parents and createdAt from the Workboard list and drops malformed values", async () => {
    const parsed = parseSquadManifest({ schemaVersion: 1, id: "t", sharedDir: "/s/shared", privateRoot: "/s/private", coordinator: { id: "atlas" }, specialists: [{ id: "vale", domain: "d" }], ephemerals: [] });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const reply: ClawCommandResult = {
      code: 0,
      stderr: "",
      stdout: JSON.stringify({ cards: [
        { id: "boss", title: "B", status: "ready", priority: "high", updatedAt: 9, createdAt: 3, labels: ["bug", 7], parents: [] },
        { id: "kid", title: "K", status: "running", priority: "normal", updatedAt: 8, createdAt: 4, parents: ["boss"] },
        { id: "bare", title: "N", status: "ready", updatedAt: 1, labels: "bug" },
      ] }),
    };
    const live = await buildLiveData(parsed.manifest, {}, { run: async (args) => (args[0] === "workboard" ? reply : { code: 1, stdout: "", stderr: "{}" }) });
    if (!live.cards.ok) throw new Error(live.cards.reason);
    const byId = Object.fromEntries(live.cards.data.list.map((c) => [c.id, c]));
    expect(byId["boss"]).toMatchObject({ createdAt: 3, labels: ["bug"] });
    expect(byId["boss"]).not.toHaveProperty("parents");
    expect(byId["kid"]).toMatchObject({ createdAt: 4, parents: ["boss"] });
    expect(byId["bare"]).not.toHaveProperty("labels");
    expect(byId["bare"]).not.toHaveProperty("createdAt");
  });

  it("names the workflow run of a step card from its idempotency key", async () => {
    const parsed = parseSquadManifest({ schemaVersion: 1, id: "t", sharedDir: "/s/shared", privateRoot: "/s/private", coordinator: { id: "atlas" }, specialists: [], ephemerals: [], workflows: [{ id: "launch", name: "Launch", goal: "Ship the cut", steps: [{ id: "cut", title: "Cut", runner: "atlas" }] }] });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const step = (id: string, key: string) => ({ id, title: id, status: "ready", updatedAt: 1, metadata: { automation: { idempotencyKey: key } } });
    const reply: ClawCommandResult = { code: 0, stderr: "", stdout: JSON.stringify({ cards: [step("a", "clawsquads:t:launch:r1:cut"), step("b", "clawsquads:t:launch:r2:cut"), step("c", "clawsquads:other:launch:r1:cut"), { id: "d", title: "d", status: "ready", updatedAt: 1 }] }) };
    const live = await buildLiveData(parsed.manifest, {}, { run: async (args) => (args[0] === "workboard" ? reply : { code: 1, stdout: "", stderr: "{}" }) });
    if (!live.cards.ok) throw new Error(live.cards.reason);
    const byId = Object.fromEntries(live.cards.data.list.map((c) => [c.id, c]));
    expect(byId["a"]).toMatchObject({ run: "launch:r1", runName: "Launch" });
    expect(byId["b"]).toMatchObject({ run: "launch:r2", runName: "Launch, run 2" });
    expect(byId["c"]).not.toHaveProperty("run");
    expect(byId["d"]).not.toHaveProperty("run");
  });
});

describe("JOURNEY runtime", () => {
  const list = [
    { id: "c1", title: "Plan <it>", status: "done", priority: "normal", agentId: "atlas", updatedAt: 5, createdAt: 1 },
    { id: "c2", title: "Build", status: "running", priority: "high", agentId: "vale", updatedAt: 6, createdAt: 2 },
    { id: "c3", title: "Fix crash", status: "blocked", priority: "normal", updatedAt: 7, createdAt: 3 },
  ];

  it("renders focusable nodes in path order with the spoken label, skin-token art and a HUD", () => {
    const { api } = loadRuntime({ cards: okCards(list), gateway: { ok: true, data: { vale: { identity: { name: "Vale V" } } } } });
    const html = api.renderJourney() as string;
    const buttons = [...html.matchAll(/<button type="button" class="jnode ([^"]*)" data-card="([^"]*)"[^>]*aria-label="([^"]*)"/g)];
    expect(buttons.map((m) => m[2])).toEqual(["c1", "c2", "c3"]);
    expect(buttons[0]![3]).toBe("Level 1 of 2: Plan &lt;it&gt;, done, assigned to Atlas");
    expect(buttons[1]![3]).toBe("Level 2 of 2: Build, running, assigned to Vale V");
    expect(buttons[2]![3]).toBe("Enemy 1 of 1: Fix crash, blocked, unassigned");
    expect(buttons.map((m) => m[1])).toEqual(["level cleared", "level active", "enemy blocked fresh"]);
    expect(html).toContain("Levels 1/2");
    expect(html).toContain("Bosses 0/0");
    expect(html).toContain("Enemies 1");
    expect(html).toContain('aria-valuenow="1"');
    expect(html).not.toMatch(/#[0-9a-fA-F]{3,6}|<img src=/);
  });

  it("sets the percent beside the bar and the Levels, Bosses and Enemies pills with 16px icons on the HUD row", () => {
    const { api } = loadRuntime({ cards: okCards(list) });
    const html = api.renderJourney() as string;
    const hud = html.slice(html.indexOf('<div class="jhud">'), html.indexOf('<div class="jlayout">'));
    expect(hud).toMatch(/<div class="jbar"[^>]*><i style="width:\d+%"><\/i><\/div><span class="jpct">\d+%<\/span><div class="jpills">/);
    const pills = [...hud.matchAll(/<span class="pill [a-z]+">(<svg[^>]*>.*?<\/svg>)([^<]*)<\/span>/g)];
    expect(pills.map((m) => m[2])).toEqual(["Levels 1/2", "Bosses 0/0", "Enemies 1"]);
    for (const m of pills) expect(m[1]).toContain('width="16" height="16"');
  });

  it("heads the road with one tab per world: its number, name and cleared count, the current one marked", () => {
    const { api } = loadRuntime({ cards: okCards(list) });
    const html = api.renderJourney() as string;
    expect(html).toContain('<button type="button" class="jtab on" data-jworld="open-road" aria-current="true"><span class="jwnum">World 1</span><span class="jwname">Open road</span><span class="jwprog">1 of 3 cleared</span>');
    expect(PANEL_STYLE).toMatch(/\.jwname \{[^}]*font-family: var\(--font-content\); font-weight: 800; font-size: 16px/);
    expect(PANEL_STYLE).toMatch(/\.jwprog \{[^}]*color: var\(--dim\)/);
  });

  it("lays every world on one road: a gate ahead of each world, nodes in path order, the summit last", () => {
    const road = [
    { id: "l1", title: "Loose task", status: "done", priority: "normal", agentId: "atlas", updatedAt: 9, createdAt: 1 },
    { id: "k1", title: "Part one", status: "done", priority: "normal", agentId: "vale", parents: ["b1"], updatedAt: 4, createdAt: 2 },
    { id: "k2", title: "Part two", status: "running", priority: "normal", agentId: "vale", parents: ["b1"], updatedAt: 12, createdAt: 3 },
    { id: "b1", title: "Ship it", status: "todo", priority: "normal", updatedAt: 2, createdAt: 4 },
  ];
    const html = loadRuntime({ cards: okCards(road) }).api.renderJourney() as string;
    expect(html.match(/class="jstrip"/g)).toHaveLength(1);
    const stops = [...html.matchAll(/data-stop="(gate|node|summit)"/g)].map((m) => m[1]);
    expect(stops).toEqual(["gate", "node", "gate", "node", "node", "node", "summit"]);
    expect([...html.matchAll(/class="jgate ([a-z]+)" data-stop="gate" data-world="([^"]*)" data-walked="(\d)"/g)].map((m) => [m[1], m[2], m[3]])).toEqual([["cleared", "open-road", "1"], ["active", "world-b1", "1"]]);
    expect(html).toContain('<span class="jgname">Ship it</span><span class="jgprog">1 of 3 cleared</span>');
    expect(html).toContain('<span class="jgname">Summit</span><span class="jgprog">2 to go</span>');
  });

  it("draws no gate for a single world and lights the summit once every card is cleared", () => {
    const one = loadRuntime({ cards: okCards(list) }).api.renderJourney() as string;
    expect(one).not.toContain('data-stop="gate"');
    expect(one).toContain('class="jsummit" data-stop="summit" data-walked="0"');
    const won = loadRuntime({ cards: okCards([{ ...list[0], status: "done" }]) }).api.renderJourney() as string;
    expect(won).toContain('class="jsummit won" data-stop="summit" data-walked="1"');
    expect(won).toContain('<span class="jgprog">Reached</span>');
  });

  it("shows an open boss its strength: the parts of its world still open", () => {
    const road = [
    { id: "l1", title: "Loose task", status: "done", priority: "normal", agentId: "atlas", updatedAt: 9, createdAt: 1 },
    { id: "k1", title: "Part one", status: "done", priority: "normal", agentId: "vale", parents: ["b1"], updatedAt: 4, createdAt: 2 },
    { id: "k2", title: "Part two", status: "running", priority: "normal", agentId: "vale", parents: ["b1"], updatedAt: 12, createdAt: 3 },
    { id: "b1", title: "Ship it", status: "todo", priority: "normal", updatedAt: 2, createdAt: 4 },
  ];
    const boss = (cards: unknown[]) => {
      const html = loadRuntime({ cards: okCards(cards) }).api.renderJourney() as string;
      return html.slice(html.indexOf('data-card="b1"'), html.indexOf("</button>", html.indexOf('data-card="b1"')));
    };
    expect(boss(road)).toContain('<span class="jhp"><span class="jhp-bar"><i style="width:50%"></i></span>1 of 2 parts left</span>');
    expect(boss(road.map((c) => (c.id === "k2" ? { ...c, status: "done" } : c)))).toContain('<i style="width:0%"></i></span>Ready to finish</span>');
    expect(boss(road.map((c) => ({ ...c, status: "done" })))).not.toContain("jhp");
    expect(loadRuntime({ cards: okCards(list) }).api.renderJourney()).not.toContain("jhp");
  });

  it("offers the replay only once a card is cleared, and replays cleared cards oldest first", () => {
    const road = [
    { id: "l1", title: "Loose task", status: "done", priority: "normal", agentId: "atlas", updatedAt: 9, createdAt: 1 },
    { id: "k1", title: "Part one", status: "done", priority: "normal", agentId: "vale", parents: ["b1"], updatedAt: 4, createdAt: 2 },
    { id: "k2", title: "Part two", status: "running", priority: "normal", agentId: "vale", parents: ["b1"], updatedAt: 12, createdAt: 3 },
    { id: "b1", title: "Ship it", status: "todo", priority: "normal", updatedAt: 2, createdAt: 4 },
  ];
    const { api } = loadRuntime({ cards: okCards(road) });
    expect(api.renderJourney()).toContain('data-jreplay="1">Replay the run</button>');
    expect(loadRuntime({ cards: okCards([list[1]]) }).api.renderJourney()).not.toContain("data-jreplay");
    const order = api.journeyReplayOrder(buildJourney({ cards: road as JourneyCard[], members })) as { id: string }[];
    expect(order.map((n) => n.id)).toEqual(["k1", "l1"]);
  });

  it("labels nodes 13px bold on a pill, shows the status as a dot and a word, and keeps the road at least 440px tall", () => {
    const label = PANEL_STYLE.match(/\.jlabel \{[^}]*\}/)![0];
    for (const decl of ["font-size: 13px", "font-weight: 700", "background: color-mix(in srgb, var(--bg) 78%, transparent)", "border-radius: min(999px, calc(var(--radius) * 100))"]) expect(label).toContain(decl);
    expect(PANEL_STYLE).toMatch(/\.jtext \.pill, html\.soft \.jtext \.pill \{[^}]*background: none[^}]*font-size: 13px; font-weight: 700/);
    expect(PANEL_STYLE).toMatch(/\.jstrip \{[^}]*min-height: 440px/);
    const { api } = loadRuntime({ cards: okCards(list) });
    expect(api.renderJourney()).toContain('<span class="pill ok"><i></i>Done</span>');
  });

  it("stands each hero on its node and keeps an idle hero at the camp", () => {
    const { api } = loadRuntime({ cards: okCards(list), members: [{ id: "atlas" }, { id: "vale" }, { id: "idle" }] });
    const journey = buildJourney({ cards: list as JourneyCard[], members: [{ id: "atlas" }, { id: "vale" }, { id: "idle" }] });
    const targets = api.journeyHeroTargets(journey) as { memberId: string; nodeId: string; k: number }[];
    const at = Object.fromEntries(targets.map((t) => [t.memberId, t]));
    expect([at["atlas"]!.nodeId, at["atlas"]!.k]).toEqual(["c1", 0]);
    expect([at["vale"]!.nodeId, at["vale"]!.k]).toEqual(["c2", 1]);
    expect([at["idle"]!.nodeId, at["idle"]!.k]).toEqual(["camp", -1]);
    expect(api.renderJourney()).toContain('data-hero="vale" data-node="c2" data-k="1"');
  });

  it("walks a hero from where it was last drawn when its node changes, across worlds too", () => {
    const { api, state } = loadRuntime({ cards: okCards(list) });
    state.journeyHeroPos["vale"] = { k: 0, x: 10, y: 20 };
    expect(api.renderJourney()).toContain('data-hero="vale" data-node="c2" data-k="1" data-slot="0" data-slots="1" data-from="0"');
    state.journeyHeroPos["vale"] = { k: 1, x: 10, y: 20 };
    expect(api.renderJourney()).toContain('data-hero="vale" data-node="c2" data-k="1" data-slot="0" data-slots="1" data-from=""');
    const worlds = [
      { id: "l1", title: "Loose", status: "done", priority: "normal", agentId: "atlas", updatedAt: 1, createdAt: 1 },
      { id: "k1", title: "Part", status: "running", priority: "normal", agentId: "vale", parents: ["b1"], updatedAt: 5, createdAt: 2 },
      { id: "b1", title: "Ship", status: "todo", priority: "normal", updatedAt: 2, createdAt: 3 },
    ];
    const next = loadRuntime({ cards: okCards(worlds) });
    next.state.journeyHeroPos["vale"] = { k: 0, x: 10, y: 20 };
    expect(next.api.renderJourney()).toContain('data-hero="vale" data-node="k1" data-k="1" data-slot="0" data-slots="1" data-from="0"');
  });

  it("shows the quest prompt with the ASSIGN TASK action when there are no cards", () => {
    const html = loadRuntime({ cards: okCards([]) }).api.renderJourney() as string;
    expect(html).toContain("No quests yet. Hand the squad its first task.");
    expect(html).toContain('data-goto="/move=assign">ASSIGN TASK</button>');
  });

  it("draws nothing of its own when the Workboard read failed", () => {
    expect(loadRuntime({ cards: { ok: false, reason: "disabled" } }).api.renderJourney()).toBe("");
  });

  it("picks one banner per poll by rank and keeps an appearing enemy quiet", () => {
    const { api } = loadRuntime({ cards: okCards([]) });
    const events = [
      { type: "enemy-appeared", cardId: "e", title: "Crash" },
      { type: "level-clear", cardId: "l", title: "Build", memberId: "vale" },
      { type: "boss-defeated", cardId: "b", title: "Ship" },
    ];
    expect(api.journeyBanner(events)).toMatchObject({ title: "BOSS DEFEATED", quiet: false });
    expect(api.journeyBanner(events.slice(0, 2))).toMatchObject({ title: "LEVEL CLEAR", quiet: false });
    expect(api.journeyBanner([{ type: "enemy-defeated", cardId: "x", title: "Crash" }])).toMatchObject({ title: "BUG SQUASHED", quiet: false });
    expect(api.journeyBanner(events.slice(0, 1))).toMatchObject({ title: "ENEMY AHEAD", sub: "Crash", quiet: true });
    expect(api.journeyBanner([])).toBeNull();
  });

  it("moves focus with Left, Right, Home and End and stops at the ends", () => {
    const { api, document } = loadRuntime({ cards: okCards([]) });
    const nodes = [{ focus: vi.fn() }, { focus: vi.fn() }, { focus: vi.fn() }];
    document.querySelectorAll = () => nodes;
    const press = (from: number, key: string) => {
      const preventDefault = vi.fn();
      api.onJourneyKeydown({ target: { closest: () => nodes[from] }, key, preventDefault });
      return preventDefault;
    };
    press(1, "ArrowRight");
    expect(nodes[2]!.focus).toHaveBeenCalledTimes(1);
    press(1, "ArrowLeft");
    expect(nodes[0]!.focus).toHaveBeenCalledTimes(1);
    press(1, "End");
    expect(nodes[2]!.focus).toHaveBeenCalledTimes(2);
    press(1, "Home");
    expect(nodes[0]!.focus).toHaveBeenCalledTimes(2);
    const atEnd = press(2, "ArrowRight");
    expect(atEnd).toHaveBeenCalled();
    expect(nodes.map((n) => n.focus.mock.calls.length)).toEqual([2, 0, 2]);
  });

  it("draws each landmark as inline SVG coloured by its state class, with no external assets", () => {
    const { api } = loadRuntime({ cards: okCards([]) });
    for (const [kind, state] of [["level", "cleared"], ["level", "ahead"], ["enemy", "ahead"], ["enemy", "blocked"], ["enemy", "cleared"], ["boss", "active"], ["boss", "cleared"]]) {
      const svg = api.journeyArt(kind, state) as string;
      expect(svg).toContain('<svg class="jart" viewBox="0 0 ' + (kind === "boss" ? "96 96" : "64 64") + '"');
      expect(svg).not.toMatch(/href=|<image|url\(|fill="|stroke="|#[0-9a-fA-F]{3,8}\b/);
    }
    expect(api.journeyArt("enemy", "ahead")).toContain('class="a-bush"');
    expect(api.journeyArt("enemy", "blocked")).not.toContain("a-bush");
    expect(api.journeyArt("boss", "cleared")).not.toContain("a-glow");
    expect(PANEL_STYLE).toMatch(/\.a-main \{ fill: var\(--jc\); \}/);
    expect(PANEL_STYLE).toMatch(/\.jnode\.cleared, \.jgate\.cleared, \.jsummit\.won \{ --jc: var\(--gold\); \}/);
  });
});

describe("JOURNEY page wiring", () => {
  it("injects the model once", () => {
    expect(PANEL_APP_SOURCE.split("function buildJourney(")).toHaveLength(2);
  });

  it("keeps JOURNEY as its own view section under Board's Tier-2 sub-tabs", () => {
    const html = renderPanelHtml({ configured: true, team: { name: "T" }, squads: [] } as never);
    expect(html).toContain('<a href="#fight">Squad</a><a href="#cabinet">Board</a>');
    expect(html).toContain('<section class="view" id="view-journey" hidden>');
    expect(html).toContain("function buildJourney(");
    expect(PANEL_APP_SOURCE).toContain('var VIEWS = ["#fight", "#journey", "#select"');
    expect(PANEL_APP_SOURCE).toContain('{ id: "journey", label: "Journey"');
  });

  it("styles only with skin tokens and turns every motion off for reduced-motion", () => {
    const css = PANEL_STYLE.slice(PANEL_STYLE.indexOf("/* journey"));
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(|rgba\(/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*animation: none !important[\s\S]*transition: none/);
    expect(css).toContain(".jstrip { max-width: 100%; overflow-x: auto;");
  });
});

describe("JOURNEY map geometry", () => {
  const rt = () => loadRuntime({ cards: okCards([]) }).api;

  it("spreads nodes evenly from 8% to 92% of the strip and keeps the track at the strip width when they fit", () => {
    const a = rt();
    expect(a.journeyNodeXs(1500, 3, 0)).toEqual({ xs: [120, 750, 1380], trackWidth: 1500, overflow: false });
    expect(a.journeyNodeXs(1000, 3, 0).xs).toEqual([90, 500, 910]);
    expect(a.journeyNodeXs(1000, 1, 0).xs).toEqual([500]);
  });

  it("never packs nodes closer than 150px and grows the track so the strip scrolls", () => {
    const a = rt();
    const lay = a.journeyNodeXs(600, 5, 0) as { xs: number[]; trackWidth: number; overflow: boolean };
    const gaps = lay.xs.slice(1).map((x, i) => x - lay.xs[i]!);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(150);
    expect(lay.overflow).toBe(true);
    expect(lay.trackWidth).toBeGreaterThan(600);
    expect(lay.trackWidth).toBe(lay.xs[4]! + 90);
  });

  it("keeps a hero's left edge 20px inside the track at the camp end and the last node", () => {
    const a = rt();
    const campCentre = a.journeyCampSlot(0, a.journeyCampWidth(1) / 2) as number;
    expect(a.journeyHeroLeft(campCentre, 1000)).toBeGreaterThanOrEqual(20);
    expect(a.journeyHeroLeft(0, 1000)).toBe(20);
    const lay = a.journeyNodeXs(1000, 3, 0) as { xs: number[]; trackWidth: number };
    const flanked = lay.xs[2]! + (a.journeyFlank(1, 64) as number);
    expect(a.journeyHeroLeft(flanked, lay.trackWidth)).toBeLessThanOrEqual(lay.trackWidth - 84);
    expect(a.journeyHeroLeft(990, 1000)).toBe(916);
    expect(a.journeyHeroLeft(500, 1000)).toBe(468);
  });

  it("starts the first node clear of the camp", () => {
    expect(rt().journeyNodeXs(1000, 2, 400).xs[0]).toBe(400);
  });

  it("keeps every road height between 45% and 70% of the strip", () => {
    const a = rt();
    for (let k = -1; k < 60; k++) {
      const y = a.journeyNodeY(k, 300) as number;
      expect(y).toBeGreaterThanOrEqual(135);
      expect(y).toBeLessThanOrEqual(210);
    }
  });

  it("wraps labels at whole words, at most two lines", () => {
    const a = rt();
    const title = "Write the release notes for the whole squad this week";
    const lines = a.journeyWrapLabel(title) as string[];
    expect(lines).toHaveLength(2);
    const words = title.split(" ");
    for (const line of lines) for (const w of line.replace("…", "").split(" ").filter(Boolean)) expect(words).toContain(w);
    expect(lines.every((l) => l.length <= 22)).toBe(true);
    expect(a.journeyWrapLabel("Journey level one")).toEqual(["Journey level one"]);
    expect(a.journeyWrapLabel("Supercalifragilisticexpialidocious")).toEqual(["Supercalifragilisticexpialidocious"]);
  });

  it("gives heroes sharing a node consecutive slots and camp heroes alternating sides of the fire", () => {
    const a = rt();
    const journey = {
      worlds: [{ id: "w", name: "W", nodes: [{ id: "n1" }] }],
      heroes: [
        { memberId: "a", nodeId: "n1", mode: "active" },
        { memberId: "b", nodeId: "n1", mode: "active" },
        { memberId: "c", nodeId: null, mode: "camp" },
        { memberId: "d", nodeId: null, mode: "camp" },
      ],
    };
    const t = a.journeyHeroTargets(journey) as { memberId: string; slot: number; slots: number; nodeId: string }[];
    expect(t.map((x) => [x.memberId, x.nodeId, x.slot, x.slots])).toEqual([["a", "n1", 0, 2], ["b", "n1", 1, 2], ["c", "camp", 0, 2], ["d", "camp", 1, 2]]);
    const c0 = a.journeyCampSlot(0, 100) as number;
    const c1 = a.journeyCampSlot(1, 100) as number;
    expect(c0).toBeLessThan(100);
    expect(c1).toBeGreaterThan(100);
    expect(a.journeyCampWidth(2)).toBeGreaterThanOrEqual(c1 - c0 + 64);
  });

  it("walks a hero through the nodes between its old and new node, from the camp too", () => {
    const a = rt();
    const anchors = [0, 1, 2, 3].map((k) => ({ x: 100 + k * 150, heroTop: 50 }));
    const pts = a.journeyWalkPoints(0, 3, anchors, { x: 550, y: 84 }, null) as { x: number }[];
    expect(pts.map((p) => p.x)).toEqual([100, 250, 400, 550]);
    expect((a.journeyWalkPoints(2, 0, anchors, { x: 100, y: 84 }, null) as { x: number }[]).map((p) => p.x)).toEqual([400, 250, 100]);
    expect((a.journeyWalkPoints(-1, 1, anchors, { x: 250, y: 84 }, { x: 40, y: 200 }) as { x: number }[]).map((p) => p.x)).toEqual([40, 100, 250]);
    expect(a.journeyWalkPoints(-1, 1, anchors, { x: 250, y: 84 }, null)).toBeNull();
  });

  it("sizes levels and enemies at 64px and bosses at 96px", () => {
    expect(rt().JOURNEY_SIZE).toEqual({ level: 64, enemy: 64, boss: 96 });
  });
});

describe("JOURNEY who's-doing-what panel", () => {
  const list = [
    { id: "c1", title: "Journey level two", status: "blocked", priority: "normal", agentId: "atlas", updatedAt: 5, createdAt: 1 },
    { id: "c2", title: "Build", status: "running", priority: "normal", agentId: "vale", updatedAt: 6, createdAt: 2 },
  ];
  const members = [{ id: "atlas" }, { id: "vale" }, { id: "idle" }];

  it("lists one row per member with what it is on, or Nothing yet.", () => {
    const { api } = loadRuntime({ cards: okCards(list), members });
    const journey = buildJourney({ cards: list as JourneyCard[], members });
    const rows = api.journeyWhoRows(journey) as { memberId: string; nodeId: string; text: string }[];
    expect(rows.map((r) => [r.memberId, r.nodeId, r.text.split(" · ")[0]])).toEqual([["atlas", "c1", "Stopped"], ["vale", "c2", "On it"], ["idle", "", "Nothing yet."]]);
  });

  it("reads Up next for a waiting card and Finished for the newest done card", () => {
    const cards = [
      { id: "w1", title: "Draft docs", status: "ready", priority: "normal", agentId: "atlas", updatedAt: 3, createdAt: 1 },
      { id: "d1", title: "Old chore", status: "done", priority: "normal", agentId: "vale", updatedAt: 4, createdAt: 2 },
      { id: "d2", title: "Newest chore", status: "done", priority: "normal", agentId: "vale", updatedAt: 9, createdAt: 3 },
    ];
    const { api } = loadRuntime({ cards: okCards(cards), members });
    const rows = api.journeyWhoRows(buildJourney({ cards: cards as JourneyCard[], members })) as { memberId: string; text: string }[];
    expect(rows.map((r) => [r.memberId, r.nodeId, r.text.split(" · ")[0]])).toEqual([["atlas", "w1", "Up next"], ["vale", "d2", "Finished"], ["idle", "", "Nothing yet."]]);
  });

  it("shows the assignee chip on a waiting card whose hero is elsewhere, and none where the hero stands", () => {
    const cards = [
      { id: "w1", title: "Draft docs", status: "ready", priority: "normal", agentId: "atlas", updatedAt: 3, createdAt: 1 },
      { id: "r1", title: "Build", status: "running", priority: "normal", agentId: "vale", updatedAt: 6, createdAt: 2 },
    ];
    const named = [{ id: "atlas", displayName: "Atlas Prime" }, { id: "vale", displayName: "Vale V" }];
    const html = loadRuntime({ cards: okCards(cards), members: named }).api.renderJourney() as string;
    const node = (id: string) => html.slice(html.indexOf('data-card="' + id + '"'), html.indexOf("</button>", html.indexOf('data-card="' + id + '"')));
    expect(node("w1")).toMatch(/Up next<\/span><span class="jwhochip"><span class="face avatar">A<\/span><span class="jwhoname">Atlas Prime<\/span>/);
    expect(node("r1")).not.toContain("jwhochip");
  });

  it("renders a focusing button only for rows that have a node", () => {
    const html = loadRuntime({ cards: okCards(list), members }).api.renderJourney() as string;
    expect(html).toContain('<button type="button" class="jrow" data-jfocus="c1">');
    expect(html).toContain('<button type="button" class="jrow" data-jfocus="c2">');
    expect(html.slice(html.indexOf('class="panel jside"'), html.indexOf('class="panel jlogp"')).match(/data-jfocus=/g)).toHaveLength(2);
    expect(html).toContain("Nothing yet.");
  });

  it("scrolls the hero's node into the middle of its strip and focuses it", () => {
    const strip = { scrollLeft: 0, clientWidth: 400 };
    const focus = vi.fn();
    const scrollIntoView = vi.fn();
    const other = { getAttribute: () => "c1", focus: vi.fn() };
    const node = { getAttribute: () => "c2", closest: () => strip, offsetLeft: 900, offsetWidth: 64, focus, scrollIntoView };
    const { api } = loadRuntime({ cards: okCards([]), document: { querySelectorAll: () => [other, node] } });
    expect(api.journeyFocusNode("c2")).toBe(true);
    expect(strip.scrollLeft).toBe(900 + 32 - 200);
    expect(focus).toHaveBeenCalledTimes(1);
    expect(other.focus).not.toHaveBeenCalled();
    expect(api.journeyFocusNode("missing")).toBe(false);
  });

  it("focuses the node when a row is activated", () => {
    const focus = vi.fn();
    const node = { getAttribute: () => "c2", closest: () => ({ scrollLeft: 0, clientWidth: 400 }), offsetLeft: 10, offsetWidth: 64, focus, scrollIntoView: vi.fn() };
    const { api } = loadRuntime({ cards: okCards([]), document: { querySelectorAll: () => [node] } });
    api.onJourneyClick({ target: { closest: () => ({ getAttribute: () => "c2" }) } });
    expect(focus).toHaveBeenCalledTimes(1);
    api.onJourneyClick({ target: { closest: () => null } });
    expect(focus).toHaveBeenCalledTimes(1);
  });
});
