// Keeps a board moving without a click: when a squad member's run ends, one `workboard dispatch`
// pass starts whatever became ready (a card whose parents just finished). One pass per squad at a
// time; an `agent_end` that lands during a pass asks for one more pass instead of a second process.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import type { OpenClawPluginApi } from "../../api.js";
import type { Ledger } from "../ledger/store.js";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";
import { deletedHostAgentReason } from "../host/host-sandbox.js";
import { resolveBoardPort } from "./adapters/index.js";
import { onInternalBoardWrite } from "./internal-board-observers.js";
import type { GatewayRpcCaller } from "../runners/gateway-rpc.js";
import { listFirstClassMembers, listSharedMembers, type SquadManifest } from "../manifest/squad-manifest.js";
import { findNativeAgentClaim, isAuthorizedSharedRef } from "../squad/squad-registry.js";
import { dispatchDiagnostic } from "./dispatch-confinement.js";
import { verifyBoardDispatch } from "../squad/routing/model-routing.js";
import { failureText } from "../values.js";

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
        await verifyBoardDispatch(manifest, port, deps.run, hostConfig, deps.callGateway, squadForMember);
        const hasDeletedMember = adapterId === "openclaw" &&
          [...listFirstClassMembers(manifest), ...listSharedMembers(manifest)]
            .some((member) => deletedHostAgentReason(hostConfig, member.id) !== undefined);
        if (hasDeletedMember) {
          const listed = await port.listCards(squadId);
          if (!listed.ok) {
            api.logger.warn(`clawsquads: board pass for ${squadId} held: ${failureText(listed).trim().slice(0, 200)}`);
            return;
          }
          for (const card of listed.value) {
            const meta = card.metadata as { archivedAt?: unknown } | undefined;
            if (meta?.archivedAt !== undefined || card.status !== "ready") continue;
            const agentId = typeof card.agentId === "string" ? card.agentId.trim() : "";
            const missing = agentId ? deletedHostAgentReason(hostConfig, agentId) : undefined;
            if (missing) {
              api.logger.warn(`clawsquads: board pass for ${squadId} held: ${missing}`);
              return;
            }
          }
        }
        const dispatched = await port.dispatch(squadId);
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
