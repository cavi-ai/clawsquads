import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OpenClawPluginApi, OpenClawPluginToolContext } from "../../api.js";
import { squadWorkflowSessionKey } from "../../src/host/session-key.js";
import { openLedger } from "../../src/ledger/store.js";
import { writeManifestText } from "../../src/manifest/squad-history.js";
import { readSquadManifest } from "../../src/manifest/squad-manifest-file.js";
import { parseSquadManifest, type SquadManifest, type SquadWorkflow } from "../../src/manifest/squad-manifest.js";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { executionOwner } from "../../src/runners/execution-owner.js";
import { createSquadRegistry, routerFor } from "../../src/squad/squad-registry.js";
import { boardPortFor, createInternalBoardPort, drainInternalBoardRuns } from "../../src/workboard/adapters/index.js";
import { registerSquadWorkboardTools } from "../../src/workboard/tools.js";
import { runDirectWorkflow } from "../../src/workflow/direct/direct-runner.js";
import { saveRunState, type DirectWorkflowRunState } from "../../src/workflow/direct/direct-state.js";
import { runSquadLobsterWorkflow } from "../../src/workflow/lobster/lobster-runner.js";
import { runWorkflowStart } from "../../src/workflow/workboard-workflow.js";
import { createWorkflowApplier } from "../../src/workflow/workflow-apply.js";
import { lobsterWorkflowCardKey } from "../../src/workflow/workflow-card-link.js";
import { guardWorkflowEdit, WorkflowEditError } from "../../src/workflow/workflow-edit.js";
import { registerSquadWorkflowTool } from "../../src/workflow/workflow-proposal-tool.js";
import { createWorkflowProposalStore } from "../../src/workflow/workflow-proposals.js";
import { registerSquadWorkflowRunTool } from "../../src/workflow/workflow-run-tool.js";
import { activeLobsterMarkerPath, approvalBinding, approvalKey, squadLobsterStateDir, workflowCardKey, workflowCardLabels, workflowRevision, workflowRunState } from "../../src/workflow/workflow-run.js";
import { writeWithWorkflowScheduleCleanup } from "../../src/workflow/workflow-schedules.js";
import { cliHarness } from "../helpers/cli-harness.js";
import { harness } from "../helpers/panel-actions-harness.js";
import { createStaticRegistry } from "../helpers/static-registry.js";

const INTERNAL_HOST_CFG = { plugins: { entries: { workboard: { enabled: false } } } };
const AGENT_OK: ClawCommandResult = { code: 0, stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text: "done" }] } }), stderr: "" };

