// Workflow grades and optional operator feedback (score 0-100 + comment) stored in the squad ledger.
import type { DatabaseSync } from "node:sqlite";
import { withImmediateTx, withLedger, type LedgerConnection } from "../sqlite-tx.js";

export type GradeRubricDimension = {
  score: number;
  rationale: string;
};

export type WorkflowGradeRubric = {
  quality: GradeRubricDimension;
  completeness: GradeRubricDimension;
  efficiency: GradeRubricDimension;
  adherence: GradeRubricDimension;
  reliability: GradeRubricDimension;
};

export type WorkflowGradeMetrics = {
  /** Recorded on every card in a complete run. Missing or mixed revisions cannot be compared. */
  revision?: string;
  steps?: Array<{
    id: string;
    title: string;
    firstPass: boolean;
    sentBack: number;
    tokens: number;
    durationMs?: number;
    cost: number | null;
    stampId?: string;
    models?: string[];
  }>;
  /** Real model ids recorded per step id in this run. */
  modelsUsed?: Record<string, string[]>;
  tasks: number;
  completed: number;
  failed: number;
  firstPass: number;
  sentBack: number;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cost: number | null;
  durationMs: number;
  toolCalls: number;
  denials: number;
  successRatePct: number;
};

export type WorkflowGradeFinding = {
  severity: "high" | "medium" | "low";
  stepId?: string;
  category: string;
  detail: string;
  evidence: string;
};

export type WorkflowGradeSuggestionStatus = "pending" | "proposed" | "applied" | "dismissed" | "superseded";

export type WorkflowSuggestionProposal = {
  id: string;
  sourceRevision: string;
  revision: string;
};

export type WorkflowGradeRootCause = "workflow" | "skill" | "model" | "policy" | "mixed";

export type WorkflowModelAssessment = {
  suspectedModelIssue: boolean;
  affectedStepIds: string[];
  summary: string;
};

export type WorkflowGradeSuggestion = {
  id: string;
  kind: "workflow_patch" | "skill_patch" | "model_change" | "policy_change";
  target: string;
  summary: string;
  rationale: string;
  skillName?: string;
  recommendedModel?: string;
  status: WorkflowGradeSuggestionStatus;
  proposal?: WorkflowSuggestionProposal;
};

export type AuditImpartiality =
  | "local-isolated"
  | "cross-provider-elite"
  | "same-provider-elite-isolated"
  | "producer-provider-unknown"
  | "operator-override";

export type AuditTrigger = "on-demand" | "scheduled" | "after-run";

export type LedgerWorkflowGrade = {
  id: string;
  squad: string;
  workflow: string;
  runNumber: number;
  trigger: AuditTrigger;
  auditorModel: string;
  auditorProvider: string;
  impartiality: AuditImpartiality;
  scoredAt: number;
  overallScore: number;
  rubric: WorkflowGradeRubric;
  metrics: WorkflowGradeMetrics;
  findings: WorkflowGradeFinding[];
  suggestions: WorkflowGradeSuggestion[];
  summary: string;
  rootCause?: WorkflowGradeRootCause;
  modelAssessment?: WorkflowModelAssessment;
  stampDigest?: string;
  userScore?: number;
  userComment?: string;
  userRatedAt?: number;
};

export type ListWorkflowGradesFilter = {
  squad?: string;
  workflow?: string;
  runNumber?: number;
  limit?: number;
};

export type WorkflowGradeRatingInput = {
  score?: number | null;
  comment?: string | null;
  at: number;
};

export const USER_COMMENT_MAX_CHARS = 4000;

export type WorkflowAuditHistory = {
  graded: Map<string, Set<number>>;
  auditsToday: number;
  lastScheduled?: number;
};

export type WorkflowGradePort = {
  recordWorkflowGrade(grade: LedgerWorkflowGrade): void;
  listWorkflowGrades(filter?: ListWorkflowGradesFilter): LedgerWorkflowGrade[];
  getWorkflowGrade(id: string): LedgerWorkflowGrade | undefined;
  rateWorkflowGrade(id: string, feedback: WorkflowGradeRatingInput): LedgerWorkflowGrade | undefined;
  setGradeSuggestionStatus(gradeId: string, suggestionId: string, status: WorkflowGradeSuggestionStatus, proposal?: WorkflowSuggestionProposal): LedgerWorkflowGrade | undefined;
  workflowAuditHistory(squad: string, since: number): WorkflowAuditHistory | undefined;
};

