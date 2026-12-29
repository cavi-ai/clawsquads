import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { initializeGlobalHookRunner, resetGlobalHookRunner } from "openclaw/plugin-sdk/hook-runtime";
import { getGlobalHookRunner } from "openclaw/plugin-sdk/plugin-runtime";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import type { OpenClawPluginApi } from "../api.js";
import plugin from "../index.js";
import { createSquadProposalStore, resolveSquadProposalsDir } from "../src/squad/proposals/squad-proposals.js";

const nonBlankText = z.string().refine((value) => value.trim().length > 0, "Expected non-blank text");
const textParts = z.array(nonBlankText).nonempty();
const fields = z.record(z.string(), z.unknown())
  .refine((value) => Object.keys(value).length > 0, "Expected at least one field");
const hasExpectations = (value: object) => Object.keys(value).length > 0;
const callExpectation = z.union([
  z.strictObject({ error: nonBlankText }),
  z.strictObject({ ok: z.boolean().optional(), text: textParts.optional(), details: fields.optional() })
    .refine(hasExpectations, "Expected at least one tool result assertion"),
]);
const toolHookExpectation = z.strictObject({
  allowed: z.literal(true).optional(),
  block: nonBlankText.optional(),
  requireApproval: z.strictObject({ title: nonBlankText }).optional(),
  params: fields.optional(),
}).refine(hasExpectations, "Expected at least one tool hook assertion");
const hookExpectation = z.union([
  z.strictObject({ silent: z.literal(true) }),
  z.strictObject({ context: textParts }),
]);

type Step =
  /** `save` keeps a value from the result's details, by dotted path, for later params written as "$name". */
  | { call: string; agent?: string; params: Record<string, unknown>; save?: Record<string, string>; expect: unknown }
  | { hook: "before_tool_call"; agent?: string; tool: string; params: Record<string, unknown>; resolve?: "allow-once" | "deny"; expect: unknown }
  | { hook: string; agent?: string; event?: Record<string, unknown>; expect: unknown }
  /** Appends `content` to a file under the squad's shared folder, as an outside tool would. */
  | { append: string; squad: string; content: string }
  | { pendingProposal: string };
/** `systemAgent` sets the gateway's system agent for the scenario. */
type Scenario = { name: string; squads: string[]; systemAgent?: string; steps: Step[] };
type Tool = { name: string; execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; details?: Record<string, unknown> }> };
type ToolEntry = Tool | ((ctx: { agentId?: string; sessionKey?: string }) => Tool);
type Hook = (event: unknown, ctx: unknown) => unknown;
type HookRegistry = Parameters<typeof initializeGlobalHookRunner>[0];
type HookRegistration = HookRegistry["typedHooks"][number];

const EVALS = import.meta.dirname;
const scenarios = fs.readdirSync(path.join(EVALS, "scenarios")).filter((name) => name.endsWith(".json")).sort()
  .map((name) => JSON.parse(fs.readFileSync(path.join(EVALS, "scenarios", name), "utf8")) as Scenario);
if (scenarios.length < 6) throw new Error(`evals/scenarios holds ${scenarios.length} scenarios; the suite needs at least 6.`);
const roots: string[] = [];
const cliEntry = process.argv[1];

