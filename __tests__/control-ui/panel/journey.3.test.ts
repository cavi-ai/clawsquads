import { describe, expect, it, vi } from "vitest";

import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { PANEL_STYLE } from "../../../src/control-ui/panel/panel-style.js";
import { extractFunction } from "../../helpers/runtime-source.js";
import { loadRuntime, okCards } from "../../helpers/journey-runtime.js";

describe("JOURNEY motion", () => {
  const list = [{ id: "c2", title: "Build", status: "running", priority: "normal", agentId: "vale", updatedAt: 6, createdAt: 2 }];
  const events = [
    { type: "level-clear", cardId: "c2", title: "Build" },
    { type: "boss-defeated", cardId: "b", title: "Ship" },
    { type: "enemy-appeared", cardId: "e", title: "Crash" },
  ];

  const replayOf = (run: { id: string; agentId: string; kind?: string }[]) => {
    const makeNode = (id: string) => ({
      getAttribute: (name: string) => ({ "data-card": id, "data-si": "1", "data-stand": "30,40" })[name],
      classList: { add: vi.fn(), remove: vi.fn() },
    });
    const hero = { getAttribute: () => "vale", classList: { add: vi.fn(), remove: vi.fn() }, style: { left: "0px", top: "0px" } };
    const map = { parentNode: {} };
    const view = {
      querySelector: (selector: string) => ({ ".jmap": map, ".jstrip": {}, ".jcamp": { offsetWidth: 90 } })[selector] ?? null,
      querySelectorAll: (selector: string) => ({ ".jnode": [makeNode("first"), makeNode("next")], ".jhero": [hero] })[selector] ?? [],
    };
    const state = { view: "#journey", journey: { totals: { total: 2 } }, journeyReplay: null };
    const walker = vi.fn(() => 1420);
    const schedule = vi.fn();
    const show = vi.fn();
    const ko = vi.fn(() => ({ kind: "ko" }));
    const replay = new Function(
      "document", "state", "journeyMotionOn", "journeyReplayOrder", "journeyReplayPose",
      "journeyHudSet", "journeyTimedClass", "journeyPlayMoments", "journeyReplayWalk", "setTimeout",
      "JOURNEY_H", "JOURNEY_HERO_H", "JOURNEY_HERO_W", "JOURNEY_REPLAY_MS", "journeyCutShow", "journeyCutKo", "JOURNEY_CUT_MS", "journeyCutClear", "journeyEdgesSync",
      extractFunction(PANEL_APP_SOURCE, "journeyReplayStart") + "\nreturn journeyReplayStart;",
    )(
      { getElementById: () => view }, state, () => true, () => run, vi.fn(),
      vi.fn(), vi.fn(), vi.fn(), walker, schedule, 440, 96, 64, 800, show, ko, 2600, vi.fn(), vi.fn(),
    ) as () => void;
    return { replay, state, view, walker, schedule, show, ko };
  };

  it("waits for a fighter to reach and celebrate a replayed card", () => {
    const { replay, walker, schedule, show } = replayOf([{ id: "first", agentId: "vale" }, { id: "next", agentId: "vale" }]);
    replay();
    const first = schedule.mock.lastCall?.[0] as (() => void) | undefined;
    first?.();
    expect(walker).toHaveBeenCalledOnce();
    expect(schedule).toHaveBeenLastCalledWith(expect.any(Function), 1420);
    expect(show).not.toHaveBeenCalled();
  });

  it("plays a replayed boss's fall as a K.O. once its fighter has arrived, and waits for it to leave", () => {
    const run = [{ id: "first", agentId: "vale", kind: "boss" }];
    const { replay, state, view, schedule, show, ko } = replayOf(run);
    replay();
    (schedule.mock.lastCall![0] as () => void)();
    expect(schedule.mock.calls.slice(-2).map((call) => call[1])).toEqual([1420, 4020]);
    (schedule.mock.calls.at(-2)![0] as () => void)();
    expect(ko).toHaveBeenCalledWith(state.journey, run[0]);
    expect(show).toHaveBeenCalledWith(view, { kind: "ko" });
  });

  it("updates the accessible progress value alongside the visible replay progress", () => {
    const { api } = loadRuntime({ cards: okCards(list) });
    const progress = { setAttribute: vi.fn() };
    const fill = { style: { width: "" } };
    const percent = { textContent: "" };
    const view = { querySelector: (selector: string) => ({ ".jbar": progress, ".jbar i": fill, ".jpct": percent })[selector] };
    api.journeyHudSet(view, 2, 4);
    expect(fill.style.width).toBe("50%");
    expect(percent.textContent).toBe("50%");
    expect(progress.setAttribute).toHaveBeenCalledWith("aria-valuenow", "2");
  });

  it("marks the map animated by default and still when the visitor prefers reduced motion", () => {
    const on = loadRuntime({ cards: okCards(list) }).api.renderJourney() as string;
    expect(on).toContain('class="jmap jmotion"');
    const reduce = loadRuntime({ cards: okCards(list), window: { matchMedia: () => ({ matches: true }), addEventListener: () => {} } });
    expect(reduce.api.journeyMotionOn()).toBe(false);
    const still = reduce.api.renderJourney() as string;
    expect(still).toContain('class="jmap jstill"');
    expect(still).not.toContain("jmotion");
  });

  it("earns confetti and a spark for a cleared card and a flash for a cleared boss only while motion is on", () => {
    const { api } = loadRuntime({ cards: okCards(list) });
    expect(api.journeyMoments(events, true)).toEqual([{ kind: "confetti", cardId: "c2" }, { kind: "spark", cardId: "c2" }, { kind: "confetti", cardId: "b" }, { kind: "spark", cardId: "b" }, { kind: "flash", cardId: "b" }]);
    expect(api.journeyMoments(events, false)).toEqual([]);
  });

  it("scatters the same confetti every time", () => {
    const { api } = loadRuntime({ cards: okCards(list) });
    const a = api.journeyConfetti(24) as { dx: number; dy: number; token: string }[];
    expect(a).toHaveLength(24);
    expect(api.journeyConfetti(24)).toEqual(a);
    expect(new Set(a.map((p) => p.token)).size).toBe(5);
  });

  it("plays no animation outside the motion class", () => {
    const css = PANEL_STYLE.slice(PANEL_STYLE.indexOf("/* journey"), PANEL_STYLE.indexOf("/* welcome, start step"));
    const outsideKeyframes = css.split("\n").filter((l) => !l.startsWith("@keyframes") && !l.startsWith("  .jsky"));
    for (const line of outsideKeyframes.filter((l) => /\banimation:/.test(l) && !/animation: none/.test(l))) expect(line).toMatch(/^\.jmotion /);
  });
});

