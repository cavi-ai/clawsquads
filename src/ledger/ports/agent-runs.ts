// Agent runs: one row per agent run with its model, time and tokens.
import { rowToAgentRun, toAgentRunRow, type AgentRunRow } from "../ledger-rows.js";
import type { AgentRunPort, AgentUsageByMember, LedgerAgentRun, ListAgentRunsFilter, SessionUsage } from "../ledger-types.js";
import { withImmediateTx, withLedger, type LedgerConnection } from "../sqlite-tx.js";
import type { DatabaseSync } from "node:sqlite";
import { UNKNOWN_MODEL, usageModelKey } from "../model-key.js";

type ModelPair = [string | null, string | null];

function modelKey([id, provider]: ModelPair): string | undefined {
  return usageModelKey(id ?? undefined, provider ?? undefined);
}

// Project both fields from one row, including runs recorded before this aggregation.
function projectedModel(pair: unknown): { model?: string } {
  if (typeof pair !== "string") return {};
  const model = modelKey(JSON.parse(pair) as ModelPair);
  return model ? { model } : {};
}

export const AGENT_RUNS_DDL = `
        CREATE TABLE IF NOT EXISTS agent_runs (
          run_id TEXT PRIMARY KEY,
          member TEXT NOT NULL,
          session_key TEXT,
          model TEXT,
          provider TEXT,
          started_at INTEGER NOT NULL,
          ended_at INTEGER NOT NULL,
          duration_ms INTEGER,
          success INTEGER NOT NULL,
          error TEXT,
          input_tokens INTEGER NOT NULL DEFAULT 0,
          output_tokens INTEGER NOT NULL DEFAULT 0,
          tokens INTEGER NOT NULL DEFAULT 0,
          calls INTEGER NOT NULL DEFAULT 0,
          squad_id TEXT,
          profile_id TEXT,
          tool_calls INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_agent_runs_member_ended ON agent_runs(member, ended_at);
        CREATE INDEX IF NOT EXISTS idx_agent_runs_session ON agent_runs(session_key);
`;

export function ensureAgentRunAttribution(db: DatabaseSync): void {
  const hasColumn = db.prepare("SELECT 1 FROM pragma_table_info('agent_runs') WHERE name = ?");
  const columns = [["squad_id", "TEXT"], ["profile_id", "TEXT"], ["tool_calls", "INTEGER"]] as const;
  if (columns.some(([name]) => !hasColumn.get(name))) {
    withImmediateTx(db, () => {
      for (const [name, type] of columns) {
        if (!hasColumn.get(name)) db.exec(`ALTER TABLE agent_runs ADD COLUMN ${name} ${type}`);
      }
    });
  }
  db.exec("CREATE INDEX IF NOT EXISTS idx_agent_runs_profile ON agent_runs(squad_id, profile_id, ended_at)");
}

