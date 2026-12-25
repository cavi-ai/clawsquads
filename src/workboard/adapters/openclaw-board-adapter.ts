// Built-in BoardAdapter wrapping OpenClaw's Workboard plugin (gateway SDK or CLI).
import { workboardPort } from "../../host/host-port.js";
import { explicitAgentSandboxOff, hostSandboxFacts } from "../../host/host-sandbox.js";
import { listFirstClassMembers, type SquadManifest } from "../../manifest/squad-manifest.js";
import type { BoardAdapter } from "../board-adapter.js";

/** Members intentionally configured to run without a sandbox. */
export function unrestrictedWorkboardAgents(
  manifest: SquadManifest | null | undefined,
  hostConfig: unknown,
): ReadonlySet<string> {
  if (!manifest) return new Set();
  return new Set(listFirstClassMembers(manifest)
    .filter(({ id, source }) => !hostSandboxFacts(hostConfig, id).sandboxed &&
      (explicitAgentSandboxOff(hostConfig, id) || (source !== "host" && !manifest.sandbox.enabled)))
    .map(({ id }) => id));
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
    unrestrictedAgentIds: unrestrictedWorkboardAgents(ctx.manifest, ctx.hostConfig),
  }),
};
