// What the squad Workboard tools share: their deps, the error a failed call throws, and the caller's squad and board port.
import type { OpenClawPluginToolContext } from "../../api.js";
import { parseAgentSessionKey } from "openclaw/plugin-sdk/routing";
import type { WorkboardPort, WorkboardSessionBoardLookup } from "../host/host-port.js";
import { resolveBoardPort } from "./adapters/index.js";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "../runners/gateway-rpc.js";
import { parseJsonOutput } from "../cli/cli-output.js";
import type { SquadManifest } from "../manifest/squad-manifest.js";
import { isChatSessionKey, isWorkboardSessionKey, lookupNativeWorkboardBoard, memberSessionSquad, resolveSessionSquadId } from "../squad/squad-registry.js";
import type { GitPort } from "../host/git-port.js";
import type { CardBranchPort } from "../ledger/ports/card-branches.js";
import type { AgentRunPort, LedgerStatus, WorkflowApprovalPort } from "../ledger/ledger-types.js";
import type { PanelActionResult } from "../actions/types.js";
import type { CardDecision } from "./card-outcome.js";
import { defaultWorkboardRunner } from "./workboard-runner.js";

export type SquadWorkboardToolDeps = {
  /** The squad whose standing member this is, or null. */
  squadForMember: (member: string) => SquadManifest | null;
  workboardSessionBoard?: WorkboardSessionBoardLookup;
  /** Optional lookup by squad id for cross-squad shared service dispatch and session resolution. */
  squadForId?: (squadId: string) => SquadManifest | null;
  /** Optional explicit authorization override for consumer squads referencing a shared member. */
  isAuthorizedConsumer?: (targetAgentId: string, consumerSquadId: string) => boolean;
  squadIds: () => string[];
  readHostConfig: () => unknown;
  /** The approval record; a step without a recorded approval is created blocked. */
  ledger?: LedgerStatus & WorkflowApprovalPort & CardBranchPort & AgentRunPort;
  /** The git commands behind a card's own worktree; defaults to the host's git. */
  git?: GitPort;
  /** Injected in tests; defaults to the real OpenClaw CLI. */
  run?: ClawCommandRunner;
  /** Optional board port override (defaults to the squad's resolved board adapter). */
  workboard?: WorkboardPort;
  /** Optional state dir override for the squad-internal board store. */
  boardStateDir?: string;
  onAssignment?: (origin: OpenClawPluginToolContext, squadId: string, cardId: string, assignedAt?: number, parents?: readonly string[]) => Promise<void>;
  canDecideCard?: (origin: OpenClawPluginToolContext, squadId: string, cardId: string) => Promise<boolean>;
  decideCard?: (manifest: SquadManifest, decision: CardDecision, authorize: () => Promise<boolean>) => Promise<PanelActionResult>;
  /** The in-process gateway call for Workboard operations. */
  callGateway?: GatewayRpcCaller;
};

export const NO_SQUADS =
  "No squad exists on this host, so there is nothing to assign or read. Only the operator creates a squad (the ClawSquads tab or `openclaw clawsquads init`); never run that command yourself. To suggest a squad, call squad_plan_context, then squad_propose.";

/**
 * A failed squad tool must reach `/tools/invoke` as a thrown error, not a normal result: the gateway
 * answers a thrown error named `ToolInputError` with HTTP 400 `{ok:false,error:{message}}`
 * (`resolveToolInputErrorStatus`, gateway/tools-invoke-shared.ts), and the `openclaw.invoke` shim
 * exits non-zero on that, so a Lobster pipeline step fails instead of the run sailing on to its
 * approval gate with no card. Any other error name would be masked as a 500 "tool execution failed".
 */
export class SquadToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolInputError";
  }
}

export function requireOperatorChat(ctx: OpenClawPluginToolContext): void {
  if (ctx.senderIsOwner !== true || ctx.inputProvenance?.kind !== "external_user" ||
      !ctx.agentId || !ctx.sessionId || ctx.backgroundRun || !isChatSessionKey(ctx.sessionKey)) {
    throw new SquadToolError("This action requires a direct turn in an operator conversation.");
  }
  ctx.assertInvocationCurrent?.();
  ctx.assertInputCommitAllowed?.();
}

export type SquadCardStatus = { cardId: string; status: string; agentId?: string; title?: string; boardId?: string };

/** `workboard show --json` → the fields a pipeline needs to branch on. Parses from the first brace. */
export function parseCardStatus(output: string): SquadCardStatus | undefined {
  return cardStatus(parseJsonOutput<{ card?: Record<string, unknown> }>(output)?.card);
}

export function cardStatus(card: Record<string, unknown> | undefined): SquadCardStatus | undefined {
  if (!card || typeof card.id !== "string" || typeof card.status !== "string") {
    return undefined;
  }
  return {
    cardId: card.id,
    status: card.status,
    ...(typeof card.agentId === "string" ? { agentId: card.agentId } : {}),
    ...(typeof card.title === "string" ? { title: card.title } : {}),
    ...(typeof card.boardId === "string" ? { boardId: card.boardId } : {}),
  };
}

export type SquadToolContext = ReturnType<typeof squadToolContext>;

export type SessionLookup = Pick<SquadWorkboardToolDeps, "squadForId" | "workboardSessionBoard" | "isAuthorizedConsumer"> & {
  squadForMember: (id: string) => SquadManifest | null | undefined;
  squadIds?: () => string[];
};

export async function activeSessionSquad(deps: SessionLookup, ctx: { agentId?: string; sessionKey?: string }) {
  const nativeBoard = await lookupNativeWorkboardBoard(ctx.sessionKey, deps.workboardSessionBoard);
  const agentId = ctx.agentId ?? (ctx.sessionKey && isWorkboardSessionKey(ctx.sessionKey)
    ? parseAgentSessionKey(ctx.sessionKey)?.agentId : undefined);
  if (agentId) {
    const home = deps.squadForMember(agentId);
    return home ? memberSessionSquad(home, agentId, ctx.sessionKey, deps, nativeBoard) : null;
  }
  const sid = nativeBoard === undefined ? resolveSessionSquadId(ctx.sessionKey, deps.squadForId, deps.squadIds?.()) : nativeBoard;
  return sid ? deps.squadForId?.(sid) ?? null : null;
}

/** The runner, the caller's active squad and that squad's board port, built once per registration. */
export function squadToolContext(deps: SquadWorkboardToolDeps) {
  const run = deps.run ?? defaultWorkboardRunner();
  const activeSquad = (ctx: { agentId?: string; sessionKey?: string }) => activeSessionSquad(deps, ctx);
  const portFor = (manifest: SquadManifest | null) =>
    resolveBoardPort(manifest, {
      run,
      callGateway: deps.callGateway,
      hostConfig: deps.readHostConfig(),
      readHostConfig: deps.readHostConfig,
      squadForMember: deps.squadForMember,
      ...(deps.ledger ? { ledger: deps.ledger } : {}),
      workboard: deps.workboard,
      stateDir: deps.boardStateDir,
    });
  return { deps, run, activeSquad, portFor };
}
