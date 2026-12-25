// What the squad ledger records and the interface its store offers.
import type { PluginLogger } from "../../api.js";
import type { CardBranchPort } from "./ports/card-branches.js";
import type { NotificationState } from "./ports/notification-state.js";
import type { ReviewOutcomePort } from "./ports/review-outcomes.js";
import type { WorkflowGradePort } from "./ports/workflow-grades.js";

export type SkillStamp = {
  name: string;
  sha256: string | null;
  declaredVersion?: string;
};

export type LedgerRun = {
  cardId: string;
  member: string;
  sessionKey?: string;
  runId?: string;
  boardId?: string;
  status: string;
  model?: string;
  startedAt?: number;
  completedAt?: number;
  durationMs?: number;
  tokens: number;
  inputTokens?: number;
  outputTokens?: number;
  cost?: number | null;
  missingCost?: boolean;
  toolCalls?: number;
  stampId?: string;
  sampledAt: number;
};

/** The squad a stamp was taken in: its version, and the digest and revision of its manifest. */
export type SquadStamp = { version: string; digest: string; rev: number };

export type LedgerStampInput = {
  member: string;
  at: number;
  skills: readonly SkillStamp[];
  squad?: SquadStamp;
};

export type LedgerStamp = {
  id: string;
  member: string;
  at: number;
  skills: SkillStamp[];
  skillsDigest: string;
  squad?: SquadStamp;
};

export type ListRunsFilter = {
  member?: string;
  cardIds?: readonly string[];
  /** Include old records without a board id only when the current board contains that card. */
  records?: { boardId: string; since: number; boardCards: readonly string[] };
  /** Limit panel reads to one roster and its unscoped historical rows. */
  panel?: { members: string[]; boardId: string; since: number; stampIds: string[] };
  since?: number;
  until?: number;
};

/** One agent run, recorded from the host's `llm_output`/`agent_end` hooks (../ledger/hooks.js) —
 * not from a `sessions.usage` poll. */
export type LedgerAgentRun = {
  runId: string;
  member: string;
  sessionKey?: string;
  model?: string;
  provider?: string;
  startedAt: number;
  endedAt: number;
  durationMs?: number;
  success: boolean;
  error?: string;
  inputTokens: number;
  outputTokens: number;
  tokens: number;
  calls: number;
  toolCalls?: number;
  squadId?: string;
  profileId?: string;
};

export type ListAgentRunsFilter = {
  member?: string;
  squadId?: string;
  profileId?: string;
  sessionKey?: string;
  sessionKeys?: readonly string[];
  since?: number;
};

export type SessionUsage = Pick<LedgerAgentRun, "tokens" | "inputTokens" | "outputTokens" | "calls" | "toolCalls" | "durationMs" | "model">;

export type AgentUsageByMember = Record<
  string,
  { tokens: number; inputTokens: number; outputTokens: number; runs: number; lastActivityAt?: number; model?: string; tokensBySince?: Record<number, number> }
>;

/** One row per committed skill change in a member's workspace, recorded from the host's
 * `skill_changed` hook (../workshop/hooks.js). The id is deterministic per event, so a repeated
 * delivery updates the row rather than inserting a second one. */
export type LedgerSkillChange = {
  id: string;
  agentId: string;
  skillName: string;
  action: string;
  source: string;
  occurredAt: string;
};

export type LedgerGuardDenial = {
  id: string;
  member: string;
  sandbox: string;
  sessionKey?: string;
  at: number;
  binary: string;
  host: string;
  port: number;
  reason: string;
  decision?: "allowed-once" | "allowed-always";
  decidedAt?: number;
};

/** One decision on one gated step of one workflow run. */
export type LedgerWorkflowApproval = {
  id: string;
  squad: string;
  workflow: string;
  run: number;
  step: string;
  decision: "approved" | "denied";
  via: "tab" | "prompt" | "lobster";
  /** Workflow and card snapshot the operator reviewed. Unbound history cannot unlock a gate. */
  binding?: string | null;
  /** The agent that called squad_assign; null for the tab. */
  requested_by: string | null;
  at: number;
};

export type RunPort = {
  recordRun(run: LedgerRun): void;
  /** Commit a poll's samples together. Report a failure against each affected card. */
  recordSamples(runs: readonly LedgerRun[]): Map<string, unknown>;
  getRun(cardId: string): LedgerRun | undefined;
  countRuns(): number;
  listRuns(filter?: ListRunsFilter): LedgerRun[];
};

export type StampPort = {
  recordStamp(stamp: LedgerStampInput): LedgerStamp;
  latestStamp(member: string, at?: number): LedgerStamp | undefined;
  listStamps(member?: string | { ids: readonly string[] }, limit?: number): LedgerStamp[];
};

export type AgentRunPort = {
  recordAgentRun(run: LedgerAgentRun): void;
  listAgentRuns(filter?: ListAgentRunsFilter): LedgerAgentRun[];
  usageBySession(sessionKeys: readonly string[]): Map<string, SessionUsage>;
  usageByMember(since: number, options?: {
    members: readonly string[];
    tokenWindows?: readonly number[];
    squad?: { id: string; includeLegacyFor: readonly string[] };
  }): AgentUsageByMember;
};

export type SkillChangePort = {
  recordSkillChange(row: LedgerSkillChange): void;
  /** Newest first, at most `limit` rows (default 50) for the given members. */
  listSkillChanges(members: readonly string[], limit?: number): LedgerSkillChange[];
};

export type GuardDenialPort = {
  /** Returns the number of new denials stored. Existing denials keep their decisions. */
  recordGuardDenials(rows: readonly Omit<LedgerGuardDenial, "id" | "decision" | "decidedAt">[]): number;
  /** Newest first, at most `limit` rows (default 50) for the given members from `since` on. */
  listGuardDenials(members: readonly string[], since: number, limit?: number): LedgerGuardDenial[];
  countGuardDenials(members: readonly string[], since: number): number;
  /** The newest stored denial of one member, sandbox, host, port and binary. */
  findGuardDenial(match: { member: string; sandbox: string; host: string; port: number; binary: string }): LedgerGuardDenial | undefined;
  /** Marks a member's undecided denials of one host and port; returns how many. */
  decideGuardDenials(
    match: { member: string; host: string; port: number; binary?: string; sandbox?: string },
    decision: "allowed-once" | "allowed-always",
    at: number,
  ): number;
};

export type WorkflowApprovalPort = {
  recordWorkflowApproval(row: Omit<LedgerWorkflowApproval, "id">): void;
  /** Oldest first. */
  listWorkflowApprovals(filter: { squad: string; workflow?: string; run?: number }): LedgerWorkflowApproval[];
};

export type LedgerStatus = {
  /** Set when the store could not be opened; every ledger method is then a safe no-op. */
  readonly unavailable?: string;
};

export type Ledger = RunPort &
  StampPort &
  AgentRunPort &
  SkillChangePort &
  GuardDenialPort &
  WorkflowApprovalPort &
  ReviewOutcomePort &
  CardBranchPort &
  WorkflowGradePort &
  LedgerStatus & {
    notificationState(): NotificationState | undefined;
    close(): void;
  };

export type OpenLedgerOptions = {
  /** Where an open failure is reported. Defaults to `console`. */
  logger?: Pick<PluginLogger, "error">;
};
