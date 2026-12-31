// Reroutes a non-running, non-done, non-held, non-direct Workboard card to an active standing or
// authorized shared member, serialized against active branch review/merge/discard actions.
import { randomUUID } from "node:crypto";
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import type { WorkboardCardRecord, WorkboardPort } from "../host/host-port.js";
import { cardAssigneeGoneReason } from "../host/host-sandbox.js";
import type { AgentRunPort, LedgerStatus } from "../ledger/ledger-types.js";
import type { CardBranchPort } from "../ledger/ports/card-branches.js";
import { squadBudgetRefusal } from "../ledger/member-budget.js";
import { listFirstClassMembers, type SquadManifest } from "../manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "../runners/gateway-rpc.js";
import { acpDispatchIssue } from "../squad/member-runtime.js";
import { verifyLocalCardRoute, verifySharedRunnerRoute } from "../squad/routing/model-routing.js";
import { asRecord, fail, failureText } from "../values.js";
import { isDirectWorkflowCard } from "../workflow/workflow-card-link.js";
import { hasWorkflowApprovalLabel, isWorkflowApprovalHeld } from "../workflow/workflow-run.js";
import { cardBranchActions } from "./branch-review.js";

export type CardReassignResult =
  | { ok: true; cardId: string; previousAgentId: string; agentId: string; status: unknown }
  | { ok: false; errors: string[] };

export type ReassignCardContext = {
  port: Pick<WorkboardPort, "listCards" | "updateCard">;
  run: ClawCommandRunner;
  callGateway?: GatewayRpcCaller;
  hostConfig: unknown;
  squadForMember: (id: string) => SquadManifest | null | undefined;
  ledger?: AgentRunPort & LedgerStatus & Partial<CardBranchPort>;
  now?: () => number;
};

export type ReassignCardInput = {
  cardId: string;
  member: string;
  expectedUpdatedAt?: number;
  note?: string;
};

export async function reassignBoardCard(
  ctx: ReassignCardContext,
  manifest: SquadManifest,
  input: ReassignCardInput,
): Promise<CardReassignResult> {
  const cardId = input.cardId.trim();
  if (!cardId) return { ok: false, errors: ["card-reassign needs cardId"] };
  const member = input.member.trim();
  if (!member) return { ok: false, errors: ["card-reassign needs member"] };
  if (cardBranchActions.isLocked(cardId)) {
    return { ok: false, errors: ["This card has a review action in progress."] };
  }
  return cardBranchActions.runExclusive(cardId, async () => {
    const listed = await ctx.port.listCards(manifest.id);
    if (!listed.ok && listed.kind === "refused") {
      return { ok: false, errors: listed.errors };
    }
    const cards: WorkboardCardRecord[] = listed.ok ? listed.value : [];
    const card = cards.find((entry) => entry.id === cardId && !asRecord(entry.metadata)?.archivedAt);
    if (!card) return { ok: false, errors: ["card is not on this squad's board"] };
    if (input.expectedUpdatedAt !== undefined && input.expectedUpdatedAt !== card.updatedAt) {
      return { ok: false, errors: ["The task changed after the request. Check its latest status before deciding."] };
    }
    if (isDirectWorkflowCard(card)) return { ok: false, errors: ["Manage this card through its Direct workflow run."] };
    if (hasWorkflowApprovalLabel(card)) {
      return {
        ok: false,
        errors: [isWorkflowApprovalHeld(card)
          ? "Approve this step in the workflow before starting it."
          : "This card advanced while awaiting approval. Review the run before continuing."],
      };
    }
    if (card.status === "running") return { ok: false, errors: ["Cannot reassign a running card; wait for it to stop first."] };
    if (card.status === "done") return { ok: false, errors: ["Cannot reassign a completed card."] };
    const expectedUpdatedAt = card.updatedAt;
    if (typeof expectedUpdatedAt !== "number" || !Number.isSafeInteger(expectedUpdatedAt)) {
      return { ok: false, errors: ["Workboard did not report the card's revision."] };
    }
    const gone = cardAssigneeGoneReason(manifest, ctx.hostConfig, member, ctx.squadForMember);
    if (gone) return fail(gone);
    const budgetRefusal = squadBudgetRefusal(manifest, ctx.ledger, (ctx.now ?? Date.now)(), member, ctx.squadForMember);
    if (budgetRefusal) return fail(budgetRefusal);
    const acpIssue = await acpDispatchIssue(manifest, [member], ctx.hostConfig);
    if (acpIssue) return fail(acpIssue);
    const isStanding = listFirstClassMembers(manifest).some((entry) => entry.id === member);
    try {
      if (!isStanding) {
        await verifySharedRunnerRoute(manifest, member, ctx.squadForMember(member), {
          run: ctx.run, hostConfig: ctx.hostConfig, callGateway: ctx.callGateway,
        });
      } else if (manifest.modelRouting === "local-only") {
        await verifyLocalCardRoute(manifest, { id: cardId, agentId: member }, ctx.run, ctx.hostConfig, ctx.callGateway, ctx.squadForMember);
      }
    } catch (error) {
      return fail(formatErrorMessage(error));
    }
    const previousAgent = typeof card.agentId === "string" && card.agentId.trim() ? card.agentId.trim() : "unassigned";
    const nextStatus = card.status === "blocked" ? "todo" : undefined;
    const note = input.note?.trim();
    const at = (ctx.now ?? Date.now)();
    const auditBody = `Reassigned from ${previousAgent} to ${member}${nextStatus ? " (moved blocked -> todo)" : ""}${note ? `: ${note}` : "."}`;
    const meta = asRecord(card.metadata);
    const existingComments = Array.isArray(meta?.comments) ? meta.comments : [];
    const patch: Record<string, unknown> = {
      agentId: member,
      ...(nextStatus ? { status: nextStatus } : {}),
      metadata: { comments: [...existingComments, { id: randomUUID(), body: auditBody, createdAt: at }] },
    };
    const updated = await ctx.port.updateCard({ id: cardId, expectedUpdatedAt, patch });
    if (!updated.ok) {
      return fail(`Could not reassign card ${cardId} to ${member}: ${failureText(updated)}`);
    }
    if (ctx.ledger && !ctx.ledger.unavailable && ctx.ledger.listCardBranches && ctx.ledger.saveCardBranch) {
      for (const row of ctx.ledger.listCardBranches({ squad: manifest.id, cardId })) {
        if (row.state !== "merged" && row.state !== "discarded" && row.member !== member) {
          ctx.ledger.saveCardBranch({ ...row, member, updatedAt: at });
        }
      }
    }
    return { ok: true, cardId, previousAgentId: previousAgent, agentId: member, status: nextStatus ?? card.status };
  });
}
