import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { openLedger } from "../../../src/ledger/store.js";
import { createInternalBoardPort } from "../../../src/workboard/adapters/index.js";
import { drainInternalBoardRuns } from "../../../src/workboard/internal-board-store.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ClawCommandResult } from "../../../src/runners/claws-add-runner.js";
import type { SetMemberIdentityResult } from "../../../src/runners/identity-set.js";
import { runPanelAction } from "../../../src/control-ui/panel/panel-actions.js";
import { WORKFLOW_APPROVAL_LABEL, workflowCardKey, workflowCardLabels, workflowStepLabel } from "../../../src/workflow/workflow-run.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";
import { laneLine } from "../../../src/squad/squad-workflow.js";
import { manifest, ok, fail, ledgerRoots, harness, deps, boardList } from "../../helpers/panel-actions-harness.js";

afterEach(async () => {
  vi.unstubAllEnvs();
  while (ledgerRoots.length) await fs.rm(ledgerRoots.pop()!, { recursive: true, force: true });
});

it("refuses to start or dispatch a queued internal card after the squad spends its budget", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "panel-dispatch-budget-"));
  ledgerRoots.push(root);
  const ledger = openLedger(path.join(root, "ledger.sqlite"));
  const now = Date.now();
  const team = manifest();
  team.board = { adapter: "internal" };
  team.budget = { tokens: 100, period: "day" };
  const { deps, run } = harness({ ledger, boardStateDir: root, now: () => now }, team);
  const board = createInternalBoardPort({ run, stateDir: root });
  try {
    const created = await board.createCard({ boardId: team.id, agentId: "member-one", title: "Queued card", priority: "normal" });
    if (!created.ok) throw new Error(created.errors.join("; "));
    const { cardId } = created.value;
    ledger.recordAgentRun({
      runId: "spent", member: "member-one", squadId: team.id, startedAt: now - 2_000, endedAt: now - 1_000,
      success: true, inputTokens: 100, outputTokens: 0, tokens: 100, calls: 1,
    });
    expect(await runPanelAction(deps, "card-start", { cardId }))
      .toMatchObject({ ok: false, errors: [expect.stringContaining("over its budget")] });
    expect(await runPanelAction(deps, "dispatch", { confirm: true }))
      .toMatchObject({ ok: true, started: 0, failures: 1 });
    expect(await board.showCard(cardId)).toMatchObject({ ok: true, value: { status: "todo" } });
  } finally {
    await drainInternalBoardRuns(team.id);
    ledger.close();
  }
});

describe("runPanelAction: assign", () => {
  it.each(["squad", "member"])("preflights new assignments and the whole workflow against the %s budget", async (scope) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "panel-budget-"));
    ledgerRoots.push(root);
    const ledger = openLedger(path.join(root, "ledger.sqlite"));
    const now = Date.now();
    const team = manifest();
    const budget = { tokens: 100, period: "day" as const };
    if (scope === "squad") team.budget = budget;
    else team.coordinator.budget = budget;
    const workboard = createInternalBoardPort({ stateDir: root });
    const { deps } = harness({ ledger, workboard, now: () => now }, team);
    try {
      ledger.recordAgentRun({ runId: "spent", member: "member-one", squadId: team.id, startedAt: now - 2000,
        endedAt: now - 1000, success: true, inputTokens: 100, outputTokens: 0, tokens: 100, calls: 1 });
      const assign = () => runPanelAction(deps, "assign", { member: "member-one", task: "Deliver" });
      expect(await assign()).toMatchObject({ ok: false, errors: [expect.stringContaining("budget")] });
      expect(await runPanelAction(deps, "workflow-start", { workflowId: "wf1" }))
        .toMatchObject({ ok: false, errors: [expect.stringContaining("budget")] });
      expect(await workboard.listCards(team.id)).toMatchObject({ ok: true, value: [] });
      budget.tokens++;
      expect(await assign()).toMatchObject({ ok: true });
    } finally {
      await drainInternalBoardRuns(team.id);
      ledger.close();
    }
  });

  it("creates the card and best-effort upserts the board", async () => {
    const { deps, createCard, upsertBoard } = harness();
    const result = await runPanelAction(deps, "assign", { member: "member-two", task: "triage inbox" });
    expect(result).toEqual({ ok: true, cardId: "card-1", board: { upserted: true }, started: true });
    expect(createCard).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: "member-two", title: "triage inbox", boardId: "squad-alpha" }),
      deps.run,
      deps.callGateway,
    );
    expect(upsertBoard).toHaveBeenCalledWith(deps.run, { id: "squad-alpha", name: "squad-alpha", orchestration: { defaultAssignee: "member-one" }, defaultWorkspace: { kind: "dir", path: "/srv/squads/alpha/shared" } }, deps.callGateway);
  });

  it("reports a spec error without calling the runner", async () => {
    const { deps, createCard } = harness();
    const result = await runPanelAction(deps, "assign", { member: "nope", task: "x" });
    expect(result.ok).toBe(false);
    expect((result as { errors: string[] }).errors[0]).toMatch(/not a member of squad/);
    expect(createCard).not.toHaveBeenCalled();
  });

  it("surfaces a card-creation failure", async () => {
    const { deps, createCard } = harness({ createCard: vi.fn(async () => ({ ok: false as const, errors: ["board not found"] })) });
    const result = await runPanelAction(deps, "assign", { member: "member-two", task: "x" });
    expect(result).toEqual({ ok: false, errors: ["board not found"] });
    expect(createCard).toHaveBeenCalled();
  });

  it("does not fail the assign when the board upsert fails", async () => {
    const { deps } = harness({ upsertBoard: vi.fn(async () => ({ ok: false as const, errors: ["upsert unsupported"] })) });
    const result = await runPanelAction(deps, "assign", { member: "member-two", task: "x" });
    expect(result).toEqual({ ok: true, cardId: "card-1", board: { upserted: false, reason: "upsert unsupported" }, started: true });
  });

  it("starts the created card through workboard.cards.start after the create call", async () => {
    const { deps, run, createCard } = harness();
    const result = await runPanelAction(deps, "assign", { member: "member-two", task: "triage inbox" });
    expect(result).toMatchObject({ ok: true, cardId: "card-1", started: true });
    expect(run.mock.calls.map((c) => c[0])).toEqual([
      ["gateway", "call", "workboard.cards.start", "--params", JSON.stringify({ id: "card-1" }), "--json"],
    ]);
    expect(createCard.mock.invocationCallOrder[0]!).toBeLessThan(run.mock.invocationCallOrder[0]!);
  });

  it("keeps the assign ok and reports the host's reason when the start fails", async () => {
    const { deps, run } = harness();
    run.mockResolvedValue(fail("", "owner already has an active card"));
    const result = await runPanelAction(deps, "assign", { member: "member-two", task: "x" });
    expect(result).toMatchObject({ ok: true, cardId: "card-1", started: false });
    expect((result as { startError: string }).startError).toContain("owner already has an active card");
  });
});

