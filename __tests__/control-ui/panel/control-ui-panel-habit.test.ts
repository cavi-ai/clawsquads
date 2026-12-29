import { describe, expect, it } from "vitest";
import { loadTab, tabFn } from "../../helpers/tab-script.js";

const run = (params: string[], values: unknown[], body: string) => tabFn(...params, body)(...values);
const esc = (s: unknown) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

type Item = { id: string; kind: string; gate: { workflowId: string; stepId: string; run: number } | null };
const SNAPSHOT = {
  squad: { id: "crew" },
  seenAt: 0,
  manifest: { workflows: [{ id: "release", steps: [{ id: "build" }, { id: "sign", needs: ["build"] }, { id: "ship", needs: ["sign"] }] }] },
};
const board = (list: unknown[], statuses: Record<string, string> = {}) => ({
  cards: { ok: true, data: { list, workflowStatuses: statuses, pendingApprovals: statuses["clawsquads:crew:release:build"] === "done" ?
    [{ workflowId: "release", stepId: "sign", run: 2, cardId: "c-sign", revision: "v2", updatedAt: 400 }] : [] } },
});
const waiting = [
  { id: "c-stuck", title: "Fix the link", status: "blocked", agentId: "brick", updatedAt: 50 },
  { id: "c-new", title: "Review the copy", status: "review", agentId: "hawk", updatedAt: 300 },
  { id: "c-old", title: "Review the plan", status: "review", agentId: "hawk", updatedAt: 100 },
  { id: "c-sign", title: "Sign the build", status: "blocked", awaitingApproval: true, agentId: "atlas", updatedAt: 400 },
  { id: "c-ship", title: "Ship it", status: "blocked", awaitingApproval: true, agentId: "atlas", updatedAt: 10 },
  { id: "c-run", title: "Build the hero", status: "running", agentId: "brick", startedAt: 900, updatedAt: 900 },
  { id: "c-done", title: "Plan", status: "done", agentId: "atlas", updatedAt: 950 },
];
const gated = board(waiting, { "clawsquads:crew:release:build": "done", "clawsquads:crew:release:sign": "awaiting-approval", "clawsquads:crew:release:ship": "awaiting-approval" });

describe("the queue of what waits on the operator", () => {
  const state: Record<string, unknown> = { live: gated, needsSkip: {}, cardApproveBusy: {}, cardRetryBusy: {} };
  const api = run(
    ["state", "SNAPSHOT", "esc", "findMember", "faceMarkup", "displayNameOf", "clipTitle", "render"],
    [state, SNAPSHOT, esc, () => null, () => "", (id: string) => id.toUpperCase(), (t: string) => t, () => undefined],
    "return { model: needsYouModel, markup: needsYouMarkup, skip: needsSkip };",
  ) as { model: (live: unknown, parked?: Record<string, boolean>) => Item[]; markup: () => string; skip: (id: string) => void };

  it("puts a ready gate first, then reviews by the longest wait, then stopped cards, and leaves out a gate whose earlier step is open", () => {
    expect(api.model(gated).map((i) => i.id)).toEqual(["c-sign", "c-old", "c-new", "c-stuck"]);
    expect(api.model(gated)[0]).toMatchObject({ kind: "gate", gate: { workflowId: "release", stepId: "sign", run: 2 } });
    expect(api.model(board(waiting, {})).map((i) => i.id)).toEqual(["c-old", "c-new", "c-stuck"]);
    expect(api.model(null)).toEqual([]);
  });

  it("gives the head of the queue the action that settles it and counts the whole queue", () => {
    const html = api.markup();
    expect(html).toContain('<span class="needs-n">4</span>');
    expect(html).toContain('data-needs-top="c-sign"');
    expect(html).toContain('data-needs-act="1" data-workflow-approve="1" data-wf-id="release" data-wf-step="sign"');
    expect(html).toContain('data-wf-run="2" data-wf-revision="v2" data-wf-card="c-sign" data-wf-updated="400"');
    expect(html).toContain("<b>ATLAS</b> needs your approval: Sign the build");
    expect(html.match(/class="needs-row"/g)).toHaveLength(3);
    state.live = board([waiting[0]]);
    expect(api.markup()).toContain('data-needs-act="1" data-card-retry="c-stuck"');
    expect(api.markup()).not.toContain("data-needs-skip");
    state.live = board([waiting[5], waiting[6]]);
    expect(api.markup()).toBe("");
    state.live = gated;
  });

  it("parks a skipped item behind the rest and starts over once every item is parked", () => {
    api.skip("c-sign");
    expect(api.markup()).toContain('data-needs-top="c-old"');
    expect(api.markup()).toContain('data-needs-act="1" data-card-approve="c-old"');
    api.skip("c-old");
    api.skip("c-new");
    expect(api.markup()).toContain('data-needs-top="c-stuck"');
    api.skip("c-stuck");
    expect(state.needsSkip).toEqual({});
    expect(api.markup()).toContain('data-needs-top="c-sign"');
  });

  it("acts on one deliberate key press and ignores held keys", () => {
    let clicks = 0;
    const document = { getElementById: () => null, querySelector: () => ({ click: () => clicks++ }) };
    const keydown = run(["state", "document"], [{ view: "#fight" }, document],
      "return onNeedsKeydown;") as (event: Record<string, unknown>) => void;
    const event = { key: "a", preventDefault() {} };
    keydown(event);
    keydown({ ...event, repeat: true });
    keydown({ ...event, isComposing: true });
    expect(clicks).toBe(1);
  });
});

