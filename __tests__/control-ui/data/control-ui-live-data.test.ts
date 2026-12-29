import { describe, expect, it } from "vitest";
import type { ClawCommandResult } from "../../../src/runners/claws-add-runner.js";
import { buildLiveData, cardActivity, liveCardRecord, type GatewayRoster, type LiveData } from "../../../src/control-ui/data/live-data.js";
import { cliWorkboardPort, gatewayWorkboardPort, runStartedAt } from "../../../src/host/host-port.js";
import { createLedgerSampler } from "../../../src/ledger/sampler.js";
import type { Ledger, LedgerRun } from "../../../src/ledger/store.js";
import { approvalKey, workflowRevision, WORKFLOW_APPROVAL_LABEL } from "../../../src/workflow/workflow-run.js";
import { testLedger, manifest, ok, workspaces, runner } from "../../helpers/live-data-fixtures.js";

/** The ledger deps register.ts builds once per process: the store plus a sampler over the same runner. */
function ledgerDeps(store: Ledger, run: (args: string[]) => Promise<ClawCommandResult>, now: () => number = () => 1) {
  return { store, sampler: createLedgerSampler({ run, store, now, readFile: async () => "" }) };
}

describe("buildLiveData: member budgets", () => {
  it("carries each budgeted member's use in its period and whether new cards are paused", async () => {
    const r = runner({ "agents list": async () => ok({ agents: [] }), "workboard list": async () => ok({ cards: [] }) });
    const store = testLedger();
    store.recordAgentRun({ runId: "run-1", member: "atlas", startedAt: 1, endedAt: 99, success: true, inputTokens: 60, outputTokens: 40, tokens: 100, calls: 1 });
    const budgeted = manifest();
    budgeted.coordinator.budget = { tokens: 100, period: "week" };
    const live = await buildLiveData(budgeted, workspaces, { run: r.run, now: () => 1234, ledger: ledgerDeps(store, r.run, () => 1234) });
    expect(live.usage).toMatchObject({ ok: true, data: { atlas: { budget: { tokens: 100, period: "week", used: 100, paused: true } } } });
    expect((live.usage as { data: Record<string, { budget?: unknown }> }).data.vale!.budget).toBeUndefined();
  });
});

describe("buildLiveData: squad budget", () => {
  it("scopes usage and the last model to this squad while enforcing the member's total budget", async () => {
    const squad = manifest();
    squad.budget = { tokens: 100, period: "day" };
    squad.coordinator.budget = { tokens: 100, period: "day" };
    const store = testLedger();
    const run = { member: "atlas", startedAt: 1, success: true, inputTokens: 40, outputTokens: 10, tokens: 50, calls: 1 };
    store.recordAgentRun({ ...run, runId: "mine", squadId: squad.id, endedAt: 50, model: "own" });
    store.recordAgentRun({ ...run, runId: "shared", squadId: "other", endedAt: 75, model: "borrowed" });
    store.recordAgentRun({ ...run, runId: "unattributed", endedAt: 100, model: "unattributed" });
    const r = runner({ "agents list": ok({ agents: [] }), "workboard list": ok({ cards: [] }) });
    const live = await buildLiveData(squad, workspaces, { run: r.run, now: () => 1234, ledger: ledgerDeps(store, r.run) });
    expect(live.squadBudget).toMatchObject({ used: 50, paused: false });
    expect(live.usage).toMatchObject({ ok: true, data: {
      atlas: { tokens30d: 50, model: "own", lastActivityAt: 50, budget: { used: 150, paused: true } },
    } });
  });

  const budgetOf = async (budget: { tokens: number; period: "day" | "week" | "month"; warnAt?: number } | undefined) => {
    const r = runner({ "agents list": async () => ok({ agents: [] }), "workboard list": async () => ok({ cards: [] }) });
    const store = testLedger();
    const squad = manifest();
    store.recordAgentRun({ runId: "run-1", squadId: squad.id, member: "atlas", startedAt: 1, endedAt: 99, success: true, inputTokens: 60, outputTokens: 40, tokens: 100, calls: 1 });
    store.recordAgentRun({ runId: "run-2", squadId: squad.id, member: "vale", startedAt: 1, endedAt: 99, success: true, inputTokens: 30, outputTokens: 20, tokens: 50, calls: 1 });
    store.recordAgentRun({ runId: "run-3", squadId: squad.id, member: "stranger", startedAt: 1, endedAt: 99, success: true, inputTokens: 900, outputTokens: 0, tokens: 900, calls: 1 });
    if (budget) squad.budget = budget;
    return (await buildLiveData(squad, workspaces, { run: r.run, now: () => 1234, ledger: ledgerDeps(store, r.run, () => 1234) })).squadBudget;
  };

  it("carries the squad's use in its period, the warning once the mark is reached and the pause at the limit", async () => {
    expect(await budgetOf({ tokens: 1000, period: "month", warnAt: 80 })).toEqual({ tokens: 1000, period: "month", used: 150, warnAt: 80, warning: false, paused: false });
    expect(await budgetOf({ tokens: 180, period: "week", warnAt: 80 })).toEqual({ tokens: 180, period: "week", used: 150, warnAt: 80, warning: true, paused: false });
    expect(await budgetOf({ tokens: 150, period: "day", warnAt: 80 })).toEqual({ tokens: 150, period: "day", used: 150, warnAt: 80, warning: false, paused: true });
    expect(await budgetOf({ tokens: 160, period: "day" })).toEqual({ tokens: 160, period: "day", used: 150, warning: false, paused: false });
    expect(await budgetOf(undefined)).toBeUndefined();
  });
});

