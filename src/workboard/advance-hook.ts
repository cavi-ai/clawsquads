// Keeps a board moving without a click: when a squad member's run ends, one `workboard dispatch`
// pass starts whatever became ready (a card whose parents just finished). One pass per squad at a
// time; an `agent_end` that lands during a pass asks for one more pass instead of a second process.
import { randomUUID } from "node:crypto";
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import type { OpenClawPluginApi } from "../../api.js";
import type { HostReply, WorkboardCardRecord, WorkboardDispatchReply, WorkboardPort } from "../host/host-port.js";
import type { Ledger } from "../ledger/store.js";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";
import { cardAssigneeGoneReason } from "../host/host-sandbox.js";
import { resolveBoardPort } from "./adapters/index.js";
import { onInternalBoardWrite } from "./internal-board-observers.js";
import type { GatewayRpcCaller } from "../runners/gateway-rpc.js";
import { listFirstClassMembers, listSharedMembers, listWorkflows, type SquadManifest } from "../manifest/squad-manifest.js";
import { findNativeAgentClaim, isAuthorizedSharedRef } from "../squad/squad-registry.js";
import { cardConfinementIssue, dispatchDiagnostic } from "./dispatch-confinement.js";
import { verifyBoardDispatch } from "../squad/routing/model-routing.js";
import { isDirectWorkflowCard, workflowLinkOfCard } from "../workflow/workflow-card-link.js";
import { isQueuedStatus, isWorkflowApprovalHeld, staleWorkflowCard } from "../workflow/workflow-run.js";
import { asRecord, failureText } from "../values.js";

export type OrphanedCardBlock = { cardId: string; agentId?: string; reason: string };

/** Transitions queued (`todo | ready | backlog`, non-archived, non-held, non-direct) cards whose assignee is gone to `blocked` with an error summary, preserving healthy cards' dispatch. */
export async function blockOrphanedQueuedCards(
  port: Pick<WorkboardPort, "listCards" | "updateCard">,
  manifest: SquadManifest,
  hostConfig: unknown,
  squadForMember?: (id: string) => SquadManifest | null | undefined,
  cards?: readonly WorkboardCardRecord[],
): Promise<{ blocked: OrphanedCardBlock[]; errors: string[]; cards: WorkboardCardRecord[] }> {
  let list: WorkboardCardRecord[];
  if (cards) {
    list = [...cards];
  } else {
    const listed = await port.listCards(manifest.id);
    if (!listed.ok) return { blocked: [], errors: listed.errors, cards: [] };
    list = listed.value;
  }
  const blocked: OrphanedCardBlock[] = [];
  const errors: string[] = [];
  const remaining: WorkboardCardRecord[] = [];
  for (const card of list) {
    const meta = asRecord(card.metadata);
    const queued = typeof card.id === "string" &&
      meta?.archivedAt === undefined &&
      isQueuedStatus(card.status) &&
      !isWorkflowApprovalHeld(card) &&
      !isDirectWorkflowCard(card);
    if (!queued) {
      remaining.push(card);
      continue;
    }
    const agentId = typeof card.agentId === "string" ? card.agentId.trim() : "";
    const reason = agentId ? cardAssigneeGoneReason(manifest, hostConfig, agentId, squadForMember) : undefined;
    if (!reason) {
      remaining.push(card);
      continue;
    }
    const expectedUpdatedAt = typeof card.updatedAt === "number" && Number.isSafeInteger(card.updatedAt) ? card.updatedAt : undefined;
    const existingComments = Array.isArray(meta?.comments) ? meta.comments : [];
    const updated = await port.updateCard({
      id: card.id as string,
      ...(expectedUpdatedAt !== undefined ? { expectedUpdatedAt } : {}),
      patch: {
        status: "blocked",
        metadata: {
          automation: { summary: reason },
          comments: [...existingComments, { id: randomUUID(), body: reason, createdAt: Date.now() }],
        },
      },
    });
    if (updated.ok) {
      blocked.push({ cardId: card.id as string, ...(agentId ? { agentId } : {}), reason });
      remaining.push({ ...card, status: "blocked" });
    } else {
      errors.push(`${String(card.id)}: ${failureText(updated)}`);
      remaining.push(card);
    }
  }
  return { blocked, errors, cards: remaining };
}

const OPENCLAW_DISPATCH_MAX_STARTS = 3;

function cardParents(card: WorkboardCardRecord): string[] {
  if (Array.isArray(card.parents)) {
    return card.parents.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
  }
  const links = asRecord(card.metadata)?.links;
  if (!Array.isArray(links)) return [];
  return links
    .map((link) => asRecord(link))
    .filter((link) => link?.type === "parent" && typeof link.targetCardId === "string" && link.targetCardId.length > 0)
    .map((link) => link!.targetCardId as string);
}

/** Dispatches a board while guaranteeing stale workflow cards are never started on an `openclaw` adapter.
 * When stale queued workflow cards exist on `openclaw`, starts only eligible non-stale queued cards whose
 * parents are all `done` and pass confinement checks, capped at `OPENCLAW_DISPATCH_MAX_STARTS`. */
