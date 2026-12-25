// Guard denials: connections a sandbox refused, and the operator's decision on each.
import { rowToGuardDenial, sha256, type GuardDenialRow } from "../ledger-rows.js";
import type { GuardDenialPort, LedgerGuardDenial } from "../ledger-types.js";
import { withImmediateTx, withLedger, type LedgerConnection } from "../sqlite-tx.js";

export const GUARD_DENIALS_DDL = `
        CREATE TABLE IF NOT EXISTS guard_denials (
          id TEXT PRIMARY KEY,
          member TEXT NOT NULL,
          sandbox TEXT NOT NULL,
          session_key TEXT,
          at INTEGER NOT NULL,
          binary TEXT NOT NULL,
          host TEXT NOT NULL,
          port INTEGER NOT NULL,
          reason TEXT NOT NULL,
          decision TEXT,
          decided_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_guard_denials_member_at ON guard_denials(member, at);
`;

export function guardDenialPort(connect: LedgerConnection): GuardDenialPort {
  const recordGuardDenials: GuardDenialPort["recordGuardDenials"] = (rows) => withLedger(connect, 0, (handle) => {
    return withImmediateTx(handle, () => {
      const insert = handle.prepare(
        `INSERT OR IGNORE INTO guard_denials (id, member, sandbox, session_key, at, binary, host, port, reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      let stored = 0;
      for (const row of rows) {
        const fields = [row.sandbox, row.at, row.binary, row.host, row.port];
        if (!row.binary) fields.push(row.reason);
        const id = sha256(fields.join("|"));
        const result = insert.run(id, row.member, row.sandbox, row.sessionKey ?? null, row.at, row.binary, row.host, row.port, row.reason);
        stored += Number(result.changes);
      }
      return stored;
    });
  });

  const listGuardDenials = (members: readonly string[], since: number, limit = 50): LedgerGuardDenial[] => withLedger(connect, [], (handle) => {
    if (members.length === 0) return [];
    const placeholders = members.map(() => "?").join(", ");
    const rows = handle
      .prepare(`SELECT * FROM guard_denials WHERE member IN (${placeholders}) AND at >= ? ORDER BY at DESC, id DESC LIMIT ?`)
      .all(...members, since, limit) as GuardDenialRow[];
    return rows.map(rowToGuardDenial);
  });

  const countGuardDenials: GuardDenialPort["countGuardDenials"] = (members, since) => withLedger(connect, 0, (handle) => {
    if (!members.length) return 0;
    const placeholders = members.map(() => "?").join(", ");
    const row = handle.prepare(`SELECT COUNT(*) AS total FROM guard_denials WHERE member IN (${placeholders}) AND at >= ?`)
      .get(...members, since);
    return Number(row?.total ?? 0);
  });

  const findGuardDenial: GuardDenialPort["findGuardDenial"] = (match) => withLedger(connect, undefined, (handle) => {
    const row = handle
      .prepare("SELECT * FROM guard_denials WHERE member = ? AND sandbox = ? AND host = ? AND port = ? AND binary = ? ORDER BY at DESC, id DESC LIMIT 1")
      .get(match.member, match.sandbox, match.host, match.port, match.binary) as GuardDenialRow | undefined;
    return row ? rowToGuardDenial(row) : undefined;
  });

  const decideGuardDenials: GuardDenialPort["decideGuardDenials"] = (match, decision, at) => withLedger(connect, 0, (handle) => {
    const result = handle
      // An HTTP refusal (no program) is not opened by allowing the connection, so it keeps no decision.
      .prepare("UPDATE guard_denials SET decision = ?, decided_at = ? WHERE member = ? AND host = ? AND port = ? AND binary != '' AND decision IS NULL AND (? IS NULL OR binary = ?) AND (? IS NULL OR sandbox = ?)")
      .run(decision, at, match.member, match.host, match.port, match.binary ?? null, match.binary ?? null, match.sandbox ?? null, match.sandbox ?? null);
    return Number(result.changes);
  });

  return { recordGuardDenials, listGuardDenials, countGuardDenials, findGuardDenial, decideGuardDenials };
}
