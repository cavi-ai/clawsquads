import { describe, expect, it } from "vitest";

import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { recommendSquadModels, type AdvisorCatalogModel } from "../../src/squad/routing/model-advisor.js";

function makeSquad(overrides: Record<string, unknown> = {}): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "studio",
    sharedDir: "/srv/squads/studio/shared",
    privateRoot: "/srv/squads/studio/private",
    coordinator: { id: "studio-lead", role: "media director", identity: { name: "Lead" } },
    specialists: [],
    ephemerals: [
      { id: "music", purpose: "Generate music tracks, audio stems, and song briefs" },
      { id: "visuals", purpose: "Build video storyboards, scenes, and visual frames" },
      { id: "writer", purpose: "Creative script writing and editorial hooks" },
      { id: "coder", purpose: "Code review, debugging, and backend patches" },
      { id: "release", purpose: "Release packet metadata and packaging checklist", thinking: "low" },
    ],
    ...overrides,
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

const MULTI_VENDOR_CATALOG: AdvisorCatalogModel[] = [
  { key: "vendor-a/flagship-opus", name: "Flagship Opus", available: true, local: false, input: "text+image", contextWindow: 200_000, tags: ["reasoning", "flagship"] },
  { key: "vendor-b/media-pro", name: "Media Pro", available: true, local: false, input: "text+image+audio+video", contextWindow: 1_000_000, tags: ["multimodal"] },
  { key: "vendor-b/utility-flash", name: "Utility Flash", available: true, local: false, input: "text+image", contextWindow: 128_000, tags: ["fast", "cheap"] },
  { key: "vendor-c/coder-pro", name: "Coder Pro", available: true, local: false, input: "text", contextWindow: 200_000, tags: ["code", "reasoning"] },
  { key: "vendor-c/creative-sonnet", name: "Creative Sonnet", available: true, local: false, input: "text+image", contextWindow: 200_000, tags: ["creative", "writing"] },
  { key: "vendor-d/offline-model", name: "Offline Model", available: false, local: false, input: "text+audio+video", contextWindow: 500_000 },
  { key: "vendor-d/stale-model", name: "Stale Model", available: null, local: false, input: "text", contextWindow: 200_000 },
];

