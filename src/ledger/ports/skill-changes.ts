// Skill changes: one row per committed change to a member's skills.
import { rowToSkillChange, type SkillChangeRow } from "../ledger-rows.js";
import type { LedgerSkillChange, SkillChangePort } from "../ledger-types.js";
import { withLedger, type LedgerConnection } from "../sqlite-tx.js";

export const SKILL_CHANGES_DDL = `
        CREATE TABLE IF NOT EXISTS skill_changes (
          id TEXT PRIMARY KEY,
          agent_id TEXT NOT NULL,
          skill_name TEXT NOT NULL,
          action TEXT NOT NULL,
          source TEXT NOT NULL,
          occurred_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_skill_changes_agent ON skill_changes(agent_id, occurred_at);
`;

export function skillChangePort(connect: LedgerConnection): SkillChangePort {
  const recordSkillChange = (row: LedgerSkillChange): void => withLedger(connect, undefined, (handle) => {
    handle
      .prepare(
        `INSERT INTO skill_changes (id, agent_id, skill_name, action, source, occurred_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           agent_id=excluded.agent_id, skill_name=excluded.skill_name, action=excluded.action,
           source=excluded.source, occurred_at=excluded.occurred_at`,
      )
      .run(row.id, row.agentId, row.skillName, row.action, row.source, row.occurredAt);
  });

  const listSkillChanges = (members: readonly string[], limit = 50): LedgerSkillChange[] => withLedger(connect, [], (handle) => {
    if (members.length === 0) return [];
    const placeholders = members.map(() => "?").join(", ");
    const rows = handle
      .prepare(`SELECT * FROM skill_changes WHERE agent_id IN (${placeholders}) ORDER BY occurred_at DESC, id DESC LIMIT ?`)
      .all(...members, limit) as SkillChangeRow[];
    return rows.map(rowToSkillChange);
  });

  return { recordSkillChange, listSkillChanges };
}
