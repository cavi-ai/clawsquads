import { expect, it } from "vitest";

import type { OpenClawPluginToolContext } from "../../api.js";
import { isAuthorizedConsumer, routerFor } from "../../src/squad/squad-registry.js";
import { createInternalBoardPort } from "../../src/workboard/adapters/index.js";
import { squadIdsForMember } from "../../src/workboard/advance-hook.js";
import { registerSquadWorkboardTools } from "../../src/workboard/tools.js";
import { createMultiTeamHarness, fakeToolApi } from "../helpers/multi-team-harness.js";
import { baseSquads } from "../helpers/multi-team-squads.js";

const { makeTempDir, writeRegistry } = createMultiTeamHarness();

it("authorizes shared squad assignments and resolves the consumer's card and board", async () => {
  const { home, alpha, beta } = baseSquads();
  const registry = await writeRegistry([home, alpha, beta]);
  const stateDir = await makeTempDir("clawsquads-multi-board-");
  const port = createInternalBoardPort({ stateDir });

  let currentCtx: Partial<OpenClawPluginToolContext> = { agentId: "alpha-lead" };
  const { api, tools } = fakeToolApi(() => currentCtx);
  registerSquadWorkboardTools(api, {
    squadForMember: (id) => registry.byMember(id)?.manifest ?? null,
    squadForId: (id) => registry.get(id)?.manifest ?? null,
    isAuthorizedConsumer: (target, consumer) => isAuthorizedConsumer(registry, target, consumer),
    squadIds: () => routerFor(registry).squadIds(),
    readHostConfig: () => ({}),
    workboard: port,
    boardStateDir: stateDir,
  });

  const assigned = await tools.get("squad_assign")!.execute("c1", {
    member: "scout",
    task: "Research market trends for alpha",
  });
  const card = assigned.details.card as { cardId: string; boardId: string; agentId: string };
  expect(card.boardId).toBe("alpha-team");
  expect(card.agentId).toBe("scout");

  currentCtx = { agentId: "scout", sessionKey: `agent:scout:clawsquads:alpha-team:card:${card.cardId}` };
  const status = await tools.get("squad_card_status")!.execute("c2", { cardId: card.cardId });
  expect((status.details.card as { boardId: string }).boardId).toBe("alpha-team");
  const board = await tools.get("squad_board")!.execute("c3", {});
  expect(board.details.squad).toBe("alpha-team");

  currentCtx = { agentId: "beta-lead" };
  await expect(
    tools.get("squad_assign")!.execute("c4", { member: "scout", task: "Unauthorized research" }),
  ).rejects.toThrow(/does not authorize/i);

  currentCtx = { agentId: "alpha-lead" };
  await expect(
    tools.get("squad_assign")!.execute("c5", { member: "private-ops", task: "Unreferenced member" }),
  ).rejects.toThrow(/Assign work to members of your own squad/i);

  expect(squadIdsForMember([home, alpha, beta], "scout")).toEqual(["shared-services", "alpha-team"]);
});