describe("stale session guard", () => {
  const src = PANEL_APP_SOURCE.slice(PANEL_APP_SOURCE.indexOf("// STALE SESSION"), PANEL_APP_SOURCE.indexOf("var STALE = null;"));
  const load = (state: Record<string, unknown> = {}, document: Record<string, unknown> = {}) =>
    new Function("SESSION_EXPIRED", "state", "document", src + "\nreturn { staleGuard: staleGuard, staleInstallFetch: staleInstallFetch, staleIsRead: staleIsRead, staleShowNote: staleShowNote, STALE_NOTE: STALE_NOTE, STALE_MARK: STALE_MARK };")("session expired, reload the tab", state, document) as Record<string, any>;
  const env = (name = "") => {
    const e = { name, reload: vi.fn(), onStale: vi.fn(), getName: () => e.name, setName: (v: string) => { e.name = v; } };
    return e;
  };
  const res = (status: number) => ({ status, ok: status >= 200 && status < 300 });

  it("reloads once on a 401, however many reads fail together", async () => {
    const m = load();
    const e = env();
    const guard = m.staleGuard(e);
    const win = { fetch: vi.fn(async () => res(401)) };
    m.staleInstallFetch(win, guard);
    const url = "/p?live=1&token=t";
    const results = await Promise.allSettled([win.fetch(url), win.fetch(url), win.fetch("/p?catalog=1&token=t")]);
    expect(results.every((r) => r.status === "rejected")).toBe(true);
    expect(e.reload).toHaveBeenCalledTimes(1);
    expect(e.name).toBe(m.STALE_MARK);
    expect(e.onStale).not.toHaveBeenCalled();
  });

  it("shows the note and stops after a reload that is refused again", async () => {
    const m = load();
    const e = env(m.STALE_MARK);
    const guard = m.staleGuard(e);
    const win = { fetch: vi.fn(async () => res(401)) };
    m.staleInstallFetch(win, guard);
    await expect(win.fetch("/p?live=1&token=t")).rejects.toThrow("Sign in to the gateway again to keep using this tab.");
    await expect(win.fetch("/p?live=1&token=t")).rejects.toThrow("Sign in to the gateway again");
    expect(e.reload).not.toHaveBeenCalled();
    expect(e.onStale).toHaveBeenCalledTimes(1);
    expect(guard.stale).toBe(true);
    expect(e.name).toBe("");
  });

  it("forgets the marker once a read succeeds, so a later 401 reloads again", async () => {
    const m = load();
    const e = env(m.STALE_MARK);
    const guard = m.staleGuard(e);
    const raw = vi.fn(async () => res(200));
    const win = { fetch: raw };
    m.staleInstallFetch(win, guard);
    await win.fetch("/p?live=1&token=t");
    expect(e.name).toBe("");
    raw.mockImplementation(async () => res(401));
    await expect(win.fetch("/p?live=1&token=t")).rejects.toThrow();
    expect(e.reload).toHaveBeenCalledTimes(1);
  });

  it("only guards token-bearing GET reads", async () => {
    const m = load();
    expect(m.staleIsRead("/p?live=1&token=t")).toBe(true);
    expect(m.staleIsRead("/p/action", { method: "POST" })).toBe(false);
    expect(m.staleIsRead("/p?live=1&token=t", { method: "POST" })).toBe(false);
    expect(m.staleIsRead("/p?snapshot=1")).toBe(false);
    const e = env();
    const win = { fetch: vi.fn(async () => res(401)) };
    m.staleInstallFetch(win, m.staleGuard(e));
    await expect(win.fetch("/p/action", { method: "POST" })).resolves.toMatchObject({ status: 401 });
    expect(e.reload).not.toHaveBeenCalled();
  });

  it("puts the plain note at the top of the page and marks the tab stale so polling stops", () => {
    const inserted: unknown[] = [];
    const wrap = { firstChild: "first", insertBefore: (n: unknown) => inserted.push(n) };
    const note: Record<string, unknown> = { setAttribute: vi.fn() };
    const upd = { textContent: "" };
    const state: Record<string, unknown> = {};
    const m = load(state, { getElementById: (id: string) => (id === "upd" ? upd : null), createElement: () => note, querySelector: () => wrap });
    m.staleShowNote();
    expect(state["stale"]).toBe(true);
    expect(note["textContent"]).toBe("Sign in to the gateway again to keep using this tab.");
    expect(note["id"]).toBe("stale-note");
    expect(inserted).toEqual([note]);
    expect(upd.textContent).toBe("Sign in to the gateway again to keep using this tab.");
    expect(PANEL_APP_SOURCE).toContain("SNAPSHOT.configured === false || state.stale");
  });
});
