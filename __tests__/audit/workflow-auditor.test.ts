import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findUngradedCompletedRuns } from "../../src/audit/audit-scheduler.js";
import { buildAuditEvidencePacket, buildWorkflowRunRecordFromBoard, runWorkflowAudit } from "../../src/audit/workflow-auditor.js";
import { isCompatibleReturnedModel } from "../../src/runners/ask-model.js";
import { compareWorkflowGrades } from "../../src/audit/workflow-trends.js";
import { openLedger } from "../../src/ledger/store.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { workflowCardKey } from "../../src/workflow/workflow-run.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

async function tempLedger() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-audit-"));
  roots.push(dir);
  return openLedger(path.join(dir, "ledger.sqlite"));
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
        id: "launch-clip",
        name: "Launch clip",
        goal: "Ship a crisp launch clip",
        steps: [
          { id: "script", title: "Draft script", runner: "writer" },
          { id: "review", title: "Review script", runner: "lead", needs: ["script"] },
        ],
      },
    ],
    audit: { enabled: true, schedule: "daily", maxAuditsPerDay: 2 },
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

describe("workflow-grades SQLite round-trip, auditor, trends, and scheduler", () => {
  it("runs an isolated cross-provider elite audit, persists grades, accepts optional user ratings/comments, and feeds them into future audits", async () => {
    const ledger = await tempLedger();
    const manifest = sampleManifest();
    const workflow = manifest.workflows![0]!;
    ledger.recordRun({
      cardId: "c-script",
      member: "writer",
      boardId: "studio",
      sessionKey: "agent:writer:c-script",
      status: "completed",
      model: "anthropic/claude-sonnet-4-6",
      startedAt: 100,
      completedAt: 200,
      durationMs: 100,
      tokens: 1000,
      inputTokens: 700,
      outputTokens: 300,
      cost: 0.01,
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
      model: "anthropic/claude-sonnet-4-6",
      startedAt: 210,
      completedAt: 310,
      durationMs: 100,
      tokens: 500,
      inputTokens: 300,
      outputTokens: 200,
      cost: 0.005,
      missingCost: false,
      toolCalls: 1,
      sampledAt: 310,
    });

    const boardCards = [
      { id: "c-script", status: "done", metadata: { automation: { idempotencyKey: workflowCardKey("studio", "launch-clip", 1, "script") } } },
      { id: "c-review", status: "done", metadata: { automation: { idempotencyKey: workflowCardKey("studio", "launch-clip", 1, "review") } } },
    ];
    const newer = { id: "c-script-2", status: "running", metadata: { automation: { idempotencyKey: workflowCardKey("studio", "launch-clip", 2, "script") } } };
    expect(buildWorkflowRunRecordFromBoard(manifest, workflow, ledger, [...boardCards, newer], 1)?.totals.tasks).toBe(2);
    expect(await findUngradedCompletedRuns(manifest, ledger, boardCards)).toEqual([{ workflow, runNumber: 1 }]);

    const agentCalls: string[][] = [];
    const auditPayload = {
      overallScore: 88,
      summary: "Strong pacing; hook could be tighter.",
      rubric: {
        quality: { score: 86, rationale: "Clear script structure." },
        completeness: { score: 92, rationale: "All steps finished." },
        efficiency: { score: 84, rationale: "Moderate token spend." },
        adherence: { score: 90, rationale: "Followed workflow dependencies." },
        reliability: { score: 88, rationale: "No failed steps." },
      },
      findings: [{ severity: "medium", stepId: "script", category: "clarity", detail: "Opening is wordy.", evidence: "3 intro sentences" }],
      suggestions: [{ id: "sug-1", kind: "skill_patch", target: "writer", summary: "Tighten opening hook", rationale: "Improves retention", skillName: "script-hooks" }],
    };

    const res = await runWorkflowAudit(
      {
        ledger,
        now: () => 10_000,
        loadCatalog: async () => [
          { key: "anthropic/claude-opus-4-6", name: "Opus", available: true, local: false, configured: true, isDefault: true, contextWindow: 200_000 },
          { key: "openai/gpt-5.4", name: "GPT-5.4", available: true, local: false, configured: true, isDefault: false, contextWindow: 200_000 },
        ],
        run: async (args) => {
          agentCalls.push(args);
          return { code: 0, stderr: "", stdout: JSON.stringify({ ok: true, provider: "openai", model: "gpt-5.4", outputs: [{ text: JSON.stringify(auditPayload) }] }) };
        },
      },
      { manifest, workflow, boardCards },
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.selection).toMatchObject({ model: "openai/gpt-5.4", provider: "openai", impartiality: "cross-provider-elite" });
    expect(agentCalls[0]).toContain("--model");
    expect(agentCalls[0]).toContain("openai/gpt-5.4");
    expect(agentCalls[0]).toContain("--thinking");
    expect(agentCalls[0]).toContain("high");
    expect(agentCalls[0]?.slice(0, 3)).toEqual(["infer", "model", "run"]);
    expect(agentCalls[0]).not.toContain("--session-key");

    expect(await findUngradedCompletedRuns(manifest, ledger, boardCards)).toEqual([]);

    const rated = ledger.rateWorkflowGrade!(res.grade.id, {
      score: 74,
      comment: "Felt too generic in the intro — push sharper humor next time.",
      at: 11_000,
    });
    expect(rated).toMatchObject({ userScore: 74, userComment: "Felt too generic in the intro — push sharper humor next time.", userRatedAt: 11_000 });
    expect(() => ledger.rateWorkflowGrade!(res.grade.id, { score: 150, at: 12_000 })).toThrow(/0 and 100/);

    const nextPrompt = buildAuditEvidencePacket({
      manifest,
      workflow,
      runRecord: {
        squad: "studio",
        workflow: "launch-clip",
        run: 2,
        steps: [],
        pendingSteps: [],
        totals: { tasks: 0, completed: 0, failed: 0, firstPass: 0, sentBack: 0, tokens: 0, inputTokens: 0, outputTokens: 0, cost: null, missingCost: 0, durationMs: 0, toolCalls: 0, denials: 0 },
        byMember: [],
        byModel: [],
      },
      priorGrades: ledger.listWorkflowGrades!({ squad: "studio", workflow: "launch-clip" }),
    });
    expect(nextPrompt).toContain("userScore=74");
    expect(nextPrompt).toContain("push sharper humor next time");

    const updated = ledger.setGradeSuggestionStatus!(res.grade.id, "sug-1", "dismissed");
    expect(updated?.suggestions[0]?.status).toBe("dismissed");

    const trend = compareWorkflowGrades([
      { ...res.grade, runNumber: 1, scoredAt: 1000, overallScore: 90, metrics: { ...res.grade.metrics, tokens: 1000, failed: 0 } },
      { ...res.grade, id: "g2", runNumber: 2, scoredAt: 2000, overallScore: 72, userScore: 70, metrics: { ...res.grade.metrics, tokens: 1500, failed: 1 } },
    ]);
    expect(trend?.scoreDelta).toBe(-18);
    expect(trend?.tokenTrendPct).toBe(50);
    expect(trend?.avgUserScore).toBe(70);
    expect(trend?.regressionAlert).toContain("score dropped 18 pts");
    expect(trend?.regressionAlert).toContain("token usage rose 50%");
    expect(trend?.regressionAlert).toContain("1 failed step(s)");
    ledger.close();
  });
});