describe("the recap after an absence", () => {
  const state: Record<string, unknown> = { away: null, live: null };
  const snapshot = { ...SNAPSHOT };
  const clock = { now: 10_000_000 };
  const api = run(
    ["state", "SNAPSHOT", "esc", "displayNameOf", "journeyMotionOn", "Date"],
    [state, snapshot, esc, (id: string) => id.toUpperCase(), () => true, { now: () => clock.now }],
    "var AWAY_MIN_MS = 1800000;\n" +
      "return { recap: awayRecap, note: awayNote, back: awayReturn, markup: awayRecapMarkup };",
  ) as { recap: (live: unknown, since: number) => Record<string, unknown> | null; note: () => unknown; back: (gone: number, now: number) => void; markup: () => string };
  const moved = board([
    { id: "a", title: "A", status: "done", agentId: "scout", updatedAt: 700 },
    { id: "b", title: "B", status: "done", agentId: "atlas", updatedAt: 800 },
    { id: "c", title: "C", status: "done", agentId: "atlas", updatedAt: 900 },
    { id: "d", title: "D", status: "done", agentId: "atlas", updatedAt: 100 },
    { id: "e", title: "E", status: "running", agentId: "brick", startedAt: 850, updatedAt: 850 },
    { id: "f", title: "F", status: "blocked", agentId: "brick", updatedAt: 600 },
    { id: "g", title: "G", status: "review", agentId: "hawk", updatedAt: 50 },
  ]);

  it("counts what was cleared, started and stopped since, who cleared the most first, and what waits now", () => {
    expect(api.recap(moved, 500)).toEqual({ since: 500, cleared: 3, by: [{ id: "atlas", count: 2 }, { id: "scout", count: 1 }], started: 1, stopped: 1, waiting: 2 });
    expect(api.recap(moved, 950)).toBeNull();
    expect(api.recap(moved, 0)).toBeNull();
  });

  it("shows nothing after a short absence and the recap after half an hour, with a replay of what was cleared", () => {
    state.live = moved;
    snapshot.seenAt = clock.now - 60_000;
    expect(api.markup()).toBe("");
    clock.now += 3_600_000;
    expect(api.markup()).toBe("");
    state.away = null;
    snapshot.seenAt = 500;
    const html = api.markup();
    expect(html).toContain('<li class="ok"><b>3</b>cards cleared<span class="dim">ATLAS 2 · SCOUT 1</span></li>');
    expect(html).toContain('<li class="gold"><b>2</b>waiting on you</li>');
    expect(html).toContain('data-away-replay="1"');
    (state.away as { closed: boolean }).closed = true;
    expect(api.markup()).toBe("");
  });

  it("starts a new recap when the tab comes back after half an hour out of view", () => {
    api.back(clock.now - 60_000, clock.now);
    expect((state.away as { closed: boolean }).closed).toBe(true);
    api.back(650, clock.now);
    expect(state.away).toMatchObject({ squad: "crew", since: 650, closed: false });
    expect(api.markup()).toContain("<b>3</b>cards cleared");
  });
});

