import fs from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { createLedgerSampler } from "../../src/ledger/sampler.js";
import { openLedger } from "../../src/ledger/store.js";
import { openclawCliRunner } from "../../src/runners/claws-add-runner.js";
import { routerFor } from "../../src/squad/squad-registry.js";
import { createInternalBoardPort } from "../../src/workboard/internal-board-store.js";
import { assignSquadTask } from "../../src/workboard/squad-assign-tool.js";
import { squadToolContext } from "../../src/workboard/squad-tool-context.js";
import { workflowAssignGate } from "../../src/workflow/assign-gate.js";
import { workflowCardKey, workflowCardLabels } from "../../src/workflow/workflow-run.js";
import { createMultiTeamHarness } from "../helpers/multi-team-harness.js";
import { baseSquads } from "../helpers/multi-team-squads.js";

const { makeTempDir, writeRegistry } = createMultiTeamHarness();

it.for([
  ["clawsquads:alpha-team:card:brief", "allow-once", "approved"],
  ["agent:scout:clawsquads:alpha-team:card:brief", "deny", "denied"],
  ["agent:scout:clawsquads:alpha-team:card:brief", "allow-once", "revoked"],
] as const)("rechecks a session-only assignment for %s before recording %s (%s)", async ([sessionKey, decision, outcome], { onTestFinished }) => {
  const { home, alpha } = baseSquads();
  const stateDir = await makeTempDir("assign-gate-");
  const wf = { id: "ship", steps: [{ id: "publish", title: "Publish", runner: "alpha-dev", approval: { prompt: "Publish?" } }] };
  const registry = await writeRegistry([home, {
    ...alpha, board: { adapter: "internal" },
    workflows: [wf],
  }]);
  const router = routerFor(registry);
  const ledger = openLedger(path.join(stateDir, "ledger.sqlite"));
  onTestFinished(() => ledger.close());
  const board = createInternalBoardPort({ stateDir, run: openclawCliRunner() });
  const seeded = await board.createCard({
    boardId: alpha.id, title: "Publish", agentId: "alpha-dev", status: "blocked",
    idempotencyKey: workflowCardKey(alpha.id, "ship", 1, "publish"),
    labels: workflowCardLabels(wf, "publish", true),
  });
  if (!seeded.ok) throw new Error(seeded.errors.join("; "));
  const check = workflowAssignGate({
    squadForMember: router.squadFor, squadForId: router.squadForId, squadIds: router.squadIds,
    isAuthorizedConsumer: router.isAuthorizedConsumer, run: openclawCliRunner(), ledger, boardStateDir: stateDir,
  });
  const event = { toolName: "squad_assign", params: { member: "alpha-dev", workflow: "ship", step: "publish" } };
  const request = await check(event, { sessionKey });
  if (!request || !("requireApproval" in request)) throw new Error("Expected the session to offer approval");
  if (outcome === "revoked") {
    await fs.writeFile(registry.get(home.id)!.path, JSON.stringify({
      ...home, specialists: home.specialists.map(member => member.id === "scout" ? { ...member, sharedWith: [] } : member),
    }));
    expect(await check(event, { sessionKey })).toMatchObject({ block: true });
  }
  await request.requireApproval.onResolution(decision);
  expect(ledger.listWorkflowApprovals({ squad: alpha.id })).toMatchObject(
    outcome === "revoked" ? [] : [{ step: "publish", decision: outcome, via: "prompt" }],
  );
});

