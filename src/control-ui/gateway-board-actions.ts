import type { SquadManifest } from "../manifest/squad-manifest.js";
import type { PanelActionDeps } from "../actions/types.js";
import type { SquadGatewayMethodDeps } from "./gateway-methods.js";
import { runPanelAction } from "./panel/panel-actions.js";

export function panelDepsFor(deps: SquadGatewayMethodDeps, manifest: SquadManifest) {
  return {
    callGateway: deps.callGateway,
    readHostConfig: deps.readHostConfig,
    run: deps.run,
    registry: deps.registry,
    getManifest: () => deps.registry.get(manifest.id)?.manifest ?? null,
    manifestPath: deps.registry.get(manifest.id)?.path ?? "",
    identitySet: deps.identitySet,
    upsertBoard: deps.upsertBoard,
    createCard: deps.createCard,
    createLinkedCard: deps.createLinkedCard,
    memoryDir: deps.memoryDir,
    mkdir: async () => undefined,
    writeNewFile: async () => {},
    getLiveCards: async () => {
      if (!deps.getLive) return [];
      const live = await deps.getLive(manifest);
      return live.cards.ok
        ? live.cards.data.list.map((card) => ({
            id: card.id,
            title: card.title,
            status: card.status,
            ...(card.workspacePath ? { workspacePath: card.workspacePath } : {}),
          }))
        : [];
    },
    ledger: deps.ledger,
    workflowProposals: deps.workflowProposals,
  };
}

/** Native RPCs, clip assignments and prompt decisions share the tab's per-squad write lock. */
export function runBoardWrite(
  deps: SquadGatewayMethodDeps, manifest: SquadManifest, action: "workflow-start" | "workflow-approve" | "assign" | "card-approve" | "card-retry",
  args: Record<string, unknown>, options: Pick<PanelActionDeps, "approvalVia" | "clipIngest"> = {},
) {
  const write = async () => {
    const latest = deps.registry.get(manifest.id)?.manifest;
    if (!latest) return { ok: false as const, errors: ["This squad is no longer available"] };
    if (options.approvalVia === "prompt" && latest.modelRouting === "local-only") {
      return { ok: false as const, errors: ["Review local-only workflow approvals in ClawSquads."] };
    }
    try {
      return await runPanelAction({ ...panelDepsFor(deps, latest), ...options }, action, args);
    } finally {
      // A failed dispatch may already have created or released a card.
      deps.expireLive(latest);
      deps.checkBoard?.(latest.id);
    }
  };
  return deps.squadWriteMutex ? deps.squadWriteMutex.runExclusive(manifest.id, write) : write();
}
