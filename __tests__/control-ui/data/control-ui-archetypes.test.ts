import { describe, expect, it } from "vitest";
import { listArchetypes } from "../../../src/control-ui/data/archetypes.js";

describe("listArchetypes", () => {
  it("unions specialist and ephemeral archetypes across presets, dedupes, and ends with Custom", async () => {
    const list = await listArchetypes({
      names: async () => ["one", "two"],
      load: async (name) =>
        name === "one"
          ? { coordinator: { id: "atlas", role: "planner" }, specialists: [{ id: "vale", role: "builder", domain: "delivery" }], ephemerals: [{ id: "scout", purpose: "survey" }] }
          : { coordinator: { id: "atlas", role: "planner" }, specialists: [{ id: "vale", role: "builder", domain: "delivery" }, { id: "sage", role: "synthesizer", domain: "synthesis" }], ephemerals: [{ id: "scout", purpose: "survey" }] },
    });
    expect(list.map((a) => a.key)).toEqual([
      "one:specialist:0", "two:specialist:1", "one:ephemeral:0", "custom:specialist", "custom:ephemeral",
    ]);
    expect(list[0]).toEqual({ key: "one:specialist:0", tier: "specialist", role: "builder", domain: "delivery", source: "one" });
    expect(list[2]).toEqual({ key: "one:ephemeral:0", tier: "ephemeral", purpose: "survey", source: "one" });
  });

  it("finds the shipped specialist roles and Knowledge Lab fact-checker by default", async () => {
    const list = await listArchetypes();
    const roles = list.filter((a) => a.tier === "specialist").map((a) => a.role);
    expect(roles).toEqual(expect.arrayContaining(["builder", "reviewer", "researcher", "librarian", "evidence analyst", "brief synthesizer"]));
    expect(list).toContainEqual(expect.objectContaining({
      tier: "ephemeral", source: "knowledge-lab", purpose: expect.stringContaining("primary sources"),
    }));
    expect(list.at(-1)).toEqual({ key: "custom:ephemeral", tier: "ephemeral", source: "custom" });
  });

  it("carries the emoji from the shipped presets, and the custom entries have none", async () => {
    const list = await listArchetypes();
    const leadsAndEphemerals = list.filter((a) => a.source !== "custom");
    expect(leadsAndEphemerals.length).toBeGreaterThan(0);
    for (const a of leadsAndEphemerals) {
      expect(a.emoji, `${a.key} should carry an emoji`).toBeTruthy();
    }
    const custom = list.filter((a) => a.source === "custom");
    expect(custom.length).toBe(2);
    for (const a of custom) {
      expect(a.emoji).toBeUndefined();
    }
  });

  it("tolerates an unreadable preset by skipping it", async () => {
    const list = await listArchetypes({
      names: async () => ["bad"],
      load: async () => { throw new Error("nope"); },
    });
    expect(list.map((a) => a.key)).toEqual(["custom:specialist", "custom:ephemeral"]);
  });
});
