import type { PanelActionDeps, PanelActionResult } from "../actions/types.js";
import type { SavedDirectApproval } from "./direct/direct-state.js";
import { approvalKey, type PendingWorkflowApproval } from "./workflow-run.js";

export type ReviewGate = PendingWorkflowApproval | SavedDirectApproval;
export type PromptDeps = Pick<PanelActionDeps, "approvalVia" | "ledger" | "now" | "resolveWorkflowPrompt">;

export const decisionKey = (gate: ReviewGate) => "runId" in gate
  ? JSON.stringify(["direct", gate.runId, gate.stepId, gate.requestedAt])
  : approvalKey(gate);

export const bindingFor = (squad: string, gate: ReviewGate) =>
  JSON.stringify([squad, gate.workflowId, gate.stepId, decisionKey(gate)]);

/** Only the prompt owner applies a live decision. Never take a host request ID from the page. */
export async function submitPendingDecision(
  deps: PromptDeps, squad: string, gate: ReviewGate, approved: boolean,
): Promise<PanelActionResult | undefined> {
  if (deps.approvalVia === "prompt") return;
  const receipt = deps.ledger?.notificationState()?.prompt(bindingFor(squad, gate));
  if (!receipt || !receipt.attempts || receipt.expires <= (deps.now ?? Date.now)()) return;
  if (!receipt.id) return { ok: false, errors: ["The approval request is opening. Try again in a moment."] };
  if (!deps.resolveWorkflowPrompt) return { ok: false, errors: ["Resolve the active request in OpenClaw."] };
  await deps.resolveWorkflowPrompt(receipt.id, approved);
  return { ok: true, decisionSent: true };
}
