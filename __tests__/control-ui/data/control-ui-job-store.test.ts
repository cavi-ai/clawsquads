import { describe, expect, it } from "vitest";

import { createJobStore, type JobOutcome } from "../../../src/control-ui/data/stores/job-store.js";

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("job store", () => {
  it("runs a job: running with its progress, then done with the result", async () => {
    const store = createJobStore();
    const gate = deferred<JobOutcome>();
    let report: (step: number, of: number) => void = () => {};
    const { job, existing } = store.start("s", "k", "scan", { a: 1 }, (progress) => {
      report = progress;
      return gate.promise;
    });
    expect(existing).toBe(false);
    expect(job).toMatchObject({ action: "scan", state: "running", args: { a: 1 } });
    report(2, 5);
    expect(store.get("s", job.id)).toMatchObject({ state: "running", step: 2, of: 5 });
    gate.resolve({ ok: true, result: { found: 3 } });
    await tick();
    expect(store.get("s", job.id)).toMatchObject({ state: "done", result: { found: 3 }, step: 2, of: 5 });
    expect(store.get("s", job.id)?.finishedAt).toBeTypeOf("number");
  });

  it("fails on a refused outcome (keeping its result) and on a thrown error", async () => {
    const store = createJobStore();
    const refused = store.start("s", "a", "x", undefined, async () => ({ ok: false, errors: ["no"], result: { nonce: "n" } })).job;
    const thrown = store.start("s", "b", "x", undefined, async () => {
      throw new Error("boom");
    }).job;
    await tick();
    expect(store.get("s", refused.id)).toMatchObject({ state: "failed", errors: ["no"], result: { nonce: "n" } });
    expect(store.get("s", thrown.id)).toMatchObject({ state: "failed", errors: ["boom"] });
  });

  it("a second start with the same dedupe key while running returns the running job; after it finishes a new one starts", async () => {
    const store = createJobStore();
    const gate = deferred<JobOutcome>();
    const first = store.start("s", "k", "x", undefined, () => gate.promise);
    const second = store.start("s", "k", "x", undefined, async () => ({ ok: true, result: 2 }));
    expect(second.existing).toBe(true);
    expect(second.job.id).toBe(first.job.id);
    gate.resolve({ ok: true, result: 1 });
    await tick();
    const third = store.start("s", "k", "x", undefined, async () => ({ ok: true, result: 3 }));
    expect(third.existing).toBe(false);
    expect(third.job.id).not.toBe(first.job.id);
  });

  it("expires a finished job after the ttl, a stuck one after the max run, and never serves another scope's job", async () => {
    let t = 1_000;
    const store = createJobStore({ ttlMs: 100, maxRunMs: 500, now: () => t });
    const done = store.start("s", "a", "x", undefined, async () => ({ ok: true, result: 1 })).job;
    store.start("s", "b", "x", undefined, () => new Promise<JobOutcome>(() => {}));
    await tick();
    expect(store.get("other", done.id)).toBeUndefined();
    t += 99;
    expect(store.get("s", done.id)?.state).toBe("done");
    t += 2;
    expect(store.get("s", done.id)).toBeUndefined();
    expect(store.size("s")).toBe(1);
    t += 500;
    expect(store.size("s")).toBe(0);
  });
});
