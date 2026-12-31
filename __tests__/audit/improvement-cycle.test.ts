import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findUngradedCompletedRuns } from "../../src/audit/audit-scheduler.js";
import { buildWorkflowRunRecordFromBoard, metricsFromWorkflowRun } from "../../src/audit/workflow-auditor.js";
import { compareWorkflowGrades, latestWorkflowGrade } from "../../src/audit/workflow-trends.js";
import { writeManifestAtomic } from "../../src/manifest/manifest-write.js";
import { openLedger, type Ledger } from "../../src/ledger/store.js";
import type { LedgerWorkflowGrade } from "../../src/ledger/ports/workflow-grades.js";
import { readSquadManifest } from "../../src/manifest/squad-manifest-file.js";
import { parseSquadManifest, type SquadManifest, type SquadWorkflow } from "../../src/manifest/squad-manifest.js";
import { cliWorkboardPort } from "../../src/host/host-port.js";
import { workshopRun } from "../helpers/workshop-fixture.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";
import { createWorkflowApplier } from "../../src/workflow/workflow-apply.js";
import { createWorkflowProposalStore, type WorkflowProposalStore } from "../../src/workflow/workflow-proposals.js";
import { applyWorkshopItem, findWorkshopItem } from "../../src/workshop/workshop.js";
import { createWorkshopStore } from "../../src/workshop/workshop-store.js";
import {
  buildWorkflowStepCardSpec, recordedWorkflowRevision, workflowRevision, workflowRunState, workflowStepGate,
} from "../../src/workflow/workflow-run.js";