describe("isCompatibleReturnedModel", () => {
  it("accepts exact, dated/revision, and router-prefixed matches while rejecting cross-provider or downgraded models", () => {
    expect(isCompatibleReturnedModel("anthropic/claude-opus-4-7", "anthropic/claude-opus-4-7")).toBe(true);
    expect(isCompatibleReturnedModel("anthropic/claude-opus-4-7", "anthropic/claude-opus-4-7-20260901")).toBe(true);
    expect(isCompatibleReturnedModel("anthropic/claude-opus-4-7-20260901", "anthropic/claude-opus-4-7")).toBe(true);
    expect(isCompatibleReturnedModel("anthropic/claude-opus-4-7", "openrouter/anthropic/claude-opus-4-7")).toBe(true);
    expect(isCompatibleReturnedModel("anthropic/claude-opus-4-7", "openai/gpt-5")).toBe(false);
    expect(isCompatibleReturnedModel("anthropic/claude-opus-4-7", "anthropic/claude-haiku-4-5")).toBe(false);
    expect(isCompatibleReturnedModel("openai/gpt-5", "openai/gpt-5-mini")).toBe(false);
    expect(isCompatibleReturnedModel("google/gemini-3.1-pro-preview", "google/gemini-3-flash-preview")).toBe(false);
  });
});
