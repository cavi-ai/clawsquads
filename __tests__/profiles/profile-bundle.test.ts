import { describe, expect, it } from "vitest";
import {
  ephemeralToPortableProfile,
  expandProfileTools,
  exportSquadProfiles,
  parsePortableProfile,
  portableProfileToEphemeral,
  portableProfileToSpecialist,
  splitAllowlistToProviders,
} from "../../src/profiles/profile-bundle.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { exportProfileViaAdapter, importProfileViaAdapter } from "../../src/profiles/adapters/index.js";

describe("profile-bundle", () => {
  it("parses capability-style profiles with providers map, hostTools, model, and skills", () => {
    const parsed = parsePortableProfile({
      version: 1,
      id: "director",
      model: "opus",
      providers: {
        "media-core": { brief_write: {}, assemble: {} },
        editor: { export_video: {} },
      },
      hostTools: ["Read", "Glob"],
      skills: ["skills/direct/SKILL.md"],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(expandProfileTools(parsed.profile)).toEqual({
      allow: [
        "Glob",
        "Read",
        "mcp__editor__export_video",
        "mcp__media-core__assemble",
        "mcp__media-core__brief_write",
      ],
    });

    const eph = portableProfileToEphemeral(parsed.profile);
    expect(eph.id).toBe("director");
    expect(eph.model).toBe("opus");
    expect(eph.skills).toEqual(["skills/direct/SKILL.md"]);
    expect(eph.tools?.allow).toContain("mcp__media-core__brief_write");

    const spec = portableProfileToSpecialist(parsed.profile);
    expect(spec).toMatchObject({ id: "director", role: "director", domain: "director", model: "opus" });
  });

  it("parses specialist-style profiles with flat tools array and servers map", () => {
    const parsed = parsePortableProfile({
      version: 1,
      id: "drums",
      brief: "Program drum kit patterns",
      tools: ["get_state", "create_pattern"],
      servers: { splice: ["search_sounds"] },
      skills: ["specialists/drums/SKILL.md"],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(expandProfileTools(parsed.profile).allow).toEqual([
      "create_pattern",
      "get_state",
      "mcp__splice__search_sounds",
    ]);
  });

  it("round-trips ephemeral -> portable profile -> ephemeral cleanly", () => {
    const source = {
      id: "audio-mixer",
      purpose: "Mix stems and verify loudness",
      model: "anthropic/sonnet-4.6",
      thinking: "medium" as const,
      tools: {
        allow: ["Read", "mcp__daw__list_tracks", "mcp__daw__set_gain"],
        deny: ["exec"],
      },
      skills: ["skills/mixing/SKILL.md"],
      runTimeoutSeconds: 180,
    };
    const exported = ephemeralToPortableProfile(source, { enabled: true, backend: "openshell" });
    expect(exported.providers).toEqual({
      daw: { list_tracks: {}, set_gain: {} },
    });
    expect(exported.hostTools).toEqual(["Read"]);
    expect(exported.sandbox).toEqual({ enabled: true, backend: "openshell" });

    const reparsed = parsePortableProfile(exported);
    expect(reparsed.ok).toBe(true);
    if (!reparsed.ok) return;
    const restored = portableProfileToEphemeral(reparsed.profile);
    expect(restored).toEqual({
      id: source.id,
      purpose: source.purpose,
      model: source.model,
      thinking: source.thinking,
      effort: "medium",
      tools: {
        allow: ["Read", "mcp__daw__list_tracks", "mcp__daw__set_gain"],
        deny: ["exec"],
      },
      skills: source.skills,
      runTimeoutSeconds: source.runTimeoutSeconds,
    });
  });

  it.each(["clawsquads", "capability-v1"])("round-trips an ephemeral name separately from its role in %s", (format) => {
    const source = { id: "scout", identity: { name: "Sky" }, role: "Reviewer", purpose: "Check changes" };
    const exported = exportProfileViaAdapter(ephemeralToPortableProfile(source), format);
    if (!exported.ok) throw new Error(exported.errors.join("; "));
    const imported = importProfileViaAdapter(exported.output, format);
    if (!imported.ok) throw new Error(imported.errors.join("; "));
    expect(portableProfileToEphemeral(imported.profile)).toEqual(source);
  });

  it("round-trips persona and extended effort levels cleanly across ephemerals and specialists", () => {
    const persona = "# Audio Specialist\nVerify loudness before handoff.\n";
    for (const effort of ["none", "minimal", "xhigh", "max"] as const) {
      const parsed = parsePortableProfile({
        version: 1,
        id: "audio-qa",
        brief: "Check audio stems",
        effort,
        persona,
        tools: { allow: ["read"] },
      });
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;

      const eph = portableProfileToEphemeral(parsed.profile);
      expect(eph.effort).toBe(effort);
      expect(eph.thinking).toBeUndefined();
      expect(eph.persona).toBe(persona);
      const reExportedEph = ephemeralToPortableProfile(eph);
      expect(reExportedEph.effort).toBe(effort);
      expect(reExportedEph.persona).toBe(persona);

      const spec = portableProfileToSpecialist(parsed.profile);
      expect(spec.effort).toBe(effort);
      expect(spec.persona).toBe(persona);
      const reExportedSpec = exportSquadProfiles(
        (() => {
          const m = parseSquadManifest({
            schemaVersion: 1,
            id: "qa-squad",
            sharedDir: "/srv/qa/shared",
            privateRoot: "/srv/qa/private",
            coordinator: { id: "lead", role: "coordinator" },
            specialists: [spec],
          });
          if (!m.ok) throw new Error(m.errors.join("; "));
          return m.manifest;
        })(),
      ).profiles.find((p) => p.id === "audio-qa");
      expect(reExportedSpec?.effort).toBe(effort);
      expect(reExportedSpec?.persona).toBe(persona);
    }
  });

  it("splits mcp__<server>__<tool> names accurately and exports full squad bundles", () => {
    expect(splitAllowlistToProviders(["mcp__my_srv__run_job", "Read"])).toEqual({
      providers: { my_srv: { run_job: {} } },
      hostTools: ["Read"],
    });
    const m = parseSquadManifest({
      schemaVersion: 1,
      id: "media-squad",
      sharedDir: "/srv/media/shared",
      privateRoot: "/srv/media/private",
      coordinator: { id: "lead", role: "director", tools: { allow: ["Read", "mcp__media__review"] } },
      specialists: [{ id: "audio", role: "composer", domain: "audio", skills: ["skills/audio/SKILL.md"] }],
      ephemerals: [{ id: "mixer", purpose: "Mix tracks", tools: { allow: ["mcp__daw__mix"] } }],
      sandbox: { enabled: true, backend: "openshell" },
    });
    if (!m.ok) throw new Error(m.errors.join("; "));
    const bundle = exportSquadProfiles(m.manifest);
    expect(bundle.version).toBe(1);
    expect(bundle.squadId).toBe("media-squad");
    expect(bundle.profiles.map((p) => p.id)).toEqual(["lead", "audio", "mixer"]);
  });

  it("rejects invalid ids, wrong versions, unknown keys, control chars, and oversized persona", () => {
    expect(parsePortableProfile({ version: 2, id: "ok" }).ok).toBe(false);
    expect(parsePortableProfile({ version: 1, id: "Bad_ID" }).ok).toBe(false);
    expect(parsePortableProfile({ version: 1, id: "ok", surprise: true }).ok).toBe(false);
    expect(parsePortableProfile({ version: 1, id: "ok", persona: "bad\x00persona" }).ok).toBe(false);
    expect(parsePortableProfile({ version: 1, id: "ok", persona: "bad\x1b[31m" }).ok).toBe(false);
    expect(parsePortableProfile({ version: 1, id: "ok", persona: "a".repeat(16_385) }).ok).toBe(false);
  });

  it("preserves owner, domain, and purpose when importing capability-v1 profiles", () => {
    const imported = importProfileViaAdapter({
      version: 1,
      id: "music-song-producer",
      owner: "pac",
      domain: "music",
      role: "Local song & stem producer",
      purpose: "Local ACE-Step song takes and stems.",
      model: "openai/gpt-6.2-sol",
      thinking: "low",
      providers: {
        "cavi-producer-song": { song_render: {}, song_stems: {} },
      },
      skills: ["plugins/cavi-media-adaptor/specialists/pac/SKILL.md"],
    }, "capability-v1");
    if (!imported.ok) throw new Error(imported.errors.join("; "));
    const eph = portableProfileToEphemeral(imported.profile);
    expect(eph).toMatchObject({
      id: "music-song-producer",
      owner: "pac",
      domain: "music",
      role: "Local song & stem producer",
      purpose: "Local ACE-Step song takes and stems.",
      model: "openai/gpt-6.2-sol",
      thinking: "low",
      skills: ["plugins/cavi-media-adaptor/specialists/pac/SKILL.md"],
    });
    const reExported = ephemeralToPortableProfile(eph);
    expect(reExported).toMatchObject({
      owner: "pac",
      domain: "music",
      brief: "Local ACE-Step song takes and stems.",
    });
  });

  it("round-trips tool names that are also object property names", () => {
    const allow = ["mcp__constructor__read", "mcp__safe____proto__"];
    const profile = { version: 1 as const, id: "test", ...splitAllowlistToProviders(allow) };
    expect(expandProfileTools(profile).allow).toEqual(allow);
  });
});
