import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { BuildInfo } from "../../src/build-info.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { createInstallHealthChecks, listHostPlugins, readGatewayBuild, type InstallHealthDeps } from "../../src/squad/lifecycle/install-checks.js";
import { installApplySkill } from "../../src/squad/system-agent.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) {
    const root = roots.pop();
    if (root) await fs.rm(root, { recursive: true, force: true });
  }
});

async function tmp(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-install-checks-")));
  roots.push(root);
  return root;
}

function squad(root: string, id: string, extra: Record<string, unknown> = {}): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id,
    sharedDir: path.join(root, id, "shared"),
    privateRoot: path.join(root, id, "private"),
    coordinator: { id: "atlas", role: "planner", identity: { emoji: "🧭" } },
    specialists: [
      { id: "vale", role: "builder", domain: "delivery", identity: { emoji: "🔨" } },
      { id: "rue", role: "reviewer", domain: "review", identity: { emoji: "🔍" } },
    ],
    ...extra,
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

const BUILD: BuildInfo = { name: "@clawsquads/openclaw-plugin", version: "0.2.0", commit: "75ab7237", dirty: false, builtAt: "2026-12-23T10:00:00.000Z" };
const CONSENT = "plugins.entries.clawsquads.hooks.allowConversationAccess";

function deps(over: Partial<InstallHealthDeps> = {}): InstallHealthDeps {
  return {
    listManifests: () => [],
    ledgerUnavailable: () => undefined,
    ledgerPath: "/state/clawsquads/ledger.sqlite",
    hostPlugins: async () => [
      { id: "workboard", enabled: true },
      { id: "lobster", enabled: true },
    ],
    gatewayBuild: async () => ({ build: BUILD }),
    agentWorkspace: async () => undefined,
    build: BUILD,
    ...over,
  };
}

const lint = (cfg: unknown = {}) => ({ mode: "lint", runtime: {}, cfg }) as never;
const fixing = (cfg: unknown = {}) => ({ mode: "fix", runtime: {}, cfg }) as never;

function checkOf(from: InstallHealthDeps, code: string) {
  const check = createInstallHealthChecks(from).find((entry) => entry.id === `clawsquads/${code}`);
  if (!check) throw new Error(`no check ${code}`);
  return check;
}

const detect = (from: InstallHealthDeps, code: string, cfg: unknown = {}) => checkOf(from, code).detect(lint(cfg));

