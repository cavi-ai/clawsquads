// Built-in BoardAdapter wrapping OpenClaw's Workboard plugin (gateway SDK or CLI).
import { workboardPort } from "../../host/host-port.js";
import { explicitAgentSandboxOff } from "../../host/host-sandbox.js";
import { listFirstClassMembers, type SquadManifest } from "../../manifest/squad-manifest.js";
import type { BoardAdapter } from "../board-adapter.js";

/** True when a squad intentionally runs unsandboxed agents that cannot run restricted Workboard cards. */
export function needsUnrestrictedWorkboard(
  manifest: SquadManifest | null | undefined,
  hostConfig: unknown,
): boolean {
  if (!manifest) return false;
  if (!manifest.sandbox.enabled) return true;
  if (hostConfig === undefined) return false;
  return listFirstClassMembers(manifest).some((member) => explicitAgentSandboxOff(hostConfig, member.id));
}

export const openclawBoardAdapter: BoardAdapter = {
  id: "openclaw",
  label: "OpenClaw Workboard",
  description: "Stores cards in OpenClaw's Workboard plugin (best for Docker, Podman, or unsandboxed hosts).",
  capabilities: {
    cards: true,
    dispatch: true,
    approvalHolds: true,
    openshellCompatible: false,
    localOnly: true,
    attachments: true,
  },
  createPort: (ctx) => workboardPort(ctx.run, ctx.callGateway, {
    unrestricted: needsUnrestrictedWorkboard(ctx.manifest, ctx.hostConfig),
  }),
};
