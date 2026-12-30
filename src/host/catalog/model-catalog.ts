import { normalizeProviderId } from "openclaw/plugin-sdk/provider-model-shared";
import { resolveAgentEffectiveModelPrimary } from "openclaw/plugin-sdk/agent-runtime";
import { agentEntry } from "../host-sandbox.js";
import { recordOrEmpty } from "../../values.js";

export type ModelFact = { key: string; available: boolean | null; local: boolean | null };
export type HostModelFull = ModelFact & {
  name?: string;
  tags: string[];
  input?: string;
  contextWindow?: number;
};

/** A provider key alone says nothing about the location of a Gateway's endpoint. */
export function availableLocalModel(row?: ModelFact): boolean {
  return row?.available === true && row.local === true && /^[^/*\s]+\/[^*\s]+$/.test(row.key);
}

export function configuredModel(value: unknown): string | undefined {
  const primary = typeof value === "string" ? value : recordOrEmpty(value).primary;
  return typeof primary === "string" ? primary.trim() || undefined : undefined;
}

/** Change only the primary. An object may also carry a fallback chain. */
export function setAgentPrimary(entry: Record<string, unknown>, model: string | undefined): void {
  if (entry.model && typeof entry.model === "object" && !Array.isArray(entry.model)) {
    const route = entry.model as Record<string, unknown>;
    if (model) route.primary = model;
    else delete route.primary;
  } else if (model) entry.model = model;
  else delete entry.model;
}

export function configuredAgentModel(hostConfig: unknown, agentId: string): string | undefined {
  if (!hostConfig || typeof hostConfig !== "object") return;
  return resolveAgentEffectiveModelPrimary(hostConfig as Parameters<typeof resolveAgentEffectiveModelPrimary>[0], agentId);
}

/** Native spawn resolves the target's child settings before considering same-agent inheritance. */
export function configuredChildModel(hostConfig: unknown, agentId: string) {
  const agent = configuredModel(recordOrEmpty(agentEntry(hostConfig, agentId)?.subagents).model);
  if (agent) return { model: agent, source: "Agent subagents.model", scope: "agent" as const };
  const defaults = recordOrEmpty(recordOrEmpty(recordOrEmpty(hostConfig).agents).defaults);
  const model = configuredModel(recordOrEmpty(defaults.subagents).model);
  return model ? { model, source: "Default subagents.model", scope: "default" as const } : undefined;
}

/** `models list` preserves saved rows when a provider refresh fails. Retain the key but drop stale readiness. */
export function parseHostCatalog(models: unknown[], providerOutcomes?: unknown): HostModelFull[] {
  const unresolved = new Set<string>();
  if (Array.isArray(providerOutcomes)) {
    for (const value of providerOutcomes) {
      const { provider, status } = recordOrEmpty(value);
      if (typeof provider === "string" && status !== "ready") unresolved.add(normalizeProviderId(provider));
    }
  }
  return models.flatMap((raw) => {
    const { key: cliKey, provider, id, name, available, local, tags, input, contextWindow, alias } = recordOrEmpty(raw);
    // The Gateway returns the catalog row directly. Match the CLI projection for both callers.
    const providerId = typeof provider === "string" ? normalizeProviderId(provider) : "";
    const key = providerId && typeof id === "string" && id ? `${providerId}/${id}` : cliKey;
    if (typeof key !== "string" || !key) return [];
    const stale = unresolved.has(providerId || normalizeProviderId(key.split("/", 1)[0]!));
    const inputs = Array.isArray(input) ? input.filter((part) => typeof part === "string").join("+") : input;
    const labels = Array.isArray(tags) ? tags.filter((tag): tag is string => typeof tag === "string") : [];
    if (typeof alias === "string" && alias && !labels.includes(`alias:${alias}`)) labels.push(`alias:${alias}`);
    return [{
      key,
      ...(typeof name === "string" ? { name } : {}),
      available: available === false ? false : available === true && !stale ? true : null,
      local: typeof local === "boolean" ? local : null,
      tags: labels,
      ...(typeof inputs === "string" && inputs.trim() && inputs.trim() !== "-" ? { input: inputs.trim() } : {}),
      ...(typeof contextWindow === "number" && Number.isFinite(contextWindow) && contextWindow > 0 ? { contextWindow } : {}),
    }];
  });
}

/** An explicit primary clears inherited fallbacks. A fallback-only override inherits the primary. */
export function modelFallbacks(own: unknown, inherited: unknown): string[] | undefined {
  const fallbacks = recordOrEmpty(own).fallbacks;
  const selected = fallbacks !== undefined || configuredModel(own) ? fallbacks : recordOrEmpty(inherited).fallbacks;
  if (selected === undefined) return [];
  return Array.isArray(selected) && selected.every((value) => typeof value === "string") ? selected : undefined;
}

export function hostModelFallbacks(hostConfig: unknown, agentId: string): string[] | undefined {
  const entry = agentEntry(hostConfig, agentId);
  if (!entry) return undefined;
  return modelFallbacks(entry.model, recordOrEmpty(recordOrEmpty(recordOrEmpty(hostConfig).agents).defaults).model);
}

/** An adopted agent keeps all its Gateway settings. Require evidence for every inherited route. */
export function strictHostRoute(hostConfig: unknown, agentId: string, approved: ReadonlySet<string>, overrides: readonly string[] = []): boolean {
  const own = agentEntry(hostConfig, agentId);
  if (!own || recordOrEmpty(own.runtime).type === "acp") return false;
  const defaults = recordOrEmpty(recordOrEmpty(recordOrEmpty(hostConfig).agents).defaults);
  const primary = configuredAgentModel(hostConfig, agentId);
  if (!primary || !approved.has(primary) || modelFallbacks(own.model, defaults.model)?.length !== 0) return false;
  const utility = own.utilityModel ?? defaults.utilityModel;
  if (utility !== "" && (!approved.has(configuredModel(utility) ?? configuredModel(defaults.utilityModel) ?? "") ||
      modelFallbacks(own.utilityModel, defaults.utilityModel)?.length !== 0)) return false;
  const spawn = configuredChildModel(hostConfig, agentId);
  if (spawn && !approved.has(spawn.model)) return false;
  if (modelFallbacks(recordOrEmpty(own.subagents).model, recordOrEmpty(defaults.subagents).model)?.length !== 0) return false;
  const allow = recordOrEmpty(own.modelPolicy).allow ?? recordOrEmpty(defaults.modelPolicy).allow;
  return Array.isArray(allow) && allow.includes(primary) && allow.every((key) => approved.has(key)) &&
    (!spawn || allow.includes(spawn.model)) && overrides.every((key) => allow.includes(key));
}
