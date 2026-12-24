// Helper for atomic multi-statement SQLite transactions using `BEGIN IMMEDIATE` so concurrent
// readers/writers in WAL mode never suffer lost updates during read-modify-write sequences.
import type { DatabaseSync } from "node:sqlite";

/** The open database, or undefined when it could not be opened. */
export type LedgerConnection = () => DatabaseSync | undefined;

/** `run` against the open database, or `fallback` when the ledger could not be opened. */
export function withLedger<T>(connect: LedgerConnection, fallback: T, run: (db: DatabaseSync) => T): T {
  const handle = connect();
  return handle ? run(handle) : fallback;
}

export function withImmediateTx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // If SQLite already rolled back (e.g. fatal I/O error), preserve the original error.
    }
    throw error;
  }
}
