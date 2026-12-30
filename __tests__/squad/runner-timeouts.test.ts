import { describe, expect, it, vi } from "vitest";

import { cliCommandTimeoutMs } from "../../src/runners/claws-add-runner.js";
import { createGatewayRpcCaller } from "../../src/runners/gateway-rpc.js";

describe("cliCommandTimeoutMs option scanning", () => {
  it("ignores --timeout tokens appearing as option values or after --", () => {
    expect(cliCommandTimeoutMs(["agent", "--timeout", "30", "--message", "--timeout", "999"])).toBe(60_000);
    expect(cliCommandTimeoutMs(["agent", "--message", "--timeout", "999"])).toBe(120_000);
    expect(cliCommandTimeoutMs(["agent", "--timeout=45", "--message", "hi"])).toBe(75_000);
    expect(cliCommandTimeoutMs(["agent", "--", "--timeout", "999"])).toBe(120_000);
  });
});

describe("createGatewayRpcCaller CLI timeout forwarding", () => {
  it("forwards options.timeoutMs to the CLI fallback when specified", async () => {
    const directCall = vi.fn(async () => {
      throw new Error("direct failed");
    });
    const run = vi.fn(async () => ({ code: 0, stdout: JSON.stringify({ ok: true }), stderr: "" }));
    const call = createGatewayRpcCaller({ run, directCall, useDirect: true });

    await call("status", { deep: true }, { timeoutMs: 4321 });
    expect(run).toHaveBeenCalledWith([
      "gateway",
      "call",
      "status",
      "--params",
      JSON.stringify({ deep: true }),
      "--json",
      "--timeout",
      "4321",
    ]);
  });
});
