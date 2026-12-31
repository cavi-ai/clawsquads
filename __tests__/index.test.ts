import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

import type { OpenClawPluginApi } from "../api.js";
import plugin from "../index.js";
import { CLAWSQUADS_GATEWAY_METHODS } from "../src/control-ui/gateway-methods.js";
import { MEMBER_GRANTED_TOOLS, SQUAD_TOOL_NAMES } from "../src/squad/squad-tools.js";
import { fakeRes } from "./helpers/panel-route-harness.js";
import { manifestJson } from "./helpers/manifest-fixtures.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

it("checks shipped Markdown on pull requests without running ordinary documentation changes", () => {
  const workflow = parseYaml(readFileSync(path.join(repoRoot, ".github/workflows/ci.yml"), "utf8"));
  expect(Object.keys(workflow.on)).toEqual(["push", "pull_request"]);
  expect(workflow.on.push.branches).toEqual(["main"]);
  expect(workflow.on.push.paths).toEqual(workflow.on.pull_request.paths);
  expect(workflow.on.pull_request).not.toHaveProperty("paths-ignore");
  const paths = workflow.on.pull_request.paths as string[];
  const runs = (files: string[]) => files.some((file) => {
    const match = paths.findLast((pattern) => path.matchesGlob(file, pattern.startsWith("!") ? pattern.slice(1) : pattern));
    return match !== undefined && !match.startsWith("!");
  });
  expect(runs(["README.md", "CHANGELOG.md", "LICENSE"])).toBe(false);
  expect(runs(["docs/guide.md", "docs/images/flow.png", "AGENTS.md"])).toBe(false);
  expect(runs(["docs/principles.md"])).toBe(true);
  expect(runs(["skills/build-a-team/SKILL.md"])).toBe(true);
  expect(runs(["README.md", "templates/reviewer/SOUL.md"])).toBe(true);
});

const roots: string[] = [];
async function tempDir(): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-index-")));
  roots.push(dir);
  return dir;
}
// Sync counterpart of tempDir(), for register()'s default: register() itself is synchronous, so
// it cannot await tempDir(). Shares the same roots[] cleanup in afterEach.
function tempDirSync(): string {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "clawsquads-index-")));
  roots.push(dir);
  return dir;
}
afterEach(async () => {
  while (roots.length) { const d = roots.pop(); if (d) await fs.rm(d, { recursive: true, force: true }); }
});

type CliDescriptor = { name: string; description: string; hasSubcommands: boolean };

type Manifest = {
  id: string;
  tools: string[];
  contracts: { tools: string[]; conversationAccess?: string[] };
  commandAliases: Array<{ name: string }>;
  cliCommands: CliDescriptor[];
  configSchema: { properties: Record<string, unknown> };
  uiHints?: Record<string, { label?: string; help?: string }>;
  skills?: string[];
};

function pluginManifest(): Manifest {
  return JSON.parse(readFileSync(path.join(repoRoot, "openclaw.plugin.json"), "utf8")) as Manifest;
}

type Registered = {
  tools: string[];
  hooks: string[];
  cliRegistered: boolean;
  cliDescriptors: CliDescriptor[];
  httpRoutes: string[];
  httpRouteAuth: Record<string, string>;
  handlers: Record<string, Function>;
  controlUi: Array<{ id?: string; surface?: string; path?: string; label?: string; requiredScopes?: string[] }>;
  gatewayMethods: Array<{ method: string; scope?: string }>;
  memoryCorpusSupplementRegistered: boolean;
};

// A unit test must never read this machine's real squads: resolveSquadsDir(pluginConfig) falls
// back to `<OPENCLAW_STATE_DIR>/squads`, which on an operator's machine can be a real, populated
// squads home. register() defaults every call to an isolated temp dir unless the caller already
// names its own squadsDir.
function withIsolatedSquadsDir(pluginConfig: unknown): unknown {
  const base =
    pluginConfig && typeof pluginConfig === "object" && !Array.isArray(pluginConfig)
      ? (pluginConfig as Record<string, unknown>)
      : {};
  if (typeof base.squadsDir === "string") return pluginConfig;
  return { ...base, squadsDir: tempDirSync() };
}

