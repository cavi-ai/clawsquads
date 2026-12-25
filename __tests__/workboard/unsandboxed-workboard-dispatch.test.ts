import { describe, expect, it, vi } from "vitest";
import { cliWorkboardPort, gatewayWorkboardPort } from "../../src/host/host-port.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { runCardRetry, runCardReturn, runCardStart } from "../../src/control-ui/panel/panel-actions/board-actions.js";
import { needsUnrestrictedWorkboard, openclawBoardAdapter } from "../../src/workboard/adapters/openclaw-board-adapter.js";
import { confinementDiagnostic } from "../../src/workboard/dispatch-confinement.js";
import type { GatewayRpcCaller } from "../../src/runners/gateway-rpc.js";
import { harness, ok } from "../helpers/panel-actions-harness.js";

const UNRESTRICTED = ["operator.admin", "operator.write", "operator.read"];
const RESTRICTED_DISPATCH = ["operator.write", "operator.read"];

function makeManifest(sandboxEnabled: boolean): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "media",
    sharedDir: "/srv/squads/media/shared",
    privateRoot: "/srv/squads/media/private",
    sandbox: { enabled: sandboxEnabled, backend: sandboxEnabled ? "docker" : undefined },
    coordinator: { id: "machine" },
    specialists: [{ id: "pac", domain: "audio" }],
    ephemerals: [],
    workflows: [],
  });
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.manifest;
}

function recordGateway() {
  const calls: { method: string; params: unknown; options: unknown }[] = [];
  const callGateway: GatewayRpcCaller = async (method, params, options) => {
    calls.push({ method, params, options });
    if (method === "workboard.cards.create") return { card: { id: "c-new" } } as never;
    if (method === "workboard.cards.dispatch") return { started: ["c-1"], startFailures: [] } as never;
    if (method === "workboard.cards.list") return { cards: [] } as never;
    return {} as never;
  };
  return { calls, callGateway };
}

