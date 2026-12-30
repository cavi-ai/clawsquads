import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "../../api.js";
import { createOpenShellPolicyEnforcer, registerOpenShellPolicyEnforcement } from "../../src/host/openshell/openshell-enforce.js";
import * as guard from "../../src/host/openshell/openshell-guard.js";
import { generateMergedSquadOpenShellPolicy, writeBaselineOpenShellPolicy } from "../../src/host/openshell/openshell-policy.js";
import { checkOpenShellSandboxPhase, resolveOpenShellRuntime } from "../../src/host/openshell/openshell-runtime.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";

const SESSION = "agent:scout:card-1";

function squad() {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "studio-squad",
    sharedDir: "/srv/studio/shared",
    privateRoot: "/srv/studio/private",
    coordinator: { id: "atlas", role: "coordinator" },
    specialists: [{
      id: "scout",
      role: "researcher",
      domain: "research",
      openshellPolicy: { allowEndpoints: [{ host: "api.scout.example.com", binaries: ["/usr/bin/curl"] }] },
    }],
    sandbox: { enabled: true, backend: "openshell" },
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

function config(policy?: string) {
  return {
    plugins: { entries: { openshell: { enabled: true, config: { policy } } } },
    agents: { defaults: { sandbox: { mode: "all", scope: "session", backend: "openshell" } } },
  };
}

describe("OpenShell policy enforcement before sandbox startup", () => {
  it("holds managed members and backed profiles to an inherited OpenShell default", async () => {
    const manifest = squad();
    manifest.sandbox = { enabled: true };
    manifest.ephemerals = [{ id: "notes", purpose: "Review notes", isolation: "backing", tools: { allow: ["read"] } }];
    for (const id of ["scout", "studio-squad-eph-notes"]) {
      for (const sandbox of [{ backend: "docker" }, { mode: "off" }, { mode: "non-main" }, { scope: "agent" }]) {
        const host = config();
        const enforcer = createOpenShellPolicyEnforcer({
          listManifests: () => [manifest],
          readHostConfig: () => ({ ...host, agents: { ...host.agents, entries: { [id]: { sandbox } } } }),
          resolveRuntime: resolveOpenShellRuntime,
        });
        expect(await enforcer.ensureBefore(id, `agent:${id}:main`)).toMatchObject({
          state: "failed", error: expect.stringContaining("per-session"),
        });
      }
    }
  });

  it("respects explicit Docker, Off, and attached agent settings when the host defaults to OpenShell", async () => {
    const host = config();
    for (const choice of ["docker", "off", "attached"]) {
      const manifest = squad();
      if (choice === "attached") manifest.coordinator.source = "host";
      else manifest.sandbox = choice === "docker" ? { enabled: true, backend: "docker" } : { enabled: false };
      const sandbox = choice === "docker" ? { backend: "docker" } : { mode: "off" };
      const enforcer = createOpenShellPolicyEnforcer({
        listManifests: () => [manifest],
        readHostConfig: () => ({ ...host, agents: { ...host.agents, entries: { atlas: { sandbox } } } }),
        resolveRuntime: resolveOpenShellRuntime,
      });
      expect(await enforcer.ensureBefore("atlas", "agent:atlas:main")).toEqual({ state: "skipped" });
    }
  });

  it("does not enroll unrelated or explicitly Docker agents", async () => {
    const manifest = squad();
    manifest.sandbox.backend = "docker";
    const host = config();
    host.agents.defaults.sandbox.backend = "docker";
    const enforcer = createOpenShellPolicyEnforcer({
      listManifests: () => [manifest], readHostConfig: () => host, resolveRuntime: resolveOpenShellRuntime,
    });
    expect(await enforcer.ensureBefore("stranger", "agent:stranger:main")).toEqual({ state: "skipped" });
    expect(await enforcer.ensureBefore("scout", SESSION)).toEqual({ state: "skipped" });
    expect(enforcer.status()).toEqual([]);
    expect(enforcer.failures()).toEqual([]);
  });

  it("blocks drift from mandatory per-session isolation, missing settings, and unidentified sessions", async () => {
    const manifest = squad();
    const host = config();
    const enforcer = createOpenShellPolicyEnforcer({
      listManifests: () => [manifest], readHostConfig: () => host, resolveRuntime: resolveOpenShellRuntime,
    });
    for (const change of [{ backend: "docker" }, { mode: "off" }, { mode: "non-main" }, { scope: "shared" }, { scope: "agent" }]) {
      host.agents.defaults.sandbox = { ...config().agents.defaults.sandbox, ...change };
      expect(await enforcer.ensureBefore("scout", SESSION)).toMatchObject({ state: "failed", error: expect.stringContaining("per-session") });
    }
    host.agents.defaults.sandbox = config().agents.defaults.sandbox;
    for (const key of ["", "agent:scout-other:main", "agent:atlas:main"]) {
      expect(await enforcer.ensureBefore("scout", key)).toMatchObject({ state: "failed", error: expect.stringContaining("unidentified") });
    }
    host.plugins.entries.openshell.enabled = false;
    expect(await enforcer.ensureBefore("scout", SESSION)).toMatchObject({ state: "failed", error: expect.stringContaining("Enable") });
    const missing = createOpenShellPolicyEnforcer({
      listManifests: () => [manifest], readHostConfig: () => undefined, resolveRuntime: resolveOpenShellRuntime,
    });
    expect(await missing.ensureBefore("scout", SESSION)).toMatchObject({ state: "failed", error: expect.stringContaining("Gateway settings") });
    expect(await missing.ensureBefore("outside", "agent:outside:main")).toEqual({ state: "skipped" });
  });

  it("blocks a network-enabled creation policy, then checks the repaired file against strict Landlock immediately", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-os-enf-"));
    try {
      const manifest = squad();
      manifest.sandbox.openshellPolicy = { landlock: "hard_requirement" };
      const file = await writeBaselineOpenShellPolicy(root);
      await fs.writeFile(file, generateMergedSquadOpenShellPolicy(manifest).yaml);
      const host = config(file);
      const enforcer = createOpenShellPolicyEnforcer({
        listManifests: () => [manifest], readHostConfig: () => host, resolveRuntime: resolveOpenShellRuntime,
      });
      const first = await Promise.all([enforcer.ensureBefore("scout", SESSION), enforcer.ensureBefore("scout", SESSION)]);
      expect(first[0]).toMatchObject({ state: "failed", error: expect.stringContaining("network_policies") });
      expect(first[0]).toBe(first[1]);
      expect(enforcer.failures()).toHaveLength(1);
      await writeBaselineOpenShellPolicy(root);
      expect(await enforcer.ensureBefore("scout", SESSION)).toMatchObject({ state: "failed", error: expect.stringContaining("hard_requirement") });
      expect(enforcer.status()).toEqual([]);
      enforcer.invalidateAgents(["atlas"]);
      expect(enforcer.failures()).toHaveLength(1);
      enforcer.invalidateAgents(["scout"]);
      expect(enforcer.failures()).toEqual([]);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("invalidates a pending check before it can start a runtime or repopulate stale failures", async () => {
    const manifest = squad();
    const enforcer = createOpenShellPolicyEnforcer({
      listManifests: () => [manifest], readHostConfig: config, resolveRuntime: resolveOpenShellRuntime,
    });
    const pending = enforcer.ensureBefore("scout", SESSION);
    enforcer.invalidateAgents(["scout"]);
    expect(await pending).toMatchObject({ state: "failed", error: expect.stringContaining("changed") });
    expect(enforcer.failures()).toEqual([]);
    expect(enforcer.status()).toEqual([]);
    expect(await enforcer.ensureBefore("scout", SESSION)).toMatchObject({ state: "failed", error: expect.stringContaining("absolute") });
  });

  it("cancels a pending check when another squad claims the same native agent", async () => {
    const manifests = [squad()];
    const enforcer = createOpenShellPolicyEnforcer({
      listManifests: () => manifests, readHostConfig: config, resolveRuntime: resolveOpenShellRuntime,
    });
    const pending = enforcer.ensureBefore("scout", SESSION);
    manifests.push({ ...squad(), id: "second-studio" });
    expect(await enforcer.ensureBefore("scout", SESSION)).toMatchObject({ state: "failed", error: expect.stringContaining("Multiple") });
    expect(await pending).toMatchObject({ state: "failed", error: expect.stringContaining("changed") });
    expect(enforcer.failures()).toMatchObject([{ agentId: "scout", error: expect.stringContaining("Multiple") }]);
  });

  it("honors an aborted call before and during the policy check", async () => {
    const manifest = squad();
    const enforcer = createOpenShellPolicyEnforcer({
      listManifests: () => [manifest], readHostConfig: config, resolveRuntime: resolveOpenShellRuntime,
    });
    const controller = new AbortController();
    const pending = enforcer.ensureBefore("scout", SESSION, controller.signal);
    controller.abort();
    expect(await pending).toMatchObject({ state: "failed", error: expect.stringContaining("cancelled") });
    expect(await enforcer.ensureBefore("scout", SESSION, controller.signal)).toMatchObject({ state: "failed", error: expect.stringContaining("cancelled") });
    expect(enforcer.failures()).toEqual([]);
    expect(enforcer.status()).toEqual([]);
  });

  it("decouples one caller's abort signal from a concurrent healthy peer", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-os-abort-"));
    try {
      const manifest = squad();
      const host = config(await writeBaselineOpenShellPolicy(root));
      let release!: (sandbox: string) => void;
      const ready = Promise.withResolvers<void>();
      let sharedSignal: AbortSignal | undefined;
      const enforcer = createOpenShellPolicyEnforcer({
        listManifests: () => [manifest],
        readHostConfig: () => host,
        resolveRuntime: (_agentId, _sessionKey, _cfg, signal) => {
          sharedSignal = signal;
          return new Promise<string>((resolve) => {
            release = resolve;
            ready.resolve();
          });
        },
        exec: async (_command, args) =>
          args.includes("get")
            ? { stdout: JSON.stringify({ policy: { network_policies: {} } }), stderr: "" }
            : { stdout: "Policy applied", stderr: "" },
      });
      const callerA = new AbortController();
      const callerB = new AbortController();
      const first = enforcer.ensureBefore("scout", SESSION, callerA.signal);
      const second = enforcer.ensureBefore("scout", SESSION, callerB.signal);
      await ready.promise;
      callerA.abort();
      expect(await first).toMatchObject({ state: "failed", error: expect.stringContaining("cancelled") });
      expect(sharedSignal?.aborted).toBe(false);
      release("sandbox-shared");
      expect(await second).toEqual({ state: "applied" });
      expect(enforcer.session("scout", SESSION)).toMatchObject({ sandbox: "sandbox-shared" });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("reapplies the role policy when the native runtime for the same session changes", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-os-enf-"));
    try {
      const manifest = squad();
      const host = config(await writeBaselineOpenShellPolicy(root));
      let sandbox = "sandbox-first";
      const updated: string[] = [];
      const enforcer = createOpenShellPolicyEnforcer({
        listManifests: () => [manifest],
        readHostConfig: () => host,
        resolveRuntime: async () => sandbox,
        exec: async (_command, args) => {
          if (args.includes("get")) return { stdout: JSON.stringify({ policy: { network_policies: {} } }), stderr: "" };
          expect(args.slice(-3)).toEqual(["--wait", "--timeout", "15"]);
          updated.push(args[args.indexOf("set") + 1]!);
          return { stdout: "Policy applied", stderr: "" };
        },
      });

      expect(await enforcer.ensureBefore("scout", SESSION)).toEqual({ state: "applied" });
      sandbox = "sandbox-recreated";
      expect(await enforcer.ensureBefore("scout", SESSION)).toEqual({ state: "applied" });
      expect(updated).toEqual(["sandbox-first", "sandbox-recreated"]);
      expect(enforcer.status()).toMatchObject([{ sessionKey: SESSION, sandbox: "sandbox-recreated" }]);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("invalidates stale session state when the backend switches away from openshell", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-os-switch-"));
    try {
      const manifest = squad();
      manifest.sandbox = { enabled: false };
      const host = config(await writeBaselineOpenShellPolicy(root));
      const enforcer = createOpenShellPolicyEnforcer({
        listManifests: () => [manifest],
        readHostConfig: () => host,
        resolveRuntime: async () => "sandbox-first",
        exec: async (_command, args) =>
          args.includes("get")
            ? { stdout: JSON.stringify({ policy: { network_policies: {} } }), stderr: "" }
            : { stdout: "Policy applied", stderr: "" },
      });
      expect(await enforcer.ensureBefore("scout", SESSION)).toEqual({ state: "applied" });
      expect(enforcer.session("scout", SESSION)).toBeDefined();
      host.agents.defaults.sandbox.backend = "docker";
      expect(await enforcer.ensureBefore("scout", SESSION)).toEqual({ state: "skipped" });
      expect(enforcer.session("scout", SESSION)).toBeUndefined();
      expect(enforcer.status()).toEqual([]);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe("checkOpenShellSandboxPhase", () => {
  it.each(["mirror", "remote", undefined] as const)("preserves a failed sandbox in %s mode for operator recovery", async mode => {
    const calls: string[][] = [];
    await expect(checkOpenShellSandboxPhase(
      "oc-unsynced1", SESSION,
      { plugins: { entries: { openshell: { enabled: true, config: { mode } } } } },
      undefined,
      async (_command, args) => {
        calls.push(args);
        return { stdout: JSON.stringify({ phase: "Error" }), stderr: "" };
      },
    )).rejects.toThrow(/phase "Error".*Back up any unsynced files.*openclaw sandbox recreate --session.*agent:scout:card-1/);
    expect(calls).toEqual([["sandbox", "get", "oc-unsynced1", "--output", "json"]]);
  });

  it("leaves Ready and missing sandboxes untouched", async () => {
    const readyCalls: string[][] = [];
    expect(
      await checkOpenShellSandboxPhase("oc-ok1", SESSION, {}, undefined, async (_c, args) => {
        readyCalls.push(args);
        return { stdout: JSON.stringify({ phase: "Ready" }), stderr: "" };
      }),
    ).toBeUndefined();
    expect(readyCalls).toEqual([["sandbox", "get", "oc-ok1", "--output", "json"]]);

    const missingCalls: string[][] = [];
    expect(
      await checkOpenShellSandboxPhase("oc-new1", SESSION, {}, undefined, async (_c, args) => {
        missingCalls.push(args);
        throw Object.assign(new Error("command failed"), { stderr: "sandbox not found" });
      }),
    ).toBeUndefined();
    expect(missingCalls).toEqual([["sandbox", "get", "oc-new1", "--output", "json"]]);
  });

  it.each(["gateway does not exist", "PermissionDenied"])("reports a failed phase check: %s", async stderr => {
    await expect(
      checkOpenShellSandboxPhase("oc-new1", SESSION, {}, undefined, async () => {
        throw Object.assign(new Error("command failed"), { stderr });
      }),
    ).rejects.toThrow(/Could not check OpenShell sandbox.*gateway and workspace/);
  });
});

describe("OpenShell Code Mode exec bypass", () => {
  it("skips denial reads for JS completion without toolKind on a provisioned session", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-os-enf-"));
    const readDenials = vi.spyOn(guard, "readSandboxDenials").mockResolvedValue([]);
    try {
      const manifest = squad();
      const host = config(await writeBaselineOpenShellPolicy(root));
      const handlers = new Map<string, (...args: unknown[]) => unknown>();
      const api = { on: (name: string, fn: (...args: unknown[]) => unknown) => handlers.set(name, fn) } as unknown as OpenClawPluginApi;
      const enforcer = registerOpenShellPolicyEnforcement(api, {
        listManifests: () => [manifest],
        readHostConfig: () => host,
        resolveRuntime: async () => "sandbox-first",
        exec: async () => ({ stdout: JSON.stringify({ policy: { network_policies: {} } }), stderr: "" }),
        recordDenials: vi.fn(),
      });
      const before = handlers.get("before_tool_call")!;
      const after = handlers.get("after_tool_call")!;
      const ctx = { agentId: "scout", sessionKey: SESSION };
      const shell = { toolName: "exec", runId: "shell-run", toolCallId: "call-1", params: { command: "pwd" } };
      expect(await before(shell, ctx)).toBeUndefined();
      expect(enforcer.session("scout", SESSION)).toBeDefined();

      const js = { toolName: "exec", runId: "js-run", toolCallId: "call-1", params: { code: "return 1", command: "return 1" } };
      expect(await before({ ...js, toolKind: "code_mode_exec" }, ctx)).toBeUndefined();
      after({ ...shell, durationMs: 1 }, ctx);
      expect(readDenials).toHaveBeenCalledTimes(1);
      await Promise.resolve();

      after({ ...js, durationMs: 1 }, ctx);
      expect(readDenials).toHaveBeenCalledTimes(1);
    } finally {
      readDenials.mockRestore();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("skips policy enforcement for Code Mode JS exec while enforcing shell exec", async () => {
    const manifest = squad();
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const api = { on: (name: string, fn: (...args: unknown[]) => unknown) => handlers.set(name, fn) } as unknown as OpenClawPluginApi;
    let resolveCalls = 0;
    registerOpenShellPolicyEnforcement(api, {
      listManifests: () => [manifest],
      readHostConfig: () => ({
        plugins: { entries: { openshell: { enabled: true } } },
        agents: { defaults: { sandbox: { mode: "all", scope: "session", backend: "openshell" } } },
      }),
      resolveRuntime: async () => {
        resolveCalls += 1;
        throw new Error("should not run for Code Mode exec");
      },
    });
    const before = handlers.get("before_tool_call")!;
    const after = handlers.get("after_tool_call")!;
    const codeModeEvent = {
      toolName: "exec",
      toolKind: "code_mode_exec",
      params: { code: "return 1", command: "return 1" },
    };
    expect(await before(codeModeEvent, { agentId: "scout", sessionKey: SESSION })).toBeUndefined();
    expect(after(codeModeEvent, { agentId: "scout", sessionKey: SESSION })).toBeUndefined();
    expect(resolveCalls).toBe(0);

    const shellEvent = { toolName: "exec", params: { command: "ls" } };
    const blocked = await before(shellEvent, { agentId: "scout", sessionKey: SESSION });
    expect(blocked).toMatchObject({ block: true });
  });

  it("passes injected deps.exec to readSandboxDenials when recording denials", async () => {
    const manifest = squad();
    const readDenials = vi.spyOn(guard, "readSandboxDenials").mockResolvedValue([]);
    const customExec = vi.fn(async () => ({ stdout: JSON.stringify({ policy: { network_policies: {} } }), stderr: "" }));
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const api = { on: (name: string, fn: (...args: unknown[]) => unknown) => handlers.set(name, fn) } as unknown as OpenClawPluginApi;
    try {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-os-exec-"));
      try {
        const file = await writeBaselineOpenShellPolicy(root);
        registerOpenShellPolicyEnforcement(api, {
          listManifests: () => [manifest],
          readHostConfig: () => config(file),
          resolveRuntime: async () => "sandbox-first",
          exec: customExec,
          recordDenials: vi.fn(),
        });
        const before = handlers.get("before_tool_call")!;
        const after = handlers.get("after_tool_call")!;
        const ctx = { agentId: "scout", sessionKey: SESSION };
        const shell = { toolName: "exec", runId: "r-exec", toolCallId: "c-exec", params: { command: "pwd" } };
        expect(await before(shell, ctx)).toBeUndefined();
        after({ ...shell, durationMs: 1 }, ctx);
        await Promise.resolve();
        expect(readDenials).toHaveBeenCalledTimes(1);
        expect(readDenials.mock.calls[0]?.[0].exec).toBe(customExec);
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    } finally {
      readDenials.mockRestore();
    }
  });
});
