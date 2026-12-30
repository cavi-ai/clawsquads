import { describe, expect, it, vi } from "vitest";
import { cliWorkboardPort, gatewayWorkboardPort } from "../../src/host/host-port.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { runCardRetry, runCardReturn, runCardStart } from "../../src/control-ui/panel/panel-actions/board-actions.js";
import { unrestrictedWorkboardAgents, openclawBoardAdapter } from "../../src/workboard/adapters/openclaw-board-adapter.js";
import type { OpenClawPluginApi } from "../../api.js";
import { openLedger } from "../../src/ledger/store.js";
import { cliGitPort } from "../../src/host/git-port.js";
import { reviewWaitingBranches } from "../../src/workboard/branch-review.js";
import { registerSquadWorkboardTools } from "../../src/workboard/tools.js";
import { confinementDiagnostic } from "../../src/workboard/dispatch-confinement.js";
import { createSquadCard } from "../../src/workboard/workboard-runner.js";
import { runWorkflowStart } from "../../src/workflow/workboard-workflow.js";
import type { GatewayRpcCaller } from "../../src/runners/gateway-rpc.js";
import { harness, ok } from "../helpers/panel-actions-harness.js";

const UNRESTRICTED = ["operator.admin", "operator.write", "operator.read"];
const RESTRICTED_DISPATCH = ["operator.write", "operator.read"];
const mixedHostConfig = {
  agents: {
    defaults: { sandbox: { mode: "non-main", backend: "docker" } },
    list: [{ id: "atlas", sandbox: { mode: "off" } }, { id: "nova" }],
  },
};

function makeManifest(sandboxEnabled: boolean): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "media",
    sharedDir: "/srv/squads/media/shared",
    privateRoot: "/srv/squads/media/private",
    sandbox: { enabled: sandboxEnabled, backend: sandboxEnabled ? "docker" : undefined },
    coordinator: { id: "atlas" },
    specialists: [{ id: "nova", domain: "audio" }],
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
    if (method === "workboard.cards.dispatch" || method === "workboard.cards.dispatchWithOptions") return { started: ["c-1"], startFailures: [] } as never;
    if (method === "workboard.cards.list") return { cards: [] } as never;
    return {} as never;
  };
  return { calls, callGateway };
}

