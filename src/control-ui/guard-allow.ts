// Apply the queued retry under the squad write lock.
import type { BlockedAllow } from "../host/openshell/openshell-retry.js";
import type { SquadManifest } from "../manifest/squad-manifest.js";
import { expireGuard } from "./data/live-data.js";
import { panelDepsFor } from "./gateway-board-actions.js";
import type { SquadGatewayMethodDeps } from "./gateway-methods.js";
import type { writeManifestAtomic } from "../manifest/manifest-write.js";
import { runOpenShellAllow } from "./panel/panel-actions/openshell-actions.js";
import type { PanelActionDeps, PanelActionResult } from "../actions/types.js";

export type GuardAllowDeps = SquadGatewayMethodDeps & {
  writeManifest: typeof writeManifestAtomic;
  exec?: PanelActionDeps["exec"] | undefined;
  readGuard?: object | undefined;
};

export function runGuardAllow(deps: GuardAllowDeps, manifest: SquadManifest, args: BlockedAllow): Promise<PanelActionResult> {
  const write = async (): Promise<PanelActionResult> => {
    const latest = deps.registry.get(manifest.id)?.manifest;
    if (!latest) return { ok: false, errors: ["This squad is no longer available"] };
    const result = await runOpenShellAllow(
      { ...panelDepsFor(deps, latest), writeManifest: deps.writeManifest, ...(deps.exec ? { exec: deps.exec } : {}) },
      latest,
      args,
      "retry",
    );
    if (!result.ok) return result;
    deps.expireLive(latest);
    if (deps.readGuard) expireGuard(deps.readGuard, latest.id);
    return result;
  };
  return deps.squadWriteMutex ? deps.squadWriteMutex.runExclusive(manifest.id, write) : write();
}
