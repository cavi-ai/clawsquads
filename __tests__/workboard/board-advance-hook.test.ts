import { describe, expect, it, vi } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "../../src/runners/gateway-rpc.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { registerBoardAdvanceHook, squadIdsForMember } from "../../src/workboard/advance-hook.js";

function manifest(id: string, coordinator: string, specialists: string[] = []): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id,
    sharedDir: "/srv/" + id + "/shared",
    privateRoot: "/srv/" + id + "/private",
    coordinator: { id: coordinator },
    specialists: specialists.map((s) => ({ id: s, domain: "delivery" })),
  });
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.manifest;
}

const MANIFESTS = [manifest("squad-alpha", "member-one", ["member-two"]), manifest("squad-beta", "member-nine")];

function setup(
  run: (args: string[]) => Promise<ClawCommandResult>,
  callGateway?: GatewayRpcCaller,
  manifests = MANIFESTS,
  afterPass?: (squadId: string) => Promise<void>,
  hostConfig: unknown = { agents: { entries: { "member-one": {}, "member-two": {}, "member-nine": {} } } },
) {
  const handlers: Record<string, (event: unknown, ctx: unknown) => void> = {};
  const warn = vi.fn();
  const api = { on: (name: string, fn: (event: unknown, ctx: unknown) => void) => { handlers[name] = fn; }, logger: { warn, info() {}, error() {}, debug() {} } } as unknown as OpenClawPluginApi;
  registerBoardAdvanceHook(api, { listManifests: () => manifests, run, readHostConfig: () => hostConfig, ...(callGateway ? { callGateway } : {}), ...(afterPass ? { afterPass } : {}) });
  return { end: (agentId: string | undefined) => handlers["agent_end"]!({ success: true }, { agentId }), warn };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("squadIdsForMember", () => {
  it("names the squads whose coordinator or specialists include the agent", () => {
    expect(squadIdsForMember(MANIFESTS, "member-one")).toEqual(["squad-alpha"]);
    expect(squadIdsForMember(MANIFESTS, "member-two")).toEqual(["squad-alpha"]);
    expect(squadIdsForMember(MANIFESTS, "stranger")).toEqual([]);
    expect(squadIdsForMember(MANIFESTS, undefined)).toEqual([]);
  });
});

describe("registerBoardAdvanceHook", () => {
  it("holds automatic dispatch when a local-only member no longer has a verified model", async () => {
    const run = vi.fn(async (args: string[]) => {
      if (args[1] === "list") return { code: 0, stdout: '{"cards":[]}', stderr: "" };
      throw new Error("unexpected dispatch");
    });
    const { end, warn } = setup(run, undefined,
      [{ ...MANIFESTS[0]!, modelRouting: "local-only" }]);
    end("member-one");
    await flush();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Local only requires a verified local model"));
    expect(run.mock.calls).toEqual([[["workboard", "list", "--board", "squad-alpha", "--json"]]]);
  });

  it("runs one board dispatch for the squad of a member whose run ended", async () => {
    const run = vi.fn(async (args: string[]): Promise<ClawCommandResult> => ({
      code: 0, stdout: args[1] === "list" ? '{"cards":[]}' : "{}", stderr: "",
    }));
    const { end } = setup(run);
    end("member-two");
    await flush();
    expect(run.mock.calls.map((c) => (c as unknown as string[][])[0])).toEqual([
      ["workboard", "list", "--board", "squad-alpha", "--json"],
      ["workboard", "dispatch", "--board", "squad-alpha", "--json"],
    ]);
  });

  it("with the in-process gateway call, a finished run uses gateway RPC and starts no CLI process", async () => {
    const run = vi.fn(async (): Promise<ClawCommandResult> => ({ code: 0, stdout: "{}", stderr: "" }));
    const callGateway = vi.fn(async (method: string) => (method === "workboard.cards.list" ? { cards: [] } : {}));
    const { end } = setup(run, callGateway as unknown as GatewayRpcCaller);
    end("member-two");
    await flush();
    expect(callGateway.mock.calls).toEqual([
      ["workboard.cards.list", { boardId: "squad-alpha" }],
      ["workboard.cards.dispatchWithOptions", { boardId: "squad-alpha", maxStarts: 3 }, { scopes: ["operator.write", "operator.read"] }],
    ]);
    expect(run).not.toHaveBeenCalled();
  });

  it("logs a gateway call that fails and never throws", async () => {
    const run = vi.fn(async (): Promise<ClawCommandResult> => ({ code: 0, stdout: "{}", stderr: "" }));
    const callGateway = vi.fn(async () => {
      throw new Error("board is locked");
    });
    const { end, warn } = setup(run, callGateway as unknown as GatewayRpcCaller);
    expect(() => end("member-one")).not.toThrow();
    await flush();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("board is locked"));
    expect(run).not.toHaveBeenCalled();
  });

  it("runs nothing for an agent that is in no squad", async () => {
    const run = vi.fn(async (): Promise<ClawCommandResult> => ({ code: 0, stdout: "{}", stderr: "" }));
    const { end } = setup(run);
    end("stranger");
    end(undefined);
    await flush();
    expect(run).not.toHaveBeenCalled();
  });

  it("turns agent_end events during a running pass into exactly one follow-up pass", async () => {
    const releases: (() => void)[] = [];
    const run = vi.fn((): Promise<ClawCommandResult> => new Promise((resolve) => { releases.push(() => resolve({ code: 0, stdout: "{}", stderr: "" })); }));
    const { end } = setup(run);
    end("member-one");
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
    end("member-two");
    end("member-one");
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
    releases.shift()!();
    await flush();
    expect(run).toHaveBeenCalledTimes(2);
    releases.shift()!();
    await flush();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("starts the next board pass while a branch review of the squad still runs, one review at a time", async () => {
    const run = vi.fn(async (): Promise<ClawCommandResult> => ({ code: 0, stdout: "{}", stderr: "" }));
    const releases: (() => void)[] = [];
    const afterPass = vi.fn((): Promise<void> => new Promise((resolve) => { releases.push(resolve); }));
    const { end } = setup(run, undefined, MANIFESTS, afterPass);
    end("member-one");
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
    expect(afterPass).toHaveBeenCalledTimes(1);
    end("member-two");
    await flush();
    expect(run).toHaveBeenCalledTimes(2);
    expect(afterPass).toHaveBeenCalledTimes(1);
    releases.shift()!();
    await flush();
    expect(afterPass).toHaveBeenCalledTimes(2);
    releases.shift()!();
    await flush();
    expect(afterPass).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("logs a failing branch review and still runs the next one", async () => {
    const run = vi.fn(async (): Promise<ClawCommandResult> => ({ code: 0, stdout: "{}", stderr: "" }));
    const afterPass = vi.fn(async (): Promise<void> => { throw new Error("ledger closed"); });
    const { end, warn } = setup(run, undefined, MANIFESTS, afterPass);
    end("member-one");
    await flush();
    end("member-one");
    await flush();
    expect(afterPass).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls.map((call) => String(call[0]))).toEqual(expect.arrayContaining([expect.stringMatching(/branch review for squad-alpha failed: ledger closed/)]));
  });

  it("quarantines orphaned queued cards to blocked while healthy cards still dispatch", async () => {
    const calls: Array<{ method: string; params: unknown }> = [];
    const callGateway = vi.fn(async (method: string, params?: unknown) => {
      calls.push({ method, params });
      if (method === "workboard.cards.list") {
        return {
          cards: [
            { id: "c-del", status: "ready", agentId: "member-two", updatedAt: 10 },
            { id: "c-removed", status: "todo", agentId: "removed-member", updatedAt: 11 },
            { id: "c-backlog", status: "backlog", agentId: "member-two", updatedAt: 12 },
            { id: "c-ok", status: "ready", agentId: "member-one", updatedAt: 13 },
          ],
        };
      }
      if (method === "workboard.cards.update") return {};
      if (method === "workboard.cards.dispatchWithOptions") return { started: ["c-ok"], startFailures: [] };
      throw new Error(`unexpected ${method}`);
    });
    const run = vi.fn(async (): Promise<ClawCommandResult> => ({ code: 0, stdout: "{}", stderr: "" }));
    const { end, warn } = setup(run, callGateway as unknown as GatewayRpcCaller, MANIFESTS, undefined, { agents: { entries: { "member-one": {} } } });
    end("member-one");
    await flush();
    expect(calls.map((c) => c.method)).toEqual([
      "workboard.cards.list",
      "workboard.cards.update",
      "workboard.cards.update",
      "workboard.cards.update",
      "workboard.cards.dispatchWithOptions",
    ]);
    expect(calls[1]?.params).toMatchObject({ id: "c-del", expectedUpdatedAt: 10, patch: { status: "blocked" } });
    expect(calls[2]?.params).toMatchObject({ id: "c-removed", expectedUpdatedAt: 11, patch: { status: "blocked" } });
    expect(calls[3]?.params).toMatchObject({ id: "c-backlog", expectedUpdatedAt: 12, patch: { status: "blocked" } });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/c-del.*member-two.*no longer configured/));
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/c-removed.*removed-member.*no longer a member/));
    expect(run).not.toHaveBeenCalled();
  });

  it("still dispatches when a deleted member has no ready cards", async () => {
    const calls: string[] = [];
    const callGateway = vi.fn(async (method: string) => {
      calls.push(method);
      if (method === "workboard.cards.list") {
        return { cards: [{ id: "c-done", status: "done", agentId: "member-two" }, { id: "c-ok", status: "ready", agentId: "member-one" }] };
      }
      return { started: ["c-ok"], startFailures: [] };
    });
    const run = vi.fn(async (): Promise<ClawCommandResult> => ({ code: 0, stdout: "{}", stderr: "" }));
    const { end } = setup(run, callGateway as unknown as GatewayRpcCaller, MANIFESTS, undefined, { agents: { entries: { "member-one": {} } } });
    end("member-one");
    await flush();
    expect(calls).toEqual(["workboard.cards.list", "workboard.cards.dispatchWithOptions"]);
  });

  it("logs a failing pass and never throws", async () => {
    const run = vi.fn(async (): Promise<ClawCommandResult> => { throw new Error("spawn failed"); });
    const { end, warn } = setup(run);
    expect(() => end("member-one")).not.toThrow();
    await flush();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("spawn failed"));
  });
});
