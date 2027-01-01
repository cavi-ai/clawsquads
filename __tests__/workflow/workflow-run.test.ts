import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { langGraphCheckpointPath, langGraphRevision, saveLangGraphCheckpoint } from "../../src/workflow/adapters/langgraph-checkpoints.js";
import { boardPortFor } from "../../src/workboard/adapters/index.js";
import { openclawCliRunner } from "../../src/runners/claws-add-runner.js";

import { openLedger, type Ledger } from "../../src/ledger/store.js";
import { runWorkflowApproveAction } from "../../src/actions/workflow-actions.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { workboardApprovalId } from "../../src/workflow/approval-prompt.js";
import { runWorkflowApprove } from "../../src/workflow/workboard-workflow.js";
import { changedWorkflowIds, conflictingWorkflow, guardWorkflowEdit } from "../../src/workflow/workflow-edit.js";
import {
  approvalBinding,
  approvalKey,
  approvalTitle,
  approvedSteps,
  latestWorkflowCards,
  pendingWorkflowApprovals,
  parseWorkflowCardKey,
  readBoardCards,
  workflowCardKey,
  workflowCardLabels,
  workflowRevision,
  workflowRunState,
  workflowStepGate,
  workflowStepKey,
} from "../../src/workflow/workflow-run.js";

const parsed = parseSquadManifest({
  schemaVersion: 1,
  id: "crew",
  sharedDir: "/srv/crew/shared",
  privateRoot: "/srv/crew/private",
  coordinator: { id: "lead" },
  ephemerals: [{ id: "scout", purpose: "survey" }],
  workflows: [
    {
      id: "ship",
      steps: [
        { id: "plan", title: "Plan", runner: "lead" },
        { id: "look", title: "Look", runner: "scout" },
        { id: "release", title: "Release", runner: "lead", needs: ["plan"], approval: { prompt: "Go?" } },
      ],
    },
  ],
});
if (!parsed.ok) throw new Error(parsed.errors.join("; "));
const manifest = parsed.manifest;
const workflow = manifest.workflows![0]!;

function card(run: number, step: string, status: string, archived = false) {
  return {
    id: `c${run}-${step}`,
    status,
    labels: workflowCardLabels(workflow, step, false),
    metadata: { ...(archived ? { archivedAt: 1 } : {}), automation: { idempotencyKey: workflowCardKey("crew", "ship", run, step) } },
  };
}