export function agentRunPort(connect: LedgerConnection): AgentRunPort {
  const recordAgentRun = (run: LedgerAgentRun): void => withLedger(connect, undefined, (handle) => {
    const row = toAgentRunRow(run);
    handle
      .prepare(
        `INSERT INTO agent_runs (
           run_id, member, session_key, model, provider, started_at, ended_at, duration_ms,
           success, error, input_tokens, output_tokens, tokens, calls, squad_id, profile_id, tool_calls
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(run_id) DO UPDATE SET
           member=excluded.member, session_key=excluded.session_key, model=excluded.model,
           provider=excluded.provider, started_at=excluded.started_at, ended_at=excluded.ended_at,
           duration_ms=excluded.duration_ms, success=excluded.success, error=excluded.error,
           input_tokens=excluded.input_tokens, output_tokens=excluded.output_tokens,
           tokens=excluded.tokens, calls=excluded.calls, squad_id=excluded.squad_id,
           profile_id=excluded.profile_id, tool_calls=excluded.tool_calls`,
      )
      .run(
        row.run_id,
        row.member,
        row.session_key,
        row.model,
        row.provider,
        row.started_at,
        row.ended_at,
        row.duration_ms,
        row.success,
        row.error,
        row.input_tokens,
        row.output_tokens,
        row.tokens,
        row.calls,
        row.squad_id,
        row.profile_id,
        row.tool_calls,
      );
  });

  const listAgentRuns = (filter: ListAgentRunsFilter = {}): LedgerAgentRun[] => withLedger(connect, [], (handle) => {
    let sql = "SELECT * FROM agent_runs WHERE 1=1";
    const params: Array<string | number> = [];
    if (filter.member !== undefined) {
      sql += " AND member = ?";
      params.push(filter.member);
    }
    if (filter.squadId !== undefined) {
      sql += " AND squad_id = ?";
      params.push(filter.squadId);
    }
    if (filter.profileId !== undefined) {
      sql += " AND profile_id = ?";
      params.push(filter.profileId);
    }
    if (filter.sessionKey !== undefined) {
      sql += " AND session_key = ?";
      params.push(filter.sessionKey);
    }
    if (filter.sessionKeys) {
      if (!filter.sessionKeys.length) return [];
      sql += " AND session_key IN (SELECT value FROM json_each(?))";
      params.push(JSON.stringify(filter.sessionKeys));
    }
    if (filter.since !== undefined) {
      sql += " AND ended_at >= ?";
      params.push(filter.since);
    }
    sql += " ORDER BY ended_at ASC, rowid ASC";
    const rows = handle.prepare(sql).all(...params) as AgentRunRow[];
    return rows.map(rowToAgentRun);
  });

  const usageBySession: AgentRunPort["usageBySession"] = (sessionKeys) => withLedger(connect, new Map<string, SessionUsage>(), (handle) => {
    const result = new Map<string, SessionUsage>();
    if (!sessionKeys.length) return result;
    const rows = handle.prepare(`
      SELECT session_key, SUM(tokens) AS tokens, SUM(input_tokens) AS input_tokens,
             SUM(output_tokens) AS output_tokens, SUM(calls) AS calls, SUM(duration_ms) AS duration_ms,
             CASE WHEN COUNT(tool_calls) = COUNT(*) THEN SUM(tool_calls) END AS tool_calls,
             json_group_array(DISTINCT json_array(model, provider)) FILTER (WHERE tokens > 0) AS models
        FROM agent_runs WHERE session_key IN (SELECT value FROM json_each(?))
       GROUP BY session_key`).all(JSON.stringify(sessionKeys));
    for (const row of rows) {
      const pairs: ModelPair[] = typeof row.models === "string" ? JSON.parse(row.models) : [];
      const keys = new Set(pairs.map(modelKey));
      const model = keys.size > 1 ? UNKNOWN_MODEL : keys.values().next().value;
      result.set(String(row.session_key), {
        tokens: Number(row.tokens),
        inputTokens: Number(row.input_tokens),
        outputTokens: Number(row.output_tokens),
        calls: Number(row.calls),
        ...(typeof row.tool_calls === "number" ? { toolCalls: row.tool_calls } : {}),
        ...(typeof row.duration_ms === "number" ? { durationMs: row.duration_ms } : {}),
        // Different endpoints contributed to the card. Only the per-run details can split them.
        ...(model ? { model } : {}),
      });
    }
    return result;
  });

  const usageByMember: AgentRunPort["usageByMember"] = (since, options) => withLedger(connect, {}, (handle) => {
    if (options?.members.length === 0) {
      return {};
    }
    const windows = [...new Set(options?.tokenWindows)].filter((start) => start > since);
    const extraTokens = windows.map((_, i) => `SUM(tokens) FILTER (WHERE ended_at >= ?) AS window_${i},`).join(" ");
    const roster = options ? "AND member IN (SELECT value FROM json_each(?))" : "";
    const scope = options?.squad;
    const scopeClause = (table: "agent_runs" | "r2") => scope
      ? `AND (${table}.squad_id = ? OR (${table}.squad_id IS NULL AND ${table}.member IN (SELECT value FROM json_each(?))))`
      : "";
    const scopeArgs = scope ? [scope.id, JSON.stringify(scope.includeLegacyFor)] : [];
    const rows = handle
      .prepare(
        `SELECT
           member,
           SUM(tokens) AS tokens,
           SUM(input_tokens) AS input_tokens,
           SUM(output_tokens) AS output_tokens,
           COUNT(*) AS runs,
           MAX(ended_at) AS last_activity_at,
           ${extraTokens}
           (
             SELECT json_array(r2.model, r2.provider) FROM agent_runs r2
             WHERE r2.member = agent_runs.member AND r2.ended_at >= ? AND r2.model IS NOT NULL
             ${scopeClause("r2")}
             ORDER BY r2.ended_at DESC, r2.rowid DESC
             LIMIT 1
           ) AS latest_model
         FROM agent_runs
         WHERE ended_at >= ? ${roster} ${scopeClause("agent_runs")}
         GROUP BY member`,
      )
      .all(...windows, since, ...scopeArgs, since, ...(options ? [JSON.stringify(options.members)] : []), ...scopeArgs) as Array<{
      [key: `window_${number}`]: number | null;
      member: string;
      tokens: number;
      input_tokens: number;
      output_tokens: number;
      runs: number;
      last_activity_at: number | null;
      latest_model: string | null;
    }>;
    const result: AgentUsageByMember = {};
    for (const row of rows) {
      result[row.member] = {
        tokens: Number(row.tokens ?? 0),
        inputTokens: Number(row.input_tokens ?? 0),
        outputTokens: Number(row.output_tokens ?? 0),
        runs: Number(row.runs ?? 0),
        ...(windows.length ? { tokensBySince: Object.fromEntries(windows.map((start, i) => [start, Number(row[`window_${i}`] ?? 0)])) } : {}),
        ...(row.last_activity_at !== null ? { lastActivityAt: Number(row.last_activity_at) } : {}),
        ...projectedModel(row.latest_model),
      };
    }
    return result;
  });

  return { recordAgentRun, listAgentRuns, usageBySession, usageByMember };
}