describe("runPanelAction: card-start", () => {
  const startArgs = (id: string) => ["gateway", "call", "workboard.cards.start", "--params", JSON.stringify({ id }), "--json"];

  it("refuses a card the board list does not contain and sends no start call", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValue(boardList({ id: "c-1" }));
    const result = await runPanelAction(harness({ run }).deps, "card-start", { cardId: "c-other" });
    expect(result).toEqual({ ok: false, errors: ["card is not on this squad's board"] });
    expect(run.mock.calls.map((c) => c[0])).toEqual([["workboard", "list", "--board", "squad-alpha", "--json"]]);
  });

  it("starts a card that is on the board", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(boardList({ id: "c-1" })).mockResolvedValue(ok("{}"));
    const result = await runPanelAction(harness({ run }).deps, "card-start", { cardId: "c-1" });
    expect(result).toEqual({ ok: true, cardId: "c-1" });
    expect(run.mock.calls[1]![0]).toEqual(startArgs("c-1"));
  });

  it("refuses a workflow step that still waits for its approval and sends no start call", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValue(boardList({ id: "c-1", status: "blocked", labels: [WORKFLOW_APPROVAL_LABEL] }));
    const result = await runPanelAction(harness({ run }).deps, "card-start", { cardId: "c-1" });
    expect(result).toEqual({ ok: false, errors: ["Approve this step in the workflow before starting it."] });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("returns the host's reason when the start fails", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(boardList({ id: "c-1" })).mockResolvedValue(fail("", "owner busy"));
    const result = await runPanelAction(harness({ run }).deps, "card-start", { cardId: "c-1" });
    expect(result.ok).toBe(false);
    expect((result as { errors: string[] }).errors[0]).toContain("owner busy");
  });
});

