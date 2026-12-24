// The host's own answer to "what does this agent look like": avatar through the SDK's
// `resolveAgentAvatar` (config roster in both `agents.list` and `agents.entries` forms with id
// normalization, then the workspace IDENTITY.md avatar; http(s) URL, data URI, or a file inside the
// agent's host-resolved workspace) and name/emoji through `resolveAgentIdentity`, with the workspace
// IDENTITY.md filling whichever of name/emoji config leaves empty (identity-md.ts: the SDK has no
// export for those fields). The plugin drops an agent id the host roster does not know, so an
// ephemeral that is not a host agent never inherits the identity of a made-up workspace.
import {
  listAgentIds,
  resolveAgentAvatar,
  resolveAgentIdentity,
  resolveAgentWorkspaceDir,
} from "openclaw/plugin-sdk/agent-runtime";

import type { HostAvatar, HostMemberIdentity } from "./identity-avatar.js";
import { readWorkspaceIdentity } from "./identity-md.js";

type HostConfig = Parameters<typeof resolveAgentAvatar>[0];

/** The host's own display limits (`src/gateway/assistant-identity.ts`). */
export const HOST_NAME_MAX_CHARS = 50;
export const HOST_EMOJI_MAX_CHARS = 16;

function clip(value: string | undefined, max: number): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
}

/** `hostIdentity(agentId)` over a live config: `undefined` for an id the host roster does not hold. */
export function createHostIdentityResolver(
  getConfig: () => HostConfig,
): (agentId: string) => HostMemberIdentity | undefined {
  return (agentId) => {
    const cfg = getConfig();
    const wanted = agentId.trim().toLowerCase();
    if (!listAgentIds(cfg).some((id) => id.toLowerCase() === wanted)) return undefined;
    const resolved = resolveAgentAvatar(cfg, agentId);
    const avatar: HostAvatar | undefined =
      resolved.kind === "local"
        ? { kind: "local", filePath: resolved.filePath }
        : resolved.kind === "remote" || resolved.kind === "data"
          ? { kind: resolved.kind, url: resolved.url }
          : undefined;
    const identity = resolveAgentIdentity(cfg, agentId);
    const needsFile = !clip(identity?.name, HOST_NAME_MAX_CHARS) || !clip(identity?.emoji, HOST_EMOJI_MAX_CHARS);
    const file = needsFile ? readWorkspaceIdentity(resolveAgentWorkspaceDir(cfg, agentId)) : undefined;
    const name = clip(identity?.name, HOST_NAME_MAX_CHARS) ?? clip(file?.name, HOST_NAME_MAX_CHARS);
    const emoji = clip(identity?.emoji, HOST_EMOJI_MAX_CHARS) ?? clip(file?.emoji, HOST_EMOJI_MAX_CHARS);
    if (!avatar && !name && !emoji) return undefined;
    return { ...(avatar ? { avatar } : {}), ...(name ? { name } : {}), ...(emoji ? { emoji } : {}) };
  };
}
