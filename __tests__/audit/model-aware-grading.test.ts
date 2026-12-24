import { DatabaseSync } from "node:sqlite";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildAuditEvidencePacket,
  metricsFromWorkflowRun,
  runWorkflowAudit,
} from "../../src/audit/workflow-auditor.js";
import { compareWorkflowGrades } from "../../src/audit/workflow-trends.js";
import { openLedger } from "../../src/ledger/store.js";
import {
  insertWorkflowGrade,
  selectWorkflowGradeById,
  selectWorkflowGrades,
  updateWorkflowGradeRating,
  type LedgerWorkflowGrade,
} from "../../src/ledger/ports/workflow-grades.js";
import type { WorkflowRunRecord } from "../../src/ledger/quality.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { workflowCardKey, workflowCardLabels, workflowRevision } from "../../src/workflow/workflow-run.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-model-grade-"));
  roots.push(dir);
  return dir;
}

function sampleManifest(): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "studio",
    sharedDir: "/tmp/studio/shared",
    privateRoot: "/tmp/studio/private",
    coordinator: { id: "lead", role: "director" },
    specialists: [{ id: "writer", role: "writer", domain: "copy" }],
    workflows: [
      {
        id: "draft-flow",
        name: "Draft flow",
        goal: "Ship a verified draft",
        steps: [
          { id: "draft", title: "Draft copy", runner: "writer" },
          { id: "review", title: "Review copy", runner: "lead", needs: ["draft"] },
        ],
      },
    ],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

const dim = { score: 82, rationale: "Checked against output." };

function baseGrade(overrides: Partial<LedgerWorkflowGrade> = {}): LedgerWorkflowGrade {
  return {
    id: "g-1",
    squad: "studio",
    workflow: "draft-flow",
    runNumber: 1,
    trigger: "on-demand",
    auditorModel: "openai/gpt-5.4",
    auditorProvider: "openai",
    impartiality: "cross-provider-elite",
    scoredAt: 1000,
    overallScore: 88,
    rubric: { quality: dim, completeness: dim, efficiency: dim, adherence: dim, reliability: dim },
    metrics: {
      revision: "rev-1",
      tasks: 2,
      completed: 2,
      failed: 0,
      firstPass: 2,
      sentBack: 0,
      tokens: 1200,
      inputTokens: 800,
      outputTokens: 400,
      cost: 0.02,
      durationMs: 200,
      toolCalls: 3,
      denials: 0,
      successRatePct: 100,
      modelsUsed: { draft: ["anthropic/claude-sonnet-4-6"], review: ["anthropic/claude-opus-4-6"] },
    },
    findings: [],
    suggestions: [],
    summary: "Strong run.",
    ...overrides,
  };
}

