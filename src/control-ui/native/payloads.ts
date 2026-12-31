// What the gateway methods answer the native Control UI with.

export type SquadSkinPayload = {
  id: string;
  label: string;
  tokens?: Record<string, string>;
  shape?: { radius?: string };
};

type SquadMemberPayload = {
  id: string;
  name: string;
  emoji: string | null;
  tier: "coordinator" | "specialist";
  role: string;
  domain: string | null;
  model?: string | null;
  homeSquad?: string;
  laneCount?: number;
  known: boolean | null;
};

export type SquadLiveCardPayload = {
  id: string;
  title: string;
  status: string;
  agentId?: string;
  sessionKey?: string;
  startedAt?: number;
  priority?: string;
  attempts?: number;
  workflowId?: string;
  stepId?: string;
  awaitingApproval?: boolean;
  runName?: string;
  updatedAt: number;
  result?: string;
  update?: string;
  eventAt?: number;
  approvalId?: string;
  requestedAt?: number;
};

type SquadWorkflowGradeSummary = {
  id: string;
  runNumber: number;
  overallScore: number;
  auditorModel: string;
  impartiality: string;
  scoredAt: number;
  userScore?: number;
  userComment?: string;
};

export type SquadWorkflowPayload = {
  id: string;
  name: string;
  goal: string | null;
  project: string | null;
  stepCount?: number;
  waves: string[][];
  hasApproval?: boolean;
  latestGrade?: SquadWorkflowGradeSummary;
  steps?: Array<{ id: string; title: string; runner: string; needs?: string[]; approval?: { prompt: string } }>;
};

export type WorkflowGradesResponse = {
  squadId: string | null;
  grades: Array<{
    id: string;
    workflow: string;
    runNumber: number;
    overallScore: number;
    auditorModel: string;
    impartiality?: string;
    scoredAt: number;
  }>;
};

type PendingApprovalPayload = {
  approvalId?: string;
  workflowId: string;
  stepId: string;
  run: number;
  title: string;
  prompt: string | null;
  requestedAt?: number;
  readyAt?: number;
} & ({ runId: string } | { runId?: never; cardId: string; revision: string; updatedAt: number; agentId: string | null });

export type SquadPayload = {
  id: string;
  name: string;
  panelUrl: string;
  skin?: SquadSkinPayload;
  sandbox?: { enabled?: boolean; backend?: string };
  members: SquadMemberPayload[];
  matrix?: { columns: string[]; rows: string[][]; evidence: { changes: { workflow: string; text: string }[] }[] };
  ephemerals: Array<{
    id: string;
    name?: string | null;
    role?: string | null;
    purpose: string;
    emoji: string | null;
    owner?: string | null;
    domain?: string | null;
    model?: string | null;
    toolCount?: number;
  }>;
  workflows: SquadWorkflowPayload[];
  pendingApprovals?: PendingApprovalPayload[];
  approvalError?: string;
  live: {
    cardsRunning: number;
    cardsQueued: number;
    cardsReview: number;
    cardsBlocked: number;
    cardsDone: number;
    guardBlocked: number;
    activeCards?: SquadLiveCardPayload[];
    recent?: SquadLiveCardPayload[];
  } | null;
};

export type SquadListItem = { id: string; name: string; memberCount: number; workflowCount: number };

export type ForSessionResponse = {
  matched: boolean;
  agentId: string | null;
  squad: SquadPayload | null;
  squads: SquadListItem[];
};

export type SquadStatusResponse = {
  squad: SquadPayload | null;
  squads: SquadListItem[];
};

export type WorkflowsListResponse = {
  squadId: string | null;
  workflows: SquadWorkflowPayload[];
};

export type WorkflowStartResponse = {
  engine?: string;
  status?: string;
  runId?: string;
  threadId?: string;
  runDir?: string;
  completedSteps?: string[];
  requiresApproval?: { prompt?: string } | null;
  approvals?: Array<{ stepId?: string; prompt?: string }>;
  message?: string;
  started?: string[];
  startFailures?: Array<{ stepId: string; error: string }>;
  pendingApprovals?: Array<{ title: string }>;
};
