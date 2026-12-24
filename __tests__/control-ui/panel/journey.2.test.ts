import { describe, expect, it, vi } from "vitest";

import { buildJourney, diffJourney, type JourneyCard } from "../../../src/tab-rules/journey.js";
import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { PANEL_STYLE } from "../../../src/control-ui/panel/panel-style.js";
import { card, members, loadRuntime, okCards } from "../../helpers/journey-runtime.js";

describe("JOURNEY battle", () => {
  const members = [
    { id: "atlas", role: "coordinator", tier: "coordinator", identity: { name: "Atlas", emoji: "A" } },
    { id: "brick", role: "builder", identity: { name: "Brick", emoji: "B" } },
    { id: "hawk", role: "reviewer", identity: { name: "Hawk", emoji: "H" } },
    { id: "scout", role: "researcher", identity: { name: "Scout", emoji: "S" } },
    { id: "nova", role: "strategist", identity: { name: "Nova", emoji: "N" } },
  ];
  const MIN = 60000;
  const NOW = 100 * MIN;
  const cards = [
    { id: "plan", title: "Plan it", status: "done", priority: "normal", agentId: "atlas", updatedAt: NOW - 50 * MIN, createdAt: 1 },
    { id: "build", title: "Build it", status: "running", priority: "normal", agentId: "brick", updatedAt: NOW - MIN, createdAt: 2, startedAt: NOW - 5 * MIN },
    { id: "check", title: "Check it", status: "review", priority: "normal", agentId: "hawk", updatedAt: NOW - 9 * MIN, createdAt: 3 },
    { id: "crash", title: "Fix the crash", status: "blocked", priority: "normal", agentId: "scout", updatedAt: NOW - 30 * MIN, createdAt: 4 },
  ];
  const heroes = (html: string) => Object.fromEntries([...html.matchAll(/<span class="jhero ([^"]*)" data-hero="([^"]*)"/g)].map((m) => [m[2], m[1]]));

  it("gives each stock role its weapon and any other role one weapon that never changes", () => {
    const { api } = loadRuntime({ cards: okCards([]), members });
    expect(members.slice(0, 4).map((m) => api.journeyHeroClass(m))).toEqual(["staff", "hammer", "blade", "bow"]);
    const own = api.journeyHeroClass(members[4]) as string;
    expect(["blade", "staff", "bow", "hammer"]).toContain(own);
    expect(api.journeyHeroClass({ id: "nova", role: "strategist" })).toBe(own);
    expect(api.journeyHeroClass({ id: "nova" })).toBe(own);
  });

  it("poses each hero by its card: fighting a running one, presenting a review, stunned by a block, standing by a cleared one, resting at the camp", () => {
    const html = loadRuntime({ cards: okCards(cards), members }).api.renderJourney() as string;
    expect(heroes(html)).toEqual({ atlas: "c-staff s-victor lead", brick: "c-hammer s-fight", hawk: "c-blade s-present", scout: "c-bow s-stunned", nova: expect.stringMatching(/^c-[a-z]+ s-rest$/) });
    const hero = (id: string) => html.slice(html.indexOf('data-hero="' + id + '"'), html.indexOf('data-hero="', html.indexOf('data-hero="' + id + '"') + 12));
    expect(hero("hawk")).toContain("e-bang");
    expect(hero("scout")).toContain("e-stars");
    expect(hero("nova")).toContain("e-zz");
    expect(hero("brick")).not.toContain("jh-emote");
    expect(hero("brick")).toContain('data-node="build"');
    expect(hero("atlas")).toContain('style="--hc:var(--gold)"');
    expect(hero("brick")).toContain('style="--hc:var(--hot)"');
    expect(html).not.toMatch(/#[0-9a-fA-F]{3,6}|<img src=/);
  });

  it("draws a running level as a foe and a level in review as a locked chest", () => {
    const { api } = loadRuntime({ cards: okCards(cards), members });
    const flag = api.journeyArt("level", "cleared") as string;
    const golem = api.journeyArt("level", "active", "running") as string;
    const chest = api.journeyArt("level", "active", "review") as string;
    expect(new Set([flag, golem, chest]).size).toBe(3);
    expect(flag).not.toContain("jfoe");
    expect(golem).toContain('class="jfoe"');
    expect(chest).toContain('class="a-ray"');
    expect(api.journeyArt("level", "ahead", "todo")).toBe(api.journeyArt("level", "ahead"));
    const html = api.renderJourney() as string;
    expect(html).toContain('class="jnode level active review" data-card="check"');
    expect(html).toContain('class="jnode level active" data-card="build"');
    for (const svg of [golem, chest]) expect(svg).not.toMatch(/href=|<image|url\(|fill="|stroke="|#[0-9a-fA-F]{3,6}/);
  });

  it("stands heroes beside their node from alternating sides, clear of the landmark and of each other", () => {
    const { api } = loadRuntime({ cards: okCards([]) });
    expect([0, 1, 2, 3].map((slot) => api.journeyFlank(slot, 64))).toEqual([-70, 70, -132, 132]);
    expect(api.journeyFlank(0, 96)).toBe(-86);
    expect(Math.abs(api.journeyFlank(1, 64)) - 64 / 2 - 64 / 2).toBeGreaterThanOrEqual(0);
  });

  it("puts a hero's feet on the road: the height of the curve the road draws between two stops", () => {
    const { api } = loadRuntime({ cards: okCards([]) });
    const p = { x: 100, y: 200 };
    const q = { x: 300, y: 260 };
    expect(api.journeySegment(p, q)).toBe("C200 200 200 260 300 260");
    const curve = (t: number) => ({ x: (1 - t) ** 3 * 100 + 3 * (1 - t) ** 2 * t * 200 + 3 * (1 - t) * t * t * 200 + t ** 3 * 300, y: (1 - t) ** 3 * 200 + 3 * (1 - t) ** 2 * t * 200 + 3 * (1 - t) * t * t * 260 + t ** 3 * 260 });
    for (const t of [0, 0.2, 0.5, 0.8, 1]) expect(Math.abs((api.journeyRoadY(p, q, curve(t).x) as number) - curve(t).y)).toBeLessThanOrEqual(1);
    expect(api.journeyRoadY(p, q, 20)).toBe(200);
    expect(api.journeyRoadY(p, q, 900)).toBe(260);
    expect(api.journeyRoadY(null, q, 150)).toBe(260);
    expect(api.journeyStandTop(230)).toBe(142);
    expect(api.journeyStandTop(40)).toBe(2);
  });

  it("reads a running card's health from how long its member's runs usually take", () => {
    const { api, state } = loadRuntime({ cards: okCards(cards), members });
    expect(api.journeyFoeHealth(NOW - 5 * MIN, 20 * MIN, NOW)).toEqual({ pct: 75, text: "5 min of about 20 min" });
    expect(api.journeyFoeHealth(NOW - 30 * MIN, 20 * MIN, NOW)).toEqual({ pct: 5, text: "30 min, past the usual 20 min" });
    expect(api.journeyFoeHealth(NOW - 1000, 20 * MIN, NOW)).toEqual({ pct: 100, text: "Just started, usually 20 min" });
    expect(api.journeyFoeHealth(undefined, 20 * MIN, NOW)).toBeNull();
    expect(api.journeyFoeHealth(NOW - 5 * MIN, undefined, NOW)).toBeNull();
    const now = vi.spyOn(Date, "now").mockReturnValue(NOW);
    try {
      expect(api.renderJourney()).not.toContain("jfoehp");
      (state.live as Record<string, unknown>)["ledger"] = { ok: true, data: { summary: { members: [{ member: "brick", medianDurationMs: 20 * MIN, toolCallsPerRun: 28.6, tokens: 172400 }] } } };
      expect(api.renderJourney()).toContain('<span class="jhp jfoehp"><span class="jhp-bar"><i style="width:75%"></i></span>5 min of about 20 min</span>');
    } finally {
      now.mockRestore();
    }
  });

  it("levels a member by the cards it cleared and reads its tools a run and tokens from the ledger", () => {
    const { api, state } = loadRuntime({ cards: okCards(cards), members });
    const journey = { worlds: [{ nodes: [{ id: "a", agentId: "atlas", state: "cleared" }, { id: "b", agentId: "atlas", state: "cleared" }, { id: "c", agentId: "atlas", state: "active" }, { id: "d", agentId: "brick", state: "cleared" }] }] };
    expect(api.journeyHeroStats("atlas", journey)).toEqual({ cls: "staff", level: 3, cleared: 2, line: "Staff" });
    (state.live as Record<string, unknown>)["ledger"] = { ok: true, data: { summary: { members: [{ member: "brick", medianDurationMs: 20 * MIN, toolCallsPerRun: 28.6, tokens: 172400 }] } } };
    expect(api.journeyHeroStats("brick", journey)).toEqual({ cls: "hammer", level: 2, cleared: 1, line: "Hammer · 29 tools a run · 172k tokens" });
    expect(api.journeyHeroStats("hawk", journey)).toMatchObject({ level: 1, line: "Blade" });
    const html = api.renderJourney() as string;
    expect(html).toContain('<span class="jlv">Lv 2</span>');
    expect(html).toContain("Hammer · 29 tools a run · 172k tokens");
  });

  it("writes the battle log newest first from the cards and the Guard, and opens the card or the Guard from a row", () => {
    const { api, state } = loadRuntime({ cards: okCards(cards), members });
    (state.live as Record<string, unknown>)["guard"] = { ok: true, data: { events: [{ at: NOW - 2 * MIN, member: "brick", binary: "/usr/bin/curl", host: "example.com", port: 443 }, { at: NOW - 70 * MIN, member: "scout", binary: "python3" }] } };
    const now = vi.spyOn(Date, "now").mockReturnValue(NOW);
    try {
      const html = api.renderJourney() as string;
      const log = html.slice(html.indexOf('class="panel jlogp"'));
      const rows = [...log.matchAll(/<li class="jl-([a-z]+)"><button type="button" class="jlrow" (data-jfocus="[^"]*"|data-move="guard")>.*?<span class="jl-text">(.*?)<\/span><span class="jl-age">(.*?)<\/span>/g)].map((m) => [m[1], m[2], m[3], m[4]]);
      expect(rows).toEqual([
        ["guard", 'data-move="guard"', "The Guard stopped Brick: curl to example.com:443", "2 min"],
        ["run", 'data-jfocus="build"', "Brick took on Build it", "5 min"],
        ["review", 'data-jfocus="check"', "Hawk finished Check it and waits for your review", "9 min"],
        ["stop", 'data-jfocus="crash"', "Fix the crash stopped Scout", "30 min"],
        ["done", 'data-jfocus="plan"', "Atlas cleared Plan it", "50 min"],
        ["guard", 'data-move="guard"', "The Guard stopped Scout: python3", "1 h"],
      ]);
    } finally {
      now.mockRestore();
    }
    const many = Array.from({ length: 12 }, (_, i) => ({ at: NOW - i * MIN - MIN, member: "brick", binary: "curl" }));
    const journey = { worlds: [] };
    const kept = api.journeyLogRows(journey, { guard: { ok: true, data: { events: many } } }, NOW) as { at: number }[];
    expect(kept).toHaveLength(8);
    expect(kept[0]!.at).toBe(NOW - MIN);
    expect(api.journeyLogRows(journey, { guard: { ok: false, reason: "x" } }, NOW)).toEqual([]);
    expect(loadRuntime({ cards: okCards([{ id: "w", title: "Wait", status: "todo", priority: "normal", updatedAt: 5, createdAt: 1 }]), members }).api.renderJourney()).not.toContain("jlogp");
  });

  it("names the boss a member is fighting across the top of the road, one lit segment per open part", () => {
    const boss = [
      { id: "k1", title: "Part one", status: "done", priority: "normal", agentId: "brick", parents: ["b1"], updatedAt: 4, createdAt: 2 },
      { id: "k2", title: "Part two", status: "running", priority: "normal", agentId: "brick", parents: ["b1"], updatedAt: 12, createdAt: 3 },
      { id: "k3", title: "Part three", status: "todo", priority: "normal", parents: ["b1"], updatedAt: 3, createdAt: 4 },
      { id: "b1", title: "Ship <it>", status: "todo", priority: "normal", updatedAt: 2, createdAt: 5 },
    ];
    const html = loadRuntime({ cards: okCards(boss), members }).api.renderJourney() as string;
    expect(html).toContain('<span class="jbh-name">Ship &lt;it&gt;</span><span class="jbh-bar"><i class="on"></i><i class="on"></i><i></i></span><span class="jbh-left">2 of 3 parts left</span>');
    expect(html.indexOf('class="jbosshud"')).toBeLessThan(html.indexOf('class="jstrip"'));
    expect(loadRuntime({ cards: okCards(cards), members }).api.renderJourney()).not.toContain("jbosshud");
  });

  it("fits a large boss into a bounded segmented bar and keeps the exact count", () => {
    const parts = Array.from({ length: 40 }, (_, index) => card("part-" + index, {
      parents: ["boss"], status: index < 30 ? "done" : "todo",
    }));
    const html = loadRuntime({ cards: okCards([...parts, card("boss", { status: "running" })]), members }).api.renderJourney() as string;
    const hud = html.match(/class="jbosshud".*?<\/div>/)?.[0] ?? "";
    expect(hud).toContain("10 of 40 parts left");
    expect(hud.match(/<i(?: class="on")?>/g)).toHaveLength(8);
    expect(hud.match(/<i class="on">/g)).toHaveLength(2);
  });

  it("paces a fight: a strike every couple of seconds, every fourth one heavy, a taunt for a stunned hero, a cheer for a winner, nothing at rest", () => {
    const { api } = loadRuntime({ cards: okCards([]) });
    expect([1, 2, 3, 4, 5, 8].map((n) => (api.journeyBattleBeat("fight", n, 0) as { move: string }).move)).toEqual(["strike", "strike", "strike", "heavy", "strike", "heavy"]);
    expect(api.journeyBattleBeat("fight", 1, 2500)).toEqual({ move: "strike", wait: 2200 });
    expect(api.journeyBattleBeat("stunned", 1, 0)).toEqual({ move: "taunt", wait: 3600 });
    expect(api.journeyBattleBeat("victor", 1, 0)).toEqual({ move: "cheer", wait: 6400 });
    expect(api.journeyBattleBeat("present", 1, 0)).toEqual({ move: "", wait: 4000 });
    expect(api.journeyBattleBeat("rest", 1, 0)).toEqual({ move: "", wait: 4000 });
  });

  it("reports distinct Guard stops read at the same time and each member's token gain", () => {
    const { api } = loadRuntime({ cards: okCards([]) });
    const marks = { guardSeen: null, tokens: null as Record<string, number> | null };
    const read = (events: unknown[], usage: Record<string, unknown>) => ({ guard: { ok: true, data: { events } }, usage: { ok: true, data: usage } });
    const first = [{ at: 10, member: "brick" }, { at: 30, member: "scout" }];
    expect(api.journeyBattleNews(marks, read(first, { brick: { tokens30d: 1000 }, scout: { tokens30d: 50 } }))).toEqual({ guard: [], tokens: [] });
    expect(marks.tokens).toEqual({ brick: 1000, scout: 50 });
    const sameTime = { at: 30, member: "scout", host: "example.com" };
    const later = { at: 45, member: "brick" };
    const second = [...first, sameTime, later];
    expect(api.journeyBattleNews(marks, read(second, { brick: { tokens30d: 1800 }, scout: { tokens30d: 50 }, hawk: { tokens30d: 7 } }))).toEqual({ guard: [sameTime, later], tokens: [{ memberId: "brick", gain: 800 }] });
    expect(api.journeyBattleNews(marks, read(second, { brick: { tokens30d: 1800 }, scout: { tokens30d: 50 }, hawk: { tokens30d: 7 } }))).toEqual({ guard: [], tokens: [] });
    expect(api.journeyBattleNews(marks, { guard: { ok: false, reason: "x" }, usage: { ok: false, reason: "x" } })).toEqual({ guard: [], tokens: [] });
  });

  it("keeps the fight's motion behind the motion gate and still under reduced motion", () => {
    const start = PANEL_STYLE.indexOf("/* journey battle");
    const css = PANEL_STYLE.slice(start, PANEL_STYLE.indexOf("/* welcome, start step"));
    expect(start).toBeGreaterThan(-1);
    expect(css).toMatch(/\.jmotion \.jhero\.s-fight \.jh-rig \{ animation: /);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.jhero \*, \.jfx \*, \.jfoe, \.jbh-bar i \{ animation: none !important; \}/);
    expect(PANEL_APP_SOURCE).toMatch(/function journeyBattleTick\(\) \{[\s\S]*?!journeyMotionOn\(\)\) \{\s*clearInterval\(b\.timer\);/);
  });
});

describe("JOURNEY theater and cut-ins", () => {
  const members = [
    { id: "atlas", role: "coordinator", tier: "coordinator", identity: { name: "Atlas", emoji: "A" } },
    { id: "brick", role: "builder", identity: { name: "Brick", emoji: "B" } },
    { id: "hawk", role: "reviewer", identity: { name: "Hawk", emoji: "H" } },
    { id: "scout", role: "researcher", identity: { name: "Scout", emoji: "S" } },
  ];
  const MIN = 60000;
  const NOW = 100 * MIN;
  const cards = [
    { id: "plan", title: "Plan it", status: "done", priority: "normal", agentId: "atlas", updatedAt: NOW - 50 * MIN, createdAt: 1 },
    { id: "build", title: "Build <it>", status: "running", priority: "normal", agentId: "brick", updatedAt: NOW - MIN, createdAt: 2, startedAt: NOW - 5 * MIN },
    { id: "check", title: "Check it", status: "review", priority: "normal", agentId: "hawk", updatedAt: NOW - 9 * MIN, createdAt: 3 },
    { id: "crash", title: "Fix the crash", status: "blocked", priority: "normal", agentId: "scout", updatedAt: NOW - 30 * MIN, createdAt: 4 },
  ];
  const road = (over: Record<string, Partial<JourneyCard>> = {}) =>
    [
      card("solo", { title: "Scout it", status: "todo", agentId: "scout", createdAt: 1 }),
      card("k1", { title: "Part one", status: "done", agentId: "brick", parents: ["b1"], createdAt: 2 }),
      card("k2", { title: "Part two", status: "todo", agentId: "brick", parents: ["b1"], createdAt: 3 }),
      card("b1", { title: "Ship <it>", status: "todo", agentId: "atlas", createdAt: 5 }),
    ].map((c) => ({ ...c, ...over[c.id] }));
  const set = (state: object, key: string, value: unknown) => { (state as Record<string, unknown>)[key] = value; };

  it("offers the theater on the HUD and, once on, draws the road between the squad's HUD and one bar of party and log", () => {
    const { api, state } = loadRuntime({ cards: okCards(cards), members });
    const off = api.renderJourney() as string;
    expect(off).toContain('data-jtheater="1" aria-pressed="false">Theater</button>');
    expect(off).toContain('<div class="jmap jmotion">');
    for (const part of ['class="jtabs"', 'class="jbelow"', "jrow-stats"]) expect(off).toContain(part);
    for (const part of ["jtheater-on", 'class="jth"', "jth-title"]) expect(off).not.toContain(part);
    set(state, "journeyTheater", true);
    const on = api.renderJourney() as string;
    expect(on).toContain('<div class="jmap jmotion jtheater-on"><div class="jhud"><span class="jth-title">No squad</span><div class="jbar"');
    expect(on).toContain('data-jtheater="1" aria-pressed="true">Exit theater</button>');
    for (const part of ['class="jtabs"', 'class="jbelow"', "jrow-stats", "jlogp"]) expect(on).not.toContain(part);
    expect(on.indexOf('class="jstrip"')).toBeLessThan(on.indexOf('<div class="jth">'));
    const bar = on.slice(on.indexOf('<div class="jth">'));
    expect([...bar.matchAll(/class="jrow-name">([^<]*)</g)].map((m) => m[1])).toEqual(["Atlas", "Brick", "Hawk", "Scout"]);
    expect([...bar.matchAll(/<li class="jl-[a-z]+">/g)]).toHaveLength(3);
    expect(bar).toContain('<button type="button" class="jrow" data-jfocus="build">');
    set(state, "view", "#fight");
    expect(api.renderJourney()).not.toContain("jtheater-on");
  });

  it("opens from its button and closes on Escape, leaving Escape to an open drawer", () => {
    const render = vi.fn();
    const { api, state } = loadRuntime({ cards: okCards(cards), members, render, document: { getElementById: () => null } });
    api.onJourneyClick({ target: { closest: (selector: string) => (selector === "[data-jtheater]" ? {} : null) } });
    expect(state).toMatchObject({ journeyTheater: true });
    expect(render).toHaveBeenCalledTimes(1);
    const escape = { key: "Escape", target: { closest: () => null }, preventDefault: vi.fn() };
    set(state, "cardView", "build");
    api.onJourneyKeydown(escape);
    expect(state).toMatchObject({ journeyTheater: true });
    set(state, "cardView", "");
    set(state, "journeyReplay", {});
    render.mockImplementation(() => expect(state).toMatchObject({ journeyReplay: null }));
    api.onJourneyKeydown(escape);
    expect(state).toMatchObject({ journeyTheater: false });
    expect(escape.preventDefault).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenCalledTimes(2);
    api.onJourneyKeydown(escape);
    expect(render).toHaveBeenCalledTimes(2);
  });

  it("fits the road inside short arenas and caps large ones at three times its size", () => {
    const { api } = loadRuntime({ cards: okCards([]) });
    expect([440, 880, 748, 100, 4000].map((h) => api.journeyTheaterScale(h))).toEqual([1, 2, 1.7, 100 / 440, 3]);
    expect(PANEL_APP_SOURCE).toContain('arena.style.setProperty("--jk", String(journeyTheaterScale(arena.clientHeight)))');
    expect(PANEL_STYLE).toMatch(/\.jtheater-on \.jstrip \{ width: calc\(100% \/ var\(--jk, 1\)\);[^}]*transform: scale\(var\(--jk, 1\)\); transform-origin: 0 0;/);
  });

  it("frames the fights in road order, one a turn, and falls back to a review, a stopped card, a winner", () => {
    const { api } = loadRuntime({ cards: okCards([]) });
    const at = (memberId: string, nodeId: string, mode: string, status: string, k: number) => ({ memberId, nodeId, mode, status, k });
    const camp = at("f", "camp", "camp", "", -1);
    const targets = [at("a", "n3", "active", "running", 3), at("b", "n1", "active", "running", 1), at("c", "n1", "active", "running", 1), at("d", "n2", "active", "review", 2), at("e", "n0", "blocked", "blocked", 0), camp];
    expect([0, 1, 2, 3].map((turn) => api.journeyCameraPick(targets, turn))).toEqual(["n1", "n3", "n1", "n3"]);
    expect(api.journeyCameraPick(targets.slice(3), 5)).toBe("n2");
    expect(api.journeyCameraPick(targets.slice(4), 0)).toBe("n0");
    expect(api.journeyCameraPick([at("g", "won", "cleared", "done", 4), camp], 0)).toBe("won");
    expect(api.journeyCameraPick([camp], 0)).toBe("");
  });

  it("earns a VS for each card a member took since the read before and a K.O. first for a boss that fell, three at most", () => {
    const { api, state } = loadRuntime({ cards: okCards([]), members });
    set(state.live, "ledger", { ok: true, data: { summary: { members: [{ member: "brick", medianDurationMs: 20 * MIN }] } } });
    const marks = { running: null };
    const read = (over: Record<string, Partial<JourneyCard>>) => buildJourney({ cards: road(over), members });
    expect(api.journeyCutNews(marks, read({ solo: { status: "running" } }), [])).toEqual([]);
    const taken = read({ solo: { status: "running" }, k2: { status: "running" } });
    expect(api.journeyCutNews(marks, taken, [])).toEqual([{ kind: "vs", cardId: "k2", memberId: "brick", title: "Part two", foe: "level", sub: "Level 3 of 3 · usually 20 min" }]);
    expect(api.journeyCutNews(marks, taken, [])).toEqual([]);
    const handed = read({ solo: { status: "running" }, k2: { status: "running", agentId: "hawk" } });
    expect(api.journeyCutNews(marks, handed, [])).toEqual([{ kind: "vs", cardId: "k2", memberId: "hawk", title: "Part two", foe: "level", sub: "Level 3 of 3" }]);
    const fell = read({ solo: { status: "todo" }, k2: { status: "done", agentId: "hawk" }, b1: { status: "done" } });
    expect(api.journeyCutNews(marks, fell, diffJourney(handed, fell))).toEqual([{ kind: "ko", cardId: "b1", memberId: "atlas", title: "Ship <it>", foe: "boss", sub: "Boss 1 of 1 · 2 of 2 parts cleared" }]);
    const again = read({ solo: { status: "running" }, k2: { status: "done", agentId: "hawk" }, b1: { status: "done" } });
    expect(api.journeyCutNews(marks, again, [])).toEqual([{ kind: "vs", cardId: "solo", memberId: "scout", title: "Scout it", foe: "level", sub: "Level 1 of 3" }]);
    const many = Array.from({ length: 5 }, (_, i) => card("m" + i, { status: "running", agentId: "brick", createdAt: i }));
    const crowd = { running: {} };
    expect(api.journeyCutNews(crowd, buildJourney({ cards: many, members }), [])).toHaveLength(3);
    expect(Object.keys(crowd.running)).toHaveLength(5);
  });

  it("opens the theater on the fight its camera frames, and on nothing when no card runs", () => {
    const { api } = loadRuntime({ cards: okCards([]), members });
    expect(api.journeyCutIntro(buildJourney({ cards: road({ k2: { status: "running" } }), members }))).toEqual([{ kind: "vs", cardId: "k2", memberId: "brick", title: "Part two", foe: "level", sub: "Level 3 of 3" }]);
    expect(api.journeyCutIntro(buildJourney({ cards: road(), members }))).toEqual([]);
  });

  it("draws a cut-in from the member, the card and skin tokens: VS with the member's weapon and level, K.O. with who beat the boss", () => {
    const { api } = loadRuntime({ cards: okCards(cards), members });
    const journey = buildJourney({ cards: road({ k2: { status: "running" } }), members });
    const vs = api.journeyCutMarkup({ kind: "vs", cardId: "k2", memberId: "brick", title: "Build <it>", foe: "level", sub: "Level 3 of 3 · usually 20 min" }, journey) as string;
    expect(vs).toContain('<div class="jcut k-vs f-level" data-cut="k2" aria-live="polite" style="--hc:var(--hot)">');
    expect(vs).toContain('<b class="jcut-name">Brick</b><span class="jcut-sub">Hammer · Lv 2</span></span><span class="jcut-face face">B</span>');
    expect(vs).toContain('<div class="jcut-mid">VS</div>');
    expect(vs).toContain('<b class="jcut-name">Build &lt;it&gt;</b><span class="jcut-sub">Level 3 of 3 · usually 20 min</span>');
    const ko = api.journeyCutMarkup({ kind: "ko", cardId: "b1", memberId: "", title: "Ship <it>", foe: "boss", sub: "Boss 1 of 1 · 2 of 2 parts cleared" }, journey) as string;
    expect(ko).toContain('<div class="jcut k-ko f-boss" data-cut="b1" aria-live="polite" style="--hc:var(--gold)">');
    expect(ko).toContain('<b class="jcut-name">The squad</b><span class="jcut-sub">Beat the boss</span></span></div><div class="jcut-mid">K.O.</div>');
    expect(ko).toContain('<b class="jcut-name">Ship &lt;it&gt;</b>');
    for (const html of [vs, ko]) expect(html).not.toMatch(/#[0-9a-fA-F]{3,6}|href=|url\(|fill="|stroke="/);
  });

  it("takes a boss's fall from the banner only while the Journey is in view, moving and not replaying", () => {
    const fall = [{ type: "level-clear", cardId: "c" }, { type: "boss-defeated", cardId: "b" }];
    const { api, state } = loadRuntime({ cards: okCards([]) });
    expect(api.journeyCutTakes(fall)).toBe(true);
    expect(api.journeyCutTakes(fall.slice(0, 1))).toBe(false);
    set(state, "journeyReplay", {});
    expect(api.journeyCutTakes(fall)).toBe(false);
    set(state, "journeyReplay", null);
    set(state, "view", "#fight");
    expect(api.journeyCutTakes(fall)).toBe(false);
    const still = loadRuntime({ cards: okCards([]), window: { matchMedia: () => ({ matches: true }), addEventListener: () => {} } });
    expect(still.api.journeyCutTakes(fall)).toBe(false);
    expect(PANEL_APP_SOURCE).toContain("victory(mode, null, banner, journeyCutTakes(journeyEvents))");
  });

  it("lays the theater over the page under the drawer, and plays a cut-in only behind the motion gate", () => {
    const start = PANEL_STYLE.indexOf("/* journey theater");
    const css = PANEL_STYLE.slice(start, PANEL_STYLE.indexOf("/* journey edge markers"));
    expect(start).toBeGreaterThan(PANEL_STYLE.indexOf("/* journey battle"));
    const layer = Number(/\.jtheater-on \{ position: fixed; inset: 0; z-index: (\d+);/.exec(css)![1]);
    expect(layer).toBeGreaterThan(Number(/\.views \{[^}]*z-index: (\d+)/.exec(PANEL_STYLE)![1]));
    expect(layer).toBeLessThan(Number(/#drawer \{[^}]*z-index: (\d+)/.exec(PANEL_STYLE)![1]));
    const moving = css.split("\n").filter((l) => /\banimation:/.test(l) && !/animation: none/.test(l));
    expect(moving.length).toBeGreaterThan(4);
    for (const line of moving) expect(line).toMatch(/^\.jmotion \.jcut/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.jcut, \.jcut \*[^}]*animation: none !important;/);
    expect(PANEL_APP_SOURCE).toMatch(/function journeyCutShow\(view, cut\) \{[\s\S]*?!journeyMotionOn\(\)\) return 0;/);
  });
});

describe("JOURNEY edge markers and fight sounds", () => {
  const members = [
    { id: "atlas", role: "coordinator", tier: "coordinator", identity: { name: "Atlas", emoji: "A" } },
    { id: "brick", role: "builder", identity: { name: "Brick", emoji: "B" } },
    { id: "hawk", role: "reviewer", identity: { name: "Hawk", emoji: "H" } },
    { id: "scout", role: "researcher", identity: { name: "Scout", emoji: "S" } },
  ];
  const cards = [
    { id: "a", title: "Plan <it>", status: "running", priority: "normal", agentId: "atlas", updatedAt: 9, createdAt: 1 },
    { id: "b", title: "Build", status: "running", priority: "normal", agentId: "brick", updatedAt: 8, createdAt: 2 },
    { id: "c", title: "Check", status: "review", priority: "normal", agentId: "hawk", updatedAt: 7, createdAt: 3 },
    { id: "d", title: "Dig", status: "running", priority: "normal", agentId: "scout", updatedAt: 6, createdAt: 4 },
  ];
  const journeyOf = () => buildJourney({ cards: cards as unknown as JourneyCard[], members });
  const set = (state: object, key: string, value: unknown) => { (state as Record<string, unknown>)[key] = value; };
  /** A road 400 wide showing its first 400px, with the cards a, b and d standing at 100, 900 and 1500. */
  const roadView = () => {
    const strip = { scrollLeft: 0, clientWidth: 400, scrollTo: vi.fn() };
    const attrs: Record<string, string> = {};
    const box = { innerHTML: "", getAttribute: (name: string) => attrs[name] ?? null, setAttribute: (name: string, value: string) => { attrs[name] = value; } };
    const lefts: Record<string, number> = { a: 100, b: 900, d: 1500 };
    const nodes = Object.keys(lefts).map((id) => ({ id, offsetLeft: lefts[id]!, offsetWidth: 80, getAttribute: (name: string) => (name === "data-card" ? id : null), focus: vi.fn(), scrollIntoView: vi.fn() }));
    const button = { focus: vi.fn() };
    const view = {
      querySelector: (selector: string) => ({ ".jstrip": strip, ".jmarks": box, "[data-jtheater]": button })[selector] ?? null,
      querySelectorAll: (selector: string) => (selector === ".jnode" ? nodes : []),
    };
    return { strip, box, nodes, button, view };
  };
  const chips = (html: string, col: string) => {
    const part = new RegExp('<div class="jmarks-col ' + col + '">(.*?)</div>').exec(html);
    return part ? [...part[1]!.matchAll(/data-jmark="([^"]*)"/g)].map((m) => m[1]) : [];
  };

  it("puts the off-screen fight shortcuts before the road in keyboard order", () => {
    const { api } = loadRuntime({ cards: okCards(cards), members });
    const html = api.renderJourney();
    expect(html).toContain('<div class="jmarks" role="group" aria-label="Fights out of view"></div>');
    expect(html.indexOf('class="jmarks"')).toBeLessThan(html.indexOf('class="jstrip"'));
  });

  it("says which side of the view a point on the road lies", () => {
    const { api } = loadRuntime();
    expect([99, 100, 500, 501].map((centre) => api.journeyEdgeSide(100, 400, centre))).toEqual([-1, 0, 0, 1]);
  });

  it("marks only fights, one per card, the nearest first and at most three a side", () => {
    const { api } = loadRuntime({ cards: okCards(cards), members });
    expect(api.journeyEdgeFights(api.journeyHeroTargets(journeyOf())).map((f: { cardId: string; memberId: string }) => f.cardId + ":" + f.memberId)).toEqual(["a:atlas", "b:brick", "d:scout"]);
    const shared = [
      { memberId: "x", nodeId: "n", mode: "active", status: "running", k: 2 },
      { memberId: "y", nodeId: "n", mode: "active", status: "running", k: 2 },
      { memberId: "z", nodeId: "camp", mode: "camp", status: "", k: -1 },
      { memberId: "w", nodeId: "m", mode: "active", status: "running", k: 0 },
    ];
    expect(api.journeyEdgeFights(shared)).toEqual([{ cardId: "m", memberId: "w", k: 0 }, { cardId: "n", memberId: "x", k: 2 }]);
    const fights = [0, 1, 2, 3, 4, 5, 6].map((k) => ({ cardId: "f" + k, memberId: "m" + k, k }));
    const marks = api.journeyEdgeMarks(fights, { f0: -1, f1: -1, f2: -1, f3: -1, f4: 0, f5: 1, f6: 1 });
    expect(marks.left.map((f: { cardId: string }) => f.cardId)).toEqual(["f3", "f2", "f1"]);
    expect(marks.right.map((f: { cardId: string }) => f.cardId)).toEqual(["f5", "f6"]);
  });

  it("draws a chip with the fighter, the card and an arrow toward the fight, escaped", () => {
    const { api } = loadRuntime({ cards: okCards(cards), members });
    const html = api.journeyEdgesMarkup({ left: [{ cardId: "a", memberId: "atlas", k: 0 }], right: [{ cardId: "d", memberId: "scout", k: 3 }] }, journeyOf()) as string;
    expect(html).toMatch(/^<div class="jmarks-col e-l"><button type="button" class="jmark" data-jmark="a" style="--hc:var\(--[a-z]+\)" aria-label="Show Atlas fighting Plan &lt;it&gt;"><span class="jmark-arrow" aria-hidden="true">‹<\/span><span class="jmark-face face" aria-hidden="true">A<\/span>/);
    expect(html).toContain('<span class="jmark-name">Atlas</span><span class="jmark-what">Plan &lt;it&gt;</span>');
    expect(html).toMatch(/<div class="jmarks-col e-r"><button type="button" class="jmark" data-jmark="d"[^>]*aria-label="Show Scout fighting Dig">.*<span class="jmark-what">Dig<\/span><\/span><span class="jmark-arrow" aria-hidden="true">›<\/span><\/button><\/div>$/);
    expect(api.journeyEdgesMarkup({ left: [], right: [] }, journeyOf())).toBe("");
  });

  it("keeps the chips in step with the road: drawn when a fight is out of view, gone when it is back, none in a replay", () => {
    const loadAvatars = vi.fn();
    const { api, state } = loadRuntime({ cards: okCards(cards), members, loadAvatars });
    const { strip, box, view } = roadView();
    set(state, "journey", journeyOf());
    api.journeyEdgesSync(view);
    expect([chips(box.innerHTML, "e-l"), chips(box.innerHTML, "e-r")]).toEqual([[], ["b", "d"]]);
    strip.scrollLeft = 800;
    api.journeyEdgesSync(view);
    expect([chips(box.innerHTML, "e-l"), chips(box.innerHTML, "e-r")]).toEqual([["a"], ["d"]]);
    expect(loadAvatars).toHaveBeenNthCalledWith(2, box);
    box.innerHTML = "kept";
    api.journeyEdgesSync(view);
    expect(box.innerHTML).toBe("kept");
    set(state, "journeyReplay", {});
    api.journeyEdgesSync(view);
    expect(box.innerHTML).toBe("");
    set(state, "journeyReplay", null);
    strip.clientWidth = 0;
    box.innerHTML = "hidden";
    api.journeyEdgesSync(view);
    expect(box.innerHTML).toBe("hidden");
  });

  it("brings the road to a chip's fight and gives its card focus without the focus scroll", () => {
    const { strip, nodes, view } = roadView();
    const { api, listeners } = loadRuntime({ cards: okCards(cards), members, document: { getElementById: () => view } });
    const dig = nodes.find((n) => n.id === "d")!;
    dig.focus = vi.fn(() => listeners.focusin!({ target: { closest: () => dig } }));
    api.onJourneyClick({ target: { closest: (selector: string) => (selector === "[data-jmark]" ? { getAttribute: () => "d" } : null) } });
    expect(dig.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(dig.scrollIntoView).not.toHaveBeenCalled();
    expect(strip.scrollTo).toHaveBeenCalledWith({ left: 1340, behavior: "smooth" });
    listeners.focusin!({ target: { closest: () => dig } });
    expect(dig.scrollIntoView).toHaveBeenCalledOnce();
  });

  it("holds the theater camera on a chip's fight and leaves focus on the theater button", () => {
    const { strip, nodes, button, view } = roadView();
    const { api, state } = loadRuntime({ cards: okCards(cards), members, document: { getElementById: () => view } });
    const cam = { turn: 0, at: 0, hold: 0, node: "a" };
    set(state, "journeyTheater", true);
    set(state, "journeyBattle", { cam });
    const before = Date.now();
    api.onJourneyClick({ target: { closest: (selector: string) => (selector === "[data-jmark]" ? { getAttribute: () => "b" } : null) } });
    expect(cam.node).toBe("b");
    expect(cam.hold).toBeGreaterThanOrEqual(before + 7000);
    expect(strip.scrollTo).toHaveBeenCalledWith({ left: 740, behavior: "smooth" });
    expect(button.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(nodes.find((n) => n.id === "b")!.focus).not.toHaveBeenCalled();
  });

  it("sounds a blow on a foe in view with its weapon's sound, and none for a foe out of view", () => {
    const heard: string[] = [];
    const { api } = loadRuntime({ playSfx: (kind) => { heard.push(kind); return true; } });
    const track = { querySelector: () => null, parentNode: { scrollLeft: 0, clientWidth: 400, classList: { add: vi.fn(), remove: vi.fn() } } };
    const foe = (offsetLeft: number, isConnected = true) => ({ isConnected, parentNode: {}, querySelector: () => null, offsetLeft, offsetWidth: 80, offsetTop: 0, offsetHeight: 80 });
    api.journeyImpact(track, foe(100), 1, "var(--cyan)", false, "slash", "strike");
    api.journeyImpact(track, foe(900), 1, "var(--cyan)", true, "slash", "heavy");
    api.journeyImpact(track, foe(100), 1, "var(--cyan)", false, "ring", "orb");
    api.journeyImpact(track, foe(100), 1, "var(--cyan)", false, "slash");
    api.journeyImpact(track, foe(100, false), 1, "var(--cyan)", false, "slash", "strike");
    expect(heard).toEqual(["strike", "orb"]);
    expect(PANEL_APP_SOURCE).toMatch(/journeyImpact\(track, node, dir, tone, heavy, "slash", heavy \? "heavy" : "strike"\)/);
    expect(PANEL_APP_SOURCE).toMatch(/journeyImpact\(track, node, dir, tone, heavy, cls === "staff" \? "ring" : "slash", cls === "staff" \? "orb" : "arrow"\)/);
  });

  it("plays a cut-in's sting: VS for a card taken, K.O. for a fallen boss, none while motion is off", () => {
    const stage = () => {
      const arena = { querySelector: () => null, appendChild: vi.fn() };
      const view = { querySelector: (selector: string) => (selector === ".jarena" ? arena : null), querySelectorAll: () => [] };
      return { arena, view, document: { createElement: () => ({ innerHTML: "", firstChild: { remove: vi.fn() } }) } };
    };
    const vs = { kind: "vs", cardId: "a", memberId: "atlas", title: "Plan", foe: "level", sub: "Level 1 of 4" };
    const ko = { kind: "ko", cardId: "d", memberId: "scout", title: "Dig", foe: "boss", sub: "Boss 1 of 1" };
    vi.useFakeTimers();
    try {
      const heard: string[] = [];
      const on = stage();
      const live = loadRuntime({ cards: okCards(cards), members, document: on.document, playSfx: (kind) => { heard.push(kind); return true; } });
      set(live.state, "journey", journeyOf());
      expect(live.api.journeyCutShow(on.view, vs)).toBe(2600);
      expect(live.api.journeyCutShow(on.view, ko)).toBe(2600);
      expect(heard).toEqual(["vs", "ko"]);
      expect(on.arena.appendChild).toHaveBeenCalledTimes(2);
      const off = stage();
      const still = loadRuntime({ cards: okCards(cards), members, document: off.document, window: { matchMedia: () => ({ matches: true }) }, playSfx: (kind) => { heard.push(kind); return true; } });
      set(still.state, "journey", journeyOf());
      expect(still.api.journeyCutShow(off.view, vs)).toBe(0);
      expect(heard).toEqual(["vs", "ko"]);
      expect(off.arena.appendChild).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("pulses the chips only with motion on, over the road and under a cut-in", () => {
    const start = PANEL_STYLE.indexOf("/* journey edge markers");
    const css = PANEL_STYLE.slice(start, PANEL_STYLE.indexOf("/* welcome, start step"));
    expect(start).toBeGreaterThan(PANEL_STYLE.indexOf("/* journey theater"));
    const layer = Number(/\.jmarks \{ position: absolute; inset: 0; z-index: (\d+); pointer-events: none; \}/.exec(css)![1]);
    expect(layer).toBeGreaterThan(Number(/\.jhero \{[^}]*z-index: (\d+)/.exec(PANEL_STYLE)![1]));
    expect(layer).toBeLessThan(Number(/\.jcut \{[^}]*z-index: (\d+)/.exec(PANEL_STYLE)![1]));
    expect(css).toMatch(/\.jmark \{[^}]*pointer-events: auto;/);
    const moving = css.split("\n").filter((l) => /\banimation:/.test(l) && !/animation: none/.test(l));
    expect(moving).toHaveLength(3);
    for (const line of moving) expect(line).toMatch(/^\.jmotion \.(jmark|e-[lr] \.jmark-arrow) /);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{ \.jmark, \.jmark-arrow \{ animation: none !important; \} \}/);
  });
});