describe("unsandboxed Workboard dispatch", () => {
  it("requests operator.admin only for an eligible assignee on exact workspace operations", async () => {
    const rest = cliWorkboardPort(async () => ok("{}"));
    const unrestricted = recordGateway();
    const unrestrictedPort = gatewayWorkboardPort(unrestricted.callGateway, rest, { unrestrictedAgentIds: new Set(["atlas"]) });

    await unrestrictedPort.createCard({ title: "t", agentId: "atlas", boardId: "media", priority: "normal" });
    await unrestrictedPort.updateCard({ id: "c-1", expectedUpdatedAt: 10, patch: { workspace: { kind: "scratch" } } }, "atlas");
    await unrestrictedPort.startCard("c-1", "atlas");
    await unrestrictedPort.updateCard({ id: "c-1", expectedUpdatedAt: 20, patch: { status: "todo" } }, "atlas");
    await unrestrictedPort.dispatch("media");

    expect(unrestricted.calls.map((c) => [c.method, c.options])).toEqual([
      ["workboard.cards.create", { scopes: UNRESTRICTED }],
      ["workboard.cards.update", { scopes: UNRESTRICTED }],
      ["workboard.cards.start", { scopes: UNRESTRICTED }],
      ["workboard.cards.update", undefined],
      ["workboard.cards.dispatchWithOptions", { scopes: RESTRICTED_DISPATCH }],
    ]);

    const defaultGw = recordGateway();
    const defaultPort = gatewayWorkboardPort(defaultGw.callGateway, rest);
    await defaultPort.createCard({ title: "t", agentId: "atlas", boardId: "media", priority: "normal" });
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

  it("keeps Docker members restricted even with a mode:off teammate or a disabled manifest sandbox", async () => {
    const sandboxed = makeManifest(true);
    const unsandboxed = makeManifest(false);
    const allSandboxedCfg = { agents: { defaults: { sandbox: { mode: "non-main", backend: "docker" } }, list: [] } };
    expect(unrestrictedWorkboardAgents(unsandboxed, {})).toEqual(new Set(["atlas", "nova"]));
    expect(unrestrictedWorkboardAgents(unsandboxed, allSandboxedCfg)).toEqual(new Set());
    expect(unrestrictedWorkboardAgents(sandboxed, mixedHostConfig)).toEqual(new Set(["atlas"]));
    expect(unrestrictedWorkboardAgents(sandboxed, allSandboxedCfg)).toEqual(new Set());
    expect(unrestrictedWorkboardAgents(sandboxed, { agents: { entries: { atlas: {} } } })).toEqual(new Set());
    expect(unrestrictedWorkboardAgents(sandboxed, undefined)).toEqual(new Set());

    const offGw = recordGateway();
    const mixed = openclawBoardAdapter.createPort({
      run: async () => ok("{}"),
      callGateway: offGw.callGateway,
      manifest: sandboxed,
      hostConfig: mixedHostConfig,
    });
    await mixed.startCard("c-1", "atlas");
    await mixed.createCard({ title: "t", agentId: "nova", boardId: "media", priority: "normal" });
    await mixed.startCard("c-2", "nova");
    expect(offGw.calls.map(({ method, options }) => [method, options])).toEqual([
      ["workboard.cards.start", { scopes: UNRESTRICTED }],
      ["workboard.cards.create", undefined],
      ["workboard.cards.start", undefined],
    ]);

    const onGw = recordGateway();
    await openclawBoardAdapter.createPort({
      run: async () => ok("{}"),
      callGateway: onGw.callGateway,
      manifest: sandboxed,
      hostConfig: allSandboxedCfg,
    }).startCard("c-1", "atlas");
    expect(onGw.calls).toEqual([{ method: "workboard.cards.start", params: { id: "c-1" }, options: undefined }]);
  });

  it("falls back to an exact start only for a ready unsandboxed card with unrestricted persisted access", async () => {
    const card = (id: string, agentId: string, unrestricted: boolean) => ({
      id, agentId, status: "ready", metadata: { automation: { workspaceAccess: { unrestricted, writable: false } } },
    });
    const cards = [card("off", "atlas", true), card("docker", "nova", true), card("read-only", "atlas", false)];
    const failures = cards.map(({ id }) => ({ cardId: id, error: "target agent is not sandboxed for this restricted Workboard card." }));
    const calls: { method: string; params: unknown; options: unknown }[] = [];
    const callGateway: GatewayRpcCaller = async (method, params, options) => {
      calls.push({ method, params, options });
      if (method === "workboard.cards.dispatchWithOptions") return { started: [], startFailures: failures } as never;
      if (method === "workboard.cards.list") return { cards } as never;
      return { card: cards[0] } as never;
    };
    const port = openclawBoardAdapter.createPort({ run: async () => ok("{}"), callGateway, manifest: makeManifest(true), hostConfig: mixedHostConfig });

    expect(await port.dispatch("media")).toEqual({ ok: true, value: { started: [{ card: cards[0] }], startFailures: failures.slice(1) } });
    expect(calls).toEqual([
      { method: "workboard.cards.dispatchWithOptions", params: { boardId: "media", maxStarts: 3 }, options: { scopes: RESTRICTED_DISPATCH } },
      { method: "workboard.cards.list", params: { boardId: "media" }, options: undefined },
      { method: "workboard.cards.start", params: { id: "off" }, options: { scopes: UNRESTRICTED } },
    ]);
  });

  it("uses the configured native Workboard port for each workflow card's creation and start", async () => {
    const manifest = makeManifest(true);
    manifest.workflows = [{ id: "mixed", steps: [
      { id: "draft", title: "Draft", runner: "atlas" },
      { id: "review", title: "Review", runner: "nova" },
    ] }];
    const calls: { method: string; params: unknown; options: unknown }[] = [];
    const callGateway: GatewayRpcCaller = async (method, params, options) => {
      calls.push({ method, params, options });
      if (method === "workboard.cards.list") return { cards: [] } as never;
      if (method === "workboard.cards.create") return { card: { id: params?.agentId } } as never;
      return {} as never;
    };
    const { deps } = harness({ callGateway, createLinkedCard: createSquadCard, readHostConfig: () => mixedHostConfig }, manifest);

    expect(await runWorkflowStart(deps, manifest, { workflowId: "mixed" }))
      .toMatchObject({ ok: true, started: ["draft", "review"], startFailures: [] });
    expect(calls.slice(1).map(({ method, options }) => [method, options])).toEqual([
      ["workboard.cards.create", { scopes: UNRESTRICTED }],
      ["workboard.cards.create", undefined],
      ["workboard.cards.start", { scopes: UNRESTRICTED }],
      ["workboard.cards.start", undefined],
    ]);
  });

  it("reconciles a restricted card before Start on an unsandboxed squad", async () => {
    const m = makeManifest(true);
    const hostConfig = { agents: { list: [{ id: "atlas", sandbox: { mode: "off", backend: "openshell" } }] } };
    const card = {
      id: "c-restricted",
      agentId: "atlas",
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
      agentId: "atlas",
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
    const hostConfig = { agents: { defaults: { sandbox: { mode: "non-main", backend: "docker" } }, list: [{ id: "atlas" }] } };
    const card = {
      id: "c-sandboxed",
      agentId: "atlas",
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
    { agentId: "atlas", writable: false },
    { agentId: "host-sandboxed", writable: true },
  ])("preserves restricted workspace access for $agentId with writable=$writable", async ({ agentId, writable }) => {
    const base = makeManifest(false);
    const manifest = agentId === "host-sandboxed"
      ? { ...base, specialists: [...base.specialists, { id: "host-sandboxed", source: "host" as const }] }
      : base;
    const card = {
      id: "card-1", agentId, status: "todo", updatedAt: 100,
      metadata: { automation: { workspaceAccess: { unrestricted: false, roots: ["/tmp"], writable } } },
    };
    const calls: string[] = [];
    const callGateway: GatewayRpcCaller = async (method, _params, options) => {
      calls.push(method);
      if (method === "workboard.cards.list") return { cards: [card] } as never;
      if (method === "workboard.cards.start") {
        expect(options).toBeUndefined();
        throw new Error("Workspace access disallows dispatch.");
      }
      return {} as never;
    };
    const hostConfig = agentId === "host-sandboxed"
      ? { agents: { entries: { atlas: {}, "host-sandboxed": { sandbox: { mode: "all" } } } } }
      : {};
    const { deps } = harness({ callGateway, readHostConfig: () => hostConfig }, manifest);

    expect(await runCardStart(deps, manifest, { cardId: card.id }))
      .toEqual({ ok: false, errors: ["Workspace access disallows dispatch."] });
    expect(calls).toEqual(["workboard.cards.list", "workboard.cards.start"]);
  });

  it("includes workspace when returning a restricted review card for an unsandboxed squad", async () => {
    const m = makeManifest(false);
    const card = {
      id: "c-review",
      agentId: "atlas",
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

  it.each([undefined, false])("keeps the branch-review restart within the card's workspace policy (%s)", async (unrestricted) => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const { makeRepo, removeAll } = await import("../host/git-repo.js");
    const dirs: string[] = [];
    const repo = makeRepo(dirs);
    const ledgerDir = fs.mkdtempSync(path.join(os.tmpdir(), "cs-unrestricted-ledger-"));
    dirs.push(ledgerDir);
    const ledger = openLedger(path.join(ledgerDir, "ledger.sqlite"));
    try {
      const m = makeManifest(true);
      m.projects = [{ id: "web", path: repo, isolate: "worktree" }];
      const calls: { method: string; options: unknown }[] = [];
      const cardObj = {
        id: "c-wt", agentId: "atlas", status: "review", updatedAt: 10,
        metadata: { comments: [], ...(unrestricted !== undefined ? { automation: { workspaceAccess: { unrestricted } } } : {}) },
      };
      const callGateway: GatewayRpcCaller = async (method, params, options) => {
        calls.push({ method, options });
        if (method === "workboard.cards.create") return { card: { id: "c-wt" } } as never;
        if (method === "workboard.cards.list") return { cards: [cardObj] } as never;
        if (method === "workboard.cards.update") Object.assign(cardObj, (params as { patch?: object }).patch, { updatedAt: 11 });
        return {} as never;
      };
      const registered = new Map<string, (ctx: { agentId?: string }) => { execute: (id: string, p: Record<string, unknown>) => Promise<unknown> }>();
      registerSquadWorkboardTools({
        registerTool: (factory: unknown, opts: { name: string }) => { registered.set(opts.name, factory as never); },
      } as unknown as OpenClawPluginApi, {
        readHostConfig: () => mixedHostConfig,
        callGateway,
        run: async (args) => {
          if (args[0] === "infer") {
            return {
              code: 0,
              stdout: JSON.stringify({
                ok: true,
                provider: "anthropic",
                model: "claude-opus-5",
                outputs: [{ text: JSON.stringify({ verdict: "changes", priority: "P1", summary: "Fix note.", comments: [{ body: "Keep line 1." }] }) }],
              }),
              stderr: "",
            };
          }
          return ok("{}");
        },
        ledger,
        squadForMember: (id) => (id === "atlas" || id === "nova" ? m : null),
        squadIds: () => [m.id],
      });

      await registered.get("squad_assign")!({ agentId: "atlas" }).execute("t1", {
        member: "atlas",
        task: "Edit note",
        workspace: { kind: "dir", path: repo },
      });
      expect(calls[0]).toEqual({ method: "workboard.cards.create", options: { scopes: UNRESTRICTED } });

      const branch = ledger.listCardBranches({ cardId: "c-wt" })[0]!;
      fs.writeFileSync(path.join(branch.worktree, "app", "notes.txt"), "changed\n");
      calls.length = 0;
      const reviewed = await reviewWaitingBranches({
        run: async (args) => args[0] === "infer"
          ? { code: 0, stdout: JSON.stringify({ ok: true, provider: "anthropic", model: "claude-opus-5", outputs: [{ text: JSON.stringify({ verdict: "changes", priority: "P1", summary: "Fix note.", comments: [{ body: "Keep line 1." }] }) }] }), stderr: "" }
          : ok("{}"),
        git: cliGitPort(),
        ledger,
        callGateway,
        readHostConfig: () => mixedHostConfig,
        squadForMember: (id) => (id === "atlas" || id === "nova" ? m : null),
        loadCatalog: async () => [{ key: "anthropic/claude-opus-5", name: "Opus", available: true, local: false, configured: true, isDefault: false }],
      }, m);
      expect(reviewed.errors).toEqual([]);
      expect(calls.find((c) => c.method === "workboard.cards.start")).toEqual({
        method: "workboard.cards.start",
        options: unrestricted === false ? undefined : { scopes: UNRESTRICTED },
      });
    } finally {
      ledger.close();
      removeAll(dirs);
    }
  });

  it("returns an actionable diagnostic for the unsandboxed restricted Workboard error", () => {
    const message = confinementDiagnostic(["target agent is not sandboxed for this restricted Workboard card."]);
    expect(message).toMatch(/restricted workspace access while its target agent is unsandboxed/i);
  });
});