describe("runPanelAction: card-approve and card-retry", () => {
  const startArgs = (id: string) => ["gateway", "call", "workboard.cards.start", "--params", JSON.stringify({ id }), "--json"];
  const moveArgs = (id: string, status: string) => ["gateway", "call", "workboard.cards.move", "--params", JSON.stringify({ id, status, expectedUpdatedAt: 42 }), "--json"];
  const mock = () => vi.fn<(args: string[]) => Promise<ClawCommandResult>>();

  it.each(["card-approve", "card-return"])("refuses %s when an unsigned workflow card reached Review", async (action) => {
    const run = mock().mockResolvedValue(boardList({ id: "c-1", status: "review", updatedAt: 42, labels: [WORKFLOW_APPROVAL_LABEL] }));
    const result = await runPanelAction(harness({ run }).deps, action, { cardId: "c-1", note: "Review note" });
    expect(result).toEqual({ ok: false, errors: ["This card advanced while awaiting approval. Review the run before continuing."] });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("refuses a card that is not on the board, for both actions, and moves nothing", async () => {
    for (const action of ["card-approve", "card-retry"]) {
      const run = mock().mockResolvedValue(boardList({ id: "c-1", status: "review" }));
      expect(await runPanelAction(harness({ run }).deps, action, { cardId: "c-other" })).toEqual({ ok: false, errors: ["card is not on this squad's board"] });
      expect(run.mock.calls).toHaveLength(1);
    }
  });

  it.each([["card-approve", "review"], ["card-retry", "blocked"]])("rejects a stale chat %s before changing the board", async (action, status) => {
    const run = mock().mockResolvedValue(boardList({ id: "c-1", status, updatedAt: 43 }));
    const result = await runPanelAction({ ...harness({ run }).deps, approvalVia: "prompt" }, action, { cardId: "c-1", expectedUpdatedAt: 42 });
    expect(result).toMatchObject({ ok: false, errors: [expect.stringContaining("task changed")] });
    expect(run.mock.calls).toHaveLength(1);
  });

  it("approve refuses a card that is not in review", async () => {
    const run = mock().mockResolvedValue(boardList({ id: "c-1", status: "running" }));
    expect(await runPanelAction(harness({ run }).deps, "card-approve", { cardId: "c-1" })).toEqual({ ok: false, errors: ["this card is not waiting for review"] });
    expect(run.mock.calls).toHaveLength(1);
  });

  it("approve moves the reviewed revision to done", async () => {
    const run = mock().mockResolvedValueOnce(boardList({ id: "c-1", status: "review", updatedAt: 42 })).mockResolvedValue(ok("{}"));
    expect(await runPanelAction(harness({ run }).deps, "card-approve", { cardId: "c-1" })).toEqual({ ok: true, cardId: "c-1" });
    expect(run.mock.calls[1]![0]).toEqual(["gateway", "call", "workboard.cards.move", "--params", JSON.stringify({ id: "c-1", status: "done", expectedUpdatedAt: 42 }), "--json"]);
  });

  it("approve answers the command's error when the move fails", async () => {
    const run = mock().mockResolvedValueOnce(boardList({ id: "c-1", status: "review", updatedAt: 42 })).mockResolvedValue(fail("", "move refused"));
    const result = await runPanelAction(harness({ run }).deps, "card-approve", { cardId: "c-1" });
    expect(result.ok).toBe(false);
    expect((result as { errors: string[] }).errors[0]).toContain("move refused");
  });

  it("retry refuses a card that is not blocked", async () => {
    const run = mock().mockResolvedValue(boardList({ id: "c-1", status: "review" }));
    expect(await runPanelAction(harness({ run }).deps, "card-retry", { cardId: "c-1" })).toEqual({ ok: false, errors: ["this card is not stopped"] });
    expect(run.mock.calls).toHaveLength(1);
  });

  it("retry moves a blocked card to todo, then starts it", async () => {
    const run = mock().mockResolvedValueOnce(boardList({ id: "c-1", status: "blocked", updatedAt: 42 })).mockResolvedValue(ok("{}"));
    expect(await runPanelAction(harness({ run }).deps, "card-retry", { cardId: "c-1" })).toEqual({ ok: true, cardId: "c-1", started: true });
    expect(run.mock.calls.map((c) => c[0]).slice(1)).toEqual([moveArgs("c-1", "todo"), startArgs("c-1")]);
  });

  it("keeps a card awaiting workflow approval blocked", async () => {
    const run = mock().mockResolvedValueOnce(boardList({ id: "c-1", status: "blocked", labels: [WORKFLOW_APPROVAL_LABEL] }));
    expect(await runPanelAction(harness({ run }).deps, "card-retry", { cardId: "c-1" })).toMatchObject({ ok: false });
    expect(run.mock.calls).toHaveLength(1);
  });

  it("retry reports the start error when the move worked and the start did not", async () => {
    const run = mock().mockResolvedValueOnce(boardList({ id: "c-1", status: "blocked", updatedAt: 42 })).mockResolvedValueOnce(ok("{}")).mockResolvedValue(fail("", "owner busy"));
    const result = await runPanelAction(harness({ run }).deps, "card-retry", { cardId: "c-1" });
    expect(result).toMatchObject({ ok: true, cardId: "c-1", started: false });
    expect((result as { startError: string }).startError).toContain("owner busy");
  });

  it("retry stops at a failed move and sends no start call", async () => {
    const run = mock().mockResolvedValueOnce(boardList({ id: "c-1", status: "blocked", updatedAt: 42 })).mockResolvedValue(fail("", "move refused"));
    const result = await runPanelAction(harness({ run }).deps, "card-retry", { cardId: "c-1" });
    expect(result.ok).toBe(false);
    expect(run.mock.calls).toHaveLength(2);
  });
});

describe("runPanelAction: card-return", () => {
  const startArgs = (id: string) => ["gateway", "call", "workboard.cards.start", "--params", JSON.stringify({ id }), "--json"];
  const mock = () => vi.fn<(args: string[]) => Promise<ClawCommandResult>>();
  const earlier = { id: "comment-1", body: "Previous feedback", createdAt: 40 };
  const review = boardList({ id: "c-1", status: "review", updatedAt: 42, metadata: { comments: [earlier] } });

  it("refuses a card that is not in review and sends nothing", async () => {
    const run = mock().mockResolvedValue(boardList({ id: "c-1", status: "running" }));
    expect(await runPanelAction(harness({ run }).deps, "card-return", { cardId: "c-1", note: "Shorter" })).toEqual({ ok: false, errors: ["this card is not waiting for review"] });
    expect(run.mock.calls).toHaveLength(1);
  });

  it("refuses an empty note and sends nothing", async () => {
    const run = mock().mockResolvedValue(boardList({ id: "c-1", status: "review" }));
    expect(await runPanelAction(harness({ run }).deps, "card-return", { cardId: "c-1", note: "   " })).toEqual({ ok: false, errors: ["Say what should change before sending it back."] });
    expect(run.mock.calls).toHaveLength(1);
  });

  it("preserves earlier comments and returns the reviewed revision in one update before starting", async () => {
    const run = mock().mockResolvedValueOnce(review).mockResolvedValue(ok("{}"));
    expect(await runPanelAction(harness({ run }).deps, "card-return", { cardId: "c-1", note: "  Cut the intro to two lines.  " })).toEqual({ ok: true, cardId: "c-1", started: true });
    const [, [update], [start]] = run.mock.calls;
    expect(update.slice(0, 4)).toEqual(["gateway", "call", "workboard.cards.update", "--params"]);
    expect(JSON.parse(update[4]!)).toEqual({
      id: "c-1",
      expectedUpdatedAt: 42,
      patch: { status: "todo", metadata: { comments: [earlier, { id: expect.any(String), body: "Cut the intro to two lines.", createdAt: expect.any(Number) }] } },
    });
    expect(start).toEqual(startArgs("c-1"));
  });

  it("does not restart if the reviewed revision changed before the update", async () => {
    const run = mock().mockResolvedValueOnce(review).mockResolvedValue(fail("", "card has changed"));
    const result = await runPanelAction(harness({ run }).deps, "card-return", { cardId: "c-1", note: "Shorter" });
    expect(result.ok).toBe(false);
    expect((result as { errors: string[] }).errors[0]).toContain("card has changed");
    expect(run.mock.calls).toHaveLength(2);
  });

  it("rejects a note longer than the worker would receive", async () => {
    const run = mock().mockResolvedValueOnce(review);
    expect(await runPanelAction(harness({ run }).deps, "card-return", { cardId: "c-1", note: "x".repeat(401) })).toMatchObject({ ok: false });
    expect(run.mock.calls).toHaveLength(1);
  });

  it("reports the start error when the note and the move worked and the start did not", async () => {
    const run = mock().mockResolvedValueOnce(review).mockResolvedValueOnce(ok("{}")).mockResolvedValue(fail("", "owner busy"));
    const result = await runPanelAction(harness({ run }).deps, "card-return", { cardId: "c-1", note: "Shorter" });
    expect(result).toMatchObject({ ok: true, cardId: "c-1", started: false });
    expect((result as { startError: string }).startError).toContain("owner busy");
  });
});

describe("runPanelAction: workflow-start starts only the root steps", () => {
  it("a three-step chain sends exactly one start call, for the first step's card", async () => {
    const chain = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-alpha",
      sharedDir: "/srv/squads/alpha/shared",
      privateRoot: "/srv/squads/alpha/private",
      coordinator: { id: "member-one" },
      specialists: [{ id: "member-two", domain: "delivery" }],
      workflows: [{ id: "chain", steps: [
        { id: "a", title: "A", runner: "member-two" },
        { id: "b", title: "B", runner: "member-one", needs: ["a"] },
        { id: "c", title: "C", runner: "member-two", needs: ["b"] },
      ] }],
    });
    if (!chain.ok) throw new Error(chain.errors.join("; "));
    const ids = ["c-a", "c-b", "c-c"];
    const createLinkedCard = vi.fn(async () => ({ ok: true as const, cardId: ids.shift()! }));
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(boardList()).mockResolvedValue(ok("{}"));
    const result = await runPanelAction(harness({ run, createLinkedCard }, chain.manifest).deps, "workflow-start", { workflowId: "chain" });
    expect(result).toMatchObject({ ok: true, started: ["a"], startFailures: [] });
    const starts = run.mock.calls.map((c) => c[0]).filter((argv) => argv[2] === "workboard.cards.start");
    expect(starts).toEqual([["gateway", "call", "workboard.cards.start", "--params", JSON.stringify({ id: "c-a" }), "--json"]]);
  });

  it("reports a failed root start without failing the workflow", async () => {
    const createLinkedCard = vi.fn(async () => ({ ok: true as const, cardId: "c-plan" }));
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(boardList()).mockResolvedValue(fail("", "owner busy"));
    const result = await runPanelAction(harness({ run, createLinkedCard }).deps, "workflow-start", { workflowId: "wf1" });
    expect(result).toMatchObject({ ok: true, started: [] });
    expect((result as { startFailures: { stepId: string; error: string }[] }).startFailures[0]).toMatchObject({ stepId: "plan" });
  });
});