it("rechecks the shared target's grant independently of the caller's grant", async ({ onTestFinished }) => {
  const { home, alpha } = baseSquads();
  const stateDir = await makeTempDir("assign-gate-shared-");
  const wf = { id: "ship", steps: [{ id: "publish", title: "Publish", runner: "sage", approval: { prompt: "Publish?" } }] };
  const registry = await writeRegistry([home, {
    ...alpha, board: { adapter: "internal" },
    sharedMembers: [...alpha.sharedMembers!, { id: "sage", homeSquad: home.id }],
    workflows: [wf],
  }]);
  const router = routerFor(registry);
  const ledger = openLedger(path.join(stateDir, "ledger.sqlite"));
  onTestFinished(() => ledger.close());
  const board = createInternalBoardPort({ stateDir, run: openclawCliRunner() });
  const seeded = await board.createCard({
    boardId: alpha.id, title: "Publish", agentId: "sage", status: "blocked",
    idempotencyKey: workflowCardKey(alpha.id, "ship", 1, "publish"),
    labels: workflowCardLabels(wf, "publish", true),
  });
  if (!seeded.ok) throw new Error(seeded.errors.join("; "));
  const check = workflowAssignGate({
    squadForMember: router.squadFor, squadForId: router.squadForId, squadIds: router.squadIds,
    isAuthorizedConsumer: router.isAuthorizedConsumer, run: openclawCliRunner(), ledger, boardStateDir: stateDir,
  });
  const ctx = { sessionKey: `agent:scout:clawsquads:${alpha.id}:card:brief` };
  const event = { toolName: "squad_assign", params: { member: "sage", workflow: "ship", step: "publish" } };
  const request = await check(event, ctx);
  if (!request || !("requireApproval" in request)) throw new Error("Expected the shared target to offer approval");

  await fs.writeFile(registry.get(home.id)!.path, JSON.stringify({
    ...home, specialists: home.specialists.map(member => member.id === "sage" ? { ...member, sharedWith: [] } : member),
  }));
  expect(router.isAuthorizedConsumer("scout", alpha.id)).toBe(true);
  await request.requireApproval.onResolution("allow-once");
  expect(ledger.listWorkflowApprovals({ squad: alpha.id })).toEqual([]);
  expect(await check(event, ctx)).toBeUndefined();
});

it("passes includeArchived and boardStateDir when checking workflow approval run numbers", async ({ onTestFinished }) => {
  const { home, alpha } = baseSquads();
  const stateDir = await makeTempDir("assign-gate-archived-");
  const wf = { id: "ship", steps: [{ id: "publish", title: "Publish", runner: "alpha-dev", approval: { prompt: "Publish?" } }] };
  const registry = await writeRegistry([home, { ...alpha, board: { adapter: "internal" }, workflows: [wf] }]);
  const router = routerFor(registry);
  const ledger = openLedger(path.join(stateDir, "ledger.sqlite"));
  onTestFinished(() => ledger.close());
  const board = createInternalBoardPort({ stateDir, run: openclawCliRunner() });
  const created = await board.createCard({
    boardId: alpha.id,
    title: "Publish",
    agentId: "alpha-dev",
    status: "done",
    idempotencyKey: workflowCardKey(alpha.id, "ship", 1, "publish"),
    labels: workflowCardLabels(wf, "publish", false),
  });
  if (!created.ok) throw new Error(created.errors.join("; "));
  const shown = await board.showCard(created.value.cardId);
  if (!shown.ok || !shown.value) throw new Error("Expected created card on internal board");
  const archived = await board.archiveCard({ id: created.value.cardId, expectedUpdatedAt: Number(shown.value.updatedAt) });
  if (!archived.ok) throw new Error(archived.errors.join("; "));
  const check = workflowAssignGate({
    squadForMember: router.squadFor, squadForId: router.squadForId, squadIds: router.squadIds,
    isAuthorizedConsumer: router.isAuthorizedConsumer, run: openclawCliRunner(), ledger, boardStateDir: stateDir,
  });
  const request = await check(
    { toolName: "squad_assign", params: { member: "alpha-dev", workflow: "ship", step: "publish" } },
    { agentId: alpha.coordinator.id, sessionKey: `clawsquads:${alpha.id}:card:brief` },
  );
  if (!request || !("requireApproval" in request)) throw new Error("Expected approval prompt for run 2");
  await request.requireApproval.onResolution("allow-once");
  expect(ledger.listWorkflowApprovals({ squad: alpha.id })).toMatchObject([{ workflow: "ship", run: 2, step: "publish", decision: "approved" }]);
});

