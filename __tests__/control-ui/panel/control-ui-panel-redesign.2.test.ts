import { describe, expect, it } from "vitest";

import { LIBRARY_APP_SOURCE } from "../../../src/control-ui/library/library-app.js";
import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { PANEL_STYLE } from "../../../src/control-ui/panel/panel-style.js";
import { extractFunction, extractFunctions as fns } from "../../helpers/runtime-source.js";

const run = (params: string[], values: unknown[], body: string) => new Function(...params, body)(...values);

describe("camp scene", () => {
  const journeyVars = ["JOURNEY_ROLE_CLASS", "JOURNEY_CLASSES", "JOURNEY_CONFETTI_TOKENS"].map((name) => new RegExp("var " + name + " = [^\\n]+").exec(PANEL_APP_SOURCE)![0]).join("\n");
  const mk = (count: number, ephemerals: string[], live: unknown, unprovisioned: string[] = [], roles: string[] = []) => {
    const ids = Array.from({ length: count }, (_, n) => "m" + n);
    const snapshot = {
      manifest: { coordinator: { id: "m0" }, specialists: ids.slice(1).map((id) => ({ id })) },
      members: ids.map((id, n) => ({ id, displayName: "Name " + n, tier: n === 0 ? "coordinator" : "specialist", provisioned: !unprovisioned.includes(id), ...(roles[n] ? { role: roles[n] } : {}) })),
      ephemerals: ephemerals.map((id) => ({ id })),
    };
    return run(
      ["state", "SNAPSHOT"],
      [{ live, catalog: null }, snapshot],
      journeyVars + "\n" + fns(PANEL_APP_SOURCE, [
        "findMember", "journeyHash", "journeyHeroClass", "journeyHeroTone", "journeyHeroLead", "journeyWeaponArt", "journeyHeroBody", "journeyHeroFigure", "journeyEmote", "journeyMotionOn", "campStance",
        "esc", "faceMarkup", "manifestSpecialist", "workspaceBasename", "memberCard", "memberStatus", "cardRoleLine", "capitalize", "firstCardOf",
        "memberActivity", "campBubbleRows", "campSlots", "campStars", "skyBackdropMarkup", "skyGroundColour", "flamePath", "campFireMarkup", "campTreesMarkup", "campTentsMarkup", "campEmbersMarkup", "campmateMarkup", "batonHolder", "campBatonMarkup", "campSceneMarkup", "campEntries", "firstClassIds",
      ]) + "\nreturn { scene: function () { return campSceneMarkup(campEntries()); }, stars: campStars };",
    ) as { scene: () => string; stars: () => string };
  };
  const board = (list: unknown[], gateway: unknown = { ok: false }) => ({ gateway, cards: { ok: true, data: { list, byMember: {} } } });

  it("stands one campmate per first-class member and none for on-demand specialists", () => {
    const html = mk(3, ["scribe", "scout"], board([])).scene();
    expect(html.match(/class="campmate/g)).toHaveLength(3);
    expect(html).not.toContain("/node=scribe");
    expect(html).toContain('aria-label="The squad at camp"');
  });

  it("shows a running member's card in a cyan bubble and bobs it; a blocked one reads Stuck", () => {
    const html = mk(3, [], board([{ id: "c1", title: "Build the hero", status: "running", agentId: "m1" }, { id: "c2", title: "Fix login", status: "blocked", agentId: "m2" }])).scene();
    expect(html).toContain('<span class="cm-bubble running"><span class="t">On: Build the hero</span></span>');
    expect(html).toContain('<span class="cm-bubble blocked"><span class="t">Stuck: Fix login</span></span>');
  });

  it("reads a review card's bubble as Needs review", () => {
    const html = mk(2, [], board([{ id: "c1", title: "Check the copy", status: "review", agentId: "m1" }])).scene();
    expect(html).toContain('<span class="cm-bubble review"><span class="t">Needs review: Check the copy</span></span>');
    expect(html).not.toContain("Reviewing:");
  });

  it("keeps the running and blocked bubbles: the running one bobs", () => {
    const html = mk(3, [], board([{ id: "c1", title: "Build the hero", status: "running", agentId: "m1" }, { id: "c2", title: "Fix login", status: "blocked", agentId: "m2" }])).scene();
    expect(html).toMatch(/class="campmate on"[^>]*data-goto="\/node=m1"/);
    expect(html).not.toMatch(/class="campmate on"[^>]*data-goto="\/node=m2"/);
    expect(html).toContain("Name 1, Specialist, working on “Build the hero”");
    expect(html).toContain("Name 0, Coordinator, at camp");
  });

  it("stands each member as its Journey fighter: its role's weapon, the coordinator caped, facing the fire, in the stance of its card", () => {
    const html = mk(4, [], board([{ id: "c1", title: "Build the hero", status: "running", agentId: "m1" }, { id: "c2", title: "Check the copy", status: "review", agentId: "m2" }, { id: "c3", title: "Fix login", status: "blocked", agentId: "m3" }]), [], ["coordinator", "builder", "reviewer", "researcher"]).scene();
    expect(html).toContain('<section class="camp jmotion" aria-label="The squad at camp">');
    const fighter = (id: string) => new RegExp('style="left:(\\d+)%" data-goto="/node=' + id + '".*?<span class="(jhero cm-hero[^"]*)" data-camper="' + id + '" data-stance="([a-z]+)" data-class="([a-z]+)" style="--hc:var\\(--[a-z]+\\)" aria-hidden="true">(.*?)</button>').exec(html)!.slice(1, 6);
    const [restLeft, restClass, restStance, restWeapon, restBody] = fighter("m0");
    expect([restLeft, restClass, restStance, restWeapon]).toEqual(["60", "jhero cm-hero c-staff s-rest lead left", "rest", "staff"]);
    expect(restBody).toContain('class="h-cape"');
    expect(restBody).toContain('class="jh-emote e-zz"');
    expect(fighter("m1").slice(0, 4)).toEqual(["40", "jhero cm-hero c-hammer s-fight", "fight", "hammer"]);
    expect(fighter("m2").slice(0, 4)).toEqual(["72", "jhero cm-hero c-blade s-present left", "present", "blade"]);
    expect(fighter("m3").slice(0, 4)).toEqual(["28", "jhero cm-hero c-bow s-stunned", "stunned", "bow"]);
    for (const id of ["m1", "m2", "m3"]) expect(fighter(id)[4]).not.toContain("jh-emote");
    expect(html.match(/class="jh-head face"/g)).toHaveLength(4);
    expect(html).not.toContain("cm-face");
  });

  it("swings a camper with a running card on the fight's beat, and stops the beat away from the Squad view", () => {
    const swings: unknown[][] = [];
    const later: (() => void)[] = [];
    const added: { className: string }[] = [];
    const timers: unknown[][] = [];
    const cleared: unknown[] = [];
    const parts: Record<string, unknown> = { ".jh-rig": { animate: () => {} }, ".jh-arm": {}, ".jh-flip": { appendChild: (el: { className: string }) => added.push(el) } };
    const hero = { isConnected: true, getAttribute: (name: string) => ({ "data-camper": "m1", "data-class": "hammer" })[name], querySelector: (selector: string) => parts[selector] ?? null };
    const camp = { querySelectorAll: (selector: string) => (selector === '.cm-hero[data-stance="fight"]' ? [hero] : []) };
    const document = { hidden: false, querySelector: (selector: string) => (selector === "#view-fight .camp" ? camp : null), createElement: () => ({ className: "", innerHTML: "" }) };
    const state: { view: string; campTimer: unknown } = { view: "#fight", campTimer: null };
    const clock = { t: 1000 };
    const api = run(
      ["state", "document", "journeyMotionOn", "journeySwing", "journeyTimedRemove", "JOURNEY_SLASH_ART", "setTimeout", "setInterval", "clearInterval", "Date"],
      [state, document, () => true, (...args: unknown[]) => { swings.push(args); return 240; }, () => {}, "<svg></svg>", (fn: () => void) => { later.push(fn); }, (...args: unknown[]) => { timers.push(args); return 7; }, (id: unknown) => { cleared.push(id); }, { now: () => clock.t }],
      "var CAMP_BEAT_MS = 300;\n" + fns(PANEL_APP_SOURCE, ["journeyHash", "journeyBattleBeat", "campSwing", "campTick", "campSettle"]) + "\nreturn { tick: campTick, settle: campSettle };",
    ) as { tick: () => void; settle: () => void };
    api.settle();
    api.settle();
    expect(timers).toHaveLength(1);
    expect(timers[0]![1]).toBe(300);
    api.tick();
    expect(swings).toHaveLength(0);
    clock.t += 2000;
    document.hidden = true;
    api.tick();
    expect(swings).toHaveLength(0);
    document.hidden = false;
    api.tick();
    expect(swings).toEqual([[parts[".jh-rig"], parts[".jh-arm"], "hammer", false]]);
    later[0]!();
    expect(added.map((el) => el.className)).toEqual(["cm-fx jslash"]);
    clock.t += 300;
    api.tick();
    expect(swings).toHaveLength(1);
    state.view = "#journey";
    api.tick();
    expect(cleared).toEqual([7]);
    expect(state.campTimer).toBeNull();
  });

  it("keeps every member in its own seat whatever it is doing, and a ninth member becomes +1", () => {
    const html = mk(9, [], board([{ id: "c1", title: "Busy", status: "running", agentId: "m1" }])).scene();
    expect(html).toMatch(/class="campmate" style="left:60%" data-goto="\/node=m0"/);
    expect(html).toMatch(/class="campmate on" style="left:40%" data-goto="\/node=m1"/);
    expect(html).toMatch(/class="campmate" style="left:72%" data-goto="\/node=m2"/);
    expect(html).not.toContain("/node=m8");
    expect(html.match(/class="campmate/g)).toHaveLength(8);
    expect(html).toContain('<span class="camp-more">+1</span>');
  });

  it("raises every second bubble among close neighbours so two never cover each other", () => {
    const cards = [{ id: "c1", title: "A", status: "blocked", agentId: "m1" }, { id: "c2", title: "B", status: "running", agentId: "m3" }, { id: "c3", title: "C", status: "blocked", agentId: "m0" }];
    const html = mk(4, [], board(cards)).scene();
    expect(html).toContain('<span class="cm-bubble running"><span class="t">On: B</span>');
    expect(html).toContain('<span class="cm-bubble blocked hi"><span class="t">Stuck: A</span>');
    expect(html).toContain('<span class="cm-bubble blocked"><span class="t">Stuck: C</span>');
  });

  it("draws a member that is not on the gateway yet at reduced presence with a not started tag", () => {
    const html = mk(2, [], board([], { ok: true, data: { m0: { known: true } } }), ["m1"]).scene();
    expect(html).toContain("Name 1 · not started");
    expect(html).toContain('class="campmate away"');
    expect(html).not.toContain("Name 0 · not started");
  });

  it("plants seven pines on the near ridge, two tents on the ground, and six embers over the fire", () => {
    const html = mk(2, [], board([])).scene();
    expect(html.match(/class="camp-tree"/g)).toHaveLength(7);
    expect([...html.matchAll(/class="camp-tree" style="left:(\d+)%"/g)].map((m) => Number(m[1]))).toEqual([6, 14, 23, 71, 79, 88, 95]);
    expect(html.match(/class="camp-tent"/g)).toHaveLength(2);
    expect([...html.matchAll(/class="camp-tent" style="left:(\d+)%"/g)].map((m) => Number(m[1]))).toEqual([12, 88]);
    expect(html.match(/class="camp-ember"/g)).toHaveLength(6);
    expect(html).toContain('<polygon style="fill:var(--sky-pine)"');
    expect(html).toContain('<polygon style="fill:var(--sky-tent)" points="27,0 54,36 0,36"/>');
    expect(html).not.toMatch(/fill="#(150d2b|2f1f5a|1a1033)"/);
    expect([...html.matchAll(/animation-delay:([\d.]+)s/g)].map((m) => Number(m[1]))).toEqual([0, 0.4, 0.8, 1.2, 1.6, 2]);
  });

  it("paints the sky stops, hill ridges and a ground shadow under every campmate", () => {
    const html = mk(3, [], board([])).scene();
    for (const paint of ["stop-color:var(--sky-0)", "stop-color:var(--sky-4)", "fill:var(--hill-far)", "fill:var(--hill-near)"]) expect(html).toContain(paint);
    expect(html.match(/class="cm-shadow"/g)).toHaveLength(3);
  });

  it("draws the same sky in the camp and in a JOURNEY world strip: one gradient, two hills, 48 stars, the camp's ground colour", () => {
    const strip = (run([], [], "var JOURNEY_H = 300; var JOURNEY_GROUND = 48;\n" + fns(PANEL_APP_SOURCE, ["campStars", "skyBackdropMarkup", "skyGroundColour", "journeyRidge", "journeyPines", "journeyFlies", "journeyScene"]) + "\nreturn journeyScene;") as (w: number, uid: string) => string)(900, "w0");
    const camp = mk(2, [], board([])).scene();
    for (const html of [strip, camp]) {
      expect(html.match(/class="star/g)).toHaveLength(48);
      for (const paint of ["stop-color:var(--sky-0)", "stop-color:var(--sky-4)", "fill:var(--hill-far)", "fill:var(--hill-near)"]) expect(html).toContain(paint);
    }
    expect(strip).toContain('id="sky-w0"');
    expect(camp).toContain('id="sky-camp"');
    expect(strip).toContain('style="fill:var(--sky-ground)"');
    expect(camp).toContain("background:var(--sky-ground)");
    for (const name of ["--sky-0", "--sky-1", "--sky-2", "--sky-3", "--sky-4", "--hill-far", "--hill-near", "--sky-ground"]) {
      expect(PANEL_STYLE).toContain(name + ": color-mix(in srgb, var(--");
    }
    expect(strip).not.toContain("jcloud");
  });

  it("places 48 stars the same way on every render, every sixth one twinkling", () => {
    const { stars } = mk(1, [], null);
    expect(stars()).toBe(stars());
    expect(stars().match(/class="star/g)).toHaveLength(48);
    expect(stars().match(/class="star tw"/g)).toHaveLength(8);
  });
});

describe("the crew", () => {
  const load = (state: Record<string, unknown>) => {
    const eph = Array.from({ length: 13 }, (_, n) => ({ id: "eph-" + n }));
    const snapshot = {
      manifest: { coordinator: { id: "atlas" }, specialists: [] },
      members: [{ id: "atlas", displayName: "Atlas", tier: "coordinator" }],
      ephemerals: state.none ? [] : eph,
    };
    return run(["state", "SNAPSHOT"], [{ live: null, catalog: null }, snapshot], fns(PANEL_APP_SOURCE, ["esc", "faceMarkup", "renderOnCall"]) + "\nreturn renderOnCall;") as () => string;
  };

  it("folds on-demand profiles into one row that leads to Members, and draws no member cards on Squad", () => {
    const row = load({})();
    expect(row).toContain("13 on-demand profiles");
    expect(row.match(/class="oc-face"/g)).toHaveLength(8);
    expect(row).toContain('<a class="quiet" href="#select">See them</a>');
    expect(row).not.toContain('class="card');
    expect(load({ none: true })()).toBe("");
    expect(extractFunction(PANEL_APP_SOURCE, "renderSquad")).not.toContain("cardMarkup");
  });
});

describe("squad switcher", () => {
  it("offers a squad that does not open as a disabled choice", () => {
    const html = run(
      ["SNAPSHOT"],
      [{ configured: false, squads: [{ id: "alpha", name: "Alpha" }, { id: "media", problem: { summary: "Its file is missing." } }] }],
      fns(PANEL_APP_SOURCE, ["esc", "switcherOptions"]) + "\nreturn switcherOptions();",
    ) as string;
    expect(html).toContain('<option value="alpha">Alpha</option>');
    expect(html).toContain('<option value="media" disabled>media (can\'t open)</option>');
  });
});

describe("home header", () => {
  it("reads the squad name and the sentence, and carries the squad switcher in the content font", () => {
    const html = run(
      ["state", "SNAPSHOT", "squadTitle", "switcherOptions"],
      [{ live: null }, { team: { name: "Night Crew" } }, (s: { team: { name: string } }) => s.team.name, () => '<option value="a">A</option>'],
      fns(PANEL_APP_SOURCE, ["esc", "clipTitle", "firstCardOf", "squadSentence", "squadHeadMarkup", "homeHeaderMarkup"]) + "\nreturn homeHeaderMarkup([{ id: 'atlas', name: 'Atlas' }]);",
    ) as string;
    expect(html).toContain('<h1 class="hh-name">Night Crew</h1>');
    expect(html).toContain("Everyone is at camp. Give them something to do.");
    expect(html).toContain('<select class="hh-switch"');
  });

  it("opens every other view with the same header: squad name left, switcher right, no h1 of its own, then the view title", () => {
    const html = run(
      ["state", "SNAPSHOT", "squadTitle", "switcherOptions"],
      [{ live: null }, { team: { name: "Night Crew" } }, (s: { team: { name: string } }) => s.team.name, () => '<option value="a">A</option>'],
      fns(PANEL_APP_SOURCE, ["esc", "squadHeadMarkup", "viewHead"]) + "\nreturn viewHead('Members', 'Who is on the squad.');",
    ) as string;
    expect(html).toContain('<header class="home-head"><div class="hh-text"><p class="hh-name">Night Crew</p></div><select class="hh-switch"');
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toContain('<header class="vhead"><h1>Members</h1>');
  });
});

describe("RESULTS", () => {
  const SNAP = {
    manifest: { coordinator: { id: "atlas" }, specialists: [] },
    members: [{ id: "atlas", displayName: "Atlas", tier: "coordinator" }, { id: "vale", displayName: "Vale" }, { id: "juno", displayName: "Juno" }],
    ephemerals: [],
  };
  const names = ["esc", "faceMarkup", "manifestSpecialist", "workspaceBasename", "memberCard", "memberStatus", "cardRoleLine", "capitalize", "firstClassIds", "ageWords", "ago", "fmtTokens", "findMember", "displayNameOf", "durationWords", "compareStamps", "renderStampCompare", "ledgerMemberSummary", "ledgerStampsFor", "resultsTotals", "resultsHeroMarkup", "resultsFinishedMarkup", "renderResultsTable", "memberLive", "roleLineOf", "agoSaid", "renderStampTimeline", "stampsWithRuns", "renderRoiStrip", "renderResults"];
  const load = (ledger: unknown, extra: Record<string, unknown> = {}) =>
    run(["state", "SNAPSHOT", "degradedNote"], [{ live: { ledger, gateway: { ok: false }, usage: { ok: false }, cards: { ok: false }, ...extra }, catalog: null }, SNAP, () => ""], fns(PANEL_APP_SOURCE, names) + "\nreturn renderResults;") as () => string;
  const stamp = (at: number, runs: number) => ({ at, runs, successRate: 100, tokensPerRun: 1000, costPerRun: null, medianDurationMs: 10 });
  const summary = (member: string, runs: number) => ({ member, runs, completed: runs, failed: 0, tokensPerRun: 1000, costPerRun: null, medianDurationMs: 10, toolCallsPerRun: 1, latestStamp: { skills: 2 } });

  it("says nothing finished yet, with no bar, no timelines and no before/after boxes while no member has a run", () => {
    const html = load({ ok: true, data: { summary: { members: [] }, stamps: {} } })();
    expect(html).toContain("No finished runs in the last 30 days. Results appear here when a member finishes a card.");
    expect(html).not.toContain("<table");
    expect(html).not.toContain("res-bar");
    expect(html).not.toContain("Before / after");
    expect(html).not.toContain("INSUFFICIENT");
    expect(html).not.toContain('aria-label="Done cards"');
  });

  it("lists done cards newest first, each a button to its card with who did it and how long it took, six until Show all", () => {
    const now = Date.now();
    const done = Array.from({ length: 8 }, (_, n) => {
      const completedAt = now - (n + 1) * 3_600_000;
      return { id: "d" + n, title: "Card " + n, status: "done", agentId: "vale", startedAt: completedAt - 5 * 60_000, completedAt, updatedAt: n === 7 ? now : completedAt + 20 * 60_000 };
    });
    const cards = { ok: true, data: { byMember: {}, list: [{ id: "r", title: "Open", status: "running", agentId: "vale", updatedAt: now }, ...done.slice().reverse()] } };
    const html = load({ ok: true, data: { summary: { members: [] }, stamps: {} } }, { cards })();
    expect(html).toContain('<h2>Done cards <span class="count">8</span></h2>');
    expect([...html.matchAll(/class="fin-row" data-card="([^"]+)"/g)].map((m) => m[1])).toEqual(["d0", "d1", "d2", "d3", "d4", "d5"]);
    expect(html).toContain('<span class="fin-title">Card 0</span><span class="fin-who">Vale</span><span class="fin-took">took 5 min</span><span class="fin-when">1 h ago</span>');
    expect(html).toContain('data-toggle-finished="1">Show all 8</button>');
    expect(html.indexOf('aria-label="Done cards"')).toBeGreaterThan(html.indexOf('class="res-hero"'));
  });

  it("totals the runs, gives a member with no run a row of dashes, and draws a timeline only for a member with a run in two stamps", () => {
    const html = load({
      ok: true,
      data: {
        summary: { members: [summary("atlas", 4), summary("vale", 1)] },
        stamps: { atlas: [stamp(1, 2), stamp(2, 2)], vale: [stamp(3, 1), stamp(4, 0)] },
      },
    })();
    expect(html).toContain("<b>5 of 5</b> runs finished in the last 30 days.");
    expect((html.match(/<tr><th scope="row">/g) || []).length).toBe(3);
    expect(html).toMatch(/Juno<\/span>(?:<span class="rt-role">[^<]*<\/span>)?<\/span><\/th><td class="num">—<\/td>/);
    expect(html).toContain("Atlas · stamp timeline");
    expect(html).not.toContain("Vale · stamp timeline");
    expect(html).not.toContain("Juno · stamp timeline");
    expect((html.match(/Before \/ after/g) || []).length).toBe(1);
  });
});

describe("LIBRARY setup", () => {
  const names = ["libSetupState", "libSetupApplies", "libSetupChangeText", "libSetupRefusalText", "libSetupNeedsMemory", "libSetupPlanMarkup", "libSetupSubmitMarkup", "libSetupPanelMarkup", "libClipState", "clipTargetMemberName", "libClipPanelMarkup", "libraryStoreLine", "libraryHeaderMarkup"];
  const reloads = { count: 0 };
  const asyncFns = (source: string, list: string[]) => list.map((n) => "async " + extractFunction(source, n)).join("\n");
  const load = (state: Record<string, unknown>, post: (path: string, body: Record<string, unknown>) => Promise<unknown>) => {
    const calls: unknown[] = [];
    reloads.count = 0;
    const api = run(
      ["state", "SNAPSHOT", "post", "render", "poll", "progressMarkup", "inferenceMarkupFor", "degradedNote", "displayNameOf", "esc", "libraryReloadNow"],
      [
        state,
        { nonce: "n1" },
        async (path: string, body: Record<string, unknown>) => { calls.push(body); return post(path, body); },
        () => {},
        () => {},
        () => "",
        () => '<div class="infer">/Users/x/vault</div>',
        () => "",
        (id: string) => id.toUpperCase(),
        (v: string) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"),
        () => { reloads.count++; },
      ],
      fns(PANEL_APP_SOURCE, ["errorsMarkup"]) + "\n" +
      fns(LIBRARY_APP_SOURCE, [...names, "postLibrarySetup"]) + "\n" + asyncFns(LIBRARY_APP_SOURCE, ["libSetupPlan", "libSetupRun"]) + "\n" +
        "return { libSetupPlan: libSetupPlan, libSetupRun: libSetupRun, libSetupState: libSetupState, libraryHeaderMarkup: libraryHeaderMarkup, libSetupPlanMarkup: libSetupPlanMarkup, libraryStoreLine: libraryStoreLine };",
    ) as {
      libSetupPlan: () => Promise<void>;
      libSetupRun: () => Promise<void>;
      libSetupState: () => { mode: string | null; switchMemory: boolean; plan: unknown; done: boolean };
      libraryHeaderMarkup: (s: unknown) => string;
      libSetupPlanMarkup: (u: unknown) => string;
      libraryStoreLine: () => string;
    };
    return { api, calls };
  };
  const noLibrary = { live: { knowledge: { enabled: false, memorySlot: null, store: null, missing: [] } }, inference: { library: { exists: false } } };

  it("opens with one panel offering Knowledge or a wiki folder when the squad has no library", () => {
    const { api } = load({ ...noLibrary }, async () => ({ ok: true }));
    const html = api.libraryHeaderMarkup(null);
    expect(html).toContain("Give the squad a library");
    expect(html).toContain("Set up on Knowledge");
    expect(html).toContain("Use a wiki folder");
    expect(html).not.toContain("/Users/x/vault");
    expect(html).not.toContain("<details");
  });

  it("shows the store and members when Knowledge is on, names who is missing, and keeps the path inside a closed Details", () => {
    const { api } = load(
      { live: { knowledge: { enabled: true, memorySlot: "knowledge", store: { key: "k", label: "Dev library", members: ["atlas", "vale"] }, missing: ["juno"] } }, inference: { library: { exists: true } } },
      async () => ({ ok: true }),
    );
    const html = api.libraryHeaderMarkup(null);
    expect(api.libraryStoreLine()).toBe("Dev library · 2 members");
    expect(html).not.toContain("Dev library");
    expect(html).toContain("Not in the library yet: JUNO");
    expect(html).toMatch(/<details class="libdetails"[^>]*><summary>Where the squad's memory lives<\/summary>[\s\S]*\/Users\/x\/vault/);
    expect(html).not.toContain("<summary>Details</summary>");
    expect(html).not.toMatch(/<details[^>]* open/);
    expect(html.indexOf("/Users/x/vault")).toBeGreaterThan(html.indexOf("<details"));
  });

  it("does not mark members as missing when Knowledge uses individual libraries", () => {
    const live = { knowledge: { enabled: true, memorySlot: "knowledge", store: null, missing: ["lead", "builder"] } };
    const { api } = load({ ...noLibrary, live }, async () => ({ ok: true }));
    expect(api.libraryHeaderMarkup(null)).not.toContain("Not in the library yet");
  });

  it("previews and confirms setup without starting a background job", async () => {
    const plan = { review: { target: "garden", changes: "enable" }, changes: [{ path: "plugins.entries.knowledge.enabled", before: false, after: true }], refusals: [] };
    const { api, calls } = load({ ...noLibrary }, async (_p, body) => ((body.args as { confirm: boolean }).confirm ? { ok: true, changes: [], guide: "written", cards: { created: 2, reused: 0 }, refusals: [] } : { ok: true, plan }));
    const ui = api.libSetupState();
    ui.mode = "team";
    await api.libSetupPlan();
    expect(calls[0]).toMatchObject({ action: "library-setup", args: { mode: "team", switchMemory: false, confirm: false } });
    expect(ui.plan).toEqual(plan);
    await api.libSetupRun();
    expect(calls[1]).toEqual({ nonce: "n1", action: "library-setup", args: { mode: "team", switchMemory: false, confirm: true, review: plan.review } });
    expect(ui.done).toBe(true);
    expect(reloads.count).toBe(1);
    expect(api.libraryHeaderMarkup(null)).toContain("Library ready. Each member got a card with the guide.");
  });

  it("keeps an incomplete preview or confirmation out of the ready state", async () => {
    const { api } = load({ ...noLibrary }, async () => ({ ok: true, errors: [], plan: { review: {} } }));
    const ui = api.libSetupState();
    Object.assign(ui, { choice: "knowledge", mode: "team" });
    await api.libSetupPlan();
    expect(ui.plan).toBeNull();
    expect(api.libraryHeaderMarkup(null)).toContain("Review changes");
    ui.plan = { changes: [], refusals: [], review: { target: "garden", changes: "enable" } };
    await api.libSetupRun();
    expect(ui.done).toBe(false);
    expect(api.libraryHeaderMarkup(null)).toContain("Retry setup");
    expect(api.libraryHeaderMarkup(null)).toContain("did not confirm");
  });

  it("recovers a failed preview in the selected mode without confirming a write", async () => {
    const plan = { review: { target: "garden", changes: "enable" }, changes: [], refusals: [] };
    let attempts = 0;
    const { api, calls } = load({ ...noLibrary }, async () => ++attempts === 1
      ? { ok: false, errors: ["Gateway unavailable"] }
      : { ok: true, plan });
    Object.assign(api.libSetupState(), { choice: "knowledge", mode: "team" });
    await api.libSetupPlan();
    const failed = api.libraryHeaderMarkup(null);
    expect(failed).toContain("Gateway unavailable");
    expect(failed).toContain("Review changes");
    await api.libSetupRun();
    expect(calls[1]).toMatchObject({ args: { mode: "team", confirm: false } });
    expect(api.libSetupState().plan).toEqual(plan);
    expect(api.libraryHeaderMarkup(null)).not.toContain("Gateway unavailable");
  });

  it("drops permission to switch memory and requests a fresh preview after the provider changes", async () => {
    const state = structuredClone(noLibrary);
    const oldPlan = { review: { target: "garden", changes: "old" }, changes: [], refusals: [] };
    const nextPlan = { review: { target: "garden", changes: "new" }, changes: [], refusals: ["the memory slot is replacement; pass --switch-memory"] };
    const { api, calls } = load(state, async (_path, body) => (body.args as { confirm: boolean }).confirm
      ? { ok: false, errors: ["Settings changed"], reviewRequired: true }
      : { ok: true, plan: nextPlan });
    Object.assign(api.libSetupState(), { choice: "knowledge", mode: "team", switchMemory: true, plan: oldPlan });
    await api.libSetupRun();
    state.live.knowledge.enabled = true;
    expect(api.libSetupState()).toMatchObject({ plan: null, switchMemory: false });
    expect(api.libraryHeaderMarkup(null)).toContain("Review changes");
    await api.libSetupRun();
    expect(calls[1]).toMatchObject({ args: { switchMemory: false, confirm: false } });
    expect(api.libraryHeaderMarkup(null)).toContain("currently uses replacement");
    await api.libSetupRun();
    expect(calls).toHaveLength(2);
  });

  it("retains the setup failure and retry across a live refresh until the guide cards succeed", async () => {
    const state = structuredClone(noLibrary);
    let failed = true;
    const { api } = load(state, async () => failed ? { ok: false, errors: ["Guide card for <builder> failed"] }
      : { ok: true, guide: "kept", cards: { created: 1, reused: 1 }, changes: [], refusals: [] });
    Object.assign(api.libSetupState(), { choice: "knowledge", mode: "team", switchMemory: true, plan: { changes: [], refusals: [] } });
    await api.libSetupRun();
    state.live.knowledge.enabled = true;
    const retry = api.libraryHeaderMarkup(null);
    expect(retry).toContain("Guide card for &lt;builder> failed");
    expect(retry).toContain("Retry setup");
    expect(retry).not.toContain("data-libsetup-switch");
    expect(retry).not.toContain("Library ready");
    expect(reloads.count).toBe(0);
    failed = false;
    await api.libSetupRun();
    const done = api.libraryHeaderMarkup(null);
    expect(done).toContain("Library ready");
    expect(done).not.toContain("Retry setup");
    expect(done).not.toContain("failed");
    expect(reloads.count).toBe(1);
  });

  it("lists the planned changes in plain words and offers the memory switch only when the plan needs it", () => {
    const { api } = load({ ...noLibrary }, async () => ({ ok: true }));
    const changes = [{ path: "plugins.entries.knowledge.enabled", before: false, after: true }];
    const plain = api.libSetupPlanMarkup({ plan: { changes, refusals: [] }, switchMemory: false, busy: false });
    expect(plain).toContain("Turn Knowledge on.");
    expect(plain).not.toContain("data-libsetup-switch");
    expect(plain).not.toMatch(/data-libsetup-run="1" disabled/);
    const refused = api.libSetupPlanMarkup({
      plan: { changes, refusals: ["the memory slot is memory-core; pass --switch-memory to replace it with knowledge"] },
      switchMemory: false,
      busy: false,
    });
    expect(refused).toContain("This host currently uses memory-core for memory.");
    const none = api.libSetupPlanMarkup({
      plan: { changes, refusals: ["the memory slot is none; pass --switch-memory to replace it with knowledge"] },
      switchMemory: false,
      busy: false,
    });
    expect(none).toContain("This host has no memory provider.");
    expect(none).not.toContain("none");
    expect(refused).toContain("Switch memory to Knowledge for all agents on this host");
    const unset = api.libSetupPlanMarkup({ plan: { changes: [{ path: "plugins.slots.memory", after: "knowledge" }], refusals: [] } });
    expect(unset).toContain("Use Knowledge for all agents on this host.");
    expect(refused).toMatch(/data-libsetup-run="1" disabled/);
    expect(refused).not.toContain("--switch-memory");
  });
});

describe("SQUAD start call to action", () => {
  const load = (members: Array<{ id: string; provisioned: boolean }>, manifest: unknown) =>
    run(
      ["state", "SNAPSHOT", "upCommand"],
      [{ up: null }, { configured: true, members, manifest }, () => "clawsquads up"],
      fns(PANEL_APP_SOURCE, ["esc", "manifestSpecialist", "isHostMember", "unprovisionedCount", "startSquadBlock"]) + "\nreturn startSquadBlock;",
    ) as () => string;
  const manifestOf = (source: string) => ({ coordinator: { id: "lead", source: "managed" }, specialists: [{ id: "atlas", source }], ephemerals: [] });

  it("shows no start call to action for a member that is an existing gateway agent", () => {
    expect(load([{ id: "atlas", provisioned: false }], manifestOf("host"))()).not.toContain("start-cta");
  });

  it("offers a slim Start squad banner for a squad-created member that is not on the gateway yet", () => {
    const html = load([{ id: "atlas", provisioned: false }], manifestOf("managed"))();
    expect(html).toContain("start-cta slim");
    expect(html).not.toContain('class="panel');
    expect(html).toContain("1 member not on the gateway yet.");
    expect(html).toContain('data-up-open="1">Start squad</button>');
    expect(html).toMatch(/<details class="sc-term"><summary>Use a terminal instead<\/summary><code>clawsquads up<\/code>/);
    expect(html).toContain('data-copy="clawsquads up"');
  });
});
