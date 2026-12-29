import { describe, expect, it } from "vitest";
import { clusterMcpTools, toProposalEphemerals } from "../../src/profiles/mcp-profiler.js";

function syntheticDawTools(count = 350): string[] {
  const domains = [
    "track", "clip", "device", "mixer", "transport",
    "browser", "scene", "automation", "midi", "audio",
  ];
  const tools: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const domain = domains[i % domains.length]!;
    const idx = Math.floor(i / domains.length) + 1;
    tools.push(`ableton__${domain}_op_${String(idx).padStart(2, "0")}`);
  }
  return tools;
}

describe("clusterMcpTools", () => {
  it("partitions 350 MCP tools into <=20-tool profiles with zero dropped tools and >85% token reduction", () => {
    const tools = syntheticDawTools(350);
    const plan = clusterMcpTools(tools, { maxPerProfile: 20 });

    expect(plan.summary.totalTools).toBe(350);
    expect(plan.summary.maxToolsPerProfile).toBeLessThanOrEqual(20);
    expect(plan.summary.profileCount).toBeGreaterThanOrEqual(18);
    expect(plan.summary.reductionPct).toBeGreaterThan(85);
    expect(plan.summary.estimatedTokensSavedPerTurn).toBe(
      plan.summary.baselineTokensPerTurn - plan.summary.peakProfileTokensPerTurn,
    );

    const seen = new Set<string>();
    const ids = new Set<string>();
    for (const profile of plan.profiles) {
      expect(profile.toolCount).toBeGreaterThanOrEqual(1);
      expect(profile.toolCount).toBeLessThanOrEqual(20);
      expect(profile.id).toMatch(/^[a-z0-9][a-z0-9-]{0,47}$/);
      expect(ids.has(profile.id)).toBe(false);
      ids.add(profile.id);
      for (const t of profile.tools) seen.add(t);
    }
    expect(seen.size).toBe(350);
  });

  it("keeps exact tool grants for namespaced catalogs", () => {
    const tools = [
      "unreal__actor_spawn",
      "unreal__actor_delete",
      "unreal__actor_move",
      "unreal__material_create",
      "unreal__material_assign",
      "unreal__material_delete",
    ];
    const plan = clusterMcpTools(tools.map((name) => "mcp__" + name), { maxPerProfile: 10 });
    const actor = plan.profiles.find((p) => p.domain === "actor")!;
    expect(actor.server).toBe("unreal");
    expect(actor.allowPatterns).toEqual(["mcp__unreal__actor_delete", "mcp__unreal__actor_move", "mcp__unreal__actor_spawn"]);
  });

  it("is deterministic and converts cleanly to squad_propose ephemerals", () => {
    const tools = ["godot__scene_open", "godot__scene_save", "godot__scene_export", "godot__node_add", "godot__node_remove"];
    const a = clusterMcpTools([...tools].reverse(), { maxPerProfile: 4 });
    const b = clusterMcpTools(tools, { maxPerProfile: 4 });
    expect(a).toEqual(b);

    const ephemerals = toProposalEphemerals(a.profiles, { model: "mlx/qwen", modelWhy: "fast local tool calling" });
    expect(ephemerals.length).toBe(a.profiles.length);
    expect(ephemerals[0]).toMatchObject({
      model: "mlx/qwen",
      modelWhy: "fast local tool calling",
      tools: { allow: expect.any(Array) },
    });
  });

  it("returns an empty summary for empty input", () => {
    expect(clusterMcpTools([])).toEqual({
      profiles: [],
      summary: {
        totalTools: 0,
        profileCount: 0,
        maxToolsPerProfile: 0,
        baselineTokensPerTurn: 0,
        peakProfileTokensPerTurn: 0,
        estimatedTokensSavedPerTurn: 0,
        reductionPct: 0,
      },
    });
  });

  it("clusters verb-first DAW tools by domain noun and avoids redundant server names", () => {
    const tools = [
      "mcp__ableton__plan_drum_pattern",
      "mcp__ableton__create_drum_pattern_clip",
      "mcp__ableton__apply_drum_variation",
      "mcp__ableton__set_drum_pad_state",
      "mcp__ableton__get_drum_rack_state",
      "mcp__ableton__list_tracks",
      "mcp__ableton__set_track_volume",
      "mcp__ableton__get_track_routing",
      "mcp__ableton__create_track_group",
      "mcp__ableton__rename_track_name",
      "mcp__ableton__get_live_state",
      "mcp__ableton__create_midi_clip",
      "mcp__ableton__get_midi_clip_notes",
      "mcp__ableton__apply_midi_chord_inversion",
      "mcp__ableton__correct_midi_clip_to_scale",
      "mcp__ableton__analyze_midi_clip_chords",
      "mcp__ableton__create_scene",
      "mcp__ableton__launch_scene",
      "mcp__ableton__duplicate_scene",
      "mcp__ableton__delete_scene",
      "mcp__ableton__get_device_hierarchy",
      "mcp__ableton__list_devices",
      "mcp__ableton__bypass_device",
      "mcp__ableton__set_device_param",
      "mcp__ableton__get_clip_timing",
      "mcp__ableton__crop_audio_clip",
      "mcp__ableton__duplicate_clip",
      "mcp__ableton__delete_clip",
      "mcp__premiere__premiere_export",
      "mcp__premiere__premiere_status",
      "mcp__after-effects__ae_render_queue",
      "mcp__after-effects__ae_status",
    ];
    const plan = clusterMcpTools(tools, { maxPerProfile: 20 });
    const drum = plan.profiles.find((p) => p.server === "ableton" && p.domain === "drum");
    expect(drum?.toolCount).toBe(5);
    const track = plan.profiles.find((p) => p.server === "ableton" && p.domain === "track");
    expect(track?.toolCount).toBe(5);
    expect(plan.profiles.some((p) => ["get", "set", "list", "plan", "apply", "create"].includes(p.domain))).toBe(false);
    expect(plan.profiles.find((p) => p.server === "premiere")?.id).toBe("premiere");
    expect(plan.profiles.find((p) => p.server === "after-effects")?.id).toBe("after-effects");
  });

  it("compacts raw buckets down to maxProfiles without exceeding maxPerProfile or dropping tools", () => {
    const tools: string[] = [];
    for (let s = 1; s <= 10; s += 1) {
      for (let t = 1; t <= 8; t += 1) {
        tools.push(`mcp__srv${s}__item_${t}`);
      }
    }
    const plan = clusterMcpTools(tools, { maxPerProfile: 20, maxProfiles: 5 });
    expect(plan.summary.totalTools).toBe(80);
    expect(plan.summary.profileCount).toBeLessThanOrEqual(5);
    expect(plan.summary.maxToolsPerProfile).toBeLessThanOrEqual(20);
    const covered = new Set(plan.profiles.flatMap((p) => p.tools));
    expect(covered.size).toBe(80);
  });

  it("splits a domain bucket when whole buckets cannot fit the requested cap", () => {
    const tools = ["audio", "video", "caption"].flatMap((server) =>
      Array.from({ length: 6 }, (_, i) => `mcp__${server}__asset_${i}`),
    );
    const limits = { maxPerProfile: 10, maxProfiles: 2 };
    const plan = clusterMcpTools(tools, limits);
    expect(plan.profiles.map((profile) => profile.toolCount)).toEqual([10, 8]);
    expect(plan.profiles.flatMap((profile) => profile.allowPatterns).sort()).toEqual([...tools].sort());
    expect(clusterMcpTools([...tools].reverse(), limits)).toEqual(plan);
    expect(() => clusterMcpTools(tools, { ...limits, maxProfiles: 1 })).toThrow("18 tools require at least 2 profiles");
  });

  it("preserves server cohesion when compacting a 2-server catalog under maxProfiles", () => {
    const tools = [
      ...["alpha", "beta", "gamma"].flatMap((domain) =>
        Array.from({ length: 3 }, (_, i) => `mcp__servera__${domain}_${i}`),
      ),
      ...["delta", "epsilon", "zeta"].flatMap((domain) =>
        Array.from({ length: 3 }, (_, i) => `mcp__serverb__${domain}_${i}`),
      ),
    ];
    const plan = clusterMcpTools(tools, { maxPerProfile: 10, maxProfiles: 2 });
    expect(plan.profiles).toHaveLength(2);
    expect(plan.profiles.map((p) => p.server).sort()).toEqual(["servera", "serverb"]);
    expect(plan.profiles.every((p) => p.toolCount === 9)).toBe(true);
  });
});