/** The bounded grade feed is for display. Scheduling must see even runs older than that window. */
export function workflowAuditHistory(db: DatabaseSync, squad: string, since: number): WorkflowAuditHistory {
  const history: WorkflowAuditHistory = { graded: new Map(), auditsToday: 0 };
  const rows = db.prepare(`
    SELECT workflow, run_number,
      MAX(scored_at) FILTER (WHERE trigger <> 'on-demand') AS scheduled,
      COUNT(*) FILTER (WHERE trigger <> 'on-demand' AND scored_at > ?) AS recent
    FROM workflow_grades WHERE squad = ? GROUP BY workflow, run_number
  `).iterate(since, squad);
  for (const row of rows) {
    const id = String(row.workflow);
    const runs = history.graded.get(id) ?? new Set<number>();
    runs.add(Number(row.run_number));
    history.graded.set(id, runs);
    history.auditsToday += Number(row.recent);
    if (typeof row.scheduled === "number") history.lastScheduled = Math.max(row.scheduled, history.lastScheduled ?? 0);
  }
  return history;
}

export const WORKFLOW_GRADES_DDL = `
  CREATE TABLE IF NOT EXISTS workflow_grades (
    id TEXT PRIMARY KEY,
    squad TEXT NOT NULL,
    workflow TEXT NOT NULL,
    run_number INTEGER NOT NULL,
    trigger TEXT NOT NULL,
    auditor_model TEXT NOT NULL,
    auditor_provider TEXT NOT NULL,
    impartiality TEXT NOT NULL,
    scored_at INTEGER NOT NULL,
    overall_score REAL NOT NULL,
    rubric_json TEXT NOT NULL,
    metrics_json TEXT NOT NULL,
    findings_json TEXT NOT NULL,
    suggestions_json TEXT NOT NULL,
    summary TEXT NOT NULL,
    root_cause TEXT,
    model_assessment_json TEXT,
    stamp_digest TEXT,
    user_score REAL,
    user_comment TEXT,
    user_rated_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_workflow_grades_lookup ON workflow_grades(squad, workflow, run_number, scored_at DESC);
`;

const migratedGradeDbs = new WeakSet<DatabaseSync>();

function ensureWorkflowGradeColumns(db: DatabaseSync): void {
  if (migratedGradeDbs.has(db)) return;
  const cols = new Set(
    (db.prepare("SELECT name FROM pragma_table_info('workflow_grades')").all() as Array<{ name: string }>).map((row) => row.name),
  );
  if (cols.size === 0) return;
  if (!cols.has("root_cause") || !cols.has("model_assessment_json")) {
    withImmediateTx(db, () => {
      const current = new Set(
        (db.prepare("SELECT name FROM pragma_table_info('workflow_grades')").all() as Array<{ name: string }>).map((row) => row.name),
      );
      if (!current.has("root_cause")) db.exec("ALTER TABLE workflow_grades ADD COLUMN root_cause TEXT");
      if (!current.has("model_assessment_json")) db.exec("ALTER TABLE workflow_grades ADD COLUMN model_assessment_json TEXT");
    });
  }
  migratedGradeDbs.add(db);
}

type WorkflowGradeRow = {
  id: string;
  squad: string;
  workflow: string;
  run_number: number;
  trigger: AuditTrigger;
  auditor_model: string;
  auditor_provider: string;
  impartiality: AuditImpartiality;
  scored_at: number;
  overall_score: number;
  rubric_json: string;
  metrics_json: string;
  findings_json: string;
  suggestions_json: string;
  summary: string;
  root_cause?: WorkflowGradeRootCause | null;
  model_assessment_json?: string | null;
  stamp_digest: string | null;
  user_score: number | null;
  user_comment: string | null;
  user_rated_at: number | null;
};

