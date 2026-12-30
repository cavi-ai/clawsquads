import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { normalizeUsageTokens, registerLedgerHooks } from "../../src/ledger/hooks.js";
import { createLedgerSampler } from "../../src/ledger/sampler.js";
import { openLedger, type Ledger } from "../../src/ledger/store.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";

const roots: string[] = [];
async function tempLedger(): Promise<Ledger> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-usage-reconcile-")));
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
    schemaVersion: 1, id: "squad-alpha", sharedDir: "/srv/a/shared", privateRoot: "/srv/a/private", coordinator: { id: "member-one" },
  });
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.manifest;
}

type Handler = (event: unknown, ctx: unknown) => void;
const SESSION = "agent:member-one:main";

async function hooked() {
  const store = await tempLedger();
  const handlers: Record<string, Handler> = {};
  const api = {
    on: (name: string, fn: Handler) => { handlers[name] = fn; },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  } as unknown as OpenClawPluginApi;
  const clock = { now: 1_000 };
  registerLedgerHooks(api, { store, memberSquad: () => manifest(), now: () => clock.now });
  const emit = (name: string, event: unknown, ctx: Record<string, unknown> = {}) =>
    handlers[name]?.(event, { agentId: "member-one", sessionKey: SESSION, modelId: "gemma4", modelProviderId: "ollama", ...ctx });
  const rows = () => store.listAgentRuns({ member: "member-one" });
  return { store, emit, clock, rows };
}

describe("normalizeUsageTokens", () => {
  it("counts cache reads and writes as input and never reports a total below input + output", () => {
    expect(normalizeUsageTokens({ input: 10, cacheRead: 30, cacheWrite: 5, output: 7 })).toEqual({ input: 45, output: 7, total: 52 });
    expect(normalizeUsageTokens({ input: 10, output: 7, total: 100 })).toEqual({ input: 10, output: 7, total: 100 });
    expect(normalizeUsageTokens({ input: 10, cacheRead: 90, output: 7, total: 17 })).toEqual({ input: 100, output: 7, total: 107 });
    expect(normalizeUsageTokens(undefined)).toEqual({ input: 0, output: 0, total: 0 });
  });

  it("records cache-inclusive usage on the run the hooks flush", async () => {
    const { store, emit, rows } = await hooked();
    emit("llm_input", { runId: "r1" }, { runId: "r1" });
    emit("llm_output", { runId: "r1", provider: "ollama", model: "gemma4", usage: { input: 4, cacheRead: 40, cacheWrite: 6, output: 3 } }, { runId: "r1" });
    emit("agent_end", { runId: "r1", success: true }, { runId: "r1" });
    expect(rows()).toEqual([expect.objectContaining({ runId: "r1", inputTokens: 50, outputTokens: 3, tokens: 53, calls: 1 })]);
    store.close();
  });
});

