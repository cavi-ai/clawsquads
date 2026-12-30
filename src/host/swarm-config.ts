// Reads OpenClaw's effective Swarm settings (`tools.swarm` merged with per-agent override)
// and `agents.defaults.subagents.maxSpawnDepth` without touching host state.
import { recordOrEmpty } from "../values.js";
import { agentEntry } from "./host-sandbox.js";

export type HostSwarmConfig = {
  enabled: boolean;
  defaultAgentId: string;
  maxSpawnDepth?: number;
};

function normalizeSwarmEntry(value: unknown): Record<string, unknown> {
  if (typeof value === "boolean") return { enabled: value };
  return recordOrEmpty(value);
}

/** Resolves effective `tools.swarm` for an agent (per-agent merges over top-level; defaults enabled). */
export function resolveHostSwarmConfig(hostConfig: unknown, agentId?: string): HostSwarmConfig {
  const root = recordOrEmpty(hostConfig);
  const globalRaw = normalizeSwarmEntry(recordOrEmpty(root.tools).swarm);
  const agentTools = agentId ? recordOrEmpty(agentEntry(hostConfig, agentId)?.tools) : undefined;
  const agentRaw = agentTools ? normalizeSwarmEntry(agentTools.swarm) : {};
  const enabledRaw = agentRaw.enabled ?? globalRaw.enabled;
  const enabled = enabledRaw !== false;
  const defaultRaw = typeof agentRaw.defaultAgentId === "string"
    ? agentRaw.defaultAgentId
    : typeof globalRaw.defaultAgentId === "string"
      ? globalRaw.defaultAgentId
      : "";
  const defaults = recordOrEmpty(recordOrEmpty(root.agents).defaults);
  const rawDepth = recordOrEmpty(defaults.subagents).maxSpawnDepth;
  const maxSpawnDepth =
    typeof rawDepth === "number" && Number.isFinite(rawDepth) && Number.isInteger(rawDepth) && rawDepth >= 1
      ? rawDepth
      : undefined;
  return {
    enabled,
    defaultAgentId: defaultRaw.trim(),
    ...(maxSpawnDepth !== undefined ? { maxSpawnDepth } : {}),
  };
}
