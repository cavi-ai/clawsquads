// Card runs: one row per card with its outcome, time, tokens and cost.
import type { DatabaseSync } from "node:sqlite";
import { rowToRun, toRunRow, type RunRow } from "../ledger-rows.js";
import type { LedgerRun, ListRunsFilter, RunPort } from "../ledger-types.js";
import { withImmediateTx, withLedger, type LedgerConnection } from "../sqlite-tx.js";

export const RUNS_DDL = `
        CREATE TABLE IF NOT EXISTS runs (
          card_id TEXT PRIMARY KEY,
          member TEXT NOT NULL,
          session_key TEXT,
          run_id TEXT,
          board_id TEXT,
          status TEXT NOT NULL,
          model TEXT,
          started_at INTEGER,
          completed_at INTEGER,
          duration_ms INTEGER,
          tokens INTEGER NOT NULL DEFAULT 0,
          input_tokens INTEGER,
          output_tokens INTEGER,
          cost REAL,
          missing_cost INTEGER NOT NULL DEFAULT 0,
          tool_calls INTEGER,
          stamp_id TEXT,
          sampled_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_runs_member_completed ON runs(member, completed_at);
        CREATE INDEX IF NOT EXISTS idx_runs_board_ended ON runs(board_id, COALESCE(completed_at, sampled_at));
`;

function runWriter(handle: DatabaseSync) {
  const statement = handle.prepare(
    `INSERT INTO runs (
       card_id, member, session_key, run_id, board_id, status, model, started_at, completed_at,
       duration_ms, tokens, input_tokens, output_tokens, cost, missing_cost, tool_calls, stamp_id,
       sampled_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(card_id) DO UPDATE SET
       member=excluded.member, session_key=excluded.session_key, run_id=excluded.run_id,
       board_id=excluded.board_id, status=excluded.status, model=excluded.model,
       started_at=excluded.started_at, completed_at=excluded.completed_at,
       duration_ms=excluded.duration_ms, tokens=excluded.tokens,
       input_tokens=excluded.input_tokens, output_tokens=excluded.output_tokens,
       cost=excluded.cost, missing_cost=excluded.missing_cost, tool_calls=excluded.tool_calls,
       stamp_id=excluded.stamp_id, sampled_at=excluded.sampled_at`,
  );
  return (run: LedgerRun) => {
    const row = toRunRow(run);
    statement.run(
      row.card_id, row.member, row.session_key, row.run_id, row.board_id, row.status, row.model,
      row.started_at, row.completed_at, row.duration_ms, row.tokens, row.input_tokens, row.output_tokens,
      row.cost, row.missing_cost, row.tool_calls, row.stamp_id, row.sampled_at,
    );
  };
}

export function runPort(connect: LedgerConnection): RunPort {
  const recordRun = (run: LedgerRun): void => withLedger(connect, undefined, (handle) => runWriter(handle)(run));

  const recordSamples: RunPort["recordSamples"] = (runs) => withLedger(connect, new Map<string, unknown>(), (handle) => {
    const failures = new Map<string, unknown>();
    if (!runs.length) return failures;
    try {
      const write = runWriter(handle);
      if (runs.length === 1) write(runs[0]!);
      else withImmediateTx(handle, () => {
        for (const run of runs) {
          try {
            write(run);
          } catch (error) {
            // Ordinary constraint errors abort one statement. A rolled-back transaction
            // must stop the batch before the next statement can auto-commit.
            if (!handle.isTransaction) throw error;
            failures.set(run.cardId, error);
          }
        }
      });
    } catch (error) {
      for (const run of runs) failures.set(run.cardId, error);
    }
    return failures;
  });

  const getRun = (cardId: string): LedgerRun | undefined => withLedger(connect, undefined, (handle) => {
    const row = handle.prepare("SELECT * FROM runs WHERE card_id = ?").get(cardId) as
      | RunRow
      | undefined;
    return row ? rowToRun(row) : undefined;
  });

  const countRuns = (): number =>
    withLedger(connect, 0, (handle) => Number(handle.prepare("SELECT COUNT(*) AS total FROM runs").get()?.total ?? 0));

  const listRuns = (filter: ListRunsFilter = {}): LedgerRun[] => withLedger(connect, [], (handle) => {
    let sql = "SELECT * FROM runs WHERE 1=1";
    const params: Array<string | number> = [];
    if (filter.cardIds) {
      if (!filter.cardIds.length) return [];
      sql += " AND card_id IN (SELECT value FROM json_each(?))";
      params.push(JSON.stringify(filter.cardIds));
    }
    if (filter.records) {
      const { boardId, boardCards, since } = filter.records;
      sql += " AND (board_id = ? OR (board_id IS NULL AND card_id IN (SELECT value FROM json_each(?))))";
      sql += " AND COALESCE(completed_at, sampled_at) >= ?";
      params.push(boardId, JSON.stringify(boardCards), since);
    }
    if (filter.panel) {
      const { members, boardId, since, stampIds } = filter.panel;
      if (!members.length) return [];
      sql += ` AND member IN (${members.map(() => "?").join(",")}) AND (board_id = ? OR board_id IS NULL OR board_id = '')`;
      sql += " AND (COALESCE(completed_at, sampled_at) >= ?";
      if (stampIds.length) sql += ` OR stamp_id IN (${stampIds.map(() => "?").join(",")})`;
      sql += ")";
      params.push(...members, boardId, since, ...stampIds);
    }
    if (filter.member !== undefined) {
      sql += " AND member = ?";
      params.push(filter.member);
    }
    if (filter.since !== undefined) {
      sql += " AND completed_at >= ?";
      params.push(filter.since);
    }
    if (filter.until !== undefined) {
      sql += " AND completed_at <= ?";
      params.push(filter.until);
    }
    sql += " ORDER BY completed_at ASC";
    const rows = handle.prepare(sql).all(...params) as RunRow[];
    return rows.map(rowToRun);
  });

  return { recordRun, recordSamples, getRun, countRuns, listRuns };
}
