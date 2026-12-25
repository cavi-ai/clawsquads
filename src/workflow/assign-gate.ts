// Offers the approval prompt on a squad_assign call for a workflow step that needs approval. The hold
// itself is the card: squad_assign creates it blocked until the approval is recorded.
// Also refuses a squad_assign for a member that has used its token budget, and for any member once the squad has used its own.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import type { OpenClawPluginApi } from "../../api.js";
import type { Ledger } from "../ledger/store.js";
import { squadBudgetRefusal } from "../ledger/member-budget.js";
import { listWorkflows, type SquadManifest } from "../manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "../runners/gateway-rpc.js";
import { boardPortFor } from "../workboard/adapters/index.js";
import { latestDirectRunNumber } from "./direct/direct-runner.js";
import { approvalBinding, approvalKey, approvalTitle, approvedSteps, heldApproval, readBoardCards, workflowRevision, workflowRunState, workflowStepGate, type PendingWorkflowApproval } from "./workflow-run.js";

/** Kept under the host's 15 second limit on an awaited before_tool_call hook. */
const BOARD_READ_LIMIT_MS = 10_000;

export type WorkflowAssignGateDeps = {
  squadForMember: (memberId: string) => SquadManifest | undefined;
  run: ClawCommandRunner;
  callGateway?: GatewayRpcCaller;
  readHostConfig?: () => unknown;
  ledger: Ledger;
  hasPendingApproval?: (squadId: string, gate: PendingWorkflowApproval) => boolean;
  now?: () => number;
};

export function registerWorkflowAssignGate(api: OpenClawPluginApi, deps: WorkflowAssignGateDeps): void {
  const block = (blockReason: string) => ({ block: true, blockReason });

  async function readBoard(manifest: SquadManifest) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, BOARD_READ_LIMIT_MS);
    });
    try {
      const board = boardPortFor(manifest, { run: deps.run, callGateway: deps.callGateway, hostConfig: deps.readHostConfig?.() });
      const result = await Promise.race([readBoardCards(deps.run, manifest.id, deps.callGateway, { board }), timeout]);
      return result?.ok ? result.cards : undefined;
    } catch {
      // The board read failed: the caller decides without it.
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  api.on("before_tool_call", async (event, ctx) => {
    try {
      if (event.toolName !== "squad_assign") return undefined;
      const { member, workflow: workflowId, step: stepId } = (event.params ?? {}) as Record<string, unknown>;
      if (typeof member !== "string") return undefined;
      // Resolve from the caller's squad (the board creating the card), falling back to target's home squad.
      const manifest = (ctx?.agentId ? deps.squadForMember(ctx.agentId) : undefined) ?? deps.squadForMember(member);
      if (manifest) {
        const now = (deps.now ?? Date.now)();
        const refusal = squadBudgetRefusal(manifest, deps.ledger, now, member);
        if (refusal) return block(refusal);
      }
      if (typeof workflowId !== "string" || typeof stepId !== "string") return undefined;
      const workflow = manifest ? listWorkflows(manifest).find((entry) => entry.id === workflowId) : undefined;
      const step = workflow?.steps.find((entry) => entry.id === stepId);
      if (!manifest || !workflow || !step?.approval) return undefined;
      if (deps.ledger.unavailable) return block(`The approval record is unavailable: ${deps.ledger.unavailable}`);
      const cards = await readBoard(manifest);
      // Without the board there is no prompt to offer; squad_assign still creates the card blocked until approved.
      if (!cards) return undefined;
      const state = workflowRunState(manifest, workflow, cards, await latestDirectRunNumber(manifest.id, workflow.id));
      const filter = { squad: manifest.id, workflow: workflow.id, run: state.run };
      const rows = deps.ledger.listWorkflowApprovals(filter);
      const approved = approvedSteps(rows, workflow, state);
      const gate = workflowStepGate({ manifest, workflow, step, state, approved });
      if (gate.state === "open") return undefined;
      if (gate.state === "stale") return block(gate.error);
      if (gate.state === "waiting") {
        return block(`${step.title} waits on: ${gate.waitingOn.join(", ")}. It can be approved when they are done.`);
      }
      const held = heldApproval(workflow, state, step);
      if (state.cards.has(step.id) && !held) return block("The held card no longer matches this workflow approval.");
      // The tool can create the held card and tell its originating session where to review it.
      if (manifest.modelRouting === "local-only") return undefined;
      if (held && deps.hasPendingApproval?.(manifest.id, held)) return block("This step already has a pending approval.");
      const binding = approvalBinding(workflow, state, step.id);
      const previous = rows.filter((row) => row.step === step.id).at(-1)?.id;
      return {
        requireApproval: {
          title: approvalTitle(step.id),
          description: `Review ${manifest.id} / ${workflow.id} / ${step.id} (run ${state.run}) in ClawSquads.`,
          severity: "warning",
          allowedDecisions: ["allow-once", "deny"],
          onResolution: (decision) => {
            if (decision !== "allow-once" && decision !== "deny") return;
            const current = (ctx?.agentId ? deps.squadForMember(ctx.agentId) : undefined) ?? deps.squadForMember(member);
            const latest = current?.id === manifest.id && listWorkflows(current).find((entry) => entry.id === workflowId);
            if (!latest || workflowRevision(latest) !== binding.revision) return;
            if (deps.ledger.listWorkflowApprovals(filter).filter((row) => row.step === step.id).at(-1)?.id !== previous) return;
            deps.ledger.recordWorkflowApproval({
              ...filter,
              binding: approvalKey(binding),
              step: step.id,
              decision: decision === "allow-once" ? "approved" : "denied",
              via: "prompt",
              requested_by: ctx?.agentId ?? null,
              at: (deps.now ?? Date.now)(),
            });
          },
        },
      };
    } catch (error) {
      return block(`Could not check this approval: ${formatErrorMessage(error)}`);
    }
  });
}
