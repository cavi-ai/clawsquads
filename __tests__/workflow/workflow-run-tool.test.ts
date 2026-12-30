import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { OpenClawPluginApi, OpenClawPluginToolContext } from "../../api.js";
import { runPanelAction } from "../../src/control-ui/panel/panel-actions.js";
import { openLedger } from "../../src/ledger/store.js";
import type { SquadManifest } from "../../src/manifest/squad-manifest.js";
import { routerFor } from "../../src/squad/squad-registry.js";
import { registerSquadWorkflowRunTool } from "../../src/workflow/workflow-run-tool.js";
import { workflowCardKey, workflowCardLabels } from "../../src/workflow/workflow-run.js";
import { boardList, harness } from "../helpers/panel-actions-harness.js";

function squadManifest(): SquadManifest {
  return {
    schemaVersion: 1,
    id: "career",
    name: "Career Crew",
    sharedDir: "/srv/squads/career/shared",
    privateRoot: "/srv/squads/career/private",
    coordinator: { id: "margaret", role: "Coordinator" },
    specialists: [{ id: "rev", role: "Recovery" }],
    ephemerals: [],
    sandbox: { enabled: false },
    workflows: [
      {
        id: "shift-pipeline",
        name: "Shift pipeline",
        goal: "Run and record shift batches",
        steps: [
          { id: "run", title: "Run shift", runner: "margaret" },
          { id: "record", title: "Record results", runner: "rev", needs: ["run"], check: "submitted.md updated" },
        ],
      },
    ],
  };
}

