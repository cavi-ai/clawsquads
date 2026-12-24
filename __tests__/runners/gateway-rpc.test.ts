import { describe, expect, it, vi } from "vitest";
import { createGatewayRpcCaller } from "../../src/runners/gateway-rpc.js";

describe("createGatewayRpcCaller", () => {
  it("uses directCall when useDirect is true and skips spawning CLI", async () => {
    const directCall = vi.fn(async () => ({ messages: [{ role: "assistant", text: "ok" }] }));
    const run = vi.fn(async () => ({ code: 0, stdout: "{}", stderr: "" }));
    const call = createGatewayRpcCaller({ run, directCall, useDirect: true });

    const res = await call<{ messages: Array<{ text: string }> }>("chat.history", { sessionKey: "agent:lead:main", limit: 30 });
    expect(res.messages[0]?.text).toBe("ok");
    expect(directCall).toHaveBeenCalledWith(
      "chat.history",
      { json: true, timeout: "15000" },
      { sessionKey: "agent:lead:main", limit: 30 },
      { progress: false },
    );
    expect(run).not.toHaveBeenCalled();
  });

  it("falls back to CLI runner when directCall throws", async () => {
    const directCall = vi.fn(async () => {
      throw new Error("direct transport unavailable");
    });
    const run = vi.fn(async () => ({ code: 0, stdout: JSON.stringify({ ok: true, via: "cli" }), stderr: "" }));
    const call = createGatewayRpcCaller({ run, directCall, useDirect: true });

    const res = await call<{ ok: boolean; via: string }>("status", { deep: true });
    expect(res).toEqual({ ok: true, via: "cli" });
    expect(run).toHaveBeenCalledWith(["gateway", "call", "status", "--params", JSON.stringify({ deep: true }), "--json"]);
    await expect(call("workboard.cards.create", { title: "Once" })).rejects.toThrow("direct transport unavailable");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("skips directCall when useDirect is false and throws on CLI failure", async () => {
    const directCall = vi.fn(async () => ({}));
    const run = vi.fn(async () => ({ code: 1, stdout: "", stderr: "gateway down" }));
    const call = createGatewayRpcCaller({ run, directCall, useDirect: false });

    await expect(call("status")).rejects.toThrow("gateway down");
    expect(directCall).not.toHaveBeenCalled();
  });
});

describe("createGatewayRpcCaller scopes", () => {
  it("asks the direct call for the scopes a caller names", async () => {
    const directCall = vi.fn(async () => ({ started: [] }));
    const run = vi.fn(async () => ({ code: 0, stdout: "{}", stderr: "" }));
    const call = createGatewayRpcCaller({ run, directCall, useDirect: true });
    await call("workboard.cards.dispatch", { boardId: "crew" }, { scopes: ["operator.admin", "operator.write", "operator.read"] });
    expect(directCall).toHaveBeenCalledWith(
      "workboard.cards.dispatch",
      { json: true, timeout: "15000" },
      { boardId: "crew" },
      { progress: false, scopes: ["operator.admin", "operator.write", "operator.read"] },
    );
    expect(run).not.toHaveBeenCalled();
  });
});
