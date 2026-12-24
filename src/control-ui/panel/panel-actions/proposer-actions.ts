import { liveSwapRefusal } from "../../../host/gateway-active-work.js";
import { listHostAgents } from "../../../host/host-roster.js";
import { grantProposerTools, proposerAccess } from "../../../host/member/proposer-access.js";
import { setupSystemAgent } from "../../../squad/system-agent.js";
import { str } from "../../../actions/helpers.js";
import type { PanelActionDeps, PanelActionResult } from "../../../actions/types.js";

export type ProposerActionDeps = Pick<PanelActionDeps, "run" | "mutateConfig" | "liveSwapRefusal" | "readHostConfig">;

/** `proposer-grant`: gives one host agent the squad planning tools; refused on a busy gateway. */
export async function runProposerGrant(deps: ProposerActionDeps, rawArgs: unknown): Promise<PanelActionResult> {
  const args = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<string, unknown>;
  const agentId = str(args.agentId);
  if (!agentId) return { ok: false, errors: ["proposer-grant needs agentId"] };
  const roster = await listHostAgents(deps.run);
  const agent = roster.find((entry) => entry.id === agentId);
  if (!agent) {
    return { ok: false, errors: [`no agent ${JSON.stringify(agentId.slice(0, 80))} on this gateway`] };
  }
  const mutateConfig = deps.mutateConfig;
  if (!mutateConfig) return { ok: false, errors: ["proposer-grant is not available on this install"] };
  const busy = await (deps.liveSwapRefusal ?? (() => liveSwapRefusal(deps.run)))();
  if (busy) return { ok: false, errors: [busy] };
  const access = proposerAccess(deps.readHostConfig?.(), agentId);
  if (access.blockedByDeny) {
    return { ok: false, errors: [`A deny rule blocks the squad planning tools for ${agent.identityName ?? agent.id}.`] };
  }
  if (access.blockedByGlobal) return { ok: false, errors: ["The gateway's global tool list blocks the squad planning tools."] };
  let changed = false;
  await mutateConfig({
    mutate: (draft) => {
      changed = grantProposerTools(draft, agentId).changed;
    },
  });
  return { ok: true, agentId, changed, access: proposerAccess(deps.readHostConfig?.(), agentId) };
}

/** `system-agent-setup`: gives the gateway's system agent squad_apply and the apply-squad skill; a config write is refused on a busy gateway. */
export async function runSystemAgentSetup(deps: ProposerActionDeps): Promise<PanelActionResult> {
  const mutateConfig = deps.mutateConfig;
  if (!mutateConfig) return { ok: false, errors: ["system-agent-setup is not available on this install"] };
  return setupSystemAgent({
    run: deps.run,
    mutateConfig,
    readHostConfig: () => deps.readHostConfig?.(),
    liveSwapRefusal: deps.liveSwapRefusal ?? (() => liveSwapRefusal(deps.run)),
  });
}
