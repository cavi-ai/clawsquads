// A workflow's current run on its board, the approvals recorded for it, and each step's gate: the one
// place squad_assign, the tool-call gate, the tab and the Lobster export decide whether a step may run.
import type { LedgerWorkflowApproval } from "../ledger/store.js";
import type { SquadManifest, SquadWorkflow, SquadWorkflowStep } from "../manifest/squad-manifest.js";
import { latestDirectRunNumber, type SavedDirectApproval } from "./direct/direct-state.js";
import { approvedSteps, workflowRunState, workflowStepGate, type PendingWorkflowApproval, type WorkflowBoardCard, type WorkflowRunState, type WorkflowStepGate } from "./workflow-run.js";

/** A checkpoint owns its mirror even if the workflow was edited. Never release the mirror separately. */
export function workflowReviewQueue(board: PendingWorkflowApproval[] = [], checkpoints: SavedDirectApproval[] = []) {
  const workboard = board.filter(gate => !checkpoints.some(item =>
    item.workflowId === gate.workflowId && item.run === gate.run && item.stepId === gate.stepId));
  const direct = checkpoints.filter(item => !item.stale);
  return { workboard, all: [...workboard, ...direct] };
}

/** Where approval decisions are read from; `unavailable` says why they cannot be. */
export type WorkflowApprovalRecord = {
  readonly unavailable?: string;
  listWorkflowApprovals(filter: { squad: string; workflow?: string; run?: number }): LedgerWorkflowApproval[];
};

export type WorkflowRunGates = {
  /** This run's approval decisions, oldest first. */
  readonly rows: readonly LedgerWorkflowApproval[];
  readonly approved: ReadonlySet<string>;
  gateFor(step: SquadWorkflowStep): WorkflowStepGate;
};

export type WorkflowRun = {
  readonly state: WorkflowRunState;
  /** Reads `record` when called, so a decision recorded after the run was loaded counts. A step that
   * needs a recorded approval gets the "unavailable" gate while the record cannot be read. */
  gates(record: WorkflowApprovalRecord | undefined): WorkflowRunGates;
};

/** The run `cards` continue, or the next one when they finish it, numbered past both engines' runs. */
export async function loadWorkflowRun(manifest: SquadManifest, workflow: SquadWorkflow, cards: readonly WorkflowBoardCard[]): Promise<WorkflowRun> {
  const state = workflowRunState(manifest, workflow, cards, await latestDirectRunNumber(manifest.id, workflow.id));
  return {
    state,
    gates(record) {
      const unavailable = record?.unavailable;
      const rows = record && !unavailable ? record.listWorkflowApprovals({ squad: manifest.id, workflow: workflow.id, run: state.run }) : [];
      const approved = approvedSteps(rows, workflow, state);
      return {
        rows,
        approved,
        gateFor(step) {
          const gate = workflowStepGate({ manifest, workflow, step, state, approved });
          return unavailable && gate.state === "needs-approval"
            ? { state: "unavailable", error: `The approval record is unavailable: ${unavailable}` }
            : gate;
        },
      };
    },
  };
}