export async function dispatchBoardWithStaleGuard(params: {
  adapterId: string;
  port: Pick<WorkboardPort, "dispatch" | "startCard">;
  manifest: SquadManifest;
  hostConfig: unknown;
  cards: readonly WorkboardCardRecord[];
  onStale?: (cardId: string, reason: string) => void;
}): Promise<HostReply<WorkboardDispatchReply>> {
  const { adapterId, port, manifest, hostConfig, cards, onStale } = params;
  const stale = staleQueuedWorkflowCards(manifest, cards);
  if (!stale.length || adapterId !== "openclaw") {
    return port.dispatch(manifest.id);
  }
  const staleIds = new Set(stale.map((entry) => String(entry.card.id)));
  for (const entry of stale) {
    onStale?.(String(entry.card.id), entry.reason);
  }
  const byId = new Map(cards.map((card) => [String(card.id), card]));
  const eligible = cards.filter((card) =>
    typeof card.id === "string" &&
    !staleIds.has(card.id) &&
    asRecord(card.metadata)?.archivedAt === undefined &&
    isQueuedStatus(card.status) &&
    !isWorkflowApprovalHeld(card) &&
    !isDirectWorkflowCard(card) &&
    cardParents(card).every((parentId) => byId.get(parentId)?.status === "done"),
  );
  const started: string[] = [];
  const startFailures: Array<{ cardId: string; error: string }> = [];
  for (const card of eligible) {
    if (started.length >= OPENCLAW_DISPATCH_MAX_STARTS) break;
    const cardId = card.id as string;
    const confinement = cardConfinementIssue(card, hostConfig);
    if (confinement) {
      startFailures.push({ cardId, error: confinement });
      continue;
    }
    const unrestricted = asRecord(asRecord(asRecord(card.metadata)?.automation)?.workspaceAccess)?.unrestricted;
    const startAssignee = unrestricted === false ? undefined : (typeof card.agentId === "string" ? card.agentId : undefined);
    const res = await port.startCard(cardId, startAssignee);
    if (res.ok) started.push(cardId);
    else startFailures.push({ cardId, error: failureText(res) });
  }
  return { ok: true, value: { started, startFailures } };
}

function staleQueuedWorkflowCards(
  manifest: SquadManifest,
  cards: readonly WorkboardCardRecord[],
): Array<{ card: WorkboardCardRecord; reason: string }> {
  const workflows = listWorkflows(manifest);
  const out: Array<{ card: WorkboardCardRecord; reason: string }> = [];
  for (const card of cards) {
    const meta = asRecord(card.metadata);
    if (typeof card.id !== "string" || meta?.archivedAt !== undefined ||
        !isQueuedStatus(card.status) || isWorkflowApprovalHeld(card) || isDirectWorkflowCard(card)) continue;
    const link = workflowLinkOfCard(card);
    if (!link || link.squadId !== manifest.id) continue;
    const workflow = workflows.find((entry) => entry.id === link.workflowId);
    const step = workflow?.steps.find((entry) => entry.id === link.stepId);
    const reason = staleWorkflowCard(workflow, step, card);
    if (reason) out.push({ card, reason });
  }
  return out;
}

/** The ids of the squads whose owned members or authorized `sharedMembers` include `agentId`. */
export function squadIdsForMember(manifests: readonly SquadManifest[], agentId: string | undefined): string[] {
  if (!agentId) return [];
  const claim = findNativeAgentClaim(manifests, agentId);
  const home = claim && claim !== "ambiguous" && "tier" in claim.member ? claim.manifest : undefined;
  const ids = new Set<string>();
  for (const manifest of manifests) {
    if (listFirstClassMembers(manifest).some((member) => member.id === agentId)) {
      ids.add(manifest.id);
    } else if (home && listSharedMembers(manifest).some((ref) => ref.id === agentId) && isAuthorizedSharedRef(home, manifest, agentId)) {
      ids.add(manifest.id);
    }
  }
  return [...ids];
}

export type FlightState = { running: boolean; again: boolean };

/** A request while idle starts a pass; while a pass runs it only sets the run-again flag. */
export function flightRequest(state: FlightState | undefined): { state: FlightState; start: boolean } {
  return state?.running ? { state: { running: true, again: true }, start: false } : { state: { running: true, again: false }, start: true };
}

/** A finished pass: run again when requested during it, else go idle. */
export function flightFinish(state: FlightState): { state: FlightState; start: boolean } {
  return state.again ? { state: { running: true, again: false }, start: true } : { state: { running: false, again: false }, start: false };
}

