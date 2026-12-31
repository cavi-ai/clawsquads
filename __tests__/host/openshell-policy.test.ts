import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import {
  applySquadPoliciesToRunningSandboxes,
  baselinePolicyPath,
  formatOpenShellRemediation,
  generateMemberOpenShellPolicy,
  generateMergedSquadOpenShellPolicy,
  generateSquadOpenShellPolicies,
  inspectSquadOpenShellStatus,
  lintOpenShellPolicyYaml,
  memberNetworkPolicies,
  memberPolicyPath,
  mergedSquadPolicyPath,
  openShellPolicyRoot,
  renderBaselineOpenShellPolicy,
  selectOpenShellSandboxes,
  writeBaselineOpenShellPolicy,
  writeSquadOpenShellPolicies,
} from "../../src/host/openshell/openshell-policy.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";

const roots: string[] = [];

const BASE_POLICY = {
  version: 1,
  filesystem_policy: { include_workdir: false, read_only: ["/opt/operator"], read_write: ["/sandbox"] },
  landlock: { compatibility: "hard_requirement" },
  process: { run_as_user: "operator", run_as_group: "operator" },
  network_policies: { operator_rule: { endpoints: [{ host: "operator.example.com", port: 443 }] } },
};

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-os-pol-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  while (roots.length) {
    const dir = roots.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

function manifest(overrides: Record<string, unknown> = {}, sharedDir = "/srv/studio/shared"): SquadManifest {
  const r = parseSquadManifest({
    schemaVersion: 1,
    id: "studio-squad",
    sharedDir,
    privateRoot: "/srv/studio/private",
    coordinator: { id: "atlas", role: "coordinator" },
    specialists: [
      {
        id: "scout",
        role: "researcher",
        domain: "research",
        tools: { allow: ["read", "web_search", "web_fetch"] },
        openshellPolicy: {
          presets: ["github"],
          allowEndpoints: [{ host: "api.example.com", port: 443, protocol: "rest", access: "read-only", binaries: ["/usr/bin/curl"] }],
        },
      },
      {
        id: "sage",
        role: "librarian",
        domain: "library",
        tools: { allow: ["read", "knowledge_lookup"] },
      },
    ],
    ephemerals: [
      {
        id: "pkg-runner",
        purpose: "run package tools",
        tools: { allow: ["exec"] },
        openshellPolicy: { presets: ["npm", "pypi"] },
      },
      { id: "plain", purpose: "no allowlist" },
    ],
    sandbox: { enabled: true, backend: "openshell" },
    ...overrides,
  });
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r.manifest;
}

describe("openshell-policy", () => {
  it("generates container-scoped deny-by-default YAML without leaking host workspace paths", () => {
    const m = manifest();
    const sage = m.specialists.find((s) => s.id === "sage")!;
    const policy = generateMemberOpenShellPolicy(m, { ...sage, tier: "specialist" });
    expect(policy.networkMode).toBe("none");
    expect(policy.landlock).toBe("best_effort");
    expect(policy.yaml).toContain("compatibility: best_effort");
    expect(policy.yaml).toContain("- /sandbox");
    expect(policy.yaml).toContain("- /tmp");
    expect(policy.yaml).toContain("- /dev/null");
    expect(policy.yaml).toContain("network_policies: {}");
    expect(policy.yaml).not.toContain("/srv/studio/private/sage");
    expect(policy.yaml).not.toContain("/srv/studio/private/scout");
    expect(policy.yaml).not.toContain("/srv/studio/private/atlas");
    expect(policy.yaml).not.toContain('"/squad"');
  });

  it("emits enforceable presets and custom endpoints when declared", () => {
    const m = manifest();
    const scout = m.specialists.find((s) => s.id === "scout")!;
    const policy = generateMemberOpenShellPolicy(m, { ...scout, tier: "specialist" });
    expect(policy.networkMode).toBe("restricted");
    expect(policy.presets).toEqual(["github"]);
    expect(policy.yaml).toContain("github_git:");
    expect(policy.yaml).toContain("github_read:");
    expect(policy.yaml).toMatch(/custom_egress_1:[\s\S]*?"api.example.com"[\s\S]*?path: "\/usr\/bin\/curl"/);
    expect(policy.yaml).toContain('"api.example.com"');
    expect(policy.yaml).toContain("access: read-only");
  });

  it("includes tool-scoped ephemerals and builds a merged squad policy", () => {
    const m = manifest();
    const policies = generateSquadOpenShellPolicies(m);
    expect(policies.map((p) => p.memberId)).toEqual(["atlas", "scout", "sage", "pkg-runner"]);
    const runner = policies.find((p) => p.memberId === "pkg-runner")!;
    expect(runner.agentId).toBe("studio-squad-eph-pkg-runner");
    expect(runner.presets).toEqual(["npm", "pypi"]);

    const merged = generateMergedSquadOpenShellPolicy(m);
    expect(merged.networkMode).toBe("restricted");
    expect(merged.presets.sort()).toEqual(["github", "npm", "pypi"]);
    expect(merged.yaml).toContain("npm:");
    expect(merged.yaml).toContain("pypi:");
    expect(merged.yaml).toContain("github_read:");
    expect(merged.yaml).toContain("custom_egress_1:");
  });

  it("supports hard_requirement landlock override", () => {
    const m = manifest({
      sandbox: { enabled: true, backend: "openshell", openshellPolicy: { landlock: "hard_requirement" } },
    });
    const policy = generateMemberOpenShellPolicy(m, { ...m.coordinator, tier: "coordinator", openshellPolicy: { landlock: "best_effort" } });
    expect(policy.landlock).toBe("hard_requirement");
    expect(policy.yaml).toContain("compatibility: hard_requirement");
  });

  it("keeps a strict role's Landlock requirement in a mixed squad policy", () => {
    const m = manifest();
    m.specialists[1]!.openshellPolicy = { landlock: "hard_requirement" };
    expect(generateMergedSquadOpenShellPolicy(m).landlock).toBe("hard_requirement");
  });

  it("preserves host strings that are also YAML scalars", () => {
    const m = manifest({
      sandbox: { enabled: true, backend: "openshell", openshellPolicy: {
        allowEndpoints: ["null", "true"].map((host) => ({ host, binaries: ["/usr/bin/curl"] })),
      } },
    });
    const policy = generateMemberOpenShellPolicy(m, { ...m.coordinator, tier: "coordinator" });
    expect(parseYaml(policy.yaml).network_policies).toEqual(policy.networkPolicies);
  });

  it("writes private per-member and merged policies under the given root, never the shared folder", async () => {
    const sharedDir = await tempDir();
    const root = await tempDir();
    const m = manifest({}, sharedDir);
    const written = await writeSquadOpenShellPolicies(m, undefined, root);
    const scout = path.join(root, "studio-squad", "members", "scout.yaml");
    expect(written.dir).toBe(path.join(root, "studio-squad"));
    expect(written.mergedPath).toBe(mergedSquadPolicyPath("studio-squad", root));
    expect(written.files).toHaveLength(5);
    expect(await fs.readFile(scout, "utf8")).toContain("github_read:");
    expect((await fs.stat(scout)).mode & 0o777).toBe(0o600);
    expect((await fs.stat(path.dirname(scout))).mode & 0o777).toBe(0o700);
    expect(await fs.readFile(written.mergedPath, "utf8")).toContain("custom_egress_1:");
    expect(memberPolicyPath("studio-squad", "squad-policy", root)).not.toBe(written.mergedPath);
    expect(await fs.readdir(sharedDir)).toEqual([]);
  });

  it("defaults to the plugin's state directory", async () => {
    const written = await writeSquadOpenShellPolicies(manifest());
    expect(written.dir).toBe(path.join(openShellPolicyRoot(process.env.OPENCLAW_STATE_DIR), "studio-squad"));
  });

  it("writes a private baseline policy that allows no network", async () => {
    const root = await tempDir();
    const file = await writeBaselineOpenShellPolicy(root);
    expect(file).toBe(baselinePolicyPath(root));
    const yaml = await fs.readFile(file, "utf8");
    expect(yaml).toBe(renderBaselineOpenShellPolicy());
    expect(yaml).toContain("network_policies: {}");
    expect(yaml).not.toContain("endpoints");
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
  });

  it("rejects unknown and conflicting runtime records without targeting unrelated sessions", () => {
    const policies = generateSquadOpenShellPolicies(manifest());
    const scope = "agent:scout:card-1:workspace:" + "a".repeat(32);
    const target = { containerName: "sbx-1", backendId: "openshell", sessionKey: scope, running: true };
    const filter = { sandboxName: "sbx-1", memberId: "scout" };
    const other = { ...target, containerName: "sbx-2", sessionKey: scope.replace("card-1", "card-10"), running: null };
    const differentWorkspace = { ...target, containerName: "sbx-3", sessionKey: scope.slice(0, -1) + "b" };
    expect([...selectOpenShellSandboxes([target, other, differentWorkspace], policies, filter).keys()]).toEqual(["sbx-1"]);
    expect(() => selectOpenShellSandboxes([{ ...target, running: null }], policies, filter)).toThrow("unknown runtime");
    expect(selectOpenShellSandboxes([{ ...target, running: false }], policies, filter).size).toBe(0);
    expect(selectOpenShellSandboxes([target], policies, { memberId: "atlas" }).size).toBe(0);
    expect(() => selectOpenShellSandboxes([target, { ...target, sessionKey: "agent:other:main" }], policies, filter)).toThrow("conflicting scope");
  });

  it.each([{}, { memberId: "scout" }])("refuses a selected name shared by a scope-less record with filter %j", (filter) => {
    const policies = generateSquadOpenShellPolicies(manifest());
    const target = { containerName: "sbx-1", backendId: "openshell", running: true, sessionKey: "agent:scout:main" };
    const unknown = { containerName: target.containerName, backendId: "openshell", running: true };
    expect(() => selectOpenShellSandboxes([target, unknown], policies, filter)).toThrow("conflicting scope");
    expect(() => selectOpenShellSandboxes([unknown, target], policies, filter)).toThrow("conflicting scope");
    expect([...selectOpenShellSandboxes([target, { ...unknown, containerName: "unrelated" }], policies, filter).keys()]).toEqual(["sbx-1"]);
  });

  it("lints generated deny-all, preset, and merged policies against real openshell CLI when installed", async () => {
    const m = manifest();
    const merged = generateMergedSquadOpenShellPolicy(m);
    const sage = generateMemberOpenShellPolicy(m, { ...m.specialists[1]!, tier: "specialist" });
    const mergedLint = await lintOpenShellPolicyYaml(merged.yaml);
    const sageLint = await lintOpenShellPolicyYaml(sage.yaml);
    if (mergedLint.skipped || sageLint.skipped) {
      expect(mergedLint.output).toContain("not installed");
      return;
    }
    expect(mergedLint.ok, mergedLint.output).toBe(true);
    expect(sageLint.ok, sageLint.output).toBe(true);
  });

  it("applies only the selected member's policy from a private file and waits for loading", async () => {
    const sharedDir = await tempDir();
    const m = manifest({}, sharedDir);
    const execCalls: string[][] = [];
    let sent: { file: string; policy: Record<string, unknown> } | undefined;
    const result = await applySquadPoliciesToRunningSandboxes(m, {
      plugin: { command: "openshell", gatewayEndpoint: "https://localhost:17670", workspace: "ws" },
      memberId: "scout",
      run: async () => ({
        code: 0,
        stderr: "",
        stdout: JSON.stringify({
          containers: [
            { containerName: "sbx-scout", backendId: "openshell", sessionKey: "agent:scout:main", running: true },
            { containerName: "sbx-no-scope", backendId: "openshell", running: true },
            { containerName: "sbx-scout-idle", backendId: "openshell", sessionKey: "agent:scout:old", running: false },
            { containerName: "sbx-atlas", backendId: "openshell", sessionKey: "agent:atlas", running: true },
            { containerName: "sbx-docker", backendId: "docker", sessionKey: "agent:atlas:main" },
            { containerName: "sbx-other", backendId: "openshell", sessionKey: "agent:stranger:main" },
          ],
        }),
      }),
      exec: async (_file, args) => {
        execCalls.push(args);
        if (args.includes("get")) return { stdout: JSON.stringify({ policy: BASE_POLICY }), stderr: "" };
        const file = args[args.indexOf("--policy") + 1]!;
        expect(file).not.toContain(sharedDir);
        expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
        sent = { file, policy: JSON.parse(await fs.readFile(file, "utf8")) };
        return { stdout: "ok", stderr: "" };
      },
    });
    expect(result.sandboxes).toBe(1);
    expect(result.applied).toEqual([
      { sandbox: "sbx-scout", memberId: "scout", policyPath: memberPolicyPath("studio-squad", "scout") },
    ]);
    expect(result.failed).toEqual([]);
    const scout = generateSquadOpenShellPolicies(m).find((p) => p.memberId === "scout")!;
    expect(sent!.policy).toEqual({ ...BASE_POLICY, network_policies: scout.networkPolicies });
    await expect(fs.stat(sent!.file)).rejects.toThrow();
    expect(execCalls).toEqual([
      ["--gateway-endpoint", "https://localhost:17670", "--workspace", "ws", "policy", "get", "sbx-scout", "--base", "--output", "json"],
      [
        "--gateway-endpoint",
        "https://localhost:17670",
        "--workspace",
        "ws",
        "policy",
        "set",
        "sbx-scout",
        "--policy",
        expect.stringMatching(/clawsquads-openshell-.*\/policy.json$/),
        "--wait",
        "--timeout",
        "15",
      ],
    ]);
    expect(result.written).toEqual([memberPolicyPath("studio-squad", "scout")]);
  });

  it("makes no set call when the base policy cannot be read", async () => {
    const replies: Array<() => { stdout: string; stderr: string }> = [
      () => { throw new Error("sandbox not found"); },
      () => ({ stdout: JSON.stringify({ version: 3 }), stderr: "" }),
    ];
    const errors: string[] = [];
    for (const reply of replies) {
      const calls: string[][] = [];
      const result = await applySquadPoliciesToRunningSandboxes(manifest(), {
        plugin: { command: "openshell" },
        memberId: "scout",
        run: async () => ({ code: 0, stderr: "", stdout: JSON.stringify({
          containers: [{ containerName: "sbx-scout", backendId: "openshell", sessionKey: "agent:scout:main", running: true }],
        }) }),
        exec: async (_file, args) => {
          calls.push(args);
          return reply();
        },
      });
      expect(result.applied).toEqual([]);
      expect(calls.map((args) => args[1])).toEqual(["get"]);
      errors.push(result.failed[0]!.error);
    }
    expect(errors).toEqual(["sandbox not found", "OpenShell returned no base policy for sbx-scout"]);
  });

  it("returns a preset and a custom endpoint as network rules", () => {
    expect(memberNetworkPolicies(["npm"], [{ host: "api.example.com", port: 443, protocol: "rest", access: "read-only", binaries: ["/usr/bin/curl"] }])).toEqual({
      npm: {
        name: "npm",
        endpoints: [{ host: "registry.npmjs.org", port: 443 }],
        binaries: [{ path: "/usr/bin/node" }, { path: "/usr/bin/npm" }],
      },
      custom_egress_1: {
        endpoints: [{ host: "api.example.com", port: 443, protocol: "rest", enforcement: "enforce", access: "read-only" }],
        binaries: [{ path: "/usr/bin/curl" }],
      },
    });
    expect(memberNetworkPolicies([], [])).toEqual({});
  });

  it("resolves an explicit sandbox to its owner before selecting a policy", async () => {
    const sharedDir = await tempDir();
    const exec = async (_file: string, args: string[]) => {
      if (args.includes("get")) return { stdout: JSON.stringify({ policy: BASE_POLICY }), stderr: "" };
      return { stdout: "ok", stderr: "" };
    };
    const deps = {
      plugin: { command: "openshell" },
      run: async () => ({ code: 0, stderr: "", stdout: JSON.stringify({
        containers: [{ containerName: "sbx-atlas", backendId: "openshell", sessionKey: "agent:atlas", running: true }],
      }) }),
      exec,
      sandboxName: "sbx-atlas",
    };
    await expect(applySquadPoliciesToRunningSandboxes(manifest({}, sharedDir), { ...deps, memberId: "scout" }))
      .rejects.toThrow(/belongs to the selected squad/);
    const result = await applySquadPoliciesToRunningSandboxes(manifest({}, sharedDir), deps);
    expect(result.applied.map((row) => row.memberId)).toEqual(["atlas"]);
  });

  it("only renders enforceable per-profile grants for an ephemeral with a backing agent", () => {
    const parsed = parseSquadManifest({
      schemaVersion: 1,
      id: "eph-os",
      sharedDir: "/srv/eph/shared",
      privateRoot: "/srv/eph/private",
      sharedMount: "/sandbox/squad",
      coordinator: { id: "lead" },
      ephemerals: [{ id: "fetcher", purpose: "Fetch docs", openshellPolicy: { presets: ["npm"] } }],
      sandbox: { enabled: true, backend: "openshell" },
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    expect(generateSquadOpenShellPolicies(parsed.manifest).map((p) => p.memberId)).toEqual(["lead"]);
    expect(generateMergedSquadOpenShellPolicy(parsed.manifest).presets).toEqual([]);
    parsed.manifest.ephemerals[0]!.tools = { allow: ["read"] };
    const policies = generateSquadOpenShellPolicies(parsed.manifest);
    const fetcher = policies.find((p) => p.memberId === "fetcher");
    expect(fetcher).toBeDefined();
    expect(fetcher?.presets).toEqual(["npm"]);
    expect(fetcher?.yaml).toContain("- /sandbox/squad");
    expect(fetcher?.yaml).not.toContain('"/sandbox/squad"');
    expect(generateMergedSquadOpenShellPolicy(parsed.manifest).presets).toEqual(["npm"]);
  });

  it("deduplicates concurrent sandbox list calls and reports live drift and remediation", async () => {
    const root = await tempDir();
    const sharedDir = await tempDir();
    const m = manifest({}, sharedDir);
    await writeBaselineOpenShellPolicy(root);
    let listCalls = 0;
    const run = async () => {
      listCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 15));
      return {
        code: 0,
        stderr: "",
        stdout: JSON.stringify({
          containers: [
            { containerName: "sbx-atlas", backendId: "openshell", sessionKey: "agent:atlas:main", running: true },
            { containerName: "sbx-scout", backendId: "openshell", sessionKey: "agent:scout:main", running: true },
            { containerName: "sbx-atlas-other", backendId: "openshell", sessionKey: "agent:atlas:other", running: true },
          ],
        }),
      };
    };
    const exec = async (_file: string, args: string[]) => {
      if (args.includes("get")) return { stdout: JSON.stringify({ policy: BASE_POLICY }), stderr: "" };
      return { stdout: "ok", stderr: "" };
    };
    await Promise.all([
      applySquadPoliciesToRunningSandboxes(m, { plugin: { command: "openshell" }, run, exec, root }),
      applySquadPoliciesToRunningSandboxes(m, { plugin: { command: "openshell" }, run, exec, root }),
    ]);
    expect(listCalls).toBe(1);

    const atlasPolicy = generateSquadOpenShellPolicies(m).find((p) => p.memberId === "atlas")!;
    const status = await inspectSquadOpenShellStatus(m, {
      hostConfig: {
        plugins: { entries: { openshell: { enabled: true, config: { policy: baselinePolicyPath(root) } } } },
      },
      run,
      root,
      probe: async () => "ready",
      exec: async (_file, args) => {
        const sbx = args[args.indexOf("get") + 1];
        if (sbx === "sbx-atlas") {
          return { stdout: JSON.stringify({ policy: { version: 1, network_policies: atlasPolicy.networkPolicies } }), stderr: "" };
        }
        return { stdout: JSON.stringify({ policy: { version: 1, network_policies: { extra: {} } } }), stderr: "" };
      },
    });
    expect(status.cliState).toBe("ready");
    expect(status.baselinePolicyExists).toBe(true);
    expect(status.policyAligned).toBe(true);
    expect(status.members.find((row) => row.memberId === "atlas")).toMatchObject({ status: "drifted", sandbox: "sbx-atlas-other" });
    expect(status.members.find((row) => row.memberId === "scout")?.status).toBe("drifted");

    const down = await inspectSquadOpenShellStatus(m, {
      hostConfig: { plugins: { entries: { openshell: { enabled: true } } } },
      run,
      root,
      probe: async () => "unreachable",
    });
    expect(down.remediation).toBe(formatOpenShellRemediation("unreachable"));
    expect(down.remediation).toContain("openshell status");
    expect(down.remediation).toContain("openshell gateway list");
  });

  it("reports unknown when OpenClaw cannot list the running sandboxes", async () => {
    const status = await inspectSquadOpenShellStatus(manifest(), {
      hostConfig: {},
      root: await tempDir(),
      run: async () => ({ code: 1, stdout: "", stderr: "sandbox list unavailable" }),
      probe: async () => "ready",
    });
    expect(status.members.length).toBeGreaterThan(0);
    expect(status.members.every((member) => member.status === "unknown" && member.driftDetail === "sandbox list unavailable")).toBe(true);
  });

  it("passes real offline OpenShell lint for websocket and YAML scalar hostnames", async () => {
    const m = manifest({
      sandbox: { enabled: true, backend: "openshell", openshellPolicy: { allowEndpoints: [
        { host: "true", binaries: ["/usr/bin/curl"] },
        { host: "stream.example.com", protocol: "websocket", access: "read-write", binaries: ["/usr/bin/node"] },
      ] } },
    });
    const merged = generateMergedSquadOpenShellPolicy(m);
    const res = await lintOpenShellPolicyYaml(merged.yaml);
    if (res.skipped) return;
    expect(res.ok, res.output).toBe(true);
  });
});
