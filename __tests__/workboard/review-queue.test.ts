import { describe, expect, it } from "vitest";
import type { LedgerCardBranch } from "../../src/ledger/ports/card-branches.js";
import { reviewQueue } from "../../src/workboard/review-queue.js";

const row = (patch: Partial<LedgerCardBranch>): LedgerCardBranch => ({
  cardId: "c", squad: "crew", project: "web", member: "ana", title: "Add a note", repo: "/work/web", branch: "squad/ana/add-a-note-1", base: "main",
  worktree: "/work/web/.worktrees/ana-add-a-note-1", state: "passed", comments: [], files: ["a.ts", "b.ts"], createdAt: 1, updatedAt: 1, ...patch,
});

describe("the review queue", () => {
  it("ranks P0 first, a branch with no verdict last, and the longest wait first within a rank", () => {
    const queue = reviewQueue([
      row({ cardId: "new", state: "open", files: [], updatedAt: 1 }),
      row({ cardId: "p2", priority: "P2", updatedAt: 5 }),
      row({ cardId: "p0-late", priority: "P0", updatedAt: 9 }),
      row({ cardId: "p0-early", priority: "P0", updatedAt: 3 }),
      row({ cardId: "p4", priority: "P4", state: "changes", updatedAt: 2 }),
    ]);
    expect(queue.map((item) => item.cardId)).toEqual(["p0-early", "p0-late", "p2", "p4", "new"]);
  });

  it("leaves merged and discarded branches out and carries what a reader needs without the diff", () => {
    const queue = reviewQueue([
      row({ cardId: "merged", state: "merged", priority: "P0" }),
      row({ cardId: "gone", state: "discarded", priority: "P0" }),
      row({ cardId: "c1", priority: "P1", summary: "Adds the note the docs page links to.", comments: [{ file: "a.ts", line: 2, body: "Good." }], reviewer: "anthropic/claude-opus-5", error: "could not merge", updatedAt: 7 }),
    ]);
    expect(queue).toEqual([
      {
        cardId: "c1", title: "Add a note", member: "ana", project: "web", branch: "squad/ana/add-a-note-1", state: "passed", priority: "P1",
        summary: "Adds the note the docs page links to.", comments: [{ file: "a.ts", line: 2, body: "Good." }], files: 2,
        reviewer: "anthropic/claude-opus-5", error: "could not merge", updatedAt: 7,
      },
    ]);
  });
});