describe("the trophy shelf and the live pulse", () => {
  const api = run(
    ["esc", "displayNameOf", "agoSaid"],
    [esc, (id: string) => id.toUpperCase(), () => "3 d ago"],
    "var POLL_FAST_MS = 5000; var POLL_IDLE_MS = 30000; var POLL_STALE_MS = 2000; var LIVE_STALE_MS = 20000; var POLL_STALE_READS = 8;\n" +
      "return { shelf: campTrophiesMarkup, delay: pollDelay };",
  ) as { shelf: (trophies: unknown[] | null, seen: Record<string, boolean> | null) => string; delay: (live: unknown, hidden: boolean, staleReads?: number) => number };
  const won = Array.from({ length: 8 }, (_, i) => ({ id: "t" + i, title: "Boss " + i, at: i + 1, agentId: "atlas" }));

  it("shows the newest six cups, counts the older ones and names each boss", () => {
    const html = api.shelf(won, null);
    expect(html).toContain('aria-label="8 bosses beaten"');
    expect(html).toContain('<span class="trophy-label">8 bosses beaten</span>');
    expect(html).toContain('<span class="trophy-more">+2</span>');
    expect(html.match(/data-trophy="/g)).toHaveLength(6);
    expect(html).not.toContain('data-trophy="t1"');
    expect(html).toContain('data-trophy="t7" title="Boss 7 · ATLAS · 3 d ago"');
    expect(api.shelf([], null)).toBe("");
    expect(api.shelf([won[0]], null)).toContain('aria-label="1 boss beaten"');
    expect(api.shelf([won[0]], null)).toContain('<span class="trophy-label">1 boss beaten</span>');
  });

  it("lands a cup once: only one the shelf has not shown yet", () => {
    expect(api.shelf(won, null)).not.toContain("trophy new");
    const seen = Object.fromEntries(won.slice(0, 7).map((t) => [t.id, true]));
    const html = api.shelf(won, seen);
    expect(html.match(/class="trophy new"/g)).toHaveLength(1);
    expect(html).toContain('class="trophy new" data-trophy="t7"');
  });

  it("reads the board every five seconds while a card runs in a tab in view, every thirty otherwise", () => {
    const running = board([{ id: "a", status: "running" }, { id: "b", status: "review" }]);
    expect(api.delay(running, false)).toBe(5000);
    expect(api.delay(running, true)).toBe(30000);
    expect(api.delay(board([{ id: "b", status: "review" }]), false)).toBe(30000);
    expect(api.delay(null, false)).toBe(30000);
  });

  it("reads again in two seconds while the gateway refreshes the board it just served, for at most eight reads in a row", () => {
    const old = { ...board([{ id: "b", status: "review" }]), at: 1_000, servedAt: 21_001 };
    expect(api.delay(old, false, 1)).toBe(2000);
    expect(api.delay(old, false, 8)).toBe(2000);
    expect(api.delay(old, false, 9)).toBe(30000);
    expect(api.delay(old, true, 1)).toBe(30000);
    expect(api.delay({ ...old, servedAt: 21_000 }, false, 1)).toBe(30000);
  });
});

describe("live reads in flight", () => {
  it("uses fast first paint once, then joins the board refresh and bounds retries on transport errors", async () => {
    const requests: string[] = [];
    const tab = loadTab({
      SNAPSHOT: { ...SNAPSHOT, configured: true },
      fetch: async (url: string) => {
        requests.push(url);
        if (requests.length === 2) throw new Error("Disconnected");
        return { ok: true, json: async () => ({ ...board([]), refreshAfterMs: requests.length === 1 ? 0 : 15000 }) };
      },
      parseHash() {}, render() {}, journeyFromLive() {}, journeyBanner() {}, victoryMark() {},
    });
    tab.state.view = "#cabinet";
    await tab.poll();
    expect(requests[0]).not.toContain("refresh=1");
    tab.state.staleReads = 8;
    await tab.poll();
    expect(requests[1]).toContain("&refresh=1");
    expect(tab.state.liveError).toBe("Disconnected");
    expect(tab.pollDelay(tab.state.live, false, tab.state.staleReads)).toBe(30000);
    await tab.poll();
    expect(tab.state.staleReads).toBe(0);
  });

  it("waits for cache expiry unless the visible view streams running card activity", () => {
    const tab = loadTab();
    const live = { ...board([{ id: "active", status: "running" }]), refreshAfterMs: 14000 };
    tab.state.view = "#cabinet";
    expect(tab.pollDelay(live, false)).toBe(14000);
    tab.state.cardView = "active";
    expect(tab.pollDelay(live, false)).toBe(5000);
    tab.state.cardView = null;
    tab.state.view = "#fight";
    expect(tab.pollDelay(live, false)).toBe(5000);
  });

  it("keeps the latest squad's result when an earlier request completes after it", async () => {
    const snapshot = { ...SNAPSHOT, configured: true };
    const state = { live: null, liveRequest: 0, cardPatches: {} };
    const reads = [Promise.withResolvers<unknown>(), Promise.withResolvers<unknown>()];
    const responses = reads.map(({ promise }) => ({ ok: true, json: () => promise }));
    const poll = run(
      ["state", "SNAPSHOT", "location", "fetch", "squadQuery", "parseHash", "journeyFromLive", "journeyBanner", "victoryMark", "render", "refreshOpenCard"],
      [state, snapshot, { pathname: "/panel" }, async () => responses.shift(), () => "", () => {}, () => null, () => null, () => null, () => {}, () => {}],
      "var LIVE_STALE_MS = 20000;\nreturn poll;",
    ) as () => Promise<void>;
    const earlier = poll();
    snapshot.squad = { id: "another-squad" };
    const latest = poll();
    reads[1]!.resolve({ marker: "latest" });
    await latest;
    reads[0]!.resolve({ marker: "earlier" });
    await earlier;
    expect(state.live).toEqual({ marker: "latest" });
  });
});