/** The plugin entry against a host whose Workboard plugin is off, so cards go to the squad's internal board. */
function loadPlugin(squadIds: string[], systemAgent?: string) {
  const pluginId = plugin.id;
  if (!pluginId || !plugin.register) throw new Error("ClawSquads plugin entry requires an ID and register function");
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "clawsquads-eval-")));
  roots.push(root);
  const squadsDir = path.join(root, "squads");
  // Each scenario gets its own state: ledger, internal board and proposals.
  process.env.OPENCLAW_STATE_DIR = path.join(root, "state");
  const entries: Record<string, { workspace: string }> = {};
  const sharedDirs = new Map<string, string>();
  for (const id of squadIds) {
    const manifest = JSON.parse(fs.readFileSync(path.join(EVALS, "squads", `${id}.json`), "utf8")) as Record<string, unknown> & {
      coordinator: { id: string };
      specialists: Array<{ id: string }>;
    };
    const dir = path.join(squadsDir, id);
    const sharedDir = path.join(root, id, "shared");
    sharedDirs.set(id, sharedDir);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "squad.json"), JSON.stringify({ ...manifest, sharedDir, privateRoot: path.join(root, id, "private") }));
    for (const member of [manifest.coordinator, ...manifest.specialists]) {
      entries[member.id] = { workspace: path.join(root, "workspaces", member.id) };
      fs.mkdirSync(entries[member.id]!.workspace, { recursive: true });
    }
  }
  const tools = new Map<string, ToolEntry>();
  const hooks: Record<string, Hook[]> = {};
  const hookRegistry: HookRegistry = { hooks: [], typedHooks: [], plugins: [{ id: pluginId, status: "loaded" }] };
  const ignore = () => {};
  plugin.register({
    pluginConfig: { squadsDir, memoryDir: path.join(root, "memory") },
    config: {
      plugins: { entries: { workboard: { enabled: false } } },
      agents: { entries, ...(systemAgent ? { defaults: { systemAgent: { agentId: systemAgent } } } : {}) },
    },
    logger: { info: ignore, warn: ignore, error: ignore, debug: ignore },
    registerTool: (entry: ToolEntry, opts: { name: string }) => tools.set(opts.name, entry),
    registerCli: ignore,
    on: (
      name: string,
      handler: Hook,
      options?: Pick<HookRegistration, "matcher" | "priority" | "registrationId" | "timeoutMs">,
    ) => {
      if (name === "before_tool_call") {
        hookRegistry.typedHooks.push({
          ...options,
          hookName: name,
          handler: handler as HookRegistration["handler"],
          pluginId,
          source: EVALS,
        });
      } else {
        (hooks[name] ??= []).push(handler);
      }
    },
    registerHttpRoute: ignore,
    registerMemoryCorpusSupplement: ignore,
    registerGatewayMethod: ignore,
    session: { controls: { registerControlUiDescriptor: ignore } },
  } as unknown as OpenClawPluginApi);
  const ctxFor = (agent?: string) => ({ ...(agent ? { agentId: agent, sessionKey: `agent:${agent}:main` } : {}) });
  const proposals = createSquadProposalStore(resolveSquadProposalsDir(squadsDir));
  const toolCallId = "eval";
  return {
    listPendingProposals: proposals.list,
    appendSharedFile(squad: string, filename: string, content: string) {
      const shared = sharedDirs.get(squad);
      if (!shared) throw new Error(`Squad ${JSON.stringify(squad)} is not loaded in this scenario`);
      const target = path.resolve(shared, filename);
      const relative = path.relative(shared, target);
      if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        throw new Error(`${filename} must name a file inside the squad's shared folder`);
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.appendFileSync(target, content);
    },
    async call(name: string, agent: string | undefined, params: Record<string, unknown>) {
      const entry = tools.get(name);
      if (!entry) throw new Error(`tool not registered: ${name}`);
      const tool = typeof entry === "function" ? entry(ctxFor(agent)) : entry;
      return tool.execute(toolCallId, params);
    },
    /** Runs every handler of a hook in order and returns what each one gave back. */
    async hook(name: string, agent: string | undefined, event: Record<string, unknown>) {
      const results: unknown[] = [];
      for (const hook of hooks[name] ?? []) results.push(await hook(event, ctxFor(agent)));
      return results.filter((result) => result !== undefined) as Array<{ appendSystemContext?: string; prependContext?: string }>;
    },
    async beforeToolCall(toolName: string, agent: string | undefined, params: Record<string, unknown>) {
      if (getGlobalHookRunner()) throw new Error("An OpenClaw hook runner is already active");
      initializeGlobalHookRunner(hookRegistry);
      try {
        return await getGlobalHookRunner()!.runBeforeToolCall({ toolName, params, toolCallId }, { ...ctxFor(agent), toolName });
      } finally {
        resetGlobalHookRunner();
      }
    },
  };
}

/** Replaces every "$name" string in `value` with the saved value of that name. */
function fill(value: unknown, saved: Map<string, unknown>): unknown {
  if (typeof value === "string" && value.startsWith("$")) {
    if (!saved.has(value.slice(1))) throw new Error(`nothing saved as ${value}`);
    return saved.get(value.slice(1));
  }
  if (Array.isArray(value)) return value.map((entry) => fill(entry, saved));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, fill(entry, saved)]));
  return value;
}