/**
 * Drive the real plugin entry against a stand-in host. This is the only test that exercises
 * `register()` itself, so it is what catches a surface that silently stops being wired up.
 */
function register(pluginConfig: unknown = {}, hostConfig: unknown = {}): Registered {
  const tools: string[] = [];
  const hooks: string[] = [];
  let cliRegistered = false;
  let cliDescriptors: CliDescriptor[] = [];
  const httpRoutes: string[] = [];
  const httpRouteAuth: Record<string, string> = {};
  const handlers: Record<string, Function> = {};
  const controlUi: Array<{ id?: string; surface?: string; path?: string; label?: string; requiredScopes?: string[] }> = [];
  const gatewayMethods: Array<{ method: string; scope?: string }> = [];
  let memoryCorpusSupplementRegistered = false;

  plugin.register({
    pluginConfig: withIsolatedSquadsDir(pluginConfig),
    config: hostConfig,
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    registerTool: (def: Function, opts: { name: string }) => {
      tools.push(opts.name);
      handlers[opts.name] = def;
    },
    registerCli: (_registrar: Function, opts?: { descriptors?: CliDescriptor[] }) => {
      cliRegistered = true;
      cliDescriptors = opts?.descriptors ?? [];
    },
    on: (hookName: string) => {
      hooks.push(hookName);
    },
    registerHttpRoute: (params: { path: string; auth: string; handler: Function }) => {
      httpRoutes.push(params.path);
      httpRouteAuth[params.path] = params.auth;
      handlers[params.path] = params.handler;
    },
    registerMemoryCorpusSupplement: () => {
      memoryCorpusSupplementRegistered = true;
    },
    registerGatewayMethod: (method: string, _handler: Function, opts?: { scope?: string }) => {
      gatewayMethods.push({ method, ...(opts?.scope ? { scope: opts.scope } : {}) });
    },
    session: {
      controls: {
        registerControlUiDescriptor: (descriptor: { id?: string; surface?: string; path?: string; label?: string; requiredScopes?: string[] }) => {
          controlUi.push(descriptor);
        },
      },
    },
  } as unknown as OpenClawPluginApi);

  return {
    tools,
    hooks,
    cliRegistered,
    cliDescriptors,
    httpRoutes,
    httpRouteAuth,
    handlers,
    controlUi,
    gatewayMethods,
    memoryCorpusSupplementRegistered,
  };
}

