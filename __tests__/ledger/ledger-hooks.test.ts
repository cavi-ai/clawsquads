import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { registerLedgerHooks } from "../../src/ledger/hooks.js";
import { readMemberCardStats } from "../../src/ledger/member-card-stats.js";
import { openLedger, type Ledger } from "../../src/ledger/store.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { createLaneSessionRegistry } from "../../src/profiles/ephemeral/lane-runtime-enforce.js";

const roots: string[] = [];
async function tempLedger(): Promise<Ledger> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-ledger-hooks-")));
  roots.push(dir);
  return openLedger(path.join(dir, "ledger.sqlite"));
}
afterEach(async () => {
  while (roots.length) {
    const dir = roots.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

function manifest(): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: "/srv/a/shared",
    privateRoot: "/srv/a/private",
    coordinator: { id: "member-one" },
  });
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.manifest;
}

type Handler = (event: unknown, ctx: unknown) => void | Promise<void>;

function fakeApi(): { api: OpenClawPluginApi; emit: (name: string, event: unknown, ctx: unknown) => void | Promise<void> } {
  const handlers: Record<string, Handler> = {};
  const api = {
    on: (name: string, fn: Handler) => {
      handlers[name] = fn;
    },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  } as unknown as OpenClawPluginApi;
  return { api, emit: (name, event, ctx) => handlers[name]?.(event, ctx) };
}

function ctx(overrides: Record<string, unknown> = {}) {
  return {
    agentId: "member-one",
    sessionKey: "agent:member-one:main",
    runId: "r1",
    modelId: "gemma4",
    modelProviderId: "ollama",
    ...overrides,
  };
}

