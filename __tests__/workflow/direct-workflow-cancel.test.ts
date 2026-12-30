import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildLiveData } from "../../src/control-ui/data/live-data.js";
import { openLedger } from "../../src/ledger/store.js";
import { parseSquadManifest, type SquadWorkflow } from "../../src/manifest/squad-manifest.js";
import { createInternalBoardPort } from "../../src/workboard/adapters/index.js";
import {
  directRunsDir,
  loadDirectWorkflowRun,
  resumeDirectWorkflow,
  runDirectWorkflow,
} from "../../src/workflow/direct/direct-runner.js";
import {
  DIRECT_INTERRUPTED_MESSAGE,
  directRunBinding,
  type DirectWorkflowRunState,
} from "../../src/workflow/direct/direct-state.js";
import { DIRECT_WORKFLOW_CARD_LABEL } from "../../src/workflow/workflow-card-link.js";
import { guardWorkflowEdit } from "../../src/workflow/workflow-edit.js";
import { buildWorkflowStepCardSpec, isWorkflowApprovalHeld, workflowCardLabels } from "../../src/workflow/workflow-run.js";

const dirs: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  while (dirs.length) {
    await fs.rm(dirs.pop()!, { recursive: true, force: true });
  }
});

it("retires the Direct approval mirror when the budget is exhausted after resume preflight", async ({ onTestFinished }) => {
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-direct-budget-hold-"));
  dirs.push(stateDir);
  const parsed = parseSquadManifest({
    schemaVersion: 1, id: "ops", coordinator: { id: "lead" },
    sharedDir: path.join(stateDir, "shared"), privateRoot: path.join(stateDir, "private"),
    budget: { tokens: 10, period: "day" },
    workflows: [{ id: "ship", steps: [{ id: "deploy", title: "Deploy", runner: "lead", approval: { prompt: "Deploy?" } }] }],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  const { manifest } = parsed;
  const workflow = manifest.workflows![0]!;
  const ledger = openLedger(":memory:");
  onTestFinished(() => ledger.close());
  const run = vi.fn(async () => { throw new Error("Unexpected agent dispatch"); });
  const board = createInternalBoardPort({ stateDir: path.join(stateDir, "board"), run });
  const options = { stateDir, manifest, workflow, ledger, board, run };
  expect(await runDirectWorkflow(options)).toMatchObject({ status: "needs_approval", runId: "ship-r1" });
  expect(await board.listCards(manifest.id)).toMatchObject({ ok: true, value: [expect.objectContaining({ status: "blocked" })] });

  const upsertBoard = board.upsertBoard;
  const budgetRace = {
    ...board,
    async upsertBoard(spec: Parameters<typeof upsertBoard>[0]) {
      const at = Date.now();
      ledger.recordAgentRun({
        runId: "other", member: "lead", squadId: manifest.id, startedAt: at - 1_000, endedAt: at,
        success: true, inputTokens: 10, outputTokens: 0, tokens: 10, calls: 1,
      });
      return upsertBoard(spec);
    },
  };
  expect(await resumeDirectWorkflow({ ...options, board: budgetRace, runId: "ship-r1", approved: true }))
    .toMatchObject({ ok: false, errors: [expect.stringMatching(/over its budget/)] });
  expect(await loadDirectWorkflowRun(manifest.id, "ship-r1", stateDir)).toMatchObject({ status: "failed" });
  expect(run).not.toHaveBeenCalled();
  const cards = await board.listCards(manifest.id);
  if (!cards.ok) throw new Error(cards.errors.join("; "));
  expect(cards.value.some(isWorkflowApprovalHeld)).toBe(false);
  await expect(guardWorkflowEdit(manifest, { ...manifest, workflows: [] }, board, { directStateDir: stateDir })).resolves.toBeUndefined();
  manifest.budget!.tokens = 100;
  expect(await runDirectWorkflow(options)).toMatchObject({ status: "needs_approval", runId: "ship-r2" });
});

describe("cancelling an interrupted Direct workflow run", () => {
  it.each([false, true])("records 'Cancelled by operator.' on mirror cards after prior live recovery: %s", async (recoverOnRead) => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-direct-cancel-"));
    dirs.push(stateDir);
    vi.stubEnv("OPENCLAW_STATE_DIR", stateDir);
    const workflow: SquadWorkflow = {
      id: "ship",
      steps: [
        { id: "deploy", title: "Deploy build", runner: "lead" },
        { id: "verify", title: "Verify build", runner: "lead" },
      ],
    };
    const parsed = parseSquadManifest({
      schemaVersion: 1,
      id: "ops",
      sharedDir: path.join(stateDir, "shared"),
      privateRoot: path.join(stateDir, "private"),
      coordinator: { id: "lead", role: "coordinator" },
      workflows: [workflow],
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const manifest = parsed.manifest;
    const run = async () => { throw new Error("No agent step should run when cancelling"); };
    const board = createInternalBoardPort({ stateDir: path.join(stateDir, "board"), run });

    const built = buildWorkflowStepCardSpec({
      manifest,
      workflow,
      step: workflow.steps[0]!,
      run: 1,
      engine: "direct",
    });
    if (!built.ok) throw new Error(built.errors.join("; "));
    const created = await board.createCard({
      ...built.spec,
      status: "running",
      labels: [...workflowCardLabels(workflow, "deploy", false), DIRECT_WORKFLOW_CARD_LABEL],
    });
    if (!created.ok) throw new Error(created.errors.join("; "));
    const verify = buildWorkflowStepCardSpec({ manifest, workflow, step: workflow.steps[1]!, run: 1, engine: "direct" });
    if (!verify.ok) throw new Error(verify.errors.join("; "));
    const blocked = await board.createCard({ ...verify.spec, status: "blocked" });
    if (!blocked.ok) throw new Error(blocked.errors.join("; "));
    const marked = await board.updateCard({
      id: blocked.value.cardId,
      patch: { metadata: { automation: { summary: "Verification failed." } } },
    });
    if (!marked.ok) throw new Error(marked.errors.join("; "));

    // Persist a Direct checkpoint whose owner process has exited (dead pid), matching an interrupted run.
    const runsDir = directRunsDir(manifest.id);
    await fs.mkdir(runsDir, { recursive: true });
    const checkpoint: DirectWorkflowRunState = {
      runId: "ship-r1",
      squadId: manifest.id,
      workflowId: workflow.id,
      ...directRunBinding(manifest, workflow),
      run: 1,
      status: "running",
      ownerPid: 999_999_999,
      ownerStartedAt: 1,
      approvedSteps: [],
      steps: {},
      createdAt: 1_000,
      updatedAt: 1_000,
    };
    await fs.writeFile(path.join(runsDir, "ship-r1.json"), JSON.stringify(checkpoint, null, 2));

    if (recoverOnRead) {
      const live = await buildLiveData(manifest, {}, { run, workboard: board });
      expect(live.interruptedDirectRuns).toEqual([{ workflowId: "ship", runId: "ship-r1", run: 1 }]);
      expect(await board.showCard(created.value.cardId)).toMatchObject({
        ok: true, value: { status: "blocked", metadata: { automation: { summary: DIRECT_INTERRUPTED_MESSAGE } } },
      });
    }

    const result = await resumeDirectWorkflow({
      manifest,
      workflow,
      runId: "ship-r1",
      approved: false,
      run,
      board,
      now: () => 2_000,
    });
    expect(result).toMatchObject({ ok: true, engine: "direct", status: "cancelled", runId: "ship-r1" });

    const card = await board.showCard(created.value.cardId);
    if (!card.ok) throw new Error(card.errors.join("; "));
    expect(card.value.status).toBe("blocked");
    const summary = (card.value.metadata as { automation?: { summary?: string } } | undefined)?.automation?.summary;
    expect(summary).toBe("Cancelled by operator.");
    expect(summary).not.toBe(DIRECT_INTERRUPTED_MESSAGE);
    expect(await board.showCard(blocked.value.cardId)).toMatchObject({
      ok: true, value: { status: "blocked", metadata: { automation: { summary: "Verification failed." } } },
    });

    const saved = await loadDirectWorkflowRun(manifest.id, "ship-r1");
    expect(saved?.status).toBe("cancelled");
  });
});
