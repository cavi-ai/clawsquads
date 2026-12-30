import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { OpenClawPluginApi, OpenClawPluginToolContext } from "../../api.js";
import { runWorkflowApproveAction, runWorkflowStartAction } from "../../src/actions/workflow-actions.js";
import { runPanelAction } from "../../src/control-ui/panel/panel-actions.js";
import { openLedger } from "../../src/ledger/store.js";
import type { SquadManifest } from "../../src/manifest/squad-manifest.js";
import { routerFor } from "../../src/squad/squad-registry.js";
import { createInternalBoardPort, drainInternalBoardRuns } from "../../src/workboard/adapters/index.js";
import { loadDirectWorkflowRun } from "../../src/workflow/direct/direct-state.js";
import { registerSquadWorkflowRunTool, summarizeRunResult } from "../../src/workflow/workflow-run-tool.js";
import { workflowCardKey, workflowCardLabels } from "../../src/workflow/workflow-run.js";
import { boardList, harness } from "../helpers/panel-actions-harness.js";
import { createStaticRegistry } from "../helpers/static-registry.js";

function squadManifest(): SquadManifest {
  return {
    schemaVersion: 1,
    id: "publishing",
    name: "Studio Crew",
    sharedDir: "/srv/squads/publishing/shared",
    privateRoot: "/srv/squads/publishing/private",
    coordinator: { id: "editor", role: "Coordinator" },
    specialists: [{ id: "rev", role: "Recovery" }],
    ephemerals: [],
    sandbox: { enabled: false },
    workflows: [
      {
        id: "shift-pipeline",
        name: "Shift pipeline",
        goal: "Run and record shift batches",
        steps: [
          { id: "run", title: "Run shift", runner: "editor" },
          { id: "record", title: "Record results", runner: "rev", needs: ["run"], check: "submitted.md updated" },
        ],
      },
    ],
  };
}

function setup(manifest = squadManifest()) {
  const workflow = manifest.workflows![0]!;
  manifest.ephemerals = [{ id: "manual", purpose: "Check the recorded results" }];
  workflow.steps.push({ id: "check", title: "Check results", runner: "manual" });
  const consumer = { ...squadManifest(), id: "consumer", coordinator: { id: "lead" },
    sharedMembers: [{ id: "editor", homeSquad: "publishing" }], workflows: [] };
  manifest.coordinator.sharedWith = [consumer.id];
  const registry = createStaticRegistry([
    { id: manifest.id, path: "/tmp/publishing/squad.json", manifest },
    { id: consumer.id, path: "/tmp/consumer/squad.json", manifest: consumer },
  ]);
  const router = routerFor(registry);
  const target = { agentId: "editor", sessionKey: "agent:editor:main", sessionId: "chat-1", lifecycleRevision: "v1" };
  const ledger = openLedger(":memory:");
  onTestFinished(() => ledger.close());
  const notices = ledger.notificationState()!;
  const initial = { id: "c-run", status: "todo", agentId: "editor", labels: workflowCardLabels(workflow, "run", false),
    metadata: { automation: { idempotencyKey: workflowCardKey(manifest.id, workflow.id, 1, "run") } } };
  const startCard = vi.fn(async (cardId: string) => {
    expect(notices.target(`card:${cardId}`, manifest.id)).toMatchObject({ target });
    expect(notices.target("card:c-record", manifest.id)).toMatchObject({ target });
    expect(notices.target(`squad:${manifest.id}`, manifest.id)).toMatchObject({ target });
    return { ok: true as const };
  });
  const { deps } = harness({
    run: async () => boardList(initial),
    readHostConfig: () => ({ agents: { list: [{ id: "editor" }, { id: "rev" }] } }),
    createLinkedCard: async () => ({ ok: true, cardId: "c-record" }),
    startCard, ledger,
  }, manifest);
  const startWorkflow = vi.fn<Parameters<typeof registerSquadWorkflowRunTool>[1]["startWorkflow"]>(
    (squad, workflowId, authorizeAssignment) =>
      runPanelAction({ ...deps, authorizeAssignment }, "workflow-start", { workflowId }),
  );
  let factory: ((ctx: OpenClawPluginToolContext) => {
    name: string;
    execute: (id: string, params: unknown) => Promise<{ content: Array<{ text: string }>; details: Record<string, unknown> }>;
  }) | undefined;
  const api = {
    registerTool(f: typeof factory) { factory = f; },
  } as unknown as OpenClawPluginApi;
  registerSquadWorkflowRunTool(api, {
    router, startWorkflow, captureSession: async () => target,
    approveWorkflow: (_squad, input) => runPanelAction(deps, "workflow-approve", input),
  });
  const call = (agentId: string | undefined, params: unknown, sessionKey = target.sessionKey, context?: Pick<OpenClawPluginToolContext, "config" | "sandboxed">) =>
    factory!({ agentId, sessionKey, sessionId: target.sessionId, senderIsOwner: true,
      inputProvenance: { kind: "external_user" }, ...context }).execute("t1", params);
  return { call, startWorkflow, startCard };
}

