import path from "node:path";
import { getSessionEntryAsync, upsertSessionEntry } from "openclaw/plugin-sdk/session-store-runtime";
import { describe, expect, it } from "vitest";
import type { OpenClawPluginApi } from "../../api.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { registerEphemeralSpawnHook } from "../../src/profiles/ephemeral/ephemeral-spawn-hook.js";
import {
  createLaneSessionRegistry,
  evaluateDirectorToolCall,
  evaluateLaneToolCall,
  registerLaneRuntimeEnforcement,
} from "../../src/profiles/ephemeral/lane-runtime-enforce.js";
import { createMultiTeamHarness } from "../helpers/multi-team-harness.js";

const { makeTempDir } = createMultiTeamHarness();

function mediaManifest(overrides: Partial<SquadManifest> = {}): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "media",
    name: "Media",
    sharedDir: "/tmp/media/shared",
    privateRoot: "/tmp/media/private",
    coordinator: { id: "lead", role: "media lead", source: "host" },
    specialists: [
      {
        id: "arranger",
        role: "music director",
        domain: "music",
        source: "agent",
        model: "google/gemini-4-neon",
        tools: { allow: ["read", "write", "edit", "sessions_spawn"] },
      },
    ],
    ephemerals: [
      {
        id: "music-compose",
        purpose: "Composition and arrangement",
        owner: "arranger",
        model: "anthropic/claude-sonnet-5-5",
        tools: {
          allow: ["read", "music_generate", "tool_call"],
          deny: ["video_generate"],
          rules: [{ tool: "music_generate", params: { tempo: { in: [120] } } }],
        },
      },
    ],
    sandbox: { enabled: false },
    ...overrides,
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

