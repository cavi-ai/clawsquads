import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createOpenShellPolicyEnforcer } from "../../src/host/openshell/openshell-enforce.js";
import { generateMergedSquadOpenShellPolicy, writeBaselineOpenShellPolicy } from "../../src/host/openshell/openshell-policy.js";
import { recoverErrorOpenShellSandbox, resolveOpenShellRuntime } from "../../src/host/openshell/openshell-runtime.js";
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
    manifest.ephemerals = [{ id: "notes", purpose: "Review notes", tools: { allow: ["read"] } }];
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
});

describe("recoverErrorOpenShellSandbox", () => {
  it("deletes Error-phase mirror and default-mode sandboxes", async () => {
    for (const mode of ["mirror", undefined] as const) {
      const calls: string[][] = [];
      const result = await recoverErrorOpenShellSandbox(
        "oc-dead123",
        "agent:scout:card-1",
        { plugins: { entries: { openshell: { enabled: true, config: mode ? { mode } : {} } } } },
        undefined,
        async (_command, args) => {
          calls.push(args);
          if (args.includes("get")) return { stdout: JSON.stringify({ phase: "Error" }), stderr: "" };
          return { stdout: "", stderr: "" };
        },
      );
      expect(result).toBe("recreated");
      expect(calls).toEqual([
        ["sandbox", "get", "oc-dead123", "--output", "json"],
        ["sandbox", "delete", "oc-dead123"],
      ]);
    }
  });

  it("fails fast without deleting Error-phase remote sandboxes", async () => {
    const calls: string[][] = [];
    await expect(
      recoverErrorOpenShellSandbox(
        "oc-remote1",
        "agent:scout:card-1",
        { plugins: { entries: { openshell: { enabled: true, config: { mode: "remote" } } } } },
        undefined,
        async (_command, args) => {
          calls.push(args);
          return { stdout: JSON.stringify({ phase: "Error" }), stderr: "" };
        },
      ),
    ).rejects.toThrow(/phase "Error".*openclaw sandbox recreate --session agent:scout:card-1/);
    expect(calls).toEqual([["sandbox", "get", "oc-remote1", "--output", "json"]]);
  });

  it("leaves Ready and missing sandboxes untouched", async () => {
    const readyCalls: string[][] = [];
    expect(
      await recoverErrorOpenShellSandbox("oc-ok1", "agent:scout:card-1", {}, undefined, async (_c, args) => {
        readyCalls.push(args);
        return { stdout: JSON.stringify({ phase: "Ready" }), stderr: "" };
      }),
    ).toBe("ok");
    expect(readyCalls).toEqual([["sandbox", "get", "oc-ok1", "--output", "json"]]);

    const missingCalls: string[][] = [];
    expect(
      await recoverErrorOpenShellSandbox("oc-new1", "agent:scout:card-1", {}, undefined, async (_c, args) => {
        missingCalls.push(args);
        throw Object.assign(new Error("command failed"), { stderr: "sandbox not found" });
      }),
    ).toBe("ok");
    expect(missingCalls).toEqual([["sandbox", "get", "oc-new1", "--output", "json"]]);
  });

  it("treats concurrent sandbox deletion as recreated", async () => {
    expect(
      await recoverErrorOpenShellSandbox("oc-race1", "agent:scout:card-1", {}, undefined, async (_c, args) => {
        if (args.includes("get")) return { stdout: JSON.stringify({ phase: "Error" }), stderr: "" };
        throw Object.assign(new Error("command failed"), { stderr: "Error: sandbox not found" });
      }),
    ).toBe("recreated");
  });
});
