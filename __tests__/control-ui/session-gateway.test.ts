import { expect, it } from "vitest";
import { sessionGateway } from "../helpers/session-gateway.js";
import type { SquadStatusResponse } from "../../src/control-ui/native/payloads.js";
import { DatabaseSync } from "node:sqlite";

it("refuses a rotated workflow session before creating any card", async () => {
  const { call, session, ledgerPath, decide, diagnostics } = await sessionGateway();
  const catalog = await call("plugins.controlUi.list");
  const squadId = "studio";
  const status = () => call<SquadStatusResponse>("clawsquads.squad.status", { squadId });
  const before = await status();
  if (!catalog.inlineViews) {
    const after = await call("plugins.controlUi.list");
    throw new Error(JSON.stringify({ catalog, after, gateway: diagnostics() }));
  }
  expect(catalog.inlineViews).toContainEqual({ pluginId: "clawsquads", id: "squad-notice", version: 1, label: "Squad update" });
  expect(before.squad?.name).toBe("Studio Ops");
  expect(before.squad?.live?.cardsBlocked).toBe(0);
  expect(before.squad?.live?.cardsReview).toBe(1);
  const { entry } = await call<{ entry: typeof session }>("sessions.reset", { key: session.sessionKey });
  expect([entry.sessionId, entry.lifecycleRevision]).not.toEqual([session.sessionId, session.lifecycleRevision]);
  await expect(call("clawsquads.workflow.start", { squadId, workflowId: "publish", session }))
    .rejects.toThrow(/could not verify this conversation/i);
  const after = await status();
  expect(after.squad?.live?.cardsBlocked).toBe(0);
  expect(after.squad?.pendingApprovals).toEqual([]);
  const describe = async () => (await call<{ session: typeof session }>("sessions.describe",
    { key: session.sessionKey, agentId: session.agentId })).session;
  await expect.poll(describe, { timeout: 10_000 }).toMatchObject({
    sessionId: entry.sessionId, lifecycleRevision: entry.lifecycleRevision,
  });
  const next = await describe();
  await call("clawsquads.workflow.start", { squadId, workflowId: "publish", session: {
    ...session, sessionId: next.sessionId, lifecycleRevision: next.lifecycleRevision,
  } });
  try {
    await expect.poll(() => call("plugin.approval.list"), { timeout: 10_000 })
      .toMatchObject([{ request: { pluginId: "clawsquads", sessionKey: session.sessionKey } }]);
  } catch (error) {
    throw new Error(`${diagnostics()}\n${JSON.stringify((await status()).squad?.pendingApprovals)}`, { cause: error });
  }
  const pendingGate = async () => (await status()).squad?.pendingApprovals?.[0];
  await expect.poll(pendingGate, { timeout: 15_000 }).toMatchObject({ approvalId: expect.any(String) });
  const gate = await pendingGate();
  if (!gate || gate.runId) throw new Error("Expected a board approval");
  const { workflowId, stepId, run, revision, cardId, updatedAt } = gate;
  const target = { workflowId, stepId, run, revision, cardId, updatedAt };
  await expect(call("clawsquads.workflow.approve", { ...target, squadId })).rejects.toThrow(/active request in OpenClaw/);
  await expect(decide({ ...target, updatedAt: updatedAt + 1 })).rejects.toThrow(/out of date/);
  expect(await call("plugin.approval.list")).toMatchObject([{ id: gate.approvalId }]);
  expect(await decide(target)).toMatchObject({ ok: true, decisionSent: true });
  expect(await call("plugin.approval.list")).toEqual([]);
  const db = new DatabaseSync(ledgerPath, { readOnly: true });
  try {
    await expect.poll(() => db.prepare("SELECT decision, via FROM workflow_approvals WHERE squad = 'studio'").all(),
      { timeout: 15_000 }).toEqual([{ decision: "approved", via: "prompt" }]);
    await expect.poll(async () => {
      const history = await call<{ messages: unknown[] }>("chat.history", { sessionKey: session.sessionKey });
      return history.messages.filter(message => JSON.stringify(message).includes("Studio Ops · Approved"));
    }, { timeout: 15_000 }).toHaveLength(1);
  } finally {
    db.close();
  }
}, 120_000);

