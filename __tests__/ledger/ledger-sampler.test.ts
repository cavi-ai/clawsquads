import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { openclawCliRunner, type ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import type { FinishedCard } from "../../src/ledger/sampler.js";
import { createLedgerSampler } from "../../src/ledger/sampler.js";
import { summarize } from "../../src/ledger/report.js";
import { openLedger, type LedgerAgentRun } from "../../src/ledger/store.js";
import { manifestDigest, writeManifestText } from "../../src/manifest/squad-history.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { backingAgentId } from "../../src/profiles/ephemeral/ephemeral-backing.js";

const roots: string[] = [];
async function tempDir(): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-sampler-")));
  roots.push(dir);
  return dir;
}
afterEach(async () => {
  while (roots.length) {
    const dir = roots.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

function manifest(): SquadManifest {
  const r = parseSquadManifest({
    schemaVersion: 1,
    id: "delivery-team",
    sharedDir: "/s/shared",
    privateRoot: "/s/private",
    coordinator: { id: "atlas" },
    specialists: [{ id: "vale", domain: "delivery" }],
    ephemerals: [{ id: "scout", purpose: "p" }],
  });
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r.manifest;
}

function agentRun(runId: string, tokens: number, overrides: Partial<LedgerAgentRun> = {}): LedgerAgentRun {
  return {
    runId,
    member: "atlas",
    sessionKey: "sess-1",
    startedAt: 100,
    endedAt: 200,
    success: true,
    inputTokens: tokens,
    outputTokens: 0,
    tokens,
    calls: 1,
    ...overrides,
  };
}

function card(overrides: Partial<FinishedCard> = {}): FinishedCard {
  return { id: "c1", agentId: "atlas", status: "review", sessionKey: "sess-1", ...overrides };
}

const ok = (obj: unknown): ClawCommandResult => ({ code: 0, stdout: JSON.stringify(obj), stderr: "" });
const fail = (message: string): ClawCommandResult => ({
  code: 1,
  stdout: "",
  stderr: JSON.stringify({ error: { message } }),
});

function runner(map: Record<string, ClawCommandResult | ((args: string[]) => ClawCommandResult)>) {
  const calls: string[][] = [];
  return {
    calls,
    run: async (args: string[]) => {
      calls.push(args);
      const key = args.slice(0, 2).join(" ");
      const hit = map[key] ?? map[args.join(" ")];
      if (!hit) return fail(`unhandled ${args.join(" ")}`);
      return typeof hit === "function" ? hit(args) : hit;
    },
  };
}

async function tempLedger() {
  const dir = await tempDir();
  return openLedger(path.join(dir, "ledger.sqlite"));
}

describe("sampleCards", () => {
  it("joins identical calls but keeps other squads and changed snapshots independent", async () => {
    const store = await tempLedger();
    const sampler = createLedgerSampler({ run: openclawCliRunner(), store, now: Date.now, readFile: fs.readFile });
    const first = sampler.sampleCards(manifest(), [card({ status: "blocked" })]);
    const other = sampler.sampleCards({ ...manifest(), id: "docs" }, [card({ id: "docs-1", sessionKey: "docs-session" })]);
    const changed = sampler.sampleCards(manifest(), [card({ status: "done", runId: "final" })]);
    const duplicate = sampler.sampleCards(manifest(), [card({ status: "done", runId: "final" })]);
    expect(duplicate).toBe(changed);
    expect(first).not.toBe(changed);
    expect((await Promise.all([first, other, changed, duplicate])).map((v) => v.sampledNow)).toEqual([1, 1, 1, 1]);
    expect(store.getRun("c1")).toMatchObject({ boardId: "delivery-team", runId: "final", status: "completed" });
    expect(store.getRun("docs-1")).toMatchObject({ boardId: "docs" });
    expect(store.countRuns()).toBe(2);
    store.close();
  });

  it("reconciles corrected nonzero hook totals without discarding a backfilled cost", async () => {
    const store = await tempLedger();
    const sampler = createLedgerSampler({ run: openclawCliRunner(), store, now: Date.now, readFile: fs.readFile });
    store.recordAgentRun(agentRun("r1", 10));
    await sampler.sampleCards(manifest(), [card()]);
    const first = store.getRun("c1")!;
    store.recordRun({ ...first, cost: 1, missingCost: false });
    store.recordAgentRun(agentRun("r1", 45, { model: "latest", calls: 2, toolCalls: 3 }));
    expect((await sampler.sampleCards(manifest(), [card()])).sampledNow).toBe(1);
    expect(store.getRun("c1")).toMatchObject({ tokens: 45, model: "latest", toolCalls: 3, cost: 1, missingCost: false, sampledAt: first.sampledAt });
    expect((await sampler.sampleCards(manifest(), [card()])).sampledNow).toBe(0);
    store.close();
  });

  it("records a `review` card as a completed run summed from the ledger's agent_runs, with cost left missing", async () => {
    const store = await tempLedger();
    store.recordAgentRun({
      runId: "r1",
      member: "atlas",
      sessionKey: "sess-1",
      model: "m1",
      provider: "llama-cpp",
      startedAt: 100,
      endedAt: 4100,
      durationMs: 4000,
      success: true,
      inputTokens: 300,
      outputTokens: 200,
      tokens: 500,
      calls: 2,
      toolCalls: 3,
    });
    const r = runner({});
    const sampler = createLedgerSampler({ run: r.run, store, now: () => 9_000, readFile: async () => "" });

    const result = await sampler.sampleCards(manifest(), [card({ status: "review", startedAt: 100, completedAt: 4100 })]);

    expect(result).toEqual({ runs: 1, sampledNow: 1, deferred: 0, errors: [] });
    expect(store.getRun("c1")).toEqual(
      expect.objectContaining({
        cardId: "c1",
        member: "atlas",
        status: "completed",
        model: "llama-cpp/m1",
        tokens: 500,
        inputTokens: 300,
        outputTokens: 200,
        cost: null,
        missingCost: true,
        durationMs: 4000,
        toolCalls: 3,
        sampledAt: 9_000,
      }),
    );
    // Tokens come from the ledger's own agent_runs, never from a `sessions.usage` spawn.
    expect(r.calls).toHaveLength(0);
    store.close();
  });

  it("maps a `blocked` card to a failed run", async () => {
    const store = await tempLedger();
    store.recordAgentRun({ runId: "r1", member: "atlas", sessionKey: "sess-1", startedAt: 1, endedAt: 2, success: false, inputTokens: 5, outputTokens: 5, tokens: 10, calls: 1 });
    const r = runner({});
    const sampler = createLedgerSampler({ run: r.run, store, now: () => 1, readFile: async () => "" });

    const result = await sampler.sampleCards(manifest(), [card({ status: "blocked" })]);

    expect(result.sampledNow).toBe(1);
    expect(store.getRun("c1")).toMatchObject({ status: "failed", tokens: 10 });
    store.close();
  });

  it("records a card with zero tokens when no agent_runs match its sessionKey", async () => {
    const store = await tempLedger();
    const r = runner({});
    const sampler = createLedgerSampler({ run: r.run, store, now: () => 1, readFile: async () => "" });

    const result = await sampler.sampleCards(manifest(), [card()]);

    expect(result.sampledNow).toBe(1);
    expect(store.getRun("c1")).toMatchObject({ tokens: 0, cost: null, missingCost: true });
    expect(r.calls).toHaveLength(0);
    store.close();
  });

  it("skips a still-running card without recording anything", async () => {
    const store = await tempLedger();
    const r = runner({});
    const sampler = createLedgerSampler({ run: r.run, store, now: () => 1, readFile: async () => "" });

    const result = await sampler.sampleCards(manifest(), [card({ status: "running" })]);

    expect(result).toEqual({ runs: 0, sampledNow: 0, deferred: 0, errors: [] });
    store.close();
  });

  it("skips a card already fully sampled", async () => {
    const store = await tempLedger();
    store.recordRun({ cardId: "c1", member: "atlas", boardId: "delivery-team", status: "completed", tokens: 5, completedAt: 100, sampledAt: 1 });
    const r = runner({});
    const sampler = createLedgerSampler({ run: r.run, store, now: () => 1, readFile: async () => "" });

    const result = await sampler.sampleCards(manifest(), [card({ completedAt: 100 })]);

    expect(result).toEqual({ runs: 1, sampledNow: 0, deferred: 0, errors: [] });
    store.close();
  });

  it("skips a card already sampled even when its card carried no `completedAt` of its own", async () => {
    // A card can finish without a completedAt (the brief lists it as optional); the skip must key
    // off the recorded row's terminal status, not off completedAt, or the same card resamples on
    // every poll forever.
    const store = await tempLedger();
    const r = runner({});
    const sampler = createLedgerSampler({ run: r.run, store, now: () => 1, readFile: async () => "" });
    const noCompletedAt = card(); // status "review", no startedAt/completedAt

    const first = await sampler.sampleCards(manifest(), [noCompletedAt]);
    expect(first.sampledNow).toBe(1);
    expect(store.getRun("c1")?.completedAt).toBeUndefined();

    const second = await sampler.sampleCards(manifest(), [noCompletedAt]);
    expect(second.sampledNow).toBe(0);
    store.close();
  });

  it("re-records a stopped card as completed once it finishes, with one row and the summed tokens", async () => {
    const store = await tempLedger();
    const sampler = createLedgerSampler({ run: runner({}).run, store, now: () => 1, readFile: async () => "" });

    await sampler.sampleCards(manifest(), [card({ status: "blocked", runId: "run-1" })]);
    expect(store.getRun("c1")).toEqual(expect.objectContaining({ status: "failed", tokens: 0 }));

    store.recordAgentRun(agentRun("a1", 400));
    store.recordAgentRun(agentRun("a2", 100));
    const result = await sampler.sampleCards(manifest(), [
      card({ status: "review", runId: "run-2", completedAt: 5000 }),
    ]);

    expect(result.sampledNow).toBe(1);
    expect(store.getRun("c1")).toEqual(
      expect.objectContaining({ status: "completed", tokens: 500, runId: "run-2", completedAt: 5000 }),
    );
    expect(store.listRuns().filter((x) => x.cardId === "c1")).toHaveLength(1);
    const summary = summarize(store.listRuns(), []);
    expect(summary.members).toEqual([expect.objectContaining({ member: "atlas", runs: 1, completed: 1, failed: 0 })]);
    store.close();
  });

  it("samples a zero-token run again once agent runs with tokens exist for its session", async () => {
    const store = await tempLedger();
    const sampler = createLedgerSampler({ run: runner({}).run, store, now: () => 1, readFile: async () => "" });
    const same = card({ runId: "run-1", completedAt: 100 });

    await sampler.sampleCards(manifest(), [same]);
    expect(store.getRun("c1")?.tokens).toBe(0);

    store.recordAgentRun(agentRun("a1", 250));
    const result = await sampler.sampleCards(manifest(), [same]);

    expect(result.sampledNow).toBe(1);
    expect(store.getRun("c1")?.tokens).toBe(250);
    store.close();
  });

  it("does not sample a card again when its status, run and completion time are unchanged and it has tokens", async () => {
    const store = await tempLedger();
    store.recordAgentRun(agentRun("a1", 250));
    const sampler = createLedgerSampler({ run: runner({}).run, store, now: () => 1, readFile: async () => "" });
    const same = card({ runId: "run-1", completedAt: 100 });

    expect((await sampler.sampleCards(manifest(), [same])).sampledNow).toBe(1);
    expect((await sampler.sampleCards(manifest(), [same])).sampledNow).toBe(0);
    store.close();
  });

  it("uses the stamp at the start of a run that finished after a version change", async () => {
    const store = await tempLedger();
    const stamp = store.recordStamp({ member: "atlas", at: 1, skills: [{ name: "a", sha256: "x" }] });
    const newer = store.recordStamp({ member: "atlas", at: 200, skills: [{ name: "a", sha256: "y" }] });
    const r = runner({});
    const sampler = createLedgerSampler({ run: r.run, store, now: () => 1000, readFile: async () => "" });

    await sampler.sampleCards(manifest(), [
      card({ startedAt: 100, completedAt: 300 }),
      card({ id: "c2", startedAt: 250, completedAt: 350 }),
    ]);

    expect(store.getRun("c1")).toMatchObject({ stampId: stamp.id });
    expect(store.getRun("c2")).toMatchObject({ stampId: newer.id });
    store.close();
  });

  it("samples finished cards owned by ephemeral profiles and their backing agents", async () => {
    const store = await tempLedger();
    const squad = manifest();
    squad.ephemerals = [{ id: "scout", purpose: "Scout" }];
    const backing = backingAgentId(squad.id, "scout");
    store.recordAgentRun({
      runId: "r-eph",
      member: backing,
      sessionKey: `agent:${backing}:c-eph`,
      model: "m1",
      startedAt: 1,
      endedAt: 50,
      success: true,
      inputTokens: 30,
      outputTokens: 20,
      tokens: 50,
      calls: 1,
    });
    const sampler = createLedgerSampler({ run: runner({}).run, store, now: () => 2, readFile: async () => "" });
    const res = await sampler.sampleCards(squad, [
      card({ id: "c-eph", agentId: backing, sessionKey: `agent:${backing}:c-eph`, status: "done", completedAt: 50 }),
    ]);
    expect(res.sampledNow).toBe(1);
    expect(store.getRun("c-eph")).toMatchObject({ member: backing, status: "completed", tokens: 50 });
    store.close();
  });

  it("never touches the store or the runner when the store is unavailable", async () => {
    const dir = await tempDir();
    const badFile = path.join(dir, "not-a-database.sqlite");
    await fs.writeFile(badFile, "garbage");
    const store = openLedger(badFile, { logger: { error: () => {} } });
    const r = runner({});
    const sampler = createLedgerSampler({ run: r.run, store, now: () => 1, readFile: async () => "" });

    const result = await sampler.sampleCards(manifest(), [card()]);

    expect(result.sampledNow).toBe(0);
    expect(result.errors).toHaveLength(1);
    expect(r.calls).toHaveLength(0);
    store.close();
  });
});

describe("sampleCards: per-call cap", () => {
  it("samples at most 20 cards per call and reports the rest as deferred, spawning no CLI call", async () => {
    const store = await tempLedger();
    const r = runner({});
    const sampler = createLedgerSampler({ run: r.run, store, now: () => 1, readFile: async () => "" });
    const cards = Array.from({ length: 25 }, (_, i) => card({ id: `c${i}`, sessionKey: `s${i}` }));

    const first = await sampler.sampleCards(manifest(), cards);
    expect(first).toMatchObject({ sampledNow: 20, deferred: 5, runs: 20 });
    expect(r.calls).toHaveLength(0);

    const second = await sampler.sampleCards(manifest(), cards);
    expect(second).toMatchObject({ sampledNow: 5, deferred: 0, runs: 25 });
    store.close();
  });

});

describe("backfillCardCost", () => {
  it("fills in cost from `sessions.usage` while keeping the ledger's own token counts", async () => {
    const store = await tempLedger();
    store.recordRun({ cardId: "c1", member: "atlas", sessionKey: "sess-1", status: "completed", tokens: 500, inputTokens: 300, outputTokens: 200, missingCost: true, cost: null, sampledAt: 1 });
    const r = runner({ "gateway call": ok({ sessions: [{ model: "m1", modelProvider: "local", usage: { totalCost: 1.5, missingCostEntries: 0 } }] }) });
    const sampler = createLedgerSampler({ run: r.run, store, now: () => 9_000, readFile: async () => "" });

    await sampler.backfillCardCost("delivery-team", card({ status: "review" }));

    expect(store.getRun("c1")).toEqual(
      expect.objectContaining({ model: "local/m1", tokens: 500, inputTokens: 300, outputTokens: 200, cost: 1.5, missingCost: false }),
    );
    expect(r.calls).toEqual([
      ["gateway", "call", "sessions.usage", "--params", JSON.stringify({ key: "sess-1", range: "all" }), "--json"],
    ]);
    store.close();
  });

  it("marks cost null when the session has missing cost entries", async () => {
    const store = await tempLedger();
    const r = runner({ "gateway call": ok({ sessions: [{ usage: { totalTokens: 10, totalCost: 2, missingCostEntries: 3 } }] }) });
    const sampler = createLedgerSampler({ run: r.run, store, now: () => 1, readFile: async () => "" });

    await sampler.backfillCardCost("delivery-team", card());

    expect(store.getRun("c1")).toMatchObject({ cost: null, missingCost: true });
    store.close();
  });

  it("throws (and writes no row) when usage comes back null", async () => {
    const store = await tempLedger();
    const r = runner({ "gateway call": ok({ sessions: [{ usage: null }] }) });
    const sampler = createLedgerSampler({ run: r.run, store, now: () => 1, readFile: async () => "" });

    await expect(sampler.backfillCardCost("delivery-team", card())).rejects.toThrow("no usage for sess-1");
    expect(store.getRun("c1")).toBeUndefined();
    store.close();
  });

  it("throws on a failed gateway call", async () => {
    const store = await tempLedger();
    const r = runner({ "gateway call": fail("no such session") });
    const sampler = createLedgerSampler({ run: r.run, store, now: () => 1, readFile: async () => "" });

    await expect(sampler.backfillCardCost("delivery-team", card())).rejects.toThrow("no such session");
    store.close();
  });
});

describe("stampMembers", () => {
  it("stamps every standing member from `skills list` + a hashed SKILL.md", async () => {
    const store = await tempLedger();
    const dir = await tempDir();
    const skillFile = path.join(dir, "SKILL.md");
    await fs.writeFile(skillFile, "# skill body");

    const r = runner({
      "skills list": ok({ skills: [{ name: "skill-a" }] }),
      "skills info": ok({ filePath: skillFile }),
    });
    const sampler = createLedgerSampler({ run: r.run, store, now: () => 5_000, readFile: (p) => fs.readFile(p) });

    const ids = await sampler.stampMembers(manifest());

    expect(Object.keys(ids).sort()).toEqual(["atlas", "vale"]);
    const atlasStamp = store.latestStamp("atlas")!;
    expect(atlasStamp.skills).toEqual([{ name: "skill-a", sha256: expect.any(String) }]);
    expect(atlasStamp.skills[0]!.sha256).not.toBeNull();
    store.close();
  });

  it("hashes each host-reported skill file without sharing a stamp across different paths", async () => {
    const store = await tempLedger();
    const dir = await tempDir();
    const atlasFile = path.join(dir, "atlas.md");
    const valeFile = path.join(dir, "vale.md");
    await fs.writeFile(atlasFile, "# Atlas skill");
    await fs.writeFile(valeFile, "# Vale skill");
    const r = runner({});
    const sampler = createLedgerSampler({
      run: r.run,
      store,
      now: () => 5_000,
      readFile: (p) => fs.readFile(p),
      skillFiles: async (id) => [{ name: "skill-a", source: "openclaw-extra", filePath: id === "atlas" ? atlasFile : valeFile }],
    });

    await sampler.stampMembers(manifest());

    const atlasHash = createHash("sha256").update("# Atlas skill").digest("hex");
    const valeHash = createHash("sha256").update("# Vale skill").digest("hex");
    expect(store.latestStamp("atlas")!.skills).toEqual([{ name: "skill-a", sha256: atlasHash }]);
    expect(store.latestStamp("vale")!.skills).toEqual([{ name: "skill-a", sha256: valeHash }]);
    expect(r.calls.filter((c) => c[0] === "skills")).toEqual([]);
    store.close();
  });

  it("asks `skills info` once per distinct shared skill source, not once per member per skill", async () => {
    const store = await tempLedger();
    const dir = await tempDir();
    for (const name of ["skill-a", "skill-b", "skill-c"]) {
      await fs.mkdir(path.join(dir, name), { recursive: true });
      await fs.writeFile(path.join(dir, name, "SKILL.md"), `# ${name}`);
    }
    const own = path.join(dir, "own", "skill-own");
    await fs.mkdir(own, { recursive: true });
    await fs.writeFile(path.join(own, "SKILL.md"), "# own");
    const r = runner({
      "skills list": ok({
        skills: [
          { name: "skill-a", source: "openclaw-bundled" },
          { name: "skill-b", source: "openclaw-bundled" },
          { name: "skill-c", source: "openclaw-bundled" },
          { name: "skill-own", source: "openclaw-workspace" },
        ],
      }),
      "skills info": (args) =>
        ok({ filePath: args[2] === "skill-own" ? path.join(own, "SKILL.md") : path.join(dir, args[2]!, "SKILL.md") }),
    });
    const sampler = createLedgerSampler({ run: r.run, store, now: () => 5_000, readFile: (p) => fs.readFile(p) });

    await sampler.stampMembers(manifest());

    const infoCalls = r.calls.filter((c) => c[0] === "skills" && c[1] === "info").map((c) => `${c[2]}@${c[c.length - 1]}`);
    expect(infoCalls.sort()).toEqual(["skill-a@atlas", "skill-own@atlas", "skill-own@vale"]);
    for (const member of ["atlas", "vale"]) {
      const skills = store.latestStamp(member)!.skills;
      expect(skills.map((x) => x.name)).toEqual(["skill-a", "skill-b", "skill-c", "skill-own"]);
      expect(skills.every((x) => typeof x.sha256 === "string" && x.sha256.length === 64)).toBe(true);
    }
    expect(store.latestStamp("atlas")!.skills).toEqual(store.latestStamp("vale")!.skills);
    expect(r.calls.filter((c) => c[0] === "skills" && c[1] === "list")).toHaveLength(2);
    store.close();
  });

  it("gives the same stamp id for identical skill state", async () => {
    const store = await tempLedger();
    const dir = await tempDir();
    const skillFile = path.join(dir, "SKILL.md");
    await fs.writeFile(skillFile, "# skill body");

    const r = runner({
      "skills list": ok({ skills: [{ name: "skill-a" }] }),
      "skills info": ok({ filePath: skillFile }),
    });
    const sampler = createLedgerSampler({ run: r.run, store, now: () => 1, readFile: (p) => fs.readFile(p) });

    const first = await sampler.stampMembers(manifest());
    const sampler2 = createLedgerSampler({ run: r.run, store, now: () => 9_999, readFile: (p) => fs.readFile(p) });
    const second = await sampler2.stampMembers(manifest());

    expect(second.atlas).toBe(first.atlas);
    expect(store.listStamps("atlas")).toHaveLength(1);
    store.close();
  });

  it("records sha256 null when a skill's info/hash cannot be resolved", async () => {
    const store = await tempLedger();
    const r = runner({
      "skills list": ok({ skills: [{ name: "skill-a" }] }),
      "skills info": fail("no such skill"),
    });
    const sampler = createLedgerSampler({ run: r.run, store, now: () => 1, readFile: async () => "" });

    await sampler.stampMembers(manifest());

    expect(store.latestStamp("atlas")!.skills).toEqual([{ name: "skill-a", sha256: null }]);
    store.close();
  });

  it("never touches the store or the runner when the store is unavailable", async () => {
    const dir = await tempDir();
    const badFile = path.join(dir, "not-a-database.sqlite");
    await fs.writeFile(badFile, "garbage");
    const store = openLedger(badFile, { logger: { error: () => {} } });
    const r = runner({ "skills list": ok({ skills: [] }) });
    const sampler = createLedgerSampler({ run: r.run, store, now: () => 1, readFile: async () => "" });

    const ids = await sampler.stampMembers(manifest());

    expect(ids).toEqual({});
    expect(r.calls).toHaveLength(0);
    store.close();
  });

  it("stampOncePerProcess stamps on the first call only and never throws", async () => {
    const store = await tempLedger();
    const r = runner({ "skills list": ok({ skills: [] }) });
    const sampler = createLedgerSampler({ run: r.run, store, now: () => 1, readFile: async () => "" });

    expect(await sampler.stampOncePerProcess(manifest())).toBe("stamped 2 member(s)");
    expect(store.listStamps()).toHaveLength(2);
    expect(await sampler.stampOncePerProcess(manifest())).toBeUndefined();
    expect(r.calls.filter((c) => c[0] === "skills" && c[1] === "list")).toHaveLength(2);

    const unreachable = async (): Promise<ClawCommandResult> => {
      throw new Error("gateway unreachable");
    };
    const failing = createLedgerSampler({ run: unreachable, store, now: () => 1, readFile: async () => "" });
    expect(await failing.stampOncePerProcess(manifest())).toBe("stamp failed: gateway unreachable");
    expect(await failing.stampOncePerProcess(manifest())).toBeUndefined();
    store.close();
  });

  it("stampOncePerProcess stamps each squad once", async () => {
    const store = await tempLedger();
    const r = runner({ "skills list": ok({ skills: [] }) });
    const sampler = createLedgerSampler({ run: r.run, store, now: () => 1, readFile: async () => "" });

    expect(await sampler.stampOncePerProcess(manifest())).toMatch(/^stamped /);
    expect(await sampler.stampOncePerProcess(manifest())).toBeUndefined();

    const beta = { ...manifest(), id: "squad-beta" } as SquadManifest;
    expect(await sampler.stampOncePerProcess(beta)).toMatch(/^stamped /);
    store.close();
  });
});

describe("the squad on a member's stamp", () => {
  /** A squad.json on disk, written through the manifest history as the tab and the CLI write it. */
  async function squadHome() {
    const manifestPath = path.join(await tempDir(), "delivery-team", "squad.json");
    await fs.mkdir(path.dirname(manifestPath), { recursive: true });
    const write = async (over: Record<string, unknown> = {}, at = Date.now()): Promise<SquadManifest> => {
      const parsed = parseSquadManifest({
        schemaVersion: 1,
        id: "delivery-team",
        sharedDir: "/s/shared",
        privateRoot: "/s/private",
        coordinator: { id: "atlas" },
        specialists: [{ id: "vale", domain: "delivery" }],
        ...over,
      });
      if (!parsed.ok) throw new Error(parsed.errors.join("; "));
      await writeManifestText(manifestPath, `${JSON.stringify(parsed.manifest, null, 2)}\n`, { actor: "cli" }, fs, () => new Date(at));
      return parsed.manifest;
    };
    return { manifestPath, write };
  }

  it("stampMembers records the squad's version and the manifest's digest and revision", async () => {
    const store = await tempLedger();
    const { manifestPath, write } = await squadHome();
    const squad = await write({ version: "1.4.0" });
    const r = runner({ "skills list": ok({ skills: [] }) });
    const sampler = createLedgerSampler({ run: r.run, store, now: () => 5_000, readFile: async () => "" });

    await sampler.stampMembers(squad, manifestPath);

    const expected = { version: "1.4.0", digest: manifestDigest(await fs.readFile(manifestPath, "utf8")), rev: 1 };
    expect(store.latestStamp("atlas")?.squad).toEqual(expected);
    expect(store.latestStamp("vale")?.squad).toEqual(expected);
    store.close();
  });

  it("stampMembers without a manifest file records no squad", async () => {
    const store = await tempLedger();
    const r = runner({ "skills list": ok({ skills: [] }) });
    const sampler = createLedgerSampler({ run: r.run, store, now: () => 5_000, readFile: async () => "" });
    await sampler.stampMembers(manifest(), path.join(await tempDir(), "gone", "squad.json"));
    expect(store.latestStamp("atlas")).toBeDefined();
    expect(store.latestStamp("atlas")?.squad).toBeUndefined();
    store.close();
  });

  it("stampOncePerProcess stamps a manifest that changed under its new revision, without reading skills again", async () => {
    const store = await tempLedger();
    const { manifestPath, write } = await squadHome();
    let at = 1_000;
    const r = runner({ "skills list": ok({ skills: [{ name: "skill-a" }] }), "skills info": ok({}) });
    const sampler = createLedgerSampler({ run: r.run, store, now: () => at, readFile: async () => "" });

    const first = await write({}, 500);
    expect(await sampler.stampOncePerProcess(first, manifestPath)).toBe("stamped 2 member(s)");
    expect(await sampler.stampOncePerProcess(first, manifestPath)).toBeUndefined();
    const hostCalls = r.calls.length;
    const before = store.latestStamp("atlas")!;
    expect(before.squad).toMatchObject({ version: "0.1.0", rev: 1 });

    const second = await write({ version: "0.2.0" }, 2_000);
    at = 3_000;
    expect(await sampler.stampOncePerProcess(second, manifestPath)).toBe("stamped 2 member(s) at version 0.2.0");
    const after = store.latestStamp("atlas")!;
    expect(after.id).not.toBe(before.id);
    expect(after.at).toBe(2_000);
    expect(after.squad).toEqual({ version: "0.2.0", digest: manifestDigest(await fs.readFile(manifestPath, "utf8")), rev: 2 });
    expect(after.skills).toEqual(before.skills);
    expect(r.calls).toHaveLength(hostCalls);

    expect(await sampler.stampOncePerProcess(second, manifestPath)).toBeUndefined();
    expect(await sampler.stampOncePerProcess({ ...second }, manifestPath)).toBeUndefined();
    expect(store.listStamps("atlas")).toHaveLength(2);
    expect(store.listStamps("vale")).toHaveLength(2);
    store.close();
  });

  it("stamps the version the manifest on disk names when the manifest it is handed is older", async () => {
    const store = await tempLedger();
    const { manifestPath, write } = await squadHome();
    let at = 1_000;
    const r = runner({ "skills list": ok({ skills: [] }) });
    const sampler = createLedgerSampler({ run: r.run, store, now: () => (at += 1_000), readFile: async () => "" });
    const first = await write();
    await sampler.stampOncePerProcess(first, manifestPath);

    await write({ version: "0.2.0" });
    await sampler.stampOncePerProcess({ ...first }, manifestPath);

    expect(store.latestStamp("atlas")?.squad).toEqual({ version: "0.2.0", digest: manifestDigest(await fs.readFile(manifestPath, "utf8")), rev: 2 });
    store.close();
  });

  it("counts under the first revision again once an edit made outside the history is taken back", async () => {
    const store = await tempLedger();
    const { manifestPath, write } = await squadHome();
    let at = 1_000;
    const r = runner({ "skills list": ok({ skills: [] }) });
    const sampler = createLedgerSampler({ run: r.run, store, now: () => (at += 1_000), readFile: async () => "" });
    const first = await write();
    const original = await fs.readFile(manifestPath, "utf8");
    await sampler.stampOncePerProcess(first, manifestPath);
    const firstStamp = store.latestStamp("atlas")!;

    await fs.writeFile(manifestPath, `${JSON.stringify({ ...first, name: "Edited by hand" }, null, 2)}\n`);
    await sampler.stampOncePerProcess({ ...first, name: "Edited by hand" }, manifestPath);
    expect(store.latestStamp("atlas")?.squad?.rev).toBe(2);

    await fs.writeFile(manifestPath, original);
    await sampler.stampOncePerProcess({ ...first }, manifestPath);
    const back = store.latestStamp("atlas")!;
    expect(back.squad).toEqual(firstStamp.squad);
    expect(back.id).not.toBe(firstStamp.id);
    expect(back.at).toBeGreaterThan(firstStamp.at);
    expect(store.listStamps("atlas")).toHaveLength(3);
    store.close();
  });
});
