import { loadTab } from "./tab-script.js";

export type DoctorFindingLike = { code: string; severity: "error" | "warn"; path: string; message: string };

export type WorkflowStepFixture = {
  id: string; title: string; runner: string; needs?: string[]; priority?: string; notes?: string;
  approval?: { prompt: string }; ephemeral?: string; ephemeralMode?: "context"; inputs?: string[]; outputs?: string[]; check?: string;
};
export type WorkflowFixture = { id: string; name?: string; goal?: string; project?: string; engine?: string; steps: WorkflowStepFixture[] };
export type WorkflowGraphNodeLike = { id: string; runner: string; titleLines: string[]; runnerLabel: string; x: number; y: number; w: number; h: number };
export type WorkflowGraphLike = { width: number; height: number; nodes: WorkflowGraphNodeLike[]; edges: Array<{ from: string; to: string; d: string }> };
export type WorkflowStartResult = {
  created: Array<{ stepId: string; cardId: string; runner: string; parents: string[] }>;
  reused: string[];
  guidance: Array<{ stepId: string; runner: string; reason: string }>;
};
export type WorkflowStartEntry = { busy: boolean; result: WorkflowStartResult | null };
export type WorkflowHelpers = {
  renderWorkflowProposalsStrip: () => string;
  reviewPendingWorkflow: (id: string) => void;
  rejectPendingWorkflow: (id: string) => Promise<void>;
  pickWorkflow: (id: string) => void;
  workflowProjectSelectMarkup: (disabled: boolean) => string;
  workflowRunnerOptions: () => string[];
  renderWorkflowStepRow: (step: WorkflowStepFixture, index: number, steps: WorkflowStepFixture[]) => string;
  renderWorkflowProposalReview: () => string;
  renderWorkflowDesign: () => string;
  discardWorkflowProposal: () => void;
  askWorkflowPropose: () => Promise<void>;
  workflowProposalFromForm: () => WorkflowFixture | null;
  approveWorkflowProposal: () => Promise<void>;
  moveWorkflowDraftStep: (index: number, delta: number) => void;
  deleteWorkflow: (workflowId: string) => Promise<void>;
  computeWaves: (steps: WorkflowStepFixture[]) => string[][];
  workflowLayoutGraph: (workflow: WorkflowFixture, waves: string[][]) => WorkflowGraphLike;
  workflowFindingsFor: (index: number) => DoctorFindingLike[];
  runWorkflowStart: (workflowId: string) => Promise<void>;
  renderWorkflowStartResult: (entry: WorkflowStartEntry) => string;
  renderWorkflowCard: (workflow: WorkflowFixture, index: number) => string;
  renderWorkflowsBlock: () => string;
};

/** The tab script's workflow feature, closed over the caller's SNAPSHOT/state, with
 * post/render/poll/go/document/location/history replaced the same way loadScanHelpers does for the
 * sibling scan-skills feature. readForm/workflowGoalValue reach `document`, so every test that needs
 * them supplies a fake one (fakeWorkflowDrawerDocument); the default answers null/[] to every query. */
export function loadWorkflowHelpers(
  snapshot: Record<string, unknown>,
  state: Record<string, unknown>,
  post: (...args: unknown[]) => unknown,
  render: () => void,
  poll: () => void,
  go: (hash: string) => void,
  fakeDocument: unknown = { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
  fakeLocation: { hash: string } = { hash: "#cabinet" },
  fakeHistory: unknown = { replaceState: (_s: unknown, _t: string, url: string) => { fakeLocation.hash = url; } },
): WorkflowHelpers {
  return loadTab(
    { SNAPSHOT: snapshot, state, post, render, poll, go, document: fakeDocument, location: fakeLocation, history: fakeHistory },
    { plainJobs: true },
  ) as unknown as WorkflowHelpers;
}
