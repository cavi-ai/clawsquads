// Offers the approval prompt on a squad_assign call for a workflow step that needs approval. The hold
// itself is the card: squad_assign creates it blocked until the approval is recorded.
// Also refuses a squad_assign for a member that has used its token budget, and for any member once the squad has used its own.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import type { OpenClawPluginApi } from "../../api.js";
import type { Ledger } from "../ledger/store.js";
import { squadBudgetRefusal } from "../ledger/member-budget.js";
import { deletedHostAgentReason } from "../host/host-sandbox.js";
import { squadWorkflowSessionKey } from "../host/session-key.js";
import { listSharedMembers, listWorkflows, type SquadManifest } from "../manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "../runners/gateway-rpc.js";
import { boardPortFor } from "../workboard/adapters/index.js";
import { activeSessionSquad, type SessionLookup } from "../workboard/squad-tool-context.js";
import { isAuthorizedSharedRef, isWorkboardSessionKey } from "../squad/squad-registry.js";
import { loadWorkflowRun } from "./workflow-gates.js";
import { approvalBinding, approvalKey, heldApproval, readBoardCards, workflowApprovalRequest, workflowRevision, type PendingWorkflowApproval } from "./workflow-run.js";

/** Kept under the host's 15 second limit on an awaited before_tool_call hook. */
const BOARD_READ_LIMIT_MS = 10_000;

export type WorkflowAssignGateDeps = SessionLookup & {
  run: ClawCommandRunner;
  callGateway?: GatewayRpcCaller;
  readHostConfig?: () => unknown;
  boardStateDir?: string;
  ledger: Ledger;
  hasPendingApproval?: (squadId: string, gate: PendingWorkflowApproval) => boolean;
  now?: () => number;
};

export function registerWorkflowAssignGate(api: OpenClawPluginApi, deps: WorkflowAssignGateDeps): void {
  api.on("before_tool_call", workflowAssignGate(deps));
}

export function workflowAssignGate(deps: WorkflowAssignGateDeps) {
  const block = (blockReason: string) => ({ block: true, blockReason });
  const targetCanUseBoard = (manifest: SquadManifest, member: string) => {
    const home = deps.squadForMember(member);
    return home?.id === manifest.id || (isAuthorizedSharedRef(home, manifest, member) &&
      deps.isAuthorizedConsumer?.(member, manifest.id) !== false);
  };

  async function readBoard(manifest: SquadManifest) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, BOARD_READ_LIMIT_MS);
    });
    try {
      const board = boardPortFor(manifest, {
        run: deps.run,
        callGateway: deps.callGateway,
        hostConfig: deps.readHostConfig?.(),
        stateDir: deps.boardStateDir,
        ledger: deps.ledger,
        squadForMember: deps.squadForMember,
      });
      const result = await Promise.race([readBoardCards(deps.run, manifest.id, deps.callGateway, { board, includeArchived: true }), timeout]);
      return result?.ok ? result.cards : undefined;
    } catch {
      // The board read failed: the caller decides without it.
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  return async (event: { toolName: string; params: Record<string, unknown> }, ctx: { agentId?: string; sessionKey?: string }) => {
    try {
      if (event.toolName !== "squad_assign") return undefined;
      const { member: rawMember, workflow: workflowId, step: stepId } = event.params;
      if (typeof rawMember !== "string") return undefined;
      const member = rawMember.trim();
      const caller = await activeSessionSquad(deps, ctx);
      if (!caller && isWorkboardSessionKey(ctx.sessionKey)) return block("This session cannot assign work on this board.");
      const homeManifest = deps.squadForMember(member);
      const requestedBoard = typeof event.params.board === "string" ? event.params.board.trim() : "";
      let manifest: SquadManifest | undefined;
      if (caller) {
        if (requestedBoard && requestedBoard !== caller.id) return undefined;
        manifest = caller;
      } else if (requestedBoard && requestedBoard !== homeManifest?.id) {
        const consumer = deps.squadForId?.(requestedBoard);
        if (homeManifest && consumer && listSharedMembers(consumer).some((entry) => entry.id === member) &&
            isAuthorizedSharedRef(homeManifest, consumer, member) &&
            deps.isAuthorizedConsumer?.(member, consumer.id) !== false) {
          manifest = consumer;
        }
      } else {
        manifest = homeManifest ?? undefined;
      }
      if (manifest) {
        const missingAgent = deletedHostAgentReason(deps.readHostConfig?.(), member);
        if (missingAgent) return block(missingAgent);
        const now = (deps.now ?? Date.now)();
        const refusal = squadBudgetRefusal(manifest, deps.ledger, now, member, deps.squadForMember);
        if (refusal) return block(refusal);
      }
      if (typeof workflowId !== "string" || typeof stepId !== "string") return undefined;
      const workflow = manifest ? listWorkflows(manifest).find((entry) => entry.id === workflowId) : undefined;
      const step = workflow?.steps.find((entry) => entry.id === stepId);
      if (!manifest || !workflow || !step?.approval || step.runner !== member) return undefined;
      if (!targetCanUseBoard(manifest, member)) return undefined;
      const cards = await readBoard(manifest);
      // Without the board there is no prompt to offer; squad_assign still creates the card blocked until approved.
      if (!cards) return undefined;
      if (!targetCanUseBoard(manifest, member)) return undefined;
      const run = await loadWorkflowRun(manifest, workflow, cards);
      const { state } = run;
      const isWorkflowStarter = (squad: SquadManifest) => ctx.agentId === squad.coordinator.id ||
        ctx.sessionKey === squadWorkflowSessionKey(squad.coordinator.id, squad.id, workflow.id);
      const freshRun = !state.cards.size;
      if (freshRun && !isWorkflowStarter(manifest)) return undefined;
      const filter = { squad: manifest.id, workflow: workflow.id, run: state.run };
      const { rows, gateFor } = run.gates(deps.ledger);
      const gate = gateFor(step);
      if (gate.state === "open") return undefined;
      if (gate.state === "stale" || gate.state === "unavailable") return block(gate.error);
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
          ...workflowApprovalRequest(manifest.id, { workflowId: workflow.id, title: step.id, run: state.run, prompt: step.approval.prompt }),
          onResolution: async (decision: string) => {
            if (decision !== "allow-once" && decision !== "deny") return;
            const current = caller ? await activeSessionSquad(deps, ctx) : manifest.id === homeManifest?.id ? deps.squadForMember(member) : deps.squadForId?.(manifest.id);
            if (current?.id !== manifest.id || current.modelRouting === "local-only") return;
            if (freshRun && !isWorkflowStarter(current)) return;
            if (!targetCanUseBoard(current, member)) return;
            if (deletedHostAgentReason(deps.readHostConfig?.(), member)) return;
            const latest = listWorkflows(current).find((entry) => entry.id === workflowId);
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
  };
}
