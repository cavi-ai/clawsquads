import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runWorkflowEngineResume, runWorkflowEngineRun, runWorkflowLobsterResume } from "../../src/actions/workflow-actions.js";
import type { PanelActionDeps } from "../../src/actions/types.js";
import { openLedger } from "../../src/ledger/store.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { reconcileDirectMirrors, runDirectWorkflow } from "../../src/workflow/direct/direct-runner.js";
import { reconcileLobsterHandoffs, resumeSquadLobsterWorkflow, runSquadLobsterWorkflow, type LobsterEnvelope } from "../../src/workflow/lobster/lobster-runner.js";
import { lobsterWorkflowCardKey } from "../../src/workflow/workflow-card-link.js";
import { activeLobsterMarkerPath, squadLobsterStateDir, workflowCardKey, workflowCardLabels } from "../../src/workflow/workflow-run.js";
import { guardWorkflowEdit } from "../../src/workflow/workflow-edit.js";

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

async function setup() {
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-checkpoint-"));
  roots.push(stateDir);
  vi.stubEnv("OPENCLAW_STATE_DIR", stateDir);
  const parsed = parseSquadManifest({
    schemaVersion: 1, id: "team", sharedDir: "/srv/team/shared", privateRoot: "/srv/team/private",
    coordinator: { id: "lead" }, specialists: [{ id: "writer", domain: "copy" }],
    projects: [{ id: "site", path: "/srv/site" }],
    workflows: [{ id: "publish", project: "site", steps: [
      { id: "release", runner: "lead", title: "Publish report", approval: { prompt: "Publish?" } },
    ] }],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  const manifest = parsed.manifest;
  return { manifest, stateDir, workflow: manifest.workflows![0]!, env: {} };
}

function pause(resumeToken: string, approvalId = "approval"): LobsterEnvelope {
  return { ok: true, status: "needs_approval", requiresApproval: { prompt: "Publish?", items: [], resumeToken, approvalId } };
}

describe("Lobster checkpoints", () => {
  it.each(["marker", "checkpoint"])("preserves an unreadable Lobster %s and refuses a conflicting start or edit", async (kind) => {
    const { manifest, workflow } = await setup();
    const stateDir = squadLobsterStateDir(manifest.id);
    const file = kind === "marker" ? activeLobsterMarkerPath(stateDir, workflow.id) : path.join(stateDir, "checkpoints", "damaged.json");
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "{");
    const run = async () => ({ code: 0, stdout: JSON.stringify({ cards: [] }), stderr: "" });
    const error = /cannot verify.*Lobster/i;
    await expect(guardWorkflowEdit(manifest, { ...manifest, workflows: [] }, { listCards: async () => ({ ok: true, value: [] }) }))
      .rejects.toThrow(error);
    expect(await runDirectWorkflow({ manifest, workflow, run })).toMatchObject({ ok: false, errors: [expect.stringMatching(error)] });
    expect(await runSquadLobsterWorkflow({ manifest, workflow, direct: true, approvals: { run } }))
      .toMatchObject({ ok: false, errors: [expect.stringMatching(error)] });
    expect(await fs.readFile(file, "utf8")).toBe("{");
  });

  it("does not block editing or starting a workflow when an unrelated workflow has an open checkpoint", async () => {
    const { manifest, workflow } = await setup();
    const other = { id: "other", steps: [{ id: "draft", runner: "writer", title: "Draft copy" }] };
    manifest.workflows!.push(other);
    const stateDir = squadLobsterStateDir(manifest.id);
    const cpDir = path.join(stateDir, "checkpoints");
    await fs.mkdir(cpDir, { recursive: true });
    await fs.writeFile(path.join(cpDir, "other-paused.json"), JSON.stringify({
      squadId: manifest.id, workflowId: "other", revision: "rev-other", resumeToken: "tok-other",
    }));
    await fs.writeFile(path.join(cpDir, "other-no-squad.json"), JSON.stringify({
      workflowId: "other", revision: "rev-other-2", resumeToken: "tok-other-2",
    }));
    const run = async () => ({ code: 0, stdout: JSON.stringify({ cards: [] }), stderr: "" });
    const nextManifest = { ...manifest, workflows: [other] };
    await expect(guardWorkflowEdit(manifest, nextManifest, { listCards: async () => ({ ok: true, value: [] }) }))
      .resolves.toBeUndefined();
    expect(await runDirectWorkflow({ manifest, workflow, run })).toMatchObject({ ok: true });
  });

  it("releases the active marker only after its owner has exited", async () => {
    const { manifest, workflow } = await setup();
    const file = activeLobsterMarkerPath(squadLobsterStateDir(manifest.id), workflow.id);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify({ squadId: manifest.id, workflowId: workflow.id, ownerPid: process.pid, ownerStartedAt: 0 }));
    await guardWorkflowEdit(manifest, { ...manifest, workflows: [] }, { listCards: async () => ({ ok: true, value: [] }) });
    await expect(fs.stat(file)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each(["direct", "lobster"])("holds dependents after a %s worker reports a blocker in a successful turn", async (engine) => {
    const { manifest, workflow, stateDir } = await setup();
    const first = workflow.steps[0]!;
    delete first.approval;
    workflow.steps.push({ id: "write", title: "Write", runner: "writer", needs: [first.id] });
    const dispatched: string[] = [];
    const run = async (args: string[]) => {
      if (args[0] === "workboard") return { code: 0, stdout: JSON.stringify({ cards: [] }), stderr: "" };
      dispatched.push(args[args.indexOf("--message") + 1]!);
      return { code: 0, stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text: "Blocked: missing repository access." }] } }), stderr: "" };
    };
    const result = engine === "direct"
      ? await runDirectWorkflow({ manifest, workflow, run, stateDir })
      : await runSquadLobsterWorkflow({ manifest, workflow, direct: true, approvals: { run }, stateDir });
    expect(result).toMatchObject({ ok: false, errors: [expect.stringContaining("missing repository access.")] });
    expect(dispatched).toEqual([expect.stringContaining("Blocked:")]);
  });

  it.each(["runner", "task", "project"])("refuses a changed direct %s under an earlier approval and still permits cancellation", async change => {
    const fixture = await setup();
    const run = vi.fn(async (argv: string[]) => argv[0] === "workboard"
      ? { code: 0, stdout: JSON.stringify({ cards: [] }), stderr: "" }
      : { code: 0, stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text: "done" }] } }), stderr: "" });
    const options = { ...fixture, direct: true, approvals: { run } };
    const paused = await runSquadLobsterWorkflow(options);
    if (!paused.ok || !paused.requiresApproval) throw new Error(JSON.stringify(paused));
    const token = paused.requiresApproval.resumeToken;
    if (change === "runner") fixture.workflow.steps[0]!.runner = "writer";
    if (change === "task") fixture.workflow.steps[0]!.title = "Publish the replacement";
    if (change === "project") fixture.manifest.projects![0]!.path = "/srv/different";
    expect(await resumeSquadLobsterWorkflow({ ...options, token })).toMatchObject({
      ok: false, errors: [expect.stringMatching(/workflow has changed/i)],
    });
    expect(run.mock.calls.filter(([args]) => args[0] === "agent")).toEqual([]);
    expect(await resumeSquadLobsterWorkflow({ ...options, token, cancel: true })).toMatchObject({ ok: true, status: "cancelled" });
  });

  it.each(["new", "replaced", "updated", "unchanged"])("checks the original Workboard approval binding (hold: %s)", async change => {
    const fixture = await setup();
    const { workflow, manifest, stateDir } = fixture;
    const card = {
      id: "hold", status: "blocked", updatedAt: 1, labels: workflowCardLabels(workflow, "release", true),
      metadata: { automation: { idempotencyKey: workflowCardKey(manifest.id, workflow.id, 1, "release") } },
    };
    const cards: Array<typeof card> = [];
    const run = async () => ({ code: 0, stdout: JSON.stringify({ cards }), stderr: "" });
    const ledger = openLedger(":memory:");
    const runtime = {
      runToolRequest: async () => pause("first"),
      resumeToolRequest: vi.fn(async () => ({ ok: true })),
    };
    const options = { ...fixture, direct: false, approvals: { run, ledger }, runtime };
    if (change === "new") {
      expect(await runSquadLobsterWorkflow(options)).toMatchObject({ ok: true, status: "needs_approval" });
      cards.push(card);
    } else {
      cards.push(card);
      // Starting a new Lobster run while a Workboard hold is already open is refused.
      expect(await runSquadLobsterWorkflow(options)).toMatchObject({ ok: false, errors: [expect.stringMatching(/unfinished Workboard run/i)] });
      // Seed the checkpoint that was paused against this held card to verify resume binding checks.
      const { createHash } = await import("node:crypto");
      const { validateSquadPipeline } = await import("../../src/workflow/lobster/lobster-pipeline.js");
      const { approvalBinding, approvalKey, workflowRevision, workflowRunState } = await import("../../src/workflow/workflow-run.js");
      const validated = validateSquadPipeline(manifest, workflow, { direct: false });
      if (!validated.ok) throw new Error(validated.errors.join("; "));
      const pipelinePath = path.join(stateDir, "pipelines", `${createHash("sha256").update(validated.yaml).digest("hex")}.lobster`);
      const state = workflowRunState(manifest, workflow, cards);
      const binding = approvalKey(approvalBinding(workflow, state, "release"));
      const cp = {
        pipelinePath, gatewayUrl: "http://127.0.0.1:18789", squadId: manifest.id, workflowId: workflow.id,
        revision: workflowRevision(workflow), projectPath: manifest.projects![0]!.path,
        pendingSteps: ["release"], runNumber: state.run, binding, resumeToken: "first", approvalId: "approval",
      };
      await fs.mkdir(path.join(stateDir, "checkpoints"), { recursive: true });
      await fs.writeFile(path.join(stateDir, "checkpoints", `${createHash("sha256").update("first").digest("hex")}.json`), JSON.stringify(cp));
    }
    if (change === "replaced") card.id = "another";
    if (change === "updated") card.updatedAt++;
    const result = await resumeSquadLobsterWorkflow({ ...options, token: "first" });
    const allowed = change === "unchanged";
    expect(result.ok).toBe(allowed);
    expect(runtime.resumeToolRequest).toHaveBeenCalledTimes(allowed ? 1 : 0);
    expect(ledger.listWorkflowApprovals({ squad: manifest.id, workflow: workflow.id, run: 1 })).toHaveLength(allowed ? 1 : 0);
  });

  it("does not dispatch through a different configured gateway when resuming at the old URL", async () => {
    const fixture = await setup();
    const runtime = {
      runToolRequest: async () => pause("first"),
      resumeToolRequest: vi.fn(async () => ({ ok: true })),
    };
    const options = { ...fixture, direct: true, approvals: { run: vi.fn() }, runtime, gatewayUrl: "http://127.0.0.1:18789" };
    expect(await runSquadLobsterWorkflow(options)).toMatchObject({ ok: true, status: "needs_approval" });
    const changed = { ...options, token: "first", env: { OPENCLAW_GATEWAY_PORT: "19999" } };
    expect(await resumeSquadLobsterWorkflow(changed)).toMatchObject({ ok: false, errors: [expect.stringMatching(/configured.*gateway/i)] });
    expect(runtime.resumeToolRequest).not.toHaveBeenCalled();
    expect(await resumeSquadLobsterWorkflow({ ...changed, cancel: true })).toMatchObject({ ok: true });
  });

  it("refuses a checkpoint that provides no usable resume identifier", async () => {
    const fixture = await setup();
    const runtime = {
      runToolRequest: async () => pause("  ", ""),
      resumeToolRequest: vi.fn(),
    };
    expect(await runSquadLobsterWorkflow({ ...fixture, direct: true, approvals: { run: vi.fn() }, runtime }))
      .toMatchObject({ ok: false, errors: [expect.stringMatching(/resume token or approval ID/)] });
  });

  it("allows cancellation but refuses approval after the workflow is removed", async () => {
    const fixture = await setup();
    const runtime = {
      runToolRequest: async () => pause("first"),
      resumeToolRequest: vi.fn(async () => ({ ok: true, status: "cancelled" as const })),
    };
    const options = { ...fixture, direct: false, runtime };
    expect(await runSquadLobsterWorkflow(options)).toMatchObject({ ok: true, status: "needs_approval" });
    fixture.manifest.workflows = [];
    const resume = { ...options, token: "first" };
    expect(await resumeSquadLobsterWorkflow(resume)).toMatchObject({
      ok: false, errors: [expect.stringMatching(/workflow has changed/i)],
    });
    expect(runtime.resumeToolRequest).not.toHaveBeenCalled();
    expect(await resumeSquadLobsterWorkflow({ ...resume, cancel: true })).toMatchObject({ ok: true, status: "cancelled" });
  });

  it("keeps a reused short approval ID attached to the next checkpoint", async () => {
    const fixture = await setup();
    fixture.workflow.steps.push({ ...fixture.workflow.steps[0]!, id: "archive", needs: ["release"] });
    const runtime = {
      runToolRequest: async () => pause("first"),
      resumeToolRequest: vi.fn().mockResolvedValueOnce(pause("second")).mockResolvedValueOnce({ ok: true, status: "ok" }),
    };
    const options = { ...fixture, direct: true, approvals: { run: vi.fn() }, runtime };
    expect(await runSquadLobsterWorkflow(options)).toMatchObject({ ok: true, status: "needs_approval" });
    expect(await resumeSquadLobsterWorkflow({ ...options, token: "first" })).toMatchObject({ ok: true, status: "needs_approval" });
    expect(await resumeSquadLobsterWorkflow({ ...options, token: "first" })).toMatchObject({ ok: false });
    expect(await resumeSquadLobsterWorkflow({ ...options, approvalId: "approval" })).toMatchObject({ ok: true, status: "ok" });
    expect(runtime.resumeToolRequest).toHaveBeenLastCalledWith(expect.objectContaining({ token: "second" }));
  });

  it("serializes concurrent decisions using a short ID and token for the same checkpoint", async () => {
    const fixture = await setup();
    const runtime = {
      runToolRequest: async () => pause("first"),
      resumeToolRequest: vi.fn(async () => ({ ok: true })),
    };
    const options = { ...fixture, direct: true, approvals: { run: vi.fn() }, runtime };
    expect(await runSquadLobsterWorkflow(options)).toMatchObject({ ok: true, status: "needs_approval" });
    const decisions = await Promise.all([
      resumeSquadLobsterWorkflow({ ...options, token: "first" }),
      resumeSquadLobsterWorkflow({ ...options, approvalId: "approval", cancel: true }),
    ]);
    expect(decisions.filter(result => result.ok)).toHaveLength(1);
    expect(runtime.resumeToolRequest).toHaveBeenCalledTimes(1);
  });

  it("enforces squadBudgetRefusal in direct Lobster start and resume", async () => {
    const fixture = await setup();
    fixture.manifest.budget = { tokens: 10, period: "day" };
    const ledger = openLedger(":memory:");
    const runtime = {
      runToolRequest: vi.fn(async () => pause("first")),
      resumeToolRequest: vi.fn(async (req: { cancel?: boolean }) => ({ ok: true, status: req.cancel ? "cancelled" as const : "ok" as const })),
    };
    const options = { ...fixture, direct: true, approvals: { run: vi.fn(), ledger }, runtime };
    expect(await runSquadLobsterWorkflow(options)).toMatchObject({ ok: true, status: "needs_approval" });
    ledger.recordAgentRun({ runId: "spent", member: "lead", squadId: "team", startedAt: Date.now() - 1000, endedAt: Date.now(), success: true, inputTokens: 20, outputTokens: 0, tokens: 20, calls: 1 });
    expect(await runSquadLobsterWorkflow(options)).toMatchObject({ ok: false, errors: [expect.stringMatching(/over its budget/)] });
    expect(await resumeSquadLobsterWorkflow({ ...options, token: "first" })).toMatchObject({ ok: false, errors: [expect.stringMatching(/over its budget/)] });
    expect(await resumeSquadLobsterWorkflow({ ...options, token: "first", cancel: true })).toMatchObject({ ok: true, status: "cancelled" });
    ledger.close();
  });

  it.each([false, true])("stops a direct pipeline when its first command exhausts the budget (resumed: %s)", async (resumed) => {
    const fixture = await setup();
    fixture.manifest.budget = { tokens: 10, period: "day" };
    const first = fixture.workflow.steps[0]!;
    if (!resumed) delete first.approval;
    fixture.workflow.steps.push({ id: "write", title: "Write", runner: "writer", needs: [first.id] });
    const ledger = openLedger(":memory:");
    try {
      const commands: string[] = [];
      const run = async (args: string[]) => {
        if (args[0] === "workboard") return { code: 0, stdout: JSON.stringify({ cards: [] }), stderr: "" };
        if (args[0] !== "agent") throw new Error("Unexpected invocation");
        commands.push(args[args.indexOf("--agent") + 1]!);
        ledger.recordAgentRun({
          runId: "spent", member: "lead", squadId: fixture.manifest.id, startedAt: Date.now() - 1000,
          endedAt: Date.now(), success: true, inputTokens: 10, outputTokens: 0, tokens: 10, calls: 1,
        });
        return { code: 0, stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text: "done" }] } }), stderr: "" };
      };
      const options = { ...fixture, direct: true, approvals: { run, ledger } };
      const started = await runSquadLobsterWorkflow(options);
      const result = resumed && started.ok && started.requiresApproval
        ? await resumeSquadLobsterWorkflow({ ...options, token: started.requiresApproval.resumeToken })
        : started;
      expect(result).toMatchObject({ ok: false, errors: [expect.stringMatching(/over its budget/)] });
      expect(commands).toEqual(["lead"]);
      if (resumed) {
        fixture.manifest.budget.tokens = 100;
        await expect(runSquadLobsterWorkflow(options)).resolves.toMatchObject({ ok: true, status: "needs_approval" });
      }
    } finally {
      ledger.close();
    }
  });

  it("checks the budget of a later wave outside the gate's dependency chain", async () => {
    const fixture = await setup();
    fixture.manifest.specialists[0]!.budget = { tokens: 10, period: "day" };
    fixture.workflow.steps.push(
      { id: "prepare", title: "Prepare", runner: "lead" },
      { id: "write", title: "Write", runner: "writer", needs: ["prepare"] },
    );
    const ledger = openLedger(":memory:");
    try {
      const run = vi.fn(async (argv: string[]) => argv[0] === "workboard"
        ? { code: 0, stdout: JSON.stringify({ cards: [] }), stderr: "" }
        : { code: 0, stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text: "done" }] } }), stderr: "" });
      const options = { ...fixture, direct: true, approvals: { run, ledger } };
      const paused = await runSquadLobsterWorkflow(options);
      expect(paused).toMatchObject({ ok: true, status: "needs_approval" });
      if (!paused.ok || !paused.requiresApproval) throw new Error("Expected an approval checkpoint");
      expect(run.mock.calls.filter(([args]) => args[0] === "agent")).toHaveLength(1);
      ledger.recordAgentRun({
        runId: "spent", member: "writer", squadId: "team", startedAt: Date.now() - 1000, endedAt: Date.now(),
        success: true, inputTokens: 20, outputTokens: 0, tokens: 20, calls: 1,
      });
      await expect(resumeSquadLobsterWorkflow({ ...options, token: paused.requiresApproval.resumeToken }))
        .resolves.toMatchObject({ ok: false, errors: [expect.stringMatching(/writer is over budget/)] });
      expect(run.mock.calls.filter(([args]) => args[0] === "agent")).toHaveLength(1);
    } finally {
      ledger.close();
    }
  });

  it("reconciles interrupted direct Lobster handoff cards whose owner process exited", async () => {
    const updateCard = vi.fn(async () => ({ ok: true as const }));
    const key = lobsterWorkflowCardKey("team", "publish", "11111111-1111-1111-1111-111111111111", "release");
    await reconcileLobsterHandoffs({ updateCard } as never, "team", [{
      id: "h1", status: "running", updatedAt: 5,
      execution: { ownerPid: 999_999, ownerStartedAt: 1, runId: "lobster_test" },
      metadata: { automation: { idempotencyKey: key } },
    }]);
    expect(updateCard).toHaveBeenCalledWith(expect.objectContaining({
      id: "h1", expectedUpdatedAt: 5, patch: expect.objectContaining({ status: "blocked" }),
    }));
  });

  it("updates updatedAt on the returned in-memory card object in reconcileDirectMirrors", async () => {
    const updateCard = vi.fn(async () => ({ ok: true as const }));
    const key = lobsterWorkflowCardKey("team", "publish", "11111111-1111-1111-1111-111111111111", "release");
    const reconciled = await reconcileDirectMirrors({ updateCard } as never, "team", [{
      id: "h1", status: "running", updatedAt: 5, labels: ["clawsquads:engine:direct"],
      execution: { ownerPid: 999_999, ownerStartedAt: 1, runId: "lobster_test" },
      metadata: { automation: { idempotencyKey: key } },
    }]);
    expect(reconciled[0]?.status).toBe("blocked");
    expect(reconciled[0]?.updatedAt).toBeGreaterThan(5);
    expect(updateCard).toHaveBeenCalledWith(expect.objectContaining({
      id: "h1", expectedUpdatedAt: 5, patch: expect.objectContaining({ status: "blocked" }),
    }));
  });

  it("honors args.approved=false, unverifiedEngine, and deletedWorkflowRunnerReason in workflow actions", async () => {
    const fixture = await setup();
    const resume = vi.fn(async () => ({ ok: true as const, engine: "lobster", status: "cancelled" as const }));
    const run = vi.fn(async () => ({ ok: true as const, engine: "lobster", status: "ok" as const }));
    const adapter = { id: "lobster", run, resume };
    const deps = {
      workflowEngines: { get: () => adapter, list: () => [adapter], has: () => true },
      readHostConfig: () => ({ agents: { list: [{ id: "other" }] } }),
      run: vi.fn(),
    } as unknown as PanelActionDeps;
    expect(await runWorkflowLobsterResume(deps, fixture.manifest, { workflowId: "publish", token: "t1", approved: false })).toMatchObject({ ok: true });
    expect(resume).toHaveBeenCalledWith(expect.objectContaining({ approved: false }));
    expect(await runWorkflowLobsterResume(deps, fixture.manifest, { workflowId: "publish", token: "t1", approved: true })).toMatchObject({ ok: false, errors: [expect.stringMatching(/no longer configured/)] });
    expect(await runWorkflowEngineRun(deps, fixture.manifest, { workflowId: "publish", engine: "lobster" })).toMatchObject({ ok: false, errors: [expect.stringMatching(/no longer configured/)] });
    expect(await runWorkflowEngineResume(deps, fixture.manifest, { workflowId: "publish", engine: "lobster", approved: true })).toMatchObject({ ok: false, errors: [expect.stringMatching(/no longer configured/)] });
    expect(await runWorkflowLobsterResume({ ...deps, readHostConfig: () => ({}) }, { ...fixture.manifest, modelRouting: "local-only" }, { workflowId: "publish", token: "t1", approved: false })).toMatchObject({ ok: false, errors: [expect.stringMatching(/Local only/)] });
  });

  it("keeps the previous checkpoint when recordCheckpoint fails on a resumed approval", async () => {
    const fixture = await setup();
    const runtime = {
      runToolRequest: vi.fn(async () => pause("first")),
      // Return needs_approval with neither resumeToken nor approvalId so recordCheckpoint throws.
      resumeToolRequest: vi.fn(async () => ({ ok: true as const, status: "needs_approval" as const, requiresApproval: { prompt: "Next?" } })),
    };
    const options = { ...fixture, direct: true, approvals: { run: vi.fn() }, runtime };
    expect(await runSquadLobsterWorkflow(options)).toMatchObject({ ok: true, status: "needs_approval" });
    expect(await resumeSquadLobsterWorkflow({ ...options, token: "first" })).toMatchObject({
      ok: false,
      errors: [expect.stringContaining("without a resume token or approval ID")],
    });
    expect(await resumeSquadLobsterWorkflow({ ...options, token: "first", cancel: true })).toMatchObject({
      ok: false,
      errors: [expect.stringContaining("without a resume token or approval ID")],
    });
  });

  it("rolls back the pre-recorded approval when a non-direct resume fails", async () => {
    const fixture = await setup();
    const { workflow, manifest, stateDir } = fixture;
    const ledger = openLedger(":memory:");
    try {
      const card = {
        id: "card-1", status: "blocked", updatedAt: 10,
        labels: workflowCardLabels(workflow, "release", true),
        metadata: { automation: { idempotencyKey: workflowCardKey(manifest.id, workflow.id, 1, "release") } },
      };
      const boardCards = [card];
      const { createHash } = await import("node:crypto");
      const { validateSquadPipeline } = await import("../../src/workflow/lobster/lobster-pipeline.js");
      const { approvalBinding, approvalKey, workflowRevision, workflowRunState } = await import("../../src/workflow/workflow-run.js");
      const validated = validateSquadPipeline(manifest, workflow, { direct: false });
      if (!validated.ok) throw new Error(validated.errors.join("; "));
      const pipelinePath = path.join(stateDir, "pipelines", `${createHash("sha256").update(validated.yaml).digest("hex")}.lobster`);
      const state = workflowRunState(manifest, workflow, boardCards);
      const binding = approvalKey(approvalBinding(workflow, state, "release"));
      const cp = {
        pipelinePath, gatewayUrl: "http://127.0.0.1:18789", squadId: manifest.id, workflowId: workflow.id,
        revision: workflowRevision(workflow), projectPath: manifest.projects![0]!.path,
        pendingSteps: ["release"], runNumber: state.run, binding, resumeToken: "wb-first",
      };
      await fs.mkdir(path.join(stateDir, "checkpoints"), { recursive: true });
      await fs.writeFile(path.join(stateDir, "checkpoints", `${createHash("sha256").update("wb-first").digest("hex")}.json`), JSON.stringify(cp));
      const run = vi.fn(async () => ({ code: 0, stdout: JSON.stringify({ cards: boardCards }), stderr: "" }));
      const runtime = {
        runToolRequest: vi.fn(async () => pause("wb-first")),
        resumeToolRequest: vi.fn(async () => { throw new Error("resume transport failed"); }),
      };
      const options = { ...fixture, direct: false, approvals: { run, ledger }, runtime };
      expect(await resumeSquadLobsterWorkflow({ ...options, token: "wb-first" })).toMatchObject({
        ok: false,
        errors: [expect.stringContaining("resume transport failed")],
      });
      expect(ledger.listWorkflowApprovals({ squad: "team", workflow: "publish" })).toEqual([]);
    } finally {
      ledger.close();
    }
  });
});
