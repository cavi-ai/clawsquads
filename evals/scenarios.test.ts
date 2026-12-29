import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { OpenClawPluginApi } from "../api.js";
import plugin from "../index.js";

type Expect = {
  ok?: boolean;
  text?: string[];
  error?: string;
  details?: Record<string, unknown>;
  block?: string;
  requireApproval?: { title: string };
  allowed?: boolean;
  /** The rewritten tool params a before_tool_call hook hands back. */
  params?: Record<string, unknown>;
  /** Text the plugin adds to the prompt in before_prompt_build. */
  context?: string[];
  /** No hook handler returns anything. */
  silent?: boolean;
};
type Step =
  /** `save` keeps a value from the result's details, by dotted path, for later params written as "$name". */
  | { call: string; agent?: string; params: Record<string, unknown>; save?: Record<string, string>; expect: Expect }
  | { hook: "before_tool_call"; agent?: string; tool: string; params: Record<string, unknown>; resolve?: "allow-once" | "deny"; expect: Expect }
  | { hook: string; agent?: string; event?: Record<string, unknown>; expect: Expect }
  /** Appends `content` to a file under the squad's shared folder, as an outside tool would. */
  | { append: string; squad: string; content: string };
/** `systemAgent` sets the gateway's system agent for the scenario. */
type Scenario = { name: string; squads: string[]; systemAgent?: string; steps: Step[] };
type Tool = { name: string; execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; details?: Record<string, unknown> }> };
type ToolEntry = Tool | ((ctx: { agentId?: string; sessionKey?: string }) => Tool);
type Hook = (event: unknown, ctx: unknown) => unknown;

const EVALS = import.meta.dirname;
const scenarios = fs.readdirSync(path.join(EVALS, "scenarios")).filter((name) => name.endsWith(".json")).sort()
  .map((name) => JSON.parse(fs.readFileSync(path.join(EVALS, "scenarios", name), "utf8")) as Scenario);
if (scenarios.length < 6) throw new Error(`evals/scenarios holds ${scenarios.length} scenarios; the suite needs at least 6.`);
const roots: string[] = [];
const cliEntry = process.argv[1];

