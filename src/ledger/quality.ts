// One quality record per finished card and one per workflow run, built from ledger rows.
import type { AgentRunPort, GuardDenialPort, WorkflowApprovalPort } from "./ledger-types.js";
import { UNKNOWN_MODEL, usageModelKey } from "./model-key.js";
import type { LedgerReviewOutcome, ReviewOutcomePort } from "./ports/review-outcomes.js";
import type { LedgerAgentRun, LedgerGuardDenial, LedgerRun, LedgerWorkflowApproval } from "./store.js";

export type TaskLink = { workflow: string; run: number; step: string };

export type ModelUsage = { model: string; runs: number; tokens: number; inputTokens: number; outputTokens: number };

export type MemberUsage = { member: string; tasks: number; tokens: number; inputTokens: number; outputTokens: number };

export type TaskApproval = Pick<LedgerWorkflowApproval, "decision" | "via" | "at">;

export type TaskRecord = {
  cardId: string;
  squad?: string;
  member: string;
  link?: TaskLink;
  /** The ledger run's status: "completed" or "failed". */
  outcome: string;
  accepted: boolean;
  sentBack: number;
  /** Completed and never sent back. */
  firstPass: boolean;
  startedAt?: number;
  completedAt?: number;
  durationMs?: number;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  byModel: ModelUsage[];
  cost: number | null;
  toolCalls: number;
  approvals: TaskApproval[];
  denials: number;
  stampId?: string;
};

export type TaskRecordInput = {
  run: LedgerRun;
  /** The card session's agent runs; without any, tokens come from the ledger run. */
  agentRuns?: readonly LedgerAgentRun[];
  reviews?: readonly LedgerReviewOutcome[];
  /** Only the linked step's approvals are kept. */
  approvals?: readonly LedgerWorkflowApproval[];
  /** Only this card's session, or its time span when a denial names no session, is counted. */
  denials?: readonly LedgerGuardDenial[];
  link?: TaskLink;
};

export type WorkflowRunRecord = {
  squad: string;
  workflow: string;
  run: number;
  revision?: string;
  /** In the workflow's step order. */
  steps: TaskRecord[];
  /** Steps with no recorded card. */
  pendingSteps: string[];
  totals: {
    tasks: number;
    completed: number;
    failed: number;
    firstPass: number;
    sentBack: number;
    tokens: number;
    inputTokens: number;
    outputTokens: number;
    /** The sum of the known costs; null when no step has one. */
    cost: number | null;
    missingCost: number;
    durationMs: number;
    toolCalls: number;
    denials: number;
  };
  byMember: MemberUsage[];
  byModel: ModelUsage[];
};

const byTokens = <T extends { tokens: number }>(name: (entry: T) => string) => (a: T, b: T): number =>
  b.tokens - a.tokens || name(a).localeCompare(name(b));

function addModelUsage(into: Map<string, ModelUsage>, usage: ModelUsage): void {
  const total = into.get(usage.model) ?? { model: usage.model, runs: 0, tokens: 0, inputTokens: 0, outputTokens: 0 };
  total.runs += usage.runs;
  total.tokens += usage.tokens;
  total.inputTokens += usage.inputTokens;
  total.outputTokens += usage.outputTokens;
  into.set(usage.model, total);
}

function usageByModel(run: LedgerRun, agentRuns: readonly LedgerAgentRun[]): ModelUsage[] {
  const models = new Map<string, ModelUsage>();
  const agentTokens = sum(agentRuns, (agentRun) => agentRun.tokens);
  if (agentTokens === 0 && run.tokens > 0) {
    const first = agentRuns[0];
    const model = first ? usageModelKey(first.model, first.provider) ?? run.model ?? UNKNOWN_MODEL : run.model ?? UNKNOWN_MODEL;
    addModelUsage(models, {
      model,
      runs: Math.max(1, agentRuns.length),
      tokens: run.tokens,
      inputTokens: run.inputTokens ?? 0,
      outputTokens: run.outputTokens ?? 0,
    });
    return [...models.values()];
  }
  for (const agentRun of agentRuns) {
    addModelUsage(models, {
      model: usageModelKey(agentRun.model, agentRun.provider) ?? run.model ?? UNKNOWN_MODEL,
      runs: 1,
      tokens: agentRun.tokens,
      inputTokens: agentRun.inputTokens,
      outputTokens: agentRun.outputTokens,
    });
  }
  return [...models.values()].sort(byTokens((usage) => usage.model));
}

function denialBelongs(denial: LedgerGuardDenial, run: LedgerRun): boolean {
  if (denial.member !== run.member) return false;
  if (denial.sessionKey !== undefined && run.sessionKey !== undefined) return denial.sessionKey === run.sessionKey;
  return run.startedAt !== undefined && denial.at >= run.startedAt && denial.at <= (run.completedAt ?? run.sampledAt);
}

const sum = <T>(rows: readonly T[], value: (row: T) => number): number => rows.reduce((total, row) => total + value(row), 0);

