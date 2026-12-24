import { describe, expect, it } from "vitest";
import {
  DIRECTOR_ORCHESTRATOR_TOOLS,
  DOMAIN_DIRECTOR_PRESETS,
  getDirectorProfile,
  isUnboundedDirector,
  listDirectorProfiles,
} from "../../src/profiles/director-profiles.js";
import {
  buildGenericMcpCatalog350,
  estimateTokensFromBytes,
  runEncapsulationBenchmark,
  serializedJsonBytes,
  TOKEN_BYTES_DIVISOR,
} from "../../src/profiles/encapsulation-metrics.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { runSquadDoctor } from "../../src/squad/health/squad-doctor.js";
import { instantiatePreset, loadPreset } from "../../src/templates/presets.js";
import { good } from "../helpers/squad-doctor-fixtures.js";

const INSTALL = {
  squadId: "bench-squad",
  sharedDir: "/srv/bench/shared",
  privateRoot: "/srv/bench/private",
};

describe("director profiles", () => {
  it("exports the canonical lean orchestrator tool list and all four domain presets", () => {
    expect(DIRECTOR_ORCHESTRATOR_TOOLS).toEqual([
      "read",
      "write",
      "edit",
      "memory_search",
      "memory_get",
      "sessions_spawn",
      "sessions_list",
      "sessions_history",
    ]);
    expect(listDirectorProfiles().map((p) => p.id).sort()).toEqual([
      "engineering-lead",
      "media-director",
      "music-director",
      "visual-director",
    ]);
    for (const id of Object.keys(DOMAIN_DIRECTOR_PRESETS) as Array<keyof typeof DOMAIN_DIRECTOR_PRESETS>) {
      const profile = getDirectorProfile(id);
      for (const tool of DIRECTOR_ORCHESTRATOR_TOOLS) {
        expect(profile.tools.allow).toContain(tool);
      }
      expect(profile.tools.allow.length).toBeLessThanOrEqual(9);
    }
    expect(getDirectorProfile("visual-director").tools.allow).toContain("view_image");
  });

  it("detects unbounded coordinators and domain directors only when ephemerals exist", () => {
    const noEph = good({ coordinator: { id: "lead", role: "media lead" }, ephemerals: [] });
    expect(isUnboundedDirector(noEph, noEph.coordinator)).toBe(false);

    const withEph = good({
      coordinator: { id: "lead", role: "media lead" },
      specialists: [
        { id: "audio", role: "audio director", domain: "audio" },
        { id: "worker", role: "builder", domain: "delivery" },
        { id: "qa", role: "reviewer", domain: "review", delegates: ["worker"] },
      ],
      ephemerals: [{ id: "music", purpose: "Generate audio track." }],
    });
    expect(isUnboundedDirector(withEph, withEph.coordinator)).toBe(true);
    expect(isUnboundedDirector(withEph, withEph.specialists[0]!)).toBe(true);
    expect(isUnboundedDirector(withEph, withEph.specialists[1]!)).toBe(false);
    expect(isUnboundedDirector(withEph, withEph.specialists[2]!)).toBe(true);

    const bounded = good({
      coordinator: { id: "lead", role: "media lead", tools: { allow: [...DIRECTOR_ORCHESTRATOR_TOOLS] } },
      specialists: [
        { id: "audio", role: "audio director", domain: "audio", tools: { allow: [...DIRECTOR_ORCHESTRATOR_TOOLS] } },
        { id: "qa", role: "reviewer", domain: "review" },
      ],
      ephemerals: [{ id: "music", purpose: "Generate audio track." }],
    });
    expect(isUnboundedDirector(bounded, bounded.coordinator)).toBe(false);
    expect(isUnboundedDirector(bounded, bounded.specialists[0]!)).toBe(false);
  });
});

