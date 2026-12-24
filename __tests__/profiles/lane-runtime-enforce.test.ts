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
} from "../../src/profiles/ephemeral/lane-runtime-enforce.js";
import { decideSpawn } from "../../src/profiles/ephemeral/ephemeral-spawn-hook.js";
import { isOverbroadDirectorAllowlist } from "../../src/profiles/director-profiles.js";
import { renderMemberNote } from "../../src/profiles/member/member-note.js";
import { renderMemberSkill } from "../../src/profiles/member/member-skill.js";
import { syncSquadMemberDocs } from "../../src/profiles/member/member-sync.js";
import { resolveSquadPolicy } from "../../src/squad/lifecycle/squad-provisioning.js";
import { runSquadDoctor } from "../../src/squad/health/squad-doctor.js";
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
    coordinator: { id: "machine", role: "media lead", source: "host" },
    specialists: [
      {
        id: "pac",
        role: "music director",
        domain: "music",
        source: "agent",
        model: "google/gemini-4-neon",
        tools: { allow: ["read", "write", "edit", "memory_search", "memory_get", "sessions_spawn", "sessions_list", "sessions_history"] },
      },
      {
        id: "butcher",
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
        owner: "pac",
        model: "anthropic/claude-sonnet-5-5",
        tools: { allow: ["read", "write", "edit", "music_generate", "cavi-producer__*", "exec", "process"], deny: ["video_generate"] },
        skills: ["pac"],
        persona: "Stay in the requested genre and tempo.",
      },
      {
        id: "visual-generate",
        purpose: "Generate real video clips",
        domain: "visuals",
        owner: "butcher",
        model: "google/gemini-4-hydrogen",
        tools: { allow: ["read", "write", "edit", "image_generate", "video_generate", "view_image"] },
        skills: ["butcher"],
      },
    ],
    sandbox: { enabled: false },
    ...overrides,
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

