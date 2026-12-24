import { describe, expect, it, vi } from "vitest";
import { buildLiveData, createLiveDataCache } from "../../../src/control-ui/data/live-data.js";
import { testLedger, manifest, ok, workspaces, runner } from "../../helpers/live-data-fixtures.js";

describe("createLiveDataCache", () => {
  it("serves a board older than 4 TTLs at once while one rebuild runs behind it, then the fresh one", async () => {
    let t = 0, builds = 0;
    const gate = Promise.withResolvers<void>();
    const cached = createLiveDataCache(15_000, async () => {
      builds += 1;
      if (builds > 1) await gate.promise;
      return { at: builds, gateway: { ok: true as const, data: {}, ms: 0 }, cards: { ok: false as const, reason: "x", ms: 0 }, usage: { ok: true as const, data: {}, ms: 0 } };
    }, () => t);
    expect((await cached(manifest())).at).toBe(1);
    t = 600_000;
    expect((await Promise.all([cached(manifest()), cached(manifest())])).map((d) => d.at)).toEqual([1, 1]);
    expect(builds).toBe(2);
    gate.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect((await cached(manifest())).at).toBe(2);
    expect(builds).toBe(2);
  });

  it("serves cached data inside the TTL and rebuilds after it", async () => {
    let t = 0, builds = 0;
    const cached = createLiveDataCache(15_000, async () => { builds += 1; return { at: t, gateway: { ok: true, data: {}, ms: 0 }, cards: { ok: false, reason: "x", ms: 0 }, usage: { ok: true, data: {}, ms: 0 } }; }, () => t);
    await cached(manifest()); await cached(manifest());
    expect(builds).toBe(1);
    t = 16_000;
    await cached(manifest());
    expect(builds).toBe(2);
  });

  it("past the TTL serves the old data at once and rebuilds once in the background", async () => {
    let t = 0, builds = 0;
    const cached = createLiveDataCache(15_000, async () => ({ at: ++builds, gateway: { ok: true, data: {}, ms: 0 }, cards: { ok: false, reason: "x", ms: 0 }, usage: { ok: true, data: {}, ms: 0 } }), () => t);
    expect((await cached(manifest())).at).toBe(1);
    t = 16_000;
    const served = await Promise.all([cached(manifest()), cached(manifest())]);
    expect(served.map((d) => d.at)).toEqual([1, 1]);
    await new Promise((r) => setTimeout(r, 0));
    expect(builds).toBe(2);
    expect((await cached(manifest())).at).toBe(2);
  });

  it("data built while the gateway source failed is served for one TTL, then rebuilt, and never kept as the good value", async () => {
    let builds = 0, t = 0;
    const cached = createLiveDataCache(15_000, async () => ({ at: ++builds, gateway: builds === 1 ? { ok: false as const, reason: "down", ms: 0 } : { ok: true as const, data: {}, ms: 0 }, cards: { ok: false, reason: "x", ms: 0 }, usage: { ok: true, data: {}, ms: 0 } }), () => t);
    expect((await cached(manifest())).gateway.ok).toBe(false);
    t = 14_999;
    expect((await cached(manifest())).gateway.ok).toBe(false);
    expect(builds).toBe(1);
    t = 15_000;
    expect((await cached(manifest())).gateway.ok).toBe(true);
  });

  it("a down gateway polled 10 times inside the TTL runs one live build", async () => {
    let builds = 0, t = 0;
    const cached = createLiveDataCache(15_000, async () => ({ at: ++builds, gateway: { ok: false as const, reason: "down", ms: 0 }, cards: { ok: false, reason: "x", ms: 0 }, usage: { ok: true, data: {}, ms: 0 } }), () => t);
    for (let i = 0; i < 10; i += 1) { t = i * 1000; await cached(manifest()); }
    expect(builds).toBe(1);
  });

  it("a good snapshot is served stale for 4 TTLs, then the failed result shows the outage", async () => {
    let builds = 0, t = 0;
    const cached = createLiveDataCache(15_000, async () => ({ at: ++builds, gateway: builds === 1 ? { ok: true as const, data: {}, ms: 0 } : { ok: false as const, reason: "down", ms: 0 }, cards: { ok: false, reason: "x", ms: 0 }, usage: { ok: true, data: {}, ms: 0 } }), () => t);
    expect((await cached(manifest())).gateway.ok).toBe(true);
    for (t = 16_000; t < 60_000; t += 16_000) {
      expect((await cached(manifest())).gateway.ok).toBe(true);
      await new Promise((r) => setTimeout(r, 0));
    }
    t = 60_001;
    expect((await cached(manifest())).gateway.ok).toBe(false);
  });

  it("carries the review queue it is given for the squad, and no key when the queue is empty", async () => {
    const r = runner({ "workboard list": ok({ cards: [] }) });
    const deps = { run: r.run, readHostAgents: async () => [], readLibraryConfig: async () => ({}) };
    const asked: string[] = [];
    const queue = [{ cardId: "c1", title: "Urgent", member: "vale", project: "web", branch: "squad/vale/urgent-1", state: "passed" as const, priority: "P0" as const, comments: [], files: 1, updatedAt: 2 }];
    const live = await buildLiveData(manifest(), workspaces, { ...deps, readReviews: (squadId) => (asked.push(squadId), queue) });
    expect(live.reviews).toEqual(queue);
    expect(asked).toEqual(["delivery-team"]);
    expect("reviews" in (await buildLiveData(manifest(), workspaces, { ...deps, readReviews: () => [] }))).toBe(false);
    expect("reviews" in (await buildLiveData(manifest(), workspaces, deps))).toBe(false);
  });

  it("uses readHostAgents and readLibraryConfig without spawning agents list or config get, and does not block on autoStamp: false", async () => {
    const r = runner({
      "workboard list": ok({ cards: [] }),
    });
    const store = testLedger();
    let releaseStamp!: () => void;
    const stampBlocked = new Promise<void>((resolve) => { releaseStamp = resolve; });
    const sampleCards = vi.fn(async () => ({ runs: 0, sampledNow: 0, deferred: 0, errors: [] }));
    const sampler = {
      sampleCards,
      stampMembers: async () => ({}),
      stampOncePerProcess: async () => {
        await stampBlocked;
        return "stamped";
      },
      backfillCardCost: async () => {},
    };
    const live = await buildLiveData(manifest(), workspaces, {
      run: r.run,
      autoStamp: false,
      readHostAgents: async () => [{ id: "atlas", workspace: "/s/private/atlas", model: "m1" }],
      readLibraryConfig: async () => ({ plugins: { slots: { memory: "knowledge" }, entries: { knowledge: { enabled: true } } } }),
      ledger: { store, sampler },
    });
    expect(sampleCards).not.toHaveBeenCalled();
    releaseStamp();
    await vi.waitFor(() => expect(sampleCards).toHaveBeenCalledOnce());
    expect(live.gateway).toMatchObject({ ok: true, data: { atlas: { known: true, workspaceMatches: true } } });
    expect(live.knowledge).toMatchObject({ enabled: true, memorySlot: "knowledge" });
    expect(live.ledger?.ok).toBe(true);
    expect(r.calls.some((args) => args[0] === "agents" && args[1] === "list")).toBe(false);
    expect(r.calls.some((args) => args[0] === "config" && args[1] === "get")).toBe(false);
  });
});