const roots: string[] = [];
afterEach(async () => {
  await drainInternalBoardRuns();
  vi.unstubAllEnvs();
  process.exitCode = undefined;
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

async function makeTempEnv(prefix: string) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  roots.push(root);
  const stateDir = path.join(root, "state");
  vi.stubEnv("OPENCLAW_STATE_DIR", stateDir);
  return { root, stateDir };
}

function makeManifest(root: string, overrides: Record<string, unknown> = {}): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "crew",
    sharedDir: path.join(root, "shared"),
    privateRoot: path.join(root, "private"),
    coordinator: { id: "lead", role: "coordinator" },
    specialists: [{ id: "dev", role: "builder", domain: "code" }],
    ephemerals: [{ id: "scout", purpose: "survey" }],
    board: { adapter: "internal" },
    workflows: [
      {
        id: "ship",
        steps: [
          { id: "plan", title: "Plan", runner: "lead" },
          { id: "build", title: "Build", runner: "dev", needs: ["plan"] },
        ],
      },
    ],
    ...overrides,
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

describe("Bug C1: internal-board CLI guards and read-only guardWorkflowEdit", () => {
  it("refuses CLI workshop apply, workflow remove, and history restore/undo while internal-board cards are open", async () => {
    const { root } = await makeTempEnv("c1-cli-internal-");
    const squadsDir = path.join(root, "squads");
    const manifestPath = path.join(squadsDir, "crew", "squad.json");
    const v1 = makeManifest(root, { workflows: [{ id: "ship", name: "v1", steps: [{ id: "plan", title: "Plan", runner: "lead" }] }] });
    const v2 = makeManifest(root, { workflows: [{ id: "ship", name: "v2", steps: [{ id: "plan", title: "Plan v2", runner: "lead" }] }] });
    await fs.mkdir(path.dirname(manifestPath), { recursive: true });
    await writeManifestText(manifestPath, `${JSON.stringify(v1, null, 2)}\n`, { actor: "test" });
    const emptyBoard = boardPortFor(v1, { run: async () => AGENT_OK, hostConfig: INTERNAL_HOST_CFG, readOnly: true });
    await writeManifestText(manifestPath, `${JSON.stringify(v2, null, 2)}\n`, { actor: "test", workboard: emptyBoard });

    // Create an open internal-board card for workflow "ship" (v2).
    const writeBoard = createInternalBoardPort({ manifest: v2, run: async () => AGENT_OK });
    const created = await writeBoard.createCard({
      boardId: "crew",
      agentId: "lead",
      title: "Plan v2",
      priority: "normal",
      status: "todo",
      labels: workflowCardLabels(v2.workflows![0]!, "plan", false),
      idempotencyKey: workflowCardKey("crew", "ship", 1, "plan"),
    });
    expect(created.ok).toBe(true);

    const proposals = createWorkflowProposalStore(path.join(root, "proposals"));
    await proposals.put("crew", { id: "ship", name: "v3", steps: [{ id: "plan", title: "Plan v3", runner: "lead" }] }, "dev");
    const out: unknown[] = [];
    const cliRun = vi.fn(async () => ({ code: 1, stdout: "", stderr: "external workboard should not run" }));
    const cli = cliHarness(
      {
        writeJson: (val) => out.push(val),
        registry: createSquadRegistry({ squadsDir }),
        workflowProposals: proposals,
        runClawCommand: cliRun,
      },
      { squadsDir },
      INTERNAL_HOST_CFG,
    );

    await cli.run("clawsquads workshop apply", { squad: "crew", id: "proposal:ship", json: true });
    expect(out.at(-1)).toMatchObject({ ok: false, errors: [expect.stringMatching(/Finish or archive.*ship run 1/)] });

    await cli.run("clawsquads workflow remove", { squad: "crew", workflow: "ship", yes: true, json: true });
    expect(out.at(-1)).toMatchObject({ ok: false, errors: [expect.stringMatching(/Finish or archive.*ship run 1/)] });

    await expect(cli.run("clawsquads history restore", { squad: "crew", rev: "1", json: true }))
      .rejects.toThrow(/Finish or archive.*ship run 1/);

    await expect(cli.run("clawsquads history undo", { squad: "crew", json: true }))
      .rejects.toThrow(/Finish or archive.*ship run 1/);

    expect(cliRun).not.toHaveBeenCalled();
  });

  it("never triggers internal-board dispatch during guardWorkflowEdit when readOnly is true", async () => {
    const { root } = await makeTempEnv("c1-readonly-");
    const current = makeManifest(root);
    const next = makeManifest(root, { workflows: [{ ...current.workflows![0]!, name: "Updated" }] });
    const run = vi.fn(async () => AGENT_OK);
    const writer = createInternalBoardPort({ manifest: current, run });
    // Put a ready queued card on the internal board for a DIFFERENT (plain) task.
    const plain = await writer.createCard({ boardId: "crew", agentId: "lead", title: "Queued plain card", priority: "normal", status: "todo" });
    expect(plain.ok).toBe(true);

    const readOnlyBoard = boardPortFor(current, { run, hostConfig: INTERNAL_HOST_CFG, readOnly: true });
    const dispatchSpy = vi.spyOn(readOnlyBoard, "dispatch");
    await expect(guardWorkflowEdit(current, next, readOnlyBoard)).resolves.toBeUndefined();
    expect(dispatchSpy).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("blocks guardWorkflowEdit on active/paused/interrupted Direct checkpoints, open Lobster handoff cards, and partially-carded runs", async () => {
    const { root, stateDir } = await makeTempEnv("c1-guard-matrix-");
    const current = makeManifest(root);
    const workflow = current.workflows![0]!;
    const next = makeManifest(root, { workflows: [{ ...workflow, name: "Changed" }] });
    const emptyBoard = { listCards: async () => ({ ok: true as const, value: [] }) };

    // 1. Partially-carded Workboard run: wave 1 ("plan") is done, wave 2 ("build") has no card yet.
    const partialBoard = {
      listCards: async () => ({
        ok: true as const,
        value: [
          {
            id: "c-plan",
            status: "done",
            labels: workflowCardLabels(workflow, "plan", false),
            metadata: { automation: { idempotencyKey: workflowCardKey("crew", "ship", 1, "plan") } },
          },
        ],
      }),
    };
    await expect(guardWorkflowEdit(current, next, partialBoard)).rejects.toThrow(/Finish or archive.*ship run 1/);

    // 2. Open Lobster handoff card (:l<uuid>:).
    const lobsterUuid = "12345678-1234-4123-8123-123456789abc";
    const lobsterBoard = {
      listCards: async () => ({
        ok: true as const,
        value: [
          {
            id: "c-lob",
            status: "running",
            labels: workflowCardLabels(workflow, "plan", false),
            metadata: { automation: { idempotencyKey: lobsterWorkflowCardKey("crew", "ship", lobsterUuid, "plan") } },
          },
        ],
      }),
    };
    await expect(guardWorkflowEdit(current, next, lobsterBoard)).rejects.toThrow(new RegExp(`ship run ${lobsterUuid}`));

    // 3. Non-terminal Direct checkpoints: running, needs_approval, interrupted.
    const directDir = path.join(stateDir, "clawsquads", "direct");
    for (const status of ["running", "needs_approval", "interrupted"] as const) {
      const cp: DirectWorkflowRunState = {
        runId: "ship-r1",
        squadId: "crew",
        workflowId: "ship",
        revision: workflowRevision(workflow),
        run: 1,
        status,
        ...executionOwner,
        approvedSteps: [],
        ...(status === "needs_approval" ? { pendingApproval: { stepId: "build", title: "Build", prompt: "Go?", runner: "dev" } } : {}),
        steps: {},
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      await saveRunState(cp, directDir);
      await expect(guardWorkflowEdit(current, next, emptyBoard, { directStateDir: directDir }))
        .rejects.toThrow(new RegExp(`Direct run ship-r1 of ship \\(${status}\\)`));
    }
  });
});

describe("Bug C1: squad_workflow_propose refuses active-run edits immediately and states no auto-run", () => {
  it("throws SquadToolError on WorkflowEditError without storing a pending proposal or notifying", async () => {
    const { root } = await makeTempEnv("c1-propose-");
    const squadsDir = path.join(root, "squads");
    const manifestPath = path.join(squadsDir, "crew", "squad.json");
    const initial = makeManifest(root);
    await fs.mkdir(path.dirname(manifestPath), { recursive: true });
    await fs.writeFile(manifestPath, JSON.stringify(initial));

    const board = createInternalBoardPort({ manifest: initial, run: async () => AGENT_OK });
    await board.createCard({
      boardId: "crew",
      agentId: "lead",
      title: "Plan",
      priority: "normal",
      status: "running",
      labels: workflowCardLabels(initial.workflows![0]!, "plan", false),
      idempotencyKey: workflowCardKey("crew", "ship", 1, "plan"),
    });

    const registry = createSquadRegistry({ squadsDir });
    const store = createWorkflowProposalStore(path.join(root, "proposals"));
    const notifyWorkflow = vi.fn(async () => "requested" as const);
    const apply = createWorkflowApplier({
      registry,
      workboardFor: (manifest) => boardPortFor(manifest, { run: async () => AGENT_OK, hostConfig: INTERNAL_HOST_CFG, readOnly: true }),
    });
    let factory: ((ctx: { agentId?: string }) => { execute: (id: string, params: unknown) => Promise<{ content: Array<{ text: string }>; details: unknown }> }) | undefined;
    registerSquadWorkflowTool(
      { registerTool: (f: typeof factory) => { factory = f; } } as unknown as OpenClawPluginApi,
      { router: routerFor(registry), registry, store, apply, notifications: { workflow: notifyWorkflow } },
    );

    const updated = { ...initial.workflows![0]!, name: "Updated while active" };
    await expect(factory!({ agentId: "lead" }).execute("t1", { workflow: updated })).rejects.toThrow(/Finish or archive.*ship run 1/);
    expect(await store.list("crew")).toEqual([]);
    expect(notifyWorkflow).not.toHaveBeenCalled();

    // A brand-new workflow saves cleanly and explicitly states it never auto-runs.
    const saved = await factory!({ agentId: "lead" }).execute("t2", {
      workflow: { id: "fresh", steps: [{ id: "step1", title: "Do step", runner: "lead" }] },
    });
    expect(saved.details).toMatchObject({ ok: true, applied: true, workflowId: "fresh" });
    expect(saved.content[0]!.text).toContain("never starts a run automatically");

    // Also prove a direct WorkflowEditError thrown by a custom apply fails immediately without storing.
    let directFactory: typeof factory;
    registerSquadWorkflowTool(
      { registerTool: (f: typeof factory) => { directFactory = f; } } as unknown as OpenClawPluginApi,
      {
        router: routerFor(registry),
        registry,
        store,
        apply: async () => { throw new WorkflowEditError("Active run blocks update."); },
        notifications: { workflow: notifyWorkflow },
      },
    );
    await expect(directFactory!({ agentId: "lead" }).execute("t3", { workflow: updated })).rejects.toThrow(/Active run blocks update/);
    expect(await store.list("crew")).toEqual([]);
    expect(notifyWorkflow).not.toHaveBeenCalled();
  });
});

describe("Bug C1: single active run across all engines", () => {
  it("refuses overlapping runs across Workboard, Direct, and Lobster under withWorkflowRunLock", async () => {
    const { root, stateDir } = await makeTempEnv("c1-cross-engine-");
    const gated: SquadWorkflow = {
      id: "ship",
      steps: [
        { id: "plan", title: "Plan", runner: "lead" },
        { id: "build", title: "Build", runner: "dev", needs: ["plan"], approval: { prompt: "Build?" } },
      ],
    };
    const manifest = makeManifest(root, { workflows: [gated] });
    const run = vi.fn(async () => AGENT_OK);
    const board = createInternalBoardPort({ manifest, run });

    // 1. Start Direct run -> pauses at approval gate ("ship-r1").
    const directRes = await runDirectWorkflow({ manifest, workflow: gated, run, board, hostConfig: INTERNAL_HOST_CFG });
    expect(directRes).toMatchObject({ ok: true, status: "needs_approval", runId: "ship-r1" });

    // Starting a second Direct run is refused.
    expect(await runDirectWorkflow({ manifest, workflow: gated, run, board, hostConfig: INTERNAL_HOST_CFG }))
      .toMatchObject({ ok: false, errors: [expect.stringMatching(/Direct run.*ship-r1/)] });

    // Starting a Workboard run while Direct checkpoint is active is refused.
    const { deps } = harness({ run, workboard: board, readHostConfig: () => INTERNAL_HOST_CFG }, manifest);
    expect(await runWorkflowStart(deps, manifest, { workflowId: "ship" }))
      .toMatchObject({ ok: false, errors: [expect.stringMatching(/Direct run.*ship-r1/)] });

    // Starting a Lobster run while Direct checkpoint is active is refused.
    const lobsterState = path.join(stateDir, "lobster");
    expect(await runSquadLobsterWorkflow({
      manifest, workflow: gated, direct: true, board, hostConfig: INTERNAL_HOST_CFG, stateDir: lobsterState, approvals: { run },
    })).toMatchObject({ ok: false, errors: [expect.stringMatching(/Direct run.*ship-r1/)] });

    // 2. Clean Direct state and create an unfinished Workboard card -> Direct and Lobster both refuse.
    await fs.rm(path.join(stateDir, "clawsquads", "direct"), { recursive: true, force: true });
    const freshBoard = createInternalBoardPort({ manifest, stateDir: path.join(stateDir, "boards-wb"), run });
    await freshBoard.createCard({
      boardId: "crew", agentId: "lead", title: "Plan", priority: "normal", status: "todo",
      labels: workflowCardLabels(gated, "plan", false),
      idempotencyKey: workflowCardKey("crew", "ship", 1, "plan"),
    });
    expect(await runDirectWorkflow({ manifest, workflow: gated, run, board: freshBoard, hostConfig: INTERNAL_HOST_CFG }))
      .toMatchObject({ ok: false, errors: [expect.stringMatching(/unfinished Workboard run/)] });
    expect(await runSquadLobsterWorkflow({
      manifest, workflow: gated, direct: true, board: freshBoard, hostConfig: INTERNAL_HOST_CFG, stateDir: lobsterState, approvals: { run },
    })).toMatchObject({ ok: false, errors: [expect.stringMatching(/unfinished Workboard run/)] });

    // 3. Open Lobster handoff card -> Workboard and Direct both refuse.
    const lobBoard = createInternalBoardPort({ manifest, stateDir: path.join(stateDir, "boards-lob"), run });
    await lobBoard.createCard({
      boardId: "crew", agentId: "lead", title: "Plan", priority: "normal", status: "running",
      labels: workflowCardLabels(gated, "plan", false),
      idempotencyKey: lobsterWorkflowCardKey("crew", "ship", "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", "plan"),
    });
    const { deps: lobDeps } = harness({ run, workboard: lobBoard, readHostConfig: () => INTERNAL_HOST_CFG }, manifest);
    expect(await runWorkflowStart(lobDeps, manifest, { workflowId: "ship" }))
      .toMatchObject({ ok: false, errors: [expect.stringMatching(/open Lobster run/)] });
    expect(await runDirectWorkflow({ manifest, workflow: gated, run, board: lobBoard, hostConfig: INTERNAL_HOST_CFG }))
      .toMatchObject({ ok: false, errors: [expect.stringMatching(/open Lobster run/)] });
  });
});

describe("Bug C1 & C6: single starter authority and deleted assignee on existing/held cards", () => {
  it("restricts squad_workflow_run start/resume to coordinator while allowing any member to list", async () => {
    const { root } = await makeTempEnv("c1-run-tool-auth-");
    const manifest = makeManifest(root);
    const registry = createStaticRegistry([{ id: "crew", path: path.join(root, "squad.json"), manifest }]);
    const startWorkflow = vi.fn(async () => ({ ok: true as const, run: 1, started: ["plan"], created: [], reused: [] }));
    const approveWorkflow = vi.fn(async () => ({ ok: true as const, status: "ok" }));
    let factory: ((ctx: OpenClawPluginToolContext) => { execute: (id: string, params: unknown) => Promise<{ content: Array<{ text: string }>; details: unknown }> }) | undefined;
    registerSquadWorkflowRunTool(
      { registerTool: (f: typeof factory) => { factory = f; } } as unknown as OpenClawPluginApi,
      { router: routerFor(registry), captureSession: async () => ({ agentId: "lead", sessionKey: "agent:lead:main", sessionId: "s1" }), startWorkflow, approveWorkflow },
    );
    const ctxFor = (agentId: string): OpenClawPluginToolContext => ({
      agentId, sessionKey: `agent:${agentId}:main`, sessionId: "s1", senderIsOwner: true, inputProvenance: { kind: "external_user" },
    });

    // Specialist CAN list workflows.
    const listed = await factory!(ctxFor("dev")).execute("t1", {});
    expect(listed.details).toMatchObject({ ok: true, squad: "crew" });

    // Specialist CANNOT start or resume a workflow (error names coordinator "lead").
    await expect(factory!(ctxFor("dev")).execute("t2", { workflowId: "ship" })).rejects.toThrow(/coordinator \(lead\)/);
    await expect(factory!(ctxFor("dev")).execute("t3", { workflowId: "ship", approve: true, runId: "ship-r1" })).rejects.toThrow(/coordinator \(lead\)/);
    expect(startWorkflow).not.toHaveBeenCalled();
    expect(approveWorkflow).not.toHaveBeenCalled();

    // Coordinator CAN start.
    await expect(factory!(ctxFor("lead")).execute("t4", { workflowId: "ship" })).resolves.toMatchObject({ details: { ok: true } });
    expect(startWorkflow).toHaveBeenCalledOnce();
  });

  it("enforces single starter on new workflow runs in squad_assign and allows coordinator & Lobster workflow session", async () => {
    const { root } = await makeTempEnv("c1-assign-starter-");
    const manifest = makeManifest(root);
    const run = vi.fn(async () => AGENT_OK);
    const board = createInternalBoardPort({ manifest, run });
    const tools = new Map<string, (ctx: OpenClawPluginToolContext) => { execute: (id: string, params: Record<string, unknown>) => Promise<unknown> }>();
    registerSquadWorkboardTools(
      { registerTool: (f: unknown, opts?: { name?: string }) => { tools.set(opts!.name!, f as never); } } as unknown as OpenClawPluginApi,
      {
        readHostConfig: () => INTERNAL_HOST_CFG,
        squadForMember: (m) => (m === "lead" || m === "dev" ? manifest : null),
        squadForId: (id) => (id === "crew" ? manifest : null),
        squadIds: () => ["crew"],
        run,
        workboard: board,
      },
    );
    const assign = tools.get("squad_assign")!;

    // Specialist cannot start a brand-new workflow run via squad_assign.
    await expect(
      assign({ agentId: "dev", sessionKey: "agent:dev:main" }).execute("t1", { member: "lead", task: "Plan", workflow: "ship", step: "plan" }),
    ).rejects.toThrow(/coordinator \(lead\)/);

    // Lobster workflow session CAN start a new workflow run.
    const wfSession = squadWorkflowSessionKey("lead", "crew", "ship");
    await expect(
      assign({ agentId: "lead", sessionKey: wfSession }).execute("t2", { member: "lead", task: "Plan", workflow: "ship", step: "plan" }),
    ).resolves.toMatchObject({ details: { card: { idempotencyKey: "clawsquads:crew:ship:r1:plan" } } });
  });

  it("refuses deleted assignees when releasing or starting existing/held cards in workboard-workflow and squad_assign (C6)", async () => {
    const { root } = await makeTempEnv("c6-existing-held-");
    const workflow: SquadWorkflow = {
      id: "ship",
      steps: [{ id: "release", title: "Release", runner: "lead", approval: { prompt: "Release?" } }],
    };
    const manifest = makeManifest(root, { workflows: [workflow] });
    const run = vi.fn(async () => AGENT_OK);
    const board = createInternalBoardPort({ manifest, run });
    const created = await board.createCard({
      boardId: "crew",
      agentId: "dev-gone",
      title: "Release",
      priority: "normal",
      status: "blocked",
      labels: workflowCardLabels(workflow, "release", true),
      idempotencyKey: workflowCardKey("crew", "ship", 1, "release"),
    });
    if (!created.ok) throw new Error(created.errors.join("; "));
    const shown = await board.showCard(created.value.cardId);
    if (!shown.ok) throw new Error(shown.errors.join("; "));

    const ledger = openLedger(":memory:");
    const cards = (await board.listCards("crew")).ok ? (await board.listCards("crew") as { ok: true; value: Record<string, unknown>[] }).value : [];
    const state = workflowRunState(manifest, workflow, cards);
    ledger.recordWorkflowApproval({
      squad: "crew", workflow: "ship", run: 1, step: "release", decision: "approved",
      binding: approvalKey(approvalBinding(workflow, state, "release")), via: "tab", requested_by: null, at: Date.now(),
    });

    // workboard-workflow: workflow step runner "lead" exists in hostConfig, but existing card's agentId "dev-gone" was deleted!
    const hostConfig = { ...INTERNAL_HOST_CFG, agents: { list: [{ id: "lead" }] } };
    const { deps } = harness({ run, workboard: board, ledger, readHostConfig: () => hostConfig }, manifest);
    const res = await runWorkflowStart(deps, manifest, { workflowId: "ship" });
    expect(res).toMatchObject({ ok: false, errors: [expect.stringMatching(/dev-gone.*no longer configured/)] });
    // Card remains blocked (never released).
    expect(await board.showCard(created.value.cardId)).toMatchObject({ ok: true, value: { status: "blocked" } });

    // squad_assign: releasing an approved held card whose runner "dev" was deleted is refused before release.
    const wfDev: SquadWorkflow = {
      id: "deploy",
      steps: [{ id: "push", title: "Push", runner: "dev", approval: { prompt: "Push?" } }],
    };
    const manifest2 = makeManifest(root, { workflows: [wfDev] });
    const held2 = await board.createCard({
      boardId: "crew", agentId: "dev", title: "Push", priority: "normal", status: "blocked",
      labels: workflowCardLabels(wfDev, "push", true),
      idempotencyKey: workflowCardKey("crew", "deploy", 1, "push"),
    });
    if (!held2.ok) throw new Error(held2.errors.join("; "));
    const cards2 = (await board.listCards("crew") as { ok: true; value: Record<string, unknown>[] }).value;
    const state2 = workflowRunState(manifest2, wfDev, cards2);
    ledger.recordWorkflowApproval({
      squad: "crew", workflow: "deploy", run: 1, step: "push", decision: "approved",
      binding: approvalKey(approvalBinding(wfDev, state2, "push")), via: "tab", requested_by: null, at: Date.now(),
    });
    const tools = new Map<string, (ctx: OpenClawPluginToolContext) => { execute: (id: string, params: Record<string, unknown>) => Promise<unknown> }>();
    registerSquadWorkboardTools(
      { registerTool: (f: unknown, opts?: { name?: string }) => { tools.set(opts!.name!, f as never); } } as unknown as OpenClawPluginApi,
      {
        readHostConfig: () => hostConfig,
        squadForMember: (m) => (m === "lead" || m === "dev" ? manifest2 : null),
        squadIds: () => ["crew"],
        run,
        workboard: board,
        ledger,
      },
    );
    await expect(
      tools.get("squad_assign")!({ agentId: "lead" }).execute("t1", { member: "dev", task: "Push", workflow: "deploy", step: "push" }),
    ).rejects.toThrow(/"dev".*no longer configured/);
    expect(await board.showCard(held2.value.cardId)).toMatchObject({ ok: true, value: { status: "blocked" } });
    ledger.close();
  });
  it("blocks a default engine edit until the partial run is fully archived", async () => {
    const { root } = await makeTempEnv("workflow-edit-engine-");
    const current = makeManifest(root);
    const workflow = current.workflows![0]!;
    const manifestPath = path.join(root, "squad.json");
    await writeManifestText(manifestPath, JSON.stringify(current));
    const board = createInternalBoardPort({ manifest: current, run: async () => AGENT_OK });
    const plan = await board.createCard({
      boardId: current.id, agentId: "lead", title: "Plan", priority: "normal",
      labels: workflowCardLabels(workflow, "plan", false), idempotencyKey: workflowCardKey(current.id, workflow.id, 1, "plan"),
    });
    if (!plan.ok) throw new Error(plan.errors.join("; "));
    expect((await board.moveCard({ id: plan.value.cardId, status: "done" })).ok).toBe(true);
    const next = JSON.stringify({ ...current, workflowEngine: "direct" });
    await expect(writeManifestText(manifestPath, next, { workboard: board })).rejects.toThrow(/Finish or archive.*ship run 1/);
    expect((await board.archiveCard({ id: plan.value.cardId })).ok).toBe(true);
    await expect(writeManifestText(manifestPath, next, { workboard: board })).resolves.toMatchObject({ rev: 2 });
  });

  it("refuses a saved Direct or Lobster start with a stale definition or an unreadable board", async () => {
    const { root } = await makeTempEnv("workflow-start-snapshot-");
    const manifestPath = path.join(root, "squad.json");
    await writeManifestText(manifestPath, JSON.stringify(makeManifest(root)));
    const manifest = await readSquadManifest(manifestPath);
    const workflow = manifest.workflows![0]!;
    const run = vi.fn(async () => AGENT_OK);
    const board = createInternalBoardPort({ manifest, run });
    const unreadable = { ...board, listCards: async () => ({ ok: false as const, errors: ["Board unavailable"] }) };
    const direct = () => runDirectWorkflow({ manifest, manifestPath, workflow, run, board: unreadable });
    const lobster = () => runSquadLobsterWorkflow({ manifest, manifestPath, workflow, board: unreadable, approvals: { run } });
    for (const start of [direct, lobster]) {
      await expect(start()).resolves.toMatchObject({ ok: false, errors: [expect.stringMatching(/Cannot verify active workflow runs/)] });
    }
    await writeManifestText(manifestPath, JSON.stringify({ ...manifest, workflowEngine: "direct" }), { workboard: board });
    const { deps } = harness({ manifestPath, workboard: board, run }, manifest);
    for (const start of [direct, lobster, () => runWorkflowStart(deps, manifest, { workflowId: workflow.id })]) {
      await expect(start()).resolves.toMatchObject({ ok: false, errors: [expect.stringMatching(/squad changed/)] });
    }
    expect(run).not.toHaveBeenCalled();
  });
});

describe("Bug C1: schedule hygiene on workflow engine change", () => {
  it("removes stale host schedules when a workflow's effective engine changes", async () => {
    const { root } = await makeTempEnv("c1-schedule-hygiene-");
    const current = makeManifest(root, {
      workflows: [
        { id: "ship", engine: "workboard", steps: [{ id: "plan", title: "Plan", runner: "lead" }] },
        { id: "inherit", steps: [{ id: "plan", title: "Plan", runner: "lead" }] },
      ],
    });
    const next = makeManifest(root, {
      workflowEngine: "direct",
      workflows: [
        { id: "ship", engine: "workboard", steps: [{ id: "plan", title: "Plan", runner: "lead" }] },
        { id: "inherit", steps: [{ id: "plan", title: "Plan", runner: "lead" }] },
      ],
    });
    const calls: string[][] = [];
    const run = async (argv: string[]): Promise<ClawCommandResult> => {
      calls.push(argv);
      if (argv[1] === "list") {
        return {
          code: 0,
          stdout: JSON.stringify({
            jobs: [
              { id: "job-ship", declarationKey: "clawsquads:workflow:crew:ship" },
              { id: "job-inherit", declarationKey: "clawsquads:workflow:crew:inherit" },
            ],
          }),
          stderr: "",
        };
      }
      return { code: 0, stdout: "{}", stderr: "" };
    };
    await writeWithWorkflowScheduleCleanup(run, current, next, async (change) => {
      await change?.beforeReplace?.();
    });
    // Only "inherit" changed its effective engine (workboard -> direct); "ship" kept explicit "workboard".
    expect(calls).toEqual([
      ["automations", "list", "--all", "--json"],
      ["automations", "rm", "job-inherit"],
    ]);
  });

  it("cleans up stale host schedules on CLI history restore/undo when effective engine changes", async () => {
    const { root } = await makeTempEnv("c1-history-schedule-");
    const squadsDir = path.join(root, "squads");
    const manifestPath = path.join(squadsDir, "crew", "squad.json");
    const v1 = makeManifest(root, { workflows: [{ id: "ship", engine: "workboard", steps: [{ id: "plan", title: "Plan", runner: "lead" }] }] });
    const v2 = makeManifest(root, { workflows: [{ id: "ship", engine: "direct", steps: [{ id: "plan", title: "Plan", runner: "lead" }] }] });
    await fs.mkdir(path.dirname(manifestPath), { recursive: true });
    await writeManifestText(manifestPath, `${JSON.stringify(v1, null, 2)}\n`, { actor: "test" });
    const emptyBoard = boardPortFor(v1, { run: async () => AGENT_OK, hostConfig: INTERNAL_HOST_CFG, readOnly: true });
    await writeManifestText(manifestPath, `${JSON.stringify(v2, null, 2)}\n`, { actor: "test", workboard: emptyBoard });

    const calls: string[][] = [];
    const cliRun = async (argv: string[]): Promise<ClawCommandResult> => {
      calls.push(argv);
      if (argv[0] === "automations" && argv[1] === "list") {
        return { code: 0, stdout: JSON.stringify({ jobs: [{ id: "job-ship", declarationKey: "clawsquads:workflow:crew:ship" }] }), stderr: "" };
      }
      return { code: 0, stdout: "{}", stderr: "" };
    };
    const cli = cliHarness({ writeJson: () => {}, registry: createSquadRegistry({ squadsDir }), runClawCommand: cliRun }, { squadsDir }, INTERNAL_HOST_CFG);
    await cli.run("clawsquads history undo", { squad: "crew", json: true });
    expect(calls).toEqual([["automations", "list", "--all", "--json"], ["automations", "rm", "job-ship"]]);
  });
});

describe("Bug C1 review fixes (#5 & #6): terminal blocked cards, live Lobster markers, and native Workboard conflict checks", () => {
  it("does not wedge guardWorkflowEdit or future runs on terminal non-held blocked Direct or Lobster cards (#5)", async () => {
    const { root } = await makeTempEnv("c1-terminal-blocked-");
    const current = makeManifest(root);
    const workflow = current.workflows![0]!;
    const next = makeManifest(root, { workflows: [{ ...workflow, name: "Edited after failure" }] });
    const run = vi.fn(async () => AGENT_OK);
    const board = createInternalBoardPort({ manifest: current, run });

    // Seed terminal blocked Direct mirror + terminal blocked Lobster handoff card (no approval hold, no active checkpoint/marker).
    await board.createCard({
      boardId: "crew", agentId: "lead", title: "Plan", priority: "normal", status: "blocked",
      labels: [...workflowCardLabels(workflow, "plan", false), "clawsquads:engine:direct"],
      idempotencyKey: workflowCardKey("crew", "ship", 1, "plan", "direct"),
    });
    await board.createCard({
      boardId: "crew", agentId: "lead", title: "Plan", priority: "normal", status: "blocked",
      labels: [...workflowCardLabels(workflow, "plan", false), "clawsquads:engine:direct"],
      idempotencyKey: lobsterWorkflowCardKey("crew", "ship", "11111111-2222-4333-8444-555555555555", "plan"),
    });

    await expect(guardWorkflowEdit(current, next, board)).resolves.toBeUndefined();
    const directRes = await runDirectWorkflow({ manifest: current, workflow, run, board, hostConfig: INTERNAL_HOST_CFG });
    expect(directRes).toMatchObject({ ok: true, status: "ok" });
  });

  it("blocks edits, Workboard, and Direct on a live Lobster marker while allowing Lobster's own squad_assign session (#6)", async () => {
    const { root } = await makeTempEnv("c1-lobster-marker-");
    const current = makeManifest(root);
    const workflow = current.workflows![0]!;
    const next = makeManifest(root, { workflows: [{ ...workflow, name: "Edited during lobster" }] });
    const run = vi.fn(async () => AGENT_OK);
    const board = createInternalBoardPort({ manifest: current, run });

    // Write a live in-flight Lobster run marker in the default squad Lobster state dir.
    const markerFile = activeLobsterMarkerPath(squadLobsterStateDir(current.id), workflow.id);
    await fs.mkdir(path.dirname(markerFile), { recursive: true });
    await fs.writeFile(markerFile, JSON.stringify({ squadId: current.id, workflowId: workflow.id, ...executionOwner }));

    await expect(guardWorkflowEdit(current, next, board)).rejects.toThrow(/active Lobster run/);
    const { deps } = harness({ run, workboard: board, readHostConfig: () => INTERNAL_HOST_CFG }, current);
    expect(await runWorkflowStart(deps, current, { workflowId: "ship" })).toMatchObject({
      ok: false, errors: [expect.stringMatching(/active Lobster run/)],
    });
    expect(await runDirectWorkflow({ manifest: current, workflow, run, board, hostConfig: INTERNAL_HOST_CFG })).toMatchObject({
      ok: false, errors: [expect.stringMatching(/active Lobster run/)],
    });

    // squad_assign refuses a regular coordinator call during live Lobster run, but allows Lobster's own workflow session.
    const tools = new Map<string, (ctx: OpenClawPluginToolContext) => { execute: (id: string, params: Record<string, unknown>) => Promise<unknown> }>();
    registerSquadWorkboardTools(
      { registerTool: (f: unknown, opts?: { name?: string }) => { tools.set(opts!.name!, f as never); } } as unknown as OpenClawPluginApi,
      {
        readHostConfig: () => INTERNAL_HOST_CFG,
        squadForMember: (m) => (m === "lead" || m === "dev" ? current : null),
        squadForId: (id) => (id === "crew" ? current : null),
        squadIds: () => ["crew"],
        run,
        workboard: board,
      },
    );
    const assign = tools.get("squad_assign")!;
    await expect(
      assign({ agentId: "lead", sessionKey: "agent:lead:main" }).execute("t1", { member: "lead", task: "Plan", workflow: "ship", step: "plan" }),
    ).rejects.toThrow(/active Lobster run/);
    const wfSession = squadWorkflowSessionKey("lead", "crew", "ship");
    await expect(
      assign({ agentId: "lead", sessionKey: wfSession }).execute("t2", { member: "lead", task: "Plan", workflow: "ship", step: "plan" }),
    ).resolves.toMatchObject({ details: { card: { idempotencyKey: "clawsquads:crew:ship:r1:plan" } } });
  });

  it("refuses Direct and direct-Lobster starts when a native openclaw Workboard run is open (#6)", async () => {
    const { root, stateDir } = await makeTempEnv("c1-native-openclaw-conflict-");
    const parsed = parseSquadManifest({
      schemaVersion: 1,
      id: "crew",
      sharedDir: path.join(root, "shared"),
      privateRoot: path.join(root, "private"),
      coordinator: { id: "lead", role: "coordinator" },
      specialists: [{ id: "dev", role: "builder", domain: "code" }],
      workflows: [{ id: "ship", steps: [{ id: "plan", title: "Plan", runner: "lead" }] }],
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const manifest = parsed.manifest;
    const workflow = manifest.workflows![0]!;
    const openWorkboardCard = {
      id: "wb-1",
      status: "running",
      labels: workflowCardLabels(workflow, "plan", false),
      metadata: { automation: { idempotencyKey: workflowCardKey("crew", "ship", 1, "plan") } },
    };
    const run = vi.fn(async (argv: string[]) => {
      if (argv[0] === "workboard" && argv[1] === "list") {
        return { code: 0, stdout: JSON.stringify({ cards: [openWorkboardCard] }), stderr: "" };
      }
      return AGENT_OK;
    });

    // Neither Direct nor direct-Lobster receives an explicit `board` port; both inspect native Workboard read-only.
    expect(await runDirectWorkflow({ manifest, workflow, run, stateDir: path.join(stateDir, "direct") }))
      .toMatchObject({ ok: false, errors: [expect.stringMatching(/unfinished Workboard run/)] });
    expect(await runSquadLobsterWorkflow({
      manifest, workflow, direct: true, stateDir: path.join(stateDir, "lobster"), approvals: { run },
    })).toMatchObject({ ok: false, errors: [expect.stringMatching(/unfinished Workboard run/)] });
    expect(run.mock.calls.filter(([args]) => args[0] === "agent")).toEqual([]);
  });
});
