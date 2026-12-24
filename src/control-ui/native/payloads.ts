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
  known: boolean | null;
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

type SquadWorkflowPayload = {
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

type PendingApprovalPayload = {
  workflowId: string;
  stepId: string;
  cardId: string;
  run: number;
  revision: string;
  updatedAt: number;
  title: string;
  prompt: string | null;
  agentId: string | null;
};

export type SquadPayload = {
  id: string;
  name: string;
  panelUrl: string;
  skin?: SquadSkinPayload;
  sandbox?: { enabled?: boolean; backend?: string };
  members: SquadMemberPayload[];
  matrix?: { columns: string[]; rows: string[][]; evidence: { changes: { workflow: string; text: string }[] }[] };
  ephemerals: Array<{ id: string; purpose: string; emoji: string | null }>;
  workflows: SquadWorkflowPayload[];
  pendingApprovals?: PendingApprovalPayload[];
  approvalError?: string;
  live: { cardsInFlight: number; cardsDone: number; guardBlocked: number } | null;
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
  started?: string[];
  startFailures?: Array<{ stepId: string; error: string }>;
  pendingApprovals?: Array<{ title: string }>;
};
