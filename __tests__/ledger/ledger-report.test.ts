import { describe, expect, it } from "vitest";

import { byStamp, compareStamps, summarize, type StampSummary } from "../../src/ledger/report.js";
import type { LedgerRun, LedgerStamp } from "../../src/ledger/store.js";

let cardSeq = 0;
function mkRun(overrides: Partial<LedgerRun> = {}): LedgerRun {
  cardSeq += 1;
  return {
    cardId: `card-${cardSeq}`,
    member: "atlas",
    status: "completed",
    tokens: 100,
    sampledAt: 1_000,
    ...overrides,
  };
}

function mkStamp(overrides: Partial<LedgerStamp> = {}): LedgerStamp {
  return {
    id: "stamp",
    member: "atlas",
    at: 1_000,
    skills: [{ name: "s1", sha256: "x" }],
    skillsDigest: "digest",
    ...overrides,
  };
}

// atlas: stamp-a (4 runs, 3 completed) then stamp-b (4 runs, all completed, fewer tokens) — a clear
// "better" pair for compareStamps.
const stampA = mkStamp({ id: "stamp-a", member: "atlas", at: 1_000, skillsDigest: "digestA" });
const stampB = mkStamp({
  id: "stamp-b",
  member: "atlas",
  at: 2_000,
  skillsDigest: "digestB",
  skills: [{ name: "s1", sha256: "x" }, { name: "s2", sha256: "y" }],
});
const atlasRuns: LedgerRun[] = [
  mkRun({ member: "atlas", stampId: stampA.id, status: "completed", tokens: 100, cost: 1.0, durationMs: 1000, toolCalls: 2, completedAt: 1100 }),
  mkRun({ member: "atlas", stampId: stampA.id, status: "completed", tokens: 200, cost: 2.0, durationMs: 2000, toolCalls: 4, completedAt: 1200 }),
  mkRun({ member: "atlas", stampId: stampA.id, status: "failed", tokens: 150, cost: 1.5, durationMs: 1500, toolCalls: 3, completedAt: 1300 }),
  mkRun({ member: "atlas", stampId: stampA.id, status: "completed", tokens: 50, cost: 0.5, durationMs: 500, toolCalls: 1, completedAt: 1400 }),
  mkRun({ member: "atlas", stampId: stampB.id, status: "completed", tokens: 80, cost: 0.8, durationMs: 800, toolCalls: 2, completedAt: 2100 }),
  mkRun({ member: "atlas", stampId: stampB.id, status: "completed", tokens: 90, cost: 0.9, durationMs: 900, toolCalls: 2, completedAt: 2200 }),
  mkRun({ member: "atlas", stampId: stampB.id, status: "completed", tokens: 70, cost: 0.7, durationMs: 700, toolCalls: 1, completedAt: 2300 }),
  mkRun({ member: "atlas", stampId: stampB.id, status: "completed", tokens: 60, cost: 0.6, durationMs: 600, toolCalls: 1, completedAt: 2400 }),
];

