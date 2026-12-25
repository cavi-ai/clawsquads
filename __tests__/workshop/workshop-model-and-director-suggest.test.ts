import fs from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { openLedger } from "../../src/ledger/store.js";
import type { LedgerWorkflowGrade } from "../../src/ledger/ports/workflow-grades.js";
import { suggestSquadChanges, suggestSquadHealthChecks } from "../../src/workshop/squad-suggest.js";
import { gatherSquadInput } from "../../src/workshop/suggest-inputs.js";
import { discardSquadSuggestion, listWorkshop } from "../../src/workshop/workshop.js";
import { workshopFixture, workshopRun } from "../helpers/workshop-fixture.js";
import { squad } from "../helpers/workshop-squad.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

const NOW = Date.UTC(2026, 11, 24, 12);
const dim = { score: 80, rationale: "Checked." };

function makeGrade(overrides: Partial<LedgerWorkflowGrade> = {}): LedgerWorkflowGrade {
  return {
    id: "crew:ship:r1:aaa",
    squad: "crew",
    workflow: "ship",
    runNumber: 1,
    trigger: "on-demand",
    auditorModel: "openai/gpt-5.4",
    auditorProvider: "openai",
    impartiality: "cross-provider-elite",
    scoredAt: NOW - 1000,
    overallScore: 72,
    rubric: { quality: dim, completeness: dim, efficiency: dim, adherence: dim, reliability: dim },
    metrics: {
      tasks: 2,
      completed: 2,
      failed: 0,
      firstPass: 1,
      sentBack: 1,
      tokens: 1500,
      inputTokens: 1000,
      outputTokens: 500,
      cost: 0.02,
      durationMs: 250,
      toolCalls: 4,
      denials: 0,
      successRatePct: 100,
    },
    findings: [],
    suggestions: [],
    summary: "Audit notes.",
    ...overrides,
  };
}

describe("broad-lead-tools and model-assignment suggestions", () => {
  it("flags coordinator and director/lead specialists omitting tools.allow when ephemerals exist", () => {
    const manifest = squad({
      coordinator: { id: "atlas", role: "director" },
      specialists: [
        { id: "brick", role: "engineering lead", domain: "delivery" },
        { id: "quill", role: "writer", domain: "words" },
        { id: "iris", role: "lead", domain: "quality", tools: { allow: ["read"] } },
      ],
      ephemerals: [
        { id: "helper-a", owner: "atlas", purpose: "Reads files." },
        { id: "helper-b", owner: "brick", purpose: "Runs checks." },
      ],
    });
    const found = suggestSquadHealthChecks({ manifest, now: NOW });
    expect(found.filter((s) => s.kind === "broad-lead-tools").map((s) => s.id)).toEqual([
      "squad:broad-lead-tools:atlas",
      "squad:broad-lead-tools:brick",
    ]);
    expect(found.find((s) => s.id === "squad:model-assignment:crew")).toMatchObject({
      kind: "model-assignment",
      targets: ["helper-a", "helper-b"],
    });
    expect(suggestSquadChanges({ manifest, now: NOW })).toEqual([]);
  });

  it("stays quiet on broad-lead-tools when no ephemerals exist or when leads set tools.allow", () => {
    const noEph = squad({ coordinator: { id: "atlas", role: "director" } });
    expect(suggestSquadHealthChecks({ manifest: noEph, now: NOW }).some((s) => s.kind === "broad-lead-tools")).toBe(false);

    const narrowed = squad({
      coordinator: { id: "atlas", role: "director", tools: { allow: ["read", "sessions_spawn"] } },
      ephemerals: [{ id: "helper", owner: "atlas", purpose: "Single helper.", model: "fast-model" }],
    });
    expect(suggestSquadHealthChecks({ manifest: narrowed, now: NOW })).toEqual([]);
  });

  it("flags homogeneous explicit ephemeral models only when alternative models exist", () => {
    const manifest = squad({
      coordinator: { id: "atlas", role: "director", tools: { allow: ["read", "sessions_spawn"] } },
      ephemerals: [
        { id: "helper-a", owner: "atlas", purpose: "Utility.", model: "provider/model-a" },
        { id: "helper-b", owner: "atlas", purpose: "Analysis.", model: "provider/model-a" },
      ],
    });
    expect(suggestSquadHealthChecks({ manifest, now: NOW }).some((s) => s.kind === "model-assignment")).toBe(false);
    expect(
      suggestSquadHealthChecks({ manifest, availableModels: ["provider/model-a"], now: NOW }).some((s) => s.kind === "model-assignment"),
    ).toBe(false);
    const flagged = suggestSquadHealthChecks({
      manifest,
      availableModels: ["provider/model-a", "provider/model-b"],
      now: NOW,
    }).find((s) => s.kind === "model-assignment");
    expect(flagged).toMatchObject({
      id: "squad:model-assignment:crew",
      targets: ["helper-a", "helper-b"],
    });
    expect(flagged?.evidence).toContain("shared model provider/model-a");
  });

  it("reads the catalog and counts only available models on the squad's route", async () => {
    const fixture = await workshopFixture(roots, {
      modelRouting: "local-only",
      ephemerals: [
        { id: "helper-a", purpose: "Utility.", model: "provider/model-a" },
        { id: "helper-b", purpose: "Analysis.", model: "provider/model-a" },
      ],
    });
    const manifest = fixture.manifest();
    const gathered = await gatherSquadInput({
      run: async (args) => args[0] === "models"
        ? { code: 0, stderr: "", stdout: JSON.stringify({ models: [
          { key: "provider/model-a", available: true, local: true },
          { key: "provider/model-b", available: true, local: false },
          { key: "provider/model-c", available: false, local: true },
          { key: "provider/model-d", available: true, local: true },
        ] }) }
        : workshopRun(args),
    }, manifest, {}, NOW);
    const checks = suggestSquadHealthChecks({ manifest, ...gathered });
    expect(checks.find((entry) => entry.kind === "model-assignment")?.evidence).toContain("1 alternative(s) available");
  });
});

