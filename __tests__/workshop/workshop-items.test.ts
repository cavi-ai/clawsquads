import { describe, expect, it } from "vitest";

import type { WorkflowSuggestion } from "../../src/workshop/suggest.js";
import { workshopItems } from "../../src/workshop/workshop-items.js";
import { squad } from "../helpers/workshop-squad.js";

const build = { id: "build", title: "Build the change", runner: "brick" };
const ship = { id: "ship", name: "Ship a change", steps: [build, { id: "release", title: "Release it", runner: "atlas", needs: ["build"] }] };
const reviewed = {
  ...ship,
  steps: [
    build,
    { id: "review-build", title: "Review: Build the change", runner: "quill", needs: ["build"] },
    { id: "release", title: "Release it", runner: "atlas", needs: ["build", "review-build"] },
  ],
};

const suggestion = (over: Partial<WorkflowSuggestion> = {}): WorkflowSuggestion => ({
  id: "sent-back-step:ship:build",
  kind: "sent-back-step",
  title: "Ship a change: add a review after build",
  why: ["Step build was sent back 2 times across 2 runs."],
  evidence: ["c1", "c2"],
  replaces: "ship",
  workflow: reviewed as never,
  ...over,
});

const changed = (lines: string[], mark: string): string[] => lines.slice(2).filter((line) => line.startsWith(mark));

describe("workshopItems", () => {
  it("shows a new workflow as a diff that adds every line", () => {
    const [item] = workshopItems(squad(), { suggestions: [suggestion({ id: "skill-slot:ship", kind: "skill-slot", workflow: ship as never })], proposals: [] });
    expect(item).toMatchObject({ id: "skill-slot:ship", source: "suggestion", kind: "skill-slot", workflowId: "ship", replaces: false, errors: [] });
    expect(item!.diff.slice(0, 2)).toEqual(["--- no workflow", "+++ workflow ship in this item"]);
    expect(changed(item!.diff, "-")).toEqual([]);
    expect(changed(item!.diff, "+")).toHaveLength(item!.diff.length - 3);
    expect(item!.diff).toContain('+  "id": "ship",');
  });

  it("shows a change to a live workflow as only the lines that differ", () => {
    const [item] = workshopItems(squad({ workflows: [ship] }), { suggestions: [suggestion()], proposals: [] });
    expect(item).toMatchObject({ workflowId: "ship", replaces: true, why: ["Step build was sent back 2 times across 2 runs."], evidence: ["c1", "c2"] });
    expect(item!.diff.slice(0, 2)).toEqual(["--- workflow ship in the squad", "+++ workflow ship in this item"]);
    expect(changed(item!.diff, "+").some((line) => line.includes('"review-build"'))).toBe(true);
    expect(changed(item!.diff, "-").length).toBeGreaterThan(0);
    expect(item!.diff.join("\n")).not.toContain('"name": "Ship a change"');
  });

  it("lists proposals first and leaves out discarded suggestions and ones the squad already has", () => {
    const manifest = squad({ workflows: [ship] });
    const items = workshopItems(manifest, {
      proposals: [{ workflow: { id: "notes-pass", goal: "A second reader.", steps: [{ id: "draft", title: "Draft", runner: "quill" }] } as never, submittedBy: "quill", submittedAt: "2026-12-23T10:00:00.000Z" }],
      suggestions: [
        suggestion({ id: "gone" }),
        suggestion({ id: "same-as-live", workflow: ship as never }),
        suggestion(),
      ],
      discarded: ["gone"],
    });
    expect(items.map((item) => item.id)).toEqual(["proposal:notes-pass", "sent-back-step:ship:build"]);
    expect(items[0]).toMatchObject({ source: "proposal", kind: "proposal", title: "notes-pass", why: ["A second reader."], submittedBy: "quill", submittedAt: "2026-12-23T10:00:00.000Z", replaces: false });
  });

  it("carries why a proposal cannot be applied to the squad as it is now", () => {
    const [item] = workshopItems(squad(), {
      suggestions: [],
      proposals: [{ workflow: { id: "ghosted", steps: [{ id: "draft", title: "Draft", runner: "ghost" }] } as never, submittedAt: "2026-12-23T10:00:00.000Z" }],
    });
    expect(item!.errors.join(" ")).toContain("ghost");
    expect(item!.workflowId).toBe("ghosted");
  });

  it("gives the same workflow the same digest and a changed one another", () => {
    const manifest = squad();
    const digestOf = (workflow: unknown) => workshopItems(manifest, { suggestions: [suggestion({ workflow: workflow as never })], proposals: [] })[0]!.digest;
    expect(digestOf(ship)).toMatch(/^[0-9a-f]{16}$/);
    expect(digestOf(ship)).toBe(digestOf({ ...ship }));
    expect(digestOf(reviewed)).not.toBe(digestOf(ship));
  });
});
