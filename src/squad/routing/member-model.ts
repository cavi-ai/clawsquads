import { normalizeAgentId } from "openclaw/plugin-sdk/routing";
import { agentEntry } from "../../host/host-sandbox.js";
import { availableLocalModel, configuredAgentModel, configuredChildModel, configuredModel, type ModelFact } from "../../host/catalog/model-catalog.js";
import { listFirstClassMembers, profilePermittedModels, type ModelRouting, type SquadManifest } from "../../manifest/squad-manifest.js";
import { backingAgentId, hasEphemeralBacking } from "../../profiles/ephemeral/ephemeral-backing.js";
import { exactLaneModel, laneModelKey } from "./lane-model-policy.js";

type MemberModel = { model?: string; source: string; agentId?: string };
type ModelContext = { callerId?: string; callerModel?: string; override?: string; preview?: boolean; spawn?: boolean };

/** A Gateway-wide child default outranks the target primary in native sessions_spawn.
 * Only an explicit assignment on a managed specialist should supersede that default. */
export function preferredSpawnModel(
  manifest: SquadManifest, params: Record<string, unknown>, hostConfig: unknown, callerId: string,
): string | undefined {
  if (manifest.modelRouting !== "prefer-local" || typeof params.agentId !== "string" || !params.agentId.trim() ||
      (params.runtime !== undefined && params.runtime !== "subagent") ||
      (params.model !== undefined && (typeof params.model !== "string" || params.model.trim()))) return;
  const targetId = normalizeAgentId(params.agentId);
  if (callerId === targetId) return;
  const target = manifest.specialists.find((member) => member.id === targetId);
  if (!target?.model || target.source === "host") return;
  const child = configuredChildModel(hostConfig, targetId);
  if (child?.scope !== "default") return;
  const primary = agentEntry(hostConfig, targetId) ? configuredAgentModel(hostConfig, targetId) : target.model;
  if (primary && child.model !== primary) return primary;
}

/** Explain configured selection. Only an actual caller model can describe a session override. */
export function explainMemberModel(
  manifest: SquadManifest, memberId: string, hostConfig: unknown, options: ModelContext = {},
): MemberModel {
  const members = listFirstClassMembers(manifest);
  const profile = manifest.ephemerals.find((entry) => entry.id === memberId);
  const spawn = !!profile || options.spawn;
  const caller = options.callerId ?? profile?.owner ?? manifest.coordinator.id;
  const backed = profile && hasEphemeralBacking(profile);
  const agentId = backed ? backingAgentId(manifest.id, memberId) : profile ? caller : memberId;
  const member = members.find((entry) => entry.id === agentId);
  if (!profile && !member) return { source: "Unknown member" };
  const unknown = { agentId, source: "Unknown model" };
  const choice = (model: string | undefined, source: string): MemberModel =>
    model ? { agentId, model, source } : unknown;
  if (profile?.allowedModels?.length) {
    const permitted = profilePermittedModels(profile);
    if (options.override) {
      const trimmed = options.override.trim();
      const reqKey = exactLaneModel(trimmed) ? laneModelKey(trimmed) : trimmed;
      const matched = permitted.find((entry) => (exactLaneModel(entry) ? laneModelKey(entry) : entry) === reqKey);
      if (matched) return choice(matched, "Profile allowed override");
    }
    return choice(profile.model ?? profile.allowedModels[0], profile.model ? "Profile default" : "Profile allowed default");
  }
  if (profile?.model) return choice(profile.model, "Profile override");
  if (options.override) return choice(options.override, spawn ? "Spawn override" : "Session override");
  if (options.spawn && !profile) {
    const preferred = preferredSpawnModel(manifest, { agentId }, hostConfig, caller);
    if (preferred) return choice(preferred, "Assigned role model");
  }
  if (spawn) {
    const child = configuredChildModel(hostConfig, agentId);
    if (child) return choice(child.model, child.source);
    if (caller === agentId && options.callerModel && manifest.modelRouting !== "local-only") {
      return choice(options.callerModel, "Caller session");
    }
  }
  const entry = agentEntry(hostConfig, agentId);
  if (member?.source !== "host" && member?.model && (options.preview || !entry)) {
    return choice(member.model, "Planned role model");
  }
  if (!entry && (!options.preview || member?.source === "host" || member?.source === "template")) {
    return unknown;
  }
  const model = configuredAgentModel(hostConfig, agentId);
  if (spawn && caller === agentId) return choice(model, "Caller configured model");
  return choice(model, configuredModel(entry?.model) ? (backed ? "Backing agent model" : "Agent model") : "OpenClaw default");
}

const inputPatterns = {
  image: /\b(images?|photos?|screenshots?|vision|visuals?|pictures?)\b/i,
  audio: /\b(audio|speech|music|podcasts?|voice|transcrib\w*|transcription)\b/i,
  video: /\b(videos?|footage|movies?|films?)\b/i,
};

type ModelRole = { role?: string; domain?: string; purpose?: string; id?: string; model?: string };

export function roleModelInputs(role: ModelRole): string[] {
  const description = [role.id, role.role, role.domain, role.purpose].join(" ").replace(/[-_]/g, " ");
  return ["text", ...Object.entries(inputPatterns).filter(([, pattern]) => pattern.test(description)).map(([name]) => name)];
}

/** Advice only. Require positive host evidence for every requested input type. */
export function recommendRoleModel(
  role: ModelRole,
  catalog: readonly (ModelFact & { input?: string; contextWindow?: number; isDefault?: boolean })[],
  mode: ModelRouting = "local-only",
): { key: string; reason: string } | undefined {
  const inputs = roleModelInputs(role);
  const candidates = catalog.filter((row) => {
    if (!row.input || row.available !== true || typeof row.local !== "boolean" || !row.key) return false;
    if (row.local ? !availableLocalModel(row) : mode === "local-only") return false;
    if (mode === "current" && inputs.length === 1 && row.key !== role.model && !row.isDefault) return false;
    const modes = row.input.toLowerCase().split(/[+,\s]+/);
    return inputs.every((input) => modes.includes(input));
  });
  candidates.sort((a, b) =>
    (mode === "prefer-local" ? Number(b.local) - Number(a.local) : 0) ||
    Number(b.key === role.model) - Number(a.key === role.model) ||
    Number(!!b.isDefault) - Number(!!a.isDefault) ||
    (b.contextWindow ?? 0) - (a.contextWindow ?? 0) || a.key.localeCompare(b.key));
  const selected = candidates[0];
  if (!selected) return;
  const context = selected.contextWindow ? ` · ${selected.contextWindow} tokens` : "";
  const availability = selected.local ? "Available locally" : "Available remotely";
  return { key: selected.key, reason: `${availability} · ${inputs.join(" + ")} input${context}` };
}