describe("squad_workflow_run", () => {
  it("lists saved workflows in chat when workflowId is omitted", async () => {
    const h = setup();
    const res = await h.call("editor", {});
    expect(h.startWorkflow).not.toHaveBeenCalled();
    expect(res.content[0]!.text).toContain("shift-pipeline");
    expect(res.content[0]!.text).toContain("Shift pipeline");
    expect(res.content[0]!.text).toContain("verify: submitted.md updated");
    expect(res.details).toMatchObject({ ok: true, squad: "publishing", workflows: [{ id: "shift-pipeline" }] });
  });

  it("lists the workflow folder in the caller's filesystem", async () => {
    const manifest = squadManifest();
    manifest.sandbox = { enabled: true, backend: "docker" };
    manifest.sharedMount = "/squad";
    const h = setup(manifest);
    const config: OpenClawPluginToolContext["config"] = { agents: { list: [
      { id: "editor", sandbox: { mode: "non-main", docker: { binds: [`${manifest.sharedDir}:/squad:rw`] } } },
    ] } };
    for (const [sandboxed, dir] of [
      [false, `${manifest.sharedDir}/workflows/shift-pipeline`],
      [true, "/squad/workflows/shift-pipeline"],
    ] as const) {
      const result = await h.call("editor", {}, undefined, { config, sandboxed });
      expect(result.content[0]!.text).toContain(`[folder: ${dir}]`);
      expect(result.details).toMatchObject({ workflows: [{ dir }] });
    }
  });

  it("starts a saved workflow immediately and binds created/reused cards to the calling session", async () => {
    const h = setup();
    const res = await h.call("editor", { workflowId: "shift-pipeline" });
    expect(h.startCard).toHaveBeenCalledOnce();
    expect(res.content[0]!.text).toContain("run 1 is active: 1 started (run), 1 created, 1 reused.");
    expect(res.details.guidance).toMatchObject([{ stepId: "check", runner: "manual" }]);
  });

  it("resolves a borrowed worker's consumer squad and refuses to start from a worker session", async () => {
    const h = setup();
    const session = "agent:editor:clawsquads:consumer:card:assigned";
    expect((await h.call("editor", {}, session)).details).toMatchObject({ squad: "consumer", workflows: [] });
    await expect(h.call("editor", { workflowId: "shift-pipeline" }, session)).rejects.toThrow(/No workflow.*consumer/);
    await expect(h.call("editor", { workflowId: "shift-pipeline" },
      "agent:editor:clawsquads:publishing:card:assigned")).rejects.toThrow(/operator conversation/);
    expect(h.startWorkflow).not.toHaveBeenCalled();
  });

  it("refuses unknown workflows and non-members cleanly", async () => {
    const h = setup();
    await expect(h.call("editor", { workflowId: "missing" })).rejects.toThrow(/No workflow "missing"/);
    await expect(h.call("outsider", {})).rejects.toThrow(/not a member/);
  });

  it.each([{ token: "missing-token" }, { approvalId: "missing-approval" }])(
    "looks up a Lobster checkpoint even when the workflow defaults to Workboard",
    async (handle) => {
      const h = setup();
      await expect(h.call("editor", { workflowId: "shift-pipeline", approve: false, ...handle }))
        .rejects.toThrow("No matching Lobster checkpoint in this squad");
    },
  );

  it("reports non-Workboard engine outcomes accurately", () => {
    const cases: Array<[Parameters<typeof summarizeRunResult>[1], string]> = [
      [{ ok: true, engine: "direct", status: "ok", runId: "shift-pipeline-r1", completedSteps: ["run", "record"] }, "(direct) run shift-pipeline-r1: status `ok`, 2 completed (run, record)"],
      [{ ok: true, engine: "lobster", status: "needs_approval", output: [{ a: 1 }], requiresApproval: { prompt: "Ship?" } }, "Approval required: Ship?"],
      [{ ok: true, engine: "swarm", status: "exported", runId: "sw-1", runDir: "/tmp/sw-1" }, "bundle exported for run `sw-1` at /tmp/sw-1"],
      [{ ok: true, engine: "langgraph", status: "needs_approval", threadId: "th-1" }, "(langgraph) thread `th-1`: status `needs_approval`"],
    ];
    for (const [result, expected] of cases) {
      const text = summarizeRunResult("shift-pipeline", result).join("\n");
      expect(text).toContain(expected);
      expect(text).not.toContain("0 started, 0 created, 0 reused");
    }
  });

  it("resumes or cancels real Direct checkpoints on disk via runWorkflowApproveAction and rejects incomplete resume calls", async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "wf-run-tool-direct-"));
    const boardDir = path.join(stateDir, "boards");
    const directDir = path.join(stateDir, "clawsquads", "direct");
    vi.stubEnv("OPENCLAW_STATE_DIR", stateDir);
    onTestFinished(async () => {
      await drainInternalBoardRuns();
      vi.unstubAllEnvs();
      await fs.rm(stateDir, { recursive: true, force: true });
    });

    const manifest = squadManifest();
    manifest.workflows![0]!.steps[1]!.approval = { prompt: "Approve recording?" };
    const registry = createStaticRegistry([{ id: manifest.id, path: path.join(stateDir, "squad.json"), manifest }]);
    const router = routerFor(registry);
    const target = { agentId: "editor", sessionKey: "agent:editor:main", sessionId: "chat-1", lifecycleRevision: "v1" };
    const run = vi.fn(async () => ({ code: 0, stderr: "", stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text: "step done" }] } }) }));
    const board = createInternalBoardPort({ manifest, stateDir: boardDir, run });
    const ledger = openLedger(":memory:");
    onTestFinished(() => ledger.close());
    const { deps } = harness({
      run,
      registry,
      ledger,
      workboard: board,
      boardStateDir: boardDir,
      readHostConfig: () => ({ agents: { list: [{ id: "editor" }, { id: "rev" }] } }),
    }, manifest);

    let factory: ((ctx: OpenClawPluginToolContext) => { execute: (id: string, params: unknown) => Promise<{ content: Array<{ text: string }>; details: Record<string, unknown> }> }) | undefined;
    registerSquadWorkflowRunTool({ registerTool(f: typeof factory) { factory = f; } } as unknown as OpenClawPluginApi, {
      router,
      captureSession: async () => target,
      startWorkflow: (squad, workflowId, authorizeAssignment) =>
        runWorkflowStartAction({ ...deps, authorizeAssignment }, squad, { workflowId, engine: "direct" }),
      approveWorkflow: (squad, input) =>
        runWorkflowApproveAction(deps, squad, input),
    });
    const call = (params: unknown, sessionKey = target.sessionKey) =>
      factory!({ agentId: "editor", sessionKey, sessionId: target.sessionId, senderIsOwner: true, inputProvenance: { kind: "external_user" } }).execute("t", params);

    const started1 = await runWorkflowStartAction(deps, manifest, { workflowId: "shift-pipeline", engine: "direct" });
    expect(started1).toMatchObject({ ok: true, engine: "direct", status: "needs_approval" });
    const runId1 = String((started1 as { runId: string }).runId);
    const approved = await call({ workflowId: "shift-pipeline", approve: true, runId: runId1, stepId: "record" });
    expect(approved.content[0]!.text).toContain(`(direct) run ${runId1}: status \`ok\``);
    expect(await loadDirectWorkflowRun(manifest.id, runId1, directDir)).toMatchObject({ status: "ok", steps: { record: { status: "done" } } });

    const started2 = await runWorkflowStartAction(deps, manifest, { workflowId: "shift-pipeline", engine: "direct" });
    expect(started2).toMatchObject({ ok: true, engine: "direct", status: "needs_approval" });
    const runId2 = String((started2 as { runId: string }).runId);
    const cancelled = await call({ workflowId: "shift-pipeline", approve: false, runId: runId2, stepId: "record" });
    expect(cancelled.content[0]!.text).toContain(`(direct) run ${runId2}: status \`cancelled\``);
    expect(await loadDirectWorkflowRun(manifest.id, runId2, directDir)).toMatchObject({ status: "cancelled" });

    await expect(call({ approve: true, runId: runId1 })).rejects.toThrow(/requires `workflowId`/);
    await expect(call({ workflowId: "shift-pipeline", runId: runId1 })).rejects.toThrow(/requires `approve: true` or `approve: false`/);
    await expect(call({ workflowId: "shift-pipeline", approve: true })).rejects.toThrow(/requires a Direct `runId` or a Lobster/);
    await expect(call({ workflowId: "shift-pipeline", approve: true, stepId: "record" })).rejects.toThrow(/requires a Direct `runId` or a Lobster/);
    await expect(call({ workflowId: "shift-pipeline", approve: true, runId: runId1, token: "tok-123" })).rejects.toThrow(/either Direct or Lobster/);
    await expect(call({ workflowId: "shift-pipeline", approve: true, token: "tok-123" }, "agent:editor:clawsquads:publishing:card:assigned")).rejects.toThrow(/operator conversation/);

    await expect(call({ workflowId: "shift-pipeline", approve: true, runId: "shift-pipeline-r999" })).rejects.toThrow(/Could not approve workflow shift-pipeline:/);

    let noDepFactory: typeof factory;
    registerSquadWorkflowRunTool({ registerTool(f: typeof factory) { noDepFactory = f; } } as unknown as OpenClawPluginApi, {
      router, captureSession: async () => target, startWorkflow: async () => ({ ok: true }),
    });
    await expect(noDepFactory!({ agentId: "editor", sessionKey: target.sessionKey, sessionId: target.sessionId, senderIsOwner: true, inputProvenance: { kind: "external_user" } }).execute("t", { workflowId: "shift-pipeline", approve: true, token: "tok" })).rejects.toThrow(/not available/);
  });
});