/** The plugin entry against a host whose Workboard plugin is off, so cards go to the squad's internal board. */
function loadPlugin(squadIds: string[], systemAgent?: string) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "clawsquads-eval-")));
  roots.push(root);
  const squadsDir = path.join(root, "squads");
  // Each scenario gets its own state: ledger, internal board and proposals.
  process.env.OPENCLAW_STATE_DIR = path.join(root, "state");
  const entries: Record<string, { workspace: string }> = {};
  for (const id of squadIds) {
    const manifest = JSON.parse(fs.readFileSync(path.join(EVALS, "squads", `${id}.json`), "utf8")) as Record<string, unknown> & {
      coordinator: { id: string };
      specialists: Array<{ id: string }>;
    };
    const dir = path.join(squadsDir, id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "squad.json"), JSON.stringify({ ...manifest, sharedDir: path.join(root, id, "shared"), privateRoot: path.join(root, id, "private") }));
    for (const member of [manifest.coordinator, ...manifest.specialists]) {
      entries[member.id] = { workspace: path.join(root, "workspaces", member.id) };
      fs.mkdirSync(entries[member.id]!.workspace, { recursive: true });
    }
  }
  const tools = new Map<string, ToolEntry>();
  const hooks: Record<string, Hook[]> = {};
  const ignore = () => {};
  plugin.register({
    pluginConfig: { squadsDir, memoryDir: path.join(root, "memory") },
    config: { plugins: { entries: { workboard: { enabled: false } } }, agents: { entries, ...(systemAgent ? { defaults: { systemAgent: { agentId: systemAgent } } } : {}) } },
    logger: { info: ignore, warn: ignore, error: ignore, debug: ignore },
    registerTool: (entry: ToolEntry, opts: { name: string }) => tools.set(opts.name, entry),
    registerCli: ignore,
    on: (name: string, handler: Hook) => (hooks[name] ??= []).push(handler),
    registerHttpRoute: ignore,
    registerMemoryCorpusSupplement: ignore,
    registerGatewayMethod: ignore,
    session: { controls: { registerControlUiDescriptor: ignore } },
  } as unknown as OpenClawPluginApi);
  const ctxFor = (agent?: string) => ({ ...(agent ? { agentId: agent, sessionKey: `agent:${agent}:main` } : {}) });
  return {
    root,
    async call(name: string, agent: string | undefined, params: Record<string, unknown>) {
      const entry = tools.get(name);
      if (!entry) throw new Error(`tool not registered: ${name}`);
      const tool = typeof entry === "function" ? entry(ctxFor(agent)) : entry;
      return tool.execute("eval", params);
    },
    /** Runs every handler of a hook in order and returns what each one gave back. */
    async hook(name: string, agent: string | undefined, event: Record<string, unknown>) {
      const results: unknown[] = [];
      for (const hook of hooks[name] ?? []) results.push(await hook(event, ctxFor(agent)));
      return results.filter((result) => result !== undefined) as Array<{ appendSystemContext?: string; prependContext?: string }>;
    },
    /** Runs the plugin's before_tool_call hooks in order, as the host does, and returns the first decision. */
    async beforeToolCall(toolName: string, agent: string | undefined, params: Record<string, unknown>) {
      for (const hook of hooks.before_tool_call ?? []) {
        const decision = await hook({ toolName, params, toolCallId: "eval" }, ctxFor(agent));
        if (decision) {
          return decision as {
            block?: boolean;
            blockReason?: string;
            requireApproval?: { title: string; onResolution?: (decision: string) => void };
            params?: Record<string, unknown>;
          };
        }
      }
      return undefined;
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
    const shared = path.join(host.root, step.squad, "shared");
    const target = path.resolve(shared, step.append);
    if (path.relative(shared, target).startsWith("..")) throw new Error(`${step.append} leaves the squad's shared folder`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.appendFileSync(target, step.content);
    return;
  }
  // A step that checks nothing passes whatever the plugin does.
  if (!Object.keys(step.expect).length) throw new Error("every step needs at least one expectation");
  if ("hook" in step && step.hook === "before_tool_call" && "tool" in step) {
    const decision = await host.beforeToolCall(step.tool, step.agent, fill(step.params, saved) as Record<string, unknown>);
    if (step.expect.allowed) expect(decision).toBeUndefined();
    if (step.expect.block) expect(decision).toMatchObject({ block: true, blockReason: expect.stringContaining(step.expect.block) });
    if (step.expect.requireApproval) expect(decision?.requireApproval).toMatchObject(step.expect.requireApproval);
    if (step.expect.params) expect(decision?.params).toMatchObject(step.expect.params);
    // The operator's answer to the approval prompt, as the host reports it.
    if (step.resolve) decision?.requireApproval?.onResolution?.(step.resolve);
    return;
  }
  if ("hook" in step) {
    const results = await host.hook(step.hook, step.agent, "event" in step ? step.event ?? {} : {});
    if (step.expect.silent) expect(results).toEqual([]);
    const context = results.map((result) => [result.prependContext, result.appendSystemContext].filter(Boolean).join("\n")).join("\n");
    for (const part of step.expect.context ?? []) expect(context).toContain(part);
    return;
  }
  const outcome = await host.call(step.call, step.agent, fill(step.params, saved) as Record<string, unknown>).then(
    (result) => ({ result }),
    (error: unknown) => ({ error: error as Error }),
  );
  if (step.expect.error !== undefined) {
    expect("error" in outcome ? outcome.error.message : "the call succeeded").toContain(step.expect.error);
    return;
  }
  if ("error" in outcome) throw outcome.error;
  const text = outcome.result.content.map((entry) => entry.text).join("\n");
  for (const part of step.expect.text ?? []) expect(text).toContain(part);
  if (step.expect.ok !== undefined) expect(outcome.result.details?.ok).toBe(step.expect.ok);
  if (step.expect.details) expect(outcome.result.details).toMatchObject(step.expect.details);
  for (const [name, dotted] of Object.entries(step.save ?? {})) {
    const value = dotted.split(".").reduce<unknown>((at, key) => (at as Record<string, unknown> | undefined)?.[key], outcome.result.details);
    if (value === undefined) throw new Error(`details has no ${dotted} to save as ${name}`);
    saved.set(name, value);
  }
}

describe("scenario evals", () => {
  // With no CLI entry the plugin's own runner refuses every host CLI call instead of re-running the test runner.
  beforeAll(() => {
    process.argv[1] = "";
  });
  afterAll(() => {
    process.argv[1] = cliEntry!;
    for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each(scenarios.map((scenario) => [scenario.name, scenario] as const))("%s", async (_name, scenario) => {
    const host = loadPlugin(scenario.squads, scenario.systemAgent);
    const saved = new Map<string, unknown>();
    for (const step of scenario.steps) await runStep(host, step, saved);
  });
});