describe("recommendSquadModels", () => {
  it("compares suggestions against the registered primary when the manifest is stale", () => {
    const squad = makeSquad({ coordinator: { id: "studio-lead", role: "media director", model: "vendor-c/coder-pro" } });
    const advice = recommendSquadModels(squad, MULTI_VENDOR_CATALOG, {
      agents: { entries: { "studio-lead": { model: "provider/current" } } },
    });
    expect(advice.suggestions.find(row => row.id === "studio-lead")?.currentModel).toBe("provider/current");
  });

  it("recommends only available catalog models, matches role capabilities, and avoids single-vendor lock-in", () => {
    const manifest = makeSquad();
    const advice = recommendSquadModels(manifest, MULTI_VENDOR_CATALOG, { agents: {
      defaults: { model: "vendor-c/coder-pro", subagents: { model: "vendor-a/flagship-opus" } },
    } });

    expect(advice.homogeneousDefault).toBe(true);
    expect(advice.defaultModel).toBe("vendor-a/flagship-opus");

    const catalogKeys = new Set(MULTI_VENDOR_CATALOG.filter((m) => m.available === true).map((m) => m.key));
    for (const s of advice.suggestions) {
      expect(catalogKeys.has(s.suggestedModel)).toBe(true);
      expect(s.rationale.length).toBeGreaterThan(10);
    }

    const byId = new Map(advice.suggestions.map((s) => [s.id, s]));
    expect(byId.get("music")?.suggestedModel).toBe("vendor-b/media-pro");
    expect(byId.get("music")?.confidence).toBe("high");
    expect(byId.get("visuals")?.suggestedModel).toBe("vendor-b/media-pro");
    expect(byId.get("release")?.suggestedModel).toBe("vendor-b/utility-flash");
    expect(byId.get("coder")?.suggestedModel).toBe("vendor-c/coder-pro");
    expect(byId.get("studio-lead")?.tier).toBe("coordinator");
    expect(byId.get("studio-lead")?.currentModel).toBe("vendor-c/coder-pro");
    expect(byId.get("music")?.currentModel).toBe("vendor-a/flagship-opus");

    const distinctVendors = new Set(advice.suggestions.map((s) => s.suggestedModel.split("/")[0]));
    expect(distinctVendors.size).toBeGreaterThanOrEqual(2);
  });

  it("never picks unavailable or stale models even when they claim matching inputs", () => {
    const manifest = makeSquad({ ephemerals: [{ id: "audio-lane", purpose: "Audio voiceover" }] });
    const advice = recommendSquadModels(manifest, [
      { key: "vendor-x/down-audio", available: false, local: false, input: "text+audio" },
      { key: "vendor-y/unknown-audio", available: null, local: false, input: "text+audio" },
      { key: "vendor-y/unverified-model", local: false, input: "text+audio" },
      { key: "vendor-z/live-text", available: true, local: false, input: "text" },
    ]);
    expect(advice.suggestions.every((s) => s.suggestedModel === "vendor-z/live-text")).toBe(true);
  });

  it("strictly enforces local-only routing", () => {
    const manifest = makeSquad({
      modelRouting: "local-only",
      ephemerals: [{ id: "release", purpose: "Packaging checklist", thinking: "low" }],
    });
    const remoteOnly = MULTI_VENDOR_CATALOG.filter((m) => !m.local);
    expect(recommendSquadModels(manifest, remoteOnly).suggestions).toEqual([]);

    const mixed: AdvisorCatalogModel[] = [
      ...remoteOnly,
      { key: "local/fast-8b", available: true, local: true, input: "text", contextWindow: 32_000, tags: ["fast"] },
      { key: "local/reasoning-70b", available: true, local: true, input: "text", contextWindow: 128_000, tags: ["reasoning"] },
    ];
    const advice = recommendSquadModels(manifest, mixed);
    expect(advice.suggestions.length).toBeGreaterThan(0);
    for (const s of advice.suggestions) {
      expect(s.suggestedModel.startsWith("local/")).toBe(true);
    }
    expect(advice.suggestions.find((s) => s.id === "release")?.suggestedModel).toBe("local/fast-8b");
  });

  it("boosts local models under prefer-local routing while still allowing remote fallback when empty", () => {
    const manifest = makeSquad({
      modelRouting: "prefer-local",
      ephemerals: [{ id: "helper", purpose: "Quick summary notes", thinking: "low" }],
    });
    const advice = recommendSquadModels(manifest, [
      { key: "cloud/utility-mini", available: true, local: false, input: "text", tags: ["fast"] },
      { key: "local/small-8b", available: true, local: true, input: "text", tags: ["fast"] },
    ]);
    expect(advice.suggestions.find((s) => s.id === "helper")?.suggestedModel).toBe("local/small-8b");
  });

  it("reports homogeneousDefault=false when ephemerals already use distinct explicit models", () => {
    const manifest = makeSquad({
      ephemerals: [
        { id: "music", purpose: "Music generation", model: "vendor-b/media-pro" },
        { id: "release", purpose: "Release packet", model: "vendor-b/utility-flash", thinking: "low" },
        { id: "coder", purpose: "Code review", model: "vendor-c/coder-pro" },
      ],
    });
    const advice = recommendSquadModels(manifest, MULTI_VENDOR_CATALOG, { agents: {
      defaults: { subagents: { model: "vendor-a/flagship-opus" } },
    } });
    expect(advice.homogeneousDefault).toBe(false);
    expect(advice.suggestions.find((s) => s.id === "music")).toBeUndefined();
    expect(advice.suggestions.find((s) => s.id === "release")).toBeUndefined();
    expect(advice.suggestions.find((s) => s.id === "coder")).toBeUndefined();
  });

  it("skips host-attached agents so manifest updates never break verifyModelRoutes", () => {
    const manifest = makeSquad({
      coordinator: { id: "host-lead", role: "director", source: "host" },
      specialists: [{ id: "host-spec", domain: "ops", source: "host" }],
      ephemerals: [{ id: "notes", purpose: "Summary notes", thinking: "low" }],
    });
    const advice = recommendSquadModels(manifest, MULTI_VENDOR_CATALOG);
    const ids = advice.suggestions.map((s) => s.id);
    expect(ids).not.toContain("host-lead");
    expect(ids).not.toContain("host-spec");
    expect(ids).toContain("notes");
  });

  it("balances competing vendors symmetrically when capabilities tie", () => {
    const manifest = makeSquad({
      coordinator: { id: "lead", role: "coordinator" },
      ephemerals: [
        { id: "lane-one", purpose: "Summarize drafts", thinking: "low" },
        { id: "lane-two", purpose: "Label notes", thinking: "low" },
      ],
    });
    const advice = recommendSquadModels(manifest, [
      { key: "alpha/fast-mini", available: true, local: false, input: "text", contextWindow: 128_000, tags: ["fast"] },
      { key: "beta/fast-mini", available: true, local: false, input: "text", contextWindow: 128_000, tags: ["fast"] },
    ]);
    const laneModels = new Set(advice.suggestions.filter((s) => s.tier === "ephemeral").map((s) => s.suggestedModel));
    expect(laneModels.size).toBe(2);
  });
});
