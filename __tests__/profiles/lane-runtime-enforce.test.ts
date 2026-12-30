import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { hasEphemeralBacking, isRuntimeScopedProfile, listEphemeralBackings } from "../../src/profiles/ephemeral/ephemeral-backing.js";
import {
  createLaneSessionRegistry,
  evaluateDirectorToolCall,
  evaluateLaneToolCall,
  matchesToolPattern,
  registerLaneRuntimeEnforcement,
  resolveDirectorToolsAllow,
  resolveLaneToolsAllow,
} from "../../src/profiles/ephemeral/lane-runtime-enforce.js";
import { decideSpawn } from "../../src/profiles/ephemeral/ephemeral-spawn-hook.js";
import { renderMemberNote } from "../../src/profiles/member/member-note.js";
import { renderMemberSkill } from "../../src/profiles/member/member-skill.js";
import { syncSquadMemberDocs } from "../../src/profiles/member/member-sync.js";
import { resolveSquadPolicy } from "../../src/squad/lifecycle/squad-provisioning.js";
import { SQUAD_CONTEXT_MAX_CHARS, SQUAD_DIRECTOR_CONTEXT_MAX_CHARS, squadContextFor } from "../../src/squad/squad-context-hook.js";
import { buildMemberConfigPatch } from "../../src/squad/squad-config-patch.js";
import { memberPolicyAction } from "../../src/squad/lifecycle/squad-plan.js";
import type { OpenClawPluginApi } from "../../api.js";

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
        tools: { allow: ["read", "write", "edit", "memory_search", "memory_get", "sessions_spawn", "sessions_list", "sessions_history"] },
      },
      {
        id: "illustrator",
        role: "visual director",
        domain: "visuals",
        source: "agent",
        model: "google/gemini-4-neon",
        tools: { allow: ["read", "write", "edit", "memory_search", "memory_get", "sessions_spawn", "sessions_list", "sessions_history", "view_image"] },
      },
    ],
    ephemerals: [
      {
        id: "music-compose",
        purpose: "Composition and arrangement",
        domain: "music",
        owner: "arranger",
        model: "anthropic/claude-sonnet-5-5",
          tools: { allow: ["read", "write", "edit", "music_generate", "example-tools__*", "exec", "process"], deny: ["video_generate"] },
        skills: ["arrangement"],
        persona: "Stay in the requested genre and tempo.",
      },
      {
        id: "visual-generate",
        purpose: "Generate real video clips",
        domain: "visuals",
        owner: "illustrator",
        model: "google/gemini-4-hydrogen",
        tools: { allow: ["read", "write", "edit", "image_generate", "video_generate", "view_image"] },
        skills: ["illustration"],
      },
    ],
    sandbox: { enabled: false },
    ...overrides,
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

describe("runtime-scoped profile isolation model", () => {
  it("keeps ordinary tool scopes and prompt guidance on the native child session", () => {
    const manifest = mediaManifest();
    expect(listEphemeralBackings(manifest)).toEqual([]);
    for (const profile of manifest.ephemerals) {
      expect(hasEphemeralBacking(profile)).toBe(false);
      expect(isRuntimeScopedProfile(profile)).toBe(true);
    }
  });

  it("uses backing agents only for isolation:backing, memory:private, or openshellPolicy", () => {
    const manifest = mediaManifest({
      ephemerals: [
        {
          id: "backed-explicit",
          purpose: "Explicit persistent backing",
          isolation: "backing",
          model: "openai/gpt-6.1-terra",
          tools: { allow: ["read", "exec"] },
        },
        {
          id: "backed-memory",
          purpose: "Private memory lane",
          owner: "arranger",
          memory: "private",
          model: "openai/gpt-6.1-terra",
          tools: { allow: ["read", "write", "memory_search", "memory_get"] },
        },
      ],
    });
    expect(listEphemeralBackings(manifest).map((b) => b.ephemeralId)).toEqual(["backed-explicit", "backed-memory"]);
  });

  it("validates isolation conflicts in manifest schema", () => {
    const missingAllow = parseSquadManifest({
      ...mediaManifest(),
      ephemerals: [{ id: "bad", purpose: "No allow", isolation: "backing" }],
    });
    expect(missingAllow.ok).toBe(false);

    const runtimeWithMemory = parseSquadManifest({
      ...mediaManifest(),
      ephemerals: [
        {
          id: "bad-mem",
          purpose: "Runtime with private memory",
          owner: "arranger",
          memory: "private",
          isolation: "runtime",
          tools: { allow: ["read", "write", "memory_search", "memory_get"] },
        },
      ],
    });
    expect(runtimeWithMemory.ok).toBe(false);
  });
});

