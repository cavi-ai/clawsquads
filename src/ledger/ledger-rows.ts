// The ledger's SQLite rows and the mapping between a row and the record it stores.
import { createHash } from "node:crypto";

import type {
  LedgerAgentRun,
  LedgerGuardDenial,
  LedgerRun,
  LedgerSkillChange,
  LedgerStamp,
  SkillStamp,
  SquadStamp,
} from "./ledger-types.js";

export type RunRow = {
  card_id: string;
  member: string;
  session_key: string | null;
  run_id: string | null;
  board_id: string | null;
  status: string;
  model: string | null;
  started_at: number | null;
  completed_at: number | null;
  duration_ms: number | null;
  tokens: number;
  input_tokens: number | null;
  output_tokens: number | null;
  cost: number | null;
  missing_cost: number;
  tool_calls: number | null;
  stamp_id: string | null;
  sampled_at: number;
};

export type AgentRunRow = {
  run_id: string;
  member: string;
  squad_id: string | null;
  profile_id: string | null;
  session_key: string | null;
  model: string | null;
  provider: string | null;
  started_at: number;
  ended_at: number;
  duration_ms: number | null;
  success: number;
  error: string | null;
  input_tokens: number;
  output_tokens: number;
  tokens: number;
  calls: number;
  tool_calls: number | null;
};

export type SkillChangeRow = {
  id: string;
  agent_id: string;
  skill_name: string;
  action: string;
  source: string;
  occurred_at: string;
};

export type GuardDenialRow = {
  id: string;
  member: string;
  sandbox: string;
  session_key: string | null;
  at: number;
  binary: string;
  host: string;
  port: number;
  reason: string;
  decision: "allowed-once" | "allowed-always" | null;
  decided_at: number | null;
};

export type StampRow = {
  id: string;
  member: string;
  at: number;
  skills_json: string;
  skills_digest: string;
  squad_version: string | null;
  squad_digest: string | null;
  squad_rev: number | null;
};

/** Sorted by name so the same skill state always serializes to the same bytes. */
export function canonicalSkillsJson(skills: readonly SkillStamp[]): string {
  const sorted = [...skills]
    .map((skill) => ({
      name: skill.name,
      sha256: skill.sha256,
      ...(skill.declaredVersion !== undefined ? { declaredVersion: skill.declaredVersion } : {}),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return JSON.stringify(sorted);
}

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** One id per member, skill state and manifest revision, so runs after a squad change are counted apart. */
export function stampId(member: string, skillsDigest: string, squad?: SquadStamp): string {
  return sha256(member + skillsDigest + (squad ? `${squad.digest}:${squad.rev}` : ""));
}

export function toRunRow(run: LedgerRun): RunRow {
  return {
    card_id: run.cardId,
    member: run.member,
    session_key: run.sessionKey ?? null,
    run_id: run.runId ?? null,
    board_id: run.boardId ?? null,
    status: run.status,
    model: run.model ?? null,
    started_at: run.startedAt ?? null,
    completed_at: run.completedAt ?? null,
    duration_ms: run.durationMs ?? null,
    tokens: run.tokens,
    input_tokens: run.inputTokens ?? null,
    output_tokens: run.outputTokens ?? null,
    cost: run.cost ?? null,
    missing_cost: run.missingCost ? 1 : 0,
    tool_calls: run.toolCalls ?? null,
    stamp_id: run.stampId ?? null,
    sampled_at: run.sampledAt,
  };
}

export function rowToRun(row: RunRow): LedgerRun {
  return {
    cardId: row.card_id,
    member: row.member,
    ...(row.session_key !== null ? { sessionKey: row.session_key } : {}),
    ...(row.run_id !== null ? { runId: row.run_id } : {}),
    ...(row.board_id !== null ? { boardId: row.board_id } : {}),
    status: row.status,
    ...(row.model !== null ? { model: row.model } : {}),
    ...(row.started_at !== null ? { startedAt: row.started_at } : {}),
    ...(row.completed_at !== null ? { completedAt: row.completed_at } : {}),
    ...(row.duration_ms !== null ? { durationMs: row.duration_ms } : {}),
    tokens: row.tokens,
    ...(row.input_tokens !== null ? { inputTokens: row.input_tokens } : {}),
    ...(row.output_tokens !== null ? { outputTokens: row.output_tokens } : {}),
    cost: row.cost,
    missingCost: row.missing_cost !== 0,
    ...(row.tool_calls !== null ? { toolCalls: row.tool_calls } : {}),
    ...(row.stamp_id !== null ? { stampId: row.stamp_id } : {}),
    sampledAt: row.sampled_at,
  };
}

export function toAgentRunRow(run: LedgerAgentRun): AgentRunRow {
  return {
    run_id: run.runId,
    member: run.member,
    squad_id: run.squadId ?? null,
    profile_id: run.profileId ?? null,
    session_key: run.sessionKey ?? null,
    model: run.model ?? null,
    provider: run.provider ?? null,
    started_at: run.startedAt,
    ended_at: run.endedAt,
    duration_ms: run.durationMs ?? null,
    success: run.success ? 1 : 0,
    error: run.error ?? null,
    input_tokens: run.inputTokens,
    output_tokens: run.outputTokens,
    tokens: run.tokens,
    calls: run.calls,
    tool_calls: run.toolCalls ?? null,
  };
}

export function rowToAgentRun(row: AgentRunRow): LedgerAgentRun {
  return {
    runId: row.run_id,
    member: row.member,
    ...(row.squad_id !== null ? { squadId: row.squad_id } : {}),
    ...(row.profile_id !== null ? { profileId: row.profile_id } : {}),
    ...(row.session_key !== null ? { sessionKey: row.session_key } : {}),
    ...(row.model !== null ? { model: row.model } : {}),
    ...(row.provider !== null ? { provider: row.provider } : {}),
    startedAt: row.started_at,
    endedAt: row.ended_at,
    ...(row.duration_ms !== null ? { durationMs: row.duration_ms } : {}),
    success: row.success !== 0,
    ...(row.error !== null ? { error: row.error } : {}),
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    tokens: row.tokens,
    calls: row.calls,
    ...(row.tool_calls !== null ? { toolCalls: row.tool_calls } : {}),
  };
}

export function rowToSkillChange(row: SkillChangeRow): LedgerSkillChange {
  return {
    id: row.id,
    agentId: row.agent_id,
    skillName: row.skill_name,
    action: row.action,
    source: row.source,
    occurredAt: row.occurred_at,
  };
}

export function rowToGuardDenial(row: GuardDenialRow): LedgerGuardDenial {
  return {
    id: row.id,
    member: row.member,
    sandbox: row.sandbox,
    ...(row.session_key !== null ? { sessionKey: row.session_key } : {}),
    at: row.at,
    binary: row.binary,
    host: row.host,
    port: row.port,
    reason: row.reason,
    ...(row.decision !== null ? { decision: row.decision } : {}),
    ...(row.decided_at !== null ? { decidedAt: row.decided_at } : {}),
  };
}

export function rowToStamp(row: StampRow): LedgerStamp {
  return {
    id: row.id,
    member: row.member,
    at: row.at,
    skills: JSON.parse(row.skills_json) as SkillStamp[],
    skillsDigest: row.skills_digest,
    ...(row.squad_version !== null && row.squad_digest !== null && row.squad_rev !== null
      ? { squad: { version: row.squad_version, digest: row.squad_digest, rev: row.squad_rev } }
      : {}),
  };
}
