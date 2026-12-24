import { describe, expect, it } from "vitest";

import {
  buildProposalDraft,
  buildTeachPrompt,
  teachReplySchema,
  workshopChangesArgs,
} from "../../src/workshop/propose.js";

describe("workshopChangesArgs", () => {
  it("changes argv", () => {
    expect(workshopChangesArgs("member-one", 20)).toEqual([
      "skills", "workshop", "changes", "--agent", "member-one", "--limit", "20", "--json",
    ]);
  });

});

describe("buildTeachPrompt", () => {
  const base = { cardId: "c1", cardTitle: "Fix triage", cardStatus: "done", goal: "g", evidence: "e" };

  it("asks for a patch of the named skill and a reason naming the card", () => {
    const prompt = buildTeachPrompt({ ...base, skill: "triage" });
    expect(prompt).toContain('Patch your skill "triage" with the skill_workshop tool.');
    expect(prompt).toContain("reason");
    expect(prompt).toContain("c1");
  });

  it("names the direct and the tool_call route to skill_workshop and defers the reply until it returned", () => {
    const prompt = buildTeachPrompt({ ...base, skill: "triage" });
    expect(prompt).toContain("Call skill_workshop directly if it is among your tools.");
    expect(prompt).toContain('{"id":"skill_workshop","args":{...}}');
    expect(prompt).toContain("tool_call");
    expect(prompt).toContain("only after the skill_workshop call has returned");
  });

  it("asks for a new skill with its name and description", () => {
    const prompt = buildTeachPrompt({ ...base, newSkill: { name: "triage-v2", description: "New triage" } });
    expect(prompt).toContain('Create a new skill named "triage-v2"');
    expect(prompt).toContain('"New triage"');
  });
});

describe("teachReplySchema", () => {
  it("accepts a created, patched, or unchanged reply and rejects another action", () => {
    expect(teachReplySchema.safeParse({ skill: "s", action: "patched", summary: "x" }).success).toBe(true);
    expect(teachReplySchema.safeParse({ skill: "s", action: "deleted", summary: "x" }).success).toBe(false);
  });
});

describe("buildProposalDraft", () => {
  function draftInput() {
    return {
      cardTitle: "Fix the triage step",
      goal: "Improve triage accuracy",
      evidence: "3 successful runs, 0 failures",
      outcome: { status: "completed", tokens: 4200, durationMs: 91_000 },
    };
  }

  it("is deterministic", () => {
    const input = draftInput();
    expect(buildProposalDraft(input)).toBe(buildProposalDraft(input));
  });

  it("carries title, goal, evidence, and outcome", () => {
    const text = buildProposalDraft(draftInput());
    expect(text).toContain("Fix the triage step");
    expect(text).toContain("Improve triage accuracy");
    expect(text).toContain("3 successful runs, 0 failures");
    expect(text).toContain("status: completed");
    expect(text).toContain("tokens: 4200");
    expect(text).toContain("durationMs: 91000");
  });

  it("omits optional outcome fields when absent", () => {
    const text = buildProposalDraft({
      cardTitle: "Card",
      goal: "Goal",
      evidence: "Evidence",
      outcome: { status: "failed" },
    });
    expect(text).toContain("status: failed");
    expect(text).not.toContain("tokens:");
    expect(text).not.toContain("durationMs:");
  });
});