describe("lane-runtime-enforce", () => {
  it("matches exact and wildcard patterns case-insensitively", () => {
    expect(matchesToolPattern("example-tools__graph_plan", "example-tools__*")).toBe(true);
    expect(matchesToolPattern("EXAMPLE-TOOLS__RENDER", "example-tools__*")).toBe(true);
    expect(matchesToolPattern("video_generate", "example-tools__*")).toBe(false);
    expect(matchesToolPattern("read", "read")).toBe(true);
  });

  it("keeps specialists with a domain and no restrictive tools.allow unblocked for MCP, search, and execution tools", () => {
    const base = mediaManifest();
    const manifest = mediaManifest({
      specialists: [
        { id: "arranger", role: "music director", domain: "music", source: "agent", model: "google/gemini-4-neon" },
        base.specialists[1]!,
      ],
    });
    const specialist = { ...manifest.specialists[0]!, tier: "specialist" as const };
    expect(resolveDirectorToolsAllow(manifest, specialist)).toBeUndefined();
    for (const tool of ["example-tools__graph_plan", "tool_search", "tool_describe", "tool_call", "music_generate", "read", "write", "exec"]) {
      expect(evaluateDirectorToolCall(manifest, specialist, tool), tool).toEqual({ allowed: true });
    }
    expect(evaluateDirectorToolCall(manifest, specialist, "tool_call", { id: "example-tools__graph_plan" })).toEqual({ allowed: true });

    const withDeny = { ...specialist, tools: { deny: ["exec"] } };
    expect(resolveDirectorToolsAllow(manifest, withDeny)).toBeUndefined();
    expect(evaluateDirectorToolCall(manifest, withDeny, "exec").allowed).toBe(false);
    expect(evaluateDirectorToolCall(manifest, withDeny, "tool_call", { id: "exec" }).allowed).toBe(false);
    expect(evaluateDirectorToolCall(manifest, withDeny, "tool_search")).toEqual({ allowed: true });
    expect(evaluateDirectorToolCall(manifest, withDeny, "example-tools__graph_plan")).toEqual({ allowed: true });
  });

  it("enforces explicit member tools.allow and preserves member grants without stripping unlisted capabilities from open members", () => {
    const manifest = mediaManifest();
    const director = { ...manifest.specialists[0]!, tier: "specialist" as const };
    expect(evaluateDirectorToolCall(manifest, director, "example-tools__graph_plan").allowed).toBe(false);
    expect(evaluateDirectorToolCall(manifest, director, "music_generate").allowed).toBe(false);
    expect(evaluateDirectorToolCall(manifest, director, "exec").allowed).toBe(false);
    expect(evaluateDirectorToolCall(manifest, director, "video_generate").allowed).toBe(false);

    for (const allowedTool of ["read", "write", "edit", "sessions_spawn", "squad_roster", "workboard_complete"]) {
      expect(evaluateDirectorToolCall(manifest, director, allowedTool), allowedTool).toEqual({ allowed: true });
    }
  });

  it("enforces allow/deny on spawned lanes including proxied tool_call invocations", () => {
    const manifest = mediaManifest();
    const compose = manifest.ephemerals[0]!;
    expect(evaluateLaneToolCall(compose, "music_generate")).toEqual({ allowed: true });
    expect(evaluateLaneToolCall(compose, "example-tools__graph_plan")).toEqual({ allowed: true });
    expect(evaluateLaneToolCall(compose, "tool_search")).toEqual({ allowed: true });
    expect(evaluateLaneToolCall(compose, "tool_call", { id: "example-tools__graph_plan" })).toEqual({ allowed: true });
    expect(evaluateLaneToolCall(compose, "dispatch_action", { id: "example-tools__graph_plan" })).toEqual({ allowed: true });
    const directOnly = { ...compose, tools: { ...compose.tools, deny: ["tool_call"] } };
    expect(evaluateLaneToolCall(directOnly, "tool_call", { id: "example-tools__graph_plan" }).allowed).toBe(false);
    expect(evaluateLaneToolCall(directOnly, "dispatch_action", { id: "example-tools__graph_plan" }).allowed).toBe(false);
    expect(evaluateLaneToolCall(compose, "video_generate").allowed).toBe(false);
    expect(evaluateLaneToolCall(compose, "tool_call", { id: "video_generate" }).allowed).toBe(false);
    expect(evaluateLaneToolCall(compose, "tool_call", {}).allowed).toBe(false);

    const visual = manifest.ephemerals[1]!;
    expect(evaluateLaneToolCall(visual, "tool_search").allowed).toBe(false);
    expect(evaluateLaneToolCall(visual, "video_generate")).toEqual({ allowed: true });
  });

  it("binds spawned sessions through hooks and releases them on subagent_ended", () => {
    const manifest = mediaManifest();
    manifest.ephemerals[0]!.tools!.deny!.push("example-tools__publish");
    const registry = createLaneSessionRegistry();
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const api = {
      on: (name: string, fn: (...args: unknown[]) => unknown) => {
        handlers.set(name, fn);
      },
    } as unknown as OpenClawPluginApi;
    registerLaneRuntimeEnforcement(api, {
      registry,
      squadForId: (id) => (id === manifest.id ? manifest : undefined),
      listManifests: () => [manifest],
    });

    const beforeTool = handlers.get("before_tool_call")!;
    const onSpawned = handlers.get("subagent_spawned")!;
    const onEnded = handlers.get("subagent_ended")!;

    const requesterSessionKey = "agent:arranger:main";
    const childSessionKey = "agent:arranger:subagent:lane-1";
    const agentId = "arranger";
    const context = { agentId, sessionKey: childSessionKey };
    const tool = { toolName: "example-tools__graph_plan", params: {} };
    // Parent arranger and its plain child share arranger's explicit tools.allow (which omits example-tools__*).
    expect(beforeTool(tool, { agentId, sessionKey: requesterSessionKey })).toMatchObject({ block: true });
    expect(beforeTool(tool, context)).toMatchObject({ block: true });
    expect(beforeTool({ toolName: "read", params: {} }, context)).toBeUndefined();

    const label = "music-compose";
    registry.recordPendingSpawn({ requesterSessionKey, targetAgentId: agentId, squadId: manifest.id, profileId: label, label });
    const event = { childSessionKey, agentId, label };
    // Mismatched requester does not bind the lane.
    onSpawned(event, { requesterSessionKey: "agent:arranger:other" });
    expect(registry.getActiveLane(childSessionKey)).toBeUndefined();
    // Matching requester binds the active eph: lane and enforces its allow/deny policy.
    onSpawned(event, { requesterSessionKey });
    expect(registry.getActiveLane(childSessionKey)).toMatchObject({ squadId: manifest.id, profileId: label });
    expect(beforeTool(tool, context)).toBeUndefined();
    expect(beforeTool({ toolName: "tool_call", params: { id: "video_generate" } }, context)).toMatchObject({ block: true });
    const denied = { toolName: "example-tools__publish" };
    expect(beforeTool(denied, context)).toMatchObject({ block: true });
    for (const toolName of ["dispatch_action", "tool_call"]) {
      expect(beforeTool({ toolName, params: { id: denied.toolName } }, context)).toMatchObject({ block: true });
    }

    onEnded({ targetSessionKey: childSessionKey });
    expect(registry.getActiveLane(childSessionKey)).toBeUndefined();
  });

  it.each([false, true])("enforces explicit coordinator allowlists and active lane policies without blocking plain subagents (argument rules: %s)", (withRules) => {
    let manifest = mediaManifest({
      coordinator: { id: "lead", source: "agent", tools: { allow: ["read", "sessions_spawn", "tool_call"] } },
      ephemerals: [
        { id: "render", purpose: "Render", owner: "lead", tools: { allow: ["example-tools__render", "apply-patch", "group:fs"] } },
        {
          id: "review", purpose: "Review", owner: "lead",
          tools: { deny: ["edit"], ...(withRules ? { rules: [{ tool: "read", denyParams: ["offset"] }] } : {}) },
        },
      ],
    });
    const hostConfig = resolveSquadPolicy(manifest, {}).patch;
    const registry = createLaneSessionRegistry();
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const api = { on: (name: string, fn: (...args: unknown[]) => unknown) => handlers.set(name, fn) } as unknown as OpenClawPluginApi;
    registerLaneRuntimeEnforcement(api, {
      registry, readHostConfig: () => hostConfig, squadForId: () => manifest, listManifests: () => [manifest],
    });

    const agentId = "lead";
    const requesterSessionKey = "agent:lead:main";
    const beforeTool = handlers.get("before_tool_call")!;
    const tool = { toolName: "example-tools__render" };
    const proxiedTool = { toolName: "dispatch_action", params: { id: tool.toolName } };
    const parent = { agentId, sessionKey: requesterSessionKey };
    const grants = hostConfig.agents.entries.lead?.tools.allow;
    expect(grants).toContain("apply_patch");
    expect(grants).not.toContain("group:fs");
    expect(beforeTool({ toolName: "read" }, parent)).toBeUndefined();
    expect(beforeTool(tool, parent)).toMatchObject({ block: true });
    expect(beforeTool({ toolName: "apply_patch" }, parent)).toMatchObject({ block: true });
    expect(beforeTool(proxiedTool, parent)).toMatchObject({ block: true });

    for (const profileId of ["render", "review"]) {
      const childSessionKey = `agent:lead:subagent:${profileId}`;
      registry.recordPendingSpawn({ requesterSessionKey, targetAgentId: agentId, squadId: manifest.id, profileId, label: profileId });
      handlers.get("subagent_spawned")!({ childSessionKey, agentId, label: profileId }, { requesterSessionKey });
      const context = { agentId, sessionKey: childSessionKey };
      if (profileId === "render") {
        expect(beforeTool(tool, context)).toBeUndefined();
        expect(beforeTool({ toolName: "exec" }, context)).toMatchObject({ block: true });
      } else {
        expect(beforeTool({ toolName: "edit" }, context)).toMatchObject({ block: true });
        expect(beforeTool({ toolName: "read", params: { offset: 1 } }, context)).toEqual(
          withRules ? expect.objectContaining({ block: true }) : undefined,
        );
      }
    }

    // Plain sessions_spawn child of a scoped coordinator inherits coordinator's explicit tools.allow (no lane-only tools).
    const plainChild = { agentId, sessionKey: "agent:lead:subagent:plain-worker" };
    expect(beforeTool(tool, plainChild)).toMatchObject({ block: true });
    expect(beforeTool(proxiedTool, plainChild)).toMatchObject({ block: true });
    expect(beforeTool({ toolName: "read" }, plainChild)).toBeUndefined();

    // The standing allowlist can grant a tool through a native group.
    manifest = {
      ...manifest,
      ephemerals: [],
      coordinator: { ...manifest.coordinator, tools: { allow: ["group:fs", "sessions_spawn"] } },
    };
    expect(beforeTool({ toolName: "apply_patch" }, parent)).toBeUndefined();
    expect(beforeTool(tool, parent)).toMatchObject({ block: true });
  });

  it("injects persona, skills, and enforced tool bounds into decideSpawn even without backing agents", () => {
    const manifest = mediaManifest();
    const res = decideSpawn(manifest, { label: "eph:music-compose", task: "Review the proposed arrangement" }, "arranger");
    expect(res.kind).toBe("apply");
    if (res.kind !== "apply") return;
    expect(String(res.params.task)).toContain("Stay in the requested genre and tempo.");
    expect(String(res.params.task)).toContain("Required skills: arrangement.");
    expect(String(res.params.task)).toContain("Allowed tools:");
    expect(String(res.params.task)).toContain("Denied tools: video_generate.");
    expect(res.applied).toContain("persona");
    expect(res.applied).toContain("skills");
    expect(res.applied).toContain("tools");
  });
});