/** Single-flight board passes per squad; `pass` never needs to handle its own overlap. */
export function createBoardAdvancer(pass: (squadId: string) => Promise<void>, onError: (squadId: string, error: unknown) => void) {
  const flights = new Map<string, FlightState>();
  const launch = (squadId: string): void => {
    void (async () => {
      try {
        await pass(squadId);
      } catch (error) {
        onError(squadId, error);
      }
      const next = flightFinish(flights.get(squadId) ?? { running: true, again: false });
      if (next.start) {
        flights.set(squadId, next.state);
        launch(squadId);
      } else {
        flights.delete(squadId);
      }
    })();
  };
  return {
    request(squadId: string, options?: { ifIdle: boolean }): void {
      if (options?.ifIdle && flights.has(squadId)) return;
      const next = flightRequest(flights.get(squadId));
      flights.set(squadId, next.state);
      if (next.start) launch(squadId);
    },
  };
}

export type BoardAdvanceDeps = {
  listManifests: () => SquadManifest[];
  readHostConfig: () => unknown;
  run: ClawCommandRunner;
  /** The in-process gateway call; without it each pass starts a CLI process. */
  callGateway?: GatewayRpcCaller;
  /** Requested after each board pass and never awaited by it: reviews the branches of cards that now wait for review.
   * One run per squad at a time. */
  afterPass?: (squadId: string) => Promise<void>;
  checkBoard?: (squadId: string) => void;
  ledger?: Ledger;
};

export function registerBoardAdvanceHook(api: OpenClawPluginApi, deps: BoardAdvanceDeps): void {
  // A review waits on a model, so it runs beside the board passes and never holds a dispatch.
  const reviews = createBoardAdvancer(
    async (squadId) => {
      await deps.afterPass?.(squadId);
    },
    (squadId, error) => {
      api.logger.warn(`clawsquads: branch review for ${squadId} failed: ${formatErrorMessage(error)}`);
    },
  );
  const settleBoardPass = (squadId: string) => {
    deps.checkBoard?.(squadId);
    if (deps.afterPass) reviews.request(squadId);
  };
  const advancer = createBoardAdvancer(
    async (squadId) => {
      // A coalesced pass can run after the manifest or the host's model selection changed.
      const manifest = deps.listManifests().find((entry) => entry.id === squadId);
      if (!manifest) return;
      try {
        const squadForMember = (id: string) => {
          const claim = findNativeAgentClaim(deps.listManifests(), id);
          return claim && claim !== "ambiguous" && "tier" in claim.member ? claim.manifest : undefined;
        };
        const hostConfig = deps.readHostConfig();
        const { adapterId, port } = resolveBoardPort(manifest, {
          run: deps.run,
          callGateway: deps.callGateway,
          hostConfig,
          readHostConfig: deps.readHostConfig,
          squadForMember,
          ...(deps.ledger ? { ledger: deps.ledger } : {}),
        });
        const quarantined = await blockOrphanedQueuedCards(port, manifest, hostConfig, squadForMember);
        for (const item of quarantined.blocked) {
          api.logger.warn(`clawsquads: blocked orphaned card ${item.cardId} for ${squadId}: ${item.reason}`);
        }
        if (quarantined.errors.length) {
          api.logger.warn(`clawsquads: board pass for ${squadId} held: ${quarantined.errors.join("; ").trim().slice(0, 200)}`);
          return;
        }
        await verifyBoardDispatch(manifest, port, deps.run, hostConfig, deps.callGateway, squadForMember, quarantined.cards);
        const dispatched = await dispatchBoardWithStaleGuard({
          adapterId,
          port,
          manifest,
          hostConfig,
          cards: quarantined.cards,
          onStale: (cardId, reason) => {
            api.logger.warn(`clawsquads: skipped stale workflow card ${cardId} for ${squadId}: ${reason}`);
          },
        });
        const diagnostic = dispatchDiagnostic(dispatched);
        if (diagnostic) {
          api.logger.warn(`clawsquads: board pass for ${squadId}: ${diagnostic}`);
        } else if (!dispatched.ok) {
          api.logger.warn(`clawsquads: board pass for ${squadId} failed: ${failureText(dispatched).trim().slice(0, 200)}`);
        }
      } catch (error) {
        api.logger.warn(`clawsquads: board pass for ${squadId} failed: ${formatErrorMessage(error)}`);
      } finally {
        settleBoardPass(squadId);
      }
    },
    (squadId, error) => {
      api.logger.warn(`clawsquads: board pass for ${squadId} failed: ${formatErrorMessage(error)}`);
    },
  );
  const stopInternalWatch = onInternalBoardWrite(deps.run, (boardId, _cards, changed, readOnlyRecovery) => {
    if (readOnlyRecovery && changed.some((card) => card.status === "done")) {
      advancer.request(boardId);
    } else if (deps.afterPass && changed.some((card) => card.status === "review" || card.status === "done" || card.status === "blocked")) {
      reviews.request(boardId);
    }
  });
  api.on?.("gateway_stop", () => {
    stopInternalWatch();
  });
  api.on("agent_end", (_event, ctx) => {
    try {
      for (const squadId of squadIdsForMember(deps.listManifests(), ctx.agentId)) {
        advancer.request(squadId);
      }
    } catch (error) {
      api.logger.warn(`clawsquads: board advance hook failed: ${formatErrorMessage(error)}`);
    }
  });
}