export function buildTaskRecord(input: TaskRecordInput): TaskRecord {
  const { run, link } = input;
  const byModel = usageByModel(run, input.agentRuns ?? []);
  const reviews = (input.reviews ?? []).filter((review) => review.cardId === run.cardId);
  const sentBack = reviews.filter((review) => review.decision === "sent-back").length;
  const approvals = link
    ? (input.approvals ?? [])
        .filter((approval) => approval.workflow === link.workflow && approval.run === link.run && approval.step === link.step)
        .map(({ decision, via, at }) => ({ decision, via, at }))
    : [];
  return {
    cardId: run.cardId,
    ...(run.boardId !== undefined ? { squad: run.boardId } : {}),
    member: run.member,
    ...(link ? { link } : {}),
    outcome: run.status,
    accepted: reviews.some((review) => review.decision === "accepted"),
    sentBack,
    firstPass: run.status === "completed" && sentBack === 0,
    ...(run.startedAt !== undefined ? { startedAt: run.startedAt } : {}),
    ...(run.completedAt !== undefined ? { completedAt: run.completedAt } : {}),
    ...(run.durationMs !== undefined ? { durationMs: run.durationMs } : {}),
    tokens: sum(byModel, (usage) => usage.tokens),
    inputTokens: sum(byModel, (usage) => usage.inputTokens),
    outputTokens: sum(byModel, (usage) => usage.outputTokens),
    byModel,
    cost: run.missingCost ? null : run.cost ?? null,
    toolCalls: run.toolCalls ?? 0,
    approvals,
    denials: (input.denials ?? []).filter((denial) => denialBelongs(denial, run)).length,
    ...(run.stampId !== undefined ? { stampId: run.stampId } : {}),
  };
}

export type QualityLedger = AgentRunPort & ReviewOutcomePort & WorkflowApprovalPort & GuardDenialPort;

const DENIAL_SCAN_LIMIT = 500;

/** The task list and run charts only display usage and review outcomes. Fetch each
 * source once for the selected cards. Approval and denial detail stays on demand. */
export function readTaskSummaries(ledger: QualityLedger, runs: readonly LedgerRun[], links: ReadonlyMap<string, TaskLink>): TaskRecord[] {
  if (!runs.length) return [];
  const sessions = new Map<string, LedgerAgentRun[]>();
  const reviews = new Map<string, LedgerReviewOutcome[]>();
  for (const run of runs) {
    if (run.sessionKey !== undefined) sessions.set(run.sessionKey, []);
    reviews.set(run.cardId, []);
  }
  if (sessions.size) {
    for (const row of ledger.listAgentRuns({ sessionKeys: [...sessions.keys()] })) {
      if (row.sessionKey !== undefined) sessions.get(row.sessionKey)?.push(row);
    }
  }
  for (const review of ledger.listReviewOutcomes({ cardIds: [...reviews.keys()] })) {
    reviews.get(review.cardId)?.push(review);
  }
  return runs.map((run) => buildTaskRecord({
    run,
    link: links.get(run.cardId),
    agentRuns: run.sessionKey !== undefined ? sessions.get(run.sessionKey) : undefined,
    reviews: reviews.get(run.cardId),
  }));
}

/** The record of one ledger run, with everything the store holds about its card. */
export function readTaskRecord(ledger: QualityLedger, run: LedgerRun, link?: TaskLink): TaskRecord {
  return buildTaskRecord({
    run,
    agentRuns: run.sessionKey !== undefined ? ledger.listAgentRuns({ sessionKey: run.sessionKey }) : [],
    reviews: ledger.listReviewOutcomes({ cardId: run.cardId }),
    approvals:
      link && run.boardId !== undefined
        ? ledger.listWorkflowApprovals({ squad: run.boardId, workflow: link.workflow, run: link.run })
        : [],
    denials: ledger.listGuardDenials([run.member], run.startedAt ?? 0, DENIAL_SCAN_LIMIT),
    ...(link ? { link } : {}),
  });
}

export function buildWorkflowRunRecord(input: {
  squad: string;
  workflow: string;
  run: number;
  stepOrder: readonly string[];
  tasks: readonly TaskRecord[];
}): WorkflowRunRecord {
  const byStep = new Map<string, TaskRecord>();
  for (const task of input.tasks) {
    if (task.link && task.link.workflow === input.workflow && task.link.run === input.run) byStep.set(task.link.step, task);
  }
  const steps = input.stepOrder.flatMap((step) => {
    const task = byStep.get(step);
    return task ? [task] : [];
  });
  const costs = steps.flatMap((task) => (task.cost === null ? [] : [task.cost]));
  const members = new Map<string, MemberUsage>();
  const models = new Map<string, ModelUsage>();
  for (const task of steps) {
    const member = members.get(task.member) ?? { member: task.member, tasks: 0, tokens: 0, inputTokens: 0, outputTokens: 0 };
    member.tasks += 1;
    member.tokens += task.tokens;
    member.inputTokens += task.inputTokens;
    member.outputTokens += task.outputTokens;
    members.set(task.member, member);
    for (const usage of task.byModel) addModelUsage(models, usage);
  }
  return {
    squad: input.squad,
    workflow: input.workflow,
    run: input.run,
    steps,
    pendingSteps: input.stepOrder.filter((step) => !byStep.has(step)),
    totals: {
      tasks: steps.length,
      completed: steps.filter((task) => task.outcome === "completed").length,
      failed: steps.filter((task) => task.outcome === "failed").length,
      firstPass: steps.filter((task) => task.firstPass).length,
      sentBack: sum(steps, (task) => task.sentBack),
      tokens: sum(steps, (task) => task.tokens),
      inputTokens: sum(steps, (task) => task.inputTokens),
      outputTokens: sum(steps, (task) => task.outputTokens),
      cost: costs.length ? sum(costs, (cost) => cost) : null,
      missingCost: steps.length - costs.length,
      durationMs: sum(steps, (task) => task.durationMs ?? 0),
      toolCalls: sum(steps, (task) => task.toolCalls),
      denials: sum(steps, (task) => task.denials),
    },
    byMember: [...members.values()].sort(byTokens((member) => member.member)),
    byModel: [...models.values()].sort(byTokens((usage) => usage.model)),
  };
}

