import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findUngradedCompletedRuns, registerWorkflowAuditService } from "../../src/audit/audit-scheduler.js";
import { buildAuditEvidencePacket, buildWorkflowRunRecordFromBoard, runWorkflowAudit } from "../../src/audit/workflow-auditor.js";
import { isCompatibleReturnedModel } from "../../src/runners/ask-model.js";
import { compareWorkflowGrades } from "../../src/audit/workflow-trends.js";
import { runGradeSuggestionAction } from "../../src/control-ui/panel/panel-actions/audit-actions.js";
import { openLedger } from "../../src/ledger/store.js";
import { sampleFinishedBoardCards } from "../../src/ledger/sampler.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { workflowCardKey, workflowCardLabels, workflowRevision, WORKFLOW_APPROVAL_LABEL } from "../../src/workflow/workflow-run.js";
import { createStaticRegistry } from "../helpers/static-registry.js";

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

    const raceGrade = { ...res.grade, id: "race", runNumber: 2 };
    ledger.recordWorkflowGrade(raceGrade);
    const concurrent = openLedger(path.join(roots.at(-1)!, "ledger.sqlite"));
    const racingLedger = Object.create(ledger) as typeof ledger;
    racingLedger.setGradeSuggestionStatus = vi.fn((gId, sId, status) => {
      expect(concurrent.setGradeSuggestionStatus(gId, sId, "dismissed")?.suggestions[0]?.status).toBe("dismissed");
      return ledger.setGradeSuggestionStatus!(gId, sId, status);
    });
    const blockedRun = vi.fn();
    const conflict = await runGradeSuggestionAction(
      { run: blockedRun, ledger: racingLedger } as never,
      manifest,
      { gradeId: raceGrade.id, suggestionId: "sug-1", decision: "apply" },
    );
    expect(racingLedger.setGradeSuggestionStatus).toHaveBeenCalledWith("race", "sug-1", "applying");
    expect(blockedRun).not.toHaveBeenCalled();
    expect(conflict).toEqual({ ok: false, errors: ["This suggestion has already been decided or is being applied."] });

    const applyGrade = { ...res.grade, id: "apply", runNumber: 3 };
    ledger.recordWorkflowGrade(applyGrade);
    const apply = { gradeId: applyGrade.id, suggestionId: "sug-1", decision: "apply" };
    const reply = (data: unknown) => ({
      code: 0,
      stdout: JSON.stringify({ status: "completed", result: { payloads: [{ text: JSON.stringify(data) }] } }),
      stderr: "",
    });
    const noChange = await runGradeSuggestionAction({
      ledger, run: async () => reply({ skill: "script-hooks", action: "unchanged", summary: "Nothing to change" }),
    } as never, manifest, apply);
    expect(noChange.ok).toBe(false);
    expect(ledger.getWorkflowGrade("apply")?.suggestions[0]?.status).toBe("pending");
    const run = vi.fn()
      .mockImplementationOnce(async () => {
        expect(concurrent.getWorkflowGrade("apply")?.suggestions[0]?.status).toBe("applying");
        expect(concurrent.setGradeSuggestionStatus("apply", "sug-1", "dismissed")).toBeUndefined();
        return reply({ skill: "script-hooks", action: "patched", summary: "Tightened the hook" });
      })
      .mockResolvedValueOnce({ code: 0, stderr: "", stdout: JSON.stringify({
        changes: [{ skillName: "script-hooks", action: "patch", createdAtMs: 12_000 }],
      }) });
    const applied = await runGradeSuggestionAction({ ledger, run, now: () => 12_000 } as never, manifest, apply);
    expect(applied).toMatchObject({ ok: true, grade: { suggestions: [{ id: "sug-1", status: "applied" }] } });
    expect(concurrent.getWorkflowGrade("apply")?.suggestions[0]?.status).toBe("applied");
    concurrent.close();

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