describe("runPanelAction: dispatch", () => {
  it("refuses without confirm:true", async () => {
    const { deps, run } = harness();
    const result = await runPanelAction(deps, "dispatch", {});
    expect(result).toEqual({ ok: false, errors: ["dispatch needs confirm:true"] });
    expect(run).not.toHaveBeenCalled();
  });

  it("runs workboard dispatch and counts started/startFailures", async () => {
    const run = vi
      .fn<(args: string[]) => Promise<ClawCommandResult>>()
      .mockResolvedValueOnce(boardList())
      .mockResolvedValueOnce(ok(JSON.stringify({ started: ["c1", "c2"], startFailures: [{ id: "c3" }] })));
    const { deps } = harness({ run });
    const result = await runPanelAction(deps, "dispatch", { confirm: true });
    expect(result).toEqual({ ok: true, started: 2, failures: 1 });
    expect(run).toHaveBeenCalledWith(["workboard", "dispatch", "--board", "squad-alpha", "--json"]);
  });

  it("surfaces a runner failure", async () => {
    const run = vi
      .fn<(args: string[]) => Promise<ClawCommandResult>>()
      .mockResolvedValueOnce(boardList())
      .mockResolvedValueOnce(fail('{"message":"board not found"}'));
    const { deps } = harness({ run });
    const result = await runPanelAction(deps, "dispatch", { confirm: true });
    expect(result).toEqual({ ok: false, errors: ["board not found"] });
  });

  it("refuses starting and quarantines dispatching a card whose assignee is no longer in the squad", async () => {
    const squad = { ...manifest(), modelRouting: "local-only" as const };
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>()
      .mockResolvedValueOnce(boardList({ id: "review", status: "ready", agentId: "unaffiliated", updatedAt: 50 }))
      .mockResolvedValueOnce(boardList({ id: "review", status: "ready", agentId: "unaffiliated", updatedAt: 50 }))
      .mockResolvedValueOnce(ok("{}"));
    const { deps } = harness({ run }, squad);

    expect(await runPanelAction(deps, "card-start", { cardId: "review" })).toEqual({
      ok: false, errors: ['Agent "unaffiliated" is no longer a member of squad "squad-alpha"; reassign the card to an active member.'],
    });
    const dispatched = await runPanelAction(deps, "dispatch", { confirm: true });
    expect(dispatched.ok).toBe(false);
    expect(run.mock.calls.map(([argv]) => argv.slice(0, 3))).toContainEqual(["gateway", "call", "workboard.cards.update"]);
  });
});