describe("install health checks", () => {
  it("finds nothing on a healthy install", async () => {
    const root = await tmp();
    const manifest = squad(root, "crew");
    await fs.mkdir(path.join(manifest.privateRoot, ".memory"), { recursive: true });
    const workspace = path.join(root, "ops");
    await installApplySkill(workspace);
    const cfg = {
      plugins: { entries: { clawsquads: { hooks: { allowConversationAccess: true } } } },
      agents: { defaults: { systemAgent: { agentId: "ops" } } },
    };
    const checks = createInstallHealthChecks(deps({ listManifests: () => [manifest], agentWorkspace: async (agentId) => (agentId === "ops" ? workspace : undefined) }));
    expect(checks.length).toBe(8);
    for (const check of checks) {
      expect(check.kind).toBe("plugin");
      expect(check.source).toBe("clawsquads");
      expect(await check.detect(lint(cfg)), check.id).toEqual([]);
    }
  });

  it("says when no system agent is set, and when the one that is set cannot apply a squad plan", async () => {
    const waits = "so a squad plan an agent files from chat waits in the ClawSquads tab";
    expect(await detect(deps(), "system-agent-missing")).toEqual([
      {
        checkId: "clawsquads/system-agent-missing",
        severity: "info",
        message: `no system agent is set (agents.defaults.systemAgent.agentId), ${waits}`,
        source: "clawsquads",
        target: "install",
        fixHint: "set agents.defaults.systemAgent.agentId to an agent id, then run clawsquads setup system-agent",
      },
    ]);

    const workspace = path.join(await tmp(), "ops");
    const from = deps({ agentWorkspace: async (agentId) => (agentId === "ops" ? workspace : undefined) });
    const system = { defaults: { systemAgent: { agentId: "ops" } } };
    const notSetUp = [
      {
        checkId: "clawsquads/system-agent-missing",
        severity: "warning",
        message: `system agent ops is not set up to apply squad plans, ${waits}`,
        source: "clawsquads",
        target: "install",
        fixHint: "clawsquads setup system-agent",
      },
    ];
    expect(await detect(from, "system-agent-missing", { agents: system })).toEqual(notSetUp);
    await installApplySkill(workspace);
    expect(await detect(from, "system-agent-missing", { agents: system })).toEqual([]);
    expect(await detect(from, "system-agent-missing", { agents: { ...system, entries: { ops: { tools: { profile: "messaging" } } } } })).toEqual(notSetUp);
    expect(await detect(deps({ agentWorkspace: async () => Promise.reject(new Error("host did not answer")) }), "system-agent-missing", { agents: system })).toEqual(notSetUp);
  });

  it("reports the missing consent flag and repairs it by setting that one key", async () => {
    const cfg = { plugins: { entries: { clawsquads: { enabled: true, hooks: { other: 1 } }, workboard: { enabled: true } } } };
    const check = checkOf(deps(), "hooks-consent");
    const findings = await check.detect(lint(cfg));
    expect(findings).toEqual([
      {
        checkId: "clawsquads/hooks-consent",
        severity: "warning",
        source: "clawsquads",
        target: "install",
        message: `${CONSENT} is not set, so the host will not run this plugin's Workshop and skill hooks`,
        fixHint: `clawsquads doctor --all --fix, or openclaw config set ${CONSENT} true`,
      },
    ]);
    const repair = await check.repair!(fixing(cfg), findings);
    expect(repair.status).toBe("repaired");
    expect(repair.changes).toEqual([`Set ${CONSENT} to true: the host runs this plugin's Workshop and skill hooks`]);
    expect(repair.diffs).toEqual([{ kind: "config", path: CONSENT, after: "true" }]);
    expect(repair.config).toEqual({
      plugins: { entries: { clawsquads: { enabled: true, hooks: { other: 1, allowConversationAccess: true } }, workboard: { enabled: true } } },
    });
    expect(cfg.plugins.entries.clawsquads.hooks).toEqual({ other: 1 });
    expect(await check.detect(lint(repair.config))).toEqual([]);
    expect(await check.repair!(fixing(repair.config), [])).toEqual({ status: "skipped", reason: `${CONSENT} is already true`, changes: [] });
  });

  it("reports a host that blocks the squad brief, and offers no repair for a value the operator set", async () => {
    const key = "plugins.entries.clawsquads.hooks.allowPromptModification";
    const check = checkOf(deps(), "prompt-brief");
    expect(await check.detect(lint({ plugins: { entries: { clawsquads: { hooks: { allowPromptModification: false } } } } }))).toEqual([
      {
        checkId: "clawsquads/prompt-brief",
        severity: "warning",
        source: "clawsquads",
        target: "install",
        message: `${key} is false, so the host drops the squad brief from every member's prompt and a new session does not know its squad`,
        fixHint: `openclaw config set ${key} true`,
      },
    ]);
    expect(check.repair).toBeUndefined();
    expect(await check.detect(lint({ plugins: { entries: { clawsquads: { hooks: { allowPromptModification: true } } } } }))).toEqual([]);
    expect(await check.detect(lint({ plugins: { entries: { clawsquads: { hooks: {} } } } }))).toEqual([]);
    expect(await check.detect(lint(undefined))).toEqual([]);
  });

  it("reports explicitly denied consent without granting access", async () => {
    const cfg = { plugins: { entries: { clawsquads: { hooks: { allowConversationAccess: false } } } } };
    const check = checkOf(deps(), "hooks-consent");
    const findings = await check.detect(lint(cfg));
    expect(findings).toMatchObject([{ message: expect.stringContaining("does not grant access") }]);
    expect(await check.repair!(fixing(cfg), findings)).toMatchObject({ status: "skipped", changes: [] });
    expect(await check.detect(lint(undefined))).toHaveLength(1);
    expect((await check.repair!(fixing(undefined), [])).config).toEqual({ plugins: { entries: { clawsquads: { hooks: { allowConversationAccess: true } } } } });
  });

  it("reports a ledger that did not open, with its path and the reason on one line", async () => {
    const from = deps({ ledgerUnavailable: () => "unable to open\n database file", ledgerPath: "/var/state/ledger.sqlite" });
    expect(await detect(from, "ledger-open")).toEqual([
      {
        checkId: "clawsquads/ledger-open",
        severity: "warning",
        source: "clawsquads",
        target: "install",
        path: "/var/state/ledger.sqlite",
        message: "the ledger at /var/state/ledger.sqlite did not open, so tasks, tokens and results are not recorded: unable to open database file",
        fixHint: "make the file and its directory writable, or set plugins.entries.clawsquads.config.ledgerPath",
      },
    ]);
  });

  it("reports a squad whose memory directory is a file, and accepts one that does not exist yet", async () => {
    const root = await tmp();
    const fresh = squad(root, "fresh");
    const blocked = squad(root, "blocked");
    await fs.mkdir(blocked.privateRoot, { recursive: true });
    await fs.writeFile(path.join(blocked.privateRoot, ".memory"), "not a directory");
    const findings = await detect(deps({ listManifests: () => [fresh, blocked] }), "memory-store");
    expect(findings).toEqual([
      {
        checkId: "clawsquads/memory-store",
        severity: "warning",
        source: "clawsquads",
        target: "blocked",
        path: path.join(blocked.privateRoot, ".memory"),
        message: `squad memory at ${path.join(blocked.privateRoot, ".memory")} is not a directory, so this squad's members cannot store or recall memories`,
        fixHint: "make it a directory the gateway's user can write, or set plugins.entries.clawsquads.config.memoryDir",
      },
    ]);
  });

  it.skipIf(process.getuid?.() === 0)("reports a memory directory that cannot be written, under the configured directory", async () => {
    const root = await tmp();
    const manifest = squad(root, "crew");
    const memoryDir = path.join(root, "memories");
    const dir = path.join(memoryDir, "crew");
    await fs.mkdir(dir, { recursive: true });
    await fs.chmod(dir, 0o555);
    try {
      const findings = await detect(deps({ listManifests: () => [manifest], memoryDir }), "memory-store");
      expect(findings).toMatchObject([{ target: "crew", path: dir, message: `squad memory at ${dir} is not writable, so this squad's members cannot store or recall memories` }]);
    } finally {
      await fs.chmod(dir, 0o755);
    }
  });

  it("reports Workboard and Lobster when they are off, and repairs each by enabling it in the config", async () => {
    const root = await tmp();
    const hostPlugins = vi.fn(async () => [
      { id: "workboard", enabled: false },
      { id: "lobster", enabled: false },
      { id: "clawsquads", enabled: true },
    ]);
    const checks = createInstallHealthChecks(deps({ listManifests: () => [squad(root, "crew")], hostPlugins }));
    const byId = (code: string) => checks.find((check) => check.id === `clawsquads/${code}`)!;
    const cfg = { plugins: { entries: { workboard: { enabled: false, config: { keep: true } } } } };
    const workboard = await byId("plugin-workboard").detect(lint(cfg));
    expect(workboard).toEqual([
      {
        checkId: "clawsquads/plugin-workboard",
        severity: "warning",
        source: "clawsquads",
        target: "install",
        message: "the workboard plugin is off, so squads cannot hand out cards, run workflows or record tasks",
        fixHint: "clawsquads doctor --all --fix, or openclaw plugins enable workboard; then restart the gateway",
        details: { state: "off" },
      },
    ]);
    const lobster = await byId("plugin-lobster").detect(lint(cfg));
    expect(lobster).toMatchObject([
      { checkId: "clawsquads/plugin-lobster", severity: "warning", target: "install", message: "the lobster plugin is off, so the 1 member granted the lobster tool cannot run pipelines", details: { state: "off" } },
    ]);
    expect(hostPlugins).toHaveBeenCalledTimes(1);
    const fixed = await byId("plugin-workboard").repair!(fixing(cfg), workboard);
    expect(fixed.config).toEqual({ plugins: { entries: { workboard: { enabled: true, config: { keep: true } } } } });
    expect(fixed.diffs).toEqual([{ kind: "config", path: "plugins.entries.workboard.enabled", before: "false", after: "true" }]);
    expect((await byId("plugin-lobster").repair!(fixing(cfg), lobster)).diffs).toEqual([{ kind: "config", path: "plugins.entries.lobster.enabled", after: "true" }]);
    expect(await byId("plugin-workboard").repair!(fixing(cfg), [])).toMatchObject({ status: "skipped", changes: [] });
  });

  it("a plugin that is not installed, or that the host lists as off although the config enables it, is reported and never repaired", async () => {
    const root = await tmp();
    const checks = createInstallHealthChecks(deps({ listManifests: () => [squad(root, "crew")], hostPlugins: async () => [{ id: "workboard", enabled: false }] }));
    const byId = (code: string) => checks.find((check) => check.id === `clawsquads/${code}`)!;
    const cfg = { plugins: { entries: { workboard: { enabled: true } } } };
    const workboard = await byId("plugin-workboard").detect(lint(cfg));
    expect(workboard).toMatchObject([
      {
        message: "the workboard plugin is enabled in the config but the host lists it as off, so squads cannot hand out cards, run workflows or record tasks",
        fixHint: "openclaw plugins list --json shows its status",
        details: { state: "blocked" },
      },
    ]);
    expect(await byId("plugin-workboard").repair!(fixing(cfg), workboard)).toEqual({ status: "skipped", reason: "no finding says the config leaves the workboard plugin off", changes: [] });
    const lobster = await byId("plugin-lobster").detect(lint(cfg));
    expect(lobster).toMatchObject([
      {
        message: "the lobster plugin is not installed on this host, so the 1 member granted the lobster tool cannot run pipelines",
        fixHint: "install the lobster plugin, then restart the gateway",
        details: { state: "missing" },
      },
    ]);
    expect(await byId("plugin-lobster").repair!(fixing(cfg), lobster)).toEqual({ status: "skipped", reason: "no finding says the config leaves the lobster plugin off", changes: [] });
  });

  it("asks for Lobster only when a member is granted its tool", async () => {
    const root = await tmp();
    const off = async () => [
      { id: "workboard", enabled: true },
      { id: "lobster", enabled: false },
    ];
    const none = squad(root, "none", { coordinator: { id: "atlas", role: "planner", lobster: false, identity: { emoji: "🧭" } } });
    expect(await detect(deps({ listManifests: () => [none], hostPlugins: off }), "plugin-lobster")).toEqual([]);
    const three = squad(root, "three", {
      specialists: [
        { id: "vale", role: "builder", domain: "delivery", lobster: true, identity: { emoji: "🔨" } },
        { id: "rue", role: "reviewer", domain: "review", identity: { emoji: "🔍" } },
      ],
    });
    const findings = await detect(deps({ listManifests: () => [none, three, squad(root, "crew")], hostPlugins: off }), "plugin-lobster");
    expect(findings).toMatchObject([{ message: "the lobster plugin is off, so the 3 members granted the lobster tool cannot run pipelines" }]);
  });

  it("says once that the host's plugin list could not be read, under the first plugin check that runs, and repairs nothing", async () => {
    const root = await tmp();
    const hostPlugins = vi.fn(async () => {
      throw new Error("spawn openclaw\n ENOENT");
    });
    const from = deps({ listManifests: () => [squad(root, "crew")], hostPlugins });
    const cfg = { plugins: { entries: { clawsquads: { hooks: { allowConversationAccess: true } } } } };
    const checks = createInstallHealthChecks(from);
    const found = [];
    for (const check of checks) found.push(...(await check.detect(lint(cfg))));
    expect(found.filter((entry) => entry.checkId.startsWith("clawsquads/plugin-"))).toEqual([
      {
        checkId: "clawsquads/plugin-workboard",
        severity: "warning",
        source: "clawsquads",
        target: "install",
        message: "the host's plugin list could not be read, so the Workboard and Lobster plugins were not checked: spawn openclaw ENOENT",
        details: { state: "unread" },
      },
    ]);
    expect(hostPlugins).toHaveBeenCalledTimes(1);
    const workboard = checks.find((check) => check.id === "clawsquads/plugin-workboard")!;
    expect(await workboard.repair!(fixing(cfg), found)).toMatchObject({ status: "skipped", changes: [] });
    const alone = await detect(from, "plugin-lobster", cfg);
    expect(alone).toMatchObject([{ checkId: "clawsquads/plugin-lobster", message: expect.stringContaining("could not be read"), details: { state: "unread" } }]);
  });

  it("compares the build the gateway runs with the installed one", async () => {
    expect(await detect(deps(), "gateway-build")).toEqual([]);
    const older: BuildInfo = { ...BUILD, commit: "11112222", builtAt: "2026-12-20T08:00:00.000Z" };
    expect(await detect(deps({ gatewayBuild: async () => ({ build: older }) }), "gateway-build")).toEqual([
      {
        checkId: "clawsquads/gateway-build",
        severity: "warning",
        source: "clawsquads",
        target: "install",
        message: "the gateway runs ClawSquads 0.2.0 (11112222) built 2026-12-20T08:00:00.000Z and the installed build is 0.2.0 (75ab7237) built 2026-12-23T10:00:00.000Z",
        fixHint: "restart the gateway to load the installed build",
      },
    ]);
    expect(await detect(deps({ gatewayBuild: async () => ({ build: undefined }) }), "gateway-build")).toMatchObject([
      { severity: "warning", message: "the gateway runs a build of ClawSquads from before 0.2.0 (75ab7237) built 2026-12-23T10:00:00.000Z, the installed one", fixHint: "restart the gateway to load the installed build" },
    ]);
    expect(await detect(deps({ gatewayBuild: async () => ({ unreachable: "\ngateway closed (1006)\nFix: pair this device.\nConfig: /etc/openclaw.json" }) }), "gateway-build")).toMatchObject([
      { severity: "info", message: "the gateway did not answer, so the build it runs was not compared with the installed 0.2.0 (75ab7237) built 2026-12-23T10:00:00.000Z: gateway closed (1006)" },
    ]);
    const thrown = await detect(deps({ gatewayBuild: async () => Promise.reject(new Error("no socket")) }), "gateway-build");
    expect(thrown).toMatchObject([{ severity: "info", message: expect.stringContaining("no socket") }]);
    expect(thrown[0]!.fixHint).toBeUndefined();
  });
});

