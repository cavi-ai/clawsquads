import { describe, expect, it } from "vitest";

import { createSwrCache } from "../../../src/control-ui/data/stores/swr-cache.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe("createSwrCache", () => {
  it("a fresh hit returns the cached value without building", async () => {
    let t = 0, builds = 0;
    const cache = createSwrCache(100, async (key) => `${key}#${++builds}`, () => t);
    expect(await cache.get("a")).toBe("a#1");
    t = 99;
    expect(await cache.get("a")).toBe("a#1");
    expect(builds).toBe(1);
  });

  it("a stale hit returns the old value at once and triggers one rebuild that the next hit sees", async () => {
    let t = 0, builds = 0;
    const gate = deferred<void>();
    const cache = createSwrCache(100, async (key) => { builds += 1; if (builds > 1) await gate.promise; return `${key}#${builds}`; }, () => t);
    await cache.get("a");
    t = 150;
    expect(await cache.get("a")).toBe("a#1");
    expect(builds).toBe(2);
    gate.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(await cache.get("a")).toBe("a#2");
    expect(builds).toBe(2);
  });

  it("concurrent stale hits share one rebuild", async () => {
    let t = 0, builds = 0;
    const gate = deferred<void>();
    const cache = createSwrCache(100, async () => { builds += 1; if (builds > 1) await gate.promise; return builds; }, () => t);
    await cache.get("a");
    t = 500;
    const served = await Promise.all([cache.get("a"), cache.get("a"), cache.get("a")]);
    expect(served).toEqual([1, 1, 1]);
    expect(builds).toBe(2);
    gate.resolve();
  });

  it("concurrent first hits share one build", async () => {
    let builds = 0;
    const gate = deferred<void>();
    const cache = createSwrCache(100, async () => { builds += 1; await gate.promise; return "v"; });
    const all = Promise.all([cache.get("a"), cache.get("a")]);
    gate.resolve();
    expect(await all).toEqual(["v", "v"]);
    expect(builds).toBe(1);
  });

  it("a failed rebuild keeps the last good value and the next stale hit retries", async () => {
    let t = 0, builds = 0;
    const cache = createSwrCache(100, async () => { builds += 1; if (builds === 2) throw new Error("down"); return `v${builds}`; }, () => t);
    expect(await cache.get("a")).toBe("v1");
    t = 150;
    expect(await cache.get("a")).toBe("v1");
    await new Promise((r) => setTimeout(r, 0));
    expect(await cache.get("a")).toBe("v1");
    await new Promise((r) => setTimeout(r, 0));
    expect(builds).toBe(3);
    expect(await cache.get("a")).toBe("v3");
  });

  it("a build with no good value yet rejects to its callers and the next call builds again", async () => {
    let builds = 0;
    const cache = createSwrCache(100, async () => { builds += 1; if (builds === 1) throw new Error("boom"); return "ok"; });
    await expect(cache.get("a")).rejects.toThrow("boom");
    expect(await cache.get("a")).toBe("ok");
  });

  it("freshness runs from the moment a build finished, not from when it started", async () => {
    let t = 0, builds = 0;
    const cache = createSwrCache(100, async () => { builds += 1; t += 500; return builds; }, () => t);
    expect(await cache.get("a")).toBe(1);
    expect(await cache.get("a")).toBe(1);
    expect(builds).toBe(1);
  });

  it("never serves one key's value for another", async () => {
    let t = 0;
    const gate = deferred<void>();
    const cache = createSwrCache(100, async (key) => { if (t > 0) await gate.promise; return `${key}@${t}`; }, () => t);
    await cache.get("a");
    t = 500;
    const b = cache.get("b");
    expect(await cache.get("a")).toBe("a@0");
    gate.resolve();
    expect(await b).toBe("b@500");
  });

  it("a result `usable` rejects is returned to the caller, served for one TTL, and never kept as the good value", async () => {
    let t = 0, builds = 0;
    const cache = createSwrCache(100, async () => { builds += 1; return { ok: builds >= 3, n: builds }; }, () => t, (v) => v.ok);
    expect((await cache.get("a")).ok).toBe(false);
    expect((await cache.get("a")).n).toBe(1);
    t = 100;
    expect((await cache.get("a")).n).toBe(2);
    t = 200;
    expect((await cache.get("a")).n).toBe(3);
    expect((await cache.get("a")).n).toBe(3);
    expect(builds).toBe(3);
    t = 500;
    // A later unusable rebuild keeps the last good value.
    const next = { ok: false, n: 0 };
    const guarded = createSwrCache(100, async () => next, () => t, (v) => v.ok);
    expect(await guarded.get("a")).toBe(next);
    expect(await guarded.get("a")).toBe(next);
  });

  it("a down source polled 10 times inside the TTL is built once", async () => {
    let t = 0, builds = 0;
    const cache = createSwrCache(100, async () => { builds += 1; return { ok: false, n: builds }; }, () => t, (v) => v.ok);
    for (let i = 0; i < 10; i += 1) {
      t = i * 9;
      expect((await cache.get("a")).n).toBe(1);
    }
    expect(builds).toBe(1);
    t = 100;
    expect((await cache.get("a")).n).toBe(2);
    expect(builds).toBe(2);
  });

  it("a down source with a good value is rebuilt once per TTL, not on every call", async () => {
    let t = 0, builds = 0;
    const cache = createSwrCache(100, async () => { builds += 1; return { ok: builds === 1, n: builds }; }, () => t, (v) => v.ok, 1000);
    expect((await cache.get("a")).n).toBe(1);
    t = 150;
    expect((await cache.get("a")).n).toBe(1);
    await new Promise((r) => setTimeout(r, 0));
    expect(builds).toBe(2);
    for (let i = 0; i < 10; i += 1) {
      t = 150 + i * 5;
      expect((await cache.get("a")).n).toBe(1);
    }
    await new Promise((r) => setTimeout(r, 0));
    expect(builds).toBe(2);
  });

  it("a good value served past maxStaleMs gives way to the newer failed result", async () => {
    let t = 0, builds = 0;
    const cache = createSwrCache(100, async () => { builds += 1; return { ok: builds === 1, n: builds }; }, () => t, (v) => v.ok, 400);
    expect((await cache.get("a")).n).toBe(1);
    t = 150;
    expect((await cache.get("a")).n).toBe(1);
    await new Promise((r) => setTimeout(r, 0));
    t = 399;
    expect(await cache.get("a")).toMatchObject({ ok: true, n: 1 });
    await new Promise((r) => setTimeout(r, 0));
    t = 401;
    expect(await cache.get("a")).toMatchObject({ ok: false });
  });

  it("past maxStaleMs with no newer failed result the caller awaits a rebuild", async () => {
    let t = 0, builds = 0;
    const cache = createSwrCache(100, async () => { builds += 1; return `v${builds}`; }, () => t, () => true, 400);
    expect(await cache.get("a")).toBe("v1");
    t = 500;
    expect(await cache.get("a")).toBe("v2");
  });

  it("with keepServing, a good value past maxStaleMs is served once more while one rebuild runs behind it", async () => {
    let t = 0, builds = 0;
    const rebuild = Promise.withResolvers<void>();
    const cache = createSwrCache(100, async () => { builds += 1; if (builds > 1) await rebuild.promise; return `v${builds}`; }, () => t, () => true, 400, true);
    expect(await cache.get("a")).toBe("v1");
    t = 500;
    expect(await cache.get("a")).toBe("v1");
    expect(await cache.get("a")).toBe("v1");
    expect(builds).toBe(2);
    rebuild.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(await cache.get("a")).toBe("v2");
    expect(builds).toBe(2);
  });

  it("a failed result is replaced by a later good one", async () => {
    let t = 0, builds = 0;
    const cache = createSwrCache(100, async () => { builds += 1; return { ok: builds >= 2, n: builds }; }, () => t, (v) => v.ok, 400);
    expect((await cache.get("a")).ok).toBe(false);
    t = 100;
    expect((await cache.get("a")).n).toBe(2);
    t = 150;
    expect((await cache.get("a")).n).toBe(2);
    expect(builds).toBe(2);
  });

  it("a stale good value survives an unusable rebuild", async () => {
    let t = 0, builds = 0;
    const cache = createSwrCache(100, async () => { builds += 1; return { ok: builds === 1, n: builds }; }, () => t, (v) => v.ok);
    expect((await cache.get("a")).n).toBe(1);
    t = 150;
    expect((await cache.get("a")).n).toBe(1);
    await new Promise((r) => setTimeout(r, 0));
    expect((await cache.get("a")).n).toBe(1);
  });

  it("get after expire awaits a new build and returns its value, and peek keeps the last good value", async () => {
    let builds = 0;
    const gate = deferred<void>();
    const cache = createSwrCache(1000, async () => { builds += 1; if (builds > 1) await gate.promise; return `v${builds}`; });
    expect(await cache.get("a")).toBe("v1");
    cache.expire("a");
    expect(cache.peek("a")).toBe("v1");
    expect(cache.peekFresh("a")).toBeUndefined();
    const next = cache.get("a");
    const joined = cache.getFresh("a");
    expect(builds).toBe(2);
    gate.resolve();
    expect(await next).toBe("v2");
    expect(await joined).toBe("v2");
    expect(await cache.get("a")).toBe("v2");
    expect(builds).toBe(2);
  });

  it("drops invalidated data even when the new source is unavailable", async () => {
    let time = 0;
    const cache = createSwrCache(10, async () => time, () => time, (value) => value !== 20);
    expect(await cache.getFresh("a")).toBe(0);
    time = 10;
    expect(cache.peekFresh("a")).toBeUndefined();
    expect(await cache.getFresh("a")).toBe(10);
    cache.expire("a");
    time = 20;
    expect(await cache.getFresh("a")).toBe(20);
    expect(cache.peekFresh("a")).toBeUndefined();
    expect(await cache.get("a")).toBe(20);
  });

  it("a build in flight when expire is called never becomes the good value", async () => {
    const gates = [deferred<string>(), deferred<string>()];
    let builds = 0;
    const cache = createSwrCache(1000, async () => gates[builds++]!.promise);
    const before = cache.get("a");
    cache.expire("a");
    const after = cache.get("a");
    expect(builds).toBe(2);
    gates[1]!.resolve("new");
    expect(await after).toBe("new");
    gates[0]!.resolve("old");
    await before;
    expect(cache.peek("a")).toBe("new");
    expect(await cache.get("a")).toBe("new");
  });

  it("concurrent gets after expire share one new build", async () => {
    let builds = 0;
    const cache = createSwrCache(1000, async () => ++builds);
    await cache.get("a");
    cache.expire("a");
    expect(await Promise.all([cache.get("a"), cache.get("a")])).toEqual([2, 2]);
    expect(builds).toBe(2);
  });
});

