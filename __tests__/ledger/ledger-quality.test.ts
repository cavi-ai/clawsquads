import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  buildTaskRecord,
  buildWorkflowRunRecord,
  formatDuration,
  readTaskRecord,
  readTaskSummaries,
  taskRecordMarkdown,
  workflowRunRecordMarkdown,
  type TaskLink,
} from "../../src/ledger/quality.js";
import type { LedgerReviewOutcome } from "../../src/ledger/ports/review-outcomes.js";
import { openLedger, type LedgerAgentRun, type LedgerGuardDenial, type LedgerRun, type LedgerWorkflowApproval } from "../../src/ledger/store.js";

const roots: string[] = [];
async function tempDir(): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-quality-")));
  roots.push(dir);
  return dir;
}
afterEach(async () => {
  while (roots.length) {
    const dir = roots.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

const link: TaskLink = { workflow: "ship-change", run: 2, step: "build" };

function run(overrides: Partial<LedgerRun> = {}): LedgerRun {
  return {
    cardId: "card-build",
    member: "vale",
    boardId: "squad-alpha",
    sessionKey: "agent:vale:card-build",
    status: "completed",
    model: "acme/big",
    startedAt: 1_000,
    completedAt: 66_000,
    durationMs: 65_000,
    tokens: 1_500,
    inputTokens: 1_000,
    outputTokens: 500,
    cost: null,
    toolCalls: 4,
    sampledAt: 70_000,
    ...overrides,
  };
}

function agentRun(overrides: Partial<LedgerAgentRun> = {}): LedgerAgentRun {
  return {
    runId: "r1",
    member: "vale",
    sessionKey: "agent:vale:card-build",
    model: "acme/big",
    startedAt: 1_000,
    endedAt: 30_000,
    success: true,
    inputTokens: 400,
    outputTokens: 200,
    tokens: 600,
    calls: 2,
    ...overrides,
  };
}

const review = (decision: LedgerReviewOutcome["decision"], at: number, cardId = "card-build"): LedgerReviewOutcome => ({
  id: `${cardId}-${at}`,
  cardId,
  squad: "squad-alpha",
  member: "vale",
  decision,
  at,
});

const approval = (overrides: Partial<LedgerWorkflowApproval> = {}): LedgerWorkflowApproval => ({
  id: "a1",
  squad: "squad-alpha",
  workflow: "ship-change",
  run: 2,
  step: "build",
  decision: "approved",
  via: "tab",
  requested_by: null,
  at: 900,
  ...overrides,
});

const denial = (overrides: Partial<LedgerGuardDenial> = {}): LedgerGuardDenial => ({
  id: "d1",
  member: "vale",
  sandbox: "sb",
  at: 5_000,
  binary: "curl",
  host: "example.com",
  port: 443,
  reason: "not allowed",
  ...overrides,
});

const planTask = () =>
  buildTaskRecord({
    run: run({
      cardId: "card-plan",
      member: "atlas",
      sessionKey: "agent:atlas:card-plan",
      model: "acme/small",
      durationMs: 20_000,
      tokens: 800,
      inputTokens: 500,
      outputTokens: 300,
      toolCalls: 1,
    }),
    link: { workflow: "ship-change", run: 2, step: "plan" },
  });

const buildTask = () =>
  buildTaskRecord({ run: run(), reviews: [review("sent-back", 70_000), review("accepted", 90_000)], link });

describe("buildTaskRecord", () => {
  it("keeps provider identity for the auditor when models have the same id or nested names", () => {
    const record = buildTaskRecord({
      run: run(),
      agentRuns: [
        agentRun({ model: "shared", provider: "llama-cpp" }),
        agentRun({ runId: "r2", model: "llama-cpp/shared" }),
        agentRun({ runId: "r3", model: "shared", provider: "cloud" }),
        agentRun({ runId: "r4", model: "cloud/shared", provider: "router" }),
        agentRun({ runId: "r5", model: "openrouter/auto", provider: "openrouter" }),
      ],
    });
    expect(record.byModel.map(({ model, tokens }) => [model, tokens])).toEqual([
      ["llama-cpp/shared", 1200], ["cloud/shared", 600], ["openrouter/openrouter/auto", 600], ["router/cloud/shared", 600],
    ]);
  });

  it("sums the card's agent runs by model, and the totals equal the breakdown", () => {
    const record = buildTaskRecord({
      run: run(),
      agentRuns: [
        agentRun(),
        agentRun({ runId: "r2" }),
        agentRun({ runId: "r3", model: "acme/small", inputTokens: 200, outputTokens: 100, tokens: 300 }),
      ],
    });
    expect(record.byModel).toEqual([
      { model: "acme/big", runs: 2, tokens: 1_200, inputTokens: 800, outputTokens: 400 },
      { model: "acme/small", runs: 1, tokens: 300, inputTokens: 200, outputTokens: 100 },
    ]);
    expect(record).toMatchObject({
      cardId: "card-build",
      squad: "squad-alpha",
      member: "vale",
      outcome: "completed",
      tokens: 1_500,
      inputTokens: 1_000,
      outputTokens: 500,
      toolCalls: 4,
      cost: null,
      durationMs: 65_000,
    });
  });

  it("reads tokens from the ledger run when the card has no agent runs", () => {
    expect(buildTaskRecord({ run: run() }).byModel).toEqual([
      { model: "acme/big", runs: 1, tokens: 1_500, inputTokens: 1_000, outputTokens: 500 },
    ]);
    expect(buildTaskRecord({ run: run({ tokens: 0, inputTokens: 0, outputTokens: 0 }) })).toMatchObject({ byModel: [], tokens: 0 });
  });

  it("a sent-back card is not a first pass, even once accepted", () => {
    expect(buildTask()).toMatchObject({ sentBack: 1, accepted: true, firstPass: false });
    expect(buildTaskRecord({ run: run(), reviews: [review("accepted", 90_000)] })).toMatchObject({
      sentBack: 0,
      accepted: true,
      firstPass: true,
    });
    expect(buildTaskRecord({ run: run(), reviews: [review("sent-back", 70_000, "card-other")] })).toMatchObject({
      sentBack: 0,
      accepted: false,
      firstPass: true,
    });
    expect(buildTaskRecord({ run: run({ status: "failed" }) })).toMatchObject({ outcome: "failed", firstPass: false });
  });

  it("keeps the linked step's approvals and the denials of this card's session or time span", () => {
    const input = {
      run: run(),
      approvals: [approval(), approval({ id: "a2", step: "release" }), approval({ id: "a3", run: 1 })],
      denials: [
        denial({ sessionKey: "agent:vale:card-build" }),
        denial({ id: "d2", sessionKey: "agent:vale:other" }),
        denial({ id: "d3", member: "rue", sessionKey: "agent:vale:card-build" }),
        denial({ id: "d4", at: 7_000 }),
        denial({ id: "d5", at: 99_000 }),
      ],
    };
    expect(buildTaskRecord({ ...input, link })).toMatchObject({
      link,
      approvals: [{ decision: "approved", via: "tab", at: 900 }],
      denials: 2,
    });
    expect(buildTaskRecord(input).approvals).toEqual([]);
    expect(buildTaskRecord(input)).not.toHaveProperty("link");
  });
});

describe("buildWorkflowRunRecord", () => {
  const record = () =>
    buildWorkflowRunRecord({
      squad: "squad-alpha",
      workflow: "ship-change",
      run: 2,
      stepOrder: ["plan", "build", "review"],
      tasks: [
        buildTask(),
        planTask(),
        buildTaskRecord({ run: run({ cardId: "card-old", tokens: 9_000 }), link: { workflow: "ship-change", run: 1, step: "build" } }),
        buildTaskRecord({ run: run({ cardId: "card-loose", tokens: 7_000 }) }),
      ],
    });

  it("keeps the step order, lists steps with no record, and ignores other runs", () => {
    expect(record().steps.map((task) => task.cardId)).toEqual(["card-plan", "card-build"]);
    expect(record().pendingSteps).toEqual(["review"]);
  });

  it("totals the run, and tokens by member and by model each sum to the run total", () => {
    const { totals, byMember, byModel } = record();
    expect(totals).toEqual({
      tasks: 2,
      completed: 2,
      failed: 0,
      firstPass: 1,
      sentBack: 1,
      tokens: 2_300,
      inputTokens: 1_500,
      outputTokens: 800,
      cost: null,
      missingCost: 2,
      durationMs: 85_000,
      toolCalls: 5,
      denials: 0,
    });
    expect(byMember).toEqual([
      { member: "vale", tasks: 1, tokens: 1_500, inputTokens: 1_000, outputTokens: 500 },
      { member: "atlas", tasks: 1, tokens: 800, inputTokens: 500, outputTokens: 300 },
    ]);
    expect(byModel).toEqual([
      { model: "acme/big", runs: 1, tokens: 1_500, inputTokens: 1_000, outputTokens: 500 },
      { model: "acme/small", runs: 1, tokens: 800, inputTokens: 500, outputTokens: 300 },
    ]);
    expect(byMember.reduce((total, member) => total + member.tokens, 0)).toBe(totals.tokens);
    expect(byModel.reduce((total, usage) => total + usage.tokens, 0)).toBe(totals.tokens);
  });

  it("sums the known costs and counts the missing ones", () => {
    const priced = buildWorkflowRunRecord({
      squad: "squad-alpha",
      workflow: "ship-change",
      run: 2,
      stepOrder: ["plan", "build"],
      tasks: [buildTaskRecord({ run: run({ cost: 0.5 }), link }), planTask()],
    });
    expect(priced.totals).toMatchObject({ cost: 0.5, missingCost: 1 });
  });
});

describe("record text", () => {
  it("formats a duration", () => {
    expect([undefined, 400, 20_000, 65_000, 3_725_000].map(formatDuration)).toEqual(["n/a", "0s", "20s", "1m 5s", "1h 2m"]);
  });

  it("prints a card's record as Markdown", () => {
    const record = buildTaskRecord({
      run: run(),
      reviews: [review("sent-back", 70_000), review("accepted", 90_000)],
      approvals: [approval()],
      denials: [denial({ sessionKey: "agent:vale:card-build" }), denial({ id: "d4", at: 7_000 })],
      link,
    });
    expect(taskRecordMarkdown(record)).toBe(
      [
        "# Card card-build",
        "",
        "- Member: vale",
        "- Squad: squad-alpha",
        "- Workflow: ship-change run 2, step build",
        "- Outcome: completed",
        "- Review: sent back 1x, then accepted",
        "- Time: 1m 5s",
        "- Tokens: 1,500 (1,000 in, 500 out)",
        "- Cost: n/a",
        "- Tool calls: 4",
        "- Approvals: approved via tab",
        "- Blocked network requests: 2",
        "",
        "| Model | Runs | Tokens | Input | Output |",
        "| --- | --- | --- | --- | --- |",
        "| acme/big | 1 | 1,500 | 1,000 | 500 |",
      ].join("\n"),
    );
  });

  it("prints a workflow run's record as Markdown", () => {
    const record = buildWorkflowRunRecord({
      squad: "squad-alpha",
      workflow: "ship-change",
      run: 2,
      stepOrder: ["plan", "build", "review"],
      tasks: [buildTask(), planTask()],
    });
    expect(workflowRunRecordMarkdown(record)).toBe(
      [
        "# ship-change run 2 (squad-alpha)",
        "",
        "- Steps: 2 of 3 recorded, 2 completed, 0 failed",
        "- First pass: 1 of 2",
        "- Sent back: 1",
        "- Time: 1m 25s",
        "- Tokens: 2,300 (1,500 in, 800 out)",
        "- Cost: n/a",
        "- Tool calls: 5",
        "- Not recorded yet: review",
        "",
        "| Step | Member | Outcome | Review | Time | Tokens | Tool calls |",
        "| --- | --- | --- | --- | --- | --- | --- |",
        "| plan | atlas | completed | not reviewed | 20s | 800 | 1 |",
        "| build | vale | completed | sent back 1x, then accepted | 1m 5s | 1,500 | 4 |",
        "",
        "## Tokens by member",
        "",
        "| Member | Tasks | Tokens | Input | Output |",
        "| --- | --- | --- | --- | --- |",
        "| vale | 1 | 1,500 | 1,000 | 500 |",
        "| atlas | 1 | 800 | 500 | 300 |",
        "",
        "## Tokens by model",
        "",
        "| Model | Runs | Tokens | Input | Output |",
        "| --- | --- | --- | --- | --- |",
        "| acme/big | 1 | 1,500 | 1,000 | 500 |",
        "| acme/small | 1 | 800 | 500 | 300 |",
      ].join("\n"),
    );
  });
});

describe("review outcomes in the store", () => {
  it("joins usage and reviews to the selected records in order and re-reads corrected rows", () => {
    const ledger = openLedger(":memory:");
    const cards = [run({ cardId: "other", sessionKey: "other" }), run(), run({ cardId: "offline", sessionKey: undefined })];
    const links = new Map([["card-build", link]]);
    ledger.recordAgentRun(agentRun());
    ledger.recordAgentRun(agentRun({ runId: "r2", sessionKey: "other", tokens: 800 }));
    ledger.recordAgentRun(agentRun({ runId: "r3", sessionKey: "unrelated", tokens: 900 }));
    ledger.recordReviewOutcome({ cardId: "card-build", squad: "squad-alpha", decision: "sent-back", at: 500 });
    expect(readTaskSummaries(ledger, cards, links)).toEqual(cards.map((card) => readTaskRecord(ledger, card, links.get(card.cardId))));
    ledger.recordAgentRun(agentRun({ tokens: 1_200 }));
    ledger.recordReviewOutcome({ cardId: "card-build", squad: "squad-alpha", decision: "accepted", at: 600 });
    expect(readTaskSummaries(ledger, cards, links)[1]).toMatchObject({ tokens: 1_200, accepted: true, sentBack: 1 });
    ledger.close();
  });

  it("keeps each decision once, oldest first, across a reopen", async () => {
    const file = path.join(await tempDir(), "ledger.sqlite");
    const ledger = openLedger(file);
    const sentBack = { cardId: "card-build", squad: "squad-alpha", member: "vale", decision: "sent-back" as const, note: "Shorter", at: 2_000 };
    ledger.recordReviewOutcome({ cardId: "card-build", squad: "squad-alpha", member: "vale", decision: "accepted", at: 3_000 });
    ledger.recordReviewOutcome(sentBack);
    ledger.recordReviewOutcome(sentBack);
    ledger.recordReviewOutcome({ cardId: "card-plan", squad: "squad-beta", decision: "accepted", at: 1_000 });
    ledger.close();

    const reopened = openLedger(file);
    expect(reopened.listReviewOutcomes({ cardId: "card-build" })).toEqual([
      { id: expect.any(String), ...sentBack },
      { id: expect.any(String), cardId: "card-build", squad: "squad-alpha", member: "vale", decision: "accepted", at: 3_000 },
    ]);
    expect(reopened.listReviewOutcomes({ squad: "squad-beta" })).toEqual([
      { id: expect.any(String), cardId: "card-plan", squad: "squad-beta", decision: "accepted", at: 1_000 },
    ]);
    expect(reopened.listReviewOutcomes()).toHaveLength(3);
    reopened.close();
  });

  it("reads a card's record from everything the store holds about it", async () => {
    const ledger = openLedger(path.join(await tempDir(), "ledger.sqlite"));
    ledger.recordRun(run());
    ledger.recordAgentRun(agentRun());
    ledger.recordAgentRun(agentRun({ runId: "r2", model: "acme/small", inputTokens: 200, outputTokens: 100, tokens: 300 }));
    ledger.recordAgentRun(agentRun({ runId: "r3", sessionKey: "agent:vale:other", tokens: 5_000 }));
    ledger.recordReviewOutcome({ cardId: "card-build", squad: "squad-alpha", member: "vale", decision: "sent-back", note: "Shorter", at: 70_000 });
    ledger.recordWorkflowApproval({ squad: "squad-alpha", workflow: "ship-change", run: 2, step: "build", decision: "approved", via: "tab", requested_by: null, at: 900 });
    ledger.recordGuardDenials([
      { member: "vale", sandbox: "sb", sessionKey: "agent:vale:card-build", at: 5_000, binary: "curl", host: "example.com", port: 443, reason: "not allowed" },
    ]);

    const stored = ledger.getRun("card-build");
    if (!stored) throw new Error("the run was not stored");
    expect(readTaskRecord(ledger, stored, link)).toMatchObject({
      cardId: "card-build",
      link,
      tokens: 900,
      byModel: [
        { model: "acme/big", runs: 1, tokens: 600 },
        { model: "acme/small", runs: 1, tokens: 300 },
      ],
      sentBack: 1,
      accepted: false,
      firstPass: false,
      approvals: [{ decision: "approved", via: "tab", at: 900 }],
      denials: 1,
    });
    ledger.close();
  });

  it("falls back to backfilled runs.tokens when agent_runs only has a zero-token row", () => {
    const rec = buildTaskRecord({
      run: run({ tokens: 1_500, inputTokens: 1_000, outputTokens: 500 }),
      agentRuns: [agentRun({ tokens: 0, inputTokens: 0, outputTokens: 0 })],
    });
    expect(rec.tokens).toBe(1_500);
    expect(rec.inputTokens).toBe(1_000);
    expect(rec.outputTokens).toBe(500);
    expect(rec.byModel).toEqual([
      { model: "acme/big", runs: 1, tokens: 1_500, inputTokens: 1_000, outputTokens: 500 },
    ]);
  });
});