function setup() {
  const manifest = squadManifest();
  const workflow = manifest.workflows![0]!;
  manifest.ephemerals = [{ id: "manual", purpose: "Check the recorded results" }];
  workflow.steps.push({ id: "check", title: "Check results", runner: "manual" });
  const consumer = { ...squadManifest(), id: "consumer", coordinator: { id: "lead" },
    sharedMembers: [{ id: "margaret", homeSquad: "career" }], workflows: [] };
  manifest.coordinator.sharedWith = [consumer.id];
  const registry = {
    get: (id: string) => id === manifest.id ? { manifest } : id === consumer.id ? { manifest: consumer } : undefined,
    byMember: (id: string) => (id === "margaret" || id === "rev" ? { manifest, path: "/tmp/squad.json" } : undefined),
    list: () => [{ id: manifest.id, manifest }, { id: consumer.id, manifest: consumer }],
  };
  const router = routerFor(registry as never);
  const target = { agentId: "margaret", sessionKey: "agent:margaret:main", sessionId: "chat-1", lifecycleRevision: "v1" };
  const ledger = openLedger(":memory:");
  onTestFinished(() => ledger.close());
  const notices = ledger.notificationState()!;
  const initial = { id: "c-run", status: "todo", agentId: "margaret", labels: workflowCardLabels(workflow, "run", false),
    metadata: { automation: { idempotencyKey: workflowCardKey(manifest.id, workflow.id, 1, "run") } } };
  const startCard = vi.fn(async (cardId: string) => {
    expect(notices.target(`card:${cardId}`, manifest.id)).toMatchObject({ target });
    expect(notices.target("card:c-record", manifest.id)).toMatchObject({ target });
    return { ok: true as const };
  });
  const { deps } = harness({
    run: async () => boardList(initial),
    readHostConfig: () => ({ agents: { list: [{ id: "margaret" }, { id: "rev" }] } }),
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
  registerSquadWorkflowRunTool(api, { router, startWorkflow, captureSession: async () => target });
  const call = (agentId: string | undefined, params: unknown, sessionKey = target.sessionKey) =>
    factory!({ agentId, sessionKey, sessionId: target.sessionId, senderIsOwner: true,
      inputProvenance: { kind: "external_user" } }).execute("t1", params);
  return { call, startWorkflow, startCard };
}

describe("squad_workflow_run", () => {
  it("lists saved workflows in chat when workflowId is omitted", async () => {
    const h = setup();
    const res = await h.call("margaret", {});
    expect(h.startWorkflow).not.toHaveBeenCalled();
    expect(res.content[0]!.text).toContain("shift-pipeline");
    expect(res.content[0]!.text).toContain("Shift pipeline");
    expect(res.content[0]!.text).toContain("verify: submitted.md updated");
    expect(res.details).toMatchObject({ ok: true, squad: "career", workflows: [{ id: "shift-pipeline" }] });
  });

  it("starts a saved workflow immediately and binds created/reused cards to the calling session", async () => {
    const h = setup();
    const res = await h.call("margaret", { workflowId: "shift-pipeline" });
    expect(h.startCard).toHaveBeenCalledOnce();
    expect(res.content[0]!.text).toContain("run 1 is active: 1 started (run), 1 created, 1 reused.");
    expect(res.details.guidance).toMatchObject([{ stepId: "check", runner: "manual" }]);
  });

  it("resolves a borrowed worker's consumer squad and refuses to start from a worker session", async () => {
    const h = setup();
    const session = "agent:margaret:clawsquads:consumer:card:assigned";
    expect((await h.call("margaret", {}, session)).details).toMatchObject({ squad: "consumer", workflows: [] });
    await expect(h.call("margaret", { workflowId: "shift-pipeline" }, session)).rejects.toThrow(/No workflow.*consumer/);
    await expect(h.call("margaret", { workflowId: "shift-pipeline" },
      "agent:margaret:clawsquads:career:card:assigned")).rejects.toThrow(/operator conversation/);
    expect(h.startWorkflow).not.toHaveBeenCalled();
  });

  it("refuses unknown workflows and non-members cleanly", async () => {
    const h = setup();
    await expect(h.call("margaret", { workflowId: "missing" })).rejects.toThrow(/No workflow "missing"/);
    await expect(h.call("outsider", {})).rejects.toThrow(/not a member/);
  });

  it("reports non-Workboard engine outcomes accurately and binds reused step IDs via listCards", async () => {
    const manifest = squadManifest();
    const workflow = manifest.workflows![0]!;
    const registry = { get: (id: string) => id === manifest.id ? { manifest } : undefined, byMember: () => ({ manifest, path: "/tmp/s.json" }), list: () => [{ id: manifest.id, manifest }] };
    const router = routerFor(registry as never);
    const target = { agentId: "margaret", sessionKey: "agent:margaret:main", sessionId: "chat-1", lifecycleRevision: "v1" };
    const onAssignment = vi.fn(async () => {});
    const listCards = vi.fn(async () => [{ id: "reused-card", status: "todo", labels: workflowCardLabels(workflow, "run", false), metadata: { automation: { idempotencyKey: workflowCardKey(manifest.id, workflow.id, 1, "run") } } }]);
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ ok: true, engine: "direct", status: "ok", runId: "shift-pipeline-r1", completedSteps: ["run", "record"] }, "(direct) run shift-pipeline-r1: status `ok`, 2 completed (run, record)"],
      [{ ok: true, engine: "lobster", status: "needs_approval", output: [{ a: 1 }], requiresApproval: { prompt: "Ship?" } }, "Approval required: Ship?"],
      [{ ok: true, engine: "swarm", status: "exported", runId: "sw-1", runDir: "/tmp/sw-1" }, "bundle exported for run `sw-1` at /tmp/sw-1"],
      [{ ok: true, engine: "langgraph", status: "needs_approval", threadId: "th-1" }, "(langgraph) thread `th-1`: status `needs_approval`"],
    ];
    for (const [result, expected] of cases) {
      let factory: ((ctx: OpenClawPluginToolContext) => { execute: (id: string, params: unknown) => Promise<{ content: Array<{ text: string }> }> }) | undefined;
      registerSquadWorkflowRunTool({ registerTool(f: typeof factory) { factory = f; } } as unknown as OpenClawPluginApi, {
        router, captureSession: async () => target, startWorkflow: async () => result as never,
      });
      const res = await factory!({ agentId: "margaret", sessionKey: target.sessionKey, sessionId: target.sessionId, senderIsOwner: true, inputProvenance: { kind: "external_user" } }).execute("t", { workflowId: "shift-pipeline" });
      expect(res.content[0]!.text).toContain(expected);
      expect(res.content[0]!.text).not.toContain("0 started, 0 created, 0 reused");
    }
    let factory: ((ctx: OpenClawPluginToolContext) => { execute: (id: string, params: unknown) => Promise<{ content: Array<{ text: string }> }> }) | undefined;
    registerSquadWorkflowRunTool({ registerTool(f: typeof factory) { factory = f; } } as unknown as OpenClawPluginApi, {
      router, captureSession: async () => target, onAssignment, listCards,
      startWorkflow: async () => ({ ok: true, run: 1, started: [], created: [{ stepId: "record", cardId: "new-card" }], reused: ["run"] }),
    });
    const before = Date.now();
    await factory!({ agentId: "margaret", sessionKey: target.sessionKey, sessionId: target.sessionId, senderIsOwner: true, inputProvenance: { kind: "external_user" } }).execute("t", { workflowId: "shift-pipeline" });
    expect(onAssignment).toHaveBeenCalledWith(expect.anything(), manifest.id, "new-card", expect.any(Number));
    expect(onAssignment).toHaveBeenCalledWith(expect.anything(), manifest.id, "reused-card", expect.any(Number));
    expect((onAssignment.mock.calls[0] as unknown[])[3] as number).toBeGreaterThanOrEqual(before);
  });

  it("resumes or cancels paused Direct/Lobster checkpoints from operator chat and rejects incomplete resume calls", async () => {
    const manifest = squadManifest();
    const registry = { get: (id: string) => id === manifest.id ? { manifest } : undefined, byMember: () => ({ manifest, path: "/tmp/s.json" }), list: () => [{ id: manifest.id, manifest }] };
    const router = routerFor(registry as never);
    const target = { agentId: "margaret", sessionKey: "agent:margaret:main", sessionId: "chat-1", lifecycleRevision: "v1" };
    const approveWorkflow = vi.fn<NonNullable<Parameters<typeof registerSquadWorkflowRunTool>[1]["approveWorkflow"]>>(
      async (_m, input) => ({
        ok: true,
        engine: input.token ? "lobster" : "direct",
        status: input.approve ? "ok" : "cancelled",
        ...(input.runId ? { runId: input.runId } : {}),
      }),
    );
    let factory: ((ctx: OpenClawPluginToolContext) => { execute: (id: string, params: unknown) => Promise<{ content: Array<{ text: string }>; details: Record<string, unknown> }> }) | undefined;
    registerSquadWorkflowRunTool({ registerTool(f: typeof factory) { factory = f; } } as unknown as OpenClawPluginApi, {
      router, captureSession: async () => target, startWorkflow: async () => ({ ok: true }), approveWorkflow,
    });
    const call = (params: unknown, sessionKey = target.sessionKey) =>
      factory!({ agentId: "margaret", sessionKey, sessionId: target.sessionId, senderIsOwner: true, inputProvenance: { kind: "external_user" } }).execute("t", params);

    const approved = await call({ workflowId: "shift-pipeline", approve: true, runId: "shift-r1", stepId: "record" });
    expect(approveWorkflow).toHaveBeenCalledWith(manifest, { workflowId: "shift-pipeline", approve: true, runId: "shift-r1", stepId: "record" });
    expect(approved.content[0]!.text).toContain("(direct) run shift-r1: status `ok`");

    const cancelled = await call({ workflowId: "shift-pipeline", approve: false, token: "tok-123" });
    expect(approveWorkflow).toHaveBeenCalledWith(manifest, { workflowId: "shift-pipeline", approve: false, token: "tok-123" });
    expect(cancelled.content[0]!.text).toContain("(lobster): status `cancelled`");

    await expect(call({ approve: true, runId: "shift-r1" })).rejects.toThrow(/requires `workflowId`/);
    await expect(call({ workflowId: "shift-pipeline", runId: "shift-r1" })).rejects.toThrow(/requires `approve: true` or `approve: false`/);
    await expect(call({ workflowId: "shift-pipeline", approve: true })).rejects.toThrow(/at least one of/);
    await expect(call({ workflowId: "shift-pipeline", approve: true, token: "tok-123" }, "agent:margaret:clawsquads:career:card:assigned")).rejects.toThrow(/operator conversation/);

    approveWorkflow.mockResolvedValueOnce({ ok: false, errors: ["checkpoint expired"] });
    await expect(call({ workflowId: "shift-pipeline", approve: true, approvalId: "ap-1" })).rejects.toThrow(/Could not approve workflow shift-pipeline: checkpoint expired/);

    let noDepFactory: typeof factory;
    registerSquadWorkflowRunTool({ registerTool(f: typeof factory) { noDepFactory = f; } } as unknown as OpenClawPluginApi, {
      router, captureSession: async () => target, startWorkflow: async () => ({ ok: true }),
    });
    await expect(noDepFactory!({ agentId: "margaret", sessionKey: target.sessionKey, sessionId: target.sessionId, senderIsOwner: true, inputProvenance: { kind: "external_user" } }).execute("t", { workflowId: "shift-pipeline", approve: true, token: "tok" })).rejects.toThrow(/not available/);
  });
});