async function runStep(host: ReturnType<typeof loadPlugin>, step: Step, saved: Map<string, unknown>): Promise<void> {
  if ("append" in step) {
    host.appendSharedFile(step.squad, step.append, step.content);
    return;
  }
  if ("pendingProposal" in step) {
    const id = nonBlankText.parse(fill(step.pendingProposal, saved));
    expect(await host.listPendingProposals()).toContainEqual(expect.objectContaining({ id, status: "pending" }));
    return;
  }
  if ("hook" in step && step.hook === "before_tool_call") {
    if (!("tool" in step)) throw new Error("before_tool_call steps require a tool");
    const expected = toolHookExpectation.parse(step.expect);
    const decision = await host.beforeToolCall(step.tool, step.agent, fill(step.params, saved) as Record<string, unknown>);
    if (expected.allowed) {
      expect(decision?.block ?? false).toBe(false);
      expect(decision?.requireApproval).toBeUndefined();
    }
    if (expected.block) expect(decision).toMatchObject({ block: true, blockReason: expect.stringContaining(expected.block) });
    if (expected.requireApproval) expect(decision?.requireApproval).toMatchObject(expected.requireApproval);
    if (expected.params) expect(decision?.params).toMatchObject(expected.params);
    if (step.resolve) {
      const onResolution = decision?.requireApproval?.onResolution;
      if (decision?.block || !onResolution) throw new Error("Cannot resolve a tool call without an approval prompt");
      await onResolution(step.resolve);
    }
    return;
  }
  if ("hook" in step) {
    const expected = hookExpectation.parse(step.expect);
    const results = await host.hook(step.hook, step.agent, "event" in step ? step.event ?? {} : {});
    if ("silent" in expected) {
      expect(results).toEqual([]);
    } else {
      const context = results.map((result) => [result.prependContext, result.appendSystemContext].filter(Boolean).join("\n")).join("\n");
      for (const part of expected.context) expect(context).toContain(part);
    }
    return;
  }
  const expected = callExpectation.parse(step.expect);
  const outcome = await host.call(step.call, step.agent, fill(step.params, saved) as Record<string, unknown>).then(
    (result) => ({ result }),
    (error: unknown) => ({ error: error as Error }),
  );
  if ("error" in expected) {
    expect(outcome).toMatchObject({ error: { message: expect.stringContaining(expected.error) } });
    return;
  }
  if ("error" in outcome) throw outcome.error;
  const text = outcome.result.content.map((entry) => entry.text).join("\n");
  for (const part of expected.text ?? []) expect(text).toContain(part);
  if (expected.ok !== undefined) expect(outcome.result.details?.ok).toBe(expected.ok);
  if (expected.details) expect(outcome.result.details).toMatchObject(expected.details);
  for (const [name, dotted] of Object.entries(step.save ?? {})) {
    const value = dotted.split(".").reduce<unknown>((at, key) => (at as Record<string, unknown> | undefined)?.[key], outcome.result.details);
    if (value === undefined) throw new Error(`details has no ${dotted} to save as ${name}`);
    saved.set(name, value);
  }
}

describe("scenario evals", () => {
  const reservedLaneModels = process.env.CLAWSQUADS_RESERVED_LANE_MODELS;
  // With no CLI entry the plugin's own runner refuses every host CLI call instead of re-running the test runner.
  beforeAll(() => {
    process.argv[1] = "";
    delete process.env.CLAWSQUADS_RESERVED_LANE_MODELS;
  });
  afterAll(() => {
    process.argv[1] = cliEntry!;
    if (reservedLaneModels === undefined) delete process.env.CLAWSQUADS_RESERVED_LANE_MODELS;
    else process.env.CLAWSQUADS_RESERVED_LANE_MODELS = reservedLaneModels;
    for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("appends only within a loaded squad's shared folder", () => {
    const host = loadPlugin(["studio"]);
    expect(() => host.appendSharedFile("missing", "notes", "entry")).toThrow("is not loaded");
    expect(() => host.appendSharedFile("studio", "../notes", "entry")).toThrow("inside the squad's shared folder");
    expect(() => host.appendSharedFile("studio", "..notes", "entry")).not.toThrow();
  });

  it.each(scenarios.map((scenario) => [scenario.name, scenario] as const))("%s", async (_name, scenario) => {
    const host = loadPlugin(scenario.squads, scenario.systemAgent);
    const saved = new Map<string, unknown>();
    for (const step of scenario.steps) await runStep(host, step, saved);
  });
});
