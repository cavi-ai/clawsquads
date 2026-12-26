import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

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
};
type Step =
  | { call: string; agent?: string; params: Record<string, unknown>; expect: Expect }
  | { hook: "before_tool_call"; agent?: string; tool: string; params: Record<string, unknown>; expect: Expect };
type Scenario = { name: string; squads: string[]; steps: Step[] };
type Tool = { name: string; execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; details?: Record<string, unknown> }> };
type ToolEntry = Tool | ((ctx: { agentId?: string; sessionKey?: string }) => Tool);
type Hook = (event: unknown, ctx: unknown) => unknown;

const EVALS = import.meta.dirname;
const scenarios = fs.readdirSync(path.join(EVALS, "scenarios")).filter((name) => name.endsWith(".json")).sort()
  .map((name) => JSON.parse(fs.readFileSync(path.join(EVALS, "scenarios", name), "utf8")) as Scenario);
if (scenarios.length < 6) throw new Error(`evals/scenarios holds ${scenarios.length} scenarios; the suite needs at least 6.`);
const roots: string[] = [];

/** The plugin entry against a host whose Workboard plugin is off, so cards go to the squad's internal board. */
function loadPlugin(squadIds: string[]) {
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
    config: { plugins: { entries: { workboard: { enabled: false } } }, agents: { entries } },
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
    async call(name: string, agent: string | undefined, params: Record<string, unknown>) {
      const entry = tools.get(name);
      if (!entry) throw new Error(`tool not registered: ${name}`);
      const tool = typeof entry === "function" ? entry(ctxFor(agent)) : entry;
      return tool.execute("eval", params);
    },
    /** Runs the plugin's before_tool_call hooks in order, as the host does, and returns the first decision. */
    async beforeToolCall(toolName: string, agent: string | undefined, params: Record<string, unknown>) {
      for (const hook of hooks.before_tool_call ?? []) {
        const decision = await hook({ toolName, params }, ctxFor(agent));
        if (decision) return decision as { block?: boolean; blockReason?: string; requireApproval?: { title: string } };
      }
      return undefined;
    },
  };
}

async function runStep(host: ReturnType<typeof loadPlugin>, step: Step): Promise<void> {
  if ("hook" in step) {
    const decision = await host.beforeToolCall(step.tool, step.agent, step.params);
    if (step.expect.allowed) expect(decision).toBeUndefined();
    if (step.expect.block) expect(decision).toMatchObject({ block: true, blockReason: expect.stringContaining(step.expect.block) });
    if (step.expect.requireApproval) expect(decision?.requireApproval).toMatchObject(step.expect.requireApproval);
    return;
  }
  const outcome = await host.call(step.call, step.agent, step.params).then(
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
}

describe("scenario evals", () => {
  afterAll(() => {
    for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each(scenarios.map((scenario) => [scenario.name, scenario] as const))("%s", async (_name, scenario) => {
    const host = loadPlugin(scenario.squads);
    for (const step of scenario.steps) await runStep(host, step);
  });
});