describe("runPanelAction: set-identity", () => {
  it("delegates to the injected identitySet core and reports its host result", async () => {
    const identitySet = vi.fn(async (): Promise<SetMemberIdentityResult> => ({
      ok: true,
      manifest: manifest(),
      host: "written",
    }));
    const { deps } = harness({ identitySet });
    const result = await runPanelAction(deps, "set-identity", { member: "member-one", name: "Atlas", emoji: "🧭" });
    expect(result).toEqual({ ok: true, manifest: "written", host: "written" });
    expect(identitySet).toHaveBeenCalledWith(
      { manifest: expect.any(Object), manifestPath: "/s/squad.json", memberId: "member-one", name: "Atlas", emoji: "🧭", avatar: undefined },
      { run: deps.run },
    );
  });

  it("surfaces the core's refusal", async () => {
    const identitySet = vi.fn(async (): Promise<SetMemberIdentityResult> => ({
      ok: false,
      errors: ["provisioned members take a data URI or URL; file avatars ship with the package via `up`"],
    }));
    const { deps } = harness({ identitySet });
    const result = await runPanelAction(deps, "set-identity", { member: "member-one", avatar: "avatars/atlas.png" });
    expect(result.ok).toBe(false);
    expect((result as { errors: string[] }).errors[0]).toMatch(/provisioned members take a data URI or URL/);
  });

  it("refuses a missing member without calling the core", async () => {
    const { deps, identitySet } = harness();
    const result = await runPanelAction(deps, "set-identity", { name: "Atlas" });
    expect(result).toEqual({ ok: false, errors: ["set-identity needs member"] });
    expect(identitySet).not.toHaveBeenCalled();
  });
});

describe("runPanelAction: upsert-board", () => {
  it("upserts the board named after the squad id", async () => {
    const { deps, upsertBoard } = harness();
    const result = await runPanelAction(deps, "upsert-board", {});
    expect(result).toEqual({ ok: true, board: { id: "squad-alpha", name: "Squad Alpha" } });
    expect(upsertBoard).toHaveBeenCalledWith(deps.run, { id: "squad-alpha", name: "squad-alpha", orchestration: { defaultAssignee: "member-one" }, defaultWorkspace: { kind: "dir", path: "/srv/squads/alpha/shared" } }, deps.callGateway);
  });

  it("surfaces a failed upsert", async () => {
    const { deps } = harness({ upsertBoard: vi.fn(async () => ({ ok: false as const, errors: ["no gateway"] })) });
    const result = await runPanelAction(deps, "upsert-board", {});
    expect(result).toEqual({ ok: false, errors: ["no gateway"] });
  });
});

