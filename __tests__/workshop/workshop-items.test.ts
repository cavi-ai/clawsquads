import { describe, expect, it } from "vitest";

import type { WorkflowSuggestion } from "../../src/workshop/suggest.js";
import { workshopItems } from "../../src/workshop/workshop-items.js";
import { squad } from "../helpers/workshop-squad.js";

const build = { id: "build", title: "Build the change", runner: "brick" };
const ship = { id: "ship", name: "Ship a change", steps: [build, { id: "release", title: "Release it", runner: "atlas", needs: ["build"] }] };

const signal = (over: Partial<WorkflowSuggestion> = {}): WorkflowSuggestion => ({
  id: "sent-back-step:ship:build",
  kind: "sent-back-step",
  title: "Ship a change: step build sent back 2 times",
  why: ["Step build (brick) was sent back 2 times across 2 runs."],
  evidence: ["c1", "c2"],
  targetWorkflowId: "ship",
  draftInstruction: 'Update workflow "ship" in place to add verification after step "build".',
  ...over,
});

const changed = (lines: string[], mark: string): string[] => lines.slice(2).filter((line) => line.startsWith(mark));

describe("workshopItems", () => {
  it("represents pending proposals with a unified diff against the live workflow", () => {
    const manifest = squad({ workflows: [ship] });
    const updatedShip = {
      ...ship,
      steps: [
        build,
        { id: "review-build", title: "Review build", runner: "quill", needs: ["build"] },
        { id: "release", title: "Release it", runner: "atlas", needs: ["build", "review-build"] },
      ],
    };
    const [item] = workshopItems(manifest, {
      suggestions: [],
      proposals: [{ workflow: updatedShip as never, submittedBy: "quill", submittedAt: "2026-12-23T10:00:00.000Z" }],
    });
    expect(item?.source).toBe("proposal");
    if (item?.source !== "proposal") throw new Error("expected proposal item");
    expect(item).toMatchObject({ workflowId: "ship", replaces: true, submittedBy: "quill", errors: [] });
    expect(item.diff.slice(0, 2)).toEqual(["--- workflow ship in the squad", "+++ workflow ship in this item"]);
    expect(changed(item.diff, "+").some((line) => line.includes('"review-build"'))).toBe(true);
  });

  it("represents mechanical signals without fabricated workflows or diffs", () => {
    const [targeting, standalone] = workshopItems(squad({ workflows: [ship] }), {
      suggestions: [
        signal(),
        signal({
          id: "project-check-new:app",
          kind: "project-check",
          title: "App: draft a workflow verified by pnpm test",
          targetWorkflowId: undefined,
          project: "app",
          evidence: ["/work/app/package.json"],
          draftInstruction: 'Design a reusable workflow scoped to project "app".',
        }),
      ],
      proposals: [],
    });
    expect(targeting).toMatchObject({
      id: "sent-back-step:ship:build",
      source: "suggestion",
      kind: "sent-back-step",
      targetWorkflowId: "ship",
      workflowId: "ship",
      replaces: true,
      diff: [],
      errors: [],
      draftInstruction: 'Update workflow "ship" in place to add verification after step "build".',
    });
    expect(targeting?.workflow).toBeUndefined();

    expect(standalone).toMatchObject({
      id: "project-check-new:app",
      source: "suggestion",
      kind: "project-check",
      project: "app",
      workflowId: "",
      replaces: false,
      diff: [],
      errors: [],
    });
    expect(standalone?.targetWorkflowId).toBeUndefined();
    expect(standalone?.workflow).toBeUndefined();
  });

  it("lists proposals first and leaves out discarded signals while keeping active signals targeting live workflows", () => {
    const manifest = squad({ workflows: [ship] });
    const items = workshopItems(manifest, {
      proposals: [{ workflow: { id: "notes-pass", goal: "A second reader.", steps: [{ id: "draft", title: "Draft", runner: "quill" }] } as never, submittedBy: "quill", submittedAt: "2026-12-23T10:00:00.000Z" }],
      suggestions: [
        signal({ id: "gone" }),
        signal(),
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

  it("gives stable digests for identical items and distinct digests for changed items", () => {
    const manifest = squad();
    const digestOf = (over: Partial<WorkflowSuggestion>) =>
      workshopItems(manifest, { suggestions: [signal(over)], proposals: [] })[0]!.digest;
    expect(digestOf({})).toMatch(/^[0-9a-f]{16}$/);
    expect(digestOf({})).toBe(digestOf({}));
    expect(digestOf({ draftInstruction: "Different instruction" })).not.toBe(digestOf({}));
  });
});