function rowToWorkflowGrade(row: WorkflowGradeRow): LedgerWorkflowGrade {
  return {
    id: row.id,
    squad: row.squad,
    workflow: row.workflow,
    runNumber: row.run_number,
    trigger: row.trigger,
    auditorModel: row.auditor_model,
    auditorProvider: row.auditor_provider,
    impartiality: row.impartiality,
    scoredAt: row.scored_at,
    overallScore: row.overall_score,
    rubric: JSON.parse(row.rubric_json) as WorkflowGradeRubric,
    metrics: JSON.parse(row.metrics_json) as WorkflowGradeMetrics,
    findings: JSON.parse(row.findings_json) as WorkflowGradeFinding[],
    suggestions: JSON.parse(row.suggestions_json) as WorkflowGradeSuggestion[],
    summary: row.summary,
    ...(row.root_cause != null ? { rootCause: row.root_cause } : {}),
    ...(row.model_assessment_json != null ? { modelAssessment: JSON.parse(row.model_assessment_json) as WorkflowModelAssessment } : {}),
    ...(row.stamp_digest !== null ? { stampDigest: row.stamp_digest } : {}),
    ...(row.user_score !== null ? { userScore: row.user_score } : {}),
    ...(row.user_comment !== null ? { userComment: row.user_comment } : {}),
    ...(row.user_rated_at !== null ? { userRatedAt: row.user_rated_at } : {}),
  };
}

export function insertWorkflowGrade(db: DatabaseSync, grade: LedgerWorkflowGrade): void {
  ensureWorkflowGradeColumns(db);
  db.prepare(
    `INSERT INTO workflow_grades (
       id, squad, workflow, run_number, trigger, auditor_model, auditor_provider, impartiality,
       scored_at, overall_score, rubric_json, metrics_json, findings_json, suggestions_json,
       summary, root_cause, model_assessment_json, stamp_digest, user_score, user_comment, user_rated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       trigger=excluded.trigger, auditor_model=excluded.auditor_model,
       auditor_provider=excluded.auditor_provider, impartiality=excluded.impartiality,
       scored_at=excluded.scored_at, overall_score=excluded.overall_score,
       rubric_json=excluded.rubric_json, metrics_json=excluded.metrics_json,
       findings_json=excluded.findings_json, suggestions_json=excluded.suggestions_json,
       summary=excluded.summary, root_cause=excluded.root_cause,
       model_assessment_json=excluded.model_assessment_json, stamp_digest=excluded.stamp_digest`,
  ).run(
    grade.id,
    grade.squad,
    grade.workflow,
    grade.runNumber,
    grade.trigger,
    grade.auditorModel,
    grade.auditorProvider,
    grade.impartiality,
    grade.scoredAt,
    grade.overallScore,
    JSON.stringify(grade.rubric),
    JSON.stringify(grade.metrics),
    JSON.stringify(grade.findings),
    JSON.stringify(grade.suggestions),
    grade.summary,
    grade.rootCause ?? null,
    grade.modelAssessment ? JSON.stringify(grade.modelAssessment) : null,
    grade.stampDigest ?? null,
    grade.userScore ?? null,
    grade.userComment ?? null,
    grade.userRatedAt ?? null,
  );
}

export function selectWorkflowGradeById(db: DatabaseSync, id: string): LedgerWorkflowGrade | undefined {
  const row = db.prepare("SELECT * FROM workflow_grades WHERE id = ?").get(id) as WorkflowGradeRow | undefined;
  return row ? rowToWorkflowGrade(row) : undefined;
}

/** Newest first. */
export function selectWorkflowGrades(
  db: DatabaseSync,
  filter: ListWorkflowGradesFilter = {},
): LedgerWorkflowGrade[] {
  const where: string[] = [];
  const params: Array<string | number> = [];
  if (filter.squad !== undefined) {
    where.push("squad = ?");
    params.push(filter.squad);
  }
  if (filter.workflow !== undefined) {
    where.push("workflow = ?");
    params.push(filter.workflow);
  }
  if (filter.runNumber !== undefined) {
    where.push("run_number = ?");
    params.push(filter.runNumber);
  }
  const limit = filter.limit !== undefined && Number.isInteger(filter.limit) && filter.limit > 0
    ? Math.min(filter.limit, 200)
    : 50;
  params.push(limit);
  const sql = `SELECT * FROM workflow_grades${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY scored_at DESC, rowid DESC LIMIT ?`;
  return (db.prepare(sql).all(...params) as WorkflowGradeRow[]).map(rowToWorkflowGrade);
}