describe("buildLiveData", () => {
  it("maps roster, cards and usage per member and runs the sources in parallel", async () => {
    const order: string[] = [];
    const r = runner({
      "agents list": async () => { order.push("agents"); return ok({ agents: [{ id: "atlas", workspace: "/s/private/atlas", model: "m1" }] }); },
      "workboard list": async () => { order.push("cards"); return ok({ cards: [
        { id: "c1", title: "T", status: "ready", priority: "normal", agentId: "vale", updatedAt: 20, events: [{ kind: "created", at: 10 }], metadata: { diagnostics: [{ kind: "stranded_ready" }] } },
        { id: "c2", title: "D", status: "done", priority: "high", agentId: "vale", updatedAt: 5, events: [] },
      ] }); },
    });
    const store = testLedger();
    store.recordAgentRun({ runId: "run-1", squadId: manifest().id, member: "atlas", model: "m1", startedAt: 1, endedAt: 99, success: true, inputTokens: 60, outputTokens: 40, tokens: 100, calls: 2 });
    const live = await buildLiveData(manifest(), workspaces, { run: r.run, now: () => 1234, ledger: ledgerDeps(store, r.run, () => 1234) });
    expect(live.at).toBe(1234);
    expect(live.gateway).toMatchObject({ ok: true, data: { atlas: { known: true, workspaceMatches: true, model: "m1", workspace: "/s/private/atlas" }, vale: { known: false, workspaceMatches: false } } });
    expect(live.cards).toMatchObject({ ok: true, data: { boardId: "delivery-team", byMember: {
      vale: { counts: { ready: 1, done: 1 }, current: { id: "c1", stranded: true }, stranded: 1, lastEventAt: 20 },
      atlas: { counts: {}, stranded: 0 },
    } } });
    expect(live.usage).toMatchObject({ ok: true, data: {
      atlas: { tokens30d: 100, cost30d: null, missingCostEntries: 1, lastActivityAt: 99, model: "m1", source: "ledger" },
      vale: { tokens30d: 0, cost30d: null, missingCostEntries: 0, source: "ledger" },
    } });
    expect(new Set(order)).toEqual(new Set(["agents", "cards"])); // gateway/cards ran in parallel; usage reads the ledger, no CLI spawn
  });

  it("reads the real `agents list --json` shape: a top-level array behind a [plugins] log line", async () => {
    const r = runner({
      "agents list": { code: 0, stdout: `[plugins] loaded\n[\n  { "id": "atlas", "workspace": "/s/private/atlas" },\n  { "id": "main" }\n]\n`, stderr: "" },
      "workboard list": ok({ cards: [] }),
      "gateway call": ok({ sessions: [] }),
    });
    const live = await buildLiveData(manifest(), workspaces, { run: r.run });
    expect(live.gateway).toMatchObject({ ok: true, data: { atlas: { known: true, workspaceMatches: true }, vale: { known: false } } });
  });

  it("keeps a `finished` list of done/review/blocked cards with a session key, newest first, bounded to 200", async () => {
    const r = runner({
      "agents list": ok({ agents: [] }),
      "workboard list": ok({
        cards: [
          { id: "c-ready", status: "ready", agentId: "vale", sessionKey: "s-ready", updatedAt: 1 },
          { id: "c-running", status: "running", agentId: "vale", sessionKey: "s-running", updatedAt: 2 },
          { id: "c-no-session", status: "done", agentId: "vale", updatedAt: 3 },
          { id: "c-blocked", status: "blocked", agentId: "atlas", sessionKey: "s-blocked", updatedAt: 30, startedAt: 10, completedAt: 20, execution: { model: "m1" } },
          { id: "c-review", status: "review", agentId: "vale", sessionKey: "s-review", runId: "run-1", updatedAt: 40, execution: { sessionKey: "old", runId: "old" } },
          { id: "c-nested", status: "done", agentId: "vale", updatedAt: 50, execution: { sessionKey: "s-nested", runId: "run-2" } },
        ],
      }),
      "gateway call": ok({ sessions: [] }),
    });
    const live = await buildLiveData(manifest(), workspaces, { run: r.run });
    expect(live.cards).toMatchObject({
      ok: true,
      data: {
        finished: [
          { id: "c-nested", agentId: "vale", status: "done", sessionKey: "s-nested", runId: "run-2" },
          { id: "c-review", agentId: "vale", status: "review", sessionKey: "s-review", runId: "run-1" },
          { id: "c-blocked", agentId: "atlas", status: "blocked", sessionKey: "s-blocked", startedAt: 10, completedAt: 20, model: "m1" },
        ],
        list: expect.arrayContaining([
          expect.objectContaining({ id: "c-blocked", completedAt: 20 }),
          expect.objectContaining({ id: "c-nested", sessionKey: "s-nested" }),
          expect.objectContaining({ id: "c-review", sessionKey: "s-review" }),
        ]),
      },
    });
  });

  it("carries the board's live cards for the kanban: newest first, archived left out, any assignee, capped at 200", async () => {
    const many = Array.from({ length: 205 }, (_, i) => ({ id: "bulk-" + i, title: "t" + i, status: "done", agentId: "vale", updatedAt: 1000 + i }));
    const r = runner({
      "agents list": ok({ agents: [] }),
      "workboard list": ok({
        cards: [
          { id: "c-new", title: "Newest", status: "running", priority: "high", agentId: "vale", sessionKey: "agent:vale:card", updatedAt: 5000 },
          { id: "c-guest", title: "Someone else's", status: "ready", agentId: "outsider", updatedAt: 4000 },
          { id: "c-gone", title: "Archived", status: "done", agentId: "vale", updatedAt: 6000, metadata: { archivedAt: 6001 } },
          ...many,
        ],
      }),
      "gateway call": ok({ sessions: [] }),
    });
    const live = await buildLiveData(manifest(), workspaces, { run: r.run });
    if (!live.cards.ok) throw new Error(live.cards.reason);
    const list = live.cards.data.list;
    expect(list).toHaveLength(200);
    expect(list[0]).toEqual({ id: "c-new", title: "Newest", status: "running", priority: "high", agentId: "vale", updatedAt: 5000, sessionKey: "agent:vale:card", stranded: false });
    expect(list[1]).toMatchObject({ id: "c-guest", agentId: "outsider" });
    expect(list.some((c) => c.id === "c-gone")).toBe(false);
  });

  it("carries a card's startedAt onto the board list so a running card's age counts from its start", async () => {
    const r = runner({
      "agents list": ok({ agents: [] }),
      "workboard list": ok({ cards: [{ id: "c-run", title: "Running", status: "running", agentId: "vale", createdAt: 1000, startedAt: 90_000, updatedAt: 95_000 }, { id: "c-wait", title: "Waiting", status: "todo", agentId: "vale", createdAt: 2000, updatedAt: 2000 }] }),
      "gateway call": ok({ sessions: [] }),
    });
    const live = await buildLiveData(manifest(), workspaces, { run: r.run });
    if (!live.cards.ok) throw new Error(live.cards.reason);
    const byId = Object.fromEntries(live.cards.data.list.map((c) => [c.id, c]));
    expect(byId["c-run"]).toMatchObject({ createdAt: 1000, startedAt: 90_000 });
    expect(byId["c-wait"]).not.toHaveProperty("startedAt");
  });

  it("carries a card's parents from the parent links Workboard records in its metadata", async () => {
    const r = runner({
      "agents list": ok({ agents: [] }),
      "workboard list": ok({
        cards: [
          { id: "boss", title: "Boss", status: "todo", agentId: "vale", updatedAt: 3, metadata: { links: [{ type: "child", targetCardId: "kid" }] } },
          { id: "kid", title: "Kid", status: "todo", agentId: "vale", updatedAt: 2, metadata: { links: [{ type: "parent", targetCardId: "boss" }] } },
        ],
      }),
      "gateway call": ok({ sessions: [] }),
    });
    const live = await buildLiveData(manifest(), workspaces, { run: r.run });
    if (!live.cards.ok) throw new Error(live.cards.reason);
    expect(live.cards.data.list.find((c) => c.id === "kid")).toMatchObject({ parents: ["boss"] });
    expect(live.cards.data.list.find((c) => c.id === "boss")).not.toHaveProperty("parents");
  });

  it("carries a dir card's workspace path as workspacePath, and nothing for a scratch card", async () => {
    const r = runner({
      "agents list": ok({ agents: [] }),
      "workboard list": ok({
        cards: [
          { id: "c-proj", title: "In the project", status: "ready", agentId: "vale", updatedAt: 2, metadata: { automation: { workspace: { kind: "dir", path: "/repos/app" } } } },
          { id: "c-scratch", title: "Scratch", status: "ready", agentId: "vale", updatedAt: 1, metadata: { automation: { workspace: { kind: "scratch" } } } },
        ],
      }),
      "gateway call": ok({ sessions: [] }),
    });
    const live = await buildLiveData(manifest(), workspaces, { run: r.run });
    if (!live.cards.ok) throw new Error(live.cards.reason);
    expect(live.cards.data.list.find((c) => c.id === "c-proj")).toMatchObject({ workspacePath: "/repos/app" });
    expect(live.cards.data.list.find((c) => c.id === "c-scratch")).not.toHaveProperty("workspacePath");
  });

  it("bounds `finished` to the 200 most recently updated cards", async () => {
    const cards = Array.from({ length: 205 }, (_, i) => ({
      id: `c${i}`, status: "done", agentId: "vale", sessionKey: `s${i}`, updatedAt: i,
    }));
    const r = runner({
      "agents list": ok({ agents: [] }),
      "workboard list": ok({ cards }),
      "gateway call": ok({ sessions: [] }),
    });
    const live = await buildLiveData(manifest(), workspaces, { run: r.run });
    const finished = (live.cards as { ok: true; data: { finished: Array<{ id: string }> } }).data.finished;
    expect(finished).toHaveLength(200);
    expect(finished[0]!.id).toBe("c204");
    expect(finished.at(-1)!.id).toBe("c5");
  });

  it("degrades one failing source without touching the others", async () => {
    const r = runner({
      "agents list": ok({ agents: [] }),
      "workboard list": { code: 1, stdout: "", stderr: JSON.stringify({ error: { message: "workboard is disabled by default" } }) },
    });
    const live = await buildLiveData(manifest(), workspaces, { run: r.run, ledger: ledgerDeps(testLedger(), r.run) });
    expect(live.cards).toMatchObject({ ok: false, reason: "workboard is disabled by default" });
    expect(live.promotions).toBeUndefined();
    expect(live.gateway.ok).toBe(true);
    expect(live.usage.ok).toBe(true);
  });

  it("reports usage as unavailable (never a CLI spawn) when no ledger deps are given", async () => {
    const r = runner({ "agents list": ok({ agents: [] }), "workboard list": ok({ cards: [] }) });
    const live = await buildLiveData(manifest(), workspaces, { run: r.run });
    expect(live.usage).toMatchObject({ ok: false, reason: "ledger unavailable" });
    expect(r.calls.some((c) => c[0] === "gateway")).toBe(false);
  });

  it("times out a hung source", async () => {
    const r = runner({
      "agents list": () => new Promise(() => {}),
      "workboard list": ok({ cards: [] }),
      "gateway call": ok({ sessions: [] }),
    });
    const live = await buildLiveData(manifest(), workspaces, { run: r.run, timeoutMs: 20 });
    expect(live.gateway).toMatchObject({ ok: false, reason: "timed out after 20ms" });
  });

  it("parses roster identity fields, tolerating missing ones", async () => {
    const r = runner({
      "agents list": ok({ agents: [
        { id: "atlas", workspace: "/s/private/atlas", identityName: "Atlas", identityEmoji: "🦾", identityAvatarUrl: "/avatar/atlas?v=1" },
        { id: "vale", workspace: "/s/private/vale" },
      ] }),
      "workboard list": ok({ cards: [] }),
      "gateway call": ok({ sessions: [] }),
    });
    const live = await buildLiveData(manifest(), workspaces, { run: r.run });
    expect(live.gateway).toMatchObject({ ok: true, data: {
      atlas: { known: true, identity: { name: "Atlas", emoji: "🦾", avatarUrl: "/avatar/atlas?v=1" } },
      vale: { known: true },
    } });
    const data = (live.gateway as { ok: true; data: GatewayRoster }).data;
    expect(data.vale.identity).toBeUndefined();
  });

  it("carries each known agent's own workspace path, for the SQUAD/MEMBERS cards' workspace basename", async () => {
    const r = runner({
      "agents list": ok({ agents: [{ id: "atlas", workspace: "/s/private/atlas", model: "m1" }] }),
      "workboard list": ok({ cards: [] }),
      "gateway call": ok({ sessions: [] }),
    });
    const live = await buildLiveData(manifest(), workspaces, { run: r.run });
    const data = (live.gateway as { ok: true; data: GatewayRoster }).data;
    expect(data.atlas.workspace).toBe("/s/private/atlas");
    expect(data.vale.workspace).toBeUndefined();
  });

  it("ignores identity fields of the wrong type instead of throwing", async () => {
    const r = runner({
      "agents list": ok({ agents: [{ id: "atlas", workspace: "/s/private/atlas", identityName: 42, identityEmoji: null, identityAvatarUrl: [] }] }),
      "workboard list": ok({ cards: [] }),
      "gateway call": ok({ sessions: [] }),
    });
    const live = await buildLiveData(manifest(), workspaces, { run: r.run });
    expect(live.gateway).toMatchObject({ ok: true, data: { atlas: { known: true } } });
    const data = (live.gateway as { ok: true; data: GatewayRoster }).data;
    expect(data.atlas.identity).toBeUndefined();
  });

  it("reports unparseable output as a reason", async () => {
    const r = runner({ "agents list": { code: 0, stdout: "not json", stderr: "" }, "workboard list": ok({ cards: [] }), "gateway call": ok({ sessions: [] }) });
    const live = await buildLiveData(manifest(), workspaces, { run: r.run });
    expect(live.gateway).toMatchObject({ ok: false, reason: "agents list returned no JSON" });
  });

  it("omits `ledger` entirely when no ledger deps are given", async () => {
    const r = runner({ "agents list": ok({ agents: [] }), "workboard list": ok({ cards: [] }), "gateway call": ok({ sessions: [] }) });
    const live = await buildLiveData(manifest(), workspaces, { run: r.run });
    expect(live.ledger).toBeUndefined();
    expect("ledger" in live).toBe(false);
    expect(live.promotions).toBeUndefined();
  });

  it("has no `runs` key without hostConfig and probeImage, and carries each member's readiness with them", async () => {
    const r = runner({ "agents list": ok({ agents: [] }), "workboard list": ok({ cards: [] }), "gateway call": ok({ sessions: [] }) });
    const hostConfig = { agents: { defaults: { sandbox: { mode: "all", docker: { image: "img:1" } } } } };
    const probed: string[] = [];
    const probeImage = async (image: string) => { probed.push(image); return false; };
    const bare = await buildLiveData(manifest(), workspaces, { run: r.run });
    const onlyOne = await buildLiveData(manifest(), workspaces, { run: r.run, hostConfig: () => hostConfig });
    expect("runs" in bare).toBe(false);
    expect("runs" in onlyOne).toBe(false);
    const live = await buildLiveData(manifest(), workspaces, { run: r.run, hostConfig: () => hostConfig, probeImage });
    expect(live.runs).toMatchObject({ ok: true, data: {
      atlas: { sandboxed: true, backend: "docker", image: "img:1", imagePresent: false },
      vale: { sandboxed: true, backend: "docker", image: "img:1", imagePresent: false },
    } });
    expect(probed).toEqual(["img:1"]);
  });

  it("carries the OpenShell state for members whose backend is openshell", async () => {
    const r = runner({ "agents list": ok({ agents: [] }), "workboard list": ok({ cards: [] }), "gateway call": ok({ sessions: [] }) });
    const hostConfig = { agents: { defaults: { sandbox: { mode: "all", backend: "openshell" } } } };
    const live = await buildLiveData(manifest(), workspaces, { run: r.run, hostConfig: () => hostConfig, probeImage: async () => true, probeOpenShell: async () => "unreachable" });
    expect(live.runs).toMatchObject({ ok: true, data: {
      atlas: { sandboxed: true, backend: "openshell", openshell: { enabled: false, state: "unreachable", binds: 0 } },
    } });
  });

  it("shows backing denials under the profile role and drops them when its backing is removed", async () => {
    const squad = manifest();
    squad.ephemerals[0]!.isolation = "backing";
    squad.ephemerals[0]!.tools = { allow: ["exec"] };
    const agent = "delivery-team-eph-scout";
    const hostConfig = { agents: { entries: { [agent]: { sandbox: { mode: "all", backend: "openshell" } } } } };
    const r = runner({ "agents list": ok({ agents: [] }), "workboard list": ok({ cards: [] }) });
    const seen: string[][] = [];
    const read = () => buildLiveData(squad, workspaces, {
      run: r.run, hostConfig: () => hostConfig, probeImage: async () => true, readGuard,
    });
    async function readGuard(ids: string[]) {
      seen.push(ids);
      return { sandboxes: 1, events: [{ at: 1000, member: agent, sandbox: "sb-scout", host: "api.example.com",
        binary: "/usr/bin/curl", port: 443, reason: "transparent_tcp_policy_denied" }] };
    }
    const live = await read();
    expect(live.guard).toMatchObject({ ok: true, data: { events: [{ member: "scout", sandbox: "sb-scout" }] } });
    expect(seen).toEqual([["atlas", "vale", agent]]);
    delete squad.ephemerals[0]!.tools;
    expect((await read()).guard).toBeUndefined();
  });

  it("a failing probe degrades only the `runs` source", async () => {
    const r = runner({ "agents list": ok({ agents: [] }), "workboard list": ok({ cards: [] }), "gateway call": ok({ sessions: [] }) });
    const live = await buildLiveData(manifest(), workspaces, { run: r.run, hostConfig: () => ({ agents: { defaults: { sandbox: { mode: "all", docker: { image: "img:1" } } } } }), probeImage: async () => { throw new Error("boom"); } });
    expect(live.runs).toMatchObject({ ok: false, reason: "boom" });
    expect(live.cards.ok).toBe(true);
  });

  it("samples the `finished` cards into the ledger once `cards` resolves, from agent_runs, never `sessions.usage`", async () => {
    const r = runner({
      "agents list": ok({ agents: [] }),
      "workboard list": ok({ cards: [{ id: "c1", status: "review", agentId: "vale", sessionKey: "sess-1", updatedAt: 1 }] }),
    });
    const store = testLedger();
    store.recordAgentRun({ runId: "run-1", member: "vale", sessionKey: "sess-1", startedAt: 1, endedAt: 2, success: true, inputTokens: 20, outputTokens: 22, tokens: 42, calls: 1 });
    const deps = ledgerDeps(store, r.run);
    const live = await buildLiveData(manifest(), workspaces, { run: r.run, ledger: deps });
    expect(live.ledger).toMatchObject({ ok: true, data: { runs: 1, sampledNow: 1, errors: [] } });
    expect(store.getRun("c1")).toMatchObject({ status: "completed", tokens: 42, missingCost: true, cost: null });
    // The first poll of a process also stamps, once; a member whose skills cannot be listed stamps with none.
    const data = (live.ledger as { ok: true; data: { autoStamp?: string } }).data;
    expect(data.autoStamp).toBe("stamped 2 member(s)");
    const again = await buildLiveData(manifest(), workspaces, { run: r.run, ledger: deps });
    expect((again.ledger as { ok: true; data: { autoStamp?: string } }).data.autoStamp).toBeUndefined();
    expect(r.calls.some((c) => c[0] === "gateway" && c[2] === "sessions.usage")).toBe(false);
  });

  it("stamps every member on the first poll of a process when the CLI answers", async () => {
    const r = runner({
      "agents list": ok({ agents: [] }),
      "workboard list": ok({ cards: [] }),
      "gateway call": ok({ sessions: [] }),
      "skills list": ok({ skills: [] }),
    });
    const store = testLedger();
    const live = await buildLiveData(manifest(), workspaces, { run: r.run, ledger: ledgerDeps(store, r.run) });
    expect((live.ledger as { ok: true; data: { autoStamp?: string } }).data.autoStamp).toBe("stamped 2 member(s)");
    expect(store.listStamps().map((stamp) => stamp.member).sort()).toEqual(["atlas", "vale"]);
  });

  it("carries a 30-day summary and each member's stamps, bounded to the 8 latest", async () => {
    const r = runner({ "agents list": ok({ agents: [] }), "workboard list": ok({ cards: [] }) });
    const NOW = 1_000_000_000_000;
    const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
    const runs: LedgerRun[] = [
      { cardId: "old", member: "vale", status: "completed", tokens: 1000, completedAt: NOW - THIRTY_DAYS_MS - 1000, sampledAt: 1 },
      { cardId: "recent", member: "vale", status: "completed", tokens: 200, completedAt: NOW - 1000, sampledAt: 1 },
    ];
    const store = testLedger();
    for (const row of runs) store.recordRun({ ...row, boardId: manifest().id });
    const stamps = Array.from({ length: 9 }, (_, i) =>
      store.recordStamp({ member: "vale", at: i, skills: [{ name: "draft", sha256: String(i) }] }));
    const live = await buildLiveData(manifest(), workspaces, { run: r.run, now: () => NOW, ledger: ledgerDeps(store, r.run, () => NOW) });
    // The sampler records the current installed state on its first pass for each member.
    const latest = store.latestStamp("vale")!;
    const atlas = store.latestStamp("atlas")!;
    expect(live.ledger).toMatchObject({
      ok: true,
      data: { summary: { members: [{ member: "vale", runs: 1, tokens: 200 }], totals: { runs: 1 } } },
    });
    const data = (live.ledger as { ok: true; data: { stamps: Record<string, Array<{ stampId: string }>> } }).data;
    expect(data.stamps.vale.map((s) => s.stampId)).toEqual([...stamps.slice(-7), latest].map((s) => s.id));
    expect(data.stamps.atlas.map((s) => s.stampId)).toEqual([atlas.id]);
  });

  it("never spawns a `sessions.usage` CLI call from the live path, even with finished cards to sample", async () => {
    const r = runner({
      "agents list": ok({ agents: [] }),
      "workboard list": ok({ cards: [{ id: "c1", status: "review", agentId: "vale", sessionKey: "sess-1", updatedAt: 1 }] }),
    });
    const store = testLedger();
    const live = await buildLiveData(manifest(), workspaces, { run: r.run, ledger: ledgerDeps(store, r.run) });
    expect(live.gateway.ok).toBe(true);
    expect(live.cards.ok).toBe(true);
    expect(live.usage.ok).toBe(true);
    expect(live.ledger).toMatchObject({ ok: true, data: { sampledNow: 1, errors: [] } });
    expect(store.getRun("c1")).toMatchObject({ tokens: 0, missingCost: true, cost: null });
    expect(live.promotions).toBeUndefined();
    expect(r.calls.some((c) => c[2] === "sessions.usage")).toBe(false);
  });

  it("keeps archived workflow statuses available without listing archived cards on the board", async () => {
    const r = runner({
      "agents list": ok({ agents: [] }),
      "workboard list": ok({
        cards: [
          {
            id: "c-wf",
            title: "Build",
            status: "running",
            agentId: "vale",
            updatedAt: 5,
            metadata: { automation: { idempotencyKey: "clawsquads:delivery-team:wf:r1:build" } },
          },
          {
            id: "c-plan",
            status: "done",
            metadata: { archivedAt: 1, automation: { idempotencyKey: "clawsquads:delivery-team:wf:r1:plan" } },
          },
        ],
      }),
    });
    const live = await buildLiveData(manifest(), workspaces, { run: r.run });
    if (!live.cards.ok) throw new Error("expected cards ok");
    expect(live.cards.data.list.map((card) => card.id)).toEqual(["c-wf"]);
    expect(live.cards.data.workflowStatuses).toEqual({
      "clawsquads:delivery-team:wf:build": "running",
      "clawsquads:delivery-team:wf:plan": "done",
    });
    expect(live.cards.data.workflowCardIds).toEqual({
      "clawsquads:delivery-team:wf:build": "c-wf",
      "clawsquads:delivery-team:wf:plan": "c-plan",
    });
  });
});