const count = (value: number): string => value.toLocaleString("en-US");

export function formatDuration(ms: number | undefined): string {
  if (ms === undefined) return "n/a";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

const formatCost = (cost: number | null): string => (cost === null ? "n/a" : `$${cost.toFixed(4)}`);

const formatTokens = (usage: { tokens: number; inputTokens: number; outputTokens: number }): string =>
  `${count(usage.tokens)} (${count(usage.inputTokens)} in, ${count(usage.outputTokens)} out)`;

function formatReview(record: TaskRecord): string {
  if (record.sentBack > 0) return `sent back ${record.sentBack}x${record.accepted ? ", then accepted" : ""}`;
  return record.accepted ? "accepted" : "not reviewed";
}

function table(header: string[], rows: string[][]): string[] {
  return [`| ${header.join(" | ")} |`, `| ${header.map(() => "---").join(" | ")} |`, ...rows.map((row) => `| ${row.join(" | ")} |`)];
}

const modelTable = (models: readonly ModelUsage[]): string[] =>
  table(
    ["Model", "Runs", "Tokens", "Input", "Output"],
    models.map((usage) => [usage.model, count(usage.runs), count(usage.tokens), count(usage.inputTokens), count(usage.outputTokens)]),
  );

export function taskRecordMarkdown(record: TaskRecord): string {
  return [
    `# Card ${record.cardId}`,
    "",
    `- Member: ${record.member}`,
    ...(record.squad !== undefined ? [`- Squad: ${record.squad}`] : []),
    ...(record.link ? [`- Workflow: ${record.link.workflow} run ${record.link.run}, step ${record.link.step}`] : []),
    `- Outcome: ${record.outcome}`,
    `- Review: ${formatReview(record)}`,
    `- Time: ${formatDuration(record.durationMs)}`,
    `- Tokens: ${formatTokens(record)}`,
    `- Cost: ${formatCost(record.cost)}`,
    `- Tool calls: ${count(record.toolCalls)}`,
    ...(record.approvals.length ? [`- Approvals: ${record.approvals.map((approval) => `${approval.decision} via ${approval.via}`).join(", ")}`] : []),
    ...(record.denials > 0 ? [`- Blocked network requests: ${count(record.denials)}`] : []),
    "",
    ...modelTable(record.byModel),
  ].join("\n");
}

export function workflowRunRecordMarkdown(record: WorkflowRunRecord): string {
  const { totals } = record;
  return [
    `# ${record.workflow} run ${record.run} (${record.squad})`,
    "",
    `- Steps: ${totals.tasks} of ${totals.tasks + record.pendingSteps.length} recorded, ${totals.completed} completed, ${totals.failed} failed`,
    `- First pass: ${totals.firstPass} of ${totals.tasks}`,
    `- Sent back: ${count(totals.sentBack)}`,
    `- Time: ${formatDuration(totals.durationMs)}`,
    `- Tokens: ${formatTokens(totals)}`,
    `- Cost: ${formatCost(totals.cost)}`,
    `- Tool calls: ${count(totals.toolCalls)}`,
    ...(record.pendingSteps.length ? [`- Not recorded yet: ${record.pendingSteps.join(", ")}`] : []),
    "",
    ...table(
      ["Step", "Member", "Outcome", "Review", "Time", "Tokens", "Tool calls"],
      record.steps.map((task) => [
        task.link?.step ?? task.cardId,
        task.member,
        task.outcome,
        formatReview(task),
        formatDuration(task.durationMs),
        count(task.tokens),
        count(task.toolCalls),
      ]),
    ),
    "",
    "## Tokens by member",
    "",
    ...table(
      ["Member", "Tasks", "Tokens", "Input", "Output"],
      record.byMember.map((member) => [member.member, count(member.tasks), count(member.tokens), count(member.inputTokens), count(member.outputTokens)]),
    ),
    "",
    "## Tokens by model",
    "",
    ...modelTable(record.byModel),
  ].join("\n");
}