describe("tool_call proxy enforcement", () => {
  it("recovers scoped tools from the native session after queue expiry and a Gateway restart", async () => {
    const manifest = mediaManifest({
      ephemerals: [{ id: "reader", owner: "lead", purpose: "Inspect files", tools: { allow: ["read"] } }],
    });
    const dir = await makeTempDir("clawsquads-lane-session-");
    const agentId = "lead";
    const requesterSessionKey = "agent:lead:main";
    const childSessionKey = "agent:lead:subagent:scoped";
    const store = { agentId, storePath: path.join(dir, "sessions.json"), env: { ...process.env, OPENCLAW_STATE_DIR: dir } };
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const api = {
      on: (name: string, fn: (...args: unknown[]) => unknown) => handlers.set(name, fn),
      logger: { info() {}, warn() {} },
    } as unknown as OpenClawPluginApi;
    let now = 0;
    const queuedRegistry = createLaneSessionRegistry(() => now);
    registerEphemeralSpawnHook(api, {
      router: { squadFor: () => manifest, squadIds: () => [manifest.id] },
      listManifests: () => [manifest],
      squadsForProfile: () => [manifest],
      reservedLaneModels: [],
      onLaneSpawn: queuedRegistry.recordPendingSpawn,
    });
    const spawnHook = handlers.get("before_tool_call")!;
    const launch = await spawnHook(
      { toolName: "sessions_spawn", params: { label: "eph:reader - Inspect", task: "Inspect files" } },
      { agentId, sessionKey: requesterSessionKey },
    ) as { params: { label: string } };
    expect(await spawnHook(
      { toolName: "sessions_spawn", params: { label: launch.params.label, task: "Inspect files" } },
      { agentId, sessionKey: requesterSessionKey },
    )).toMatchObject({ block: true });
    await upsertSessionEntry({
      ...store, sessionKey: childSessionKey,
      entry: { sessionId: "scoped", updatedAt: Date.now(), label: launch.params.label, spawnedBy: requesterSessionKey },
    });
    const plainSessionKey = "agent:lead:subagent:plain";
    await upsertSessionEntry({
      ...store, sessionKey: plainSessionKey,
      entry: { sessionId: "plain", updatedAt: Date.now(), label: "reader", spawnedBy: requesterSessionKey },
    });

    const registerRuntime = (registry: ReturnType<typeof createLaneSessionRegistry>) => registerLaneRuntimeEnforcement(api, {
      registry,
      listManifests: () => [manifest],
      squadForId: (id) => id === manifest.id ? manifest : undefined,
      readSession: (sessionKey) => getSessionEntryAsync({ ...store, sessionKey }),
    });
    registerRuntime(queuedRegistry);
    now = 6 * 60 * 1000;
    handlers.get("subagent_spawned")!({ childSessionKey, agentId, label: launch.params.label }, { requesterSessionKey });
    expect(queuedRegistry.getActiveLane(childSessionKey)).toBeUndefined();
    expect(await handlers.get("before_prompt_build")!({}, { agentId, sessionKey: childSessionKey, sessionId: "scoped" }))
      .toEqual({ toolsAllow: ["read"] });

    registerRuntime(createLaneSessionRegistry());
    const beforeTool = handlers.get("before_tool_call")!;
    expect(await beforeTool({ toolName: "exec" }, { agentId, sessionKey: childSessionKey, sessionId: "scoped" }))
      .toMatchObject({ block: true });
    expect(await beforeTool({ toolName: "read" }, { agentId, sessionKey: childSessionKey, sessionId: "scoped" }))
      .toBeUndefined();
    expect(await beforeTool({ toolName: "exec" }, { agentId, sessionKey: plainSessionKey, sessionId: "plain" }))
      .toBeUndefined();
    expect(await beforeTool({ toolName: "exec" }, { agentId, sessionKey: "agent:lead:subagent:unknown", sessionId: "unknown" }))
      .toMatchObject({ block: true });
  });

  it("unwraps tool_call proxy calls for lanes and directors and registers before_tool_call at priority 10", () => {
    const manifest = mediaManifest();
    const lane = manifest.ephemerals[0]!;
    expect(evaluateLaneToolCall(lane, "tool_call", { name: "music_generate", args: { tempo: 120 } })).toEqual({ allowed: true });
    expect(evaluateLaneToolCall(lane, "tool_call", { name: "music_generate", args: { tempo: 90 } }).allowed).toBe(false);
    expect(evaluateLaneToolCall(lane, "tool_call", { name: "video_generate", args: {} }).allowed).toBe(false);
    expect(evaluateLaneToolCall(lane, "tool_call", { name: "shell_exec", args: {} }).allowed).toBe(false);
    expect(evaluateLaneToolCall(lane, "tool_call", {}).allowed).toBe(false);

    const coordManifest = mediaManifest({
      coordinator: {
        id: "lead",
        role: "lead",
        tools: { allow: ["read", "tool_call"] },
      },
      ephemerals: [
        {
          id: "music-compose",
          purpose: "Composition",
          model: "anthropic/claude-sonnet-5-5",
          tools: { allow: ["music_generate"] },
        },
      ],
    });
    const coord = { ...coordManifest.coordinator, tier: "coordinator" as const };
    expect(evaluateDirectorToolCall(coordManifest, coord, "tool_call", { name: "read", args: {} })).toEqual({ allowed: true });
    expect(evaluateDirectorToolCall(coordManifest, coord, "tool_call", { name: "music_generate", args: {} }).allowed).toBe(false);
    expect(evaluateDirectorToolCall(coordManifest, coord, "tool_call", {}).allowed).toBe(false);

    const hookOpts = new Map<string, unknown>();
    const api = {
      on: (name: string, _fn: (...args: unknown[]) => unknown, opts?: unknown) => {
        hookOpts.set(name, opts);
      },
    } as unknown as OpenClawPluginApi;
    registerLaneRuntimeEnforcement(api, {
      registry: createLaneSessionRegistry(),
      squadForId: (id) => (id === manifest.id ? manifest : undefined),
      listManifests: () => [manifest],
    });
    expect(hookOpts.get("before_tool_call")).toEqual({ priority: 10 });
  });

  it("enforces standing member tools.deny and tools.allow on plain spawned child sessions while leaving open members unblocked", () => {
    const manifest = mediaManifest({
      coordinator: { id: "lead", role: "lead", source: "host" },
      specialists: [
        { id: "deny-only", role: "reviewer", domain: "review", source: "agent", tools: { deny: ["exec", "group:fs", "srv__blocked"] } },
        { id: "scoped", role: "planner", domain: "plan", source: "agent", tools: { allow: ["read", "sessions_spawn"] } },
      ],
      ephemerals: [
        { id: "runner", purpose: "Exec lane", owner: "scoped", tools: { allow: ["exec", "read"] } },
      ],
    });
    const registry = createLaneSessionRegistry();
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const api = { on: (name: string, fn: (...args: unknown[]) => unknown) => handlers.set(name, fn) } as unknown as OpenClawPluginApi;
    registerLaneRuntimeEnforcement(api, {
      registry,
      squadForId: (id) => (id === manifest.id ? manifest : undefined),
      listManifests: () => [manifest],
    });
    const beforeTool = handlers.get("before_tool_call")!;
    const beforePrompt = handlers.get("before_prompt_build")!;
    const onSpawned = handlers.get("subagent_spawned")!;

    // Open member plain child: completely unblocked.
    const openChild = { agentId: "lead", sessionKey: "agent:lead:subagent:plain-1" };
    expect(beforePrompt({}, openChild)).toBeUndefined();
    expect(beforeTool({ toolName: "exec", params: {} }, openChild)).toBeUndefined();
    expect(beforeTool({ toolName: "mcp__srv__run", params: {} }, openChild)).toBeUndefined();

    // Member with explicit tools.deny (no tools.allow): plain child still enforces tools.deny.
    const denyChild = { agentId: "deny-only", sessionKey: "agent:deny-only:subagent:plain-1" };
    expect(beforePrompt({}, denyChild)).toBeUndefined();
    expect(beforeTool({ toolName: "exec", params: {} }, denyChild)).toMatchObject({ block: true });
    expect(beforeTool({ toolName: "tool_call", params: { name: "exec" } }, denyChild)).toMatchObject({ block: true });
    expect(beforeTool({ toolName: "tool_call", params: { name: "dispatch_action", args: { name: "exec" } } }, denyChild)).toMatchObject({ block: true });
    expect(beforeTool({ toolName: "tool_call", params: {} }, denyChild)).toMatchObject({ block: true });
    expect(beforeTool({ toolName: "read", params: {} }, denyChild)).toMatchObject({ block: true });
    expect(beforeTool({ toolName: "dispatch_action", params: { id: "read" } }, denyChild)).toMatchObject({ block: true });
    expect(beforeTool({ toolName: "mcp__srv__blocked", params: {} }, denyChild)).toMatchObject({ block: true });
    expect(beforeTool({ toolName: "mcp__srv__run", params: {} }, denyChild)).toBeUndefined();

    // Member with explicit tools.allow + lane with exec: plain child gets member toolsAllow (no exec), bound lane gets exec.
    const scopedChild = { agentId: "scoped", sessionKey: "agent:scoped:subagent:plain-1" };
    const promptRes = beforePrompt({}, scopedChild) as { toolsAllow?: string[] };
    expect(promptRes.toolsAllow).toContain("read");
    expect(promptRes.toolsAllow).not.toContain("exec");
    expect(beforeTool({ toolName: "exec", params: {} }, scopedChild)).toMatchObject({ block: true });
    expect(beforeTool({ toolName: "read", params: {} }, scopedChild)).toBeUndefined();

    const laneChild = { agentId: "scoped", sessionKey: "agent:scoped:subagent:lane-1" };
    registry.recordPendingSpawn({ requesterSessionKey: "agent:scoped:main", targetAgentId: "scoped", squadId: manifest.id, profileId: "runner", label: "runner" });
    onSpawned({ childSessionKey: laneChild.sessionKey, agentId: "scoped", label: "runner" }, { requesterSessionKey: "agent:scoped:main" });
    expect((beforePrompt({}, laneChild) as { toolsAllow?: string[] }).toolsAllow).toContain("exec");
    expect(beforeTool({ toolName: "exec", params: {} }, laneChild)).toBeUndefined();
  });
});
