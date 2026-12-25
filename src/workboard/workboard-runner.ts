import { confinementDiagnostic } from "./dispatch-confinement.js";
import { workboardPort, type WorkboardPort } from "../host/host-port.js";
import type { GatewayRpcCaller } from "../runners/gateway-rpc.js";
import { openclawCliRunner, type ClawCommandRunner } from "../runners/claws-add-runner.js";
import type { BoardUpsertSpec } from "./board-spec.js";
import type { SquadCardSpec } from "./card-spec.js";
import { fail, type Failure } from "../values.js";

export type CreateSquadCardResult = { ok: true; cardId: string } | (Failure & { uncertain?: true });

export async function createSquadCard(
  spec: SquadCardSpec,
  run: ClawCommandRunner,
  callGateway?: GatewayRpcCaller,
  board: Pick<WorkboardPort, "createCard"> = workboardPort(run, callGateway),
): Promise<CreateSquadCardResult> {
  const created = await board.createCard(spec);
  return created.ok ? { ok: true, cardId: created.value.cardId }
    : { ...fail(...created.errors), ...(created.kind === "unreadable" ? { uncertain: true as const } : {}) };
}

export type StartSquadCardResult = { ok: true } | Failure;

// Workboard includes the first 400 characters of each comment in the restarted worker's context.
export const WORKBOARD_REVIEW_NOTE_LIMIT = 400;

export async function startSquadCardViaGateway(
  cardId: string,
  run: ClawCommandRunner,
  callGateway?: GatewayRpcCaller,
  board: Pick<WorkboardPort, "startCard"> = workboardPort(run, callGateway),
  agentId?: string,
): Promise<StartSquadCardResult> {
  const started = await (agentId ? board.startCard(cardId, agentId) : board.startCard(cardId));
  if (started.ok) return { ok: true };
  const issue = confinementDiagnostic(started.errors);
  return issue ? fail(issue) : fail(...started.errors);
}

export type UpsertBoardResult =
  | { ok: true; board: Record<string, unknown> }
  | Failure;

/** Best-effort after card creation: a failure here is never fatal to the assign that triggered it. */
export async function upsertBoard(run: ClawCommandRunner, spec: BoardUpsertSpec, callGateway?: GatewayRpcCaller): Promise<UpsertBoardResult> {
  const upserted = await workboardPort(run, callGateway).upsertBoard(spec);
  return upserted.ok ? { ok: true, board: upserted.value } : fail(...upserted.errors);
}

/** The runner the CLI uses: the real OpenClaw CLI, carrying this process's profile. */
export function defaultWorkboardRunner(): ClawCommandRunner {
  return openclawCliRunner();
}