describe("runPanelAction: workflow-start in a project", () => {
  function projectManifest(): SquadManifest {
    const result = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-alpha",
      sharedDir: "/srv/squads/alpha/shared",
      privateRoot: "/srv/squads/alpha/private",
      coordinator: { id: "member-one" },
      specialists: [{ id: "member-two", domain: "delivery" }],
      projects: [{ id: "app", path: "/repos/app" }],
      workflows: [
        { id: "wf-app", project: "app", steps: [{ id: "plan", title: "Plan", runner: "member-two" }, { id: "build", title: "Build", runner: "member-one", needs: ["plan"] }] },
        { id: "wf-wide", steps: [{ id: "plan", title: "Plan", runner: "member-two" }] },
      ],
    });
    if (!result.ok) throw new Error(result.errors.join("; "));
    return result.manifest;
  }

  it("creates every card of a project workflow with workspace {kind: dir, path: project.path}", async () => {
    const ids = ["c-plan", "c-build"];
    const createLinkedCard = vi.fn(async () => ({ ok: true as const, cardId: ids.shift()! }));
    const r = await runPanelAction(
      harness({ run: vi.fn().mockResolvedValue(boardList()), createLinkedCard }, projectManifest()).deps,
      "workflow-start",
      { workflowId: "wf-app" },
    );
    expect(r.ok).toBe(true);
    const specs = createLinkedCard.mock.calls.map((c) => c[0]);
    expect(specs).toHaveLength(2);
    for (const spec of specs) expect(spec).toMatchObject({ workspace: { kind: "dir", path: "/repos/app" } });
  });

  it("creates a squad-wide workflow's cards without a workspace", async () => {
    const manifest = projectManifest();
    manifest.ephemerals.push({ id: "inspector", purpose: "Inspect the plan" });
    Object.assign(manifest.workflows![1]!.steps[0]!, {
      ephemeral: "inspector", inputs: ["/squad/brief.md"], outputs: ["/squad/plan.md"], check: "Cover the brief",
    });
    const createLinkedCard = vi.fn(async () => ({ ok: true as const, cardId: "c-1" }));
    await runPanelAction(
      harness({ run: vi.fn().mockResolvedValue(boardList()), createLinkedCard }, manifest).deps,
      "workflow-start",
      { workflowId: "wf-wide" },
    );
    expect(createLinkedCard.mock.calls[0]![0]).not.toHaveProperty("workspace");
    expect(createLinkedCard.mock.calls[0]![0]).toMatchObject({
      notes: laneLine("inspector") + "\nWorkflow folder: /srv/squads/alpha/shared/workflows/wf-wide (briefs/, inputs/, runs/)\nInputs: /squad/brief.md\nOutputs: /squad/plan.md\nVerify: Cover the brief",
    });
  });
});

