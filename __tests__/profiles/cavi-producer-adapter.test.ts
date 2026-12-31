import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readSquadManifest } from "../../src/manifest/squad-manifest-file.js";
import {
  caviProducerProfileAdapter,
  exportProfileViaAdapter,
  importProfileViaAdapter,
} from "../../src/profiles/adapters/index.js";
import { splitAllowlistToProviders } from "../../src/profiles/profile-bundle.js";
import { findSkillToolDrift } from "../../src/profiles/profile-skills.js";
import { cliHarness } from "../helpers/cli-harness.js";
import { roots, tempRoot, writeManifest } from "../helpers/cli-fixtures.js";

afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});

const DRUMS_SPECIALIST = {
  version: 1,
  id: "drums",
  brief: "Program drum kit patterns and variations.",
  skills: ["specialists/drums/SKILL.md"],
  tools: ["get_live_state", "list_tracks", "plan_drum_pattern", "create_drum_pattern_clip"],
};

const SAMPLE_SCOUT_SPECIALIST = {
  version: 1,
  id: "sample-scout",
  brief: "Find Splice sounds and inspect local roots.",
  skills: ["specialists/sample-scout/SKILL.md"],
  tools: ["get_live_state", "list_local_splice_roots"],
  servers: { splice: ["describe_a_sound"] },
};

describe("cavi-producer profile adapter", () => {
  it("auto-detects and round-trips cavi-producer specialists with optional extra servers", () => {
    const drums = importProfileViaAdapter(DRUMS_SPECIALIST, "auto");
    expect(drums.ok).toBe(true);
    if (!drums.ok) return;
    expect(drums.adapterId).toBe("cavi-producer");
    expect(drums.profile.providers).toEqual({
      ableton: ["get_live_state", "list_tracks", "plan_drum_pattern", "create_drum_pattern_clip"],
    });
    expect(drums.profile.skills).toEqual(["specialists/drums/SKILL.md"]);

    const exportedDrums = exportProfileViaAdapter(drums.profile, "cavi-producer");
    expect(exportedDrums.ok).toBe(true);
    if (!exportedDrums.ok) return;
    expect(exportedDrums.output).toEqual({
      ...DRUMS_SPECIALIST,
      tools: [...DRUMS_SPECIALIST.tools].sort(),
    });

    const scout = importProfileViaAdapter(SAMPLE_SCOUT_SPECIALIST, "auto");
    expect(scout.ok).toBe(true);
    if (!scout.ok) return;
    expect(scout.adapterId).toBe("cavi-producer");
    expect(scout.profile.providers).toEqual({
      ableton: ["get_live_state", "list_local_splice_roots"],
      splice: ["describe_a_sound"],
    });

    const exportedScout = exportProfileViaAdapter(scout.profile, "cavi-producer");
    expect(exportedScout.ok).toBe(true);
    if (!exportedScout.ok) return;
    expect(exportedScout.output).toEqual(SAMPLE_SCOUT_SPECIALIST);
  });

  it("rejects >33 tools, duplicate tools, overlapping server tools, and invalid ids", () => {
    const tooMany = Array.from({ length: 34 }, (_, i) => `tool_${i + 1}`);
    expect(caviProducerProfileAdapter.fromExternal({ ...DRUMS_SPECIALIST, tools: tooMany }).ok).toBe(false);

    const overflowWithServer = {
      ...DRUMS_SPECIALIST,
      tools: Array.from({ length: 32 }, (_, i) => `tool_${i + 1}`),
      servers: { splice: ["extra_one", "extra_two"] },
    };
    expect(caviProducerProfileAdapter.fromExternal(overflowWithServer).ok).toBe(false);

    expect(
      caviProducerProfileAdapter.fromExternal({
        ...DRUMS_SPECIALIST,
        tools: ["get_live_state", "get_live_state"],
      }).ok,
    ).toBe(false);

    expect(
      caviProducerProfileAdapter.fromExternal({
        ...SAMPLE_SCOUT_SPECIALIST,
        servers: { splice: ["get_live_state"] },
      }).ok,
    ).toBe(false);

    expect(caviProducerProfileAdapter.fromExternal({ ...DRUMS_SPECIALIST, id: "Bad_ID" }).ok).toBe(false);
  });

  it("keeps both tool lists when the optional servers map includes the primary provider", () => {
    const input = { ...DRUMS_SPECIALIST, servers: { ableton: ["inspect_clip"] } };
    expect(importProfileViaAdapter(input, "auto")).toMatchObject({
      ok: true,
      profile: { providers: { ableton: [...DRUMS_SPECIALIST.tools, "inspect_clip"] } },
    });
  });

  it("rejects export when the target format cannot import the resulting tool list", () => {
    expect(() => exportProfileViaAdapter(
      { version: 1, id: "example", providers: { "example-tools": ["lookup"] } },
      "cavi-producer",
    )).toThrow("non-empty tools array");
  });

  it("rejects export when the target format would drop a tool denial", () => {
    expect(() => exportProfileViaAdapter({
      version: 1,
      id: "example",
      providers: { ableton: ["lookup", "preview"] },
      tools: { deny: ["mcp__ableton__preview"] },
    }, "cavi-producer")).toThrow("tool denials that cavi-producer format cannot represent");
  });

  it("rejects export when the profile carries host tools that cavi-producer cannot represent", () => {
    expect(() => exportProfileViaAdapter({
      version: 1,
      id: "example",
      providers: { ableton: ["lookup"] },
      tools: { allow: ["mcp__ableton__lookup", "read"] },
    }, "cavi-producer")).toThrow("host tools that cavi-producer format cannot represent");
  });
});