describe("runtime-enforced profile isolation model", () => {
  it("keeps ordinary tool/skill/persona profiles runtime-enforced with zero backing agents", () => {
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
          owner: "pac",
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
          owner: "pac",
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
    expect(matchesToolPattern("cavi-producer__graph_plan", "cavi-producer__*")).toBe(true);
    expect(matchesToolPattern("CAVI-PRODUCER__RENDER", "cavi-producer__*")).toBe(true);
    expect(matchesToolPattern("video_generate", "cavi-producer__*")).toBe(false);
    expect(matchesToolPattern("read", "read")).toBe(true);
  });

  it("blocks specialist directors from MCPs, tool search/describe/call, and lane execution tools", () => {
    const manifest = mediaManifest();
    const pac = { ...manifest.specialists[0]!, tier: "specialist" as const };
    expect(evaluateDirectorToolCall(manifest, pac, "cavi-producer__graph_plan").allowed).toBe(false);
    expect(evaluateDirectorToolCall(manifest, pac, "tool_search").allowed).toBe(false);
    expect(evaluateDirectorToolCall(manifest, pac, "tool_describe").allowed).toBe(false);
    expect(evaluateDirectorToolCall(manifest, pac, "tool_call").allowed).toBe(false);
    expect(evaluateDirectorToolCall(manifest, pac, "music_generate").allowed).toBe(false);
    expect(evaluateDirectorToolCall(manifest, pac, "exec").allowed).toBe(false);
    expect(evaluateDirectorToolCall(manifest, pac, "video_generate").allowed).toBe(false);

    for (const allowedTool of ["read", "write", "edit", "view_image", "sessions_spawn", "squad_roster", "workboard_complete"]) {
      expect(evaluateDirectorToolCall(manifest, pac, allowedTool), allowedTool).toEqual({ allowed: true });
    }
  });

  it("enforces allow/deny on spawned lanes including proxied tool_call invocations", () => {
    const manifest = mediaManifest();
    const compose = manifest.ephemerals[0]!;
    expect(evaluateLaneToolCall(compose, "music_generate")).toEqual({ allowed: true });
    expect(evaluateLaneToolCall(compose, "cavi-producer__graph_plan")).toEqual({ allowed: true });
    expect(evaluateLaneToolCall(compose, "tool_search")).toEqual({ allowed: true });
    expect(evaluateLaneToolCall(compose, "tool_call", { id: "cavi-producer__graph_plan" })).toEqual({ allowed: true });
    expect(evaluateLaneToolCall(compose, "video_generate").allowed).toBe(false);
    expect(evaluateLaneToolCall(compose, "tool_call", { id: "video_generate" }).allowed).toBe(false);
    expect(evaluateLaneToolCall(compose, "tool_call", {}).allowed).toBe(false);

    const visual = manifest.ephemerals[1]!;
    expect(evaluateLaneToolCall(visual, "tool_search").allowed).toBe(false);
    expect(evaluateLaneToolCall(visual, "video_generate")).toEqual({ allowed: true });
  });

  it("binds spawned sessions through hooks and releases them on subagent_ended", () => {
    const manifest = mediaManifest();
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
      squadForMember: (id) => (["machine", "pac", "butcher"].includes(id) ? manifest : undefined),
    });

    const beforeTool = handlers.get("before_tool_call")!;
    const onSpawned = handlers.get("subagent_spawned")!;
    const onEnded = handlers.get("subagent_ended")!;

    // Director main session is blocked from MCPs and execution tools.
    expect(beforeTool({ toolName: "cavi-producer__graph_plan", params: {} }, { agentId: "pac", sessionKey: "agent:pac:main" })).toMatchObject({ block: true });

    // Spawned lane is bound and permitted its own tools, blocked from others.
    registry.recordPendingSpawn({ requesterAgentId: "pac", squadId: "media", profileId: "music-compose", label: "music-compose" });
    onSpawned({ childSessionKey: "agent:pac:subagent:lane-1", agentId: "pac", label: "music-compose" });
    expect(beforeTool({ toolName: "cavi-producer__graph_plan", params: {} }, { agentId: "pac", sessionKey: "agent:pac:subagent:lane-1" })).toBeUndefined();
    expect(beforeTool({ toolName: "tool_call", params: { id: "video_generate" } }, { agentId: "pac", sessionKey: "agent:pac:subagent:lane-1" })).toMatchObject({ block: true });

    // After subagent_ended, the session is released.
    onEnded({ targetSessionKey: "agent:pac:subagent:lane-1" });
    expect(registry.getActiveLane("agent:pac:subagent:lane-1")).toBeUndefined();
  });

  it("injects persona, skills, and enforced tool bounds into decideSpawn even without backing agents", () => {
    const manifest = mediaManifest();
    const res = decideSpawn(manifest, { label: "eph:music-compose", task: "Compose a 90bpm groove" }, "pac");
    expect(res.kind).toBe("apply");
    if (res.kind !== "apply") return;
    expect(String(res.params.task)).toContain("Stay in the requested genre and tempo.");
    expect(String(res.params.task)).toContain("Required skills: pac.");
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
    expect(policy.patch.agents.entries.pac?.subagents?.delegationMode).toBe("prefer");
    expect(policy.patch.agents.entries.pac?.tools.allow).toContain("cavi-producer__*");

    const backedManifest = mediaManifest({
      ephemerals: [
        {
          id: "backed-lane",
          purpose: "Backed",
          owner: "pac",
          isolation: "backing",
          model: "openai/gpt-6.1-terra",
          tools: { allow: ["read", "exec"] },
        },
      ],
    });
    const backedAction = memberPolicyAction(backedManifest, { ...backedManifest.specialists[0]!, tier: "specialist" });
    const patch = buildMemberConfigPatch([backedAction], { backings: listEphemeralBackings(backedManifest) });
    expect(patch.agents.entries.pac?.subagents).toEqual({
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
    const pac = { ...manifest.specialists[0]!, tier: "specialist" as const };
    const skill = renderMemberSkill(manifest, pac);
    expect(skill).toContain("## As domain director");
    expect(skill).toContain('sessions_spawn(label="eph:<id>")');
    expect(skill).toContain("model: anthropic/claude-sonnet-5-5");

    const note = renderMemberNote(manifest, pac)["AGENTS.md"];
    expect(note).toContain("Director delegation rule:");
    expect(note).toContain("do NOT have access to MCPs");

    const directorCtx = squadContextFor({ squadForMember: () => manifest, readHostConfig: () => ({}) }, "pac")!;
    expect(directorCtx.length).toBeGreaterThan(SQUAD_CONTEXT_MAX_CHARS > 0 ? 10 : 0);
    expect(directorCtx.length).toBeLessThanOrEqual(SQUAD_DIRECTOR_CONTEXT_MAX_CHARS);
    expect(directorCtx).toContain("Director rule:");
    expect(directorCtx).toContain("`music-compose` [anthropic/claude-sonnet-5-5]");

    const laneCtx = squadContextFor(
      {
        squadForMember: () => manifest,
        squadForId: () => manifest,
        activeLaneForSession: () => ({ squadId: "media", profileId: "music-compose" }),
        readHostConfig: () => ({}),
      },
      "pac",
      false,
      "agent:pac:subagent:lane-1",
    )!;
    expect(laneCtx).toContain("## Squad lane context");
    expect(laneCtx).toContain("Skills (read each SKILL.md before executing): pac.");
    expect(laneCtx).toContain("Stay in the requested genre and tempo.");
  });

  it("flags overbroad directors, missing domain lanes, and missing ephemeral models in doctor", () => {
    const manifest = mediaManifest({
      specialists: [
        {
          id: "pac",
          role: "music director",
          domain: "music",
          source: "agent",
          model: "google/gemini-4-neon",
          tools: { allow: ["read", "cavi-producer__*", "music_generate", "exec"] },
        },
        {
          id: "butcher",
          role: "visual director",
          domain: "visuals",
          source: "agent",
          model: "google/gemini-4-neon",
          tools: { allow: ["read", "sessions_spawn"] },
        },
      ],
      ephemerals: [
        {
          id: "music-sound-design",
          purpose: "Sound design",
          domain: "music",
          skills: ["pac"],
        },
      ],
    });
    expect(isOverbroadDirectorAllowlist(manifest, manifest.specialists[0]!)).toBe(true);
    const findings = runSquadDoctor(manifest).findings;
    expect(findings.some((f) => f.code === "broad-lead-tools" && f.path.includes("specialists.0"))).toBe(true);
    expect(findings.some((f) => f.code === "director-missing-lanes" && f.path === "specialists.1")).toBe(true);
    expect(findings.some((f) => f.code === "ephemeral-missing-model" && f.path === "ephemerals.0.model")).toBe(true);
    expect(findings.some((f) => f.code === "ephemeral-unenforced")).toBe(false);
  });

  it("syncs SKILL.md and AGENTS.md squad sections via syncSquadMemberDocs", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-sync-"));
    try {
      await fs.writeFile(path.join(dir, "AGENTS.md"), "# Pac\n", "utf8");
      await fs.writeFile(path.join(dir, "IDENTITY.md"), "- **Name:** Pac\n", "utf8");
      const manifest = mediaManifest({
        specialists: [
          {
            id: "pac",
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
            owner: "pac",
            model: "anthropic/claude-sonnet-5-5",
            tools: { allow: ["read", "write", "edit", "music_generate"] },
            skills: ["pac"],
          },
        ],
      });
      const outcomes = await syncSquadMemberDocs(manifest, () => ({ agents: { entries: { pac: { workspace: dir } } } }));
      expect(outcomes).toEqual([{ id: "pac", skillState: "created", notesChanged: true, notesSettled: true }]);
      expect(await fs.readFile(path.join(dir, "skills/clawsquads-member/SKILL.md"), "utf8")).toContain("## As domain director");
      expect(await fs.readFile(path.join(dir, "AGENTS.md"), "utf8")).toContain("Director delegation rule:");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
