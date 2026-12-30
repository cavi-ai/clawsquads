import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { initializeGlobalHookRunner, resetGlobalHookRunner } from "openclaw/plugin-sdk/hook-runtime";
import { getGlobalHookRunner } from "openclaw/plugin-sdk/plugin-runtime";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import plugin from "../../index.js";
import { listFirstClassMembers, parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { runSquadDoctor } from "../../src/squad/health/squad-doctor.js";
import { instantiatePreset, loadPreset } from "../../src/templates/presets.js";

const HOST_RUNTIME_PRESETS = [
  "starter-squad",
  "engineering-studio",
  "librarian",
  "marketing-growth",
  "media-production",
  "knowledge-lab",
] as const;

const SANDBOXED_OPT_IN_PRESETS = ["guarded-crew", "media-studio"] as const;

const CORE_AND_MCP_TOOLS = [
  { toolName: "read", params: { path: "README.md" } },
  { toolName: "write", params: { path: "notes.md", content: "hello" } },
  { toolName: "edit", params: { path: "notes.md", oldText: "hello", newText: "hi" } },
  { toolName: "exec", params: { command: "echo ok" } },
  { toolName: "tool_search", params: { query: "custom" } },
  { toolName: "custom__run", params: { action: "ping" } },
] as const;

type Hook = (event: unknown, ctx: unknown) => unknown;
type HookRegistry = Parameters<typeof initializeGlobalHookRunner>[0];
type HookRegistration = HookRegistry["typedHooks"][number];

const roots: string[] = [];

function registerPresetPlugin(manifest: SquadManifest) {
  const pluginId = plugin.id;
  if (!pluginId || !plugin.register) throw new Error("ClawSquads plugin entry requires id and register");
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `clawsquads-preset-e2e-${manifest.id}-`)));
  roots.push(root);
  const squadsDir = path.join(root, "squads");
  const squadDir = path.join(squadsDir, manifest.id);
  fs.mkdirSync(squadDir, { recursive: true });
  fs.mkdirSync(manifest.sharedDir, { recursive: true });
  fs.mkdirSync(manifest.privateRoot, { recursive: true });
  fs.writeFileSync(path.join(squadDir, "squad.json"), JSON.stringify(manifest));

  const entries: Record<string, { workspace: string }> = {};
  for (const member of listFirstClassMembers(manifest)) {
    const workspace = path.join(root, "workspaces", member.id);
    fs.mkdirSync(workspace, { recursive: true });
    entries[member.id] = { workspace };
  }

  const hooks: Record<string, Hook[]> = {};
  const hookRegistry: HookRegistry = { hooks: [], typedHooks: [], plugins: [{ id: pluginId, status: "loaded" }] };
  const ignore = () => {};

  plugin.register({
    pluginConfig: { squadsDir, memoryDir: path.join(root, "memory") },
    // Default host config: NO OpenShell plugin, NO Docker sandbox config.
    config: {
      plugins: { entries: { workboard: { enabled: false } } },
      agents: { entries },
    },
    logger: { info: ignore, warn: ignore, error: ignore, debug: ignore },
    registerTool: ignore,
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
          source: import.meta.dirname,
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

  return {
    async beforePromptBuild(agentId: string, sessionKey = `agent:${agentId}:main`) {
      const results: Array<{ toolsAllow?: string[]; appendSystemContext?: string; prependContext?: string }> = [];
      for (const hook of hooks["before_prompt_build"] ?? []) {
        const res = await hook({}, { agentId, sessionKey });
        if (res !== undefined) results.push(res as { toolsAllow?: string[]; appendSystemContext?: string; prependContext?: string });
      }
      return results;
    },
    async beforeToolCall(
      toolName: string,
      agentId: string,
      params: Record<string, unknown>,
      sessionKey = `agent:${agentId}:main`,
    ) {
      if (getGlobalHookRunner()) throw new Error("An OpenClaw hook runner is already active");
      initializeGlobalHookRunner(hookRegistry);
      try {
        return await getGlobalHookRunner()!.runBeforeToolCall(
          { toolName, params, toolCallId: `e2e-${agentId}-${toolName}` },
          { agentId, sessionKey, toolName },
        );
      } finally {
        resetGlobalHookRunner();
      }
    },
  };
}

describe("preset functional end-to-end runtime proof", () => {
  const savedStateDir = process.env.OPENCLAW_STATE_DIR;
  const savedReserved = process.env.CLAWSQUADS_RESERVED_LANE_MODELS;
  let stateRoot = "";

  beforeAll(() => {
    stateRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "clawsquads-preset-state-")));
    roots.push(stateRoot);
    process.env.OPENCLAW_STATE_DIR = stateRoot;
    delete process.env.CLAWSQUADS_RESERVED_LANE_MODELS;
  });

  afterAll(() => {
    if (savedStateDir === undefined) delete process.env.OPENCLAW_STATE_DIR;
    else process.env.OPENCLAW_STATE_DIR = savedStateDir;
    if (savedReserved === undefined) delete process.env.CLAWSQUADS_RESERVED_LANE_MODELS;
    else process.env.CLAWSQUADS_RESERVED_LANE_MODELS = savedReserved;
    for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each([...HOST_RUNTIME_PRESETS, ...SANDBOXED_OPT_IN_PRESETS])(
    "%s runs on host runtime with 0 doctor errors, unblocked native/MCP tools, unblocked plain child sessions, and spawnable ephemerals",
    async (presetName) => {
      const workRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `clawsquads-preset-${presetName}-`)));
      roots.push(workRoot);

      const raw = instantiatePreset(await loadPreset(presetName), {
        squadId: `e2e-${presetName}`,
        sharedDir: path.join(workRoot, "shared"),
        privateRoot: path.join(workRoot, "private"),
      });
      const parsed = parseSquadManifest(raw);
      if (!parsed.ok) throw new Error(`${presetName}: ${parsed.errors.join("; ")}`);
      const { manifest } = parsed;

      // 1. Host runtime by default & zero doctor errors on a default host config (no OpenShell, no Docker).
      expect(manifest.sandbox).toEqual({ enabled: false });
      const doctorErrors = runSquadDoctor(manifest, {}).findings.filter((f) => f.severity === "error");
      expect(doctorErrors, `${presetName} doctor errors: ${JSON.stringify(doctorErrors)}`).toEqual([]);

      const runtime = registerPresetPlugin(manifest);

      // 2. Every standing member keeps native + MCP tools with zero blocks and zero stripped toolsAllow.
      for (const member of listFirstClassMembers(manifest)) {
        expect(member.tools?.allow, `${presetName}:${member.id} should not carry restrictive tools.allow`).toBeUndefined();
        const promptResults = await runtime.beforePromptBuild(member.id);
        for (const res of promptResults) {
          expect(res.toolsAllow, `${presetName}:${member.id} before_prompt_build stripped toolsAllow`).toBeUndefined();
        }
        for (const { toolName, params } of CORE_AND_MCP_TOOLS) {
          const decision = await runtime.beforeToolCall(toolName, member.id, { ...params });
          expect(decision?.block ?? false, `${presetName}:${member.id} blocked on ${toolName}: ${decision?.blockReason}`).toBe(false);
          expect(decision?.requireApproval, `${presetName}:${member.id} prompted on ${toolName}`).toBeUndefined();
        }
      }

      // 3. A plain sessions_spawn child session from the coordinator is NOT blocked and keeps tools.
      const coordinatorId = manifest.coordinator.id;
      const plainSpawn = await runtime.beforeToolCall("sessions_spawn", coordinatorId, {
        task: "Run an ad-hoc plain helper task",
      });
      expect(plainSpawn?.block ?? false, `${presetName} plain sessions_spawn blocked: ${plainSpawn?.blockReason}`).toBe(false);

      const childSessionKey = `agent:${coordinatorId}:subagent:plain-child-1`;
      const childPromptResults = await runtime.beforePromptBuild(coordinatorId, childSessionKey);
      for (const res of childPromptResults) {
        expect(res.toolsAllow, `${presetName} plain child session stripped toolsAllow`).toBeUndefined();
      }
      for (const { toolName, params } of CORE_AND_MCP_TOOLS) {
        const decision = await runtime.beforeToolCall(toolName, coordinatorId, { ...params }, childSessionKey);
        expect(decision?.block ?? false, `${presetName} plain child blocked on ${toolName}: ${decision?.blockReason}`).toBe(false);
      }

      // 4. Every ephemeral in the preset can spawn via sessions_spawn(label="eph:<id>") without blocking.
      for (const ephemeral of manifest.ephemerals) {
        const spawnerId = ephemeral.owner ?? coordinatorId;
        const spawnDecision = await runtime.beforeToolCall("sessions_spawn", spawnerId, {
          label: `eph:${ephemeral.id}`,
          task: `Execute ${ephemeral.id} lane check`,
        });
        expect(
          spawnDecision?.block ?? false,
          `${presetName} ephemeral ${ephemeral.id} blocked: ${spawnDecision?.blockReason}`,
        ).toBe(false);
      }
    },
  );

  it.each(SANDBOXED_OPT_IN_PRESETS)(
    "%s stays an explicit opt-in OpenShell preset with 0 doctor errors, unstripped member tools, and fail-closed OpenShell guard when OpenShell is unapplied",
    async (presetName) => {
      const workRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `clawsquads-preset-${presetName}-`)));
      roots.push(workRoot);

      const raw = instantiatePreset(await loadPreset(presetName), {
        backend: "openshell",
        squadId: `e2e-${presetName}`,
        sharedDir: path.join(workRoot, "shared"),
        privateRoot: path.join(workRoot, "private"),
      });
      const parsed = parseSquadManifest(raw);
      if (!parsed.ok) throw new Error(`${presetName}: ${parsed.errors.join("; ")}`);
      const { manifest } = parsed;

      expect(manifest.sandbox).toEqual({ enabled: true, backend: "openshell" });
      const doctorErrors = runSquadDoctor(manifest, {}).findings.filter((f) => f.severity === "error");
      expect(doctorErrors, `${presetName} doctor errors: ${JSON.stringify(doctorErrors)}`).toEqual([]);

      const runtime = registerPresetPlugin(manifest);
      for (const member of listFirstClassMembers(manifest)) {
        expect(member.tools?.allow, `${presetName}:${member.id} should not carry restrictive tools.allow`).toBeUndefined();
        const promptResults = await runtime.beforePromptBuild(member.id);
        for (const res of promptResults) {
          expect(res.toolsAllow, `${presetName}:${member.id} before_prompt_build stripped toolsAllow`).toBeUndefined();
        }
        // Without OpenShell applied on the host, the opt-in OpenShell preset fails closed on tool calls.
        const decision = await runtime.beforeToolCall("read", member.id, { path: "README.md" });
        expect(decision?.block).toBe(true);
        expect(decision?.blockReason).toContain("OpenShell policy");
      }
    },
  );
});
