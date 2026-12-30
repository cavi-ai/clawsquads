// Default board adapter registry (`openclaw` default, `internal` auto-selected for OpenShell
// and Workboard-disabled hosts). External plugins can register custom adapters via `registerBoardAdapter`.
import type { WorkboardPort } from "../../host/host-port.js";
import { deletedHostAgentReason, usesOpenShell } from "../../host/host-sandbox.js";
import type { SquadManifest } from "../../manifest/squad-manifest.js";
import {
  createBoardAdapterRegistry,
  DEFAULT_BOARD_ADAPTER_ID,
  type BoardAdapter,
  type BoardAdapterContext,
  type BoardAdapterDescriptor,
  type BoardAdapterRegistry,
} from "../board-adapter.js";
import { workboardPluginDisabled } from "../dispatch-confinement.js";
import { squadBudgetRefusal } from "../../ledger/member-budget.js";
import { internalBoardAdapter } from "./internal-board-adapter.js";
import { openclawBoardAdapter } from "./openclaw-board-adapter.js";

export { DEFAULT_BOARD_ADAPTER_ID };
export { internalBoardAdapter } from "./internal-board-adapter.js";
export { openclawBoardAdapter } from "./openclaw-board-adapter.js";
export { createInternalBoardPort, drainInternalBoardRuns } from "../internal-board-store.js";

export const defaultBoardAdapterRegistry: BoardAdapterRegistry = createBoardAdapterRegistry(
  [openclawBoardAdapter, internalBoardAdapter],
  DEFAULT_BOARD_ADAPTER_ID,
);

export function registerBoardAdapter(adapter: BoardAdapter): void {
  defaultBoardAdapterRegistry.register(adapter);
}

export function listBoardAdapters(): BoardAdapterDescriptor[] {
  return defaultBoardAdapterRegistry.list();
}

/**
 * Resolves the board adapter id for a squad:
 * explicit override -> manifest.board.adapter -> internal when Workboard plugin is disabled or
 * squad uses OpenShell -> openclaw default.
 */
export function resolveBoardAdapterId(
  manifest: SquadManifest | null | undefined,
  hostConfig: unknown,
  explicit?: string,
): string {
  const override = explicit?.trim().toLowerCase();
  if (override) return override;
  const configured = manifest?.board?.adapter?.trim().toLowerCase();
  if (configured) return configured;
  if (hostConfig !== undefined && workboardPluginDisabled(hostConfig)) return "internal";
  if (manifest && usesOpenShell(manifest, hostConfig)) return "internal";
  return DEFAULT_BOARD_ADAPTER_ID;
}

export function resolveBoardAdapter(
  manifest: SquadManifest | null | undefined,
  hostConfig: unknown,
  registry: BoardAdapterRegistry = defaultBoardAdapterRegistry,
  explicit?: string,
): BoardAdapter | undefined {
  const id = resolveBoardAdapterId(manifest, hostConfig, explicit);
  return registry.get(id);
}

export const missingBoardMessage = (id: string) => `Board adapter "${id}" is not registered. Check the squad's board settings.`;

/** An unavailable board must still let callers render the panel and report the error. */
function unavailableBoard(id: string): WorkboardPort {
  const refuse = async () => ({ ok: false as const, kind: "refused" as const, errors: [missingBoardMessage(id)] });
  return {
    listCards: refuse, showCard: refuse, dispatch: refuse, moveCard: refuse, updateCard: refuse,
    archiveCard: refuse, createCard: refuse, startCard: refuse, upsertBoard: refuse, listBoards: refuse,
  };
}

export type ResolveBoardPortContext = BoardAdapterContext & {
  workboard?: WorkboardPort;
  /** Host's native OpenClaw Workboard port, used only when the resolved adapter is `openclaw`. */
  openclawWorkboard?: WorkboardPort;
  boardRegistry?: BoardAdapterRegistry;
  explicitAdapter?: string;
};

/** Returns both the resolved adapter id and its concrete `WorkboardPort`. */
export function resolveBoardPort(
  manifest: SquadManifest | null | undefined,
  ctx: ResolveBoardPortContext,
): { adapterId: string; port: WorkboardPort } {
  const adapterId = resolveBoardAdapterId(manifest, ctx.hostConfig, ctx.explicitAdapter);
  if (ctx.workboard) return { adapterId, port: ctx.workboard };
  const adapter = (ctx.boardRegistry ?? defaultBoardAdapterRegistry).get(adapterId);
  if (adapter?.id === DEFAULT_BOARD_ADAPTER_ID && ctx.openclawWorkboard) {
    return { adapterId, port: ctx.openclawWorkboard };
  }
  const canStartCard = ctx.canStartCard ?? (!ctx.readOnly && manifest && (ctx.ledger || adapterId === internalBoardAdapter.id)
    ? async (card: Record<string, unknown>) => {
        const agentId = typeof card.agentId === "string" ? card.agentId.trim() : "";
        if (!agentId) return { ok: true as const };
        const missing = deletedHostAgentReason(ctx.readHostConfig?.() ?? ctx.hostConfig, agentId);
        if (missing) return { ok: false as const, reason: missing };
        const refusal = squadBudgetRefusal(
          manifest,
          ctx.ledger,
          (ctx.now ?? Date.now)(),
          agentId,
          ctx.squadForMember ?? (() => undefined),
        );
        return refusal ? { ok: false as const, reason: refusal } : { ok: true as const };
      }
    : undefined);
  return { adapterId, port: adapter?.createPort({ ...ctx, manifest: manifest ?? undefined, ...(canStartCard ? { canStartCard } : {}) }) ?? unavailableBoard(adapterId) };
}

/** Convenience wrapper returning just the resolved `WorkboardPort`. */
export function boardPortFor(
  manifest: SquadManifest | null | undefined,
  ctx: ResolveBoardPortContext,
): WorkboardPort {
  return resolveBoardPort(manifest, ctx).port;
}
