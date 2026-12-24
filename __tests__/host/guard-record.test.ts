import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRecordingGuard } from "../../src/host/openshell/guard-record.js";
import type { GuardData } from "../../src/host/openshell/openshell-guard.js";
import { openLedger } from "../../src/ledger/store.js";

const roots: string[] = [];
async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-guard-"));
  roots.push(dir);
  return dir;
}
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

const live: GuardData = {
  sandboxes: 1,
  events: [{ at: 1_000, member: "atlas", sandbox: "sbx-atlas", sessionKey: "agent:atlas:main", binary: "/usr/bin/curl", host: "example.com", port: 443, reason: "transparent_tcp_policy_denied" }],
};

describe("createRecordingGuard", () => {
  it("serves the stored rows after a read that throws", async () => {
    const ledger = openLedger(path.join(await tempDir(), "ledger.sqlite"));
    let fail = false;
    const guard = createRecordingGuard({
      read: async () => { if (fail) throw new Error("gateway down"); return live; },
      ledger,
      now: () => 2_000,
    });
    const events = live.events.map((event) => ({ ...event, allowable: true }));
    expect(await guard(["atlas"])).toEqual({ events, sandboxes: 1 });
    fail = true;
    expect(await guard(["atlas"])).toEqual({ events, sandboxes: 0 });
    ledger.close();
  });

  it("marks a stored row with another reason as not allowable", async () => {
    const ledger = openLedger(path.join(await tempDir(), "ledger.sqlite"));
    ledger.recordGuardDenials(live.events.map((event) => ({ ...event, reason: "credential_endpoint_mismatch" })));
    const guard = createRecordingGuard({ read: async () => ({ events: [], sandboxes: 0 }), ledger, now: () => 2_000 });
    expect((await guard(["atlas"])).events.map((event) => event.allowable)).toEqual([false]);
    ledger.close();
  });

  it("keeps a refused HTTP request's method and path, and Allow does not mark it", async () => {
    const ledger = openLedger(path.join(await tempDir(), "ledger.sqlite"));
    const reason = "L7_REQUEST deny POST example.com:443/upload reason=POST /upload not permitted by policy";
    ledger.recordGuardDenials([
      { at: 1_000, member: "atlas", sandbox: "sbx-atlas", binary: "", host: "example.com", port: 443, reason },
      ...live.events,
    ]);
    ledger.decideGuardDenials({ member: "atlas", host: "example.com", port: 443 }, "allowed-once", 1_500);
    const guard = createRecordingGuard({ read: async () => ({ events: [], sandboxes: 0 }), ledger, now: () => 2_000 });
    const events = (await guard(["atlas"])).events;
    expect(events.find((event) => event.binary === "")).toMatchObject({ method: "POST", path: "/upload", allowable: false });
    expect(events.find((event) => event.binary === "")?.decision).toBeUndefined();
    expect(events.find((event) => event.binary !== "")?.decision).toBe("allowed-once");
    ledger.close();
  });

  it("passes the read result through when the ledger is unavailable", async () => {
    const blocker = path.join(await tempDir(), "file");
    await fs.writeFile(blocker, "");
    const ledger = openLedger(path.join(blocker, "ledger.sqlite"), { logger: { error: () => {} } });
    const guard = createRecordingGuard({ read: async () => live, ledger });
    expect(await guard(["atlas"])).toBe(live);
  });
});
