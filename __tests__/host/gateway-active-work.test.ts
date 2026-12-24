import { describe, expect, it } from "vitest";

import { gatewayActiveWork, liveSwapRefusal, parseActiveWork } from "../../src/host/gateway-active-work.js";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";

const status = (activeWork: unknown): string => JSON.stringify({ shutdownBudget: { activeWork } });
const ok = (stdout: string): ClawCommandResult => ({ code: 0, stdout, stderr: "" });

describe("parseActiveWork", () => {
  it.each([null, false, "", [], -1, 0.5].map(count => ({ count })))("does not assume the gateway is idle for invalid counts ($count)", ({ count }) => {
    expect(parseActiveWork(status({ rootRequests: count }), 1).state).toBe("unreadable");
  });

  it("reads the actual activity after a startup message with braces", () => {
    expect(parseActiveWork("[plugins] loaded {board}\n" + status({ rootRequests: 2 }), 1)).toEqual({
      state: "busy", busy: { rootRequests: 1 },
    });
  });

  it("is idle when every count is zero", () => {
    expect(parseActiveWork(status({ rootRequests: 0, pluginCalls: 0 }))).toEqual({ state: "idle" });
  });

  it("is busy with the non-zero counts, past a non-JSON preamble", () => {
    expect(parseActiveWork(`config warning\n${status({ rootRequests: 1, pluginCalls: 0, agentRuns: 2 })}`)).toEqual({
      state: "busy",
      busy: { rootRequests: 1, agentRuns: 2 },
    });
  });

  it("is unreadable without JSON, without activeWork, or with a non-numeric count", () => {
    for (const text of ["", "not json {", "{}", status(undefined), status([]), status({ rootRequests: "many" })]) {
      expect(parseActiveWork(text).state).toBe("unreadable");
    }
  });
});

describe("own root requests", () => {
  it("discounts the caller's own panel requests from rootRequests only", () => {
    expect(parseActiveWork(status({ rootRequests: 1 }), 1)).toEqual({ state: "idle" });
    expect(parseActiveWork(status({ rootRequests: 3 }), 1)).toEqual({ state: "busy", busy: { rootRequests: 2 } });
    expect(parseActiveWork(status({ rootRequests: 1, agentRuns: 1 }), 1)).toEqual({ state: "busy", busy: { agentRuns: 1 } });
    expect(parseActiveWork(status({ rootRequests: 0 }), 2)).toEqual({ state: "idle" });
  });
});

describe("gatewayActiveWork / liveSwapRefusal", () => {
  it("asks the host for status with a bounded timeout and reports idle as no refusal", async () => {
    const calls: string[][] = [];
    const run = async (args: string[]) => (calls.push(args), ok(status({ rootRequests: 0 })));
    expect(await liveSwapRefusal(run)).toBeUndefined();
    expect(calls).toEqual([["gateway", "call", "status", "--json", "--timeout", "8000"]]);
  });

  it("refuses with the counts when busy", async () => {
    expect(await liveSwapRefusal(async () => ok(status({ rootRequests: 1 })))).toBe(
      "gateway has work in flight (rootRequests=1); nothing written — try again when it is idle",
    );
  });

  it("refuses when the status command fails or throws", async () => {
    expect(await gatewayActiveWork(async () => ({ code: 1, stdout: "", stderr: "down" }))).toEqual({ state: "unreadable", reason: "gateway call status exited 1" });
    expect(await liveSwapRefusal(async () => { throw new Error("spawn failed"); })).toBe(
      "gateway has work in flight (active work unreadable: spawn failed); nothing written — try again when it is idle",
    );
  });
});