describe("encapsulation metrics", () => {
  it("measures real UTF-8 JSON bytes and applies ceil(bytes / 4) deterministically", () => {
    const catalog = buildGenericMcpCatalog350();
    expect(catalog).toHaveLength(350);
    const bytes = serializedJsonBytes(catalog);
    expect(bytes).toBeGreaterThan(50_000);
    expect(estimateTokensFromBytes(bytes)).toBe(Math.ceil(bytes / TOKEN_BYTES_DIVISOR));
    expect(estimateTokensFromBytes(0)).toBe(0);
    expect(estimateTokensFromBytes(5)).toBe(2);
  });

  it("reports >80% input token reduction for encapsulated 3-tier squads vs 350-tool monolith", () => {
    const report = runEncapsulationBenchmark();
    expect(report.mcpToolCount).toBe(350);
    expect(report.toolsDropped).toBe(0);
    expect(report.maxToolsPerProfile).toBeLessThanOrEqual(20);
    expect(report.tokenFormula).toBe("Math.ceil(utf8Bytes / 4)");

    for (const scenario of [report.fanouts.threeAgent, report.fanouts.fiveAgent]) {
      const [monolith, unbounded, encapsulated] = scenario.architectures;
      expect(monolith?.id).toBe("monolith-350");
      expect(unbounded?.id).toBe("unbounded-directors");
      expect(encapsulated?.id).toBe("encapsulated-3-tier");

      expect(encapsulated!.savingsVsMonolithPct).toBeGreaterThan(80);
      expect(encapsulated!.totalRunInputTokens).toBeLessThan(unbounded!.totalRunInputTokens);
      expect(encapsulated!.peakAgentToolSchemaBytes).toBeLessThan(unbounded!.peakAgentToolSchemaBytes);
      expect(encapsulated!.peakAgentToolCount).toBeLessThanOrEqual(45);
    }

    // Re-running yields byte-identical metrics.
    expect(runEncapsulationBenchmark()).toEqual(report);
  });
});

describe("broad-lead-tools doctor check and narrowed presets", () => {
  it("warns when a managed coordinator or domain director omits tools.allow alongside ephemerals", () => {
    const unbounded = good({
      coordinator: { id: "lead", role: "media lead" },
      specialists: [
        { id: "audio", role: "audio director", domain: "audio" },
        { id: "qa", role: "reviewer", domain: "review" },
      ],
      ephemerals: [{ id: "music", purpose: "Generate audio track." }],
    });
    const findings = runSquadDoctor(unbounded).findings.filter((f) => f.code === "broad-lead-tools");
    expect(findings.map((f) => [f.severity, f.path])).toEqual([
      ["warn", "coordinator.tools.allow"],
      ["warn", "specialists.0.tools.allow"],
    ]);

    const hostLed = good({
      coordinator: { id: "lead", role: "media lead", source: "host" },
      ephemerals: [{ id: "music", purpose: "Generate audio track." }],
    });
    expect(runSquadDoctor(hostLed).findings.filter((f) => f.code === "broad-lead-tools")).toEqual([]);
  });

  it("narrows media-production, media-studio, and engineering-studio directors with zero broad-lead-tools warnings", async () => {
    for (const presetName of ["media-production", "media-studio", "engineering-studio"] as const) {
      const parsed = parseSquadManifest(instantiatePreset(await loadPreset(presetName), INSTALL));
      if (!parsed.ok) throw new Error(`${presetName}: ${parsed.errors.join("; ")}`);
      const { manifest } = parsed;
      expect(manifest.coordinator.tools?.allow, `${presetName} coordinator`).toEqual([...DIRECTOR_ORCHESTRATOR_TOOLS]);
      if (presetName === "media-studio") {
        const audio = manifest.specialists.find((s) => s.role === "audio director");
        const video = manifest.specialists.find((s) => s.role === "video director");
        expect(audio?.tools?.allow).toEqual([...DIRECTOR_ORCHESTRATOR_TOOLS]);
        expect(video?.tools?.allow).toEqual([...DIRECTOR_ORCHESTRATOR_TOOLS, "view_image"]);
      }
      const doctor = runSquadDoctor(manifest);
      expect(doctor.ok, presetName).toBe(true);
      expect(doctor.findings.filter((f) => f.code === "broad-lead-tools"), presetName).toEqual([]);
    }
  });
});
