import { createHash } from "node:crypto";
import type { PanelActionDeps, PanelActionResult } from "../actions/types.js";
import type { NotificationState } from "../ledger/ports/notification-state.js";
import type { SavedDirectApproval } from "./direct/direct-state.js";
import { approvalKey, type PendingWorkflowApproval, type WorkflowApprovalBinding } from "./workflow-run.js";

export type ReviewGate = PendingWorkflowApproval | SavedDirectApproval;
export type PromptDeps = Pick<PanelActionDeps, "approvalVia" | "ledger" | "now" | "resolveWorkflowPrompt">;
type WorkboardApprovalTarget = WorkflowApprovalBinding & { workflowId: string; stepId: string };

export const decisionKey = (gate: WorkboardApprovalTarget | SavedDirectApproval) => "runId" in gate
  ? JSON.stringify(["direct", gate.runId, gate.stepId, gate.requestedAt])
  : approvalKey(gate);

export const bindingFor = (squad: string, gate: WorkboardApprovalTarget | SavedDirectApproval) =>
  JSON.stringify([squad, gate.workflowId, gate.stepId, decisionKey(gate)]);

export function workboardApprovalId(squad: string, gate: WorkboardApprovalTarget): string {
  return createHash("sha256").update(bindingFor(squad, gate)).digest("hex").slice(0, 24);
}

export function approvalPromptTarget(db: NotificationState, squad: string, gate: ReviewGate, key: string) {
  return db.target(`gate:${key}`, squad)?.target ??
    (gate.cardId ? db.target(`card:${gate.cardId}`, squad)?.target : undefined) ??
    ("runId" in gate ? db.directRunTarget(squad, gate.runId) : undefined);
}

/** Only the prompt owner applies a live decision. Never take a host request ID from the page. */
export async function submitPendingDecision(
  deps: PromptDeps, squad: string, gate: ReviewGate, approved: boolean,
): Promise<PanelActionResult | undefined> {
  if (deps.approvalVia === "prompt") return;
  const db = deps.ledger?.notificationState();
  if (!db) return;
  const key = bindingFor(squad, gate);
  const receipt = db.prompt(key);
  if (!receipt || !receipt.attempts || receipt.expires <= (deps.now ?? Date.now)()) return;
  if (!receipt.id) return { ok: false, errors: ["The approval request is opening. Try again in a moment."] };
  if (!deps.resolveWorkflowPrompt) return { ok: false, errors: ["Resolve the active request in OpenClaw."] };
  return deps.resolveWorkflowPrompt(receipt.id, approved, approvalPromptTarget(db, squad, gate, key));
}