describe("buildLiveData workflow runs", () => {
  it("serves the newest run's statuses, its number and the newest decision per step", async () => {
    const card = (id: string, run: number, step: string, status: string) => ({
      id,
      status,
      updatedAt: 1,
      metadata: { automation: { idempotencyKey: `clawsquads:delivery-team:wf:r${run}:${step}` } },
    });
    const r = runner({
      "agents list": ok({ agents: [] }),
      "workboard list": ok({ cards: [card("a", 1, "build", "done"), card("b", 1, "ship", "done"), card("c", 2, "build", "running")] }),
    });
    const workflow = { id: "wf", steps: [{ id: "ship", title: "Ship", runner: "vale", approval: { prompt: "Ship?" } }] };
    const binding = approvalKey({ run: 2, revision: workflowRevision(workflow), cardId: null });
    const row = { id: "x", squad: "delivery-team", workflow: "wf", step: "ship", requested_by: null, binding };
    const live = await buildLiveData({ ...manifest(), workflows: [workflow] }, workspaces, {
      run: r.run,
      readWorkflowApprovals: () => [
        { ...row, run: 1, decision: "approved", via: "tab", at: 1 },
        { ...row, run: 2, decision: "denied", via: "prompt", at: 2 },
        { ...row, run: 2, decision: "approved", via: "prompt", requested_by: "vale", at: 3 },
        { ...row, run: 2, decision: "denied", via: "prompt", binding: null, at: 4 },
      ],
    });
    if (!live.cards.ok) throw new Error("expected cards ok");
    expect(live.cards.data.workflowStatuses).toEqual({ "clawsquads:delivery-team:wf:build": "running" });
    expect(live.cards.data.workflowRuns).toEqual({ wf: 2 });

    const held = { ...card("d", 1, "ship", "blocked"), labels: [WORKFLOW_APPROVAL_LABEL] };
    const failed = card("e", 1, "build", "blocked");
    const r2 = runner({ "agents list": ok({ agents: [] }), "workboard list": ok({ cards: [failed, held] }) });
    const live2 = await buildLiveData(manifest(), workspaces, { run: r2.run });
    if (!live2.cards.ok) throw new Error("expected cards ok");
    // A card held for its approval is told apart from a run that ended blocked.
    expect(live2.cards.data.workflowStatuses).toEqual({
      "clawsquads:delivery-team:wf:build": "blocked",
      "clawsquads:delivery-team:wf:ship": "awaiting-approval",
    });
    expect(live.cards.data.workflowApprovals).toEqual({
      "clawsquads:delivery-team:wf:ship": { decision: "approved", via: "prompt", requestedBy: "vale", at: 3 },
    });
  });
});