describe("improvement history", () => {
  let root: string;
  let ledger: Ledger;
  let manifest: SquadManifest;
  let store: WorkflowProposalStore;
  const workflow: SquadWorkflow = {
    id: "brief", goal: "Produce a verified brief",
    steps: [{ id: "write", title: "Draft the brief", runner: "lead" }],
  };
  const reviewed: SquadWorkflow = {
    ...workflow,
    steps: [...workflow.steps, { id: "review", title: "Check sources", runner: "editor", needs: ["write"] }],
  };
  const source = { gradeId: "grade-1", suggestionId: "review", sourceRevision: workflowRevision(workflow) };

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "squad-improvement-"));
    ledger = openLedger(path.join(root, "ledger.sqlite"));
    store = createWorkflowProposalStore(path.join(root, "pending"), undefined, ledger);
    const parsed = parseSquadManifest({
      schemaVersion: 1, id: "press", privateRoot: path.join(root, "private"), sharedDir: path.join(root, "shared"),
      coordinator: { id: "lead", role: "planner" },
      specialists: [{ id: "editor", role: "reviewer", domain: "quality" }],
      workflows: [workflow], audit: { enabled: true, schedule: "after-run" },
    });
    if (!parsed.ok) throw new Error(parsed.errors.join(", "));
    manifest = parsed.manifest;
  });

  afterEach(async () => {
    ledger.close();
    await rm(root, { force: true, recursive: true });
  });

  function record(work: SquadWorkflow, run: number) {
    return work.steps.filter((step) => !manifest.ephemerals.some((profile) => profile.id === step.runner)).map((step, i) => {
      const built = buildWorkflowStepCardSpec({ manifest, workflow: work, step, run, parents: [] });
      if (!built.ok) throw new Error("Expected a valid workflow card");
      const id = `card-${run}-${step.id}`;
      ledger.recordRun({
        cardId: id, member: step.runner, status: "completed", tokens: 100 * run,
        sampledAt: run * 1000, durationMs: 50, cost: i ? null : 0.01, missingCost: !!i,
      });
      return {
        id, status: "done", labels: built.spec.labels,
        metadata: { automation: { idempotencyKey: built.spec.idempotencyKey } },
      };
    });
  }

  function grade(work: SquadWorkflow, run: number): LedgerWorkflowGrade {
    const recordForGrade = buildWorkflowRunRecordFromBoard(manifest, work, ledger, record(work, run), run)!;
    const dim = { score: 80, rationale: "Evidence checked" };
    return {
      id: `grade-${run}`, squad: manifest.id, workflow: work.id, runNumber: run, trigger: "after-run",
      scoredAt: run * 1000, overallScore: 80, auditorModel: "test/reviewer", auditorProvider: "test", impartiality: "operator-override",
      rubric: { quality: dim, completeness: dim, efficiency: dim, reliability: dim, adherence: dim },
      metrics: metricsFromWorkflowRun(recordForGrade, work),
      findings: [], summary: "Review the sources",
      suggestions: [{ id: "review", kind: "workflow_patch", target: work.id, summary: "Add source check", rationale: "Reduce returns", status: "pending" }],
    };
  }

  it("keeps a draft separate from a saved, matching workflow and compares its actual rerun", async () => {
    ledger.recordWorkflowGrade!(grade(workflow, 1));
    const file = path.join(root, "squad.json");
    await writeManifestAtomic(file, manifest);
    const draft = await store.put(manifest.id, reviewed, undefined, source);
    if (!draft.ok) throw new Error(draft.errors.join(", "));
    const proposalId = draft.entry.audit!.proposal.id;
    expect(ledger.getWorkflowGrade!("grade-1")?.suggestions[0]?.status).toBe("proposed");
    expect((await readSquadManifest(file)).workflows).toEqual([workflow]);
    expect(await store.remove(manifest.id, workflow.id, { proposalId: "stale" })).toBe(false);
    await writeManifestAtomic(file, { ...manifest, workflows: [reviewed] }, { workboard: cliWorkboardPort(workshopRun) });
    const saved = (await readSquadManifest(file)).workflows![0]!;
    expect(await store.remove(manifest.id, workflow.id, { proposalId, saved })).toBe(true);
    const previous = ledger.getWorkflowGrade!("grade-1")!;
    expect(previous.suggestions[0]).toMatchObject({ status: "applied", proposal: { revision: workflowRevision(saved) } });
    const state = workflowRunState(manifest, saved, record(workflow, 1));
    expect(state).toEqual({ run: 2, cards: new Map(), doneCardIds: new Set() });
    const next = grade(saved, state.run);
    expect(next.metrics.cost).toBeNull();
    const repeated = { ...previous, scoredAt: 50_000 };
    expect(latestWorkflowGrade([next, repeated])).toBe(next);
    expect(compareWorkflowGrades([next, repeated])?.comparison).toMatchObject({
      fromRun: 1, change: "Add source check", before: { cost: 0.01, steps: [{ id: "write", firstPass: true }] },
    });
    expect(compareWorkflowGrades([next, { ...previous, squad: "other" }])?.comparison).toBeUndefined();
  });

  it.each([false, true])("applies only the grade reviewed in Workshop (cleanup interrupted: %s)", async (interrupted) => {
    const home = path.join(root, manifest.id);
    await mkdir(home);
    const file = path.join(home, "squad.json");
    await writeManifestAtomic(file, manifest);
    const registry = createSquadRegistry({ squadsDir: root });
    const current = registry.get(manifest.id)!.manifest!;
    const deps = {
      proposals: store, store: createWorkshopStore(path.join(root, "workshop")), actor: "tab",
      apply: createWorkflowApplier({ registry, workboard: cliWorkboardPort(workshopRun) }), sources: { run: workshopRun, ledger },
    };
    const itemId = "proposal:" + workflow.id;
    const propose = async (run: number) => {
      const row = grade(workflow, run);
      ledger.recordWorkflowGrade!(row);
      const draft = await store.put(manifest.id, reviewed, undefined, { ...source, gradeId: row.id });
      if (!draft.ok) throw new Error(draft.errors.join(", "));
      const found = await findWorkshopItem(deps, current, itemId);
      if (!found.ok) throw new Error(found.errors.join(", "));
      return found.item;
    };
    const old = await propose(1);
    const fresh = await propose(2);
    expect((await applyWorkshopItem(deps, current, itemId, old.digest)).ok).toBe(false);
    expect((await readSquadManifest(file)).workflows).toEqual([workflow]);
    if (interrupted) {
      const unavailable = {
        ...store,
        withPending: (squadId: string, digest: string, write: Parameters<typeof store.withPending>[2]) =>
          store.withPending(squadId, digest, () => write(async () => { throw new Error("pending write interrupted"); })),
        remove: async () => { throw new Error("pending write interrupted"); },
      };
      expect(await applyWorkshopItem({ ...deps, proposals: unavailable }, current, itemId, fresh.digest)).toMatchObject({
        ok: false, errors: [expect.stringContaining("written")],
      });
      const reloaded = registry.get(manifest.id)!.manifest!;
      const retry = await findWorkshopItem(deps, reloaded, itemId);
      if (!retry.ok) throw new Error(retry.errors.join(", "));
      expect(retry.item.diff).toEqual([]);
      expect((await applyWorkshopItem(deps, reloaded, itemId, retry.item.digest)).ok).toBe(true);
    } else {
      expect((await applyWorkshopItem(deps, current, itemId, fresh.digest)).ok).toBe(true);
    }
    const saved = (await readSquadManifest(file)).workflows![0]!;
    expect(saved).toEqual(reviewed);
    expect(await store.list(manifest.id)).toEqual([]);
    expect(ledger.getWorkflowGrade!("grade-1")?.suggestions[0]?.status).toBe("superseded");
    expect(ledger.getWorkflowGrade!("grade-2")?.suggestions[0]).toMatchObject({
      status: "applied", proposal: { revision: workflowRevision(saved) },
    });
  });

  it.each(["blocked", "scheduled"] as const)("keeps %s approvals intact, then checks new gates against the fresh run", (holdStatus) => {
    const release = { id: "release", title: "Sign off", runner: "lead", needs: ["write"], approval: { prompt: "Release?" } };
    const gated = { ...workflow, steps: [...workflow.steps, release] };
    const updated = { ...reviewed, steps: [...reviewed.steps, release] };
    const one = record(gated, 1);
    const held = buildWorkflowStepCardSpec({
      manifest, workflow: gated, step: release, run: 1, parents: [one[0]!.id], holdStatus,
    });
    if (!held.ok) throw new Error("Expected a held card");
    expect(held.spec.status).toBe(holdStatus);
    const blocked = { ...one[1]!, status: held.spec.status, labels: held.spec.labels };
    expect(recordedWorkflowRevision([one[0]!, blocked])).toBe(workflowRevision(gated));
    if (holdStatus === "scheduled") {
      const running = workflowRunState(manifest, gated, [{ ...one[0]!, status: "running" }, blocked]);
      expect(workflowStepGate({ manifest, workflow: gated, step: release, state: running, approved: new Set() }))
        .toEqual({ state: "waiting", waitingOn: ["write"] });
    }
    const waiting = workflowRunState(manifest, gated, [one[0]!, blocked]);
    expect(waiting.run).toBe(1);
    expect(waiting.cards.get("release")?.awaitingApproval).toBe(true);
    expect(workflowStepGate({ manifest, workflow: gated, step: release, state: waiting, approved: new Set() }))
      .toEqual({ state: "needs-approval" });
    const stale = workflowRunState(manifest, updated, [one[0]!, blocked]);
    expect(workflowStepGate({ manifest, workflow: updated, step: release, state: stale, approved: new Set() }))
      .toMatchObject({ state: "stale" });
    expect(workflowRunState(manifest, updated, [one[0]!, { ...one[1]!, status: "running" }]).run).toBe(1);
    const fresh = workflowRunState(manifest, updated, one);
    expect(fresh.run).toBe(2);
    expect(workflowStepGate({ manifest, workflow: updated, step: release, state: fresh, approved: new Set() }))
      .toEqual({ state: "waiting", waitingOn: ["write"] });
  });

  it.each(["rejected", "replaced", "edited"] as const)("never records a %s draft as applied", async (decision) => {
    ledger.recordWorkflowGrade!(grade(workflow, 1));
    const draft = await store.put(manifest.id, reviewed, undefined, source);
    if (!draft.ok) throw new Error(draft.errors.join(", "));
    const proposalId = draft.entry.audit!.proposal.id;
    if (decision === "replaced") {
      await store.put(manifest.id, workflow);
      expect(await store.remove(manifest.id, workflow.id, { proposalId })).toBe(false);
      expect(await store.list(manifest.id)).toHaveLength(1);
    } else {
      expect(await store.remove(manifest.id, workflow.id, { proposalId, saved: decision === "edited" ? workflow : undefined })).toBe(true);
    }
    const first = ledger.getWorkflowGrade!("grade-1")!;
    expect(first.suggestions[0]?.status).toBe(decision === "rejected" ? "dismissed" : "superseded");
    expect(compareWorkflowGrades([first, grade(reviewed, 2)])?.comparison).toBeUndefined();
  });

  it("grades delayed runs against the dispatched steps after a workflow change", async () => {
    const file = path.join(root, "squad.json");
    await writeManifestAtomic(file, manifest);
    const first = record(workflow, 1);
    manifest = { ...manifest, workflows: [reviewed] };
    await writeManifestAtomic(file, manifest, { workboard: cliWorkboardPort(workshopRun) });
    const second = record(reviewed, 2);
    const board = [...second, ...first];
    expect(await findUngradedCompletedRuns(manifest, ledger, board, undefined, file)).toEqual([
      { workflow, runNumber: 1 },
      { workflow: reviewed, runNumber: 2 },
    ]);
    expect(await findUngradedCompletedRuns(manifest, ledger, board)).toEqual([{ workflow: reviewed, runNumber: 2 }]);
  });

  it("grades a historical Workboard run after its manual step and profile are removed", async () => {
    const file = path.join(root, "squad.json");
    const mixed = { ...workflow, steps: [...workflow.steps, { id: "check", title: "Check the brief", runner: "helper", needs: ["write"] }] };
    manifest = { ...manifest, ephemerals: [{ id: "helper", purpose: "Verify the brief", model: "openai/gpt-5" }], workflows: [mixed] };
    await writeManifestAtomic(file, manifest);
    const cards = record(mixed, 1);
    manifest = { ...manifest, ephemerals: [], workflows: [workflow] };
    await writeManifestAtomic(file, manifest, { workboard: cliWorkboardPort(workshopRun) });
    expect(await findUngradedCompletedRuns(manifest, ledger, cards, undefined, file)).toEqual([{ workflow: mixed, runNumber: 1 }]);
  });

  it("preserves earlier completed runs, sorts oldest first and enforces the daily count beyond the UI window", async () => {
    const one = record(workflow, 1);
    const two = record(workflow, 2);
    const running = record(workflow, 3).map((card) => ({ ...card, status: "running" }));
    const board = [...running, ...two, ...one];
    expect((await findUngradedCompletedRuns(manifest, ledger, board)).map((r) => r.runNumber)).toEqual([1, 2]);
    const first = grade(workflow, 1);
    ledger.recordWorkflowGrade!(first);
    for (let i = 0; i < 205; i++) {
      ledger.recordWorkflowGrade!({ ...first, id: `regrade-${i}`, runNumber: 50 + i, trigger: "on-demand", scoredAt: 2000 + i });
    }
    expect(ledger.workflowAuditHistory!(manifest.id, 0)).toMatchObject({ auditsToday: 1, lastScheduled: 1000 });
    expect((await findUngradedCompletedRuns(manifest, ledger, board)).map((r) => r.runNumber)).toEqual([2]);
    expect(recordedWorkflowRevision([...one, ...record(reviewed, 4)])).toBeUndefined();
    expect(recordedWorkflowRevision([...one, { labels: [] }])).toBeUndefined();
  });
});
