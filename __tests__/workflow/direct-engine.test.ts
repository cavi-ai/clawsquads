import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { openLedger, type Ledger } from "../../src/ledger/store.js";
import { runWorkflowApproveAction, runWorkflowEngineRun, runWorkflowStartAction } from "../../src/actions/workflow-actions.js";
import { parseSquadManifest, type SquadManifest, type SquadWorkflow } from "../../src/manifest/squad-manifest.js";
import {
  directRunsDir,
  directStepSessionKey,
  latestDirectRunNumber,
  loadDirectWorkflowRun,
  resumeDirectWorkflow,
  runDirectWorkflow,
} from "../../src/workflow/direct/direct-runner.js";
import { isWorkflowApprovalHeld, workflowCardKey, workflowCardLabels } from "../../src/workflow/workflow-run.js";
import { directEngineAdapter } from "../../src/workflow/adapters/direct-adapter.js";
import { bindingFor } from "../../src/workflow/approval-prompt.js";
import { openclawCliRunner } from "../../src/runners/claws-add-runner.js";
import { readDirectRunCheckpoints } from "../../src/workflow/direct/direct-state.js";
import { guardWorkflowEdit } from "../../src/workflow/workflow-edit.js";
import { renderSquadPipeline, validateSquadPipeline } from "../../src/workflow/lobster/lobster-pipeline.js";
import { resumeSquadLobsterWorkflow, runSquadLobsterWorkflow } from "../../src/workflow/lobster/lobster-runner.js";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { createInternalBoardPort } from "../../src/workboard/adapters/index.js";
import { harness } from "../helpers/panel-actions-harness.js";
import { createStaticRegistry } from "../helpers/static-registry.js";

const dirs: string[] = [];
const ledgers: Ledger[] = [];

afterEach(async () => {
  for (const ledger of ledgers.splice(0)) ledger.close();
  while (dirs.length) {
    const dir = dirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

function squad(overrides: Record<string, unknown> = {}): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "os-squad",
    sharedDir: "/tmp/os-squad/shared",
    privateRoot: "/tmp/os-squad/private",
    coordinator: { id: "lead", role: "coordinator" },
    specialists: [{ id: "builder", role: "engineer", domain: "code" }],
    sandbox: { enabled: true, backend: "openshell" },
    ...overrides,
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

function agentOk(text: string): ClawCommandResult {
  return {
    code: 0,
    stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text }] } }),
    stderr: "",
  };
}