export function updateWorkflowGradeRating(
  db: DatabaseSync,
  id: string,
  feedback: WorkflowGradeRatingInput,
): LedgerWorkflowGrade | undefined {
  return withImmediateTx(db, () => {
    const existing = selectWorkflowGradeById(db, id);
    if (!existing) return undefined;
    let nextScore: number | null = existing.userScore ?? null;
    if (feedback.score !== undefined) {
      if (feedback.score === null) {
        nextScore = null;
      } else if (typeof feedback.score === "number" && Number.isFinite(feedback.score) && feedback.score >= 0 && feedback.score <= 100) {
        nextScore = Math.round(feedback.score * 10) / 10;
      } else {
        throw new Error("user score must be a number between 0 and 100");
      }
    }
    let nextComment: string | null = existing.userComment ?? null;
    if (feedback.comment !== undefined) {
      if (feedback.comment === null) {
        nextComment = null;
      } else {
        const trimmed = feedback.comment.trim();
        if (trimmed.length > USER_COMMENT_MAX_CHARS) {
          throw new Error(`user comment must be at most ${USER_COMMENT_MAX_CHARS} characters`);
        }
        nextComment = trimmed || null;
      }
    }
    const ratedAt = nextScore === null && nextComment === null ? null : feedback.at;
    db.prepare(
      "UPDATE workflow_grades SET user_score = ?, user_comment = ?, user_rated_at = ? WHERE id = ?",
    ).run(nextScore, nextComment, ratedAt, id);
    return selectWorkflowGradeById(db, id);
  });
}

export function updateWorkflowGradeSuggestionStatus(
  db: DatabaseSync,
  gradeId: string,
  suggestionId: string,
  status: WorkflowGradeSuggestionStatus,
  proposal?: WorkflowSuggestionProposal,
): LedgerWorkflowGrade | undefined {
  return withImmediateTx(db, () => {
    const existing = selectWorkflowGradeById(db, gradeId);
    if (!existing) return undefined;
    let changed = false;
    const updated = existing.suggestions.map((suggestion) => {
      if (suggestion.id !== suggestionId) return suggestion;
      if (suggestion.status === "proposed") {
        if (!proposal || suggestion.proposal?.id !== proposal.id || status === "proposed") return suggestion;
      } else if (suggestion.status !== "pending") return suggestion;
      if (status === "proposed" && (!proposal || suggestion.kind !== "workflow_patch")) return suggestion;
      if (status === "applied" && suggestion.kind === "workflow_patch" && suggestion.status !== "proposed") return suggestion;
      changed = true;
      return { ...suggestion, status, ...(proposal ? { proposal } : {}) };
    });
    if (!changed) return undefined;
    db.prepare("UPDATE workflow_grades SET suggestions_json = ? WHERE id = ?").run(JSON.stringify(updated), gradeId);
    return selectWorkflowGradeById(db, gradeId);
  });
}

export function workflowGradePort(connect: LedgerConnection): WorkflowGradePort {
  const recordWorkflowGrade = (grade: LedgerWorkflowGrade): void =>
    withLedger(connect, undefined, (handle) => insertWorkflowGrade(handle, grade));

  const listWorkflowGrades = (filter?: ListWorkflowGradesFilter): LedgerWorkflowGrade[] =>
    withLedger(connect, [], (handle) => selectWorkflowGrades(handle, filter));

  const getWorkflowGrade = (id: string): LedgerWorkflowGrade | undefined =>
    withLedger(connect, undefined, (handle) => selectWorkflowGradeById(handle, id));

  const rateWorkflowGrade = (id: string, feedback: WorkflowGradeRatingInput): LedgerWorkflowGrade | undefined =>
    withLedger(connect, undefined, (handle) => updateWorkflowGradeRating(handle, id, feedback));

  const setGradeSuggestionStatus = (
    gradeId: string,
    suggestionId: string,
    status: WorkflowGradeSuggestionStatus,
    proposal?: WorkflowSuggestionProposal,
  ): LedgerWorkflowGrade | undefined =>
    withLedger(connect, undefined, (handle) => updateWorkflowGradeSuggestionStatus(handle, gradeId, suggestionId, status, proposal));

  return {
    recordWorkflowGrade,
    listWorkflowGrades,
    getWorkflowGrade,
    rateWorkflowGrade,
    setGradeSuggestionStatus,
    workflowAuditHistory: (squad, since) => withLedger(connect, undefined, (handle) => workflowAuditHistory(handle, squad, since)),
  };
}
