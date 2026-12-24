import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as sandboxSdk from "openclaw/plugin-sdk/sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse as parseYaml } from "yaml";
import { createOpenShellPolicyEnforcer } from "../../src/host/openshell/openshell-enforce.js";
import * as sandboxSdkLoader from "../../src/host/openshell/openshell-sandbox-sdk.js";
import {
  baselinePolicyPath, creationPolicyError, generateMemberOpenShellPolicy, writeBaselineOpenShellPolicy,
} from "../../src/host/openshell/openshell-policy.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { probeOpenShellPolicy, runSquadDoctor } from "../../src/squad/health/squad-doctor.js";

vi.mock(import("openclaw/plugin-sdk/sandbox"), async (original) => ({ ...await original() }));

let root: string;
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-creation-")); });
afterEach(() => { vi.restoreAllMocks(); });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

function fixture(policy?: string, mainKey?: string) {
  const parsed = parseSquadManifest({
    schemaVersion: 1, id: "studio", sharedDir: path.join(root, "shared"), privateRoot: path.join(root, "private"),
    coordinator: {
      id: "lead", role: "coordinator", source: "host",
      openshellPolicy: { allowEndpoints: [{ host: "api.example.com", binaries: ["/usr/bin/curl"] }] },
    },
    specialists: [{ id: "writer", role: "writer", domain: "writing" }],
    sandbox: { enabled: true, backend: "openshell" },
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  const manifest = parsed.manifest;
  const sandbox = { mode: "non-main", backend: "openshell", scope: "session" };
  const hostConfig = {
    session: { mainKey },
    agents: { defaults: { sandbox }, entries: { lead: { workspace: root } } },
    plugins: { entries: { openshell: { enabled: true, config: { policy } } } },
  };
  const resolveRuntime = vi.fn(async () => "sandbox-lead");
  const sent: unknown[] = [];
  const enforcer = createOpenShellPolicyEnforcer({
    listManifests: () => [manifest], readHostConfig: () => hostConfig, resolveRuntime,
    exec: async (_, args) => {
      if (args.includes("get")) return { stdout: JSON.stringify({ policy: { version: 1 } }), stderr: "" };
      sent.push(JSON.parse(await fs.readFile(args[args.indexOf("--policy") + 1]!, "utf8")));
      return { stdout: "ok", stderr: "" };
    },
  });
  return { manifest, hostConfig, sandbox, enforcer, resolveRuntime, sent };
}

describe("OpenShell creation policy", () => {
  it.each(["best_effort", "hard_requirement"] as const)("starts offline then applies runtime endpoints (%s)", async (mode) => {
    const file = await writeBaselineOpenShellPolicy(root, mode);
    const before = await fs.readFile(file, "utf8");
    expect(parseYaml(before)).toMatchObject({ network_policies: {}, landlock: { compatibility: mode } });
    expect(await creationPolicyError(file, mode)).toBeUndefined();
    const { manifest, enforcer, sent } = fixture(file);
    const runtime = generateMemberOpenShellPolicy(manifest, manifest.coordinator);
    expect(Object.keys(runtime.networkPolicies)).not.toHaveLength(0);
    expect(await enforcer.ensureBefore("lead", "agent:lead:subagent:one")).toEqual({ state: "applied" });
    expect(sent).toEqual([{ version: 1, network_policies: runtime.networkPolicies }]);
    expect(await fs.readFile(file, "utf8")).toBe(before);
  });

  it.each(["", "network_policies: null", "network_policies: []", "network_policies: {allow: {}}", "network_policies: !!set {}"])(
    "rejects unsafe creation data before startup and gives the exact doctor fix: %s", async (network) => {
      const file = path.join(root, "creation.yaml");
      await fs.writeFile(file, "version: 1\n" + network + "\n", { mode: 0o600 });
      const { hostConfig, manifest, enforcer, resolveRuntime } = fixture(file);
      const result = await enforcer.ensureBefore("lead", "agent:lead:subagent:one");
      expect(result).toMatchObject({ state: "failed", error: expect.stringContaining("network_policies: {}") });
      expect(resolveRuntime).not.toHaveBeenCalled();
      const lint = vi.fn(async () => ({ stdout: "valid", stderr: "" }));
      const context = await probeOpenShellPolicy(hostConfig, lint);
      const doctor = runSquadDoctor(manifest, { hostConfig, ...context });
      expect(doctor.findings).toContainEqual(expect.objectContaining({
        severity: "error", fix: expect.stringContaining("network_policies: {}"),
      }));
      expect(lint).not.toHaveBeenCalled();
    },
  );

  it("checks the strictest member against the shared creation policy", async () => {
    const file = await writeBaselineOpenShellPolicy(root, "best_effort");
    const { hostConfig, manifest, enforcer, resolveRuntime } = fixture(file);
    const lint = vi.fn(async () => ({ stdout: "valid", stderr: "" }));
    const context = { hostConfig, ...await probeOpenShellPolicy(hostConfig, lint), openshellBaselinePath: file };
    const issues = () => runSquadDoctor(manifest, context).findings.filter(f => f.code === "openshell-policy-invalid");
    expect(issues()).toEqual([]);
    manifest.coordinator.openshellPolicy = { ...manifest.coordinator.openshellPolicy, landlock: "hard_requirement" };
    const runtime = await enforcer.ensureBefore("lead", "agent:lead:subagent:one");
    expect(runtime).toMatchObject({ state: "failed", error: expect.stringContaining("hard_requirement") });
    expect(resolveRuntime).not.toHaveBeenCalled();
    expect(issues()).toEqual([expect.objectContaining({
      severity: "error", message: expect.stringContaining("hard_requirement"),
      fix: expect.stringContaining("hard_requirement"),
    })]);
  });

  it("does not recommend downgrading a strict baseline", async () => {
    const file = await writeBaselineOpenShellPolicy(root, "hard_requirement");
    const { hostConfig, manifest } = fixture(file);
    manifest.sandbox.openshellPolicy = { landlock: "hard_requirement" };
    const facts = await probeOpenShellPolicy(hostConfig, async () => ({ stdout: "valid", stderr: "" }));
    const doctor = runSquadDoctor(manifest, { hostConfig, ...facts, openshellBaselinePath: baselinePolicyPath(root) });
    expect(doctor.findings.filter(f => ["openshell-policy-invalid", "openshell-policy-not-baseline"].includes(f.code))).toEqual([]);
  });

  it("identifies a missing creation policy and does not flag Docker", async () => {
    const { hostConfig, manifest, sandbox } = fixture();
    const context = { hostConfig, ...await probeOpenShellPolicy(hostConfig) };
    const issues = () => runSquadDoctor(manifest, context).findings.filter(f => f.fix?.includes("network_policies: {}"));
    expect(issues()).toHaveLength(1);
    manifest.sandbox.backend = "docker";
    sandbox.backend = "docker";
    expect(issues()).toEqual([]);
  });
});

describe("OpenShell host session boundaries", () => {
  it.each([undefined, "Desk"])("skips only the canonical attached main session (%s)", async (mainKey) => {
    const { enforcer, resolveRuntime } = fixture(undefined, mainKey);
    const main = mainKey?.toLowerCase() ?? "main";
    expect(await enforcer.ensureBefore("lead", "agent:lead:" + main)).toEqual({ state: "skipped" });
    expect(enforcer.failures()).toEqual([]);
    for (const key of ["", "main", "agent:lead", "agent:lead:", "agent:other:" + main, "agent:lead:subagent:" + main,
      "agent:lead:" + main + ":thread:one", "agent:lead:" + (mainKey ? "main" : "desk")]) {
      expect(await enforcer.ensureBefore("lead", key)).toMatchObject({ state: "failed" });
    }
    expect(resolveRuntime).not.toHaveBeenCalled();
  });

  it("honors a required sandbox on an attached main session before allowing a tool", async () => {
    const { hostConfig, enforcer, resolveRuntime, sent } = fixture();
    const key = "agent:lead:main";
    const resolve = sandboxSdk.resolveSandboxRuntimeStatusAsync;
    const lookup = vi.spyOn(sandboxSdk, "resolveSandboxRuntimeStatusAsync")
      .mockImplementationOnce(input => resolve({ ...input, preparedSessionEntry: null }))
      .mockImplementation(input => resolve({ ...input, preparedSessionEntry: { sandbox: "required" } }));
    expect(await enforcer.ensureBefore("lead", key)).toEqual({ state: "skipped" });
    expect(await enforcer.ensureBefore("lead", key)).toMatchObject({
      state: "failed", error: expect.stringContaining("network_policies: {}"),
    });
    expect(resolveRuntime).not.toHaveBeenCalled();
    hostConfig.plugins.entries.openshell.config.policy = await writeBaselineOpenShellPolicy(root);
    expect(await enforcer.ensureBefore("lead", key)).toEqual({ state: "applied" });
    expect(lookup).toHaveBeenCalledWith(expect.objectContaining({ cfg: hostConfig, sessionKey: key }));
    expect(sent).toHaveLength(1);
  });

  it("fails closed when main session sandbox status is unavailable", async () => {
    const { enforcer, resolveRuntime } = fixture(await writeBaselineOpenShellPolicy(root));
    vi.spyOn(sandboxSdk, "resolveSandboxRuntimeStatusAsync").mockRejectedValueOnce(new Error("unavailable"));
    expect(await enforcer.ensureBefore("lead", "agent:lead:main")).toMatchObject({ state: "failed" });
    expect(resolveRuntime).not.toHaveBeenCalled();
  });

  it.each(["missing module", "missing export"])("fails closed with a %s", async (unavailable) => {
    const load = vi.spyOn(sandboxSdkLoader, "loadOpenClawSandboxSdk").mockImplementation(async () => {
      if (unavailable === "missing module") throw new Error("SDK module unavailable");
      return {};
    });
    const { enforcer, resolveRuntime } = fixture(await writeBaselineOpenShellPolicy(root));
    expect(await enforcer.ensureBefore("lead", "agent:lead:main")).toEqual({
      state: "failed", error: "Could not verify the session’s sandbox requirements.",
    });
    expect(resolveRuntime).not.toHaveBeenCalled();
    expect(await enforcer.ensureBefore("lead", "agent:lead:subagent:one")).toEqual({ state: "applied" });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed identities even when a valid policy is available", async () => {
    const { enforcer, resolveRuntime } = fixture(await writeBaselineOpenShellPolicy(root));
    for (const key of ["agent:lead", "agent:lead:", "agent:lead: ", "agent:lead::"]) {
      expect(await enforcer.ensureBefore("lead", key)).toMatchObject({ state: "failed" });
    }
    expect(resolveRuntime).not.toHaveBeenCalled();
  });

  it("never exempts managed drift, unknown modes, children, or mode all", async () => {
    const { enforcer, sandbox } = fixture(undefined, "subagent:one");
    expect(await enforcer.ensureBefore("lead", "agent:lead:subagent:one")).toMatchObject({ state: "failed" });
    expect(await enforcer.ensureBefore("writer", "agent:writer:main")).toMatchObject({ state: "failed" });
    for (const mode of ["all", "unknown"]) {
      sandbox.mode = mode;
      expect(await enforcer.ensureBefore("lead", "agent:lead:main")).toMatchObject({ state: "failed" });
    }
    sandbox.backend = "docker";
    sandbox.mode = "all";
    expect(await enforcer.ensureBefore("lead", "agent:lead:subagent:one")).toEqual({ state: "skipped" });
  });
});