describe("runPanelAction: workflow-start", () => {
  it("creates every member step once, parents = created ids of member needs", async () => {
    const ids = ["c-plan", "c-build", "c-review"];
    const createLinkedCard = vi.fn(async (_spec: { labels: string[] }) => ({ ok: true as const, cardId: ids.shift()! }));
    const r = await runPanelAction(deps(vi.fn().mockResolvedValue(boardList()), createLinkedCard), "workflow-start", { workflowId: "wf1" });
    expect(r).toMatchObject({ ok: true, workflowId: "wf1" });
    expect(createLinkedCard).toHaveBeenCalledTimes(3);
    const specs = createLinkedCard.mock.calls.map((c) => c[0]);
    expect(specs[0]).toMatchObject({ agentId: "member-two", idempotencyKey: "clawsquads:squad-alpha:wf1:r1:plan" });
    expect(specs[1]).toMatchObject({ agentId: "member-one", parents: ["c-plan"] });
    expect(specs[2]).toMatchObject({ agentId: "member-two", parents: ["c-build"] });
    expect(r.ok && (r as { created: { stepId: string }[] }).created.map((c) => c.stepId)).toEqual(["plan", "build", "review"]);
  });

  it("refuses a dependency on an ephemeral runner before touching the board", async () => {
    const squad = manifest();
    squad.workflows![0]!.steps.find((step) => step.id === "review")!.needs = ["build", "gather"];
    const run = vi.fn().mockResolvedValue(boardList());
    const createLinkedCard = vi.fn(async () => ({ ok: true as const, cardId: "created" }));
    const result = await runPanelAction(harness({ run, createLinkedCard }, squad).deps, "workflow-start", { workflowId: "wf1" });
    expect(result).toEqual({
      ok: false,
      errors: ['Step "review" depends on "gather", which has an ephemeral runner. Set a standing member as the runner of "gather" and select the profile for delegation.'],
    });
    expect(run).not.toHaveBeenCalled();
    expect(createLinkedCard).not.toHaveBeenCalled();
  });

  it("keeps a prerequisite when a standing runner delegates to an ephemeral profile", async () => {
    const squad = manifest();
    const steps = squad.workflows![0]!.steps;
    const gather = steps.find((step) => step.id === "gather")!;
    gather.runner = "member-two";
    gather.ephemeral = "scout";
    steps.find((step) => step.id === "review")!.needs = ["build", "gather"];
    const run = vi.fn().mockResolvedValue(boardList());
    const createLinkedCard = vi.fn(async ({ title }: { title: string }) => ({ ok: true as const, cardId: title }));
    const result = await runPanelAction(harness({ run, createLinkedCard }, squad).deps, "workflow-start", { workflowId: "wf1" });
    expect(result).toMatchObject({ ok: true, started: ["plan"] });
    expect(createLinkedCard.mock.calls.map(([card]) => card)).toContainEqual(
      expect.objectContaining({ title: "Review it", parents: ["Build it", "Gather intel"] }),
    );
  });

  it("reuses cards on a second start (host idempotency): same ids, listed as reused", async () => {
    const ids = ["c-plan", "c-build", "c-review"];
    const createLinkedCard = vi.fn(async () => ({ ok: true as const, cardId: ids.shift()! }));
    const firstRun = vi.fn().mockResolvedValue(boardList());
    const first = await runPanelAction(deps(firstRun, createLinkedCard), "workflow-start", { workflowId: "wf1" });
    expect(first).toMatchObject({ ok: true, reused: [] });

    const secondRun = vi.fn().mockResolvedValue(
      boardList(
        { id: "c-plan", labels: createLinkedCard.mock.calls[0]![0].labels, metadata: { automation: { idempotencyKey: "clawsquads:squad-alpha:wf1:r1:plan" } } },
        { id: "c-build", labels: createLinkedCard.mock.calls[1]![0].labels, metadata: { automation: { idempotencyKey: "clawsquads:squad-alpha:wf1:r1:build" } } },
        { id: "c-review", labels: createLinkedCard.mock.calls[2]![0].labels, metadata: { automation: { idempotencyKey: "clawsquads:squad-alpha:wf1:r1:review" } } },
      ),
    );
    const second = await runPanelAction(deps(secondRun, createLinkedCard), "workflow-start", { workflowId: "wf1" });
    expect(second).toMatchObject({ ok: true, created: [], reused: ["plan", "build", "review"] });
    expect(createLinkedCard).toHaveBeenCalledTimes(3); // only from the first start
  });

  it("refuses a cyclic workflow before any create call", async () => {
    const cyclic = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-alpha",
      sharedDir: "/srv/squads/alpha/shared",
      privateRoot: "/srv/squads/alpha/private",
      coordinator: { id: "member-one" },
      workflows: [{ id: "wf-cycle", steps: [{ id: "a", title: "A", runner: "member-one", needs: ["b"] }, { id: "b", title: "B", runner: "member-one", needs: ["a"] }] }],
    });
    if (!cyclic.ok) throw new Error(cyclic.errors.join("; "));
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>();
    const createLinkedCard = vi.fn(async () => ({ ok: true as const, cardId: "unused" }));
    const { deps: cyclicDeps } = harness({ run, createLinkedCard }, cyclic.manifest);
    const result = await runPanelAction(cyclicDeps, "workflow-start", { workflowId: "wf-cycle" });
    expect(result.ok).toBe(false);
    expect((result as { errors: string[] }).errors[0]).toMatch(/cycle/);
    expect(run).not.toHaveBeenCalled();
    expect(createLinkedCard).not.toHaveBeenCalled();
  });

  it("stops at the first failed create and reports it", async () => {
    const createLinkedCard = vi
      .fn()
      .mockResolvedValueOnce({ ok: true as const, cardId: "c-plan" })
      .mockResolvedValueOnce({ ok: false as const, errors: ["board not found"] })
      .mockResolvedValueOnce({ ok: true as const, cardId: "c-review" });
    const result = await runPanelAction(deps(vi.fn().mockResolvedValue(boardList()), createLinkedCard), "workflow-start", { workflowId: "wf1" });
    expect(result.ok).toBe(false);
    expect((result as { errors: string[] }).errors[0]).toMatch(/^step build: board not found$/);
    expect(createLinkedCard).toHaveBeenCalledTimes(2); // never reaches "review"
  });

  it("keeps the label on each card for the kanban", async () => {
    const createLinkedCard = vi.fn(async () => ({ ok: true as const, cardId: "card-1" }));
    await runPanelAction(deps(vi.fn().mockResolvedValue(boardList()), createLinkedCard), "workflow-start", { workflowId: "wf1" });
    const specs = createLinkedCard.mock.calls.map((c) => c[0] as { labels: string[] });
    expect(specs[0]!.labels[0]).toBe(workflowStepLabel("wf1", "plan"));
  });

  it("refuses a missing or unknown workflowId without touching the board", async () => {
    const { deps: noopDeps, run } = harness();
    expect(await runPanelAction(noopDeps, "workflow-start", {})).toEqual({ ok: false, errors: ["workflow-start needs workflowId"] });
    const missing = await runPanelAction(noopDeps, "workflow-start", { workflowId: "nope" });
    expect(missing.ok).toBe(false);
    expect((missing as { errors: string[] }).errors[0]).toMatch(/no workflow "nope" in squad squad-alpha/);
    expect(run).not.toHaveBeenCalled();
  });
});

// F2: Workboard's own create path (extensions/workboard/src/store-normalizers.ts, verified live
// against this machine's gateway, OpenClaw 2026.9.4/8d2c2ba) refuses a card label over 40
// characters. squadIdSchema (squad-manifest.ts) allows either a workflowId or a stepId up to 48
// characters, so the label must never be built from the ids verbatim.
const LONGEST_ID_A = "a".repeat(48);
const LONGEST_ID_B = "b".repeat(48);

describe("workflowStepLabel", () => {
  it("stays <= 40 characters for the longest pair of schema-legal ids", () => {
    const label = workflowStepLabel(LONGEST_ID_A, LONGEST_ID_B);
    expect(label.length).toBeLessThanOrEqual(40);
  });

  it("stays unique for two longest-pair ids differing in a single character", () => {
    const other = `${"a".repeat(47)}c`; // LONGEST_ID_A with its last character changed
    const labelA = workflowStepLabel(LONGEST_ID_A, LONGEST_ID_B);
    const labelOther = workflowStepLabel(other, LONGEST_ID_B);
    expect(labelOther.length).toBeLessThanOrEqual(40);
    expect(labelOther).not.toBe(labelA);
  });

  it("is deterministic — the same pair always labels the same", () => {
    expect(workflowStepLabel("wf1", "plan")).toBe(workflowStepLabel("wf1", "plan"));
  });
});

