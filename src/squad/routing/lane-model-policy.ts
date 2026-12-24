import { DEFAULT_PROVIDER, resolveAllowedModelRef } from "openclaw/plugin-sdk/agent-runtime";
import { normalizeProviderId } from "openclaw/plugin-sdk/provider-model-shared";
import { configuredAgentModel, hostModelFallbacks } from "../../host/catalog/model-catalog.js";
import { asRecord } from "../../values.js";

export function exactLaneModel(value: unknown): value is string {
  return typeof value === "string" && /^[^/\s*@\x00-\x1f\x7f]+\/[^\s*@\x00-\x1f\x7f]+$/.test(value);
}

export function laneModelKey(value: string) {
  const split = value.indexOf("/");
  return normalizeProviderId(value.slice(0, split)) + value.slice(split);
}

/** Process-level operator policy, shared by the Gateway and CLI. Invalid policy fails closed. */
export function readReservedLaneModels(raw = process.env.CLAWSQUADS_RESERVED_LANE_MODELS): string[] {
  const keys = raw?.trim().split(/[,\s]+/).filter(Boolean) ?? [];
  if (!keys.every(exactLaneModel)) {
    throw new Error("CLAWSQUADS_RESERVED_LANE_MODELS must list exact provider/model keys.");
  }
  return keys;
}

export function laneModelIssue(
  hostConfig: unknown, agentId: string | undefined, model: string, reserved: readonly string[] = [],
): string | undefined {
  if (!agentId || !asRecord(hostConfig)) return "Cannot verify the lane's executing agent and Gateway model policy.";
  const cfg = hostConfig as Parameters<typeof resolveAllowedModelRef>[0]["cfg"];
  const blocked = new Set(reserved.map(laneModelKey));
  const resolve = (raw: string) => resolveAllowedModelRef({ cfg, agentId, raw, defaultProvider: DEFAULT_PROVIDER, catalog: [] });
  if (blocked.has(laneModelKey(model))) return `${model} is reserved and cannot run in a lane.`;
  const primary = resolve(model);
  if ("error" in primary) return primary.error;
  if (blocked.has(laneModelKey(primary.key))) return `${primary.key} is reserved and cannot run in a lane.`;

  // Native sessions_spawn pins a user override. OpenClaw only keeps agent fallbacks for that
  // override when it resolves to the agent's default model. Never inherit the caller's session.
  const configured = configuredAgentModel(hostConfig, agentId);
  if (configured) {
    const defaultModel = resolve(configured);
    if ("error" in defaultModel) {
      if (reserved.length) return "Cannot verify the executing agent's default model and fallback path.";
      return;
    }
    if (primary.key === defaultModel.key) {
      const fallbacks = hostModelFallbacks(hostConfig, agentId);
      if (!fallbacks) return "Cannot verify the executing agent's model fallbacks.";
      for (const fallback of fallbacks) {
        const route = resolve(fallback);
        if ((exactLaneModel(fallback) && blocked.has(laneModelKey(fallback))) || ("key" in route && blocked.has(laneModelKey(route.key)))) {
          return `${fallback} is reserved and cannot run as a lane fallback.`;
        }
        if ("error" in route) return `Lane fallback ${fallback} cannot be verified: ${route.error}`;
      }
    }
  }
}
