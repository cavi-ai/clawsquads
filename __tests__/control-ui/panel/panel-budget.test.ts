import { describe, expect, it } from "vitest";
import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { extractFunction } from "../../helpers/runtime-source.js";

const load = (names: string[]) =>
  new Function(names.map((name) => extractFunction(PANEL_APP_SOURCE, name)).join("\n") + "\nreturn { " + names.join(", ") + " };")() as Record<string, (...args: any[]) => any>;

describe("a member's token budget in the tab", () => {
  it("says how much of the budget is used, and that new cards are paused once it is spent", () => {
    const { budgetLine } = load(["budgetLine"]);
    expect(budgetLine({ tokens: 1000, period: "day", used: 400, paused: false })).toBe("400 of 1,000 tokens in the last 24 hours");
    expect(budgetLine({ tokens: 1000, period: "week", used: 1200, paused: true })).toBe("Paused, over budget: 1,200 of 1,000 tokens in the last 7 days");
  });

  it("shows the budget in the member's drawer and offers both budget fields in its form", () => {
    expect(PANEL_APP_SOURCE).toContain('row("Budget", esc(budgetLine(u.budget)), u.budget.paused ? "warn" : "")');
    const { formForMember } = load(["manifestSpecialist", "formForMember"]);
    const snapshot = { manifest: { coordinator: { id: "lead" }, specialists: [{ id: "dev", budget: { tokens: 500, period: "week" } }] }, members: [] };
    expect(formForMember(snapshot, "dev").fields).toMatchObject({ budgetTokens: "500", budgetPeriod: "week" });
    expect(formForMember(snapshot, "lead").fields).toMatchObject({ budgetTokens: "", budgetPeriod: "day" });
    expect(PANEL_APP_SOURCE).toContain('data-f="budgetTokens"');
    expect(PANEL_APP_SOURCE).toContain('data-f="budgetPeriod"');
  });
});

describe("the squad's token budget in the tab", () => {
  const markup = (squadBudget: unknown) =>
    new Function("state", extractFunction(PANEL_APP_SOURCE, "squadBudgetMarkup") + "\nreturn squadBudgetMarkup();")({ live: squadBudget ? { squadBudget } : {} }) as string;

  it("says nothing under the warning mark, warns from the mark on and says new cards are paused at the limit", () => {
    expect(markup(undefined)).toBe("");
    expect(markup({ tokens: 1000, period: "month", used: 500, warnAt: 80, warning: false, paused: false })).toBe("");
    expect(markup({ tokens: 2000000, period: "month", used: 1700000, warnAt: 80, warning: true, paused: false })).toBe(
      '<p class="budget-note warn" role="status"><b>Squad budget: 85% used.</b> 1,700,000 of 2,000,000 tokens in the last 30 days.</p>',
    );
    expect(markup({ tokens: 1000, period: "day", used: 1200, warning: false, paused: true })).toBe(
      '<p class="budget-note ko" role="status"><b>Squad budget reached. Agent assignments are paused.</b> 1,200 of 1,000 tokens in the last 24 hours.</p>',
    );
  });

  it("shows on the home view and offers the three budget fields in Squad settings", () => {
    expect(PANEL_APP_SOURCE).toContain("squadBudgetMarkup() +");
    for (const key of ["squadBudgetTokens", "squadBudgetPeriod", "squadBudgetWarnAt"]) expect(PANEL_APP_SOURCE).toContain('data-f="' + key + '"');
  });
});
