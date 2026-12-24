// Review decisions on cards: accepted or sent back, one row per decision.
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { withLedger, type LedgerConnection } from "../sqlite-tx.js";

export type LedgerReviewOutcome = {
  id: string;
  cardId: string;
  squad: string;
  member?: string;
  decision: "accepted" | "sent-back";
  note?: string;
  at: number;
};

export type ReviewOutcomePort = {
  recordReviewOutcome(row: Omit<LedgerReviewOutcome, "id">): void;
  /** Oldest first. */
  listReviewOutcomes(filter?: { squad?: string; cardId?: string; cardIds?: readonly string[] }): LedgerReviewOutcome[];
};

export const REVIEW_OUTCOMES_DDL = `
  CREATE TABLE IF NOT EXISTS review_outcomes (
    id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL,
    squad TEXT NOT NULL,
    member TEXT,
    decision TEXT NOT NULL,
    note TEXT,
    at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_review_outcomes_card ON review_outcomes(card_id, at);
`;

type ReviewOutcomeRow = {
  id: string;
  card_id: string;
  squad: string;
  member: string | null;
  decision: LedgerReviewOutcome["decision"];
  note: string | null;
  at: number;
};

function rowToReviewOutcome(row: ReviewOutcomeRow): LedgerReviewOutcome {
  return {
    id: row.id,
    cardId: row.card_id,
    squad: row.squad,
    ...(row.member !== null ? { member: row.member } : {}),
    decision: row.decision,
    ...(row.note !== null ? { note: row.note } : {}),
    at: row.at,
  };
}

/** A repeated delivery of the same decision at the same time is stored once. */
export function insertReviewOutcome(db: DatabaseSync, row: Omit<LedgerReviewOutcome, "id">): void {
  const id = createHash("sha256").update([row.cardId, row.decision, row.at].join("|")).digest("hex");
  db.prepare("INSERT OR IGNORE INTO review_outcomes (id, card_id, squad, member, decision, note, at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    id,
    row.cardId,
    row.squad,
    row.member ?? null,
    row.decision,
    row.note ?? null,
    row.at,
  );
}

/** Oldest first. */
export function selectReviewOutcomes(db: DatabaseSync, filter: Parameters<ReviewOutcomePort["listReviewOutcomes"]>[0] = {}): LedgerReviewOutcome[] {
  const where: string[] = [];
  const params: string[] = [];
  if (filter.squad !== undefined) {
    where.push("squad = ?");
    params.push(filter.squad);
  }
  if (filter.cardId !== undefined) {
    where.push("card_id = ?");
    params.push(filter.cardId);
  }
  if (filter.cardIds) {
    if (!filter.cardIds.length) return [];
    where.push("card_id IN (SELECT value FROM json_each(?))");
    params.push(JSON.stringify(filter.cardIds));
  }
  const sql = `SELECT * FROM review_outcomes${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY at ASC, rowid ASC`;
  return (db.prepare(sql).all(...params) as ReviewOutcomeRow[]).map(rowToReviewOutcome);
}

export function reviewOutcomePort(connect: LedgerConnection): ReviewOutcomePort {
  const recordReviewOutcome: ReviewOutcomePort["recordReviewOutcome"] = (row) =>
    withLedger(connect, undefined, (handle) => insertReviewOutcome(handle, row));

  const listReviewOutcomes: ReviewOutcomePort["listReviewOutcomes"] = (filter) =>
    withLedger(connect, [], (handle) => selectReviewOutcomes(handle, filter));

  return { recordReviewOutcome, listReviewOutcomes };
}
