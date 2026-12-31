import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { runWorkflowStartAction } from "../../src/actions/workflow-actions.js";
import { runCardReassign, runCardReturn, runCardRetry, runCardStart, runDispatch } from "../../src/control-ui/panel/panel-actions/board-actions.js";
import { cliGitPort } from "../../src/host/git-port.js";
import { cardAssigneeGoneReason } from "../../src/host/host-sandbox.js";
import { cliWorkboardPort, gatewayWorkboardPort } from "../../src/host/host-port.js";
import { openLedger, type Ledger } from "../../src/ledger/store.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import type { ClawCommandResult, ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "../../src/runners/gateway-rpc.js";
import { runSquadDoctor } from "../../src/squad/health/squad-doctor.js";
import { createInternalBoardPort, drainInternalBoardRuns } from "../../src/workboard/adapters/index.js";
import { blockOrphanedQueuedCards, dispatchBoardWithStaleGuard, registerBoardAdvanceHook } from "../../src/workboard/advance-hook.js";
import { cardBranchActions, reviewCardBranch, type BranchReviewDeps } from "../../src/workboard/branch-review.js";
import { buildSquadCardSpec } from "../../src/workboard/card-spec.js";
import { createCardInWorktree } from "../../src/workboard/card-worktree.js";
import { registerSquadCardStatusTool } from "../../src/workboard/squad-card-tools.js";
import { squadToolContext } from "../../src/workboard/squad-tool-context.js";
import { createSquadCard } from "../../src/workboard/workboard-runner.js";
import { registerWorkflowAssignGate } from "../../src/workflow/assign-gate.js";
import { createWorkflowEngineRegistry, type WorkflowEngineAdapter } from "../../src/workflow/engine-adapter.js";
import { workflowCardKey, workflowCardLabels } from "../../src/workflow/workflow-run.js";
import { harness } from "../helpers/panel-actions-harness.js";
import { makeRepo, removeAll } from "../host/git-repo.js";

const dirs: string[] = [];
const ledgers: Ledger[] = [];

afterEach(async () => {
  await drainInternalBoardRuns();
  for (const ledger of ledgers.splice(0)) ledger.close();
  removeAll(dirs);
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function makeManifest(extra: Record<string, unknown> = {}): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "ops",
    sharedDir: "/srv/ops/shared",
    privateRoot: "/srv/ops/private",
    coordinator: { id: "lead" },
    specialists: [
      { id: "dev", domain: "code" },
      { id: "ghost", domain: "qa" },
    ],
    ephemerals: [{ id: "scout", purpose: "Survey" }],
    workflows: [
      {
        id: "ship",
        steps: [
          { id: "plan", title: "Plan", runner: "lead" },
          { id: "verify", title: "Verify", runner: "ghost", needs: ["plan"], approval: { prompt: "Approve verify?" } },
        ],
      },
      {
        id: "manual",
        steps: [
          { id: "check", title: "Check", runner: "scout" },
        ],
      },
    ],
    ...extra,
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

const configWithoutGhost = { agents: { entries: { lead: {}, dev: {} } } };

const agentOk = (text: string): ClawCommandResult => ({
  code: 0,
  stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text }] } }),
  stderr: "",
});

