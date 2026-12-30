// Canonical projection of workflow run state, statuses, approvals, and gate states for Control UI.
import type { LedgerWorkflowApproval } from "../../ledger/store.js";
import { listWorkflows, type SquadManifest } from "../../manifest/squad-manifest.js";
import { workboardDependencyErrors } from "../../tab-rules/workflow-waves.js";
import type { SavedDirectApproval } from "../../workflow/direct/direct-state.js";
import { workflowReviewQueue } from "../../workflow/workflow-gates.js";
import {
  WORKFLOW_DONE_STATUSES,
  approvalBinding,
  approvalKey,
  approvedSteps,
  latestWorkflowCards,
  pendingWorkflowApprovals,
  recordedWorkflowRevision,
  workflowRevision,
  workflowRunState,
  workflowStepGate,
  workflowStepKey,
  type PendingWorkflowApproval,
  type WorkflowBoardCard,
  type WorkflowStepCard,
} from "../../workflow/workflow-run.js";

export type WorkflowGateLiveState =
  | { state: "open" }
  | { state: "waiting"; waitingOn: string[] }
  | { state: "needs-approval"; run: number; revision: string; cardId: string | null; updatedAt?: number; readyAt?: number }
  | { state: "stale"; error: string }
  | { state: "unavailable"; error: string };

export type WorkflowApprovalSummary = {
  decision: LedgerWorkflowApproval["decision"];
  via: LedgerWorkflowApproval["via"];
  requestedBy?: string;
  at: number;
};

export type WorkflowLiveProjection = {
  workflowStatuses: Record<string, string>;
  workflowCardIds: Record<string, string>;
  workflowRuns: Record<string, number>;
  workflowApprovals: Record<string, WorkflowApprovalSummary>;
  pendingApprovals: PendingWorkflowApproval[];
  workflowGates: Record<string, WorkflowGateLiveState>;
  workflowRunErrors?: Record<string, string>;
};

