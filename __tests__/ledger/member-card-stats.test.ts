import { describe, expect, it } from "vitest";
import { computeMemberCardStats } from "../../src/ledger/member-card-stats.js";

describe("computeMemberCardStats", () => {
  const NOV_15 = Date.UTC(2026, 10, 15, 12, 0, 0);
  const DEC_10 = Date.UTC(2026, 11, 10, 12, 0, 0);
  const DEC_20 = Date.UTC(2026, 11, 20, 12, 0, 0);

  it("returns rookie zero-state with null rates when no runs exist", () => {
    const stats = computeMemberCardStats({
      memberId: "music-compose",
      squadId: "media",
      isEphemeral: true,
      runs: [],
      agentRuns: [],
      reviews: [],
      denials: [],
      now: DEC_20,
    });
    expect(stats.currentSeasonId).toBe("2026-12");
    expect(stats.lifetime.runs).toBe(0);
    expect(stats.lifetime.successRatePct).toBeNull();
    expect(stats.lifetime.approvalRatePct).toBeNull();
    expect(stats.lifetime.totalCost).toBeNull();
    expect(stats.lifetime.tierLabel).toBe("Rookie");
    expect(stats.seasons).toEqual([]);
  });

  it("buckets lifetime totals and monthly seasons accurately, deduplicating matching sessionKeys", () => {
    const stats = computeMemberCardStats({
      memberId: "atlas",
      squadId: "media",
      runs: [
        {
          cardId: "c-1",
          member: "atlas",
          sessionKey: "agent:atlas:subagent:c-1",
          boardId: "media",
          status: "done",
          model: "google/gemini-4-neon",
          startedAt: NOV_15 - 10_000,
          completedAt: NOV_15,
          durationMs: 10_000,
          tokens: 1_200,
          inputTokens: 800,
          outputTokens: 400,
          cost: 0.05,
          missingCost: false,
          toolCalls: 4,
          sampledAt: NOV_15,
        },
        {
          cardId: "c-2",
          member: "atlas",
          sessionKey: "agent:atlas:subagent:c-2",
          boardId: "media",
          status: "blocked",
          model: "google/gemini-4-neon",
          startedAt: DEC_10 - 20_000,
          completedAt: DEC_10,
          durationMs: 20_000,
          tokens: 800,
          inputTokens: 500,
          outputTokens: 300,
          cost: 0.03,
          missingCost: false,
          toolCalls: 2,
          sampledAt: DEC_10,
        },
      ],
      agentRuns: [
        // Duplicate of c-1 via sessionKey: must NOT be double-counted.
        {
          runId: "ar-dup",
          squadId: "media",
          member: "atlas",
          squadId: "media",
          sessionKey: "agent:atlas:subagent:c-1",
          model: "gemini-4-neon",
          provider: "google",
          startedAt: NOV_15 - 10_000,
          endedAt: NOV_15,
          durationMs: 10_000,
          success: true,
          inputTokens: 800,
          outputTokens: 400,
          tokens: 1_200,
          calls: 4,
        },
        // Distinct direct run: counts toward Dec 2026.
        {
          runId: "ar-direct",
          squadId: "media",
          member: "atlas",
          squadId: "media",
          sessionKey: "agent:atlas:main",
          model: "gemini-4-hydrogen",
          provider: "google",
          startedAt: DEC_20 - 5_000,
          endedAt: DEC_20,
          durationMs: 5_000,
          success: true,
          inputTokens: 300,
          outputTokens: 200,
          tokens: 500,
          calls: 7,
          toolCalls: 3,
        },
      ],
      reviews: [
        { id: "r1", cardId: "c-1", squad: "media", member: "atlas", decision: "accepted", at: NOV_15 },
        { id: "r2", cardId: "c-2", squad: "media", member: "atlas", decision: "sent-back", at: DEC_10 },
      ],
      denials: [
        { id: "d1", member: "atlas", sandbox: "media", at: DEC_10, binary: "curl", host: "example.com", port: 443, reason: "denied" },
      ],
      now: DEC_20,
    });

    expect(stats.lifetime.runs).toBe(3);
    expect(stats.lifetime.cardRuns).toBe(2);
    expect(stats.lifetime.agentRuns).toBe(1);
    expect(stats.lifetime.completed).toBe(2);
    expect(stats.lifetime.failed).toBe(1);
    expect(stats.lifetime.successRatePct).toBe(66.7);
    expect(stats.lifetime.reviewAccepted).toBe(1);
    expect(stats.lifetime.reviewSentBack).toBe(1);
    expect(stats.lifetime.approvalRatePct).toBe(50);
    expect(stats.lifetime.totalTokens).toBe(2_500);
    expect(stats.lifetime.totalToolCalls).toBe(9);
    expect(stats.lifetime.guardDenials).toBe(1);
    // agentRun carries no cost -> lifetime totalCost stays null rather than under-reporting.
    expect(stats.lifetime.totalCost).toBeNull();
    expect(stats.lifetime.topModels.map((m) => m.model)).toEqual(["google/gemini-4-neon", "google/gemini-4-hydrogen"]);

    expect(stats.seasons.map((s) => s.id)).toEqual(["2026-12", "2026-11"]);
    expect(stats.seasons[0]).toMatchObject({ label: "Dec 2026", runs: 2, completed: 1, failed: 1, reviewSentBack: 1, tokens: 1_300 });
    expect(stats.seasons[1]).toMatchObject({ label: "Nov 2026", runs: 1, completed: 1, failed: 0, reviewAccepted: 1, tokens: 1_200, cost: 0.05 });
  });

  it("attributes recorded profile and backing agent runs to an ephemeral profile", () => {
    const stats = computeMemberCardStats({
      memberId: "visual-qa",
      squadId: "media",
      backingId: "media-eph-visual-qa",
      isEphemeral: true,
      runs: [
        {
          cardId: "c-eph",
          member: "media-eph-visual-qa",
          boardId: "media",
          status: "done",
          tokens: 400,
          missingCost: true,
          sampledAt: DEC_10,
        },
      ],
      agentRuns: [
        {
          runId: "ar-eph",
          squadId: "media",
          profileId: "visual-qa",
          member: "nova",
          squadId: "media",
          profileId: "visual-qa",
          sessionKey: "agent:nova:subagent:eph:visual-qa:123",
          model: "gpt-6.2-sol",
          provider: "openai",
          startedAt: DEC_20 - 3_000,
          endedAt: DEC_20,
          durationMs: 3_000,
          success: true,
          inputTokens: 200,
          outputTokens: 100,
          tokens: 300,
          calls: 2,
        },
        // Unrelated run must be ignored.
        {
          runId: "ar-other",
          squadId: "media",
          profileId: "visual-animate",
          member: "nova",
          squadId: "media",
          profileId: "visual-animate",
          sessionKey: "agent:nova:subagent:eph:visual-animate:456",
          startedAt: DEC_20 - 3_000,
          endedAt: DEC_20,
          success: true,
          inputTokens: 100,
          outputTokens: 100,
          tokens: 200,
          calls: 1,
        },
      ],
      reviews: [],
      denials: [],
      now: DEC_20,
    });

    expect(stats.lifetime.runs).toBe(2);
    expect(stats.lifetime.totalTokens).toBe(700);
    expect(stats.lifetime.completed).toBe(2);
    expect(stats.lifetime.totalToolCalls).toBeNull();
  });
});