describe("late llm_output after agent_end", () => {
  it("patches the closed run when the context still carries its run id, even if the event names an attempt", async () => {
    const { store, emit, rows } = await hooked();
    emit("agent_end", { runId: "run-1", success: true }, { runId: "run-1" });
    emit("llm_output", { runId: "attempt-1", provider: "ollama", model: "gemma4", usage: { input: 10, output: 5 } }, { runId: "run-1" });
    expect(rows()).toEqual([expect.objectContaining({ runId: "run-1", inputTokens: 10, outputTokens: 5, tokens: 15, calls: 1 })]);
    store.close();
  });

  it("patches a run-less output by session only within the 5 second grace window", async () => {
    const { store, emit, clock, rows } = await hooked();
    emit("agent_end", { runId: "run-1", success: true }, { runId: "run-1" });
    clock.now += 5_000;
    emit("llm_output", { provider: "ollama", model: "gemma4", usage: { input: 10, output: 5 } }, { runId: undefined });
    expect(rows()).toEqual([expect.objectContaining({ runId: "run-1", tokens: 15 })]);
    // The patch renews the window from the patch time; past it, run-less output no longer lands here.
    clock.now += 5_001;
    emit("llm_output", { provider: "ollama", model: "gemma4", usage: { input: 100, output: 50 } }, { runId: undefined });
    expect(rows()).toEqual([expect.objectContaining({ runId: "run-1", tokens: 15 })]);
    store.close();
  });

  it("never patches the session's last run with output from a different run id", async () => {
    const { store, emit, rows } = await hooked();
    emit("agent_end", { runId: "run-1", success: true }, { runId: "run-1" });
    emit("llm_output", { runId: "run-2", provider: "ollama", model: "gemma4", usage: { input: 10, output: 5 } }, { runId: "run-2" });
    expect(rows()).toEqual([expect.objectContaining({ runId: "run-1", tokens: 0, calls: 0 })]);
    emit("agent_end", { runId: "run-2", success: true }, { runId: "run-2" });
    expect(rows().find((row) => row.runId === "run-2")).toMatchObject({ tokens: 15, calls: 1 });
    store.close();
  });

  it("attributes an output to the new turn when llm_input has already opened it", async () => {
    const { store, emit, rows } = await hooked();
    const first = { runId: "run-1", sessionId: "host-session" };
    const second = { runId: "attempt-2", sessionId: "host-session" };
    emit("agent_end", { runId: "run-1", success: true }, first);
    emit("llm_input", second, second);
    emit("llm_output", { ...second, provider: "ollama", model: "gemma4", usage: { input: 10, output: 5 } }, second);
    emit("agent_end", { runId: "run-2", success: true }, { ...second, runId: "run-2" });
    expect(rows()).toMatchObject([{ runId: "run-1", tokens: 0 }, { runId: "run-2", tokens: 15 }]);
    store.close();
  });
});

describe("backfillCardCost token reconciliation", () => {
  const card = { id: "c1", agentId: "atlas", status: "review", sessionKey: "sess-1" };
  const usageReply = (totalTokens: number) => async () => ({
    code: 0, stderr: "", stdout: JSON.stringify({ sessions: [{ usage: { totalTokens, totalCost: 0.5, missingCostEntries: 0 } }] }),
  });

  it("keeps the larger of the hook-recorded total and the Gateway's sessions.usage total", async () => {
    const store = await tempLedger();
    store.recordRun({ cardId: "c1", member: "atlas", sessionKey: "sess-1", status: "completed", tokens: 500, missingCost: true, cost: null, sampledAt: 1 });
    await createLedgerSampler({ run: usageReply(300), store, now: () => 2, readFile: async () => "" }).backfillCardCost("delivery-team", card);
    expect(store.getRun("c1")).toMatchObject({ tokens: 500, cost: 0.5, missingCost: false });
    await createLedgerSampler({ run: usageReply(900), store, now: () => 3, readFile: async () => "" }).backfillCardCost("delivery-team", card);
    expect(store.getRun("c1")).toMatchObject({ tokens: 900 });
    store.close();
  });

  it("does not downgrade backfilled totals when sampleCards runs again with lower hook usage", async () => {
    const store = await tempLedger();
    const squad = manifest();
    store.recordAgentRun({ runId: "r-low", member: "member-one", sessionKey: "sess-1", squadId: squad.id, success: true, startedAt: 1, endedAt: 2, inputTokens: 200, outputTokens: 300, tokens: 500, calls: 1 });
    store.recordRun({ cardId: "c1", member: "member-one", sessionKey: "sess-1", boardId: squad.id, status: "completed", runId: "r-low", startedAt: 1, completedAt: 2, tokens: 500, inputTokens: 200, outputTokens: 300, missingCost: true, cost: null, sampledAt: 2 });
    const sampler = createLedgerSampler({ run: usageReply(900), store, now: () => 3, readFile: async () => "" });
    const finished = { id: "c1", agentId: "member-one", status: "review", sessionKey: "sess-1", runId: "r-low", startedAt: 1, completedAt: 2 };
    await sampler.backfillCardCost(squad.id, finished);
    expect(store.getRun("c1")).toMatchObject({ tokens: 900, cost: 0.5, missingCost: false });
    await sampler.sampleCards(squad, [finished]);
    expect(store.getRun("c1")).toMatchObject({ tokens: 900, inputTokens: 200, outputTokens: 300, cost: 0.5 });
    store.close();
  });
});