describe("summarize", () => {
  it("aggregates one member's runs and totals across the given window", () => {
    const result = summarize(atlasRuns, [stampA, stampB]);
    expect(result.totals).toEqual({ runs: 8, completed: 7, failed: 1, tokens: 800, cost: 8, missingCost: 0 });
    expect(result.members).toHaveLength(1);
    const atlas = result.members[0]!;
    expect(atlas.member).toBe("atlas");
    expect(atlas.runs).toBe(8);
    expect(atlas.completed).toBe(7);
    expect(atlas.failed).toBe(1);
    expect(atlas.tokens).toBe(800);
    expect(atlas.tokensPerRun).toBe(100);
    expect(atlas.cost).toBe(8);
    expect(atlas.costPerRun).toBe(1);
    expect(atlas.missingCost).toBe(0);
    expect(atlas.toolCallsPerRun).toBe(2);
  });

  it("picks the latest stamp per member regardless of the run window", () => {
    const result = summarize(atlasRuns, [stampB, stampA]);
    expect(result.members[0]!.latestStamp).toEqual({ id: "stamp-b", at: 2_000, skills: 2 });
  });

  it("sorts members alphabetically", () => {
    const runs = [mkRun({ member: "vale" }), mkRun({ member: "atlas" }), mkRun({ member: "nova" })];
    expect(summarize(runs, []).members.map((m) => m.member)).toEqual(["atlas", "nova", "vale"]);
  });

  it("filters by --since/--until on completion time", () => {
    const result = summarize(atlasRuns, [stampA, stampB], { since: 2_000 });
    expect(result.totals.runs).toBe(4);
    const result2 = summarize(atlasRuns, [stampA, stampB], { since: 1_000, until: 1_350 });
    expect(result2.totals.runs).toBe(3);
  });

  it("nulls cost (member and totals) as soon as one run in the bucket has missing cost", () => {
    const runs = [
      mkRun({ member: "nova", cost: 5, missingCost: false }),
      mkRun({ member: "nova", cost: null, missingCost: true }),
    ];
    const result = summarize(runs, []);
    const nova = result.members[0]!;
    expect(nova.cost).toBeNull();
    expect(nova.costPerRun).toBeNull();
    expect(nova.missingCost).toBe(1);
    expect(result.totals.cost).toBeNull();
    expect(result.totals.missingCost).toBe(1);
  });

  it("classifies local vs cloud runs and computes localSharePct when includeRouting is set", () => {
    const runs = [
      mkRun({ member: "atlas", model: "mlx/qwen3-8b", tokens: 300 }),
      mkRun({ member: "brick", model: "ollama/nemotron-mini", tokens: 200 }),
      mkRun({ member: "hawk", model: "anthropic/claude-sonnet-4", tokens: 500 }),
      mkRun({ member: "hawk", model: "nvidia/nemotron", tokens: 200 }),
      mkRun({ member: "scout", tokens: 100 }),
    ];
    const result = summarize(runs, [], { includeRouting: true });
    expect(result.routing).toEqual({
      localRuns: 2,
      cloudRuns: 2,
      unknownRuns: 1,
      localSharePct: 50,
      localTokens: 500,
      cloudTokens: 700,
    });
  });

  it("prefers native endpoint locality, keeping unknown and missing catalog entries unclassified", () => {
    const runs = ["llama-cpp/a", "custom/b", "ollama/c", "local/d", "bare"].map((model) => mkRun({ model, tokens: 10 }));
    const modelLocality = new Map([["llama-cpp/a", false], ["custom/b", true], ["ollama/c", null]]);
    expect(summarize(runs, [], { modelLocality }).routing).toMatchObject({
      localRuns: 1, cloudRuns: 1, unknownRuns: 3, localTokens: 10, cloudTokens: 10,
    });
    expect(summarize(runs, [], { includeRouting: true }).routing).toMatchObject({
      localRuns: 3, cloudRuns: 1, unknownRuns: 1,
    });
  });
});

describe("byStamp", () => {
  it("carries the squad a stamp was taken in", () => {
    const squad = { version: "0.3.0", digest: "c".repeat(64), rev: 7 };
    const series = byStamp(atlasRuns, [stampA, { ...stampB, squad }], "atlas");
    expect(series.map((entry) => entry.squad)).toEqual([undefined, squad]);
  });

  it("orders by `at` regardless of input order, and aggregates each stamp's own runs", () => {
    const series = byStamp(atlasRuns, [stampB, stampA], "atlas");
    expect(series.map((s) => s.stampId)).toEqual(["stamp-a", "stamp-b"]);

    const a = series[0]!;
    expect(a).toMatchObject({ stampId: "stamp-a", at: 1_000, skillsDigest: "digestA", runs: 4, completed: 3 });
    expect(a.successRate).toBe(75);
    expect(a.tokensPerRun).toBe(125);
    expect(a.costPerRun).toBe(1.25);
    expect(a.medianDurationMs).toBe(1250);

    const b = series[1]!;
    expect(b).toMatchObject({ stampId: "stamp-b", at: 2_000, runs: 4, completed: 4 });
    expect(b.successRate).toBe(100);
    expect(b.tokensPerRun).toBe(75);
    expect(b.costPerRun).toBeCloseTo(0.75, 10);
    expect(b.medianDurationMs).toBe(750);
  });

  it("ignores runs belonging to another member's stamp", () => {
    // "vale" has its own stamp, but every run in `atlasRuns` carries an atlas stampId, so none of
    // them land in vale's bucket.
    const other = mkStamp({ id: "stamp-other", member: "vale", at: 500 });
    const series = byStamp(atlasRuns, [stampA, stampB, other], "vale");
    expect(series).toEqual([
      { stampId: "stamp-other", at: 500, skillsDigest: "digest", runs: 0, completed: 0, successRate: 0, tokensPerRun: 0, costPerRun: 0, medianDurationMs: 0 },
    ]);
  });

  it("nulls costPerRun for a stamp bucket with a missing-cost run", () => {
    const stamp = mkStamp({ id: "s1", member: "nova", at: 1_000 });
    const runs = [
      mkRun({ member: "nova", stampId: "s1", cost: 5, missingCost: false }),
      mkRun({ member: "nova", stampId: "s1", cost: null, missingCost: true }),
    ];
    expect(byStamp(runs, [stamp], "nova")[0]!.costPerRun).toBeNull();
  });
});