describe("active workflow edits", () => {
  const updated = { ...workflow, name: "Changed" };
  const previous = { ...card(2, "plan", "running"), labels: workflowCardLabels(workflow, "plan", false) };
  const changes = new Map([["ship", workflowRevision(updated)]]);

  it("blocks replacement and removal for unfinished cards, including older runs and review", () => {
    for (const status of ["triage", "todo", "running", "blocked", "review"]) {
      const cards = [{ ...previous, status }, card(3, "plan", "done")];
      expect(conflictingWorkflow("crew", changes, cards)).toEqual({ workflow: "ship", step: "plan", run: 2 });
      expect(conflictingWorkflow("crew", new Map([["ship", undefined]]), cards)).toBeDefined();
    }
    expect(conflictingWorkflow("crew", changes, [card(1, "plan", "todo")])).toBeDefined();
    expect(conflictingWorkflow("crew", changes, [card(1, "plan", "done"), card(2, "release", "blocked", true)])).toBeUndefined();
    expect(conflictingWorkflow("crew", new Map([["ship", workflowRevision(workflow)]]), [previous])).toBeUndefined();
    expect(conflictingWorkflow("outside", changes, [previous])).toBeUndefined();
    expect(conflictingWorkflow("crew", new Map([["different", undefined]]), [previous])).toBeUndefined();
  });

  it("keeps a pending LangGraph decision reachable until the checkpoint closes", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-edit-"));
    try {
      const file = langGraphCheckpointPath(manifest.id, workflow.id, dir);
      const checkpoint = {
        threadId: "thread", assistantId: workflow.id, endpoint: "endpoint", revision: langGraphRevision(manifest, workflow),
        approvals: [{ stepId: "release", prompt: "Ship?", approvalId: "gate" }],
      };
      const board = boardPortFor(manifest, { run: openclawCliRunner(), explicitAdapter: "internal", readOnly: true, stateDir: dir });
      const edit = (workflows: typeof manifest.workflows) => guardWorkflowEdit(manifest, { ...manifest, workflows }, board, { langGraphStateDir: dir });
      await saveLangGraphCheckpoint(file, checkpoint);
      await expect(edit([])).rejects.toThrow(/LangGraph/);
      await expect(edit([updated])).rejects.toThrow(/LangGraph/);
      await expect(edit([workflow, { ...workflow, id: "extra" }])).resolves.toBeUndefined();
      const localOnly = { ...manifest, modelRouting: "local-only" as const };
      const changeRouting = () => guardWorkflowEdit(manifest, localOnly, undefined, { langGraphStateDir: dir });
      await expect(changeRouting()).rejects.toThrow(/LangGraph/);
      expect(changedWorkflowIds(manifest, localOnly)).toEqual([workflow.id]);
      await saveLangGraphCheckpoint(file, { ...checkpoint, closed: true });
      await expect(changeRouting()).resolves.toBeUndefined();
      await expect(edit([])).resolves.toBeUndefined();
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("only requires a board read for a replacement or removal", async () => {
    const extra = { ...workflow, id: "extra" };
    await expect(guardWorkflowEdit(manifest, { ...manifest, workflows: [extra, workflow] })).resolves.toBeUndefined();
    await expect(guardWorkflowEdit(manifest, { ...manifest, workflows: [updated] })).rejects.toThrow(/Workboard unavailable/);
    await expect(guardWorkflowEdit(manifest, { ...manifest, workflows: [] })).rejects.toThrow(/Workboard unavailable/);
  });

  it("prevents a manual edit from resuming an ordinary step on the old run", () => {
    const state = workflowRunState(manifest, updated, [previous]);
    expect(workflowStepGate({ manifest, workflow: updated, step: updated.steps[0]!, state, approved: new Set() }))
      .toMatchObject({ state: "stale", error: expect.stringContaining("no longer matches") });
    expect(workflowRunState(manifest, workflow, [previous]).stale).toBeUndefined();
    const changed = { ...card(2, "release", "blocked"), labels: workflowCardLabels(updated, "release", true) };
    expect(workflowRunState(manifest, workflow, [previous, changed]).stale).toContain("no longer matches");
    expect(workflowRunState(manifest, updated, [{ ...previous, status: "done" }]).run).toBe(3);
  });
});

describe("workflow card keys", () => {
  it("reads numbered keys only; a step key is not a card key", () => {
    expect(parseWorkflowCardKey(workflowCardKey("crew", "ship", 12, "plan"))).toEqual({ squadId: "crew", workflowId: "ship", run: 12, stepId: "plan" });
    expect(parseWorkflowCardKey(workflowStepKey("crew", "ship", "plan"))).toBeUndefined();
    expect(parseWorkflowCardKey("clawsquads:crew:ship:r0:plan")).toBeUndefined();
  });
});

describe("workflowRunState", () => {
  const state = (...cards: ReturnType<typeof card>[]) => workflowRunState(manifest, workflow, cards);

  it("starts at run 1 with no card", () => {
    expect(state()).toEqual({ run: 1, cards: new Map(), doneCardIds: new Set() });
  });

  it("stays on a run that has an unfinished card", () => {
    const open = state(card(1, "plan", "done"), card(2, "plan", "running"));
    expect(open.run).toBe(2);
    expect([...open.cards.keys()]).toEqual(["plan"]);
  });

  it("moves to the next run once every member step is carded and done", () => {
    expect(state(card(1, "plan", "done"), card(1, "release", "done"))).toEqual({ run: 2, cards: new Map(), doneCardIds: new Set() });
  });

  it("moves to the next run when nothing is open and a card is archived", () => {
    expect(state(card(1, "plan", "todo", true)).run).toBe(2);
  });

  it("stays on the run when an archived step is done and a gated step has no card yet", () => {
    const waiting = state(card(1, "plan", "done", true));
    expect(waiting.run).toBe(1);
    expect([...waiting.doneCardIds]).toEqual(["c1-plan"]);
  });
});

describe("workflowStepGate", () => {
  const step = workflow.steps[2]!;
  const gate = (approved: string[], ...cards: ReturnType<typeof card>[]) =>
    workflowStepGate({ manifest, workflow, step, state: workflowRunState(manifest, workflow, cards), approved: new Set(approved) });

  it("waits on unfinished member needs, then asks, then opens", () => {
    expect(gate(["release"], card(1, "plan", "running"))).toEqual({ state: "waiting", waitingOn: ["plan"] });
    expect(gate([], card(1, "plan", "done"))).toEqual({ state: "needs-approval" });
    expect(gate(["release"], card(1, "plan", "done"))).toEqual({ state: "open" });
  });

  it("rejects a run whose approval card already started while it was held", () => {
    const release = { ...card(1, "release", "running"), labels: workflowCardLabels(workflow, "release", true) };
    expect(gate([], card(1, "plan", "done"), release)).toEqual({
      state: "stale",
      error: "The card for step release advanced while awaiting approval. Review the run before continuing.",
    });
  });

  it("takes the newest decision per step", () => {
    const state = workflowRunState(manifest, workflow, []);
    const binding = approvalKey(approvalBinding(workflow, state, "release"));
    const allow = { step: "release", decision: "approved" as const, binding };
    const deny = { step: "release", decision: "denied" as const, binding };
    expect(approvedSteps([allow, deny], workflow, state)).toEqual(new Set());
    expect(approvedSteps([deny, allow], workflow, state)).toEqual(new Set(["release"]));
  });

  it("does not offer a Workboard approval when a workflow card lacks its ephemeral prerequisite", () => {
    const withPrerequisite = { ...workflow, steps: workflow.steps.map((step) => step.id === "release" ? { ...step, needs: ["plan", "look"] } : step) };
    const held = { ...card(1, "release", "blocked"), labels: workflowCardLabels(withPrerequisite, "release", true), updatedAt: 41 };
    const latest = latestWorkflowCards("crew", [card(1, "plan", "done"), held]);
    expect(pendingWorkflowApprovals({ ...manifest, workflows: [withPrerequisite] }, latest)).toEqual([]);
  });

  it("allows a pre-card decision only before creation and retries only the unchanged held card", () => {
    const plan = card(1, "plan", "done");
    const held = { ...card(1, "release", "blocked"), labels: workflowCardLabels(workflow, "release", true), updatedAt: 41 };
    const state = workflowRunState(manifest, workflow, [plan, held]);
    const before = workflowRunState(manifest, workflow, [plan]);
    const allow = { step: "release", decision: "approved" as const, binding: approvalKey(approvalBinding(workflow, before, "release")) };
    expect(approvedSteps([allow], workflow, before)).toEqual(new Set(["release"]));
    expect(approvedSteps([allow], workflow, state)).toEqual(new Set());
    const [target] = pendingWorkflowApprovals(manifest, latestWorkflowCards("crew", [plan, held]));
    expect(target).toMatchObject({ run: 1, cardId: held.id, updatedAt: 41 });
    const decision = { ...allow, binding: approvalKey(target!) };
    expect(approvedSteps([decision], workflow, state)).toEqual(new Set(["release"]));
    for (const change of [{ id: "new" }, { updatedAt: 42 }, { labels: [] }]) {
      const changed = workflowRunState(manifest, workflow, [plan, { ...held, ...change }]);
      expect(approvedSteps([decision], workflow, changed)).toEqual(new Set());
    }
    expect(approvedSteps([decision], workflow, { ...state, run: 2 })).toEqual(new Set());
    expect(approvedSteps([decision], { ...workflow, name: "Changed" }, state)).toEqual(new Set());
    expect(approvedSteps([{ ...decision, binding: null }], workflow, state)).toEqual(new Set());
  });

  it("keeps approval titles within the host limit without truncating a surrogate pair", () => {
    expect(approvalTitle("a".repeat(120))).toHaveLength(80);
    expect(approvalTitle("🎬".repeat(60))).toEqual("Approve: " + "🎬".repeat(35));
  });
});

describe("readBoardCards through the gateway call", () => {
  it("reads every page of the board and starts no CLI process", async () => {
    const run = vi.fn(async () => ({ code: 0, stdout: "{}", stderr: "" }));
    const cursor = { position: 0, createdAt: 1, id: "b" };
    const callGateway = vi.fn(async (_method: string, params?: Record<string, unknown>) => params?.after
      ? { cards: [{ id: "b" }, { id: "c" }] }
      : { cards: [{ id: "a" }, { id: "b" }], nextCursor: cursor });
    const board = await readBoardCards(run, "crew", callGateway as never);
    expect(board).toEqual({ ok: true, cards: [{ id: "a" }, { id: "b" }, { id: "c" }] });
    expect(callGateway.mock.calls).toEqual([
      ["workboard.cards.list", { boardId: "crew" }],
      ["workboard.cards.list", { boardId: "crew", after: cursor }],
    ]);
    expect(run).not.toHaveBeenCalled();
  });

  it("answers with the error when the gateway call fails", async () => {
    const run = vi.fn(async () => ({ code: 0, stdout: "{}", stderr: "" }));
    const board = await readBoardCards(run, "crew", (async () => {
      throw new Error("gateway down");
    }) as never);
    expect(board).toEqual({ ok: false, errors: ["gateway down"] });
  });
});

describe("cancelling a held Workboard approval gate", () => {
  let ledger: Ledger;
  beforeEach(() => { ledger = openLedger(":memory:"); });
  afterEach(() => ledger.close());

  it("archives transitive downstream dependent cards so the run does not wedge", async () => {
    const flow = {
      id: "chain",
      steps: [
        { id: "gate", title: "Gate", runner: "lead", approval: { prompt: "Go?" } },
        { id: "build", title: "Build", runner: "lead", needs: ["gate"] },
        { id: "ship", title: "Ship", runner: "lead", needs: ["build"] },
      ],
    };
    const squad = { ...manifest, workflows: [flow] };
    const cards = flow.steps.map((s, idx) => ({
      id: `c-${s.id}`, status: idx === 0 ? "blocked" : "scheduled", updatedAt: 10 + idx,
      labels: workflowCardLabels(flow, s.id, idx === 0),
      metadata: { automation: { idempotencyKey: workflowCardKey("crew", "chain", 1, s.id) } },
    }));
    const archived: string[] = [];
    const workboard = {
      listCards: async () => ({ ok: true as const, value: cards }),
      archiveCard: async ({ id }: { id: string }) => { archived.push(id); return { ok: true as const }; },
    };
    const res = await runWorkflowApprove(
      { run: vi.fn(), getManifest: () => squad, workboard, ledger } as never,
      squad,
      { workflowId: "chain", stepId: "gate", run: 1, revision: workflowRevision(flow), cardId: "c-gate", updatedAt: 10 },
      false,
    );
    expect(res).toMatchObject({ ok: true, stepId: "gate", run: 1, archivedDependents: ["build", "ship"] });
    expect(archived).toEqual(["c-gate", "c-build", "c-ship"]);
  });

  it.each(["binding", "approval ID"])("resumes a partial cancellation only with its original %s", async (recovery) => {
    const flow = { id: "cancel-retry", steps: [
      { id: "gate", title: "Gate", runner: "lead", approval: { prompt: "Go?" } },
      { id: "build", title: "Build", runner: "lead", needs: ["gate"] },
    ] };
    const squad = { ...manifest, workflows: [flow] };
    const cards = flow.steps.map((step, index) => ({
      id: `retry-${step.id}`, status: index === 0 ? "blocked" : "scheduled", updatedAt: 10 + index,
      labels: workflowCardLabels(flow, step.id, index === 0),
      metadata: { archivedAt: undefined as number | undefined, automation: { idempotencyKey: workflowCardKey(squad.id, flow.id, 1, step.id) } },
    }));
    const archiveCard = vi.fn(async ({ id, expectedUpdatedAt }: { id: string; expectedUpdatedAt: number }) => {
      const card = cards.find((entry) => entry.id === id)!;
      if (id === "retry-build" && card.updatedAt === 11) card.updatedAt++;
      if (card.updatedAt !== expectedUpdatedAt) return { ok: false, errors: ["revision conflict"] };
      card.metadata.archivedAt = ++card.updatedAt;
      return { ok: true };
    });
    const deps = { run: vi.fn(), getManifest: () => squad, ledger, workboard: { listCards: async () => ({ ok: true, value: cards }), archiveCard } };
    const binding = { workflowId: flow.id, stepId: "gate", run: 1, revision: workflowRevision(flow), cardId: "retry-gate", updatedAt: 10 };
    await expect(runWorkflowApprove(deps as never, squad, binding, false)).resolves.toMatchObject({
      ok: false, errors: ["step build: revision conflict"],
    });
    await expect(runWorkflowApprove(deps as never, squad, { ...binding, updatedAt: 11 }, false)).resolves.toMatchObject({ ok: false });
    await expect(runWorkflowApprove(deps as never, squad, binding, true)).resolves.toMatchObject({ ok: false });
    const retry = { workflowId: flow.id, stepId: "gate", engine: "workboard", approved: false };
    const approvalId = workboardApprovalId(squad.id, binding);
    if (recovery === "approval ID") {
      await expect(runWorkflowApproveAction(deps as never, squad, {
        ...retry, approvalId: workboardApprovalId(squad.id, { ...binding, updatedAt: 11 }),
      })).resolves.toMatchObject({ ok: false });
      await expect(runWorkflowApproveAction(deps as never, squad, { ...retry, approvalId })).resolves.toMatchObject({
        ok: true, status: "cancelled", archivedDependents: ["build"],
      });
      await expect(runWorkflowApproveAction(deps as never, squad, { ...retry, approvalId })).resolves.toMatchObject({ ok: false });
    } else {
      await expect(runWorkflowApprove(deps as never, squad, binding, false)).resolves.toMatchObject({ ok: true, archivedDependents: ["build"] });
    }
    expect(archiveCard.mock.calls.flat()).toEqual([
      { id: "retry-gate", expectedUpdatedAt: 10 },
      { id: "retry-build", expectedUpdatedAt: 11 },
      { id: "retry-build", expectedUpdatedAt: 12 },
    ]);
  });
});