it("resolves consumer board workflows and budgets when an unassigned caller passes board for a shared member", async ({ onTestFinished }) => {
  const { home, alpha } = baseSquads();
  const stateDir = await makeTempDir("assign-gate-consumer-");
  const wf = { id: "ship", steps: [{ id: "publish", title: "Publish", runner: "sage", approval: { prompt: "Publish consumer?" } }] };
  const registry = await writeRegistry([home, {
    ...alpha,
    board: { adapter: "internal" },
    sharedMembers: [...alpha.sharedMembers!, { id: "sage", homeSquad: home.id }],
    workflows: [wf],
  }]);
  const router = routerFor(registry);
  const ledger = openLedger(path.join(stateDir, "ledger.sqlite"));
  onTestFinished(() => ledger.close());
  const board = createInternalBoardPort({ stateDir, run: openclawCliRunner() });
  const seeded = await board.createCard({
    boardId: alpha.id, title: "Publish", agentId: "sage", status: "blocked",
    idempotencyKey: workflowCardKey(alpha.id, "ship", 1, "publish"),
    labels: workflowCardLabels(wf, "publish", true),
  });
  if (!seeded.ok) throw new Error(seeded.errors.join("; "));
  const check = workflowAssignGate({
    squadForMember: router.squadFor, squadForId: router.squadForId, squadIds: router.squadIds,
    isAuthorizedConsumer: router.isAuthorizedConsumer, run: openclawCliRunner(), ledger, boardStateDir: stateDir,
  });
  const request = await check(
    { toolName: "squad_assign", params: { member: "sage", board: alpha.id, workflow: "ship", step: "publish" } },
    { sessionKey: "agent:other:main" },
  );
  if (!request || !("requireApproval" in request)) throw new Error("Expected consumer workflow approval prompt");
  await request.requireApproval.onResolution("allow-once");
  expect(ledger.listWorkflowApprovals({ squad: alpha.id })).toMatchObject([{ workflow: "ship", step: "publish", decision: "approved" }]);
});

it("refuses unauthorized consumer board fallback and non-starter fresh workflow approvals", async ({ onTestFinished }) => {
  const { home, alpha } = baseSquads();
  const stateDir = await makeTempDir("assign-gate-strict-");
  const wf = { id: "ship", steps: [{ id: "publish", title: "Publish", runner: "sage", approval: { prompt: "Publish?" } }] };
  const registry = await writeRegistry([
    { ...home, workflows: [wf], board: { adapter: "internal" } },
    { ...alpha, board: { adapter: "internal" }, sharedMembers: [{ id: "scout", homeSquad: home.id }], workflows: [wf] },
  ]);
  const router = routerFor(registry);
  const ledger = openLedger(path.join(stateDir, "ledger.sqlite"));
  onTestFinished(() => ledger.close());
  const check = workflowAssignGate({
    squadForMember: router.squadFor, squadForId: router.squadForId, squadIds: router.squadIds,
    isAuthorizedConsumer: router.isAuthorizedConsumer, run: openclawCliRunner(), ledger, boardStateDir: stateDir,
  });
  // Unassigned caller asking for a board where sage is NOT authorized must never fall back to home's manifest.
  expect(await check(
    { toolName: "squad_assign", params: { member: "sage", board: alpha.id, workflow: "ship", step: "publish" } },
    { sessionKey: "agent:other:main" },
  )).toBeUndefined();
  expect(ledger.listWorkflowApprovals({ squad: home.id })).toEqual([]);
  // Non-coordinator member cannot pre-approve a brand-new run (no cards yet).
  expect(await check(
    { toolName: "squad_assign", params: { member: "sage", workflow: "ship", step: "publish" } },
    { agentId: "sage", sessionKey: `agent:sage:clawsquads:${home.id}:card:brief` },
  )).toBeUndefined();
});