describe("unsandboxed Workboard dispatch", () => {
  it("requests operator.admin scopes on writes, starts, and dispatch only when unrestricted is enabled", async () => {
    const rest = cliWorkboardPort(async () => ok("{}"));
    const unrestricted = recordGateway();
    const unrestrictedPort = gatewayWorkboardPort(unrestricted.callGateway, rest, { unrestricted: true });

    await unrestrictedPort.createCard({ title: "t", agentId: "machine", boardId: "media", priority: "normal" });
    await unrestrictedPort.updateCard({ id: "c-1", expectedUpdatedAt: 10, patch: { workspace: { kind: "scratch" } } });
    await unrestrictedPort.startCard("c-1");
    await unrestrictedPort.dispatch("media");

    expect(unrestricted.calls.map((c) => [c.method, c.options])).toEqual([
      ["workboard.cards.create", { scopes: UNRESTRICTED }],
      ["workboard.cards.update", { scopes: UNRESTRICTED }],
      ["workboard.cards.start", { scopes: UNRESTRICTED }],
      ["workboard.cards.dispatch", { scopes: UNRESTRICTED }],
    ]);

    const defaultGw = recordGateway();
    const defaultPort = gatewayWorkboardPort(defaultGw.callGateway, rest);
    await defaultPort.createCard({ title: "t", agentId: "machine", boardId: "media", priority: "normal" });
    await defaultPort.updateCard({ id: "c-1", expectedUpdatedAt: 10, patch: { status: "todo" } });
    await defaultPort.startCard("c-1");
    await defaultPort.dispatch("media");

    expect(defaultGw.calls.map((c) => [c.method, c.options])).toEqual([
      ["workboard.cards.create", undefined],
      ["workboard.cards.update", undefined],
      ["workboard.cards.start", undefined],
      ["workboard.cards.dispatch", { scopes: RESTRICTED_DISPATCH }],
    ]);
  });

  it("enables unrestricted mode on openclawBoardAdapter only for unsandboxed squads or mode:off members", async () => {
    const sandboxed = makeManifest(true);
    const unsandboxed = makeManifest(false);
    const allSandboxedCfg = { agents: { defaults: { sandbox: { mode: "non-main", backend: "docker" } }, list: [] } };
    const memberOffCfg = {
      agents: {
        defaults: { sandbox: { mode: "non-main", backend: "docker" } },
        list: [{ id: "machine", sandbox: { mode: "off" } }],
      },
    };

    expect(needsUnrestrictedWorkboard(unsandboxed, allSandboxedCfg)).toBe(true);
    expect(needsUnrestrictedWorkboard(sandboxed, memberOffCfg)).toBe(true);
    expect(needsUnrestrictedWorkboard(sandboxed, allSandboxedCfg)).toBe(false);
    expect(needsUnrestrictedWorkboard(sandboxed, { agents: { entries: { machine: {} } } })).toBe(false);
    expect(needsUnrestrictedWorkboard(sandboxed, undefined)).toBe(false);

    const offGw = recordGateway();
    await openclawBoardAdapter.createPort({
      run: async () => ok("{}"),
      callGateway: offGw.callGateway,
      manifest: sandboxed,
      hostConfig: memberOffCfg,
    }).startCard("c-1");
    expect(offGw.calls).toEqual([{ method: "workboard.cards.start", params: { id: "c-1" }, options: { scopes: UNRESTRICTED } }]);

    const onGw = recordGateway();
    await openclawBoardAdapter.createPort({
      run: async () => ok("{}"),
      callGateway: onGw.callGateway,
      manifest: sandboxed,
      hostConfig: allSandboxedCfg,
    }).startCard("c-1");
    expect(onGw.calls).toEqual([{ method: "workboard.cards.start", params: { id: "c-1" }, options: undefined }]);
  });

  it("reconciles a restricted card before Start on an unsandboxed squad", async () => {
    const m = makeManifest(true);
    const hostConfig = { agents: { list: [{ id: "machine", sandbox: { mode: "off", backend: "openshell" } }] } };
    const card = {
      id: "c-restricted",
      agentId: "machine",
      status: "todo",
      updatedAt: 100,
      metadata: {
        automation: {
          workspace: { kind: "dir", path: "/srv/squads/media/shared" },
          workspaceAccess: { unrestricted: false, roots: ["/tmp"], writable: true },
        },
      },
    };
    const calls: { method: string; params: unknown; options: unknown }[] = [];
    const callGateway: GatewayRpcCaller = async (method, params, options) => {
      calls.push({ method, params, options });
      if (method === "workboard.cards.list") return { cards: [card] } as never;
      return {} as never;
    };
    const { deps } = harness({ callGateway, readHostConfig: () => hostConfig }, m);

    const res = await runCardStart(deps, m, { cardId: "c-restricted" });
    expect(res).toEqual({ ok: true, cardId: "c-restricted" });
    expect(calls.slice(1)).toEqual([
      {
        method: "workboard.cards.update",
        params: {
          id: "c-restricted",
          expectedUpdatedAt: 100,
          patch: { workspace: { kind: "dir", path: "/srv/squads/media/shared" } },
        },
        options: { scopes: UNRESTRICTED },
      },
      {
        method: "workboard.cards.start",
        params: { id: "c-restricted" },
        options: { scopes: UNRESTRICTED },
      },
    ]);
  });

  it("reconciles a blocked restricted card atomically during Retry", async () => {
    const m = makeManifest(false);
    const card = {
      id: "c-blocked",
      agentId: "machine",
      status: "blocked",
      updatedAt: 200,
      metadata: {
        automation: {
          workspaceAccess: { unrestricted: false, roots: ["/tmp"], writable: true },
        },
      },
    };
    const calls: { method: string; params: unknown; options: unknown }[] = [];
    const callGateway: GatewayRpcCaller = async (method, params, options) => {
      calls.push({ method, params, options });
      if (method === "workboard.cards.list") return { cards: [card] } as never;
      return {} as never;
    };
    const { deps } = harness({ callGateway, readHostConfig: () => ({}) }, m);

    const res = await runCardRetry(deps, m, { cardId: "c-blocked" });
    expect(res).toEqual({ ok: true, cardId: "c-blocked", started: true });
    expect(calls.slice(1)).toEqual([
      {
        method: "workboard.cards.update",
        params: {
          id: "c-blocked",
          expectedUpdatedAt: 200,
          patch: { status: "todo", workspace: { kind: "scratch" } },
        },
        options: { scopes: UNRESTRICTED },
      },
      {
        method: "workboard.cards.start",
        params: { id: "c-blocked" },
        options: { scopes: UNRESTRICTED },
      },
    ]);
  });

  it("does not widen a restricted card for a sandboxed agent", async () => {
    const m = makeManifest(true);
    const hostConfig = { agents: { defaults: { sandbox: { mode: "non-main", backend: "docker" } }, list: [] } };
    const card = {
      id: "c-sandboxed",
      agentId: "machine",
      status: "todo",
      updatedAt: 300,
      metadata: {
        automation: {
          workspace: { kind: "dir", path: "/srv/squads/media/shared" },
          workspaceAccess: { unrestricted: false, roots: ["/srv/squads/media/shared"], writable: true },
        },
      },
    };
    const calls: { method: string; params: unknown; options: unknown }[] = [];
    const callGateway: GatewayRpcCaller = async (method, params, options) => {
      calls.push({ method, params, options });
      if (method === "workboard.cards.list") return { cards: [card] } as never;
      return {} as never;
    };
    const { deps } = harness({ callGateway, readHostConfig: () => hostConfig }, m);

    const res = await runCardStart(deps, m, { cardId: "c-sandboxed" });
    expect(res).toEqual({ ok: true, cardId: "c-sandboxed" });
    expect(calls.map((c) => c.method)).toEqual(["workboard.cards.list", "workboard.cards.start"]);
    expect(calls[1]!.options).toBeUndefined();
  });

  it.each([
    { agentId: "machine", writable: false },
    { agentId: "outside-member", writable: true },
  ])("preserves restricted workspace access for $agentId with writable=$writable", async ({ agentId, writable }) => {
    const manifest = makeManifest(false);
    const card = {
      id: "card-1", agentId, status: "todo", updatedAt: 100,
      metadata: { automation: { workspaceAccess: { unrestricted: false, roots: ["/tmp"], writable } } },
    };
    const calls: string[] = [];
    const callGateway: GatewayRpcCaller = async (method) => {
      calls.push(method);
      if (method === "workboard.cards.list") return { cards: [card] } as never;
      if (method === "workboard.cards.start") throw new Error("Workspace access disallows dispatch.");
      return {} as never;
    };
    const { deps } = harness({ callGateway, readHostConfig: () => ({}) }, manifest);

    expect(await runCardStart(deps, manifest, { cardId: card.id })).toMatchObject({ ok: false });
    expect(calls).toEqual(["workboard.cards.list", "workboard.cards.start"]);
  });

  it("includes workspace when returning a restricted review card for an unsandboxed squad", async () => {
    const m = makeManifest(false);
    const card = {
      id: "c-review",
      agentId: "machine",
      status: "review",
      updatedAt: 400,
      metadata: {
        comments: [],
        automation: {
          workspace: { kind: "dir", path: "/srv/squads/media/shared" },
          workspaceAccess: { unrestricted: false, roots: ["/tmp"], writable: true },
        },
      },
    };
    const calls: { method: string; params: unknown; options: unknown }[] = [];
    const callGateway: GatewayRpcCaller = async (method, params, options) => {
      calls.push({ method, params, options });
      if (method === "workboard.cards.list") return { cards: [card] } as never;
      return {} as never;
    };
    const { deps } = harness({ callGateway, readHostConfig: () => ({}), now: vi.fn(() => 999) }, m);

    const res = await runCardReturn(deps, m, { cardId: "c-review", note: "Fix audio sync" });
    expect(res).toEqual({ ok: true, cardId: "c-review", started: true });
    expect(calls[1]).toMatchObject({
      method: "workboard.cards.update",
      params: {
        id: "c-review",
        expectedUpdatedAt: 400,
        patch: {
          status: "todo",
          workspace: { kind: "dir", path: "/srv/squads/media/shared" },
          metadata: { comments: [expect.objectContaining({ body: "Fix audio sync", createdAt: 999 })] },
        },
      },
      options: { scopes: UNRESTRICTED },
    });
  });

  it("returns an actionable diagnostic for the unsandboxed restricted Workboard error", () => {
    const message = confinementDiagnostic(["target agent is not sandboxed for this restricted Workboard card."]);
    expect(message).toMatch(/restricted workspace access while its target agent is unsandboxed/i);
  });
});
