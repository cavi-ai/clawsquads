// An operator's allow of a blocked connection that did not come from the tab: the tab's own
// action, under the squad's write lock, with the same follow-up.
import type { BlockedAllow } from "../host/openshell/openshell-ask.js";
import { generateSquadOpenShellPolicies } from "../host/openshell/openshell-policy.js";
import type { SquadManifest } from "../manifest/squad-manifest.js";
import { expireGuard } from "./data/live-data.js";
import { panelDepsFor } from "./gateway-board-actions.js";
import type { SquadGatewayMethodDeps } from "./gateway-methods.js";
import type { writeManifestAtomic } from "../manifest/manifest-write.js";
import { runPanelAction } from "./panel/panel-actions.js";
import type { PanelActionDeps, PanelActionResult } from "../actions/types.js";

export type GuardAllowDeps = SquadGatewayMethodDeps & {
  writeManifest: typeof writeManifestAtomic;
  exec?: PanelActionDeps["exec"] | undefined;
  readGuard?: object | undefined;
  enforcement?: { invalidateAgents?: (agentIds: readonly string[]) => void } | undefined;
};

export function runGuardAllow(deps: GuardAllowDeps, manifest: SquadManifest, args: BlockedAllow): Promise<PanelActionResult> {
  const write = async (): Promise<PanelActionResult> => {
    const latest = deps.registry.get(manifest.id)?.manifest;
    if (!latest) return { ok: false, errors: ["This squad is no longer available"] };
    const result = await runPanelAction(
      { ...panelDepsFor(deps, latest), writeManifest: deps.writeManifest, approvalVia: "prompt" as const, ...(deps.exec ? { exec: deps.exec } : {}) },
      "openshell-allow",
      args,
    );
    if (!result.ok) return result;
    deps.expireLive(latest);
    if (deps.readGuard) expireGuard(deps.readGuard, latest.id);
    if (args.scope === "always") {
      // The member's policy changed: the registry reads the manifest again and its sessions get the new policy.
      deps.registry.invalidate();
      deps.enforcement?.invalidateAgents?.(
        generateSquadOpenShellPolicies(latest).filter((policy) => policy.memberId === args.member).map((policy) => policy.agentId),
      );
    }
    return result;
  };
  return deps.squadWriteMutex ? deps.squadWriteMutex.runExclusive(manifest.id, write) : write();
}