describe("compareStamps", () => {
  it("insufficient when either side has fewer than 3 runs", () => {
    const before: StampSummary = { stampId: "g", at: 1_000, skillsDigest: "d", runs: 2, completed: 2, successRate: 100, tokensPerRun: 100, costPerRun: 1, medianDurationMs: 100 };
    const after: StampSummary = { stampId: "h", at: 2_000, skillsDigest: "d", runs: 2, completed: 1, successRate: 50, tokensPerRun: 50, costPerRun: 0.5, medianDurationMs: 50 };
    expect(compareStamps(before, after).verdict).toBe("insufficient");
  });

  it("better: success rate did not drop and tokens per run fell >= 10%", () => {
    const series = byStamp(atlasRuns, [stampA, stampB], "atlas");
    const result = compareStamps(series[0]!, series[1]!);
    expect(result.verdict).toBe("better");
    expect(result.successRate).toBe(25);
    expect(result.tokensPerRun).toBe(-50);
    expect(result.costPerRun).toBeCloseTo(-0.5, 10);
    expect(result.runs).toEqual({ before: 4, after: 4 });
  });

  it("worse: success rate dropped and tokens per run rose >= 10%", () => {
    const before: StampSummary = { stampId: "c", at: 1_000, skillsDigest: "d", runs: 4, completed: 4, successRate: 100, tokensPerRun: 100, costPerRun: 1, medianDurationMs: 1000 };
    const after: StampSummary = { stampId: "d", at: 2_000, skillsDigest: "d", runs: 4, completed: 2, successRate: 50, tokensPerRun: 150, costPerRun: 1.5, medianDurationMs: 1000 };
    const result = compareStamps(before, after);
    expect(result.verdict).toBe("worse");
    expect(result.successRate).toBe(-50);
    expect(result.tokensPerRun).toBe(50);
  });

  it("mixed: neither threshold crossed", () => {
    const before: StampSummary = { stampId: "e", at: 1_000, skillsDigest: "d", runs: 3, completed: 3, successRate: 100, tokensPerRun: 100, costPerRun: 1, medianDurationMs: 100 };
    const after: StampSummary = { stampId: "f", at: 2_000, skillsDigest: "d", runs: 3, completed: 3, successRate: 100, tokensPerRun: 105, costPerRun: 1.05, medianDurationMs: 100 };
    expect(compareStamps(before, after).verdict).toBe("mixed");
  });

  it("propagates a null costPerRun on either side as a null delta, not a thrown error", () => {
    const before: StampSummary = { stampId: "x", at: 1_000, skillsDigest: "d", runs: 3, completed: 3, successRate: 100, tokensPerRun: 100, costPerRun: null, medianDurationMs: 100 };
    const after: StampSummary = { stampId: "y", at: 2_000, skillsDigest: "d", runs: 3, completed: 3, successRate: 100, tokensPerRun: 100, costPerRun: 1, medianDurationMs: 100 };
    expect(compareStamps(before, after).costPerRun).toBeNull();
  });
});
