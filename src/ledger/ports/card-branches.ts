// A card's own branch in a project that isolates work, and where its review stands.
import type { DatabaseSync } from "node:sqlite";
import { withLedger, type LedgerConnection } from "../sqlite-tx.js";

export const REVIEW_PRIORITIES = ["P0", "P1", "P2", "P3", "P4"] as const;
export type ReviewPriority = (typeof REVIEW_PRIORITIES)[number];

export type BranchReviewComment = { file?: string; line?: number; body: string };

/** open: not reviewed yet. changes: sent back with comments. passed: waits to be merged. merged: in the branch it left.
 * discarding: an operator requested discard and it can be retried; discarded: the worktree and branch are gone. */
export type CardBranchState = "open" | "changes" | "passed" | "merged" | "discarding" | "discarded";

export type LedgerCardBranch = {
  cardId: string;
  squad: string;
  project: string;
  member: string;
  title: string;
  /** The checkout the branch left and merges back into. */
  repo: string;
  branch: string;
  base: string;
  worktree: string;
  state: CardBranchState;
  /** How much the change matters, P0 first. */
  priority?: ReviewPriority;
  /** One or two sentences: what the change is about and why. */
  summary?: string;
  comments: BranchReviewComment[];
  files: string[];
  /** The model that reviewed it. */
  reviewer?: string;
  /** How many times a review sent the card back. */
  rounds?: number;
  /** The commit the last review read. */
  reviewedHead?: string;
  /** Why the last review or merge did not finish. */
  error?: string;
  /** The clean branch head a failed review left. */
  failedState?: string;
  createdAt: number;
  updatedAt: number;
};

export type CardBranchPort = {
  /** Writes a card's branch and the state of its review, whole. */
  saveCardBranch(row: LedgerCardBranch): void;
  /** Oldest first. */
  listCardBranches(filter?: { squad?: string; cardId?: string; branch?: string }): LedgerCardBranch[];
};

export const CARD_BRANCHES_DDL = `
  CREATE TABLE IF NOT EXISTS card_branches (
    card_id TEXT PRIMARY KEY,
    squad TEXT NOT NULL,
    branch TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    body TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_card_branches_squad ON card_branches(squad, branch);
`;

/** Writes the whole row; a card has one branch. */
export function upsertCardBranch(db: DatabaseSync, row: LedgerCardBranch): void {
  db.prepare("INSERT OR REPLACE INTO card_branches (card_id, squad, branch, updated_at, body) VALUES (?, ?, ?, ?, ?)").run(
    row.cardId,
    row.squad,
    row.branch,
    row.updatedAt,
    JSON.stringify(row),
  );
}

/** Oldest first. */
export function selectCardBranches(db: DatabaseSync, filter: { squad?: string; cardId?: string; branch?: string } = {}): LedgerCardBranch[] {
  const where: string[] = [];
  const params: string[] = [];
  for (const [column, value] of [["squad", filter.squad], ["card_id", filter.cardId], ["branch", filter.branch]] as const) {
    if (value === undefined) continue;
    where.push(`${column} = ?`);
    params.push(value);
  }
  const sql = `SELECT body FROM card_branches${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY rowid ASC`;
  return (db.prepare(sql).all(...params) as { body: string }[]).map((row) => JSON.parse(row.body) as LedgerCardBranch);
}

export function cardBranchPort(connect: LedgerConnection): CardBranchPort {
  const saveCardBranch: CardBranchPort["saveCardBranch"] = (row) =>
    withLedger(connect, undefined, (handle) => upsertCardBranch(handle, row));

  const listCardBranches: CardBranchPort["listCardBranches"] = (filter) =>
    withLedger(connect, [], (handle) => selectCardBranches(handle, filter));

  return { saveCardBranch, listCardBranches };
}
