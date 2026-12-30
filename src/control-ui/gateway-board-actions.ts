import type { GatewayRequestHandlerOptions } from "openclaw/plugin-sdk/gateway-runtime";
import { isIncognitoSessionKey, parseAgentSessionKey } from "openclaw/plugin-sdk/routing";
import type { NoticeTarget } from "../ledger/ports/notification-state.js";
import { asRecord, trimmedString } from "../values.js";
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
    ...(deps.resolveWorkflowPrompt ? { resolveWorkflowPrompt: deps.resolveWorkflowPrompt } : {}),
  };
}

/** The sidebar identifies the conversation. Only OpenClaw can authorize writing to its current generation. */
export function assignmentAuthority(input: unknown, authorize: GatewayRequestHandlerOptions["withSessionTurnAuthority"]) {
  return async (): Promise<NoticeTarget | undefined> => {
    const session = asRecord(input);
    const sessionKey = trimmedString(session?.sessionKey);
    const sessionId = trimmedString(session?.sessionId);
    if (!authorize || !sessionKey || !sessionId || isIncognitoSessionKey(sessionKey)) return;
    const owner = parseAgentSessionKey(sessionKey)?.agentId;
    const agentId = trimmedString(session?.agentId) ?? owner;
    if (!agentId || (owner && owner !== agentId)) return;
    const target = { agentId, sessionKey, sessionId };
    try {
      return await authorize(target, (entry) => {
        const lifecycleRevision = entry.lifecycleRevision ?? null;
        if (entry.sessionId !== sessionId ||
            (session?.lifecycleRevision !== undefined && session.lifecycleRevision !== lifecycleRevision)) return;
        return { ...target, lifecycleRevision };
      });
    } catch {
      return undefined;
    }
  };
}

/** Native RPCs, clip assignments and prompt decisions share the tab's per-squad write lock. */
export function runBoardWrite(
  deps: SquadGatewayMethodDeps, manifest: SquadManifest, action: "workflow-start" | "workflow-approve" | "assign" | "card-approve" | "card-retry" | "card-reassign",
  args: Record<string, unknown>, options: Pick<PanelActionDeps, "approvalVia" | "clipIngest" | "authorizeAssignment"> = {},
  authorizeCardDecision?: () => Promise<boolean>,
) {
  const write = async () => {
    const latest = deps.registry.get(manifest.id)?.manifest;
    if (!latest) return { ok: false as const, errors: ["This squad is no longer available"] };
    if (options.approvalVia === "prompt" && latest.modelRouting === "local-only") {
      return { ok: false as const, errors: ["Review local-only workflow approvals in ClawSquads."] };
    }
    if (authorizeCardDecision && !await authorizeCardDecision()) {
      return { ok: false as const, errors: ["This decision requires the original assignment conversation."] };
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