describe("plugin entry", () => {
  const expectedHooks = [
    "gateway_start", "gateway_stop", "gateway_start",
    "subagent_spawned", "subagent_ended", "session_end", "before_tool_call", "before_prompt_build",
    "before_tool_call",
    "session_start", "session_end", "before_tool_call",
    "after_tool_call", "before_tool_call", "agent_end", "before_prompt_build", "agent_end",
    "llm_input", "llm_output", "before_tool_call", "agent_end", "before_tool_call", "gateway_stop",
    "agent_end", "gateway_start", "after_tool_call", "session_start", "session_end", "before_tool_call", "before_tool_call",
    "gateway_stop", "skill_changed",
  ];
  it("identifies itself as the id the manifest declares", () => {
    expect(plugin.id).toBe(pluginManifest().id);
  });

  it("registers every agent tool", () => {
    expect(register().tools.sort()).toEqual([
      "squad_apply",
      "squad_assign",
      "squad_board",
      "squad_card_status",
      "squad_ephemeral_profile",
      "squad_handoff",
      "squad_memory_forget",
      "squad_memory_recall",
      "squad_memory_store",
      "squad_plan_context",
      "squad_profile_mcp",
      "squad_propose",
      "squad_roster",
      "squad_swarm_export",
      "squad_swarm_sync",
      "squad_workflow_propose",
      "squad_workflow_run",
    ]);
  });

  it("registers the tools the manifest advertises, and no others", () => {
    // Drift here means the host advertises a tool surface that does not match what loads.
    expect(register().tools.sort()).toEqual([...pluginManifest().tools].sort());
  });

  it("registers a memory corpus supplement, so squad facts reach the host's memory_search", () => {
    expect(register().memoryCorpusSupplementRegistered).toBe(true);
  });

  it("grants sandboxed members exactly the tools it registers", () => {
    // SQUAD_TOOL_NAMES is what a member's Claw profile alsoAllows; it must track contracts.tools,
    // or a member could be granted a tool that never loads, or denied one that does.
    // squad_propose and squad_plan_context are the operator's agent's tools and squad_apply the system agent's, never a member's.
    expect([...SQUAD_TOOL_NAMES].sort()).toEqual(
      pluginManifest().contracts.tools.filter((name) => name !== "squad_propose" && name !== "squad_plan_context" && name !== "squad_apply").sort(),
    );
    expect(MEMBER_GRANTED_TOOLS as readonly string[]).not.toContain("squad_apply");
    expect(MEMBER_GRANTED_TOOLS as readonly string[]).not.toContain("squad_propose");
    expect(MEMBER_GRANTED_TOOLS as readonly string[]).not.toContain("squad_plan_context");
    expect(pluginManifest().contracts.tools).not.toContain("squad_step_run");
  });

  it("grants members the Workboard worker tools too, so a member can run a card", () => {
    // Workboard refuses to dispatch a worker whose tool policy blocks heartbeat/complete/block.
    for (const tool of SQUAD_TOOL_NAMES) expect(MEMBER_GRANTED_TOOLS).toContain(tool);
    for (const tool of ["workboard_heartbeat", "workboard_complete", "workboard_block"]) {
      expect(MEMBER_GRANTED_TOOLS).toContain(tool);
    }
  });

  it("registers the operator CLI", () => {
    expect(register().cliRegistered).toBe(true);
  });

  it("subscribes the ephemeral spawn hook and the Skill Workshop hooks", () => {
    expect(register().hooks).toEqual(expectedHooks);
  });

  it("closes resources cleanly on gateway_stop and wires lane enforcement before ephemeral spawn", () => {
    const events: Array<{ name: string; fn: Function }> = [];
    plugin.register({
      pluginConfig: withIsolatedSquadsDir({}),
      config: {},
      logger: { info() {}, warn() {}, error() {}, debug() {} },
      registerTool: () => {},
      registerCli: () => {},
      on: (name: string, fn: Function) => { events.push({ name, fn }); },
      registerHttpRoute: () => {},
      registerMemoryCorpusSupplement: () => {},
      registerGatewayMethod: () => {},
      session: { controls: { registerControlUiDescriptor: () => {} } },
    } as unknown as OpenClawPluginApi);
    const promptBuildIdx = events.findIndex((e) => e.name === "before_prompt_build");
    const spawnBeforeToolIdx = events.findIndex((e, i) => i > promptBuildIdx && e.name === "before_tool_call");
    expect(promptBuildIdx).toBeGreaterThan(-1);
    expect(spawnBeforeToolIdx).toBe(promptBuildIdx + 1);
    const stopEvent = events[events.length - 2];
    expect(stopEvent?.name).toBe("gateway_stop");
    expect(() => stopEvent?.fn()).not.toThrow();
  });

  it("adds the control-UI tab, native widget descriptors, and gateway RPC methods", () => {
    const registered = register();
    expect(registered.httpRoutes).toContain("/plugins/clawsquads/panel");
    expect(registered.controlUi).toEqual([
      { id: "clawsquads", surface: "tab", label: "ClawSquads", group: "control", path: "/plugins/clawsquads/panel" },
      { id: "squad-overview", surface: "widget", label: "Squad overview", requiredScopes: ["operator.read"] },
      { id: "workflow-dag", surface: "widget", label: "Workflow DAG", requiredScopes: ["operator.read"] },
      { id: "squad-notice", surface: "inline", version: 1, label: "Squad update", requiredScopes: ["operator.read"] },
    ]);
    expect(registered.gatewayMethods.map((entry) => entry.method)).toEqual([...CLAWSQUADS_GATEWAY_METHODS, "clawsquads.openshell.verify"]);
    expect(registered.gatewayMethods.filter((entry) => entry.scope === "operator.admin")).toEqual([
      { method: "clawsquads.openshell.verify", scope: "operator.admin" },
    ]);
    expect(registered.gatewayMethods.filter((entry) => entry.scope === "operator.read").map((entry) => entry.method)).toEqual([
      "clawsquads.squad.status",
      "clawsquads.squad.forSession",
      "clawsquads.workflows.list",
      "clawsquads.usage.summary",
      "clawsquads.workflow.grades",
    ]);
    expect(registered.gatewayMethods.filter((entry) => entry.scope === "operator.write").map((entry) => entry.method)).toEqual([
      "clawsquads.workflow.start",
      "clawsquads.workflow.approve",
      "clawsquads.workflow.grade",
      "clawsquads.workflow.rate",
      "clawsquads.workflow.gradeSuggestion",
      "clawsquads.card.assign",
      "clawsquads.card.approve",
      "clawsquads.card.retry",
      "clawsquads.card.cancel",
      "clawsquads.dashboard.design",
      "clawsquads.dashboard.seed",
    ]);
  });

  it("adds the manifest-edit POST route behind plugin auth, alongside the gateway-authed panel route", () => {
    const registered = register();
    expect(registered.httpRoutes).toEqual(
      expect.arrayContaining(["/plugins/clawsquads/panel", "/plugins/clawsquads/panel/manifest"]),
    );
    expect(registered.httpRouteAuth["/plugins/clawsquads/panel"]).toBe("gateway");
    expect(registered.httpRouteAuth["/plugins/clawsquads/panel/manifest"]).toBe("plugin");
  });

  it("re-reads the manifest on the next panel load after an in-place edit", async () => {
    const dir = await tempDir();
    const file = path.join(dir, "squad.json");
    await fs.writeFile(file, manifestJson("Alpha"));

    // register()'s default squadsDir isolates the registry's squads-home scan from this host's real
    // state dir; the test manifest reaches the plugin only through the config manifestPath.
    const { handlers } = register({ manifestPath: file });
    const handler = handlers["/plugins/clawsquads/panel"];
    const req = { url: "/plugins/clawsquads/panel", method: "GET", headers: {} };

    const first = fakeRes();
    await handler(req, first.io);
    expect(first.res.body).toContain("Alpha");

    await fs.writeFile(file, manifestJson("Alpha v2"));
    const later = new Date(Date.now() + 5_000);
    await fs.utimes(file, later, later); // coarse mtime resolution: force a visible bump

    const second = fakeRes();
    await handler(req, second.io);
    expect(second.res.body).toContain("Alpha v2");
  });

  it("isolates a default register() call from this host's real squads", async () => {
    // No squadsDir override: register()'s default must keep this off the real state dir. A leak
    // would surface as a non-empty details.squads (the host's real squads), not [].
    type SquadRosterTool = {
      execute: (
        toolCallId: string,
        params: unknown,
      ) => Promise<{ content: Array<{ type: string; text: string }>; details: { squad: unknown; squads?: string[] } }>;
    };
    const { handlers } = register();
    const factory = handlers["squad_roster"] as unknown as (ctx: { agentId?: string }) => SquadRosterTool;
    const tool = factory({ agentId: "atlas" });

    const result = await tool.execute("call-1", {});

    expect(result.details.squads).toEqual([]);
    expect(result.content[0]?.text).toMatch(/not a member of any squad/i);
  });

  it("loads with no plugin config at all", () => {
    // A fresh install has no config; the entry must not throw or skip registrations.
    for (const config of [undefined, null, {}, []]) {
      const registered = register(config);
      expect(registered.tools.sort()).toEqual([...pluginManifest().tools].sort());
      expect(registered.hooks).toEqual(expectedHooks);
    }
  });

  it("registers the same surface whether or not a memory directory is configured", () => {
    const withDir = register({ memoryDir: "/srv/squad-memory" });
    expect(withDir.tools.sort()).toEqual(register().tools.sort());
  });

  it("passes api.config through as hostConfig: a ?library=1 request resolves the configured wiki vault", async () => {
    const dir = await tempDir();
    const manifestFile = path.join(dir, "squad.json");
    await fs.writeFile(manifestFile, manifestJson("Alpha"));
    const vaultDir = await tempDir();
    const hostConfig = { plugins: { entries: { "memory-wiki": { enabled: true, config: { vault: { path: vaultDir } } } } } };

    const { handlers } = register({ manifestPath: manifestFile }, hostConfig);
    const handler = handlers["/plugins/clawsquads/panel"];
    const req = { url: "/plugins/clawsquads/panel?library=1", method: "GET", headers: {} };

    const { res, io } = fakeRes();
    await handler(req, io);

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.wiki.ok).toBe(true);
    expect(body.wiki.data.vaultPath).toBe(vaultDir);
  });

  it("records backed ephemeral agent runs into the ledger via agent_end hook", async () => {
    const dir = await tempDir();
    const manifestFile = path.join(dir, "squad.json");
    const ledgerFile = path.join(dir, "ledger.sqlite");
    const raw = JSON.parse(manifestJson("Alpha"));
    raw.id = "alpha";
    raw.ephemerals = [{ id: "worker", isolation: "backing", purpose: "build", tools: { allow: ["read"] } }];
    await fs.writeFile(manifestFile, JSON.stringify(raw));

    const eventHandlers = new Map<string, Function[]>();
    plugin.register({
      pluginConfig: withIsolatedSquadsDir({ manifestPath: manifestFile, ledgerPath: ledgerFile }),
      config: {},
      logger: { info() {}, warn() {}, error() {}, debug() {} },
      registerTool: () => {},
      registerCli: () => {},
      on: (name: string, fn: Function) => {
        const list = eventHandlers.get(name) ?? [];
        list.push(fn);
        eventHandlers.set(name, list);
      },
      registerHttpRoute: () => {},
      registerMemoryCorpusSupplement: () => {},
      registerGatewayMethod: () => {},
      session: { controls: { registerControlUiDescriptor: () => {} } },
    } as unknown as OpenClawPluginApi);

    for (const fn of eventHandlers.get("agent_end") ?? []) {
      fn({ runId: "eph-run-1", success: true, durationMs: 50 }, { agentId: "alpha-eph-worker", sessionKey: "agent:alpha-eph-worker:main" });
    }
    for (const fn of eventHandlers.get("gateway_stop") ?? []) fn();

    const { openLedger } = await import("../src/ledger/store.js");
    const ledger = openLedger(ledgerFile);
    try {
      const usage = ledger.usageByMember(0, { members: ["alpha-eph-worker"], tokenWindows: [], squadId: "alpha" });
      expect(usage["alpha-eph-worker"]?.runs).toBe(1);
    } finally {
      ledger.close();
    }
  });

  it("writes zero member workspace docs across gateway_start, before_prompt_build, and agent_end hooks", async () => {
    const dir = await tempDir();
    const manifestFile = path.join(dir, "squad.json");
    const ledgerFile = path.join(dir, "ledger.sqlite");
    const memberWs = path.join(dir, "member-ws");
    await fs.mkdir(memberWs, { recursive: true });
    const raw = JSON.parse(manifestJson("Alpha"));
    raw.id = "alpha";
    raw.coordinator = { id: "atlas", source: "host", role: "planner" };
    await fs.writeFile(manifestFile, JSON.stringify(raw));

    const eventHandlers = new Map<string, Function[]>();
    plugin.register({
      pluginConfig: withIsolatedSquadsDir({ manifestPath: manifestFile, ledgerPath: ledgerFile }),
      config: { agents: { entries: { atlas: { workspace: memberWs } } } },
      logger: { info() {}, warn() {}, error() {}, debug() {} },
      registerTool: () => {},
      registerCli: () => {},
      on: (name: string, fn: Function) => {
        const list = eventHandlers.get(name) ?? [];
        list.push(fn);
        eventHandlers.set(name, list);
      },
      registerHttpRoute: () => {},
      registerMemoryCorpusSupplement: () => {},
      registerGatewayMethod: () => {},
      session: { controls: { registerControlUiDescriptor: () => {} } },
    } as unknown as OpenClawPluginApi);

    for (const fn of eventHandlers.get("gateway_start") ?? []) await fn({}, {});
    for (const fn of eventHandlers.get("before_prompt_build") ?? []) await fn({}, { agentId: "atlas", sessionKey: "agent:atlas:main" });
    for (const fn of eventHandlers.get("agent_end") ?? []) await fn({ runId: "r-1", success: true, durationMs: 10 }, { agentId: "atlas", sessionKey: "agent:atlas:main" });
    for (const fn of eventHandlers.get("gateway_stop") ?? []) fn();

    expect(await fs.readdir(memberWs)).toEqual([]);
  });
});