describe("dual MCP naming and capability-v1 pipeline interop", () => {
  it("splits both mcp__<server>__<tool> and <server>__<tool> into providers", () => {
    expect(
      splitAllowlistToProviders([
        "mcp__ableton__list_tracks",
        "cavi-producer__graph_plan",
        "splice__describe_a_sound",
        "mcp__example-tools__group__lookup",
        "read",
      ]),
    ).toEqual({
      providers: {
        ableton: { list_tracks: {} },
        "cavi-producer": { graph_plan: {} },
        splice: { describe_a_sound: {} },
        "example-tools": { group__lookup: {} },
      },
      hostTools: ["read"],
    });
  });

  it("imports capability-v1 profiles from cartoon/meme/data pipelines cleanly", () => {
    const memeMaker = {
      version: 1,
      id: "meme-maker",
      providers: {
        "meme-core": {
          pipeline_doctor: {},
          library_search: {},
          meme_production: {},
          workflow_status: {},
        },
      },
      skills: ["skills/meme/SKILL.md"],
    };
    const res = importProfileViaAdapter(memeMaker, "auto");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.adapterId).toBe("capability-v1");
    expect(res.profile.servers).toEqual({
      "meme-core": ["pipeline_doctor", "library_search", "meme_production", "workflow_status"],
    });
  });
});

describe("findSkillToolDrift", () => {
  it("reports backticked snake_case tools absent from allowedTools and accepts prefixed/wildcard coverage", () => {
    const skill = [
      "---",
      "name: drums",
      "description: Program drums",
      "---",
      "Start with `get_live_state`, then call `plan_drum_pattern` and `describe_a_sound`.",
      "Do not call `export_audio_mix` or `delete_track`.",
    ].join("\n");

    expect(
      findSkillToolDrift(skill, [
        "mcp__ableton__get_live_state",
        "ableton__plan_drum_pattern",
        "splice__describe_a_sound",
        "other__*",
      ]),
    ).toEqual(["delete_track", "export_audio_mix"]);

    expect(
      findSkillToolDrift(skill, [
        "get_live_state",
        "plan_drum_pattern",
        "describe_a_sound",
        "export_audio_mix",
        "delete_track",
      ]),
    ).toEqual([]);
  });

  it("reports qualified references and matches both MCP name forms", () => {
    expect(findSkillToolDrift(
      "Use `mcp__example-tools__lookup` and `example-tools__preview` before `example-tools__publish`.",
      ["example-tools__lookup", "mcp__example-tools__preview"],
    )).toEqual(["example-tools__publish"]);
  });
});

