import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeMessagePresentation } from "openclaw/plugin-sdk/interactive-runtime";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "../../api.js";
import { openLedger, type Ledger } from "../../src/ledger/store.js";
import type { SquadManifest } from "../../src/manifest/squad-manifest.js";
import { bindingFor, registerSquadNotifications } from "../../src/notifications.js";
import { cardOutcome } from "../../src/workboard/card-outcome.js";
import { createInternalBoardPort, drainInternalBoardRuns } from "../../src/workboard/internal-board-store.js";
import type { ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { proposalDigest } from "../../src/workflow/workflow-proposals.js";
import { submitPendingDecision } from "../../src/workflow/approval-prompt.js";
import { WORKFLOW_APPROVAL_LABEL, workflowRevision } from "../../src/workflow/workflow-run.js";

const target = { agentId: "lead", sessionKey: "agent:lead:main", sessionId: "first", lifecycleRevision: "v1" };
const manifest = { schemaVersion: 1, id: "studio", name: "Studio", coordinator: { id: "lead" }, specialists: [], sandbox: { enabled: false } } as unknown as SquadManifest;
const ledgers = new Set<Ledger>();
afterEach(() => {
  for (const ledger of ledgers) ledger.close();
  ledgers.clear();
});

function memoryLedger(): Ledger {
  const ledger = openLedger(":memory:");
  ledgers.add(ledger);
  return ledger;
}

function harness(decision = "allow-once", current = manifest, run?: ClawCommandRunner) {
  const ledger = memoryLedger();
  const db = ledger.notificationState()!;
  db.remember("card:task", manifest.id, target, 1);
  const captureSessionGeneration = vi.fn(async () => ({ ...target, storePath: "/store" }));
  const postSessionNotice = vi.fn(async (_params: Parameters<OpenClawPluginApi["runtime"]["system"]["postSessionNotice"]>[0]) =>
    ({ status: "posted", delivered: true }));
  const enqueueSystemEvent = vi.fn(() => true);
  const registerService = vi.fn<OpenClawPluginApi["registerService"]>();
  const api = { on: vi.fn(), registerService, logger: { warn: vi.fn() }, runtime: { system: { captureSessionGeneration, postSessionNotice, enqueueSystemEvent } } };
  const callGateway = vi.fn(async (method: string) => {
    if (method === "plugin.approval.request") return { status: "accepted", id: "plugin:one" };
    if (method === "plugin.approval.waitDecision") return { id: "plugin:one", decision };
    throw new Error(method);
  });
  const approveGate = vi.fn(async () => ({ ok: true }));
  const approveWorkflowProposal = vi.fn(async () => ({ ok: true }));
  const rejectWorkflowProposal = vi.fn(async () => true);
  const deps = {
    registry: { get: () => ({ manifest: current }) }, run, ledger,
    callGateway, approveGate, approveWorkflowProposal, rejectWorkflowProposal, expireLive: vi.fn(),
  };
  const service = registerSquadNotifications(api as unknown as OpenClawPluginApi, deps as unknown as Parameters<typeof registerSquadNotifications>[1]);
  return { service, db, ledger, postSessionNotice, enqueueSystemEvent, captureSessionGeneration, callGateway, approveGate, approveWorkflowProposal, rejectWorkflowProposal,
    registration: registerService.mock.calls[0]?.[0], expireLive: deps.expireLive };
}

const base = { id: "task", title: "Publish report", agentId: "editor", updatedAt: 50, notes: "Private instructions" };
const completed = { id: "one", kind: "completed", createdAt: 40, message: "Workboard card moved to done." };
const failed = { id: "two", kind: "failed", createdAt: 50, message: "Waiting for the export" };
const blocked = { ...base, status: "blocked", metadata: { notifications: [failed] } };

describe("assignment session", () => {
  it("publishes committed internal results to the session and panel without a read or timer tick", async () => {
    const squad = { ...manifest, board: { adapter: "internal" } };
    const run = async () => ({ code: 0, stdout: JSON.stringify({ result: { payloads: [{ text: "Report saved" }] } }), stderr: "" });
    const h = harness("deny", squad, run);
    const emit = vi.fn();
    const service = h.registration;
    if (service?.apiVersion !== 2) throw new Error("Missing notification service");
    const ctx = { scheduler: { scope: () => ({ schedule() {}, stop: async () => {} }) }, gatewayEvents: { emit } };
    const stateDir = await mkdtemp(join(tmpdir(), "session-board-"));
    const board = createInternalBoardPort({ run, stateDir });
    try {
      const task = await board.createCard({ boardId: squad.id, agentId: "lead", title: "Write report", priority: "normal" });
      if (!task.ok) throw new Error(task.errors.join("; "));
      h.db.remember(`card:${task.value.cardId}`, squad.id, target, 1);
      await service.start(ctx as Parameters<typeof service.start>[0]);
      expect(await board.startCard(task.value.cardId)).toMatchObject({ ok: true });
      await drainInternalBoardRuns(squad.id);
      await vi.waitFor(() => expect(h.postSessionNotice).toHaveBeenCalledWith(expect.objectContaining({
        generation: expect.objectContaining(target), notice: expect.objectContaining({ text: expect.stringContaining("Report saved") }),
      })));
      expect(h.postSessionNotice).toHaveBeenCalledTimes(1);
      expect(h.expireLive).toHaveBeenCalledWith(squad);
      expect(emit).toHaveBeenCalledWith("board-changed", { squadId: squad.id }, { scope: "operator.read" });
      expect(h.callGateway).not.toHaveBeenCalled();
      await service.stop?.(ctx as Parameters<typeof service.start>[0]);
      emit.mockClear();
      await board.archiveCard({ id: task.value.cardId });
      expect(emit).not.toHaveBeenCalled();
    } finally {
      await drainInternalBoardRuns(squad.id);
      await rm(stateDir, { recursive: true, force: true });
    }
  });

  it.each(["done", "blocked"])("delivers an internal %s transition once and ignores an older execution", async (status) => {
    const h = harness();
    const squad = { ...manifest, board: { adapter: "internal" } };
    const task = { ...base, status, startedAt: 10, execution: { runId: "run_one", finishedAt: 50, error: "Export stopped" },
      events: [{ kind: "moved", fromStatus: "running", toStatus: status, at: 50 }, { kind: status === "done" ? "completed" : "failed", at: 50 }],
      metadata: { automation: { summary: "Export saved" } } };
    h.service.onBoardRead(squad, [{ ...task, startedAt: 60 }], []);
    h.service.onBoardRead(squad, [{ ...task, events: [{ kind: "moved", fromStatus: "todo", toStatus: status, at: 50 }] }], []);
    h.service.onBoardRead(squad, [task], []);
    h.service.onBoardRead(squad, [task], []);
    await vi.waitFor(() => expect(h.postSessionNotice).toHaveBeenCalledTimes(1));
    expect(h.postSessionNotice).toHaveBeenCalledWith(expect.objectContaining({
      generation: expect.objectContaining(target),
      notice: expect.objectContaining({ text: expect.stringContaining(status === "done" ? "Export saved" : "Export stopped") }),
    }));
    expect(h.callGateway).not.toHaveBeenCalled();
  });

  it("keeps the native request authoritative until its deadline without deciding the gate on expiry", async () => {
    const ledger = memoryLedger();
    const db = ledger.notificationState()!;
    const gate = { workflowId: "publish", runId: "publish-r1", run: 1, stepId: "send", title: "Send",
      prompt: "Send?", runner: "editor", stale: false, requestedAt: 30 };
    const key = bindingFor(manifest.id, gate);
    expect(db.reserve(key, 100, 30)).toBe(true);
    db.accepted(key, "plugin:send", 30, 80);
    const decide = (now: number) => submitPendingDecision({ ledger, now: () => now }, manifest.id, gate, true);
    expect(db.activePrompts(manifest.id, 79).byBinding.get(key)?.approvalId).toBe("plugin:send");
    expect(await decide(79)).toEqual({ ok: false, errors: ["Resolve the active request in OpenClaw."] });
    expect(db.activePrompts(manifest.id, 80).byBinding.has(key)).toBe(false);
    expect(await decide(80)).toBeUndefined();
    expect(db.prompt(key)?.expires).toBe(80);
  });

  it("removes an expired request and refreshes the panel even when the board did not change", async () => {
    const h = harness();
    const emit = vi.fn();
    if (h.registration?.apiVersion !== 2) throw new Error("Missing notification service");
    await h.registration.start({
      scheduler: { scope: () => ({ schedule() {}, stop: async () => {} }) }, gatewayEvents: { emit },
    } as Parameters<typeof h.registration.start>[0]);
    const gate = { workflowId: "write", runId: "write-r1", run: 1, stepId: "ship", title: "Publish", prompt: "Send the report?",
      runner: "editor", stale: false, requestedAt: 50 };
    const key = bindingFor(manifest.id, gate);
    h.db.reserve(key, 60, 50);
    h.db.accepted(key, "plugin:expired", 50);
    h.service.onBoardRead(manifest, [], [], [gate]);
    await vi.waitFor(() => expect(h.db.prompt(key)?.id).toBeNull());
    expect(h.expireLive).toHaveBeenCalledWith(manifest);
    expect(emit).toHaveBeenCalledWith("approval-settled", { squadId: manifest.id }, { scope: "operator.read" });
    expect(h.callGateway).not.toHaveBeenCalled();
    expect(h.approveGate).not.toHaveBeenCalled();
  });

  it("uses the host deadline even when acceptance arrives after expiry", async () => {
    const h = harness();
    const gate = { workflowId: "write", runId: "write-r1", run: 1, stepId: "ship", title: "Publish", prompt: "Send the report?",
      runner: "editor", stale: false, requestedAt: 50 };
    const key = bindingFor(manifest.id, gate);
    const accepted = { status: "accepted", id: "plugin:one", createdAtMs: 70, expiresAtMs: 90 };
    h.callGateway.mockResolvedValueOnce(accepted);
    h.service.onBoardRead(manifest, [], [], [gate]);
    await vi.waitFor(() => expect(h.db.prompt(key)).toMatchObject({ id: null, attempts: 0, requestedAt: 70, expires: 90 }));
    expect(h.callGateway).toHaveBeenCalledTimes(1);
    expect(h.approveGate).not.toHaveBeenCalled();
  });

  it("reports a manual move accurately, then sends follow-up comment updates quietly as system events", async () => {
    const h = harness();
    const task = { ...base, status: "done", completedAt: 40, runId: "next",
      metadata: { notifications: [{ ...completed, runId: "first" }], comments: [{ createdAt: 30, body: "Still exporting" }] } };
    h.service.onBoardRead(manifest, [task], []);
    await vi.waitFor(() => expect(h.postSessionNotice).toHaveBeenCalledTimes(1));
    expect(h.postSessionNotice).toHaveBeenCalledWith(expect.objectContaining({
      generation: expect.objectContaining(target),
      systemEvent: expect.stringContaining("squad_card_status"),
      notice: expect.objectContaining({
        type: "squad-notice",
        viewVersion: 1,
        text: "editor · Completed — Publish report: Still exporting",
        data: expect.objectContaining({ kind: "card", tone: "success", status: "Completed", title: "Publish report", cardId: "task" }),
      }),
    }));
    const firstCall = h.postSessionNotice.mock.calls[0]?.[0] as unknown as { deliver?: unknown; notice: { presentation?: unknown } };
    expect(firstCall.deliver).toBeUndefined();
    expect(normalizeMessagePresentation(firstCall.notice.presentation)).toBeDefined();

    const updated = { ...task, metadata: { ...task.metadata, comments: [{ createdAt: 55, body: "Two exports ready" }] } };
    h.service.onBoardRead(manifest, [updated], []);
    h.service.onBoardRead(manifest, [updated], []);
    await vi.waitFor(() => expect(h.enqueueSystemEvent).toHaveBeenCalledTimes(1));
    expect(h.postSessionNotice).toHaveBeenCalledTimes(1);
    expect(h.enqueueSystemEvent).toHaveBeenCalledWith(
      expect.stringContaining("squad_card_status"),
      expect.objectContaining({
        agentId: target.agentId,
        sessionKey: target.sessionKey,
        contextKey: "clawsquads:card:task:update",
        replace: true,
      }),
    );
    expect(h.enqueueSystemEvent.mock.calls[0]?.[0]).not.toContain("Two exports ready");
    expect(h.callGateway).not.toHaveBeenCalled();
  });

  it("retains the blocker and latest note without firing an approval prompt", async () => {
    const h = harness();
    const task = { ...blocked, metadata: { ...blocked.metadata, comments: [{ createdAt: 55, body: "One file left" }] } };
    h.service.onBoardRead(manifest, [task], []);
    h.service.onBoardRead(manifest, [task], []);
    await vi.waitFor(() => expect(h.postSessionNotice).toHaveBeenCalledTimes(1));
    expect(h.postSessionNotice).toHaveBeenCalledWith(expect.objectContaining({
      notice: expect.objectContaining({
        type: "squad-notice",
        viewVersion: 1,
        text: "editor · Blocked — Publish report: Waiting for the export",
        data: expect.objectContaining({
          kind: "card",
          tone: "danger",
          status: "Blocked",
          title: "Publish report",
          sections: expect.arrayContaining([
            expect.objectContaining({ label: "Latest update" }),
          ]),
        }),
      }),
      systemEvent: expect.stringContaining("task"),
    }));
    expect(h.callGateway).not.toHaveBeenCalled();
  });

  it("posts Ready for review notices without extra approval prompts and notifies blocked cards without notification events", async () => {
    const h = harness("deny");
    const review = { ...base, startedAt: 10, status: "review", metadata: { comments: [{ createdAt: 20, body: "Draft ready" }] } };
    h.service.onBoardRead(manifest, [review], []);
    h.service.onBoardRead(manifest, [review], []);
    await vi.waitFor(() => expect(h.postSessionNotice).toHaveBeenCalledTimes(1));
    expect(h.postSessionNotice).toHaveBeenCalledWith(expect.objectContaining({
      notice: expect.objectContaining({
        data: expect.objectContaining({ status: "Ready for review", tone: "info" }),
      }),
    }));
    expect(h.callGateway).not.toHaveBeenCalled();

    const silentBlock = { id: "child", title: "Follow up", agentId: "editor", status: "blocked", updatedAt: 80 };
    await h.service.onAssignment({ agentId: "editor", sessionKey: "agent:editor:clawsquads:studio:card:task" }, manifest.id, "child", 60, ["task"]);
    h.service.onBoardRead(manifest, [silentBlock], []);
    await vi.waitFor(() => expect(h.postSessionNotice).toHaveBeenCalledTimes(2));
    expect(h.postSessionNotice).toHaveBeenLastCalledWith(expect.objectContaining({
      notice: expect.objectContaining({
        data: expect.objectContaining({ status: "Blocked", tone: "danger", cardId: "child" }),
      }),
    }));
  });

  it("does not route unrelated cards or children with parents from different conversations", async () => {
    const h = harness();
    const other = { ...target, sessionKey: "agent:lead:webchat:other", sessionId: "other" };
    h.db.remember("card:other", manifest.id, other, 1);
    await h.service.onAssignment(target, manifest.id, "assigned", 2);
    await h.service.onAssignment({ agentId: "editor", sessionKey: "agent:editor:clawsquads:studio:card:task" },
      manifest.id, "mixed", 2, ["task", "other"]);
    expect(h.db.target("card:mixed", manifest.id)).toBeUndefined();
    h.service.onBoardRead(manifest, [blocked, { ...blocked, id: "panel" }], []);
    await vi.waitFor(() => expect(h.postSessionNotice).toHaveBeenCalledTimes(1));
    expect(h.postSessionNotice).toHaveBeenCalledWith(expect.objectContaining({
      notice: expect.objectContaining({ data: expect.objectContaining({ cardId: "task" }) }),
    }));
  });

  it("limits even an operator turn to the card's current assignment conversation", async () => {
    const h = harness();
    await expect(h.service.canDecideCard(target, manifest.id, "task")).resolves.toBe(true);
    await expect(h.service.canDecideCard({ ...target, sessionKey: "agent:lead:webchat:other" }, manifest.id, "task")).resolves.toBe(false);
    await expect(h.service.canDecideCard(target, manifest.id, "unrouted")).resolves.toBe(false);
    h.captureSessionGeneration.mockResolvedValue({ ...target, lifecycleRevision: "v2", storePath: "/store" });
    await expect(h.service.canDecideCard(target, manifest.id, "task")).resolves.toBe(false);
  });

  it("routes workflow proposal changes through native plugin.approval.request with diff details", async () => {
    const prev = { id: "ship", name: "Ship", steps: [{ id: "build", title: "Build", runner: "lead", notes: "Draft locally" }] };
    const next = { ...prev, steps: [{ ...prev.steps[0]!, runner: "editor", notes: "Publish the draft", priority: "high" as const, ephemeral: "reviewer" }] };
    const entry = { workflow: next, submittedBy: "editor", submittedAt: new Date().toISOString() };

    const approved = harness("allow-once");
    await approved.service.workflow(target, entry, manifest, prev);
    await vi.waitFor(() => expect(approved.approveWorkflowProposal).toHaveBeenCalledTimes(1));
    expect(approved.approveWorkflowProposal).toHaveBeenCalledWith(manifest, entry, expect.any(String), workflowRevision(prev));
    expect(approved.callGateway).toHaveBeenCalledWith("plugin.approval.request", expect.objectContaining({
      title: "Approve: Workflow change: Ship",
      detail: expect.stringContaining('runner lead → editor'),
    }), { scopes: ["operator.approvals"], fallbackToCli: false });
    const detail = (approved.callGateway.mock.calls[0] as unknown as [string, { detail: string }])[1].detail;
    expect(detail).toContain('Instructions: "Publish the draft"');
    expect(detail).toContain("priority default → high");
    expect(detail).toContain("profile none → reviewer (delegate)");

    const denied = harness("deny");
    await denied.service.workflow({ agentId: "editor", sessionKey: "agent:editor:clawsquads:studio:card:task" }, entry, manifest, prev);
    await vi.waitFor(() => expect(denied.rejectWorkflowProposal).toHaveBeenCalledTimes(1));
    expect(denied.approveWorkflowProposal).not.toHaveBeenCalled();
  });

  it.each(["rotated", "local-only"])("returns before the decision and discards approvals after a %s change", async (change) => {
    const current = { ...manifest };
    const h = harness("allow-once", current);
    const decision = Promise.withResolvers<{ id: string; decision: string }>();
    h.callGateway.mockImplementation(async (method) => method === "plugin.approval.request"
      ? { status: "accepted", id: "plugin:one" }
      : await decision.promise);
    const entry = { workflow: { id: "ship", steps: [{ id: "build", title: "Build", runner: "lead" }] },
      submittedBy: "lead", submittedAt: new Date().toISOString() };
    await expect(h.service.workflow(target, entry, current)).resolves.toBe("requested");
    expect(h.approveWorkflowProposal).not.toHaveBeenCalled();
    if (change === "rotated") h.captureSessionGeneration.mockResolvedValue({ ...target, lifecycleRevision: "v2", storePath: "/store" });
    else current.modelRouting = "local-only";
    decision.resolve({ id: "plugin:one", decision: "allow-once" });
    await vi.waitFor(() => expect(h.db.hasNotice(`workflow:${manifest.id}:${proposalDigest(entry)}`)).toBe(true));
    expect(h.approveWorkflowProposal).not.toHaveBeenCalled();
  });

  it("reports Workshop fallback when native approval creation fails", async () => {
    const h = harness();
    h.callGateway.mockRejectedValueOnce(new Error("gateway unavailable"));
    const workflow = { id: "ship", steps: [{ id: "build", title: "Build", runner: "lead" }] };
    await expect(h.service.workflow(target, { workflow, submittedBy: "lead", submittedAt: new Date().toISOString() }, manifest))
      .resolves.toBe("workshop");
    await vi.waitFor(() => expect(h.postSessionNotice).toHaveBeenCalledWith(expect.objectContaining({
      generation: expect.objectContaining(target),
      notice: expect.objectContaining({ text: expect.stringContaining("Review this change in the Workshop.") }),
    })));
    expect(h.postSessionNotice.mock.calls[0]?.[0]).not.toHaveProperty("deliver");
    expect(h.approveWorkflowProposal).not.toHaveBeenCalled();
  });
  it("posts Ready for review once per attempt even when the card retains its first start", async () => {
    const h = harness("deny");
    const review = { ...base, startedAt: 10, status: "review", execution: { startedAt: 10 } };
    h.service.onBoardRead(manifest, [review], []);
    await vi.waitFor(() => expect(h.postSessionNotice).toHaveBeenCalledTimes(1));
    const retry = { ...review, updatedAt: 70, execution: { startedAt: 60 },
      metadata: { comments: [{ createdAt: 65, body: "Revised draft" }] } };
    h.service.onBoardRead(manifest, [retry], []);
    h.service.onBoardRead(manifest, [{ ...retry, updatedAt: 80 }], []);
    await vi.waitFor(() => expect(h.postSessionNotice).toHaveBeenCalledTimes(2));
    expect(h.postSessionNotice).toHaveBeenLastCalledWith(expect.objectContaining({
      notice: expect.objectContaining({
        data: expect.objectContaining({ status: "Ready for review", tone: "info" }),
        text: expect.stringContaining("Revised draft"),
      }),
    }));
    expect(h.callGateway).not.toHaveBeenCalled();
  });

  it("ignores previous failures, stale signals and comments when a retry loses its execution record", async () => {
    const h = harness();
    const retry = { ...blocked, startedAt: 10, updatedAt: 75, metadata: { ...blocked.metadata,
      attempts: [{ startedAt: 10 }, { startedAt: 60 }], stale: { detectedAt: 45 },
      comments: [{ createdAt: 47, body: "Old status" }] } };
    h.service.onBoardRead(manifest, [retry], []);
    expect(cardOutcome(retry)).toMatchObject({ event: undefined, result: undefined, update: undefined });
    const latest = { ...failed, id: "retry", createdAt: 80, message: "Second attempt failed" };
    const current = { ...retry, updatedAt: 80, metadata: { ...retry.metadata, notifications: [failed, latest] } };
    h.service.onBoardRead(manifest, [current], []);
    h.service.onBoardRead(manifest, [current], []);
    await vi.waitFor(() => expect(h.postSessionNotice).toHaveBeenCalledWith(expect.objectContaining({
      notice: expect.objectContaining({
        text: "editor · Blocked — Publish report: Second attempt failed",
        type: "squad-notice", viewVersion: 1,
        data: expect.objectContaining({ kind: "card", status: "Blocked", title: "Publish report", tone: "danger" }),
      }),
    })));
    expect(h.postSessionNotice).toHaveBeenCalledTimes(1);
    expect(h.callGateway).not.toHaveBeenCalled();
  });

  it("does not route a same-id card from another board or a restarted attempt", async () => {
    const h = harness();
    h.service.onBoardRead({ ...manifest, id: "different" }, [blocked], []);
    h.service.onBoardRead(manifest, [{ ...blocked, startedAt: 100, status: "running" }], []);
    expect(h.callGateway).not.toHaveBeenCalled();
    expect(h.postSessionNotice).not.toHaveBeenCalled();
  });

  it("keeps workflow holds on the workflow path and refuses stale session decisions", async () => {
    const h = harness();
    h.captureSessionGeneration.mockResolvedValueOnce({ ...target, storePath: "/store" })
      .mockResolvedValue({ ...target, storePath: "/store", lifecycleRevision: "v2" });
    h.service.onBoardRead(manifest, [{ ...blocked, labels: [WORKFLOW_APPROVAL_LABEL] }], [{
      stepId: "ship", title: "Publish", prompt: "Send the report?", workflowId: "write", run: 1, revision: "rev",
      cardId: "task", agentId: "editor", updatedAt: 50,
    }]);
    await vi.waitFor(() => expect(h.captureSessionGeneration).toHaveBeenCalledTimes(2));
    expect(h.callGateway).toHaveBeenCalledTimes(2);
    expect(h.approveGate).not.toHaveBeenCalled();
    expect(h.postSessionNotice).not.toHaveBeenCalled();
  });

  it("releases only the requested workflow step and returns the decision to the conversation", async () => {
    const h = harness();
    const gate = { stepId: "ship", title: "Publish", prompt: "Send the report?", workflowId: "write",
      run: 1, revision: "rev", cardId: "task", agentId: "editor", updatedAt: 50 };
    h.service.onBoardRead(manifest, [{ ...blocked, labels: [WORKFLOW_APPROVAL_LABEL] }], [gate]);
    await vi.waitFor(() => expect(h.postSessionNotice).toHaveBeenCalledTimes(1));
    expect(h.callGateway).toHaveBeenCalledWith("plugin.approval.request", expect.objectContaining({
      sessionKey: target.sessionKey, agentId: target.agentId, title: "Approve: Publish", detail: gate.prompt,
    }), expect.anything());
    expect(h.approveGate).toHaveBeenCalledWith(manifest, gate);
    expect(h.postSessionNotice).toHaveBeenCalledWith(expect.objectContaining({
      generation: expect.objectContaining(target),
      notice: expect.objectContaining({
        type: "squad-notice",
        viewVersion: 1,
        text: "Studio · Approved — Publish",
        data: expect.objectContaining({ kind: "gate", tone: "success", status: "Approved", title: "Publish" }),
      }),
    }));
    expect((h.postSessionNotice.mock.calls[0]?.[0] as unknown as { deliver?: unknown }).deliver).toBeUndefined();
  });

  it("formats Markdown tables and lists into structured notice data and valid MessagePresentation without raw pipes in summary", async () => {
    const h = harness();
    const markdown = [
      "Shift summary complete. Two roles confirmed.",
      "",
      "| Company | Role | State |",
      "| --- | --- | --- |",
      "| Rise Technical | Back End Developer | confirmed |",
      "| Pangram | Sr DevOps | HELD |",
      "",
      "- Held: **Pangram** (`no-AI posting`)",
      "- Recovery card `2fd677df` owns sign-in",
    ].join("\n");
    const task = {
      ...base,
      status: "done",
      completedAt: 40,
      metadata: { notifications: [{ id: "m1", kind: "completed", createdAt: 40, message: markdown }] },
    };
    h.service.onBoardRead(manifest, [task], []);
    await vi.waitFor(() => expect(h.postSessionNotice).toHaveBeenCalledTimes(1));
    const call = h.postSessionNotice.mock.calls[0]?.[0] as unknown as {
      notice: {
        type: string;
        viewVersion: number;
        text: string;
        data: { sections?: Array<{ blocks: Array<{ type: string; headers?: string[]; rows?: string[][]; items?: string[] }> }> };
        presentation?: unknown;
      };
    };
    expect(call.notice.type).toBe("squad-notice");
    expect(call.notice.viewVersion).toBe(1);
    expect(call.notice.text).not.toContain("|");
    expect(call.notice.text).not.toContain("\n");
    expect(call.notice.text).toContain("Shift summary complete. Two roles confirmed.");

    const blocks = call.notice.data.sections?.[0]?.blocks ?? [];
    expect(blocks.some((b) => b.type === "table" && b.headers?.length === 3 && b.rows?.length === 2)).toBe(true);
    expect(blocks.some((b) => b.type === "list" && b.items?.length === 2)).toBe(true);

    const normalized = normalizeMessagePresentation(call.notice.presentation);
    expect(normalized?.blocks.some((b) => b.type === "table")).toBe(true);
  });

  it("routes empty generic completions and stale nudges through enqueueSystemEvent without posting chat bubbles", async () => {
    const h = harness();
    const emptyDone = { ...base, status: "done", completedAt: 40, metadata: { notifications: [completed] } };
    h.service.onBoardRead(manifest, [emptyDone], []);
    await vi.waitFor(() => expect(h.enqueueSystemEvent).toHaveBeenCalledTimes(1));
    expect(h.postSessionNotice).not.toHaveBeenCalled();

    const staleTask = { ...base, status: "running", metadata: { stale: { detectedAt: 60 } } };
    h.callGateway.mockImplementationOnce(async () => ({
      events: [{ id: "st1", kind: "stale", createdAt: 60 }],
    }) as never);
    h.service.onBoardRead(manifest, [staleTask], []);
    await vi.waitFor(() => expect(h.enqueueSystemEvent).toHaveBeenCalledTimes(2));
    expect(h.postSessionNotice).not.toHaveBeenCalled();
  });

  it("does not present a retained automation brief as a result after a manual move", () => {
    const task = { ...base, status: "done", startedAt: 10, execution: { startedAt: 35 },
      metadata: { automation: { summary: "Original brief" }, notifications: [completed],
        comments: [{ createdAt: 30, body: "Previous attempt" }] } };
    expect(cardOutcome(task)).toMatchObject({ event: completed, result: undefined, update: undefined });
    expect(cardOutcome({ ...task, execution: { startedAt: 55 } }))
      .toMatchObject({ event: undefined, result: undefined, update: undefined });
  });

  it("ignores old failures and bounds worker text", () => {
    expect(cardOutcome({ ...blocked, startedAt: 100 }).event).toBeUndefined();
    expect(cardOutcome({ ...blocked, status: "running" }).event).toBeUndefined();
    const card = { ...base, status: "done", metadata: { automation: { summary: "a".repeat(3000) } } };
    expect(cardOutcome(card).result).toHaveLength(1200);
  });

  it("refreshes clients only after a Direct approval has settled and invalidated live data", async () => {
    const h = harness();
    const settled = Promise.withResolvers<{ ok: true }>();
    h.approveGate.mockReturnValueOnce(settled.promise);
    const emit = vi.fn(() => expect(h.expireLive).toHaveBeenCalledWith(manifest));
    if (h.registration?.apiVersion !== 2) throw new Error("Missing notification service");
    await h.registration.start({
      scheduler: { scope: () => ({ schedule() {}, stop: async () => {} }) }, gatewayEvents: { emit },
    } as Parameters<typeof h.registration.start>[0]);
    const gate = { workflowId: "write", runId: "write-r1", run: 1, stepId: "ship", title: "Publish", prompt: "Send the report?",
      runner: "editor", stale: false, requestedAt: 50 };
    h.service.onBoardRead(manifest, [], [], [gate]);
    await vi.waitFor(() => expect(h.approveGate).toHaveBeenCalledWith(manifest, gate));
    expect(emit).not.toHaveBeenCalled();
    settled.resolve({ ok: true });
    await vi.waitFor(() => expect(emit).toHaveBeenCalledWith("approval-settled", { squadId: manifest.id }, { scope: "operator.read" }));
  });

  it("preserves created on rememberSquadRoute updates and falls back to squad:<id> in promptForGate", async () => {
    const h = harness();
    const other = { ...target, sessionId: "second", lifecycleRevision: "v2" };
    h.db.rememberSquadRoute(manifest.id, target, false, 100);
    h.db.rememberSquadRoute(manifest.id, other, true, 500);
    expect(h.db.target(`squad:${manifest.id}`, manifest.id)).toEqual({ target: { ...other, localOnly: true }, created: 100 });
    h.captureSessionGeneration.mockResolvedValue({ ...other, storePath: "/store" });
    h.service.onBoardRead(manifest, [], [], [{
      workflowId: "write", runId: "write-r1", run: 1, stepId: "ship", title: "Publish", prompt: "Ship?", runner: "editor", stale: false, requestedAt: 50,
    }]);
    await vi.waitFor(() => expect(h.postSessionNotice).toHaveBeenCalledWith(expect.objectContaining({
      generation: expect.objectContaining({ sessionId: "second" }),
      notice: expect.objectContaining({ data: expect.objectContaining({ kind: "gate", status: "Review required" }) }),
    })));
    expect(h.callGateway).not.toHaveBeenCalled();
  });

  it("posts a Direct approval to its own conversation when two runs have different routes", async () => {
    const h = harness();
    const other = { ...target, sessionId: "second", sessionKey: "agent:lead:other", lifecycleRevision: "v2" };
    h.db.rememberDirectRunRoute(manifest.id, "write-r1", target, true, 40);
    h.db.rememberDirectRunRoute(manifest.id, "write-r2", other, true, 50);
    h.service.onBoardRead(manifest, [], [], [{
      workflowId: "write", runId: "write-r1", run: 1, stepId: "ship", title: "Publish", prompt: "Ship?", runner: "editor", stale: false, requestedAt: 50,
    }]);
    await vi.waitFor(() => expect(h.postSessionNotice).toHaveBeenCalledWith(expect.objectContaining({
      generation: expect.objectContaining({ sessionId: "first", sessionKey: target.sessionKey }),
      notice: expect.objectContaining({ data: expect.objectContaining({ kind: "gate", status: "Review required" }) }),
    })));
    expect(h.callGateway).not.toHaveBeenCalled();
  });

  it("honors a host decision received after local expiry and cancels denied Direct gates", async () => {
    const h = harness("deny");
    const denyGate = vi.fn(async () => ({ ok: true as const }));
    const ledger = memoryLedger();
    const db = ledger.notificationState()!;
    db.rememberSquadRoute(manifest.id, target, false, 10);
    const postSessionNotice = vi.fn(async () => ({ status: "posted", delivered: true }));
    const api = { on: vi.fn(), registerService: vi.fn(), logger: { warn: vi.fn() }, runtime: { system: {
      captureSessionGeneration: vi.fn(async () => ({ ...target, storePath: "/store" })), postSessionNotice, enqueueSystemEvent: vi.fn(() => true),
    } } };
    const callGateway = vi.fn(async (method: string) => method === "plugin.approval.request"
      ? { status: "accepted", id: "plugin:late", expiresAtMs: 1 }
      : { id: "plugin:late", decision: "deny" });
    const service = registerSquadNotifications(api as unknown as OpenClawPluginApi, {
      registry: { get: () => ({ manifest }), byMember: () => ({ manifest }) },
      ledger,
      callGateway, approveGate: h.approveGate, denyGate, expireLive: vi.fn(),
    } as unknown as Parameters<typeof registerSquadNotifications>[1]);
    const gate = { workflowId: "write", runId: "write-r1", run: 1, stepId: "ship", title: "Publish", prompt: "Ship?", runner: "editor", stale: false, requestedAt: 5 };
    // Simulate a direct decision arriving right as the local clock passes expiresAtMs.
    callGateway.mockResolvedValueOnce({ status: "resolved", id: "plugin:late", decision: "deny", expiresAtMs: 1 });
    service.onBoardRead(manifest, [], [], [gate]);
    await vi.waitFor(() => expect(denyGate).toHaveBeenCalledWith(manifest, gate));
    expect(h.approveGate).not.toHaveBeenCalled();
  });

  it("denies Workboard gates via denyGate, and settles at once with a danger notice when cancellation fails", async () => {
    const make = (cancelResult: { ok: true } | { ok: false; errors: string[] }) => {
      const ledger = memoryLedger();
      const db = ledger.notificationState()!;
      db.remember("card:task", manifest.id, target, 1);
      const postSessionNotice = vi.fn(async () => ({ status: "posted", delivered: true }));
      const warn = vi.fn();
      const api = { on: vi.fn(), registerService: vi.fn(), logger: { warn }, runtime: { system: {
        captureSessionGeneration: vi.fn(async () => ({ ...target, storePath: "/store" })), postSessionNotice, enqueueSystemEvent: vi.fn(() => true),
      } } };
      const callGateway = vi.fn(async (method: string) => method === "plugin.approval.request"
        ? { status: "accepted", id: "plugin:deny", expiresAtMs: Date.now() + 60_000 }
        : { id: "plugin:deny", decision: "deny" });
      const denyGate = vi.fn(async () => cancelResult);
      const expireLive = vi.fn();
      const service = registerSquadNotifications(api as unknown as OpenClawPluginApi, {
        registry: { get: () => ({ manifest }), byMember: () => ({ manifest }) },
        ledger,
        callGateway, approveGate: vi.fn(), denyGate, expireLive,
      } as unknown as Parameters<typeof registerSquadNotifications>[1]);
      return { service, db, ledger, denyGate, expireLive, postSessionNotice, warn, callGateway };
    };
    const gate = { stepId: "ship", title: "Publish", prompt: "Ship?", workflowId: "write",
      run: 1, revision: "rev", cardId: "task", agentId: "editor", updatedAt: 50 };

    const okRun = make({ ok: true });
    okRun.service.onBoardRead(manifest, [{ ...blocked, labels: [WORKFLOW_APPROVAL_LABEL] }], [gate]);
    await vi.waitFor(() => expect(okRun.ledger.listWorkflowApprovals({ squad: manifest.id, workflow: "write", run: 1 }))
      .toEqual([expect.objectContaining({ decision: "denied" })]));
    expect(okRun.callGateway).toHaveBeenCalledWith("plugin.approval.request", expect.objectContaining({
      description: expect.stringContaining("Deny cancels the held step and dependent cards and deletes their unmerged work"),
    }), expect.anything());
    expect(okRun.denyGate).toHaveBeenCalledWith(manifest, gate);
    expect(okRun.db.prompt(bindingFor(manifest.id, gate))?.id).toBeNull();
    expect(okRun.expireLive).toHaveBeenCalledWith(manifest);

    const failRun = make({ ok: false, errors: ["conflict"] });
    failRun.service.onBoardRead(manifest, [{ ...blocked, labels: [WORKFLOW_APPROVAL_LABEL] }], [gate]);
    await vi.waitFor(() => expect(failRun.postSessionNotice).toHaveBeenCalledWith(expect.objectContaining({
      notice: expect.objectContaining({ data: expect.objectContaining({ tone: "danger", status: "Action failed" }) }),
    })));
    expect(failRun.denyGate).toHaveBeenCalledWith(manifest, gate);
    expect(failRun.ledger.listWorkflowApprovals({ squad: manifest.id, workflow: "write", run: 1 })).toEqual([]);
    // The failed denial settles its prompt immediately: the live view is refreshed and the
    // receipt no longer holds the approval, so the next board read cannot re-await the same decision.
    await vi.waitFor(() => expect(failRun.expireLive).toHaveBeenCalledWith(manifest));
    expect(failRun.db.prompt(bindingFor(manifest.id, gate))?.id).toBeNull();
    expect(failRun.warn).toHaveBeenCalledWith(expect.stringContaining("could not cancel denied"));
    const callsBefore = failRun.callGateway.mock.calls.length;
    failRun.service.onBoardRead(manifest, [{ ...blocked, labels: [WORKFLOW_APPROVAL_LABEL] }], [gate]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(failRun.callGateway.mock.calls.length).toBe(callsBefore);
    expect(failRun.denyGate).toHaveBeenCalledTimes(1);
  });

  it("allows canDecideCard in the originating local-only operator conversation and keeps session checks", async () => {
    const h = harness();
    h.db.remember("card:local", manifest.id, { ...target, localOnly: true }, 1);
    h.captureSessionGeneration.mockResolvedValue({ ...target, localOnly: true, storePath: "/store" } as never);
    await expect(h.service.canDecideCard(target, manifest.id, "local")).resolves.toBe(true);
    await expect(h.service.canDecideCard({ ...target, sessionKey: "agent:lead:other" }, manifest.id, "local")).resolves.toBe(false);
    await expect(h.service.canDecideCard({ ...target, backgroundRun: true }, manifest.id, "local")).resolves.toBe(false);
    h.captureSessionGeneration.mockResolvedValue({ ...target, localOnly: true, lifecycleRevision: "v2", storePath: "/store" } as never);
    await expect(h.service.canDecideCard(target, manifest.id, "local")).resolves.toBe(false);
  });

  it("populates squad route in onAssignment and preserves earliest created across updates", async () => {
    const h = harness();
    await h.service.onAssignment(target, manifest.id, "card-1", 250);
    expect(h.db.target(`squad:${manifest.id}`, manifest.id)).toEqual({ target: { ...target, localOnly: false }, created: 250 });
    const other = { ...target, sessionId: "second", lifecycleRevision: "v2" };
    h.captureSessionGeneration.mockResolvedValue({ ...other, storePath: "/store" });
    await h.service.onAssignment(other, manifest.id, "card-2", 900);
    expect(h.db.target(`squad:${manifest.id}`, manifest.id)).toEqual({ target: { ...other, localOnly: false }, created: 250 });
  });

  it("requests an unbound approval when the last assignment chat has rotated", async () => {
    const h = harness();
    await h.service.onAssignment(target, manifest.id, "previous", 250);
    h.captureSessionGeneration.mockResolvedValue({ ...target, sessionId: "second", lifecycleRevision: "v2", storePath: "/store" });
    const gate = { stepId: "ship", title: "Publish", prompt: "Ship?", workflowId: "write",
      run: 1, revision: "rev", cardId: "unbound", agentId: "editor", updatedAt: 50 };
    h.service.onBoardRead(manifest, [], [gate]);
    await vi.waitFor(() => expect(h.approveGate).toHaveBeenCalledWith(manifest, gate));
    const request = (h.callGateway.mock.calls.find(([method]) => method === "plugin.approval.request") as unknown as [string, object])?.[1];
    expect(request).toBeDefined();
    expect(request).not.toHaveProperty("sessionKey");
    expect(request).not.toHaveProperty("agentId");
    expect(h.postSessionNotice).not.toHaveBeenCalled();
  });

  it("dedupes in-flight workflow proposal prompts by squad and digest until settled", async () => {
    const h = harness("allow-once");
    const decision = Promise.withResolvers<{ id: string; decision: string }>();
    h.callGateway.mockImplementation(async (method) => method === "plugin.approval.request"
      ? { status: "accepted", id: "plugin:prop" }
      : await decision.promise);
    const entry = { workflow: { id: "ship", steps: [{ id: "build", title: "Build", runner: "lead" }] },
      submittedBy: "lead", submittedAt: new Date().toISOString() };
    expect(await h.service.workflow(target, entry, manifest)).toBe("requested");
    expect(await h.service.workflow(target, entry, manifest)).toBe("requested");
    expect(h.callGateway.mock.calls.filter(([method]) => method === "plugin.approval.request")).toHaveLength(1);
    decision.resolve({ id: "plugin:prop", decision: "allow-once" });
    await vi.waitFor(() => expect(h.approveWorkflowProposal).toHaveBeenCalledTimes(1));
  });

  it("uses outcome.reviewSummary for Ready for review notices when no completed result exists", async () => {
    const h = harness("deny");
    const review = { ...base, startedAt: 10, status: "review", metadata: { automation: { summary: "Draft ready for sign-off" } } };
    h.service.onBoardRead(manifest, [review], []);
    await vi.waitFor(() => expect(h.postSessionNotice).toHaveBeenCalledTimes(1));
    expect(h.postSessionNotice).toHaveBeenCalledWith(expect.objectContaining({
      notice: expect.objectContaining({
        text: expect.stringContaining("Draft ready for sign-off"),
        data: expect.objectContaining({ status: "Ready for review", tone: "info" }),
      }),
    }));
  });
});
