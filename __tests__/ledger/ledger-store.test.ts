import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { resolveStateDir } from "../../api.js";
import { DatabaseSync } from "node:sqlite";
import {
  openLedger,
  resolveLedgerPath,
  type LedgerAgentRun,
  type LedgerRun,
  type LedgerStampInput,
  type SkillStamp,
} from "../../src/ledger/store.js";

const roots: string[] = [];
async function tempDir(): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-ledger-")));
  roots.push(dir);
  return dir;
}
afterEach(async () => {
  while (roots.length) {
    const dir = roots.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

function run(overrides: Partial<LedgerRun> = {}): LedgerRun {
  return {
    cardId: "card-1",
    member: "member-one",
    status: "completed",
    tokens: 100,
    sampledAt: 1_000,
    ...overrides,
  };
}

function stamp(overrides: Partial<LedgerStampInput> = {}): LedgerStampInput {
  const skills: SkillStamp[] = [{ name: "skill-a", sha256: "aaa" }];
  return { member: "member-one", at: 1_000, skills, ...overrides };
}

function agentRun(overrides: Partial<LedgerAgentRun> = {}): LedgerAgentRun {
  return {
    runId: "run-1",
    member: "member-one",
    startedAt: 1_000,
    endedAt: 2_000,
    success: true,
    inputTokens: 10,
    outputTokens: 5,
    tokens: 15,
    calls: 1,
    ...overrides,
  };
}

describe("openLedger", () => {
  it("commits valid samples on both sides of a bad card in one batch", () => {
    const ledger = openLedger(":memory:");
    const failures = ledger.recordSamples([
      run({ cardId: "first" }),
      run({ cardId: "invalid", sampledAt: Number.NaN }),
      run({ cardId: "last" }),
    ]);
    expect([...failures.keys()]).toEqual(["invalid"]);
    expect(ledger.listRuns().map((row) => row.cardId).sort()).toEqual(["first", "last"]);
    ledger.close();
  });

  it("scopes records by end time, board and membership of unscoped cards", () => {
    const ledger = openLedger(":memory:");
    ledger.recordRun(run({ cardId: "old", boardId: "one", completedAt: 1_000, sampledAt: 2_000 }));
    ledger.recordRun(run({ cardId: "recent", boardId: "one", sampledAt: 2_000 }));
    ledger.recordRun(run({ cardId: "foreign", boardId: "two", sampledAt: 2_000 }));
    ledger.recordRun(run({ cardId: "legacy", sampledAt: 2_000 }));
    ledger.recordRun(run({ cardId: "missing", sampledAt: 2_000 }));
    const records = { boardId: "one", since: 2_000, boardCards: ["foreign", "legacy"] };
    expect(ledger.listRuns({ records }).map((row) => row.cardId).sort()).toEqual(["legacy", "recent"]);
    expect(ledger.listRuns({ cardIds: [] })).toEqual([]);
    expect(ledger.countRuns()).toBe(5);
    ledger.close();
  });

  it("limits the panel to this board and roster while preserving open runs and older stamp history", async () => {
    const ledger = openLedger(path.join(await tempDir(), "ledger.sqlite"));
    const old = ledger.recordStamp(stamp());
    const current = ledger.recordStamp(stamp({ at: 2_000, skills: [] }));
    expect(ledger.listStamps("member-one", 1)).toEqual([current]);
    ledger.recordRun(run({ cardId: "open", sampledAt: 3_000, status: "running" }));
    ledger.recordRun(run({ cardId: "old", completedAt: 1_010, stampId: old.id }));
    ledger.recordRun(run({ cardId: "retained", completedAt: 2_010, stampId: current.id, boardId: "one" }));
    ledger.recordRun(run({ cardId: "other-board", boardId: "two", completedAt: 3_000 }));
    ledger.recordRun(run({ cardId: "other-member", member: "two", completedAt: 3_000 }));
    const panel = { members: ["member-one"], boardId: "one", since: 3_000, stampIds: [current.id] };
    expect(ledger.listRuns({ panel }).map((row) => row.cardId)).toEqual(["open", "retained"]);
    expect(ledger.listRuns({ panel: { ...panel, members: [] } })).toEqual([]);
    ledger.close();
  });

  it("upserting a run twice by card id keeps one row with the newer values", async () => {
    const dir = await tempDir();
    const ledger = openLedger(path.join(dir, "ledger.sqlite"));
    expect(ledger.unavailable).toBeUndefined();

    ledger.recordRun(run({ status: "running", tokens: 10, completedAt: undefined }));
    ledger.recordRun(run({ status: "completed", tokens: 250, completedAt: 2_000 }));

    expect(ledger.listRuns({ member: "member-one" })).toHaveLength(1);
    expect(ledger.getRun("card-1")).toEqual(
      expect.objectContaining({ status: "completed", tokens: 250, completedAt: 2_000 }),
    );
    ledger.close();
  });

  it("dedupes stamps by identical state and keeps the earliest `at`", async () => {
    const dir = await tempDir();
    const ledger = openLedger(path.join(dir, "ledger.sqlite"));

    const first = ledger.recordStamp(stamp({ at: 1_000 }));
    const second = ledger.recordStamp(stamp({ at: 2_000 }));

    expect(second.id).toBe(first.id);
    expect(ledger.listStamps("member-one")).toHaveLength(1);
    expect(ledger.listStamps("member-one")[0]!.at).toBe(1_000);
    ledger.close();
  });

  it("gives a different stamp id for a different skill state", async () => {
    const dir = await tempDir();
    const ledger = openLedger(path.join(dir, "ledger.sqlite"));

    const before = ledger.recordStamp(stamp({ at: 1_000 }));
    const after = ledger.recordStamp(
      stamp({ at: 2_000, skills: [{ name: "skill-a", sha256: "bbb" }] }),
    );

    expect(after.id).not.toBe(before.id);
    expect(ledger.listStamps("member-one")).toHaveLength(2);
    ledger.close();
  });

  it("latestStamp returns the most recent stamp for a member", async () => {
    const dir = await tempDir();
    const ledger = openLedger(path.join(dir, "ledger.sqlite"));

    ledger.recordStamp(stamp({ at: 1_000 }));
    const latest = ledger.recordStamp(stamp({ at: 2_000, skills: [{ name: "skill-a", sha256: "ccc" }] }));

    expect(ledger.latestStamp("member-one")).toEqual(latest);
    expect(ledger.latestStamp("member-nobody")).toBeUndefined();
    ledger.close();
  });

  it("listRuns filters by member and since", async () => {
    const dir = await tempDir();
    const ledger = openLedger(path.join(dir, "ledger.sqlite"));

    ledger.recordRun(run({ cardId: "card-1", member: "member-one", completedAt: 1_000 }));
    ledger.recordRun(run({ cardId: "card-2", member: "member-one", completedAt: 3_000 }));
    ledger.recordRun(run({ cardId: "card-3", member: "member-two", completedAt: 5_000 }));

    const memberOne = ledger.listRuns({ member: "member-one" });
    expect(memberOne.map((r) => r.cardId).sort()).toEqual(["card-1", "card-2"]);

    const since = ledger.listRuns({ member: "member-one", since: 2_000 });
    expect(since.map((r) => r.cardId)).toEqual(["card-2"]);

    expect(ledger.listRuns().map((r) => r.cardId).sort()).toEqual(["card-1", "card-2", "card-3"]);
    ledger.close();
  });

  it("reopening the same path keeps prior data", async () => {
    const dir = await tempDir();
    const file = path.join(dir, "ledger.sqlite");

    const first = openLedger(file);
    first.recordRun(run());
    first.recordStamp(stamp());
    first.close();

    const second = openLedger(file);
    expect(second.getRun("card-1")).toEqual(expect.objectContaining({ cardId: "card-1" }));
    expect(second.listStamps("member-one")).toHaveLength(1);
    second.close();
  });

  it("an unreadable/unopenable path reports unavailable instead of throwing", async () => {
    const dir = await tempDir();
    const file = path.join(dir, "not-a-database.sqlite");
    await fs.writeFile(file, "this is not a sqlite file, just garbage bytes");

    const errors: string[] = [];
    let ledger: ReturnType<typeof openLedger> | undefined;
    expect(() => {
      ledger = openLedger(file, { logger: { error: (message) => errors.push(message) } });
    }).not.toThrow();

    expect(ledger!.unavailable).toBeTruthy();
    expect(errors).toHaveLength(1);

    // Every method is a safe no-op rather than throwing.
    expect(() => ledger!.recordRun(run())).not.toThrow();
    expect(ledger!.getRun("card-1")).toBeUndefined();
    expect(ledger!.listRuns()).toEqual([]);
    expect(ledger!.listStamps()).toEqual([]);
    expect(ledger!.latestStamp("member-one")).toBeUndefined();
    const computed = ledger!.recordStamp(stamp());
    expect(computed.id).toBeTruthy();
    expect(() => ledger!.recordAgentRun(agentRun())).not.toThrow();
    expect(ledger!.listAgentRuns()).toEqual([]);
    expect(ledger!.usageByMember(0)).toEqual({});
    expect(ledger!.listSkillChanges(["member-one"])).toEqual([]);
    expect(ledger!.recordGuardDenials([])).toBe(0);
    expect(ledger!.listGuardDenials(["member-one"], 0)).toEqual([]);
    expect(ledger!.listWorkflowApprovals({ squad: "squad-alpha" })).toEqual([]);
    expect(ledger!.listWorkflowGrades()).toEqual([]);
    expect(ledger!.getWorkflowGrade("grade-1")).toBeUndefined();
    expect(ledger!.notificationState()).toBeUndefined();
    expect(ledger!.workflowAuditHistory("squad-alpha", 0)).toBeUndefined();
    expect(errors).toHaveLength(1);
    ledger!.close();
  });
});

describe("agent_runs", () => {
  it("adds attribution and tool counts to an existing ledger without inventing them for older runs", async () => {
    const file = path.join(await tempDir(), "ledger.sqlite");
    const previous = new DatabaseSync(file);
    previous.exec(`
      CREATE TABLE agent_runs (
        run_id TEXT PRIMARY KEY, member TEXT NOT NULL, session_key TEXT,
        model TEXT, provider TEXT, started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL,
        duration_ms INTEGER, success INTEGER NOT NULL, error TEXT, input_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL, tokens INTEGER NOT NULL, calls INTEGER NOT NULL
      );
      INSERT INTO agent_runs (run_id, member, started_at, ended_at, success, input_tokens, output_tokens, tokens, calls)
        VALUES ('run-1', 'member-one', 1000, 2000, 1, 10, 5, 15, 1);
    `);
    previous.close();
    const ledger = openLedger(file);
    expect(ledger.listAgentRuns()).toEqual([agentRun()]);
    const live = agentRun({ runId: "run-2", squadId: "crew", profileId: "scout", toolCalls: 0 });
    ledger.recordAgentRun(live);
    ledger.close();
    const reopened = openLedger(file);
    expect(reopened.listAgentRuns({ squadId: "crew", profileId: "scout" })).toEqual([live]);
    reopened.close();
  });

  it("keeps the latest member model without attributing a mixed session to it", () => {
    const ledger = openLedger(":memory:");
    ledger.recordAgentRun(agentRun({ runId: "a", sessionKey: "s", endedAt: 1, provider: "remote", model: "same" }));
    expect(ledger.usageBySession(["s"]).get("s")?.model).toBe("remote/same");
    ledger.recordAgentRun(agentRun({ runId: "b", sessionKey: "s", endedAt: 2, provider: "llama-cpp", model: "same" }));
    expect(ledger.usageByMember(0)["member-one"]?.model).toBe("llama-cpp/same");
    expect(ledger.usageBySession(["s"]).get("s")).toMatchObject({ model: "unknown", tokens: 30 });
    ledger.close();
  });

  it("compares canonically equivalent provider spellings before attributing usage", () => {
    const ledger = openLedger(":memory:");
    ledger.recordAgentRun(agentRun({ runId: "a", sessionKey: "s", provider: " OpenAI ", model: "model-a" }));
    ledger.recordAgentRun(agentRun({ runId: "b", sessionKey: "s", provider: "openai", model: "model-a" }));
    expect(ledger.usageBySession(["s"]).get("s")).toMatchObject({ model: "openai/model-a", tokens: 30 });
    ledger.recordAgentRun(agentRun({ runId: "c", sessionKey: "s", model: "model-a" }));
    expect(ledger.usageBySession(["s"]).get("s")).toMatchObject({ model: "unknown", tokens: 45 });
    ledger.close();
  });

  it("limits token windows and the latest model to the requested roster and time range", () => {
    const ledger = openLedger(":memory:");
    ledger.recordAgentRun(agentRun({ runId: "old", endedAt: 999, model: "old" }));
    ledger.recordAgentRun(agentRun({ runId: "week", endedAt: 1_000, model: "used" }));
    ledger.recordAgentRun(agentRun({ runId: "day", endedAt: 2_000 }));
    ledger.recordAgentRun(agentRun({ runId: "other", member: "member-two", endedAt: 3_000 }));
    expect(ledger.usageByMember(1_000, { members: [], tokenWindows: [] })).toEqual({});
    expect(ledger.usageByMember(1_000, { members: ["member-one"], tokenWindows: [1_000, 2_000, 3_000] })).toEqual({
      "member-one": { runs: 2, tokens: 30, inputTokens: 20, outputTokens: 10, lastActivityAt: 2_000, model: "used", tokensBySince: { 2000: 15, 3000: 0 } },
    });
    ledger.close();
  });

  it("recordAgentRun upserts by runId, keeping one row with the newer values", async () => {
    const dir = await tempDir();
    const ledger = openLedger(path.join(dir, "ledger.sqlite"));

    ledger.recordAgentRun(agentRun({ runId: "run-1", tokens: 15, calls: 1 }));
    ledger.recordAgentRun(agentRun({ runId: "run-1", tokens: 42, calls: 2, success: false, error: "boom" }));

    const rows = ledger.listAgentRuns({ member: "member-one" });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(expect.objectContaining({ runId: "run-1", tokens: 42, calls: 2, success: false, error: "boom" }));
    ledger.close();
  });

  it("listAgentRuns filters by member, sessionKey and since", async () => {
    const dir = await tempDir();
    const ledger = openLedger(path.join(dir, "ledger.sqlite"));

    ledger.recordAgentRun(agentRun({ runId: "r1", member: "member-one", sessionKey: "s1", endedAt: 1_000 }));
    ledger.recordAgentRun(agentRun({ runId: "r2", member: "member-one", sessionKey: "s2", endedAt: 3_000 }));
    ledger.recordAgentRun(agentRun({ runId: "r3", member: "member-two", sessionKey: "s1", endedAt: 5_000 }));

    expect(ledger.listAgentRuns({ member: "member-one" }).map((r) => r.runId).sort()).toEqual(["r1", "r2"]);
    expect(ledger.listAgentRuns({ sessionKey: "s1" }).map((r) => r.runId).sort()).toEqual(["r1", "r3"]);
    expect(ledger.listAgentRuns({ since: 2_000 }).map((r) => r.runId).sort()).toEqual(["r2", "r3"]);
    ledger.close();
  });

  it("usageByMember sums only runs with endedAt >= since", async () => {
    const dir = await tempDir();
    const ledger = openLedger(path.join(dir, "ledger.sqlite"));

    ledger.recordAgentRun(agentRun({ runId: "r1", member: "member-one", inputTokens: 10, outputTokens: 5, tokens: 15, endedAt: 1_000, model: "m1" }));
    ledger.recordAgentRun(agentRun({ runId: "r2", member: "member-one", inputTokens: 20, outputTokens: 8, tokens: 28, endedAt: 3_000, model: "m2" }));
    ledger.recordAgentRun(agentRun({ runId: "r3", member: "member-two", inputTokens: 1, outputTokens: 1, tokens: 2, endedAt: 4_000 }));

    const usage = ledger.usageByMember(2_000);
    expect(usage["member-one"]).toEqual({ tokens: 28, inputTokens: 20, outputTokens: 8, runs: 1, lastActivityAt: 3_000, model: "m2" });
    expect(usage["member-two"]).toEqual({ tokens: 2, inputTokens: 1, outputTokens: 1, runs: 1, lastActivityAt: 4_000, model: undefined });
    ledger.close();
  });

  it("creates exactly the current tables", async () => {
    const file = path.join(await tempDir(), "ledger.sqlite");
    const ledger = openLedger(file);
    ledger.listGuardDenials(["x"], 0);
    ledger.close();
    const reopened = new DatabaseSync(file);
    const tables = (reopened.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((t) => t.name);
    reopened.close();
    expect(tables).toEqual(["agent_runs", "card_branches", "guard_denials", "review_outcomes", "runs", "skill_changes", "stamp_squads", "stamps", "workflow_approvals", "workflow_grades"]);
  });

  it("keeps one row per card branch and replaces it whole when its review moves on", async () => {
    const ledger = openLedger(path.join(await tempDir(), "ledger.sqlite"));
    const open = {
      cardId: "c1", squad: "crew", project: "web", member: "ana", title: "Add a note", repo: "/work/web", branch: "squad/ana/add-a-note-1", base: "main",
      worktree: "/work/web/.worktrees/ana-add-a-note-1", state: "open" as const, comments: [], files: [], createdAt: 1, updatedAt: 1,
    };
    ledger.saveCardBranch(open);
    ledger.saveCardBranch({ ...open, cardId: "c2", squad: "other", branch: "squad/bo/fix-2" });
    const passed = { ...open, state: "passed" as const, priority: "P1" as const, summary: "Adds the note the docs page links to.", files: ["notes.txt"], comments: [{ file: "notes.txt", line: 2, body: "Good." }], updatedAt: 9 };
    ledger.saveCardBranch(passed);

    expect(ledger.listCardBranches({ squad: "crew" })).toEqual([passed]);
    expect(ledger.listCardBranches({ cardId: "c2" }).map((row) => row.branch)).toEqual(["squad/bo/fix-2"]);
    expect(ledger.listCardBranches({ squad: "crew", branch: "squad/bo/fix-2" })).toEqual([]);
    expect(ledger.listCardBranches()).toHaveLength(2);
    ledger.close();
  });

  it("lists recorded workflow approvals oldest first", async () => {
    const file = path.join(await tempDir(), "ledger.sqlite");
    const ledger = openLedger(file);
    const row = { squad: "crew", workflow: "ship", run: 1, step: "release", via: "tab" as const, requested_by: null, binding: "held-version" };
    ledger.recordWorkflowApproval({ ...row, decision: "approved", at: 2 });
    ledger.recordWorkflowApproval({ ...row, decision: "denied", at: 1 });
    ledger.recordWorkflowApproval({ ...row, run: 2, decision: "approved", at: 3 });
    expect(ledger.listWorkflowApprovals({ squad: "crew", workflow: "ship", run: 1 })).toEqual([
      { ...row, id: expect.any(String), decision: "denied", at: 1 },
      { ...row, id: expect.any(String), decision: "approved", at: 2 },
    ]);
    expect(ledger.listWorkflowApprovals({ squad: "crew" })).toHaveLength(3);
    ledger.close();
  });
});

describe("skill changes", () => {
  const row = (id: string, agentId: string, occurredAt: string, action = "updated") => ({
    id,
    agentId,
    skillName: "triage",
    action,
    source: "workshop",
    occurredAt,
  });

  it("one row per change id: a repeated delivery updates the row", async () => {
    const ledger = openLedger(path.join(await tempDir(), "ledger.sqlite"));
    ledger.recordSkillChange(row("c1", "member-one", "2026-09-22T00:00:00.000Z", "created"));
    ledger.recordSkillChange(row("c1", "member-one", "2026-09-22T00:00:00.000Z", "updated"));

    expect(ledger.listSkillChanges(["member-one"])).toEqual([row("c1", "member-one", "2026-09-22T00:00:00.000Z", "updated")]);
    ledger.close();
  });

  it("lists newest first, only for the given members, up to the limit", async () => {
    const ledger = openLedger(path.join(await tempDir(), "ledger.sqlite"));
    ledger.recordSkillChange(row("c1", "atlas", "2026-09-22T00:00:00.000Z"));
    ledger.recordSkillChange(row("c2", "atlas", "2026-09-22T02:00:00.000Z"));
    ledger.recordSkillChange(row("c3", "vale", "2026-09-22T01:00:00.000Z"));

    expect(ledger.listSkillChanges(["atlas"]).map((r) => r.id)).toEqual(["c2", "c1"]);
    expect(ledger.listSkillChanges(["atlas", "vale"], 2).map((r) => r.id)).toEqual(["c2", "c3"]);
    expect(ledger.listSkillChanges([])).toEqual([]);
    ledger.close();
  });

});

describe("resolveLedgerPath", () => {
  it("keeps an operator-configured path", () => {
    expect(resolveLedgerPath({ ledgerPath: "/srv/ledger.sqlite" })).toBe("/srv/ledger.sqlite");
  });

  it("defaults under the resolved state dir", () => {
    expect(resolveLedgerPath({})).toBe(
      path.join(resolveStateDir(), "clawsquads", "ledger.sqlite"),
    );
  });
});

describe("guard denials", () => {
  const row = { member: "member-one", sandbox: "sbx", sessionKey: "agent:member-one:main", at: 1_000, binary: "/usr/bin/curl", host: "example.com", port: 443, reason: "transparent_tcp_policy_denied" };

  it("stores a repeated read once", async () => {
    const ledger = openLedger(path.join(await tempDir(), "ledger.sqlite"));
    ledger.recordGuardDenials([row]);
    ledger.recordGuardDenials([row]);
    expect(ledger.listGuardDenials(["member-one"], 0)).toEqual([{ ...row, id: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
    ledger.close();
  });

  it("lists the given members' rows from a time on, newest first", async () => {
    const ledger = openLedger(path.join(await tempDir(), "ledger.sqlite"));
    ledger.recordGuardDenials([row, { ...row, at: 3_000 }, { ...row, at: 2_000 }, { ...row, at: 4_000, member: "member-two" }]);
    expect(ledger.listGuardDenials(["member-one"], 2_000).map((r) => r.at)).toEqual([3_000, 2_000]);
    ledger.close();
  });

  it("decides only one member's host and port, and the decision survives reopening", async () => {
    const file = path.join(await tempDir(), "ledger.sqlite");
    const ledger = openLedger(file);
    ledger.recordGuardDenials([row, { ...row, at: 2_000 }, { ...row, at: 3_000, port: 80 }, { ...row, at: 4_000, host: "other.example" }, { ...row, at: 5_000, member: "member-two" }]);
    expect(ledger.decideGuardDenials({ member: "member-one", host: "example.com", port: 443 }, "allowed-once", 9_000)).toBe(2);
    expect(ledger.decideGuardDenials({ member: "member-one", host: "example.com", port: 443 }, "allowed-always", 9_500)).toBe(0);
    ledger.close();
    const rows = openLedger(file).listGuardDenials(["member-one", "member-two"], 0);
    expect(rows.map((r) => [r.at, r.decision, r.decidedAt])).toEqual([
      [5_000, undefined, undefined],
      [4_000, undefined, undefined],
      [3_000, undefined, undefined],
      [2_000, "allowed-once", 9_000],
      [1_000, "allowed-once", 9_000],
    ]);
  });
});

describe("the squad of a stamp", () => {
  const squad = { version: "0.2.0", digest: "a".repeat(64), rev: 4 };

  it("is kept with the stamp and read back from the file", async () => {
    const dir = await tempDir();
    const file = path.join(dir, "ledger.sqlite");
    const ledger = openLedger(file);
    const recorded = ledger.recordStamp(stamp({ at: 1_000, squad }));
    expect(recorded.squad).toEqual(squad);
    expect(ledger.latestStamp("member-one")).toEqual(recorded);
    ledger.close();

    const again = openLedger(file);
    expect(again.listStamps()).toEqual([recorded]);
    expect(again.listStamps("member-one")).toEqual([recorded]);
    again.close();
  });

  it("gives one stamp per manifest revision for the same skills", async () => {
    const dir = await tempDir();
    const ledger = openLedger(path.join(dir, "ledger.sqlite"));
    const bare = ledger.recordStamp(stamp({ at: 1_000 }));
    const first = ledger.recordStamp(stamp({ at: 2_000, squad }));
    const same = ledger.recordStamp(stamp({ at: 3_000, squad }));
    const restored = ledger.recordStamp(stamp({ at: 4_000, squad: { ...squad, rev: 6 } }));

    expect(bare.squad).toBeUndefined();
    expect(same).toEqual(first);
    expect(new Set([bare.id, first.id, restored.id]).size).toBe(3);
    expect(ledger.listStamps("member-one").map((entry) => entry.squad?.rev)).toEqual([undefined, 4, 6]);
    expect(ledger.latestStamp("member-one")?.squad).toEqual({ ...squad, rev: 6 });
    ledger.close();
  });

  it("gives a state that comes back after another one a new stamp, so its earlier runs stay apart", async () => {
    const dir = await tempDir();
    const ledger = openLedger(path.join(dir, "ledger.sqlite"));
    const first = ledger.recordStamp(stamp({ at: 1_000, squad }));
    const second = ledger.recordStamp(stamp({ at: 2_000, squad: { ...squad, rev: 5 } }));

    const back = ledger.recordStamp(stamp({ at: 3_000, squad }));
    expect(back).toEqual({ ...first, id: back.id, at: 3_000 });
    expect(new Set([first.id, second.id, back.id]).size).toBe(3);
    expect(ledger.latestStamp("member-one")).toEqual(back);
    expect(ledger.recordStamp(stamp({ at: 4_000, squad }))).toEqual(back);
    expect(ledger.listStamps("member-one")).toEqual([first, second, back]);

    const skillsBack = ledger.recordStamp(stamp({ at: 5_000, skills: [{ name: "skill-z", sha256: "zzz" }] }));
    ledger.recordStamp(stamp({ at: 6_000, squad }));
    const skillsAgain = ledger.recordStamp(stamp({ at: 7_000, skills: [{ name: "skill-z", sha256: "zzz" }] }));
    expect(skillsAgain.id).not.toBe(skillsBack.id);
    expect(skillsAgain.skills).toEqual(skillsBack.skills);
    ledger.close();
  });

  it("keeps each distinct transition even when the changes share a timestamp", async () => {
    const dir = await tempDir();
    const ledger = openLedger(path.join(dir, "ledger.sqlite"));
    const first = stamp({ squad });
    const other = stamp({ squad: { ...squad, rev: 5 } });

    const stamps = [first, other, first, other, first].map((entry) => ledger.recordStamp(entry));
    expect(new Set(stamps.map(({ id }) => id)).size).toBe(5);
    expect(ledger.recordStamp(first)).toEqual(stamps[4]);
    expect(ledger.listStamps("member-one")).toEqual(stamps);
    expect(ledger.latestStamp("member-one")).toEqual(stamps[4]);
    ledger.close();
  });

  it("is on the stamp a ledger that could not open computes", async () => {
    const dir = await tempDir();
    const file = path.join(dir, "not-a-database.sqlite");
    await fs.writeFile(file, "this is not a sqlite file, just garbage bytes");
    const ledger = openLedger(file, { logger: { error: () => {} } });
    expect(ledger.unavailable).toBeTruthy();
    expect(ledger.recordStamp(stamp({ squad })).squad).toEqual(squad);
    ledger.close();
  });
});