describe("host readers for the install checks", () => {
  const runner = (result: { code: number; stdout: string; stderr?: string }, calls: string[][] = []): ClawCommandRunner => async (args) => {
    calls.push(args);
    return { stderr: "", ...result };
  };

  it("reads each plugin's id and whether it is enabled from plugins list --json", async () => {
    const calls: string[][] = [];
    const stdout = `[plugins] loading\n${JSON.stringify({ workspaceDir: "/w", plugins: [{ id: "workboard", enabled: false, status: "disabled", origin: "bundled" }, { id: "clawsquads", enabled: true, status: "loaded" }, { enabled: true }, "x"] })}`;
    expect(await listHostPlugins(runner({ code: 0, stdout }, calls))).toEqual([
      { id: "workboard", enabled: false },
      { id: "clawsquads", enabled: true },
    ]);
    expect(calls).toEqual([["plugins", "list", "--json"]]);
    await expect(listHostPlugins(runner({ code: 1, stdout: "", stderr: "config is invalid" }))).rejects.toThrow("config is invalid");
    await expect(listHostPlugins(runner({ code: 0, stdout: "{}" }))).rejects.toThrow("printed no plugin list");
  });

  it("reads the build from the gateway's squad status", async () => {
    const calls: string[][] = [];
    const status = { squad: null, squads: [], build: { ...BUILD, extra: 1 } };
    expect(await readGatewayBuild(runner({ code: 0, stdout: JSON.stringify(status) }, calls))).toEqual({ build: BUILD });
    expect(calls).toEqual([["gateway", "call", "clawsquads.squad.status", "--params", "{}", "--json"]]);
    expect(await readGatewayBuild(runner({ code: 0, stdout: JSON.stringify({ squad: null, squads: [] }) }))).toEqual({ build: undefined });
    expect(await readGatewayBuild(runner({ code: 0, stdout: JSON.stringify({ squad: null, squads: [], build: { version: 2 } }) }))).toEqual({ build: undefined });
    expect(await readGatewayBuild(runner({ code: 0, stdout: "pong" }))).toEqual({ unreachable: "its answer was not the squad status" });
    expect(await readGatewayBuild(runner({ code: 1, stdout: "", stderr: "gateway closed (1006)" }))).toEqual({ unreachable: expect.stringContaining("gateway closed (1006)") });
  });
});
