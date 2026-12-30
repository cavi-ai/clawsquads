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
import { createMultiTeamHarness } from "../helpers/multi-team-harness.js";
import { baseSquads } from "../helpers/multi-team-squads.js";

const { makeTempDir, writeRegistry } = createMultiTeamHarness();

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