describe("config patch, seeding, context, doctor, and auto-sync", () => {
  it("sets delegationMode prefer for directors with lanes and delegateToolsWithoutOwnAllowlist for backings", () => {
    const manifest = mediaManifest();
    const policy = resolveSquadPolicy(manifest, {});
    expect(policy.patch.agents.entries.arranger?.subagents?.delegationMode).toBe("prefer");
    expect(policy.patch.agents.entries.arranger?.tools.allow).toContain("example-tools__*");
    expect(policy.patch.agents.entries.illustrator?.tools.allow).not.toContain("example-tools__*");

    const backedManifest = mediaManifest({
      ephemerals: [
        {
          id: "backed-lane",
          purpose: "Backed",
          owner: "arranger",
          isolation: "backing",
          model: "openai/gpt-6.1-terra",
          tools: { allow: ["read", "exec"] },
        },
      ],
    });
    const backedAction = memberPolicyAction(backedManifest, { ...backedManifest.specialists[0]!, tier: "specialist" });
    const patch = buildMemberConfigPatch([backedAction], { backings: listEphemeralBackings(backedManifest) });
    expect(patch.agents.entries.arranger?.subagents).toEqual({
      allowAgents: ["media-eph-backed-lane"],
      delegationMode: "prefer",
      delegateToolsTo: ["media-eph-backed-lane"],
      delegateToolsWithoutOwnAllowlist: true,
    });
  });

  it("renders director delegation rules in SKILL.md, AGENTS.md, and prompt context without truncation", () => {
    const manyLanes = Array.from({ length: 14 }, (_, i) => ({
      id: `lane-${i + 1}`,
      purpose: `Lane ${i + 1} purpose`,
      model: "openai/gpt-6.2-sol",
    }));
    const devManifest = mediaManifest({ specialists: [], ephemerals: manyLanes });
    const devNote = renderMemberNote(devManifest, { ...devManifest.coordinator, tier: "coordinator" })["AGENTS.md"];
    expect(devNote).toContain("`lane-14`");
    expect(devNote).not.toContain("more.");

    const manifest = mediaManifest();
    const director = { ...manifest.specialists[0]!, tier: "specialist" as const };
    const skill = renderMemberSkill(manifest, director);
    expect(skill).toContain("## As domain director");
    expect(skill).toContain('sessions_spawn(label="eph:<id>")');
    expect(skill).toContain("model: anthropic/claude-sonnet-5-5");
    expect(skill).not.toContain("do NOT execute lane work directly");
    expect(skill).not.toContain("do **not** have direct access to MCPs");

    const note = renderMemberNote(manifest, director)["AGENTS.md"];
    expect(note).toContain('sessions_spawn(label="eph:<id>")');
    expect(note).not.toContain("do NOT have access to MCPs");

    // Open domain specialist (no tools.allow) gets accurate non-blocking prose in SKILL.md and AGENTS.md.
    const openDirector = { ...director, tools: undefined };
    expect(renderMemberSkill(manifest, openDirector)).toContain("keep your normal host and MCP tools");
    expect(renderMemberNote(manifest, openDirector)["AGENTS.md"]).toContain("keep your normal host tools");

    const directorCtx = squadContextFor({ squadForMember: () => manifest, readHostConfig: () => ({}) }, "arranger")!;
    expect(directorCtx.length).toBeGreaterThan(SQUAD_CONTEXT_MAX_CHARS > 0 ? 10 : 0);
    expect(directorCtx.length).toBeLessThanOrEqual(SQUAD_DIRECTOR_CONTEXT_MAX_CHARS);
    expect(directorCtx).toContain('Lanes (sessions_spawn label="eph:<id>"):');
    expect(directorCtx).not.toContain("Director rule:");
    expect(directorCtx).not.toContain("you do not have access to MCPs");
    expect(directorCtx).toContain("`music-compose` [anthropic/claude-sonnet-5-5]");

    const laneCtx = squadContextFor(
      {
        squadForMember: () => manifest,
        squadForId: () => manifest,
        activeLaneForSession: () => ({ squadId: "media", profileId: "music-compose" }),
        readHostConfig: () => ({}),
      },
      "arranger",
      false,
      "agent:arranger:subagent:lane-1",
    )!;
    expect(laneCtx).toContain("## Squad lane context");
    expect(laneCtx).toContain("Skills (read each SKILL.md before executing): arrangement.");
    expect(laneCtx).toContain("Stay in the requested genre and tempo.");
  });

  it("syncs SKILL.md and AGENTS.md squad sections via syncSquadMemberDocs", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-sync-"));
    try {
      await fs.writeFile(path.join(dir, "AGENTS.md"), "# Arranger\n", "utf8");
      await fs.writeFile(path.join(dir, "IDENTITY.md"), "- **Name:** Arranger\n", "utf8");
      const manifest = mediaManifest({
        specialists: [
          {
            id: "arranger",
            role: "music director",
            domain: "music",
            source: "host",
            model: "google/gemini-4-neon",
            tools: { allow: ["read", "sessions_spawn"] },
          },
        ],
        ephemerals: [
          {
            id: "music-compose",
            purpose: "Composition and arrangement",
            domain: "music",
            owner: "arranger",
            model: "anthropic/claude-sonnet-5-5",
            tools: { allow: ["read", "write", "edit", "music_generate"] },
            skills: ["arrangement"],
          },
        ],
      });
      const { outcomes, failures } = await syncSquadMemberDocs(manifest, () => ({ agents: { entries: { arranger: { workspace: dir } } } }));
      expect(outcomes).toEqual([{ id: "arranger", skillState: "created", notesChanged: true, notesSettled: true }]);
      expect(failures).toEqual([]);
      expect(await fs.readFile(path.join(dir, "skills/clawsquads-member/SKILL.md"), "utf8")).toContain("## As domain director");
      const agentsMd = await fs.readFile(path.join(dir, "AGENTS.md"), "utf8");
      expect(agentsMd).toContain('sessions_spawn(label="eph:<id>")');
      expect(agentsMd).not.toContain("do NOT have access to MCPs");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

});

describe("prompt-level zero-exposure tool narrowing and dispatch_action defense", () => {
  it("matches mcp__<server>__<tool> and <server>__<tool> symmetrically", () => {
    expect(matchesToolPattern("mcp__ableton__list_tracks", "ableton__list_tracks")).toBe(true);
    expect(matchesToolPattern("ableton__list_tracks", "mcp__ableton__list_tracks")).toBe(true);
    expect(matchesToolPattern("mcp__ableton__list_tracks", "ableton__*")).toBe(true);
    expect(matchesToolPattern("ableton__list_tracks", "mcp__ableton__*")).toBe(true);
    expect(matchesToolPattern("mcp__ableton__list_tracks", "blender__*")).toBe(false);
    expect(matchesToolPattern("ableton_list_tracks", "mcp__ableton__*")).toBe(false);
  });

  it("narrows standing members only when they declare an explicit tools.allow", () => {
    const manifest = mediaManifest();
    const arranger = { ...manifest.specialists[0]!, tier: "specialist" as const };
    const allow = resolveDirectorToolsAllow(manifest, arranger)!;
    expect(allow).toBeDefined();
    expect(allow).toContain("sessions_spawn");
    expect(allow).toContain("squad_roster");
    expect(allow).toContain("workboard_complete");
    for (const forbidden of ["tool_search", "tool_describe", "tool_call", "dispatch_action", "example-tools__*", "music_generate", "video_generate", "exec", "process"]) {
      expect(allow, forbidden).not.toContain(forbidden);
    }
    expect(evaluateDirectorToolCall(manifest, arranger, "dispatch_action", { id: "example-tools__graph_plan" }).allowed).toBe(false);

    // Without an explicit tools.allow, even a domain specialist keeps full host/MCP tools.
    const openArranger = { ...arranger, tools: undefined };
    expect(resolveDirectorToolsAllow(manifest, openArranger)).toBeUndefined();
    expect(evaluateDirectorToolCall(manifest, openArranger, "dispatch_action", { id: "example-tools__graph_plan" })).toEqual({ allowed: true });
  });

  it("narrows coordinators with explicit lean tools.allow and tool-scoped lanes while preserving coordinator grants", () => {
    const manifest = mediaManifest({
      coordinator: {
        id: "lead",
        role: "media lead",
        source: "host",
        tools: { allow: ["read", "write", "sessions_spawn", "sessions_list"] },
      },
      ephemerals: [
        {
          id: "music-compose",
          purpose: "Composition and arrangement",
          owner: "lead",
          model: "anthropic/claude-sonnet-5-5",
          tools: { allow: ["read", "write", "edit", "music_generate", "example-tools__*"], deny: ["video_generate"] },
          skills: ["arrangement"],
        },
        {
          id: "visual-generate",
          purpose: "Generate real video clips",
          model: "google/gemini-4-hydrogen",
          tools: { allow: ["read", "write", "edit", "image_generate", "video_generate", "view_image"] },
        },
      ],
    });
    const coordinator = { ...manifest.coordinator, tier: "coordinator" as const };
    const allow = resolveDirectorToolsAllow(manifest, coordinator)!;
    expect(allow).toContain("read");
    expect(allow).toContain("sessions_spawn");
    expect(allow).toContain("squad_roster");
    expect(allow).toContain("workboard_complete");
    expect(allow).toContain("dashboard");
    expect(allow).toContain("lobster");
    expect(allow).not.toContain("music_generate");
    expect(allow).not.toContain("video_generate");
    expect(allow).not.toContain("example-tools__*");
    expect(allow).not.toContain("tool_search");
    expect(allow).not.toContain("dispatch_action");
    expect(evaluateDirectorToolCall(manifest, coordinator, "music_generate").allowed).toBe(false);
    expect(evaluateDirectorToolCall(manifest, coordinator, "dispatch_action", { id: "music_generate" }).allowed).toBe(false);
    expect(evaluateDirectorToolCall(manifest, coordinator, "dashboard").allowed).toBe(true);
  });

  it("keeps coordinator MCP discovery and execution in sync with the prompt tool list", () => {
    const manifest = mediaManifest({
      coordinator: {
        id: "lead",
        source: "host",
        tools: { allow: ["sessions_spawn", "mcp__example-tools__lookup"], deny: ["tool_describe"] },
      },
      ephemerals: [{ id: "review", owner: "lead", purpose: "Review", tools: { allow: ["read"] } }],
    });
    const coordinator = { ...manifest.coordinator, tier: "coordinator" as const };
    const allow = resolveDirectorToolsAllow(manifest, coordinator);
    expect(allow).toEqual(expect.arrayContaining(["mcp__example-tools__lookup", "example-tools__lookup", "tool_search"]));
    expect(allow).not.toContain("tool_describe");
    expect(evaluateDirectorToolCall(manifest, coordinator, "tool_search")).toEqual({ allowed: true });
    expect(evaluateDirectorToolCall(manifest, coordinator, "tool_describe").allowed).toBe(false);
    expect(evaluateDirectorToolCall(manifest, coordinator, "dispatch_action", { id: "example-tools__lookup" })).toEqual({ allowed: true });
  });

  it("narrows spawned lanes via before_prompt_build and enforces dispatch_action", () => {
    const manifest = mediaManifest();
    const compose = manifest.ephemerals[0]!;
    const composeAllow = resolveLaneToolsAllow(compose)!;
    expect(composeAllow).toContain("music_generate");
    expect(composeAllow).toContain("example-tools__*");
    expect(composeAllow).toContain("tool_search");
    expect(composeAllow).toContain("dispatch_action");
    expect(composeAllow).not.toContain("video_generate");
    expect(composeAllow).not.toContain("squad_roster");
    expect(composeAllow).not.toContain("workboard_complete");

    expect(evaluateLaneToolCall(compose, "dispatch_action", { id: "example-tools__graph_plan" })).toEqual({ allowed: true });
    expect(evaluateLaneToolCall(compose, "dispatch_action", { id: "video_generate" }).allowed).toBe(false);
    expect(evaluateLaneToolCall(compose, "dispatch_action", {}).allowed).toBe(false);

    const visual = manifest.ephemerals[1]!;
    const visualAllow = resolveLaneToolsAllow(visual)!;
    expect(visualAllow).toContain("video_generate");
    expect(visualAllow).not.toContain("tool_search");
    expect(visualAllow).not.toContain("dispatch_action");

    const registry = createLaneSessionRegistry();
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const api = {
      on: (name: string, fn: (...args: unknown[]) => unknown) => {
        handlers.set(name, fn);
      },
    } as unknown as OpenClawPluginApi;
    registerLaneRuntimeEnforcement(api, {
      registry,
      squadForId: (id) => (id === manifest.id ? manifest : undefined),
      listManifests: () => [manifest],
    });

    const beforePromptBuild = handlers.get("before_prompt_build")!;
    const onSpawned = handlers.get("subagent_spawned")!;
    const requesterSessionKey = "agent:arranger:main";
    const childSessionKey = "agent:arranger:subagent:lane-prompt-1";
    const dirResult = beforePromptBuild({}, { agentId: "arranger", sessionKey: requesterSessionKey }) as { toolsAllow?: string[] };
    expect(dirResult.toolsAllow).toBeDefined();
    expect(dirResult.toolsAllow).not.toContain("example-tools__*");
    expect(dirResult.toolsAllow).not.toContain("music_generate");
    // Plain child of scoped member inherits member's declared toolsAllow (never { toolsAllow: [] } and never lane-only tools).
    expect(beforePromptBuild({}, { agentId: "arranger", sessionKey: childSessionKey })).toEqual(dirResult);
    // Plain child of open coordinator (no tools.allow) stays completely unblocked (returns undefined).
    expect(beforePromptBuild({}, { agentId: "lead", sessionKey: "agent:lead:subagent:plain-1" })).toBeUndefined();

    registry.recordPendingSpawn({ requesterSessionKey, targetAgentId: "arranger", squadId: manifest.id, profileId: "music-compose", label: "music-compose" });
    onSpawned({ childSessionKey, agentId: "arranger", label: "music-compose" }, { requesterSessionKey });
    const laneResult = beforePromptBuild({}, { agentId: "arranger", sessionKey: childSessionKey }) as { toolsAllow?: string[] };
    expect(laneResult.toolsAllow).toEqual(composeAllow);

    // Mismatched agentId on active lane fails closed to an empty allowlist.
    const mismatchResult = beforePromptBuild({}, { agentId: "illustrator", sessionKey: childSessionKey }) as { toolsAllow?: string[] };
    expect(mismatchResult).toEqual({ toolsAllow: [] });
  });

  it("allows Code Mode control tools on scoped members and lanes while keeping plain subagents unblocked", () => {
    const manifest = mediaManifest({
      ephemerals: [
        {
          id: "music-compose",
          purpose: "Composition and arrangement",
          owner: "arranger",
          model: "anthropic/claude-sonnet-5-5",
          tools: { allow: ["read", "write", "edit", "music_generate", "example-tools__*", "exec", "process"], deny: ["video_generate"] },
        },
        {
          id: "visual-render",
          purpose: "Render video without shell exec",
          owner: "illustrator",
          model: "google/gemini-4-hydrogen",
          tools: { allow: ["read", "video_generate"] },
        },
      ],
    });
    const arranger = { ...manifest.specialists[0]!, tier: "specialist" as const };
    const directorAllow = resolveDirectorToolsAllow(manifest, arranger)!;
    expect(directorAllow).not.toContain("exec");

    const registry = createLaneSessionRegistry();
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const api = {
      on: (name: string, fn: (...args: unknown[]) => unknown) => {
        handlers.set(name, fn);
      },
    } as unknown as OpenClawPluginApi;
    registerLaneRuntimeEnforcement(api, {
      registry,
      squadForId: (id) => (id === manifest.id ? manifest : undefined),
      listManifests: () => [manifest],
    });

    const beforeTool = handlers.get("before_tool_call")!;
    const onSpawned = handlers.get("subagent_spawned")!;
    const codeModeExec = {
      toolName: "exec",
      toolKind: "code_mode_exec",
      toolInputKind: "javascript",
      params: { code: "return await squad_roster({})", command: "return await squad_roster({})" },
    };
    const codeModeWait = { toolName: "wait", params: { runId: "r1" } };
    const shellExec = { toolName: "exec", params: { command: "ls" } };

    // Scoped member can run Code Mode JS cells and wait, while unlisted shell exec / MCP / tool_search remain blocked.
    const dirCtx = { agentId: "arranger", sessionKey: "agent:arranger:main" };
    expect(beforeTool(codeModeExec, dirCtx)).toBeUndefined();
    expect(beforeTool(codeModeWait, dirCtx)).toBeUndefined();
    expect(beforeTool(shellExec, dirCtx)).toMatchObject({ block: true });
    expect(beforeTool({ toolName: "example-tools__graph_plan", params: {} }, dirCtx)).toMatchObject({ block: true });
    expect(beforeTool({ toolName: "tool_search", params: { query: "ableton" } }, dirCtx)).toMatchObject({ block: true });

    // Plain child of open member (lead) stays unblocked; plain child of scoped member (arranger) enforces arranger's allowlist.
    const openPlainChild = { agentId: "lead", sessionKey: "agent:lead:subagent:plain-open" };
    expect(beforeTool(shellExec, openPlainChild)).toBeUndefined();
    expect(beforeTool({ toolName: "example-tools__graph_plan", params: {} }, openPlainChild)).toBeUndefined();
    const scopedPlainChild = { agentId: "arranger", sessionKey: "agent:arranger:subagent:plain-scoped" };
    expect(beforeTool(codeModeExec, scopedPlainChild)).toBeUndefined();
    expect(beforeTool(shellExec, scopedPlainChild)).toMatchObject({ block: true });
    expect(beforeTool({ toolName: "example-tools__graph_plan", params: {} }, scopedPlainChild)).toMatchObject({ block: true });

    // Active verified lane whose allowlist omits shell exec can run Code Mode exec/wait, while shell exec stays blocked.
    const visualReq = "agent:illustrator:main";
    const visualChild = "agent:illustrator:subagent:visual-1";
    registry.recordPendingSpawn({ requesterSessionKey: visualReq, targetAgentId: "illustrator", squadId: manifest.id, profileId: "visual-render", label: "visual-render" });
    onSpawned({ childSessionKey: visualChild, agentId: "illustrator", label: "visual-render" }, { requesterSessionKey: visualReq });
    const laneCtx = { agentId: "illustrator", sessionKey: visualChild };
    expect(beforeTool(codeModeExec, laneCtx)).toBeUndefined();
    expect(beforeTool(codeModeWait, laneCtx)).toBeUndefined();
    expect(beforeTool(shellExec, laneCtx)).toMatchObject({ block: true });
    expect(beforeTool({ toolName: "video_generate", params: {} }, laneCtx)).toBeUndefined();
    expect(beforeTool({ toolName: "music_generate", params: {} }, laneCtx)).toMatchObject({ block: true });
  });
});