describe("Bug C6: cardAssigneeGoneReason and advance-hook stale/orphan guards", () => {
  it("flags deleted host agents, removed manifest members, and revoked shared members", () => {
    const squad = makeManifest({ sharedMembers: [{ id: "shared-bot", homeSquad: "other" }] });
    const homeAllowed = parseSquadManifest({
      schemaVersion: 1, id: "other", sharedDir: "/s/other/shared", privateRoot: "/s/other/private",
      coordinator: { id: "boss" }, specialists: [{ id: "shared-bot", sharedWith: ["ops"] }],
    });
    const homeRevoked = parseSquadManifest({
      schemaVersion: 1, id: "other", sharedDir: "/s/other/shared", privateRoot: "/s/other/private",
      coordinator: { id: "boss" }, specialists: [{ id: "shared-bot", sharedWith: ["someone-else"] }],
    });
    if (!homeAllowed.ok || !homeRevoked.ok) throw new Error("fixture error");

    expect(cardAssigneeGoneReason(squad, configWithoutGhost, "lead")).toBeUndefined();
    expect(cardAssigneeGoneReason(squad, configWithoutGhost, "ghost")).toMatch(/no longer configured in OpenClaw/);
    expect(cardAssigneeGoneReason(squad, configWithoutGhost, "former")).toMatch(/no longer a member/);
    expect(cardAssigneeGoneReason(squad, { agents: { entries: { lead: {}, "shared-bot": {} } } }, "shared-bot", () => homeAllowed.manifest)).toBeUndefined();
    expect(cardAssigneeGoneReason(squad, { agents: { entries: { lead: {}, "shared-bot": {} } } }, "shared-bot", () => homeRevoked.manifest)).toMatch(/no longer authorized/);
  });

  it("keeps individual dispatch restricted when a stale card forces exact starts", async () => {
    const manifest = makeManifest();
    const callGateway = vi.fn(async () => ({}));
    const port = gatewayWorkboardPort(callGateway as unknown as GatewayRpcCaller, cliWorkboardPort(async () => {
      throw new Error("Unexpected CLI fallback");
    }), { unrestrictedAgentIds: new Set(["lead"]) });
    const cards = [
      { id: "stale", status: "ready", metadata: { automation: { idempotencyKey: workflowCardKey("ops", "ship", 1, "plan") } } },
      { id: "no-policy", status: "ready", agentId: "lead" },
      { id: "restricted", status: "ready", agentId: "lead", metadata: { automation: { workspaceAccess: { unrestricted: false } } } },
    ];
    await expect(dispatchBoardWithStaleGuard({ adapterId: "openclaw", port, manifest, hostConfig: {}, cards }))
      .resolves.toMatchObject({ ok: true, value: { started: ["no-policy", "restricted"] } });
    expect(callGateway.mock.calls).toEqual([
      ["workboard.cards.start", { id: "no-policy" }, { scopes: ["operator.write", "operator.read"] }],
      ["workboard.cards.start", { id: "restricted" }, { scopes: ["operator.write", "operator.read"] }],
    ]);
  });

  it("advance-hook and runDispatch skip stale workflow cards on openclaw while starting eligible todo/backlog/ready cards with done parents", async () => {
    const squad = makeManifest();
    const boardCards = [
      {
        id: "c-stale", status: "ready", agentId: "lead", updatedAt: 5,
        labels: ["clawsquads:rev:000000000000"],
        metadata: { automation: { idempotencyKey: workflowCardKey("ops", "ship", 1, "plan") } },
      },
      { id: "c-parent-open", status: "running", agentId: "lead", updatedAt: 6, metadata: {} },
      { id: "c-waiting-child", status: "ready", agentId: "dev", updatedAt: 7, parents: ["c-parent-open"], metadata: {} },
      { id: "c-todo-ok", status: "todo", agentId: "dev", updatedAt: 8, metadata: {} },
      { id: "c-backlog-ok", status: "backlog", agentId: "lead", updatedAt: 9, metadata: {} },
      {
        id: "c-confined", status: "ready", agentId: "dev", updatedAt: 10,
        metadata: { automation: { workspaceAccess: { unrestricted: false } } },
      },
    ];
    const calls: Array<{ method: string; params: unknown }> = [];
    const callGateway = vi.fn(async (method: string, params?: unknown) => {
      calls.push({ method, params });
      if (method === "workboard.cards.list") return { cards: boardCards };
      return {};
    });
    const hostConfig = { agents: { entries: { lead: {}, dev: { sandbox: { mode: "all", backend: "openshell" } }, ghost: {} } } };
    const handlers: Record<string, (ev: unknown, ctx: unknown) => void> = {};
    const warn = vi.fn();
    registerBoardAdvanceHook(
      { on: (n: string, fn: (ev: unknown, ctx: unknown) => void) => { handlers[n] = fn; }, logger: { warn, info() {}, error() {}, debug() {} } } as unknown as OpenClawPluginApi,
      {
        listManifests: () => [squad],
        readHostConfig: () => hostConfig,
        run: vi.fn(async () => ({ code: 0, stdout: "{}", stderr: "" })),
        callGateway: callGateway as unknown as GatewayRpcCaller,
      },
    );
    handlers["agent_end"]!({ success: true }, { agentId: "lead" });
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(calls.map((c) => c.method)).toEqual(["workboard.cards.list", "workboard.cards.start", "workboard.cards.start"]);
    expect(calls.slice(1).map((c) => c.params)).toEqual([{ id: "c-todo-ok" }, { id: "c-backlog-ok" }]);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/skipped stale workflow card c-stale/));

    // Manual runDispatch uses the same stale-card guard and never calls workboard.cards.dispatchWithOptions.
    const dispatchCalls: Array<{ method: string; params: unknown }> = [];
    const dispatchGateway = vi.fn(async (method: string, params?: unknown) => {
      dispatchCalls.push({ method, params });
      if (method === "workboard.cards.list") return { cards: boardCards };
      return {};
    });
    const { deps } = harness({
      callGateway: dispatchGateway as unknown as GatewayRpcCaller,
      readHostConfig: () => hostConfig,
    }, squad);
    const res = await runDispatch(deps, squad, { confirm: true });
    expect(res).toMatchObject({ ok: true, started: 2, failures: 1 });
    expect(dispatchCalls.map((c) => c.method)).toEqual(["workboard.cards.list", "workboard.cards.start", "workboard.cards.start"]);
    expect(dispatchCalls.slice(1).map((c) => c.params)).toEqual([{ id: "c-todo-ok" }, { id: "c-backlog-ok" }]);
  });

  it("does not dispatch a child card whose done parent is archived", async () => {
    const squad = makeManifest();
    const boardCards = [
      { id: "c-stale", status: "todo", agentId: "dev", updatedAt: 1, labels: ["clawsquads:rev:deadbeef0000"], metadata: { automation: { idempotencyKey: workflowCardKey(squad.id, "ship", 1, "plan") } } },
      { id: "c-parent-archived", status: "done", agentId: "lead", updatedAt: 1, metadata: { archivedAt: 123 } },
      { id: "c-child-wait", status: "todo", agentId: "dev", updatedAt: 1, parents: ["c-parent-archived"] },
    ];
    const started: unknown[] = [];
    const dispatchGateway = vi.fn(async (method: string, params?: unknown) => {
      if (method === "workboard.cards.list") return { cards: boardCards };
      if (method === "workboard.cards.start") started.push(params);
      return {};
    });
    const { deps } = harness({ callGateway: dispatchGateway as unknown as GatewayRpcCaller, readHostConfig: () => configWithoutGhost }, squad);
    const res = await runDispatch(deps, squad, { confirm: true });
    expect(res).toMatchObject({ ok: true, started: 0 });
    expect(started).toEqual([]);
  });
});