describe("plugin manifest", () => {
  it("declares the clawsquads command alias", () => {
    expect(pluginManifest().commandAliases.map((entry) => entry.name)).toEqual(["clawsquads"]);
  });

  it("exposes every config key the plugin reads", () => {
    expect(Object.keys(pluginManifest().configSchema.properties).sort()).toEqual([
      "attachedToolChanges",
      "ledgerPath",
      "manifestPath",
      "memoryDir",
      "squadsDir",
      "workshop",
    ]);
  });

  it("requests the conversation access its agent, model and prompt hooks need", () => {
    expect(register().hooks).toEqual(expect.arrayContaining(["agent_end", "llm_input", "llm_output", "before_prompt_build"]));
    expect(pluginManifest().contracts.conversationAccess).toEqual(["read"]);
  });

  it("labels its path settings and describes its CLI root under the keys the host reads", () => {
    const { uiHints, cliCommands } = pluginManifest();
    for (const key of ["manifestPath", "memoryDir", "ledgerPath", "squadsDir"]) {
      expect(uiHints?.[key]).toEqual({ label: expect.stringMatching(/\S/), help: expect.stringMatching(/\S/) });
    }
    expect(register().cliDescriptors).toEqual(cliCommands);
  });

  it("declares the skills root the host publishes as slash commands", () => {
    // src/skills/loading/plugin-skills.ts (openclaw) reads manifest.skills as a list of
    // rootDir-relative directories; each one it expands to its child SKILL.md directories.
    expect(pluginManifest().skills).toEqual(["skills"]);
  });
});

// Minimal frontmatter reader for the plugin's own SKILL.md files. Deliberately not the host's
// real YAML frontmatter parser (openclaw's packages/markdown-core/src/frontmatter.ts) — this test
// only needs the two plain scalar keys these skills declare, never a dependency on the host.
function parseSkillFrontmatter(content: string): Record<string, string> {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  if (!match) {
    throw new Error("SKILL.md has no --- frontmatter block");
  }
  const frontmatter: Record<string, string> = {};
  for (const line of match[1]!.split("\n")) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (!kv) continue;
    let value = kv[2]!.trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    frontmatter[kv[1]!] = value;
  }
  return frontmatter;
}

describe("plugin skills", () => {
  for (const name of ["build-a-team", "design-a-workflow", "clawsquads-member", "journal-run"]) {
    it(`${name}/SKILL.md declares a name matching its directory and a real description`, () => {
      const file = path.join(repoRoot, "skills", name, "SKILL.md");
      const frontmatter = parseSkillFrontmatter(readFileSync(file, "utf8"));
      expect(frontmatter.name).toBe(name);
      expect(frontmatter.description?.length ?? 0).toBeGreaterThanOrEqual(40);
    });
  }
});