it("refuses to resolve a live tab approval after its conversation resets", async () => {
  const { call, session, decide } = await sessionGateway();
  const squadId = "studio";
  const status = () => call<SquadStatusResponse>("clawsquads.squad.status", { squadId });
  await call("clawsquads.workflow.start", { squadId, workflowId: "publish", session });
  const pendingGate = async () => (await status()).squad?.pendingApprovals?.[0];
  await expect.poll(pendingGate, { timeout: 15_000 }).toMatchObject({ approvalId: expect.any(String) });
  const gate = await pendingGate();
  if (!gate || gate.runId) throw new Error("Expected a board approval");
  const { approvalId, workflowId, stepId, run, revision, cardId, updatedAt } = gate;
  const { entry } = await call<{ entry: typeof session }>("sessions.reset", { key: session.sessionKey });
  expect([entry.sessionId, entry.lifecycleRevision]).not.toEqual([session.sessionId, session.lifecycleRevision]);
  await expect.poll(() => call("sessions.describe", { key: session.sessionKey, agentId: session.agentId }), { timeout: 10_000 })
    .toMatchObject({ session: { sessionId: entry.sessionId, lifecycleRevision: entry.lifecycleRevision } });

  await expect(decide({ workflowId, stepId, run, revision, cardId, updatedAt }).then(result => result.decisionSent))
    .rejects.toThrow(/conversation for this approval has changed/i);
  expect(await call("plugin.approval.list")).toMatchObject([{ id: approvalId }]);
  expect(await pendingGate()).toMatchObject({ cardId, approvalId });
}, 120_000);

it("routes run-only decisions through OpenClaw and releases tab review when no reviewer is connected", async ({ onTestFinished }) => {
  const { call, session, start, decide, ledgerPath, disconnectReviewer } = await sessionGateway();
  const workflow = { workflowId: "publish", engine: "direct" };
  const squadId = "studio";
  const run = await call("clawsquads.workflow.start", { ...workflow, squadId, session });
  expect(run).toMatchObject({ status: "needs_approval", runId: expect.any(String) });
  const db = new DatabaseSync(ledgerPath, { readOnly: true });
  onTestFinished(() => db.close());
  const receipt = db.prepare("SELECT approval, attempts, expires FROM gate_prompts WHERE json_extract(json_extract(binding, '$[3]'), '$[1]') = ?");
  await expect.poll(() => receipt.get(String(run.runId)), { timeout: 15_000 }).toMatchObject({ approval: expect.any(String) });
  const id = receipt.get(String(run.runId))!.approval;
  const target = { ...workflow, runId: run.runId };
  for (const approved of [true, false]) {
    await expect(call("clawsquads.workflow.approve", { ...target, squadId, approved })).rejects.toThrow(/active request in OpenClaw/);
    expect(await call("plugin.approval.list")).toMatchObject([{ id }]);
  }
  expect(await decide({ ...target, approved: false })).toMatchObject({ ok: true, decisionSent: true });
  await expect.poll(() => db.prepare("SELECT decision, via FROM workflow_approvals").all(), { timeout: 15_000 })
    .toEqual([{ decision: "denied", via: "prompt" }]);
  expect(await call("plugin.approval.list")).toEqual([]);

  await disconnectReviewer();
  const next = await start(workflow);
  expect(next).toMatchObject({ status: "needs_approval", runId: expect.any(String) });
  expect(next.runId).not.toBe(run.runId);
  await expect.poll(() => receipt.get(next.runId), { timeout: 15_000 }).toMatchObject({ approval: null, attempts: 0 });
  expect(Number(receipt.get(next.runId)!.expires)).toBeGreaterThan(Date.now());
  expect(await decide({ ...workflow, runId: next.runId, approved: false })).toMatchObject({ ok: true, status: "cancelled" });
}, 120_000);