it("keeps shared work on the authorized board through follow-up and recording", async ({ onTestFinished }) => {
  const { home, alpha, beta } = baseSquads();
  const registry = await writeRegistry([home, alpha, beta]);
  const router = routerFor(registry);
  const stateDir = await makeTempDir("shared-board-");
  const run = openclawCliRunner();
  const workboard = createInternalBoardPort({ stateDir, run });
  const store = openLedger(path.join(stateDir, "ledger.sqlite"));
  onTestFinished(() => store.close());
  const tools = squadToolContext({
    squadForMember: router.squadFor, squadForId: router.squadForId, squadIds: router.squadIds,
    isAuthorizedConsumer: router.isAuthorizedConsumer, workboard, ledger: store,
    readHostConfig: () => ({ agents: { list: [{ id: "scout" }, { id: "alpha-dev" }, { id: "private-ops" }] } }),
  });
  const first = await assignSquadTask(tools, { agentId: "alpha-lead" }, { member: "scout", task: "Research" });
  const card = first.details.card;
  const sessionKey = `agent:scout:clawsquads:${alpha.id}:card:${card.cardId}`;
  const ctx = { agentId: "scout", sessionKey };
  expect((await tools.activeSquad(ctx))?.id).toBe(alpha.id);
  const followUp = await assignSquadTask(tools, ctx, { member: "alpha-dev", task: "Check the report" });
  expect(followUp.details.card).toMatchObject({ boardId: alpha.id, agentId: "alpha-dev" });
  await expect(assignSquadTask(tools, ctx, { member: "private-ops", task: "Private task" })).rejects.toThrow(/own squad/i);
  await expect(assignSquadTask(tools, { ...ctx, sessionKey: sessionKey.replace(alpha.id, beta.id) },
    { member: "scout", task: "Research" })).rejects.toThrow(/cannot assign work on this board/i);
  expect((await workboard.moveCard({ id: followUp.details.card.cardId, status: "review" })).ok).toBe(true);
  const moved = await workboard.moveCard({ id: card.cardId, status: "done" });
  expect(moved.ok).toBe(true);
  const sampler = createLedgerSampler({ registry, run, store, now: Date.now, readFile: fs.readFile });
  const finished = [{ id: card.cardId, status: "done", agentId: "scout", sessionKey }];
  expect((await sampler.sampleCards(beta, finished)).sampledNow).toBe(0);
  expect((await sampler.sampleCards(alpha, finished)).sampledNow).toBe(1);
  expect(store.listRuns({ cardIds: [card.cardId] })).toMatchObject([{ member: "scout", boardId: alpha.id }]);
});

it("shares unchanged internal board reads and observes an independent writer", async () => {
  const stateDir = await makeTempDir("shared-snapshot-");
  const run = openclawCliRunner();
  const read = async () => {
    const reply = await createInternalBoardPort({ stateDir, run }).listCards("studio", { share: true });
    if (!reply.ok) throw new Error(reply.errors.join(", "));
    return reply.value;
  };
  const writer = createInternalBoardPort({ stateDir, run: openclawCliRunner() });
  const empty = await read();
  expect(await read()).toBe(empty);
  const draft = await writer.createCard({ boardId: "studio", agentId: "editor", title: "Check draft", priority: "normal" });
  if (!draft.ok) throw new Error(draft.errors.join(", "));
  const queued = await read();
  expect(queued).toHaveLength(1);
  expect(await read()).toBe(queued);
  expect((await writer.moveCard({ id: draft.value.cardId, status: "review" })).ok).toBe(true);
  expect(await read()).toMatchObject([{ status: "review" }]);
  expect(queued[0]?.status).not.toBe("review");
});