describe("model-aware workflow grading", () => {
  it("populates steps[].models and modelsUsed from task.byModel while filtering unknown models", () => {
    const manifest = sampleManifest();
    const workflow = manifest.workflows![0]!;
    const revision = workflowRevision(workflow);
    const runRecord: WorkflowRunRecord = {
      squad: "studio",
      workflow: "draft-flow",
      run: 1,
      revision,
      pendingSteps: [],
      steps: [
        {
          cardId: "c-1",
          member: "writer",
          link: { workflow: "draft-flow", run: 1, step: "draft" },
          outcome: "completed",
          accepted: true,
          sentBack: 0,
          firstPass: true,
          tokens: 900,
          inputTokens: 600,
          outputTokens: 300,
          durationMs: 100,
          cost: 0.01,
          toolCalls: 2,
          approvals: [],
          denials: 0,
          byModel: [
            { model: "anthropic/claude-sonnet-4-6", runs: 1, tokens: 600, inputTokens: 400, outputTokens: 200 },
            { model: "anthropic/claude-sonnet-4-6", runs: 1, tokens: 300, inputTokens: 200, outputTokens: 100 },
            { model: "unknown", runs: 1, tokens: 0, inputTokens: 0, outputTokens: 0 },
          ],
        },
        {
          cardId: "c-2",
          member: "lead",
          link: { workflow: "draft-flow", run: 1, step: "review" },
          outcome: "completed",
          accepted: true,
          sentBack: 0,
          firstPass: true,
          tokens: 300,
          inputTokens: 200,
          outputTokens: 100,
          durationMs: 50,
          cost: 0.01,
          toolCalls: 1,
          approvals: [],
          denials: 0,
          byModel: [{ model: "unknown", runs: 1, tokens: 300, inputTokens: 200, outputTokens: 100 }],
        },
      ],
      totals: {
        tasks: 2,
        completed: 2,
        failed: 0,
        firstPass: 2,
        sentBack: 0,
        tokens: 1200,
        inputTokens: 800,
        outputTokens: 400,
        cost: 0.02,
        missingCost: 0,
        durationMs: 150,
        toolCalls: 3,
        denials: 0,
      },
      byMember: [],
      byModel: [],
    };

    const metrics = metricsFromWorkflowRun(runRecord, workflow);
    expect(metrics.modelsUsed).toEqual({ draft: ["anthropic/claude-sonnet-4-6"] });
    expect(metrics.steps?.[0]?.models).toEqual(["anthropic/claude-sonnet-4-6"]);
    expect(metrics.steps?.[1]?.models).toBeUndefined();
  });

  it("persists rootCause, modelAssessment, and recommendedModel and includes prior model context in prompts", async () => {
    const dir = await tempDir();
    const ledger = openLedger(path.join(dir, "ledger.sqlite"));
    const manifest = sampleManifest();
    const workflow = manifest.workflows![0]!;

    ledger.recordRun({
      cardId: "c-draft",
      member: "writer",
      boardId: "studio",
      sessionKey: "agent:writer:c-draft",
      status: "completed",
      model: "google/gemini-3-flash-preview",
      startedAt: 100,
      completedAt: 200,
      durationMs: 100,
      tokens: 1100,
      inputTokens: 800,
      outputTokens: 300,
      cost: 0.002,
      missingCost: false,
      toolCalls: 2,
      sampledAt: 200,
    });
    ledger.recordRun({
      cardId: "c-review",
      member: "lead",
      boardId: "studio",
      sessionKey: "agent:lead:c-review",
      status: "completed",
      model: "anthropic/claude-opus-4-6",
      startedAt: 210,
      completedAt: 310,
      durationMs: 100,
      tokens: 400,
      inputTokens: 250,
      outputTokens: 150,
      cost: 0.01,
      missingCost: false,
      toolCalls: 1,
      sampledAt: 310,
    });
    const prior = baseGrade({
      id: "studio:draft-flow:r1:prior",
      runNumber: 1,
      scoredAt: 500,
      overallScore: 91,
      metrics: {
        ...baseGrade().metrics,
        revision: workflowRevision(workflow),
        modelsUsed: { draft: ["anthropic/claude-sonnet-4-6"], review: ["anthropic/claude-opus-4-6"] },
      },
    });
    ledger.recordWorkflowGrade(prior);

    const boardCards = [
      { id: "c-draft", status: "done", labels: workflowCardLabels(workflow, "draft", false), metadata: { automation: { idempotencyKey: workflowCardKey("studio", "draft-flow", 2, "draft") } } },
      { id: "c-review", status: "done", labels: workflowCardLabels(workflow, "review", false), metadata: { automation: { idempotencyKey: workflowCardKey("studio", "draft-flow", 2, "review") } } },
    ];

    let capturedPrompt = "";
    const auditPayload = {
      overallScore: 68,
      summary: "Workflow structure is sound; draft step regressed after switching to a lighter model.",
      rootCause: "model",
      modelAssessment: {
        suspectedModelIssue: true,
        affectedStepIds: ["draft"],
        summary: "Draft quality dropped when switched from sonnet to flash.",
      },
      rubric: {
        quality: { score: 60, rationale: "Thin reasoning." },
        completeness: { score: 75, rationale: "Missed nuance." },
        efficiency: { score: 85, rationale: "Low tokens." },
        adherence: { score: 70, rationale: "Skipped tone constraint." },
        reliability: { score: 65, rationale: "Needed edits." },
      },
      findings: [{ severity: "high", stepId: "draft", category: "model-fit", detail: "Output lacked depth.", evidence: "Missing two constraints" }],
      suggestions: [{
        id: "sug-1",
        kind: "model_change",
        target: "writer",
        summary: "Use stronger model for draft step",
        rationale: "Prior run scored 91 on claude-sonnet-4-6 vs 68 on gemini-3-flash-preview.",
        recommendedModel: "anthropic/claude-sonnet-4-6",
      }],
    };

    const res = await runWorkflowAudit(
      {
        ledger,
        now: () => 2000,
        loadCatalog: async () => [
          { key: "openai/gpt-5.4", name: "GPT-5.4", available: true, local: false, configured: true, isDefault: false, contextWindow: 200_000 },
        ],
        run: async (_args, stdin) => {
          capturedPrompt = stdin ?? "";
          return {
            code: 0,
            stderr: "",
            stdout: JSON.stringify({ ok: true, provider: "openai", model: "gpt-5.4", outputs: [{ text: JSON.stringify(auditPayload) }] }),
          };
        },
      },
      { manifest, workflow, boardCards },
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(capturedPrompt).toContain("Prior runs (scores and per-step models):");
    expect(capturedPrompt).toContain("Run #1: score=91");
    expect(capturedPrompt).toContain("draft=[anthropic/claude-sonnet-4-6]");
    expect(capturedPrompt).toContain("model-fit failures");
    expect(capturedPrompt).toContain("recommendedModel");

    const stored = ledger.getWorkflowGrade(res.grade.id);
    expect(stored?.rootCause).toBe("model");
    expect(stored?.modelAssessment).toEqual(auditPayload.modelAssessment);
    expect(stored?.suggestions[0]?.recommendedModel).toBe("anthropic/claude-sonnet-4-6");
    expect(stored?.metrics.modelsUsed).toEqual({
      draft: ["google/gemini-3-flash-preview"],
      review: ["anthropic/claude-opus-4-6"],
    });
    expect(res.trend?.modelChanged).toContain("draft: anthropic/claude-sonnet-4-6 -> google/gemini-3-flash-preview");
    expect(res.trend?.regressionAlert).toContain("score dropped 23 pts");
    expect(res.trend?.regressionAlert).toContain("model changed vs run #1");

    const promptCheck = buildAuditEvidencePacket({
      manifest,
      workflow,
      runRecord: {
        squad: "studio",
        workflow: "draft-flow",
        run: 3,
        steps: [],
        pendingSteps: [],
        totals: { tasks: 0, completed: 0, failed: 0, firstPass: 0, sentBack: 0, tokens: 0, inputTokens: 0, outputTokens: 0, cost: null, missingCost: 0, durationMs: 0, toolCalls: 0, denials: 0 },
        byMember: [],
        byModel: [],
      },
      priorGrades: ledger.listWorkflowGrades({ squad: "studio", workflow: "draft-flow" }),
    });
    expect(promptCheck).toContain("By model:");
    expect(promptCheck).toContain("Model change detected between prior runs:");
    ledger.close();
  });

  it("stays backwards compatible with legacy workflow_grades SQLite rows lacking new columns", async () => {
    const dir = await tempDir();
    const dbPath = path.join(dir, "legacy.sqlite");
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE workflow_grades (
        id TEXT PRIMARY KEY,
        squad TEXT NOT NULL,
        workflow TEXT NOT NULL,
        run_number INTEGER NOT NULL,
        trigger TEXT NOT NULL,
        auditor_model TEXT NOT NULL,
        auditor_provider TEXT NOT NULL,
        impartiality TEXT NOT NULL,
        scored_at INTEGER NOT NULL,
        overall_score REAL NOT NULL,
        rubric_json TEXT NOT NULL,
        metrics_json TEXT NOT NULL,
        findings_json TEXT NOT NULL,
        suggestions_json TEXT NOT NULL,
        summary TEXT NOT NULL,
        stamp_digest TEXT,
        user_score REAL,
        user_comment TEXT,
        user_rated_at INTEGER
      );
    `);
    const legacy = baseGrade({ id: "legacy-1" });
    db.prepare(
      `INSERT INTO workflow_grades (
         id, squad, workflow, run_number, trigger, auditor_model, auditor_provider, impartiality,
         scored_at, overall_score, rubric_json, metrics_json, findings_json, suggestions_json, summary
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      legacy.id, legacy.squad, legacy.workflow, legacy.runNumber, legacy.trigger, legacy.auditorModel,
      legacy.auditorProvider, legacy.impartiality, legacy.scoredAt, legacy.overallScore,
      JSON.stringify(legacy.rubric), JSON.stringify(legacy.metrics), JSON.stringify([]), JSON.stringify([]), legacy.summary,
    );

    expect(updateWorkflowGradeRating(db, "legacy-1", { score: 84, at: 2000 })?.userScore).toBe(84);
    const readLegacy = selectWorkflowGradeById(db, "legacy-1");
    expect(readLegacy?.id).toBe("legacy-1");
    expect(readLegacy?.rootCause).toBeUndefined();
    expect(readLegacy?.modelAssessment).toBeUndefined();

    const upgraded = baseGrade({
      id: "new-2",
      runNumber: 2,
      scoredAt: 2000,
      rootCause: "model",
      modelAssessment: { suspectedModelIssue: true, affectedStepIds: ["draft"], summary: "Model mismatch." },
      suggestions: [{
        id: "sug-1", kind: "model_change", target: "writer", summary: "Swap model",
        rationale: "Better fit.", recommendedModel: "openai/gpt-5.4", status: "pending",
      }],
    });
    insertWorkflowGrade(db, upgraded);
    const list = selectWorkflowGrades(db, { squad: "studio" });
    expect(list.map((g) => g.id)).toEqual(["new-2", "legacy-1"]);
    expect(list[0]?.rootCause).toBe("model");
    expect(list[0]?.modelAssessment?.affectedStepIds).toEqual(["draft"]);
    expect(list[0]?.suggestions[0]?.recommendedModel).toBe("openai/gpt-5.4");
    expect(list[1]?.rootCause).toBeUndefined();
    db.close();
  });

  it("aggregates per-model trends and reports modelChanged on both regressions and gains", () => {
    const r1 = baseGrade({
      id: "r1",
      runNumber: 1,
      scoredAt: 1000,
      overallScore: 60,
      metrics: { ...baseGrade().metrics, failed: 1, tokens: 2000, modelsUsed: { draft: ["model-a"] } },
    });
    const r2 = baseGrade({
      id: "r2",
      runNumber: 2,
      scoredAt: 2000,
      overallScore: 80,
      metrics: { ...baseGrade().metrics, failed: 0, tokens: 1000, modelsUsed: { draft: ["model-a"] } },
    });
    const r3 = baseGrade({
      id: "r3",
      runNumber: 3,
      scoredAt: 3000,
      overallScore: 92,
      metrics: { ...baseGrade().metrics, failed: 0, tokens: 900, modelsUsed: { draft: ["model-b"] } },
    });

    const trend = compareWorkflowGrades([r1, r2, r3])!;
    expect(trend.byModel).toEqual([
      { model: "model-a", runs: 2, avgScore: 70, failRatePct: 50, avgTokens: 1500 },
      { model: "model-b", runs: 1, avgScore: 92, failRatePct: 0, avgTokens: 900 },
    ]);
    expect(trend.modelChanged).toBe("model changed vs run #2: draft: model-a -> model-b");
    expect(trend.regressionAlert).toBeUndefined();

    const sameModelTrend = compareWorkflowGrades([r1, r2])!;
    expect(sameModelTrend.modelChanged).toBeUndefined();
    const unrecordedDraftModel = { ...r3, metrics: { ...r3.metrics, modelsUsed: { review: ["model-b"] } } };
    expect(compareWorkflowGrades([r2, unrecordedDraftModel])?.modelChanged).toBeUndefined();
  });
});