describe("runStartedAt", () => {
  it("uses the same retry start in the visible card and the finished run sent to the ledger", async () => {
    const task = { id: "draft", status: "done", agentId: "vale", sessionKey: "s", startedAt: 10,
      completedAt: 90, metadata: { attempts: [{ startedAt: 10 }, { startedAt: 60 }] } };
    const { run } = runner({ "workboard list": ok({ cards: [task] }) });
    const live = await buildLiveData(manifest(), workspaces, { run });
    if (!live.cards.ok) throw new Error(live.cards.reason);
    expect(live.cards.data.list[0]?.startedAt).toBe(60);
    expect(live.cards.data.finished[0]?.startedAt).toBe(60);
  });

  it("takes the newest attempt's start over the first attempt's time the host keeps on the card", () => {
    expect(runStartedAt({ startedAt: 1000, execution: { startedAt: 9000 } })).toBe(9000);
    expect(runStartedAt({ startedAt: 1000 })).toBe(1000);
    expect(runStartedAt({ execution: { startedAt: 9000 } })).toBe(9000);
    expect(runStartedAt({ startedAt: 9000, execution: { startedAt: 1000 } })).toBe(9000);
    expect(runStartedAt({ execution: null })).toBeUndefined();
  });
});

describe("cardActivity", () => {
  const live = (list: unknown[]) => ({ cards: { ok: true, data: { list } } }) as unknown as LiveData;

  it("gives a running card the unfinished run of its session and leaves every other card out", () => {
    const list = [
      { id: "c1", status: "running", sessionKey: "s1" },
      { id: "c2", status: "review", sessionKey: "s2" },
      { id: "c3", status: "running", sessionKey: "s3" },
      { id: "c4", status: "running" },
    ];
    const runs = [
      { member: "a", sessionKey: "s1", startedAt: 6, lastAt: 9, calls: 2, tokens: 30, tools: 1, tool: "exec", thinkingSince: 8 },
      { member: "b", sessionKey: "s2", startedAt: 1, lastAt: 5, calls: 4, tokens: 40, tools: 0 },
    ];
    expect(cardActivity(live(list), runs)).toEqual({ c1: { calls: 2, tokens: 30, tools: 1, lastAt: 9, tool: "exec", thinkingSince: 8 } });
  });
});