describe("registerWorkflowAuditService", () => {
  it("does not starve squad B when squad A fails on the same tick and triggers after-run audits", async () => {
    const ledger = await tempLedger();
    const mkSquad = (id: string, schedule: "daily" | "after-run"): SquadManifest => {
      const parsed = parseSquadManifest({
        schemaVersion: 1,
        id,
        sharedDir: `/tmp/${id}/shared`,
        privateRoot: `/tmp/${id}/private`,
        coordinator: { id: `${id}-lead`, role: "director" },
        specialists: [{ id: `${id}-worker`, role: "worker", domain: "work" }],
        workflows: [{ id: "wf", steps: [{ id: "s1", title: "Step 1", runner: `${id}-worker` }] }],
        audit: { enabled: true, schedule, maxAuditsPerDay: 2 },
      });
      if (!parsed.ok) throw new Error(parsed.errors.join("; "));
      return parsed.manifest;
    };
    const squadA = mkSquad("squad-a", "daily");
    const squadB = mkSquad("squad-b", "after-run");
    squadA.specialists[0]!.sharedWith = [squadB.id];
    squadB.sharedMembers = [{ id: "squad-a-worker", homeSquad: squadA.id }];
    squadB.workflows![0]!.steps[0]!.runner = "squad-a-worker";
    const registry = createStaticRegistry([{ id: squadA.id, path: "/srv/squads/squad-a/squad.json", manifest: squadA }]);
    const record = (squadId: string, cardId: string, member: string) => {
      ledger.recordRun({
        cardId,
        member,
        boardId: squadId,
        sessionKey: `agent:${member}:${cardId}`,
        status: "completed",
        model: "openai/gpt-5",
        startedAt: 100,
        completedAt: 200,
        durationMs: 100,
        tokens: 100,
        inputTokens: 50,
        outputTokens: 50,
        cost: 0.001,
        missingCost: false,
        toolCalls: 1,
        sampledAt: 200,
      });
    };
    record("squad-a", "card-a1", "squad-a-worker");
    record("squad-b", "card-b1", "squad-a-worker");

    let scheduledRun: (() => Promise<void>) | undefined;
    const api = {
      registerService: (service: { start: (ctx: unknown) => void }) => {
        service.start({
          scheduler: {
            scope: () => ({
              signal: new AbortController().signal,
              stop: async () => undefined,
              schedule: (opts: { run: () => Promise<void> }) => {
                scheduledRun = opts.run;
              },
            }),
          },
        });
      },
      logger: { info() {}, warn() {}, error() {}, debug() {} },
    };

    const runCalls: string[] = [];
    let secondRunComplete = false;
    const run = async (args: string[], input?: string) => {
      if (args[0] === "workboard" && args[1] === "list") {
        const boardIdx = args.indexOf("--board");
        const boardId = boardIdx >= 0 ? args[boardIdx + 1] : "";
        const cardId = boardId === "squad-a" ? "card-a1" : "card-b1";
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
            cards: [
              { id: cardId, status: "done", metadata: { automation: { idempotencyKey: workflowCardKey(boardId!, "wf", 1, "s1") } } },
              ...(boardId === "squad-b" && secondRunComplete ? [
                { id: "card-b2", agentId: "squad-a-worker", status: "done", completedAt: 400,
                  execution: { sessionKey: "agent:squad-a-worker:card-b2", startedAt: 300, model: "openai/gpt-5" },
                  metadata: { automation: { idempotencyKey: workflowCardKey(boardId, "wf", 2, "s1") } } },
              ] : []),
            ],
          }),
        };
      }
      if (args[0] === "models") {
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({ models: [{ key: "anthropic/claude-opus-4-6", available: true, configured: true, isDefault: true, contextWindow: 200_000 }] }),
        };
      }
      if (args[0] === "infer") {
        const isA = (input ?? "").includes("Squad: squad-a\n");
        runCalls.push(isA ? "squad-a" : "squad-b");
        if (isA) return { code: 1, stdout: "", stderr: "provider timeout" };
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({
            ok: true,
            provider: "anthropic",
            model: "claude-opus-4-6",
            outputs: [{
              text: JSON.stringify({
                overallScore: 90,
                summary: "Clean run.",
                rubric: {
                  quality: { score: 90, rationale: "ok" },
                  completeness: { score: 90, rationale: "ok" },
                  efficiency: { score: 90, rationale: "ok" },
                  adherence: { score: 90, rationale: "ok" },
                  reliability: { score: 90, rationale: "ok" },
                },
                findings: [],
                suggestions: [],
              }),
            }],
          }),
        };
      }
      return { code: 0, stdout: "{}", stderr: "" };
    };

    const scheduler = registerWorkflowAuditService(api as never, {
      ledger,
      registry,
      listManifests: () => [squadA, squadB],
      run,
      now: () => 50_000,
    });
    expect(scheduledRun).toBeDefined();
    await scheduledRun!();
    expect(runCalls).toEqual(["squad-a", "squad-b"]);

    // Verify trigger() schedules an after-run audit promptly.
    secondRunComplete = true;
    vi.useFakeTimers();
    try {
      scheduler.trigger("squad-b");
      await vi.advanceTimersByTimeAsync(2_100);
      expect(runCalls.length).toBeGreaterThanOrEqual(2);
      expect(runCalls).toEqual(["squad-a", "squad-b", "squad-b"]);
      expect(ledger.getRun("card-b2")).toMatchObject({ member: "squad-a-worker", boardId: "squad-b" });
      expect(ledger.workflowAuditHistory("squad-b", 0)?.graded.get("wf")?.has(2)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    ledger.close();
  });

  it.each(["expired failure backoff", "overlapping trigger"] as const)("respects run order and the daily cap during %s", async (scenario) => {
    const ledger = await tempLedger();
    const manifest = sampleManifest();
    manifest.audit = { enabled: true, schedule: "after-run", maxAuditsPerDay: 1 };
    const workflow = manifest.workflows![0]!;
    const cards = [1, 2].flatMap((runNumber) => workflow.steps.map((step) => {
      const id = `${step.id}-${runNumber}`;
      const at = runNumber * 100;
      ledger.recordRun({
        cardId: id, member: step.runner, boardId: manifest.id, sessionKey: `agent:${step.runner}:${id}`,
        status: "completed", model: "openai/gpt-5", startedAt: at - 10, completedAt: at, durationMs: 10,
        tokens: 20, inputTokens: 10, outputTokens: 10, cost: 0, missingCost: false, toolCalls: 0, sampledAt: at,
      });
      return { id, status: "done", metadata: { automation: { idempotencyKey: workflowCardKey(manifest.id, workflow.id, runNumber, step.id) } } };
    }));
    const abort = new AbortController();
    let tick!: () => Promise<void>;
    let now = 50_000;
    const inferred: number[] = [];
    const firstInference = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const rubricEntry = { score: 90, rationale: "Good" };
    const grade = {
      overallScore: 90, summary: "Clean run.", findings: [], suggestions: [],
      rubric: { quality: rubricEntry, completeness: rubricEntry, efficiency: rubricEntry, adherence: rubricEntry, reliability: rubricEntry },
    };
    const finished = { ok: true, provider: "anthropic", model: "claude-opus-4-6", outputs: [{ text: JSON.stringify(grade) }] };
    const scheduler = registerWorkflowAuditService({
      registerService: (service: { start: (ctx: unknown) => void }) => service.start({
        scheduler: { scope: () => ({
          signal: abort.signal,
          schedule: (opts: { run: () => Promise<void> }) => { tick = opts.run; },
        }) },
      }),
    } as never, {
      ledger, listManifests: () => [manifest], now: () => now,
      async run(args, input) {
        if (args[0] === "workboard") return { code: 0, stdout: JSON.stringify({ cards }), stderr: "" };
        if (args[0] === "models") {
          return { code: 0, stdout: JSON.stringify({ models: [{
            key: "anthropic/claude-opus-4-6", available: true, configured: true, isDefault: true, contextWindow: 200_000,
          }] }), stderr: "" };
        }
        if (args[0] === "infer") {
          const runNumber = Number(input?.match(/Workflow: .* — Run #(\d+)/)?.[1]);
          inferred.push(runNumber);
          if (runNumber === 1 && scenario === "expired failure backoff") return { code: 1, stdout: "", stderr: "provider timeout" };
          if (inferred.length === 1 && scenario === "overlapping trigger") {
            firstInference.resolve();
            await release.promise;
          }
          return { code: 0, stdout: JSON.stringify(finished), stderr: "" };
        }
        return { code: 0, stdout: "{}", stderr: "" };
      },
    });
    vi.useFakeTimers();
    try {
      if (scenario === "expired failure backoff") {
        await tick();
        now += 60 * 60 * 1_000;
        await tick();
        expect(inferred).toEqual([1, 2]);
        expect(ledger.workflowAuditHistory(manifest.id, 0)?.graded.get(workflow.id)?.has(2)).toBe(true);
      } else {
        const running = tick();
        await firstInference.promise;
        scheduler.trigger(manifest.id);
        await vi.advanceTimersByTimeAsync(2_100);
        release.resolve();
        await running;
        await vi.advanceTimersByTimeAsync(0);
        expect(inferred).toEqual([1]);
        expect(ledger.workflowAuditHistory(manifest.id, 0)?.auditsToday).toBe(1);
      }
    } finally {
      abort.abort();
      release.resolve();
      vi.useRealTimers();
      ledger.close();
    }
  });

  it("aborts an in-flight audit cleanly on stop() without warning or recording a grade", async () => {
    const ledger = await tempLedger();
    const manifest = sampleManifest();
    const workflow = manifest.workflows![0]!;
    const cards = workflow.steps.map((step) => {
      const id = `${step.id}-abort`;
      ledger.recordRun({
        cardId: id, member: step.runner, boardId: manifest.id, sessionKey: `agent:${step.runner}:${id}`,
        status: "completed", model: "openai/gpt-5", startedAt: 10, completedAt: 20, durationMs: 10,
        tokens: 20, inputTokens: 10, outputTokens: 10, cost: 0, missingCost: false, toolCalls: 0, sampledAt: 20,
      });
      return { id, status: "done", metadata: { automation: { idempotencyKey: workflowCardKey(manifest.id, workflow.id, 1, step.id) } } };
    });
    const warnings: string[] = [];
    const inferStarted = Promise.withResolvers<void>();
    const neverFinish = new Promise<{ code: number; stdout: string; stderr: string }>(() => {});
    let service!: { start: (ctx: unknown) => void; stop: () => Promise<void> };
    let tick!: () => Promise<void>;
    registerWorkflowAuditService({
      registerService: (s: typeof service) => {
        service = s;
        s.start({
          scheduler: { scope: () => ({
            signal: new AbortController().signal,
            stop: async () => undefined,
            schedule: (opts: { run: () => Promise<void> }) => { tick = opts.run; },
          }) },
        });
      },
      logger: { info() {}, warn: (msg: string) => warnings.push(msg), error() {}, debug() {} },
    } as never, {
      ledger,
      listManifests: () => [manifest],
      now: () => 50_000,
      async run(args) {
        if (args[0] === "workboard") return { code: 0, stdout: JSON.stringify({ cards }), stderr: "" };
        if (args[0] === "models") {
          return { code: 0, stdout: JSON.stringify({ models: [{ key: "anthropic/claude-opus-4-6", available: true, configured: true, isDefault: true, contextWindow: 200_000 }] }), stderr: "" };
        }
        if (args[0] === "infer") {
          inferStarted.resolve();
          return neverFinish;
        }
        return { code: 0, stdout: "{}", stderr: "" };
      },
    });
    const running = tick();
    await inferStarted.promise;
    await service.stop();
    await running;
    expect(warnings).toEqual([]);
    expect(ledger.workflowAuditHistory(manifest.id, 0)?.auditsToday).toBe(0);
    ledger.close();
  });

  it.each(["lead", "shared-planner"])("samples %s's finished card headlessly and ignores manual steps", async (runner) => {
    const ledger = await tempLedger();
    const parsed = parseSquadManifest({
      schemaVersion: 1,
      id: "headless",
      sharedDir: "/tmp/headless/shared",
      privateRoot: "/tmp/headless/private",
      coordinator: { id: "lead" },
      sharedMembers: [{ id: "shared-planner", homeSquad: "planners" }],
      ephemerals: [{ id: "helper", purpose: "Check", model: "openai/gpt-5" }],
      audit: { enabled: true, schedule: "after-run", maxAuditsPerDay: 5 },
      workflows: [{
        id: "mixed",
        steps: [
          { id: "plan", title: "Plan", runner },
          { id: "check", title: "Check", runner: "helper", needs: ["plan"] },
        ],
      }],
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const manifest = parsed.manifest;
    const home = { ...sampleManifest(), id: "planners", coordinator: { ...manifest.coordinator, id: "shared-planner", sharedWith: [manifest.id] } };
    const registry = createStaticRegistry([{ id: home.id, path: "/srv/squads/planners/squad.json", manifest: home }]);
    const card = {
      id: "plan-c1",
      agentId: runner,
      status: "done",
      completedAt: 20_000,
      execution: { sessionKey: `agent:${runner}:plan-c1`, startedAt: 10_000, model: "openai/gpt-5" },
      metadata: { automation: { boardId: manifest.id, idempotencyKey: workflowCardKey(manifest.id, "mixed", 1, "plan") } },
    };
    expect(ledger.getRun("plan-c1")).toBeUndefined();
    const res = await runWorkflowAudit(
      {
        ledger,
        registry,
        now: () => 25_000,
        loadCatalog: async () => [{ key: "anthropic/claude-opus-4-6", available: true, configured: true, isDefault: true, contextWindow: 200_000 }],
        async run(args) {
          if (args[0] === "infer") {
            const payload = {
              overallScore: 88,
              summary: "Clean run.",
              rubric: {
                quality: { score: 90, rationale: "Clear output." },
                completeness: { score: 90, rationale: "Done." },
                efficiency: { score: 85, rationale: "Lean." },
                adherence: { score: 90, rationale: "On brief." },
                reliability: { score: 85, rationale: "Stable." },
              },
              findings: [],
              suggestions: [],
            };
            return {
              code: 0,
              stderr: "",
              stdout: JSON.stringify({ ok: true, provider: "anthropic", model: "claude-opus-4-6", outputs: [{ text: JSON.stringify(payload) }] }),
            };
          }
          return { code: 0, stdout: "{}", stderr: "" };
        },
      },
      { manifest, workflow: manifest.workflows![0]!, runNumber: 1, boardCards: [card], trigger: "after-run" },
    );
    expect(res.ok).toBe(true);
    expect(ledger.getRun("plan-c1")).toBeDefined();
    const pending = await findUngradedCompletedRuns(manifest, ledger, [card], new Map());
    expect(pending).toEqual([{ workflow: manifest.workflows![0], runNumber: 1 }]);
    ledger.close();
  });

  it("disqualifies held, unfinished, duplicate, or mixed-revision step cards in scheduled and manual audits", async () => {
    const ledger = await tempLedger();
    const manifest = sampleManifest();
    const wf = manifest.workflows![0]!;
    const revLabels = workflowCardLabels(wf, "script", false);
    const makeCard = (id: string, run: number, step: string, over: Record<string, unknown> = {}) => ({
      id, agentId: step === "script" ? "writer" : "lead", status: "done", completedAt: 10_000,
      labels: workflowCardLabels(wf, step, false),
      metadata: { automation: { boardId: manifest.id, idempotencyKey: workflowCardKey(manifest.id, wf.id, run, step) } },
      ...over,
    });
    const recordDone = (id: string, step: string) => ledger.recordRun({
      cardId: id, member: step === "script" ? "writer" : "lead", boardId: manifest.id,
      sessionKey: `agent:x:${id}`, status: "done", completedAt: 10_000, tokens: 10, cost: null, missingCost: true, sampledAt: 10_000,
    });
    for (const [id, step] of [["r1s", "script"], ["r1r", "review"], ["r2s", "script"], ["r2r", "review"], ["r3s", "script"], ["r3r", "review"], ["r4s", "script"], ["r4r", "review"], ["r5s", "script"], ["r5r", "review"]] as const) recordDone(id, step);
    const cards = [
      makeCard("r1s", 1, "script", { status: "blocked", labels: [...revLabels, WORKFLOW_APPROVAL_LABEL] }), makeCard("r1r", 1, "review"),
      makeCard("r2s", 2, "script", { status: "running" }), makeCard("r2r", 2, "review"),
      makeCard("r3s", 3, "script"), makeCard("r3s-dup", 3, "script"), makeCard("r3r", 3, "review"),
      makeCard("r4s", 4, "script", { labels: ["clawsquads:v:" + "0".repeat(24)] }), makeCard("r4r", 4, "review"),
      makeCard("r5s", 5, "script"), makeCard("r5r", 5, "review"),
    ];
    expect(await findUngradedCompletedRuns(manifest, ledger, cards, new Map())).toEqual([{ workflow: wf, runNumber: 5 }]);
    const loadCatalog = vi.fn(async () => []);
    for (const runNumber of [1, 2, 3]) {
      expect(await runWorkflowAudit({ ledger, loadCatalog, run: vi.fn() }, { manifest, workflow: wf, runNumber, boardCards: cards }))
        .toMatchObject({ ok: false, errors: [expect.stringContaining("finished")] });
    }
    expect(await runWorkflowAudit({ ledger, loadCatalog, run: vi.fn() }, { manifest, workflow: wf, runNumber: 4, boardCards: cards }))
      .toMatchObject({ ok: false, errors: [expect.stringContaining("revision tags")] });
    expect(loadCatalog).not.toHaveBeenCalled();
    ledger.close();
  });

  it("sampleFinishedBoardCards dedups ids, accepts missing boardId, ignores blank sessionKey, and includes extraMemberIds", async () => {
    const ledger = await tempLedger();
    const manifest = sampleManifest();
    const sampled = sampleFinishedBoardCards(manifest, ledger, [
      { id: "dup", agentId: "former-member", status: "done", completedAt: 1000, execution: { sessionKey: "agent:former-member:dup" }, metadata: { automation: { boardId: manifest.id } } },
      { id: "dup", agentId: "former-member", status: "done", completedAt: 2000, execution: { sessionKey: "agent:former-member:dup" }, metadata: { automation: { boardId: manifest.id } } },
      { id: "blank", agentId: "writer", status: "done", completedAt: 1000, execution: { sessionKey: "   " } },
      { id: "nobid", agentId: "writer", status: "done", completedAt: 1000, execution: { sessionKey: "agent:writer:nobid" } },
      { id: "other", boardId: "other-board", agentId: "writer", status: "done", completedAt: 1000, execution: { sessionKey: "agent:writer:other" } },
    ], () => 5000, undefined, new Set(["former-member"]));
    expect(sampled).toBe(2);
    expect(ledger.getRun("dup")?.completedAt).toBe(2000);
    expect(ledger.getRun("nobid")).toBeDefined();
    expect(ledger.getRun("blank")).toBeUndefined();
    expect(ledger.getRun("other")).toBeUndefined();
    expect(sampleFinishedBoardCards(manifest, ledger, [
      { id: "race", agentId: "writer", status: "done", completedAt: 1000, execution: { sessionKey: "agent:writer:race" } },
      { id: "race", agentId: "writer", status: "running", execution: { sessionKey: "agent:writer:race" } },
    ], () => 5000)).toBe(0);
    expect(ledger.getRun("race")).toBeUndefined();
    ledger.close();
  });

  it("grades duplicate objects for the same card id and samples removed members via manifestPath history", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-audit-hist-"));
    roots.push(dir);
    const manifestPath = path.join(dir, "squad.json");
    const ledger = await tempLedger();
    const current = sampleManifest();
    const wf = current.workflows![0]!;
    const former = parseSquadManifest({
      ...current,
      specialists: [{ id: "old-writer", role: "writer", domain: "copy" }],
      workflows: [{ ...wf, steps: [{ id: "script", title: "Draft script", runner: "old-writer" }, wf.steps[1]!] }],
    });
    if (!former.ok) throw new Error(former.errors.join("; "));
    const histDir = path.join(dir, ".history");
    await fs.mkdir(histDir, { recursive: true });
    await fs.writeFile(
      path.join(histDir, "squad.000001.json"),
      JSON.stringify({ rev: 1, digest: "d1", at: "2026-12-30T00:00:00.000Z", actor: "test", summary: "former", text: JSON.stringify(former.manifest) }),
    );
    await fs.writeFile(manifestPath, JSON.stringify(current));
    const scriptCard = { id: "h-script", agentId: "old-writer", status: "done", completedAt: 10_000, labels: workflowCardLabels(wf, "script", false), execution: { sessionKey: "agent:old-writer:h-script" }, metadata: { automation: { boardId: current.id, idempotencyKey: workflowCardKey(current.id, wf.id, 1, "script") } } };
    const reviewCard = { id: "h-review", agentId: "lead", status: "done", completedAt: 12_000, labels: workflowCardLabels(wf, "review", false), execution: { sessionKey: "agent:lead:h-review" }, metadata: { automation: { boardId: current.id, idempotencyKey: workflowCardKey(current.id, wf.id, 1, "review") } } };
    const cards = [{ ...scriptCard, labels: ["clawsquads:v:" + "0".repeat(24)] }, scriptCard, reviewCard];
    const payload = { overallScore: 84, summary: "Ok.", rubric: { quality: { score: 85, rationale: "Ok." }, completeness: { score: 85, rationale: "Ok." }, efficiency: { score: 80, rationale: "Ok." }, adherence: { score: 85, rationale: "Ok." }, reliability: { score: 85, rationale: "Ok." } }, findings: [], suggestions: [] };
    const res = await runWorkflowAudit({
      ledger, loadCatalog: async () => [{ key: "anthropic/claude-opus-4-6", available: true, configured: true, isDefault: true, contextWindow: 200_000 }],
      run: async (args) => args[0] === "infer" ? { code: 0, stderr: "", stdout: JSON.stringify({ ok: true, provider: "anthropic", model: "claude-opus-4-6", outputs: [{ text: JSON.stringify(payload) }] }) } : { code: 0, stdout: "{}", stderr: "" },
    }, { manifest: current, workflow: wf, runNumber: 1, boardCards: cards, manifestPath });
    expect(res.ok).toBe(true);
    expect(buildWorkflowRunRecordFromBoard(current, wf, ledger, cards, 1)?.revision).toBe(workflowRevision(wf));
    expect(ledger.getRun("h-script")?.member).toBe("old-writer");
    expect(await findUngradedCompletedRuns(current, ledger, cards, new Map())).toEqual([{ workflow: wf, runNumber: 1 }]);
    ledger.close();
  });
});