export function projectWorkflowLiveData(input: {
  manifest: SquadManifest;
  boardCards: readonly WorkflowBoardCard[];
  directApprovals: readonly SavedDirectApproval[];
  approvalRows: readonly LedgerWorkflowApproval[];
  latestDirectRuns: ReadonlyMap<string, number | null>;
}): WorkflowLiveProjection {
  const { manifest, boardCards, directApprovals, approvalRows, latestDirectRuns } = input;
  const latestWorkflows = latestWorkflowCards(manifest.id, boardCards);
  const latestWorkboard = latestWorkflowCards(manifest.id, boardCards, "workboard");
  const { workboard: pendingApprovals } = workflowReviewQueue(
    pendingWorkflowApprovals(manifest, latestWorkboard),
    [...directApprovals],
  );
  const pendingByStepKey = new Map(
    pendingApprovals.map((gate) => [workflowStepKey(manifest.id, gate.workflowId, gate.stepId), gate]),
  );

  const displayedCardsByWorkflow = new Map<string, { run: number; cards: Map<string, WorkflowStepCard> }>();
  const workflowStatuses: Record<string, string> = {};
  const workflowCardIds: Record<string, string> = {};
  const workflowRuns: Record<string, number> = {};
  const workflowApprovals: Record<string, WorkflowApprovalSummary> = {};
  const workflowGates: Record<string, WorkflowGateLiveState> = {};
  const workflowRunErrors: Record<string, string> = {};

  const workflows = listWorkflows(manifest);
  const declaredIds = new Set(workflows.map((wf) => wf.id));
  const ephemerals = new Set(manifest.ephemerals.map((entry) => entry.id));

  for (const wf of workflows) {
    const latestDirectRun = latestDirectRuns.get(wf.id);
    const historyUnavailable = latestDirectRun === null;
    const runState = workflowRunState(manifest, wf, boardCards, latestDirectRun ?? 0);
    const revision = workflowRevision(wf);
    const unavailable = { state: "unavailable", error: "Direct run history is unavailable." } as const;
    const wfRows = approvalRows.filter((row) => row.workflow === wf.id && row.run === runState.run);
    const approved = approvedSteps(wfRows, wf, runState);
    let hasWorkboardApproval = false;
    for (const step of wf.steps) {
      if (!step.approval) continue;
      const stepKey = workflowStepKey(manifest.id, wf.id, step.id);
      const held = pendingByStepKey.get(stepKey);
      if (held) {
        hasWorkboardApproval = true;
        workflowGates[stepKey] = historyUnavailable ? unavailable : {
          state: "needs-approval",
          run: held.run,
          revision: held.revision,
          cardId: held.cardId,
          updatedAt: held.updatedAt,
          ...(held.readyAt !== undefined ? { readyAt: held.readyAt } : {}),
        };
        continue;
      }
      const gate = workflowStepGate({ manifest, workflow: wf, step, state: runState, approved });
      if (gate.state === "needs-approval") {
        const binding = approvalBinding(wf, runState, step.id);
        if (binding.cardId === null && !ephemerals.has(step.runner) && !historyUnavailable) hasWorkboardApproval = true;
        workflowGates[stepKey] = historyUnavailable ? unavailable : {
          state: "needs-approval",
          run: binding.run,
          revision: binding.revision,
          cardId: binding.cardId,
          ...(binding.updatedAt !== undefined ? { updatedAt: binding.updatedAt } : {}),
        };
      } else {
        workflowGates[stepKey] = gate;
      }
    }

    const newest = latestWorkflows.get(wf.id);
    const newestIsDirect = newest && [...newest.cards.values()].some((card) => card.direct);
    if (runState.cards.size > 0) {
      if (newestIsDirect && newest.run > runState.run &&
          (!hasWorkboardApproval || workboardDependencyErrors(wf.steps, ephemerals).length)) {
        displayedCardsByWorkflow.set(wf.id, newest);
      } else {
        displayedCardsByWorkflow.set(wf.id, runState);
        if (runState.stale) workflowRunErrors[wf.id] = runState.stale;
      }
    } else if (newestIsDirect) {
      displayedCardsByWorkflow.set(wf.id, newest);
    } else {
      const workboard = latestWorkboard.get(wf.id);
      if (workboard) {
        const cards = [...workboard.cards.values()];
        const allDoneActive = cards.every((card) => typeof card.status === "string" && WORKFLOW_DONE_STATUSES.includes(card.status) && !card.archived);
        const complete = wf.steps.every((step) => ephemerals.has(step.runner) || workboard.cards.has(step.id));
        if (allDoneActive && complete && recordedWorkflowRevision(cards) === revision) {
          displayedCardsByWorkflow.set(wf.id, workboard);
        }
      }
    }
  }

  for (const [workflowId, latest] of latestWorkflows) {
    if (!declaredIds.has(workflowId)) displayedCardsByWorkflow.set(workflowId, latest);
  }

  for (const [workflowId, latest] of displayedCardsByWorkflow) {
    workflowRuns[workflowId] = latest.run;
    for (const [stepId, card] of latest.cards) {
      const stepKey = workflowStepKey(manifest.id, workflowId, stepId);
      if (typeof card.status === "string") workflowStatuses[stepKey] = card.awaitingApproval ? "awaiting-approval" : card.status;
      workflowCardIds[stepKey] = card.id;
    }
  }

  const pendingKeys = new Map(pendingApprovals.map((target) => [target.cardId, approvalKey(target)]));
  const revisions = new Map<string, string>();
  for (const row of approvalRows) {
    if (row.run !== workflowRuns[row.workflow]) continue;
    const card = displayedCardsByWorkflow.get(row.workflow)?.cards.get(row.step);
    if (card?.awaitingApproval && row.binding !== pendingKeys.get(card.id)) continue;
    if (!card) {
      if (!revisions.has(row.workflow)) {
        const flow = workflows.find((entry) => entry.id === row.workflow);
        if (!flow) continue;
        revisions.set(row.workflow, workflowRevision(flow));
      }
      if (row.binding !== approvalKey({ run: row.run, revision: revisions.get(row.workflow)!, cardId: null })) continue;
    }
    workflowApprovals[workflowStepKey(manifest.id, row.workflow, row.step)] = {
      decision: row.decision,
      via: row.via,
      ...(row.requested_by ? { requestedBy: row.requested_by } : {}),
      at: row.at,
    };
  }

  return {
    workflowStatuses,
    workflowCardIds,
    workflowRuns,
    workflowApprovals,
    pendingApprovals,
    workflowGates,
    ...(Object.keys(workflowRunErrors).length ? { workflowRunErrors } : {}),
  };
}