describe("registerLedgerHooks", () => {
  it("persists verified lane runs and executed tools under the profile of an opaque child session", async () => {
    const store = await tempLedger();
    const { api, emit } = fakeApi();
    const lanes = createLaneSessionRegistry();
    registerLedgerHooks(api, {
      store,
      now: () => 1000,
      memberSquad: (id) => id === "member-one" ? manifest() : id === "scout" ? { ...manifest(), id: "other" } : null,
      sessionLane: (key, agentId) => {
        const lane = lanes.getActiveLane(key);
        return lane?.agentId === agentId ? lane : undefined;
      },
    });
    for (const [agentId, profileId, runId] of [
      ["member-one", "scout", "runtime"],
      ["squad-alpha-eph-scout", "scout", "backed"],
      ["member-one", "scout-extra", "other-profile"],
    ]) {
      const requesterSessionKey = "agent:member-one:main";
      const childSessionKey = `agent:${agentId}:subagent:${runId}`;
      lanes.recordPendingSpawn({ requesterSessionKey, targetAgentId: agentId, squadId: "squad-alpha", profileId, label: profileId });
      lanes.bindSpawnedSession({ childSessionKey, agentId, requesterSessionKey, label: profileId });
      const turn = ctx({ agentId, sessionKey: childSessionKey, runId });
      emit("llm_input", { runId }, turn);
      emit("before_tool_call", { toolName: "blocked" }, turn);
      emit("after_tool_call", { toolName: "read" }, turn);
      emit("llm_output", { runId, provider: "ollama", model: "gemma4", usage: { input: 20 } }, turn);
      lanes.releaseSession(childSessionKey);
      emit("agent_end", { runId, success: true }, turn);
      emit("llm_output", { runId, provider: "ollama", model: "gemma4", usage: { output: 10 } }, turn);
    }
    emit("agent_end", { runId: "standing", success: true }, ctx({ agentId: "scout", sessionKey: "agent:scout:main" }));

    expect(store.listAgentRuns({ squadId: "squad-alpha", profileId: "scout" })).toMatchObject([
      { runId: "runtime", calls: 2, toolCalls: 1, tokens: 30 },
      { runId: "backed", calls: 2, toolCalls: 1, tokens: 30 },
    ]);
    expect(readMemberCardStats(store, { squadId: "squad-alpha", memberId: "scout", isEphemeral: true }).lifetime)
      .toMatchObject({ runs: 2, totalToolCalls: 2, totalTokens: 60 });
    expect(readMemberCardStats(store, { squadId: "squad-alpha", memberId: "member-one" }).lifetime.runs).toBe(0);
    expect(readMemberCardStats(store, { squadId: "other", memberId: "scout" }).lifetime)
      .toMatchObject({ runs: 1, totalToolCalls: 0 });
    store.close();
  });

  it("keeps turns in a reused session separate even when an older output arrives late", async () => {
    const store = await tempLedger();
    const { api, emit } = fakeApi();
    let now = 1000;
    registerLedgerHooks(api, { store, memberSquad: () => manifest(), now: () => now });
    const turnOne = ctx();
    const attemptOne = ctx({ runId: "attempt-1" });
    const turnTwo = ctx({ runId: "r2" });
    emit("llm_input", { runId: "attempt-1" }, attemptOne);
    emit("llm_output", { runId: "attempt-1", provider: "ollama", model: "gemma4", usage: { input: 10, output: 5 } }, attemptOne);
    emit("agent_end", { runId: "r1", success: true }, turnOne);

    now += 1000;
    emit("llm_input", { runId: "r2" }, turnTwo);
    emit("llm_output", { runId: "attempt-1", provider: "ollama", model: "gemma4", usage: { output: 2 } }, attemptOne);
    emit("llm_output", { runId: "r2", provider: "ollama", model: "other", usage: { input: 20, output: 10 } }, turnTwo);
    emit("agent_end", { runId: "r2", success: true }, turnTwo);
    emit("llm_output", { runId: "r1", provider: "ollama", model: "gemma4", usage: { output: 1 } }, turnOne);

    expect(store.listAgentRuns()).toMatchObject([
      { runId: "r1", model: "gemma4", tokens: 18, calls: 3, endedAt: 1000 },
      { runId: "r2", model: "other", tokens: 30, calls: 1, endedAt: 2000 },
    ]);
    store.close();
  });

  it("reports an unfinished run from its first model call: the open call, then calls, tokens and tool, and drops it once the run ends", async () => {
    const store = await tempLedger();
    const { api, emit } = fakeApi();
    let now = 1000;
    const hooks = registerLedgerHooks(api, { store, memberSquad: () => manifest(), now: () => now });
    const base = { member: "member-one", sessionKey: "agent:member-one:main", startedAt: 1000 };
    emit("llm_input", { runId: "r1" }, ctx());
    expect(hooks.inFlight()).toEqual([{ ...base, lastAt: 1000, calls: 0, tokens: 0, tools: 0, thinkingSince: 1000 }]);
    now = 2000;
    emit("llm_output", { runId: "r1", usage: { input: 100, output: 20 } }, ctx());
    now = 3000;
    emit("before_tool_call", { toolName: "exec" }, ctx());
    expect(hooks.inFlight()).toEqual([{ ...base, lastAt: 3000, calls: 1, tokens: 120, tools: 1, tool: "exec", toolAt: 3000 }]);
    emit("agent_end", { runId: "r1", messages: [], success: true }, ctx());
    expect(hooks.inFlight()).toEqual([]);
    emit("llm_output", { runId: "r1", usage: { input: 5, output: 5 } }, ctx());
    expect(hooks.inFlight()).toEqual([]);
  });

  it("reports nothing for an agent that is in no squad", async () => {
    const store = await tempLedger();
    const { api, emit } = fakeApi();
    const hooks = registerLedgerHooks(api, { store, memberSquad: () => undefined, now: () => 1000 });
    emit("llm_input", { runId: "r1" }, ctx());
    expect(hooks.inFlight()).toEqual([]);
  });

  it("keeps the total but assigns no provider to calls spanning two endpoints", async () => {
    const store = await tempLedger();
    const { api, emit } = fakeApi();
    registerLedgerHooks(api, { store, memberSquad: () => manifest(), now: () => 1000 });

    emit(
      "llm_output",
      { runId: "r1", sessionId: "s", provider: "ollama", model: "gemma4", usage: { input: 10, output: 5 } },
      ctx(),
    );
    emit(
      "llm_output",
      { runId: "r1", sessionId: "s", provider: "llama-cpp", model: "gemma4", usage: { input: 20, output: 7 } },
      ctx(),
    );
    emit("agent_end", { runId: "r1", messages: [], success: true, durationMs: 4200 }, ctx());

    expect(store.listAgentRuns({ member: "member-one" })).toEqual([
      expect.objectContaining({
        runId: "r1",
        inputTokens: 30,
        outputTokens: 12,
        tokens: 42,
        calls: 2,
        success: true,
        durationMs: 4200,
        model: "unknown",
      }),
    ]);
    expect(store.listAgentRuns({ member: "member-one" })[0]?.provider).toBeUndefined();
    expect(store.usageBySession([ctx().sessionKey]).get(ctx().sessionKey)).toMatchObject({ model: "unknown", tokens: 42 });
    store.close();
  });

  it("agent_end with a different runId than llm_output still finds the usage by sessionKey", async () => {
    const store = await tempLedger();
    const { api, emit } = fakeApi();
    registerLedgerHooks(api, { store, memberSquad: () => manifest(), now: () => 1000 });

    emit(
      "llm_output",
      { runId: "attempt-1", sessionId: "s", provider: "ollama", model: "gemma4", usage: { input: 10, output: 5 } },
      ctx({ runId: "attempt-1", sessionKey: "agent:member-one:main" }),
    );
    emit(
      "agent_end",
      { runId: "run-1", messages: [], success: true, durationMs: 4200 },
      ctx({ runId: "run-1", sessionKey: "agent:member-one:main" }),
    );

    expect(store.listAgentRuns({ member: "member-one" })).toEqual([
      expect.objectContaining({
        runId: "run-1",
        inputTokens: 10,
        outputTokens: 5,
        tokens: 15,
        calls: 1,
        success: true,
        durationMs: 4200,
        model: "gemma4",
      }),
    ]);
    store.close();
  });

  it("ignores agents that are not standing members", async () => {
    const store = await tempLedger();
    const { api, emit } = fakeApi();
    registerLedgerHooks(api, { store, memberSquad: () => null, now: () => 1000 });

    emit(
      "llm_output",
      { runId: "r1", sessionId: "s", provider: "ollama", model: "gemma4", usage: { input: 10, output: 5 } },
      ctx(),
    );
    emit("agent_end", { runId: "r1", messages: [], success: true }, ctx());

    expect(store.listAgentRuns()).toEqual([]);
    store.close();
  });

  it("agent_end without any llm_output still records a run with zero tokens", async () => {
    const store = await tempLedger();
    const { api, emit } = fakeApi();
    registerLedgerHooks(api, { store, memberSquad: () => manifest(), now: () => 1000 });

    emit(
      "agent_end",
      { runId: "r2", messages: [], success: false, error: "boom" },
      ctx({ runId: "r2", sessionKey: "agent:member-one:other" }),
    );

    expect(store.listAgentRuns({ member: "member-one" })).toEqual([
      expect.objectContaining({
        runId: "r2",
        inputTokens: 0,
        outputTokens: 0,
        tokens: 0,
        calls: 0,
        success: false,
        error: "boom",
      }),
    ]);
    store.close();
  });

  it("a trailing llm_output after agent_end patches the already-recorded row (real host ordering, W9 item 1)", async () => {
    const store = await tempLedger();
    const { api, emit } = fakeApi();
    registerLedgerHooks(api, { store, memberSquad: () => manifest(), now: () => 1000 });

    emit("agent_end", { runId: "r1", messages: [], success: true, durationMs: 4200 }, ctx());
    // Zero-usage row recorded first, exactly like "agent_end without any llm_output" above.
    expect(store.listAgentRuns({ member: "member-one" })).toEqual([
      expect.objectContaining({ runId: "r1", inputTokens: 0, outputTokens: 0, tokens: 0, calls: 0 }),
    ]);

    emit(
      "llm_output",
      { runId: "r1", sessionId: "s", provider: "ollama", model: "gemma4", usage: { input: 10, output: 5 } },
      ctx(),
    );

    expect(store.listAgentRuns({ member: "member-one" })).toEqual([
      expect.objectContaining({
        runId: "r1",
        inputTokens: 10,
        outputTokens: 5,
        tokens: 15,
        calls: 1,
        success: true,
        durationMs: 4200,
        model: "gemma4",
      }),
    ]);
    store.close();
  });

  it("preserves nested native model ids and handles a late endpoint switch", async () => {
    const store = await tempLedger();
    const { api, emit } = fakeApi();
    registerLedgerHooks(api, { store, memberSquad: () => manifest(), now: () => 1000 });

    emit("agent_end", { runId: "r1", messages: [], success: true, durationMs: 4200 }, ctx());
    const event = { runId: "r1", sessionId: "s", provider: "openrouter", model: "openrouter/auto", resolvedRef: "openrouter/openrouter/auto" };
    emit("llm_output", { ...event, usage: { input: 10, output: 5 } }, ctx());
    emit("llm_output", { ...event, model: event.resolvedRef, usage: { input: 20, output: 7 } }, ctx());

    expect(store.listAgentRuns({ member: "member-one" })).toEqual([
      expect.objectContaining({ runId: "r1", inputTokens: 30, outputTokens: 12, tokens: 42, calls: 2 }),
    ]);
    expect(store.usageByMember(0)["member-one"]?.model).toBe("openrouter/openrouter/auto");
    emit("llm_output", { ...event, model: "other", resolvedRef: "openrouter/other", usage: { input: 1 } }, ctx());
    emit("llm_output", { ...event, usage: { input: 2 } }, ctx());
    expect(store.usageByMember(0)["member-one"]).toMatchObject({ model: "unknown", tokens: 45 });
    store.close();
  });

  it("a trailing llm_output patches by sessionKey even when its runId differs from agent_end's", async () => {
    const store = await tempLedger();
    const { api, emit } = fakeApi();
    registerLedgerHooks(api, { store, memberSquad: () => manifest(), now: () => 1000 });

    emit(
      "agent_end",
      { runId: "run-1", messages: [], success: true, durationMs: 4200 },
      ctx({ runId: "run-1", sessionKey: "agent:member-one:main" }),
    );
    emit(
      "llm_output",
      { runId: "attempt-1", sessionId: "s", provider: "ollama", model: "gemma4", usage: { input: 10, output: 5 } },
      ctx({ runId: "attempt-1", sessionKey: "agent:member-one:main" }),
    );

    expect(store.listAgentRuns({ member: "member-one" })).toEqual([
      expect.objectContaining({ runId: "run-1", inputTokens: 10, outputTokens: 5, tokens: 15, calls: 1 }),
    ]);
    store.close();
  });

  it("drops stale accumulators", async () => {
    const store = await tempLedger();
    const { api, emit } = fakeApi();
    let now = 0;
    registerLedgerHooks(api, {
      store,
      memberSquad: () => manifest(),
      now: () => now,
      staleAfterMs: 24 * 60 * 60 * 1000,
    });

    now = 0;
    emit(
      "llm_output",
      { runId: "r1", sessionId: "s", provider: "ollama", model: "gemma4", usage: { input: 10, output: 5 } },
      ctx({ runId: "r1", sessionKey: "agent:member-one:main" }),
    );

    // A different accumulator's event 25h later sweeps the first one out.
    now = 25 * 60 * 60 * 1000;
    emit(
      "llm_output",
      { runId: "r3", sessionId: "s", provider: "ollama", model: "gemma4", usage: { input: 1, output: 1 } },
      ctx({ runId: "r3", sessionKey: "agent:member-one:other" }),
    );

    emit("agent_end", { runId: "r1", messages: [], success: true }, ctx({ runId: "r1", sessionKey: "agent:member-one:main" }));

    expect(store.listAgentRuns({ member: "member-one", sessionKey: "agent:member-one:main" })).toEqual([
      expect.objectContaining({ runId: "r1", inputTokens: 0, outputTokens: 0, tokens: 0, calls: 0 }),
    ]);
    store.close();
  });

  it("never throws when the member lookup itself throws", async () => {
    const store = await tempLedger();
    const { api, emit } = fakeApi();
    registerLedgerHooks(api, {
      store,
      memberSquad: () => {
        throw new Error("boom");
      },
      now: () => 1000,
    });

    expect(() =>
      emit(
        "llm_output",
        { runId: "r1", sessionId: "s", provider: "p", model: "m", usage: { input: 1, output: 1 } },
        ctx(),
      ),
    ).not.toThrow();
    expect(() => emit("agent_end", { runId: "r1", messages: [], success: true }, ctx())).not.toThrow();
    store.close();
  });

  it("registers before_tool_call at priority -20 so higher-priority blockers run first", async () => {
    const store = await tempLedger();
    const hookOpts: Record<string, unknown> = {};
    const api = {
      on: (name: string, _fn: Handler, opts?: unknown) => {
        hookOpts[name] = opts;
      },
      logger: { info() {}, warn() {}, error() {}, debug() {} },
    } as unknown as OpenClawPluginApi;
    registerLedgerHooks(api, { store, memberSquad: () => manifest(), now: () => 1000 });
    expect(hookOpts.before_tool_call).toEqual({ priority: -20 });
    store.close();
  });

  it("does not attribute a revoked consumer-squad session to the home squad", async () => {
    const store = await tempLedger();
    const { api, emit } = fakeApi();
    const home = manifest();
    registerLedgerHooks(api, {
      store,
      memberSquad: () => home,
      squadForId: () => undefined,
      now: () => 1000,
    });
    const revokedKey = "agent:member-one:clawsquads:revoked-consumer:card:1";
    emit(
      "llm_output",
      { runId: "r-revoked", sessionId: "s", provider: "p", model: "m", usage: { input: 50, output: 20 } },
      ctx({ runId: "r-revoked", sessionKey: revokedKey }),
    );
    emit("agent_end", { runId: "r-revoked", messages: [], success: true }, ctx({ runId: "r-revoked", sessionKey: revokedKey }));
    expect(store.listAgentRuns({ squadId: home.id })).toEqual([]);
    store.close();
  });

  it("attributes a sanitized native session to its verified board without accepting revoked consumers", async () => {
    const store = await tempLedger();
    const { api, emit } = fakeApi();
    const home = { ...manifest(), id: "media--ops" };
    const collision = { ...manifest(), id: "media-ops" };
    let persistedBoard = home.id;
    const ledger = registerLedgerHooks(api, {
      store,
      memberSquad: () => home,
      squadForId: (id) => [home, collision].find((squad) => squad.id === id) ?? null,
      squadIds: () => [home.id, collision.id],
      workboardSessionBoard: async () => persistedBoard,
      now: () => 1000,
    });
    const sessionKey = "agent:member-one:subagent:workboard-media-ops-12345678-1234-4234-8234-123456789abc";
    const turn = ctx({ sessionKey });
    await emit("llm_input", { runId: "r1" }, turn);
    expect(ledger.inFlight()).toMatchObject([{ member: "member-one", sessionKey }]);
    await emit("llm_output", { runId: "r1", provider: "p", model: "m", usage: { input: 50 } }, turn);
    await emit("agent_end", { runId: "r1", success: true }, turn);
    expect(store.listAgentRuns({ squadId: home.id })).toMatchObject([{ runId: "r1", tokens: 50 }]);

    const late = ctx({ sessionKey, runId: "r2" });
    await Promise.all([
      emit("agent_end", { runId: "r2", success: true }, late),
      emit("llm_output", { runId: "r2", provider: "p", model: "m", usage: { input: 15 } }, late),
    ]);
    expect(store.listAgentRuns({ squadId: home.id })).toEqual(expect.arrayContaining([
      expect.objectContaining({ runId: "r2", tokens: 15 }),
    ]));

    persistedBoard = collision.id;
    const revoked = ctx({ sessionKey, runId: "r3" });
    await emit("llm_input", { runId: "r3" }, revoked);
    await emit("agent_end", { runId: "r3", success: true }, revoked);
    expect(ledger.inFlight()).toEqual([]);
    expect(store.listAgentRuns({ member: "member-one" })).toHaveLength(2);
    store.close();
  });
});