describe("runPanelAction: workflow-start — F2 label round trip at the schema-legal length ceiling", () => {
  function longIdManifest(): SquadManifest {
    const result = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-alpha",
      sharedDir: "/srv/squads/alpha/shared",
      privateRoot: "/srv/squads/alpha/private",
      coordinator: { id: "member-one" },
      specialists: [{ id: "member-two", domain: "delivery" }],
      workflows: [{ id: LONGEST_ID_A, steps: [{ id: LONGEST_ID_B, title: "Long step", runner: "member-two" }] }],
    });
    if (!result.ok) throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
    return result.manifest;
  }

  it("creates the card with a label that stays legal even at 48+48 characters, and reuses it by idempotencyKey on a second start", async () => {
    const createRun = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(boardList()).mockResolvedValue(ok("{}"));
    const createLinkedCard = vi.fn(async () => ({ ok: true as const, cardId: "card-1" }));
    const { deps: d1 } = harness({ run: createRun, createLinkedCard }, longIdManifest());
    const created = await runPanelAction(d1, "workflow-start", { workflowId: LONGEST_ID_A });
    expect(created).toMatchObject({ created: [{ stepId: LONGEST_ID_B, cardId: "card-1", runner: "member-two" }] });
    const usedSpec = createLinkedCard.mock.calls[0]![0] as { labels: string[]; idempotencyKey: string };
    expect(usedSpec.labels[0]).toBe(workflowStepLabel(LONGEST_ID_A, LONGEST_ID_B));
    expect(usedSpec.labels[0]!.length).toBeLessThanOrEqual(40);

    // A later workflow-start call re-derives the exact same idempotencyKey to find the card again —
    // this is the round trip: the key a card was created with is the key it is found by.
    const listRun = vi
      .fn<(args: string[]) => Promise<ClawCommandResult>>()
      .mockResolvedValueOnce(boardList({ id: "card-1", labels: usedSpec.labels, metadata: { automation: { idempotencyKey: usedSpec.idempotencyKey } } }))
      .mockResolvedValue(ok("{}"));
    const { deps: d2 } = harness({ run: listRun, createLinkedCard }, longIdManifest());
    const advanced = await runPanelAction(d2, "workflow-start", { workflowId: LONGEST_ID_A });
    expect(advanced).toMatchObject({ ok: true, created: [], reused: [LONGEST_ID_B], guidance: [] });
    expect(createLinkedCard).toHaveBeenCalledTimes(1); // only from the first start
  });
});

describe("runPanelAction: card-cancel", () => {
  it("archives queued cards and refuses done cards and unmerged branches", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>()
      .mockResolvedValueOnce(boardList({ id: "c-queued", status: "todo", updatedAt: 7 }))
      .mockResolvedValueOnce(ok("{}"))
      .mockResolvedValueOnce(boardList({ id: "c-done", status: "done", updatedAt: 8 }))
      .mockResolvedValueOnce(boardList({ id: "c-branch", status: "review", updatedAt: 9 }));
    const ledger = openLedger(":memory:");
    const { deps } = harness({ run, ledger });
    try {
      expect(await runPanelAction(deps, "card-cancel", { cardId: "c-queued" })).toEqual({ ok: true, cardId: "c-queued", archived: true });
      expect(await runPanelAction(deps, "card-cancel", { cardId: "c-done" })).toEqual({ ok: false, errors: ["This card is already done."] });
      ledger.saveCardBranch({
        cardId: "c-branch", squad: "squad-alpha", project: "site", member: "member-one", title: "Review",
        repo: "/srv/site", branch: "review", base: "main", worktree: "/srv/site/review", state: "open",
        comments: [], files: [], createdAt: 1, updatedAt: 1,
      });
      expect(await runPanelAction(deps, "card-cancel", { cardId: "c-branch" })).toEqual({ ok: false, errors: ["This card has an unmerged branch. Use Discard branch to remove it and its worktree."] });
    } finally {
      ledger.close();
    }
  });

  it("archives stale-revision held gates and advanced-status cards carrying the approval label", async () => {
    const team = manifest();
    const workflow = team.workflows![0]!;
    workflow.steps[0]!.approval = { prompt: "Continue?" };
    const metadata = { automation: { idempotencyKey: workflowCardKey(team.id, workflow.id, 1, "plan") } };
    const staleCard = { id: "c-stale", status: "todo", updatedAt: 10, labels: [WORKFLOW_APPROVAL_LABEL, "clawsquads:v:" + "0".repeat(24)], metadata };
    const reviewCard = { id: "c-adv", status: "review", updatedAt: 11, labels: workflowCardLabels(workflow, "plan", true), metadata };
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>()
      .mockResolvedValueOnce(boardList(staleCard)).mockResolvedValueOnce(ok("{}"))
      .mockResolvedValueOnce(boardList(reviewCard)).mockResolvedValueOnce(ok("{}"));
    const ledger = openLedger(":memory:");
    const { deps } = harness({ run, ledger }, team);
    try {
      expect(await runPanelAction(deps, "card-cancel", { cardId: "c-stale" })).toEqual({ ok: true, cardId: "c-stale", archived: true });
      expect(await runPanelAction(deps, "card-cancel", { cardId: "c-adv" })).toEqual({ ok: true, cardId: "c-adv", archived: true });
    } finally {
      ledger.close();
    }
  });
});