describe("liveCardRecord", () => {
  it("keeps each live card's whole Workboard record beside the read, never in what the read sends, and none for an archived card", async () => {
    const r = runner({
      "workboard list": ok({ cards: [
        { id: "c1", title: "T", status: "review", agentId: "vale", updatedAt: 20, notes: "Private brief words", events: [{ kind: "created", at: 10 }], metadata: { attempts: [{ id: "a1" }] } },
        { id: "old", title: "Old", status: "done", updatedAt: 5, notes: "Archived words", metadata: { archivedAt: 9 } },
      ] }),
    });
    const live = await buildLiveData(manifest(), workspaces, { run: r.run });
    expect(liveCardRecord(live, "c1")).toEqual({ id: "c1", title: "T", status: "review", agentId: "vale", updatedAt: 20, notes: "Private brief words", events: [{ kind: "created", at: 10 }], metadata: { attempts: [{ id: "a1" }] } });
    expect(liveCardRecord(live, "old")).toBeUndefined();
    expect(liveCardRecord(live, "missing")).toBeUndefined();
    expect(JSON.stringify(live)).not.toMatch(/Private brief words|Archived words/);
  });

  it("holds no record when the board read failed", async () => {
    const live = await buildLiveData(manifest(), workspaces, { run: runner({}).run });
    expect(live.cards.ok).toBe(false);
    expect(liveCardRecord(live, "c1")).toBeUndefined();
  });
});