describe("direct workflow engine (zero Workboard dependency)", () => {
  it("keeps paused runs routed to the verified conversation that started each one", async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-direct-routes-"));
    dirs.push(stateDir);
    vi.stubEnv("OPENCLAW_STATE_DIR", stateDir);
    const ledger = openLedger(":memory:");
    ledgers.push(ledger);
    try {
      const workflow: SquadWorkflow = { id: "routed", steps: [
        { id: "publish", title: "Publish", runner: "lead", approval: { prompt: "Publish?" } },
      ] };
      const manifest = squad({ workflows: [workflow] });
      const one = { agentId: "lead", sessionId: "first", sessionKey: "agent:lead:main", lifecycleRevision: "first-revision" };
      const two = { ...one, sessionId: "second", sessionKey: "agent:lead:second", lifecycleRevision: "second-revision", localOnly: true };
      const { deps } = harness({ ledger, run: async () => agentOk("done") }, manifest);
      await expect(runWorkflowStartAction({ ...deps, authorizeAssignment: async () => one }, manifest, {
        workflowId: workflow.id, engine: "direct",
      })).resolves.toMatchObject({ ok: true, status: "needs_approval" });
      await expect(runWorkflowStartAction({ ...deps, authorizeAssignment: async () => two }, manifest, {
        workflowId: workflow.id, engine: "direct",
      })).resolves.toMatchObject({ ok: false, errors: [expect.stringContaining("routed-r1")] });
      await expect(runWorkflowApproveAction(deps, manifest, {
        workflowId: workflow.id, engine: "direct", runId: "routed-r1", stepId: "publish", approve: false,
      })).resolves.toMatchObject({ ok: true, status: "cancelled" });
      await expect(runWorkflowStartAction({ ...deps, authorizeAssignment: async () => two }, manifest, {
        workflowId: workflow.id, engine: "direct",
      })).resolves.toMatchObject({ ok: true, status: "needs_approval" });
      const notices = ledger.notificationState()!;
      expect(notices.directRunTarget(manifest.id, "routed-r1")).toEqual({ ...one, localOnly: false });
      expect(notices.directRunTarget(manifest.id, "routed-r2")).toEqual(two);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each(["direct", "lobster"])("checks the home policy before dispatching a shared runner via %s", async (engine) => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-shared-direct-"));
    dirs.push(stateDir);
    const workflow: SquadWorkflow = { id: "shared", steps: [{ id: "research", title: "Research", runner: "researcher" }] };
    const manifest = squad({ sharedDir: path.join(stateDir, "shared"), workflows: [workflow], sharedMembers: [{ id: "researcher", homeSquad: "services" }] });
    const home = squad({ id: "services", coordinator: { id: "researcher", sharedWith: ["os-squad"] }, specialists: [] });
    const entry = { id: "services", path: "/services/squad.json", manifest: home };
    const calls: string[][] = [];
    const run = async (argv: string[]) => { calls.push(argv); return agentOk("done"); };
    const start = (registry: ReturnType<typeof createStaticRegistry>) => engine === "direct"
      ? runDirectWorkflow({ manifest, workflow, registry, stateDir, run })
      : runSquadLobsterWorkflow({ manifest, workflow, registry, stateDir, direct: true, approvals: { run } });
    const revoked = { ...home, coordinator: { ...home.coordinator, sharedWith: ["other"] } };
    expect(await start(createStaticRegistry([{ ...entry, manifest: revoked }]))).toMatchObject({
      ok: false, errors: [expect.stringMatching(/researcher.*not authorized/)],
    });
    expect(calls).toEqual([]);
    const result = await start(createStaticRegistry([entry]));
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.slice(0, 3)).toEqual(["agent", "--agent", "researcher"]);
  });

  describe.each(["CLI", "panel"])("token budgets (%s)", (source) => {
    const NOW = source === "panel" ? Date.now() - 48 * 60 * 60 * 1_000 : Date.now();
    async function budgeted(steps: SquadWorkflow["steps"]) {
      const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-direct-budget-"));
      dirs.push(stateDir);
      const workflow: SquadWorkflow = { id: "ship", steps };
      const manifest = squad({ sharedDir: path.join(stateDir, "shared"), workflows: [workflow], budget: { tokens: 100, period: "day" } });
      const ledger = openLedger(path.join(stateDir, "ledger.sqlite"));
      ledgers.push(ledger);
      const calls: string[][] = [];
      const run = async (argv: string[]) => { calls.push(argv); return agentOk("done"); };
      const spend = (tokens: number) => ledger.recordAgentRun({
        runId: `spent-${tokens}`, member: "builder", squadId: manifest.id, startedAt: NOW - 2_000, endedAt: NOW - 1_000,
        success: true, inputTokens: tokens, outputTokens: 0, tokens, calls: 1,
      });
      const deps = source === "panel"
        ? { panelDeps: harness({ run, ledger, now: () => NOW, boardStateDir: path.join(stateDir, "boards") }, manifest).deps }
        : { args: { ledger }, board: createInternalBoardPort({ manifest, stateDir: path.join(stateDir, "boards"), run }) };
      return { context: { manifest, workflow, run, stateDir, ...deps }, calls, spend };
    }

    it("refuses to start a run once the squad budget is spent", async () => {
      const { context, calls, spend } = await budgeted([{ id: "build", title: "Build", runner: "builder" }]);
      spend(150);
      const result = await directEngineAdapter.run(context);
      expect(result).toMatchObject({ ok: false, errors: [expect.stringContaining("Squad os-squad is over its budget")] });
      expect(calls).toEqual([]);
      expect(await latestDirectRunNumber(context.manifest.id, context.workflow.id, context.stateDir)).toBe(0);
    });

    it("stops before the next wave when the first wave exhausts the budget", async () => {
      const { context, calls, spend } = await budgeted([
        { id: "build", title: "Build", runner: "builder" },
        { id: "ship", title: "Ship", runner: "lead", needs: ["build"] },
      ]);
      const result = await directEngineAdapter.run({ ...context, run: async (argv) => {
        const reply = await context.run(argv);
        if (argv[0] === "agent") spend(100);
        return reply;
      } });
      expect(result).toMatchObject({ ok: false, errors: [expect.stringContaining("Squad os-squad is over its budget")] });
      expect(calls.filter(args => args[0] === "agent")).toHaveLength(1);
      const saved = await loadDirectWorkflowRun(context.manifest.id, "ship-r1", context.stateDir);
      expect(saved).toMatchObject({ status: "failed", steps: { build: { status: "done" } } });
      expect(saved?.steps).not.toHaveProperty("ship");
    });

    it("keeps an approved step held once the squad budget is spent", async () => {
      const { context, calls, spend } = await budgeted([
        { id: "build", title: "Build", runner: "builder", approval: { prompt: "Ship it?" } },
      ]);
      const paused = await directEngineAdapter.run(context);
      expect(paused, JSON.stringify(paused)).toMatchObject({ ok: true, status: "needs_approval" });
      const runId = (paused as { runId: string }).runId;
      spend(150);
      const resumed = await directEngineAdapter.resume!({ ...context, stepId: "build", approved: true, args: { ...context.args, runId } });
      expect(resumed).toMatchObject({ ok: false, errors: [expect.stringContaining("Squad os-squad is over its budget")] });
      expect(calls).toEqual([]);
      expect(await loadDirectWorkflowRun(context.manifest.id, runId, context.stateDir)).toMatchObject({ status: "needs_approval" });
    });
  });

  it("rejects a project that requires a worktree before calling an agent", async () => {
    const workflow: SquadWorkflow = { id: "isolated", project: "repo", steps: [{ id: "write", title: "Write", runner: "lead" }] };
    const manifest = squad({ workflows: [workflow], projects: [{ id: "repo", path: "/tmp/sample-repo", isolate: "worktree" }] });
    const run = async () => { throw new Error("unexpected agent dispatch"); };
    expect(await runDirectWorkflow({ manifest, workflow, run })).toMatchObject({
      ok: false, errors: [expect.stringContaining("requires worktree isolation")],
    });
  });

  it.each([
    { steps: [], error: /no steps/ },
    { steps: [{ id: "start", title: "Start", runner: "lead" }, { id: "end", title: "End", runner: "missing" }], error: /missing/ },
  ])("rejects invalid steps consistently before dispatch ($error)", async ({ steps, error }) => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-direct-preflight-"));
    dirs.push(stateDir);
    const workflow: SquadWorkflow = { id: "check", steps };
    const manifest = squad({ workflows: [workflow] });
    const calls: string[][] = [];
    const run = async (argv: string[]) => { calls.push(argv); return agentOk("done"); };
    const result = await runDirectWorkflow({ manifest, workflow, run, stateDir });
    expect(calls).toHaveLength(0);
    expect(result).toMatchObject({ ok: false, errors: [expect.stringMatching(error)] });
    expect(directEngineAdapter.validate(manifest, workflow)).toMatchObject({ ok: false, errors: [expect.stringMatching(error)] });
  });

  it("honors a gate and propagates the result for a valid step named constructor", async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-direct-id-"));
    dirs.push(stateDir);
    const workflow: SquadWorkflow = {
      id: "prepare",
      steps: [
        { id: "constructor", title: "Build", runner: "builder", approval: { prompt: "Build?" } },
        { id: "review", title: "Review", runner: "lead", needs: ["constructor"] },
      ],
    };
    const calls: string[][] = [];
    const run = async (argv: string[]) => { calls.push(argv); return agentOk("compiled"); };
    const options = { manifest: squad({ workflows: [workflow] }), workflow, run, stateDir };
    expect(await runDirectWorkflow(options)).toMatchObject({ status: "needs_approval", pendingApprovals: [{ stepId: "constructor" }] });
    expect(calls).toHaveLength(0);
    expect(await resumeDirectWorkflow({ ...options, runId: "prepare-r1", approved: true, stepId: "constructor" }))
      .toMatchObject({ status: "ok", completedSteps: ["constructor", "review"] });
    expect(calls[1]![calls[1]!.indexOf("--message") + 1]).toContain("constructor: compiled");
  });

  it("checks a CLI run-only cancellation against an opening prompt without choosing an ambiguous approval", async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-direct-review-"));
    dirs.push(stateDir);
    const ledger = openLedger(path.join(stateDir, "ledger.sqlite"));
    ledgers.push(ledger);
    const workflow: SquadWorkflow = { id: "publish", steps: [
      { id: "check", title: "Check", runner: "builder", approval: { prompt: "Check?" } },
      { id: "send", title: "Send", runner: "lead", needs: ["check"], approval: { prompt: "Send?" } },
    ] };
    const manifest = squad({ workflows: [workflow], sandbox: { enabled: false } });
    const context = { manifest, workflow, stateDir, run: openclawCliRunner() };
    expect(await runDirectWorkflow(context)).toMatchObject({ status: "needs_approval" });
    const [gate] = (await readDirectRunCheckpoints(manifest, stateDir)).approvals;
    if (!gate) throw new Error("Expected a saved approval");
    const notices = ledger.notificationState()!;
    const now = Date.now();
    expect(notices.reserve(bindingFor(manifest.id, gate), now + 60_000, now)).toBe(true);
    const resume = (approved: boolean) => directEngineAdapter.resume!({
      ...context, approved, args: { runId: gate.runId, ledger },
    });
    expect(await resume(true)).toMatchObject({ ok: false, errors: [expect.stringContaining("multiple gates")] });
    expect(await resume(false)).toMatchObject({ ok: false, errors: [expect.stringContaining("request is opening")] });
    expect(await loadDirectWorkflowRun(manifest.id, gate.runId, stateDir))
      .toMatchObject({ status: "needs_approval", pendingApproval: { stepId: "check" } });
  });

  it("requires an explicit gate for multi-approval runs, including retries", async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-direct-gates-"));
    dirs.push(stateDir);
    const workflow: SquadWorkflow = { id: "review", steps: [
      { id: "build", title: "Build", runner: "builder", approval: { prompt: "Build?" } },
      { id: "plan", title: "Plan", runner: "lead", approval: { prompt: "Plan?" } },
    ] };
    const options = { manifest: squad({ workflows: [workflow] }), workflow, stateDir,
      run: async () => { throw new Error("unexpected dispatch"); } };
    const decision = { ...options, runId: "review-r1", approved: true };
    expect(await runDirectWorkflow(options)).toMatchObject({ status: "needs_approval" });
    expect(await resumeDirectWorkflow(decision)).toMatchObject({ ok: false, errors: [expect.stringContaining("step")] });
    const first = { ...decision, stepId: "build" };
    expect(await resumeDirectWorkflow(first)).toMatchObject({ pendingApprovals: [{ stepId: "plan" }] });
    expect(await resumeDirectWorkflow(first)).toMatchObject({ ok: false });
    expect(await resumeDirectWorkflow(decision)).toMatchObject({ ok: false });
    expect(await loadDirectWorkflowRun(options.manifest.id, decision.runId, stateDir))
      .toMatchObject({ approvedSteps: ["build"], pendingApproval: { stepId: "plan" }, steps: {} });
  });

  it("resumes a single standing gate by run ID when a manual step also declares approval", async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-direct-manual-gate-"));
    dirs.push(stateDir);
    const workflow: SquadWorkflow = { id: "review", steps: [
      { id: "build", title: "Build", runner: "builder", approval: { prompt: "Build?" } },
      { id: "check", title: "Check", runner: "qa-pass", approval: { prompt: "Check?" } },
    ] };
    const manifest = squad({ workflows: [workflow], ephemerals: [{ id: "qa-pass", purpose: "Review the build" }] });
    const options = { manifest, workflow, stateDir, run: async () => agentOk("done") };
    expect(await runDirectWorkflow(options)).toMatchObject({ status: "needs_approval", pendingApprovals: [{ stepId: "build" }] });
    expect(await resumeDirectWorkflow({ ...options, runId: "review-r1", approved: true }))
      .toMatchObject({ ok: true, steps: { build: { status: "done" }, check: { status: "skipped" } } });
  });

  it("approves only pending Direct dispatches and skips manual profiles through the panel", async () => {
    const workflow: SquadWorkflow = { id: "mixed-roster", steps: [
      { id: "build", title: "Build", runner: "builder" },
      { id: "review", title: "Review", runner: "lead", needs: ["build"], approval: { prompt: "Review?" } },
      { id: "check", title: "Check", runner: "qa-pass", needs: ["review"] },
    ] };
    const manifest = squad({ workflows: [workflow], ephemerals: [{ id: "qa-pass", purpose: "Review the build" }] });
    let agents = [{ id: "lead" }];
    const dispatched: string[] = [];
    const { deps } = harness({
      readHostConfig: () => ({ agents: { list: agents } }),
      run: async (argv) => {
        dispatched.push(argv[argv.indexOf("--agent") + 1]!);
        return agentOk("done");
      },
    }, manifest);
    const args = { workflowId: workflow.id, engine: "direct" };
    await expect(runWorkflowEngineRun(deps, manifest, args))
      .resolves.toMatchObject({ ok: false, errors: [expect.stringMatching(/step build:.*builder.*no longer configured/)] });
    expect(dispatched).toEqual([]);

    agents = [{ id: "lead" }, { id: "builder" }];
    const paused = await runWorkflowStartAction(deps, manifest, args);
    expect(paused).toMatchObject({ ok: true, status: "needs_approval", pendingApprovals: [{ stepId: "review" }] });
    if (!paused.ok || typeof paused.runId !== "string") throw new Error("Expected a paused Direct run");
    const approval = { ...args, runId: paused.runId, stepId: "review" };
    agents = [{ id: "builder" }];
    await expect(runWorkflowApproveAction(deps, manifest, approval))
      .resolves.toMatchObject({ ok: false, errors: [expect.stringMatching(/step review:.*lead.*no longer configured/)] });
    expect(dispatched).toEqual(["builder"]);

    agents = [{ id: "lead" }];
    await expect(runWorkflowApproveAction(deps, manifest, approval)).resolves.toMatchObject({
      ok: true, status: "ok", completedSteps: ["build", "review"], guidance: [{ stepId: "check", runner: "qa-pass" }],
    });
    expect(dispatched).toEqual(["builder", "lead"]);
  });

  it("marks a moved project stale and permits only cancellation", async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-direct-project-"));
    dirs.push(stateDir);
    const workflow: SquadWorkflow = { id: "ship", project: "repo", steps: [
      { id: "go", title: "Deploy", runner: "lead", approval: { prompt: "Deploy?" } },
    ] };
    const project = (dir: string) => squad({ workflows: [workflow], projects: [{ id: "repo", path: path.join(stateDir, dir) }] });
    const options = { manifest: project("before"), workflow, stateDir, run: async () => agentOk("unexpected") };
    expect(await runDirectWorkflow(options)).toMatchObject({ status: "needs_approval" });
    expect((await readDirectRunCheckpoints(options.manifest, stateDir)).approvals[0]?.stale).toBe(false);
    const changed = { ...options, manifest: project("after"), runId: "ship-r1", stepId: "go" };
    expect((await readDirectRunCheckpoints(changed.manifest, stateDir)).approvals[0]?.stale).toBe(true);
    expect(await resumeDirectWorkflow({ ...changed, approved: true })).toMatchObject({ ok: false, errors: [expect.stringContaining("changed")] });
    expect(await resumeDirectWorkflow({ ...changed, approved: false })).toMatchObject({ status: "cancelled", steps: {} });
  });

  it("leaves a Workboard hold untouched when the matching Direct mirror was archived", async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-engine-holds-"));
    dirs.push(stateDir);
    const workflow: SquadWorkflow = { id: "ship", steps: [
      { id: "go", title: "Deploy", runner: "lead", approval: { prompt: "Deploy?" } },
    ] };
    const manifest = squad({ workflows: [workflow] });
    const run = async () => { throw new Error("No step should run"); };
    const board = createInternalBoardPort({ stateDir: path.join(stateDir, "board"), run });
    const options = { manifest, workflow, run, stateDir, board };
    expect(await runDirectWorkflow(options)).toMatchObject({ status: "needs_approval", run: 1 });
    const listed = await board.listCards(manifest.id);
    if (!listed.ok) throw new Error(listed.errors.join("\n"));
    expect(listed.value).toHaveLength(1);
    expect(await board.archiveCard({ id: String(listed.value[0]!.id) })).toMatchObject({ ok: true });
    const other = await board.createCard({
      boardId: manifest.id, agentId: "lead", title: "Deploy", priority: "normal", status: "blocked",
      idempotencyKey: workflowCardKey(manifest.id, workflow.id, 1, "go"),
      labels: workflowCardLabels(workflow, "go", true),
    });
    if (!other.ok) throw new Error(other.errors.join("\n"));
    const before = await board.showCard(other.value.cardId);
    expect(before.ok && isWorkflowApprovalHeld(before.value)).toBe(true);
    expect(await resumeDirectWorkflow({ ...options, runId: "ship-r1", stepId: "go", approved: false }))
      .toMatchObject({ status: "cancelled" });
    expect(await board.showCard(other.value.cardId)).toEqual(before);
  });

  it("keeps only the current approval held when several steps share a wave", async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-direct-peers-"));
    dirs.push(stateDir);
    const workflow: SquadWorkflow = {
      id: "review",
      steps: [
        { id: "build", title: "Build", runner: "builder", approval: { prompt: "Build?" } },
        { id: "plan", title: "Plan", runner: "lead", approval: { prompt: "Plan?" } },
      ],
    };
    const manifest = squad({ workflows: [workflow] });
    const calls: string[][] = [];
    const run = async (argv: string[]) => { calls.push(argv); return agentOk("done"); };
    const board = createInternalBoardPort({ stateDir: path.join(stateDir, "board"), run });
    const options = { manifest, workflow, run, stateDir, board };
    const heldTitles = async () => {
      const cards = await board.listCards(manifest.id);
      if (!cards.ok) throw new Error(cards.errors.join("\n"));
      return cards.value.filter(isWorkflowApprovalHeld).map(card => card.title);
    };
    expect(await runDirectWorkflow(options)).toMatchObject({ status: "needs_approval" });
    expect(await heldTitles()).toEqual(["Build"]);
    expect(await resumeDirectWorkflow({ ...options, runId: "review-r1", stepId: "build", approved: true }))
      .toMatchObject({ status: "needs_approval", pendingApprovals: [{ stepId: "plan" }] });
    expect(await heldTitles()).toEqual(["Plan"]);
    expect(await resumeDirectWorkflow({ ...options, runId: "review-r1", stepId: "plan", approved: false }))
      .toMatchObject({ status: "cancelled" });
    expect(await heldTitles()).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("does not let a late hold update reopen an already approved step", async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-direct-race-"));
    dirs.push(stateDir);
    const workflow: SquadWorkflow = { id: "ship", steps: [{ id: "plan", title: "Plan", runner: "lead", approval: { prompt: "Plan?" } }] };
    const manifest = squad({ workflows: [workflow] });
    const run = async () => agentOk("done");
    const board = createInternalBoardPort({ stateDir: path.join(stateDir, "board"), run });
    const options = { manifest, workflow, run, stateDir, board };
    const holding = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const paused = runDirectWorkflow({ ...options, board: { ...board, async updateCard(update) {
      holding.resolve();
      await release.promise;
      return board.updateCard(update);
    } } });
    await Promise.race([holding.promise, paused.then(() => { throw new Error("No held card"); })]);
    const resumed = resumeDirectWorkflow({ ...options, runId: "ship-r1", stepId: "plan", approved: true });
    const timer = setTimeout(() => release.resolve(), 250);
    try {
      expect(await resumed).toMatchObject({ status: "ok" });
    } finally {
      clearTimeout(timer);
      release.resolve();
      await paused;
    }
    expect(await board.listCards(manifest.id)).toMatchObject({ ok: true, value: [{ status: "done" }] });
  });

  it("runs parallel waves via openclaw agent with non-main keys and propagates prior outputs", async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-direct-"));
    dirs.push(stateDir);
    const workflow: SquadWorkflow = {
      id: "ship",
      steps: [
        { id: "constructor", title: "Write spec", runner: "lead" },
        { id: "assets", title: "Prep assets", runner: "builder" },
        { id: "build", title: "Implement", runner: "builder", needs: ["constructor", "assets"] },
      ],
    };
    const calls: string[][] = [];
    const res = await runDirectWorkflow({
      manifest: squad(),
      workflow,
      stateDir,
      hostConfig: { plugins: { entries: { workboard: { enabled: false } } } },
      run: async (argv) => {
        calls.push(argv);
        const key = argv[argv.indexOf("--session-key") + 1]!;
        return agentOk(`done:${key}`);
      },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.status).toBe("ok");
    expect(res.completedSteps.sort()).toEqual(["assets", "build", "constructor"]);
    expect(calls).toHaveLength(3);
    expect(calls.every((argv) => argv[0] === "agent")).toBe(true);
    const buildCall = calls.find((argv) => argv[argv.indexOf("--session-key") + 1] === directStepSessionKey("os-squad", "ship", 1, "build"))!;
    const buildMsg = buildCall[buildCall.indexOf("--message") + 1]!;
    expect(buildMsg).toContain(`done:${directStepSessionKey("os-squad", "ship", 1, "constructor")}`);
    expect(buildMsg).toContain(`done:${directStepSessionKey("os-squad", "ship", 1, "assets")}`);
    expect(buildMsg).not.toContain("workboard_complete");
    expect(calls.some((argv) => argv.some((part) => part.includes("workboard")))).toBe(false);
  });

  it("pauses at approval gates, persists state, resumes on approve, and cancels on reject", async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-direct-gate-"));
    dirs.push(stateDir);
    const workflow: SquadWorkflow = {
      id: "release",
      steps: [
        { id: "draft", title: "Draft notes", runner: "lead" },
        { id: "publish", title: "Publish", runner: "builder", needs: ["draft"], approval: { prompt: "Ship it?" } },
      ],
    };
    const run = async (argv: string[]) => agentOk(`ok:${argv[argv.indexOf("--session-key") + 1]}`);
    const paused = await runDirectWorkflow({ manifest: squad(), workflow, stateDir, run });
    expect(paused).toMatchObject({
      ok: true,
      engine: "direct",
      status: "needs_approval",
      runId: "release-r1",
      pendingApprovals: [{ stepId: "publish", prompt: "Ship it?" }],
    });
    const saved = await loadDirectWorkflowRun("os-squad", "release-r1", stateDir);
    expect(saved?.status).toBe("needs_approval");
    const changed = { ...workflow, steps: workflow.steps.map((step) =>
      step.id === "publish" ? { ...step, title: "Publish a different release" } : step) };
    expect(await resumeDirectWorkflow({ manifest: squad(), workflow: changed, run, stateDir,
      runId: "release-r1", stepId: "publish", approved: true }))
      .toMatchObject({ ok: false, errors: [expect.stringContaining("workflow changed")] });
    expect(await resumeDirectWorkflow({ manifest: squad({ specialists: [] }), workflow, run, stateDir,
      runId: "release-r1", stepId: "publish", approved: true }))
      .toMatchObject({ ok: false, errors: [expect.stringContaining("builder")] });
    expect(await loadDirectWorkflowRun("os-squad", "release-r1", stateDir))
      .toMatchObject({ status: "needs_approval", approvedSteps: [], pendingApproval: { stepId: "publish" } });

    const resumed = await resumeDirectWorkflow({
      manifest: squad(),
      workflow,
      runId: "release-r1",
      stepId: "publish",
      approved: true,
      stateDir,
      run,
    });
    expect(resumed).toMatchObject({ ok: true, status: "ok", completedSteps: ["draft", "publish"] });

    const paused2 = await runDirectWorkflow({ manifest: squad(), workflow, stateDir, run });
    expect(paused2).toMatchObject({ ok: true, status: "needs_approval", runId: "release-r2" });
    const cancelled = await resumeDirectWorkflow({
      manifest: squad(),
      workflow,
      runId: "release-r2",
      stepId: "publish",
      approved: false,
      stateDir,
      run,
    });
    expect(cancelled).toMatchObject({ ok: true, status: "cancelled", runId: "release-r2" });
  });

  it("runs without mirrors when a board was unavailable during allocation", async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-direct-board-offline-"));
    dirs.push(stateDir);
    const manifest = squad();
    const workflow: SquadWorkflow = { id: "offline", steps: [{ id: "plan", title: "Plan", runner: "lead", approval: { prompt: "Start?" } }] };
    const run = async () => agentOk("done");
    const board = createInternalBoardPort({ stateDir: path.join(stateDir, "board"), run });
    const options = { manifest, workflow, stateDir, run, board };
    const start = await runDirectWorkflow({ ...options, board: { ...board, listCards: async () => ({ ok: false, kind: "unreadable", errors: ["Board unavailable"] }) } });
    expect(start).toMatchObject({ ok: true, status: "needs_approval", runId: "offline-r1" });
    expect(await resumeDirectWorkflow({ ...options, runId: "offline-r1", approved: true })).toMatchObject({ ok: true, status: "ok" });
    expect(await board.listCards(manifest.id)).toMatchObject({ ok: true, value: [] });
  });

  it.each(["{", "null", JSON.stringify({ squadId: "os-squad", runId: "ship-r1", workflowId: "other", run: 1, status: "ok" })])(
    "blocks starts and edits only for the workflow with unverifiable checkpoint %s", async (contents) => {
      const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-direct-damaged-"));
      dirs.push(stateDir);
      const workflow: SquadWorkflow = { id: "ship", steps: [{ id: "plan", title: "Plan", runner: "lead" }] };
      const other = { ...workflow, id: "ship-r2" };
      const manifest = squad({ workflows: [workflow, other] });
      const dir = directRunsDir(manifest.id, stateDir);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, "ship-r1.json"), contents);
      const run = vi.fn(async () => agentOk("done"));
      const board = createInternalBoardPort({ stateDir: path.join(stateDir, "boards"), run });
      const options = { manifest, workflow, stateDir, run, board };
      expect(await runDirectWorkflow(options)).toMatchObject({ ok: false, errors: [expect.stringMatching(/verify.*ship-r1/i)] });
      await expect(guardWorkflowEdit(manifest, { ...manifest, workflows: [other] }, board, { directStateDir: stateDir }))
        .rejects.toThrow(/verify.*ship-r1/i);
      expect(await fs.readdir(dir)).toEqual(["ship-r1.json"]);
      expect(await fs.readFile(path.join(dir, "ship-r1.json"), "utf8")).toBe(contents);
      expect(run).not.toHaveBeenCalled();
      expect(await runDirectWorkflow({ ...options, workflow: other })).toMatchObject({ ok: true, runId: "ship-r2-r1" });
    });

  it("moves terminal checkpoints out of live reads and keeps approvals visible beside damaged files", async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-direct-history-"));
    dirs.push(stateDir);
    const workflow: SquadWorkflow = { id: "queue", steps: [{ id: "plan", title: "Plan", runner: "lead", approval: { prompt: "Start?" } }] };
    const manifest = squad({ workflows: [workflow] });
    const options = { manifest, workflow, stateDir, run: async () => agentOk("done") };
    expect(await runDirectWorkflow(options)).toMatchObject({ runId: "queue-r1", status: "needs_approval" });
    expect(await resumeDirectWorkflow({ ...options, runId: "queue-r1", approved: true })).toMatchObject({ status: "ok" });
    const dir = directRunsDir(manifest.id, stateDir);
    expect(await fs.readdir(dir)).toEqual(["history"]);
    const completed = await loadDirectWorkflowRun(manifest.id, "queue-r1", stateDir);
    expect(completed).toMatchObject({ status: "ok" });
    // Simulate a completed checkpoint from the previous flat layout.
    await fs.rename(path.join(dir, "history", "queue-r1.json"), path.join(dir, "queue-r1.json"));
    expect(await runDirectWorkflow(options)).toMatchObject({ runId: "queue-r2", status: "needs_approval" });
    await fs.writeFile(path.join(dir, "damaged-r1.json"), "{");
    expect(await readDirectRunCheckpoints(manifest, stateDir)).toMatchObject({ approvals: [{ runId: "queue-r2" }] });
    expect(await fs.readdir(path.join(dir, "history"))).toEqual(["queue-r1.json"]);
    expect(await readDirectRunCheckpoints(manifest, stateDir)).toMatchObject({ approvals: [{ runId: "queue-r2" }] });
    expect(await latestDirectRunNumber(manifest.id, workflow.id, stateDir)).toBe(2);
  });

  it("reports step failures without marking downstream waves complete", async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-direct-fail-"));
    dirs.push(stateDir);
    const workflow: SquadWorkflow = {
      id: "broken",
      steps: [
        { id: "one", title: "Step one", runner: "lead" },
        { id: "two", title: "Step two", runner: "builder", needs: ["one"] },
      ],
    };
    const res = await runDirectWorkflow({
      manifest: squad(),
      workflow,
      stateDir,
      run: async () => ({ code: 1, stdout: "", stderr: "agent crashed" }),
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors[0]).toContain("one:");
    expect(res.steps?.two).toBeUndefined();
  });
});