describe("audit model_change and skill_patch routing in Workshop", () => {
  it("routes pending audit findings into Workshop, preserves skillName and recommendedModel, deduplicates, and persists discards", async () => {
    const fixture = await workshopFixture(roots);
    const ledger = openLedger(":memory:");
    const older = makeGrade({
      id: "crew:ship:r1:old",
      runNumber: 1,
      scoredAt: NOW - 5000,
      suggestions: [
        {
          id: "sug-1",
          kind: "model_change",
          target: "brick",
          summary: "Upgrade builder model",
          rationale: "Old duplicate finding.",
          recommendedModel: "openai/gpt-5.4",
          status: "pending",
        },
      ],
    });
    const newer = makeGrade({
      id: "crew:ship:r2:new",
      runNumber: 2,
      scoredAt: NOW - 1000,
      suggestions: [
        {
          id: "sug-1",
          kind: "model_change",
          target: "brick",
          summary: "Upgrade builder model",
          rationale: "Newer finding after regression.",
          recommendedModel: "openai/gpt-5.4",
          status: "pending",
        },
        {
          id: "sug-2",
          kind: "skill_patch",
          target: "quill",
          summary: "Add citation check step",
          rationale: "Repeated missing citations.",
          skillName: "citation-check",
          status: "pending",
        },
        {
          id: "sug-3",
          kind: "model_change",
          target: "atlas",
          summary: "Already dismissed",
          rationale: "Should not appear.",
          status: "dismissed",
        },
        {
          id: "sug-4",
          kind: "workflow_patch",
          target: "ship",
          summary: "Workflow patch stays in proposal flow",
          rationale: "Not a squad audit item.",
          status: "pending",
        },
      ],
    });
    ledger.recordWorkflowGrade(older);
    ledger.recordWorkflowGrade(newer);

    const deps = { ...fixture.deps, sources: { run: workshopRun, ledger } };
    const listed = await listWorkshop(deps, fixture.manifest());
    const auditItems = listed.squad.filter((s) => s.kind === "audit-model-change" || s.kind === "audit-skill-patch");
    expect(auditItems).toHaveLength(2);

    const modelItem = auditItems.find((s) => s.kind === "audit-model-change")!;
    expect(modelItem).toMatchObject({
      id: "squad:audit-model-change:crew:ship:r2:new:sug-1",
      recommendedModel: "openai/gpt-5.4",
      member: { id: "brick" },
      audit: {
        gradeId: "crew:ship:r2:new",
        suggestionId: "sug-1",
        workflow: "ship",
        runNumber: 2,
        target: "brick",
        recommendedModel: "openai/gpt-5.4",
      },
    });
    expect(modelItem.why[0]).toBe("Newer finding after regression.");

    const skillItem = auditItems.find((s) => s.kind === "audit-skill-patch")!;
    expect(skillItem).toMatchObject({
      id: "squad:audit-skill-patch:crew:ship:r2:new:sug-2",
      skillName: "citation-check",
      member: { id: "quill" },
      audit: {
        gradeId: "crew:ship:r2:new",
        suggestionId: "sug-2",
        workflow: "ship",
        runNumber: 2,
        target: "quill",
        skillName: "citation-check",
      },
    });
    expect(skillItem.why.some((line) => line.includes("Skill Workshop"))).toBe(true);

    const discarded = await discardSquadSuggestion(deps, fixture.manifest(), modelItem.id);
    expect(discarded.ok).toBe(true);
    expect(ledger.getWorkflowGrade("crew:ship:r2:new")?.suggestions[0]?.status).toBe("dismissed");

    const after = await listWorkshop(deps, fixture.manifest());
    expect(after.squad.some((s) => s.kind === "audit-model-change")).toBe(false);
    expect(after.squad.some((s) => s.id === skillItem.id)).toBe(true);
    ledger.close();
  });
});
