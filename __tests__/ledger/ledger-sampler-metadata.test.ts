import fs from "node:fs/promises";
import { expect, it } from "vitest";

import { createLedgerSampler } from "../../src/ledger/sampler.js";
import { openclawCliRunner } from "../../src/runners/claws-add-runner.js";
import { manifest, testLedger } from "../helpers/live-data-fixtures.js";

it("preserves recorded usage when Workboard supplies a start time after sampling", async () => {
  const store = testLedger();
  const squad = manifest();
  const sampler = createLedgerSampler({ run: openclawCliRunner(), store, now: Date.now, readFile: fs.readFile });
  store.recordRun({
    cardId: "c1", member: "atlas", boardId: squad.id, sessionKey: "sess-1",
    status: "completed", completedAt: 4100, sampledAt: 9000,
    tokens: 500, inputTokens: 300, outputTokens: 200, toolCalls: 3, cost: 1, missingCost: false,
  });

  const result = await sampler.sampleCards(squad, [
    { id: "c1", agentId: "atlas", sessionKey: "sess-1", status: "review", startedAt: 100, completedAt: 4100 },
  ]);
  expect(result.sampledNow).toBe(1);
  expect(store.getRun("c1")).toMatchObject({
    startedAt: 100, durationMs: 4000, tokens: 500, inputTokens: 300, outputTokens: 200,
    toolCalls: 3, cost: 1, missingCost: false, sampledAt: 9000,
  });
});

it("marks missingCost true when totalCost is absent even if missingCostEntries is 0", async () => {
  const store = testLedger();
  const sampler = createLedgerSampler({
    run: async () => ({ code: 0, stdout: JSON.stringify({ sessions: [{ usage: { totalTokens: 10, missingCostEntries: 0 } }] }), stderr: "" }),
    store,
    now: () => 1,
    readFile: async () => "",
  });

  await sampler.backfillCardCost("delivery-team", { id: "c-no-cost", agentId: "atlas", status: "review", sessionKey: "sess-no-cost" });
  expect(store.getRun("c-no-cost")).toMatchObject({ cost: null, missingCost: true });
});
