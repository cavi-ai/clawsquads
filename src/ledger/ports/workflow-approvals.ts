// Workflow approvals: one row per decision on a gated step of a workflow run.
import { sha256 } from "../ledger-rows.js";
import type { LedgerWorkflowApproval, WorkflowApprovalPort } from "../ledger-types.js";
import { withLedger, type LedgerConnection } from "../sqlite-tx.js";

export const WORKFLOW_APPROVALS_DDL = `
        CREATE TABLE IF NOT EXISTS workflow_approvals (
          id TEXT PRIMARY KEY,
          squad TEXT NOT NULL,
          workflow TEXT NOT NULL,
          run INTEGER NOT NULL,
          step TEXT NOT NULL,
          decision TEXT NOT NULL,
          via TEXT NOT NULL,
          binding TEXT,
          requested_by TEXT,
          at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_workflow_approvals_step ON workflow_approvals(squad, workflow, run, step, at);
`;

function approvalRowId(row: Omit<LedgerWorkflowApproval, "id">): string {
  return sha256([row.squad, row.workflow, row.run, row.step, row.decision, row.via, row.requested_by, row.at, row.binding].join("|"));
}

export function workflowApprovalPort(connect: LedgerConnection): WorkflowApprovalPort {
  const recordWorkflowApproval: WorkflowApprovalPort["recordWorkflowApproval"] = (row) => withLedger(connect, undefined, (handle) => {
    const id = approvalRowId(row);
    handle
      .prepare(
        `INSERT OR IGNORE INTO workflow_approvals (id, squad, workflow, run, step, decision, via, requested_by, at, binding)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, row.squad, row.workflow, row.run, row.step, row.decision, row.via, row.requested_by, row.at, row.binding ?? null);
  });

  const deleteWorkflowApproval: NonNullable<WorkflowApprovalPort["deleteWorkflowApproval"]> = (row) => withLedger(connect, undefined, (handle) => {
    handle.prepare("DELETE FROM workflow_approvals WHERE id = ?").run(approvalRowId(row));
  });

  const listWorkflowApprovals: WorkflowApprovalPort["listWorkflowApprovals"] = (filter) => withLedger(connect, [], (handle) => {
    let sql = "SELECT * FROM workflow_approvals WHERE squad = ?";
    const params: Array<string | number> = [filter.squad];
    if (filter.workflow !== undefined) {
      sql += " AND workflow = ?";
      params.push(filter.workflow);
    }
    if (filter.run !== undefined) {
      sql += " AND run = ?";
      params.push(filter.run);
    }
    sql += " ORDER BY at ASC, rowid ASC";
    return (handle.prepare(sql).all(...params) as LedgerWorkflowApproval[]).map((row) => ({ ...row }));
  });

  return { recordWorkflowApproval, deleteWorkflowApproval, listWorkflowApprovals };
}