describe("Lobster direct mode (OpenShell decoupled from Workboard)", () => {
  it("renders in-process step commands for direct Lobster pipelines", () => {
    const workflow: SquadWorkflow = {
      id: "direct-lob",
      steps: [
        { id: "plan", title: "Plan", runner: "lead" },
        { id: "build", title: "Build", runner: "builder", needs: ["plan"] },
      ],
    };
    const yaml = renderSquadPipeline(squad(), workflow, { direct: true });
    expect(yaml).toContain("clawsquads.step --step plan");
    expect(yaml).not.toContain("openclaw.invoke");
    expect(yaml).not.toContain("squad_assign");
    expect(yaml).not.toContain("squad_card_status");
    expect(yaml).toContain("$plan.json.details.step.text");
    expect(validateSquadPipeline(squad(), workflow, { direct: true }).ok).toBe(true);
  });

  it("runs declared steps only after Lobster approval and carries parent output", async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-lob-direct-"));
    dirs.push(stateDir);
    const calls: string[][] = [];
    const run = async (argv: string[]) => {
      calls.push(argv);
      return agentOk(calls.length === 1 ? "parent output" : "child output");
    };
    const workflow: SquadWorkflow = {
      id: "os-lob",
      steps: [
        { id: "plan", title: "Plan", runner: "lead" },
        { id: "build", title: "Build", runner: "builder", needs: ["plan"], approval: { prompt: "Build?" } },
      ],
    };
    const options = {
      manifest: squad({ workflows: [workflow] }), stateDir, approvals: { run },
      hostConfig: { agents: { defaults: { sandbox: { mode: "all", backend: "openshell" } } } },
    };
    const hostWithoutBuilder = { agents: { ...options.hostConfig.agents, list: [{ id: "lead" }] } };
    await expect(runSquadLobsterWorkflow({ ...options, workflow, hostConfig: hostWithoutBuilder }))
      .resolves.toMatchObject({ ok: false, errors: [expect.stringMatching(/step build:.*builder.*no longer configured/)] });
    expect(calls).toHaveLength(0);

    const paused = await runSquadLobsterWorkflow({ ...options, workflow });
    expect(paused, JSON.stringify(paused)).toMatchObject({ ok: true, status: "needs_approval" });
    expect(calls).toHaveLength(1);
    if (!paused.ok) return;
    await expect(resumeSquadLobsterWorkflow({ ...options, token: paused.requiresApproval?.resumeToken, hostConfig: hostWithoutBuilder }))
      .resolves.toMatchObject({ ok: false, errors: [expect.stringMatching(/step build:.*builder.*no longer configured/)] });
    expect(calls).toHaveLength(1);
    const resumed = await resumeSquadLobsterWorkflow({ ...options, token: paused.requiresApproval?.resumeToken });
    expect(resumed, JSON.stringify(resumed)).toMatchObject({ ok: true, status: "ok" });
    expect(calls).toHaveLength(2);
    expect(calls[1]![calls[1]!.indexOf("--message") + 1]).toContain("plan: parent output");
  });

  it("preserves concurrent cancellation written while wave 1 executes and skips wave 2", async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-direct-cancel-"));
    dirs.push(stateDir);
    const workflow: SquadWorkflow = {
      id: "cancel-race",
      steps: [
        { id: "one", title: "Step one", runner: "lead" },
        { id: "two", title: "Step two", runner: "builder", needs: ["one"] },
      ],
    };
    const calls: string[][] = [];
    const res = await runDirectWorkflow({
      manifest: squad(),
      workflow,
      stateDir,
      run: async (argv) => {
        calls.push(argv);
        const dir = directRunsDir("os-squad", stateDir);
        const files = (await fs.readdir(dir)).filter((f) => f.endsWith(".json"));
        const file = path.join(dir, files[0]!);
        const current = JSON.parse(await fs.readFile(file, "utf8")) as Record<string, unknown>;
        current.status = "cancelled";
        await fs.writeFile(file, JSON.stringify(current), "utf8");
        return agentOk("wave 1 finished");
      },
    });
    expect(res).toMatchObject({ ok: true, status: "cancelled" });
    expect(calls).toHaveLength(1);
    const saved = await loadDirectWorkflowRun("os-squad", (res as { runId: string }).runId, stateDir);
    expect(saved?.status).toBe("cancelled");
  });
});