describe("profile import --dir bulk import", () => {
  it("imports a mixed directory of cavi-producer and capability-v1 profiles without modifying member workspace docs", async () => {
    const root = await tempRoot();
    const profileDir = path.join(root, "profiles");
    const novaWorkspace = path.join(root, "private/nova");
    await fs.mkdir(profileDir, { recursive: true });
    await fs.mkdir(novaWorkspace, { recursive: true });
    await fs.writeFile(path.join(novaWorkspace, "AGENTS.md"), "# Nova\n", "utf8");
    await fs.writeFile(path.join(novaWorkspace, "IDENTITY.md"), "- **Name:** Nova\n", "utf8");

    await fs.writeFile(path.join(profileDir, "drums.json"), JSON.stringify(DRUMS_SPECIALIST));
    await fs.writeFile(path.join(profileDir, "sample-scout.json"), JSON.stringify(SAMPLE_SCOUT_SPECIALIST));
    await fs.writeFile(
      path.join(profileDir, "meme-maker.json"),
      JSON.stringify({
        version: 1,
        id: "meme-maker",
        brief: "Render reviewed memes",
        providers: { "meme-core": { meme_render: {}, workflow_status: {} } },
        skills: ["skills/meme/SKILL.md"],
      }),
    );

    const manifest = await writeManifest(root, {
      specialists: [
        {
          id: "nova",
          role: "music director",
          domain: "music",
          source: "host",
          model: "google/gemini-4-neon",
          tools: { allow: ["read", "sessions_spawn"] },
        },
      ],
      ephemerals: [],
    });

    const stdout: string[] = [];
    const cli = cliHarness(
      {
        writeJson: (value) => stdout.push(JSON.stringify(value, null, 2)),
        runClawCommand: async () => ({ code: 1, stdout: "", stderr: "stub" }),
      },
      {},
      { agents: { entries: { nova: { workspace: novaWorkspace } } } },
    );
    await cli.run("clawsquads profile import", {
      dir: profileDir,
      manifest,
      tier: "ephemeral",
      owner: "nova",
      domain: "music",
      model: "google/gemini-4-hydrogen",
      write: true,
      json: true,
    });

    const payload = JSON.parse(stdout.at(-1)!) as { ok: boolean; imported: string[]; count: number; wrote: boolean };
    expect(payload).toMatchObject({
      ok: true,
      imported: ["drums", "meme-maker", "sample-scout"],
      count: 3,
      wrote: true,
    });

    const updated = await readSquadManifest(manifest);
    expect(updated.ephemerals.map((e) => e.id).sort()).toEqual(["drums", "meme-maker", "sample-scout"]);
    for (const eph of updated.ephemerals) {
      expect(eph.owner).toBe("nova");
      expect(eph.domain).toBe("music");
      expect(eph.model).toBe("google/gemini-4-hydrogen");
    }
    const scout = updated.ephemerals.find((e) => e.id === "sample-scout")!;
    expect(scout.tools?.allow).toEqual([
      "mcp__ableton__get_live_state",
      "mcp__ableton__list_local_splice_roots",
      "mcp__splice__describe_a_sound",
    ]);

    // Member workspace files stay untouched on profile import (plugin skill + Squad context replace doc sync).
    expect(await fs.readFile(path.join(novaWorkspace, "AGENTS.md"), "utf8")).toBe("# Nova\n");
    expect(await fs.readFile(path.join(novaWorkspace, "IDENTITY.md"), "utf8")).toBe("- **Name:** Nova\n");
    await expect(fs.stat(path.join(novaWorkspace, "skills", "clawsquads-member", "SKILL.md"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});
