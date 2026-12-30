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
import { good } from "../helpers/squad-doctor-fixtures.js";

describe("director profiles", () => {
  it("exports the canonical lean orchestrator tool list and all four domain presets", () => {
    expect(DIRECTOR_ORCHESTRATOR_TOOLS).toEqual([
      "read",
      "write",
      "edit",
      "memory_search",
      "memory_get",
      "sessions_spawn",
      "agents_wait",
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
      expect(profile.tools.allow.length).toBeLessThanOrEqual(10);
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