describe("Bug C6 + C1: internal-board-store direct enforcement and non-looping quarantine", () => {
  it("refuses gone assignees and stale workflow cards in startCard and quarantines orphans in dispatch without looping", async () => {
    const dir = makeTempDir("cs-c6-internal-");
    const squad = makeManifest();
    const run = vi.fn(async () => agentOk("done"));
    const port = createInternalBoardPort({
      manifest: squad,
      stateDir: dir,
      run,
      readHostConfig: () => configWithoutGhost,
    });

    const delCard = await port.createCard({ boardId: squad.id, agentId: "ghost", title: "Deleted agent card", priority: "normal" });
    const removedCard = await port.createCard({ boardId: squad.id, agentId: "former", title: "Removed member card", priority: "normal" });
    const staleCard = await port.createCard({
      boardId: squad.id, agentId: "lead", title: "Stale workflow card", priority: "normal",
      labels: ["clawsquads:rev:deadbeef0000"],
      idempotencyKey: workflowCardKey(squad.id, "ship", 1, "plan"),
    });
    const okCard = await port.createCard({ boardId: squad.id, agentId: "dev", title: "Healthy card", priority: "normal" });
    if (!delCard.ok || !removedCard.ok || !staleCard.ok || !okCard.ok) throw new Error("createCard failed");

    // startCard directly refuses deleted agent, removed member, and stale workflow card.
    expect(await port.startCard(delCard.value.cardId)).toMatchObject({ ok: false, errors: [expect.stringMatching(/ghost.*no longer configured/)] });
    expect(await port.startCard(removedCard.value.cardId)).toMatchObject({ ok: false, errors: [expect.stringMatching(/former.*no longer a member/)] });
    expect(await port.startCard(staleCard.value.cardId)).toMatchObject({ ok: false, errors: [expect.stringMatching(/no longer matches the saved workflow/)] });

    // First dispatch blocks both orphaned cards, skips stale card, and runs healthy card.
    const first = await port.dispatch(squad.id);
    await drainInternalBoardRuns(squad.id);
    expect(first).toMatchObject({ ok: true, value: { started: [okCard.value.cardId] } });
    expect(await port.showCard(delCard.value.cardId)).toMatchObject({
      ok: true,
      value: { status: "blocked", metadata: { automation: { summary: expect.stringMatching(/ghost.*no longer configured/) } } },
    });
    expect(await port.showCard(removedCard.value.cardId)).toMatchObject({
      ok: true,
      value: { status: "blocked", metadata: { automation: { summary: expect.stringMatching(/former.*no longer a member/) } } },
    });
    expect(await port.showCard(okCard.value.cardId)).toMatchObject({ ok: true, value: { status: "done" } });

    // Second dispatch does not re-fail the quarantined orphans (only stale card stays skipped).
    const second = await port.dispatch(squad.id);
    expect(second.ok).toBe(true);
    if (second.ok) {
      const failureIds = (second.value.startFailures as Array<{ cardId: string }>).map((f) => f.cardId);
      expect(failureIds).toEqual([staleCard.value.cardId]);
    }
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("Bug C6: board-actions refusals, runCardReassign, and squad_card_status reassign", () => {
  it("refuses card-start, card-retry, and card-return on gone assignees and reroutes cleanly via runCardReassign and squad_card_status", async () => {
    const dir = makeTempDir("cs-c6-actions-");
    const squad = makeManifest();
    const run = vi.fn(async () => agentOk("ok"));
    const port = createInternalBoardPort({ manifest: squad, stateDir: dir, run, readHostConfig: () => configWithoutGhost });
    const { deps } = harness({ run, workboard: port, boardStateDir: dir, readHostConfig: () => configWithoutGhost }, squad);

    const todoCard = await port.createCard({ boardId: squad.id, agentId: "ghost", title: "Task 1", priority: "normal" });
    const reviewCard = await port.createCard({ boardId: squad.id, agentId: "former", title: "Task 2", priority: "normal" });
    if (!todoCard.ok || !reviewCard.ok) throw new Error("create failed");
    await port.moveCard({ id: reviewCard.value.cardId, status: "review" });

    expect(await runCardStart(deps, squad, { cardId: todoCard.value.cardId }))
      .toMatchObject({ ok: false, errors: [expect.stringMatching(/ghost.*no longer configured/)] });
    expect(await runCardReturn(deps, squad, { cardId: reviewCard.value.cardId, note: "Fix it" }))
      .toMatchObject({ ok: false, errors: [expect.stringMatching(/former.*no longer a member/)] });

    // runDispatch quarantines the orphaned todo card to blocked.
    const disp = await runDispatch(deps, squad, { confirm: true });
    expect(disp).toMatchObject({ ok: true, blocked: 1, started: 0 });
    expect(await port.showCard(todoCard.value.cardId)).toMatchObject({ ok: true, value: { status: "blocked" } });
    expect(await runCardRetry(deps, squad, { cardId: todoCard.value.cardId }))
      .toMatchObject({ ok: false, errors: [expect.stringMatching(/ghost.*no longer configured/)] });

    // Reassign blocked card from gone assignee to active member -> moves blocked -> todo + appends audit comment.
    const reassigned = await runCardReassign(deps, squad, { cardId: todoCard.value.cardId, member: "dev", note: "Taking over" });
    expect(reassigned).toEqual({ ok: true, cardId: todoCard.value.cardId, previousAgentId: "ghost", agentId: "dev", status: "todo" });
    const updated = await port.showCard(todoCard.value.cardId);
    expect(updated).toMatchObject({ ok: true, value: { agentId: "dev", status: "todo" } });
    const comments = (updated.ok ? (updated.value.metadata as { comments?: Array<{ body: string }> })?.comments : []) ?? [];
    expect(comments.at(-1)?.body).toContain("Reassigned from ghost to dev (moved blocked -> todo): Taking over");

    // Refuses reassigning to a gone target or a completed card.
    expect(await runCardReassign(deps, squad, { cardId: todoCard.value.cardId, member: "ghost" }))
      .toMatchObject({ ok: false, errors: [expect.stringMatching(/ghost.*no longer configured/)] });
    await port.moveCard({ id: todoCard.value.cardId, status: "done" });
    expect(await runCardReassign(deps, squad, { cardId: todoCard.value.cardId, member: "lead" }))
      .toMatchObject({ ok: false, errors: [expect.stringMatching(/completed card/)] });

    // External Workboard host rejecting patch.agentId returns a clear error without corrupting state.
    const rejectingPort = {
      ...port,
      updateCard: async () => ({ ok: false as const, kind: "refused" as const, errors: ["unknown patch field: agentId"] }),
    };
    const { deps: extDeps } = harness({ run, workboard: rejectingPort, readHostConfig: () => configWithoutGhost }, squad);
    expect(await runCardReassign(extDeps, squad, { cardId: reviewCard.value.cardId, member: "dev" }))
      .toMatchObject({ ok: false, errors: [expect.stringMatching(/Could not reassign.*unknown patch field: agentId/)] });
    expect(await port.showCard(reviewCard.value.cardId)).toMatchObject({ ok: true, value: { agentId: "former", status: "review" } });

    // Serializes with active branch review/merge/discard actions.
    let releaseLock!: () => void;
    const locked = cardBranchActions.runExclusive(reviewCard.value.cardId, () => new Promise<void>((resolve) => { releaseLock = resolve; }));
    expect(await runCardReassign(deps, squad, { cardId: reviewCard.value.cardId, member: "dev" }))
      .toMatchObject({ ok: false, errors: [expect.stringMatching(/review action in progress/)] });
    releaseLock();
    await locked;

    // squad_card_status action="reassign" routes through deps.decideCard (runBoardWrite).
    const registered = new Map<string, (ctx: Record<string, unknown>) => { execute: (id: string, p: Record<string, unknown>) => Promise<unknown> }>();
    const api = {
      registerTool(factory: unknown, opts?: { name?: string }) {
        registered.set(opts!.name!, factory as (ctx: Record<string, unknown>) => { execute: (id: string, p: Record<string, unknown>) => Promise<unknown> });
      },
    } as unknown as OpenClawPluginApi;
    const decideCard = vi.fn(async (manifestArg, decision, authorize) => {
      if (!await authorize()) return { ok: false as const, errors: ["unauthorized"] };
      return runCardReassign(deps, manifestArg, {
        cardId: decision.cardId,
        expectedUpdatedAt: decision.updatedAt,
        ...(decision.action === "card-reassign" ? { member: decision.member } : {}),
      });
    });
    registerSquadCardStatusTool(api, squadToolContext({
      squadForMember: (m) => (["lead", "dev", "ghost"].includes(m) ? squad : null),
      squadIds: () => [squad.id],
      readHostConfig: () => configWithoutGhost,
      run,
      workboard: port,
      canDecideCard: async () => true,
      decideCard,
    }));
    const tool = registered.get("squad_card_status")!({
      agentId: "lead",
      sessionId: "s1",
      sessionKey: "agent:lead:main",
      senderIsOwner: true,
      inputProvenance: { kind: "external_user" },
    });
    const res = await tool.execute("t1", { cardId: reviewCard.value.cardId, action: "reassign", member: "dev" }) as { content: Array<{ text: string }> };
    expect(decideCard).toHaveBeenCalledWith(squad, expect.objectContaining({
      cardId: reviewCard.value.cardId,
      action: "card-reassign",
      member: "dev",
    }), expect.any(Function));
    expect(res.content[0]?.text).toContain(`Reassigned card ${reviewCard.value.cardId} to dev`);
    expect(await port.showCard(reviewCard.value.cardId)).toMatchObject({ ok: true, value: { agentId: "dev", status: "review" } });
  });
});

describe("Bug C6: branch-review, assign-gate, workflow-actions, and board-sync", () => {
  it("branch-review refuses returning to a gone assignee without mutating ledger branch state or recording sent-back", async () => {
    const repo = makeRepo(dirs);
    const ledgerDir = makeTempDir("cs-c6-br-");
    const ledger = openLedger(path.join(ledgerDir, "ledger.sqlite"));
    ledgers.push(ledger);
    const squad = makeManifest({ projects: [{ id: "web", path: repo, isolate: "worktree" }] });
    const card: Record<string, unknown> = { id: "card-1", status: "review", agentId: "ghost", updatedAt: 10, metadata: { comments: [] } };
    const calls: string[] = [];
    const run: ClawCommandRunner = async (args) => {
      const ok = (body: unknown) => ({ code: 0, stdout: JSON.stringify(body), stderr: "" });
      if (args[0] === "workboard" && args[1] === "list") return ok({ cards: [card] });
      if (args[0] === "infer") {
        return ok({
          ok: true, provider: "anthropic", model: "claude-opus-5",
          outputs: [{ text: JSON.stringify({ verdict: "changes", priority: "P2", summary: "Needs fix.", comments: [{ file: "app/notes.txt", line: 1, body: "Fix." }] }) }],
        });
      }
      if (args[0] === "gateway" && args[1] === "call") {
        calls.push(args[2] ?? "");
        if (args[2] === "workboard.cards.create") return ok({ card: { id: "card-1" } });
        return ok({});
      }
      return { code: 1, stdout: "", stderr: "unexpected" };
    };
    const built = buildSquadCardSpec({ manifest: squad, member: "ghost", task: "Edit note", workspace: { kind: "dir", path: repo } });
    if (!built.ok) throw new Error(built.errors.join("; "));
    await createCardInWorktree({ run, create: createSquadCard, git: cliGitPort(), ledger }, squad, built.spec);
    calls.length = 0;
    const initialRow = ledger.listCardBranches({ cardId: "card-1" })[0]!;
    await fsp.writeFile(path.join(initialRow.worktree, "app", "notes.txt"), "updated\n");

    const deps: BranchReviewDeps = {
      run,
      git: cliGitPort(),
      ledger,
      readHostConfig: () => configWithoutGhost,
      loadCatalog: async () => [{ key: "anthropic/claude-opus-5", name: "Opus", available: true, local: false, configured: true, isDefault: false }],
      now: () => 200,
    };
    const result = await reviewCardBranch(deps, squad, initialRow, card);
    expect(result).toMatchObject({ ok: false, errors: [expect.stringMatching(/ghost.*no longer configured/)] });
    expect(calls).not.toContain("workboard.cards.update");
    const afterRow = ledger.listCardBranches({ cardId: "card-1" })[0]!;
    expect(afterRow.state).toBe("open");
    expect(afterRow.rounds).toBe(initialRow.rounds);
    expect(afterRow.reviewedHead).toBe(initialRow.reviewedHead);
    expect(afterRow.error).toMatch(/ghost.*no longer configured/);
    expect(ledger.listReviewOutcomes({ squad: squad.id })).toEqual([]);
  });

  it("assign-gate blocks deleted agent before returning requireApproval", async () => {
    const dir = makeTempDir("cs-c6-gate-");
    const ledger = openLedger(path.join(dir, "ledger.sqlite"));
    ledgers.push(ledger);
    const squad = makeManifest();
    const cards = [{
      id: "c1", status: "done",
      labels: workflowCardLabels(squad.workflows![0]!, "plan", false),
      metadata: { automation: { idempotencyKey: workflowCardKey(squad.id, "ship", 1, "plan") } },
    }];
    const run = vi.fn(async () => ({ code: 0, stdout: JSON.stringify({ cards }), stderr: "" }));
    let handler: ((ev: { toolName: string; params: Record<string, unknown> }, ctx: { agentId?: string }) => Promise<unknown>) | undefined;
    registerWorkflowAssignGate(
      { on: (n: string, fn: typeof handler) => { if (n === "before_tool_call") handler = fn; } } as unknown as OpenClawPluginApi,
      {
        squadForMember: (m) => (["lead", "dev", "ghost"].includes(m) ? squad : undefined),
        readHostConfig: () => configWithoutGhost,
        run,
        ledger,
      },
    );
    const decision = await handler!(
      { toolName: "squad_assign", params: { member: "ghost", task: "Verify", workflow: "ship", step: "verify" } },
      { agentId: "lead" },
    );
    expect(decision).toEqual({
      block: true,
      blockReason: expect.stringMatching(/ghost.*no longer configured in OpenClaw/),
    });
    expect(run).not.toHaveBeenCalled();
  });

  it("workflow-actions passes manifest.ephemerals into deletedWorkflowRunnerReason for external engines", async () => {
    const squad = makeManifest();
    const externalAdapter: WorkflowEngineAdapter = {
      id: "custom-ext",
      label: "Custom external",
      description: "Test adapter",
      capabilities: { dag: true, approvals: false, resume: false, exportSpec: false, localOnly: false },
      run: vi.fn(async () => ({ ok: true as const, status: "ok" as const })),
    };
    const workflowEngines = createWorkflowEngineRegistry([externalAdapter]);
    const { deps } = harness({
      workflowEngines,
      readHostConfig: () => configWithoutGhost,
    }, squad);

    const res = await runWorkflowStartAction(deps, squad, { workflowId: "manual", engine: "custom-ext" });
    expect(res).toMatchObject({ ok: true, workflowId: "manual" });
    expect(externalAdapter.run).toHaveBeenCalledTimes(1);
  });

  it("board-sync warns when a live card's assignee is missing from hostConfig or hostAgents", () => {
    const squad = makeManifest();
    const fromConfig = runSquadDoctor(squad, {
      hostConfig: configWithoutGhost,
      board: { exists: true, name: squad.id, cardAssignees: ["lead", "ghost"] },
    });
    expect(fromConfig.findings).toContainEqual(expect.objectContaining({
      code: "board-sync",
      message: expect.stringContaining('"ghost"'),
    }));

    const fromRoster = runSquadDoctor(squad, {
      hostAgents: [{ id: "lead" }, { id: "dev" }],
      board: { exists: true, name: squad.id, cardAssignees: ["lead", "ghost"] },
    });
    expect(fromRoster.findings).toContainEqual(expect.objectContaining({
      code: "board-sync",
      message: expect.stringContaining('"ghost"'),
    }));
  });
});

describe("Bug C6: blockOrphanedQueuedCards preserves healthy, held, archived, and direct cards", () => {
  it("only blocks non-archived, non-held, non-direct queued cards whose assignee is gone", async () => {
    const squad = makeManifest();
    const updates: Array<{ id: string; patch: Record<string, unknown> }> = [];
    const port = {
      listCards: async () => ({
        ok: true as const,
        value: [
          { id: "q-gone", status: "todo", agentId: "ghost", updatedAt: 1 },
          { id: "q-ok", status: "ready", agentId: "dev", updatedAt: 2 },
          { id: "q-held", status: "todo", agentId: "ghost", labels: ["clawsquads:awaiting-approval"], updatedAt: 3 },
          { id: "q-archived", status: "backlog", agentId: "ghost", metadata: { archivedAt: 10 }, updatedAt: 4 },
          { id: "q-direct", status: "todo", agentId: "ghost", metadata: { automation: { idempotencyKey: workflowCardKey("ops", "ship", 1, "plan", "direct") } }, updatedAt: 5 },
        ],
      }),
      updateCard: async (u: { id: string; patch: Record<string, unknown> }) => {
        updates.push(u);
        return { ok: true as const, value: undefined };
      },
    };
    const res = await blockOrphanedQueuedCards(port, squad, configWithoutGhost);
    expect(res.errors).toEqual([]);
    expect(res.blocked.map((b) => b.cardId)).toEqual(["q-gone"]);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ id: "q-gone", patch: { status: "blocked" } });
  });
});
