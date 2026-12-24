import { PANEL_APP_SOURCE } from "../../src/control-ui/panel/panel-app.js";
import { extractFunction, extractVarDecl, makeFn } from "./runtime-source.js";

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

/** Evaluates the whole workflow feature exactly as it appears in PANEL_APP_SOURCE, closed over the
 * caller's SNAPSHOT/state, with post/render/poll/go/document injected as free variables the same
 * way loadScanHelpers does for the sibling scan-skills feature. readForm/workflowGoalValue reach
 * `document`, so every test that needs them supplies a fake one (fakeWorkflowDrawerDocument below);
 * a test that never calls into either can omit it and get a document whose calls simply return
 * null/[] — enough for the pure render/layout functions, which never touch it. */
export function loadWorkflowHelpers(
  snapshot: Record<string, unknown>,
  state: Record<string, unknown>,
  post: (...args: unknown[]) => unknown,
  render: () => void,
  poll: () => void,
  go: (hash: string) => void,
  fakeDocument: unknown = { getElementById: () => null, querySelector: () => null },
  fakeLocation: { hash: string } = { hash: "#cabinet" },
  fakeHistory: unknown = { replaceState: (_s: unknown, _t: string, url: string) => { fakeLocation.hash = url; } },
): WorkflowHelpers {
  const body =
    extractFunction(PANEL_APP_SOURCE, "esc") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "errorsMarkup") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "splitList") + "\n" +
    extractVarDecl(PANEL_APP_SOURCE, "CUSTOM_SENTINEL") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "readForm") + "\n" +
    extractVarDecl(PANEL_APP_SOURCE, "CHAR_WIDTH_EM") + "\n" +
    extractVarDecl(PANEL_APP_SOURCE, "ROW_INSET_PX") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "maxRowChars") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "fitRow") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "workflowRunnerOptions") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "workflowLockedStepIds") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "kebab") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "displayNameOf") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "findMember") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "faceMarkup") + "\n" +
    extractVarDecl(PANEL_APP_SOURCE, "WORKFLOW_PRIORITIES") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "workflowPriorityLabel") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "renderWorkflowStepRow") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "workflowStepDetailsMarkup") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "coordinatorSessionKey") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "sessionKeyLine") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "renderWorkflowProposalReview") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "coordinatorSessionKey") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "sessionKeyLine") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "renderWorkflowDesign") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "workflowProjectSelectMarkup") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "workflowProjectValue") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "workflowGoalValue") + "\n" +
    "async " + extractFunction(PANEL_APP_SOURCE, "askWorkflowPropose") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "discardWorkflowProposal") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "workflowProposalFromForm") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "moveWorkflowDraftStep") + "\n" +
    "async " + extractFunction(PANEL_APP_SOURCE, "approveWorkflowProposal") + "\n" +
    "async " + extractFunction(PANEL_APP_SOURCE, "deleteWorkflow") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "workflowFindStep") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "computeWaves") + "\n" +
    extractVarDecl(PANEL_APP_SOURCE, "WORKFLOW_NODE_W_MIN") + "\n" +
    extractVarDecl(PANEL_APP_SOURCE, "WORKFLOW_GAP_X") + "\n" +
    extractVarDecl(PANEL_APP_SOURCE, "WORKFLOW_TITLE_FONT") + "\n" +
    extractVarDecl(PANEL_APP_SOURCE, "WORKFLOW_TITLE_LINE_H") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "workflowWidthForChars") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "workflowFitTitleLines") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "workflowLayoutGraph") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "workflowCardStatusMap") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "workflowCardIdMap") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "workflowGraphSvg") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "workflowFindingsFor") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "workflowFindingsMarkup") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "workflowStartEntry") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "workflowStartResult") + "\n" +
    "async " + extractFunction(PANEL_APP_SOURCE, "runWorkflowStart") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "renderDirectApproval") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "renderSavedDirectApprovals") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "renderInterruptedDirectRuns") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "renderWorkflowStartResult") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "workflowLobsterEntry") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "renderWorkflowLobsterResult") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "workflowGradeEntry") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "fmtTokens") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "durationWords") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "renderWorkflowGradePanel") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "renderWorkflowApprovalGates") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "renderWorkflowInspect") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "renderWorkflowPatternsStrip") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "renderWorkflowStepsTable") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "renderWorkflowCard") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "workflowProjectOf") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "workflowPickedIndex") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "renderWorkflowPick") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "hashWithWf") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "syncWfHash") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "pickWorkflow") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "renderWorkflowsBlock") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "ageWords") + "\n" + extractFunction(PANEL_APP_SOURCE, "ago") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "renderWorkflowProposalsStrip") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "pendingWorkflowById") + "\n" +
    extractFunction(PANEL_APP_SOURCE, "reviewPendingWorkflow") + "\n" +
    "async " + extractFunction(PANEL_APP_SOURCE, "rejectPendingWorkflow") + "\n" +
    "return { renderWorkflowProposalsStrip: renderWorkflowProposalsStrip, reviewPendingWorkflow: reviewPendingWorkflow, rejectPendingWorkflow: rejectPendingWorkflow, pickWorkflow: pickWorkflow, workflowProjectSelectMarkup: workflowProjectSelectMarkup, workflowRunnerOptions: workflowRunnerOptions, renderWorkflowStepRow: renderWorkflowStepRow, " +
    "renderWorkflowProposalReview: renderWorkflowProposalReview, renderWorkflowDesign: renderWorkflowDesign, " +
    "discardWorkflowProposal: discardWorkflowProposal, askWorkflowPropose: askWorkflowPropose, " +
    "workflowProposalFromForm: workflowProposalFromForm, approveWorkflowProposal: approveWorkflowProposal, " +
    "moveWorkflowDraftStep: moveWorkflowDraftStep, deleteWorkflow: deleteWorkflow, " +
    "computeWaves: computeWaves, workflowLayoutGraph: workflowLayoutGraph, " +
    "workflowFindingsFor: workflowFindingsFor, runWorkflowStart: runWorkflowStart, " +
    "renderWorkflowStartResult: renderWorkflowStartResult, renderWorkflowCard: renderWorkflowCard, " +
    "renderWorkflowsBlock: renderWorkflowsBlock };";
  const factory = makeFn("SNAPSHOT", "state", "post", "render", "poll", "go", "document", "location", "history", body) as (
    snap: unknown,
    st: unknown,
    p: unknown,
    r: unknown,
    pl: unknown,
    g: unknown,
    doc: unknown,
    loc: unknown,
    hist: unknown,
  ) => WorkflowHelpers;
  return factory(snapshot, state, post, render, poll, go, fakeDocument, fakeLocation, fakeHistory);
}