describe("buildLiveData: the board through a Workboard port", () => {
  it("reads every page of the gateway's card list and starts no `workboard list` process", async () => {
    const r = runner({ "agents list": ok([{ id: "vale" }]) });
    const asked: unknown[] = [];
    const cursor = { position: 0, createdAt: 1, id: "c1" };
    const first = { cards: [{ id: "c1", title: "One", status: "running", agentId: "vale", updatedAt: 30, notes: "Brief of one" }], nextCursor: cursor };
    const second = { cards: [{ id: "c2", title: "Two", status: "review", agentId: "vale", updatedAt: 20 }, { id: "old", title: "Old", status: "done", updatedAt: 5, metadata: { archivedAt: 9 } }] };
    const callGateway = async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
      asked.push([method, params]);
      return (params?.after ? second : first) as T;
    };
    const live = await buildLiveData(manifest(), workspaces, { run: r.run, workboard: gatewayWorkboardPort(callGateway, cliWorkboardPort(r.run)) });
    expect(asked).toEqual([
      ["workboard.cards.list", { boardId: manifest().id }],
      ["workboard.cards.list", { boardId: manifest().id, after: cursor }],
    ]);
    if (!live.cards.ok) throw new Error(live.cards.reason);
    expect(live.cards.data.list.map((card) => card.id)).toEqual(["c1", "c2"]);
    expect(liveCardRecord(live, "c1")).toMatchObject({ id: "c1", notes: "Brief of one" });
    expect(r.calls.some((argv) => argv[0] === "workboard")).toBe(false);
  });

  it("shows the board as unread when the gateway refuses the list", async () => {
    const r = runner({ "workboard list": ok({ cards: [{ id: "c1", title: "One", status: "todo", updatedAt: 1 }] }) });
    const callGateway = async <T,>(): Promise<T> => {
      throw new Error("workboard is disabled");
    };
    const live = await buildLiveData(manifest(), workspaces, { run: r.run, workboard: gatewayWorkboardPort(callGateway, cliWorkboardPort(r.run)) });
    expect(live.cards).toMatchObject({ ok: false, reason: "workboard is disabled" });
  });

  it("computes lastEventAt over 150,000 events without overflowing the call stack", async () => {
    const events = Array.from({ length: 150_000 }, (_, i) => ({ kind: "note", at: i + 1 }));
    const r = runner({
      "agents list": ok({ agents: [] }),
      "workboard list": ok({ cards: [{ id: "big", title: "Big", status: "running", agentId: "vale", updatedAt: 10, events }] }),
    });
    const live = await buildLiveData(manifest(), workspaces, { run: r.run });
    expect(live.cards.ok).toBe(true);
    if (!live.cards.ok) return;
    expect(live.cards.data.byMember.vale?.lastEventAt).toBe(150_000);
  });
});
