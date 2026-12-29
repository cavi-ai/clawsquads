import { describe, expect, it } from "vitest";
import type { OpenClawPluginApi } from "../../api.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import {
  createLaneSessionRegistry,
  evaluateDirectorToolCall,
  evaluateLaneToolCall,
  registerLaneRuntimeEnforcement,
} from "../../src/profiles/ephemeral/lane-runtime-enforce.js";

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
});
