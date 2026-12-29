// Runtime tool-boundary enforcement for ephemeral lanes and specialist directors.
//
// Directors keep a lean orchestration surface in `squad.json` and have ZERO direct access to MCPs,
// tool-search discovery (`tool_search`, `tool_describe`, `tool_call`), or lane-owned execution
// tools. Spawned ephemeral lanes get their declared `tools.allow` / `tools.deny` enforced on both
// direct calls and proxied `tool_call` invocations without requiring `*-eph-*` backing agents.
import { toolPolicy } from "openclaw/plugin-sdk/agent-harness-runtime";
import type { OpenClawPluginApi } from "../../../api.js";
import { isCodeModeControlCall } from "../../host/code-mode.js";
import { agentEntry } from "../../host/host-sandbox.js";
import type { SquadEphemeral, SquadFirstClassMember, SquadManifest, ToolArgRule } from "../../manifest/squad-manifest.js";
import { memberToolGrants } from "../../squad/squad-config-patch.js";
import { findNativeAgentClaim } from "../../squad/squad-registry.js";
import { COORDINATOR_DASHBOARD_TOOLS, COORDINATOR_GRANTED_TOOLS, MEMBER_GRANTED_TOOLS } from "../../squad/squad-tools.js";
import { asRecord } from "../../values.js";
import { DIRECTOR_ORCHESTRATOR_TOOLS, isDirectorRole } from "../director-profiles.js";
import { hasRuntimeToolPolicy } from "./ephemeral-backing.js";
import { normalizeRuntimeToolName, profilesForCaller, runtimeLaneToolGrants } from "./ephemeral-profile.js";

const PENDING_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING = 256;
const MAX_ACTIVE = 512;

export const TOOL_SEARCH_CONTROL_TOOLS: ReadonlySet<string> = new Set([
  "tool_search",
  "tool_describe",
  "tool_call",
  "dispatch_action",
]);

const PROXY_EXECUTION_TOOLS: ReadonlySet<string> = new Set([
  "dispatch_action",
  "tool_call",
]);

const isProxyExecutionTool = (toolName: string): boolean =>
  PROXY_EXECUTION_TOOLS.has(normalizeRuntimeToolName(toolName));

export const DIRECTOR_ALWAYS_ALLOWED_PATTERNS: readonly string[] = [
  ...new Set([
    ...DIRECTOR_ORCHESTRATOR_TOOLS,
    ...MEMBER_GRANTED_TOOLS,
    ...COORDINATOR_GRANTED_TOOLS,
    ...COORDINATOR_DASHBOARD_TOOLS,
    "view_image",
    "sessions_send",
    "sessions_yield",
    "subagents",
    "agents_list",
    "agents_wait",
    "session_status",
    "wait",
    "message",
    "skills_search",
    "skills_read",
    "lcm_*",
    "workboard_*",
    "squad_*",
  ]),
];

const isSpawnedSession = (sessionKey: string | undefined): boolean =>
  /(?:^|:)subagent:(?!workboard-)/i.test(sessionKey ?? "");

function normalizeMcpToolName(raw: string): string {
  const lowered = normalizeRuntimeToolName(raw);
  if (lowered.startsWith("mcp__")) {
    const rest = lowered.slice(5);
    if (rest.includes("__")) return rest;
  }
  return lowered;
}

export function matchesToolPattern(toolName: string, pattern: string): boolean {
  const name = normalizeMcpToolName(toolName);
  const pat = normalizeMcpToolName(pattern);
  if (!name || !pat) return false;
  if (pat === "*" || name === pat) return true;
  if (!pat.includes("*")) return false;
  const escaped = pat.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`).test(name);
}

export function toolPatternsOverlap(left: string, right: string): boolean {
  const a = normalizeMcpToolName(left);
  const b = normalizeMcpToolName(right);
  if (!a.includes("*")) return matchesToolPattern(left, right);
  if (!b.includes("*")) return matchesToolPattern(right, left);

  const aPrefix = a.slice(0, a.indexOf("*"));
  const bPrefix = b.slice(0, b.indexOf("*"));
  const aSuffix = a.slice(a.lastIndexOf("*") + 1);
  const bSuffix = b.slice(b.lastIndexOf("*") + 1);
  // With compatible ends, each glob's stars can absorb the other's interior literals.
  return (aPrefix.startsWith(bPrefix) || bPrefix.startsWith(aPrefix)) &&
    (aSuffix.endsWith(bSuffix) || bSuffix.endsWith(aSuffix));
}

const matchesAny = (toolName: string, patterns: readonly string[] | undefined): boolean =>
  Boolean(patterns?.some((pattern) => matchesToolPattern(toolName, pattern)));

const allowsMcp = (patterns: readonly string[] | undefined): boolean =>
  Boolean(patterns?.some((p) => p.includes("__") || p.trim() === "*"));

function dedupeTools(list: readonly string[]): string[] {
  return [...new Set(list.filter((entry) => entry.trim().length > 0))];
}

function expandPromptToolNames(list: readonly string[]): string[] {
  return dedupeTools(list.flatMap((entry) => {
    const bare = normalizeMcpToolName(entry);
    return bare.includes("__") ? [entry, bare, `mcp__${bare}`] : [entry];
  }));
}

function scopedPromptTools(allow: readonly string[], deny: readonly string[] | undefined): string[] {
  const kept = allow.filter((entry) => !matchesAny(entry, deny));
  if (allowsMcp(kept)) {
    for (const control of TOOL_SEARCH_CONTROL_TOOLS) {
      if (!matchesAny(control, deny)) kept.push(control);
    }
  }
  return expandPromptToolNames(kept);
}

export type ActiveLane = { squadId: string; profileId: string; agentId?: string };
export type LaneSpawnRequest = { requesterSessionKey: string; targetAgentId: string; squadId: string; profileId: string; label: string };
type PendingSpawn = LaneSpawnRequest & { createdAt: number };

export function createLaneSessionRegistry(now: () => number = Date.now) {
  const pending: PendingSpawn[] = [];
  const active = new Map<string, ActiveLane & { boundAt: number }>();

  const prunePending = () => {
    const cutoff = now() - PENDING_TTL_MS;
    while (pending.length && (pending[0]!.createdAt < cutoff || pending.length > MAX_PENDING)) {
      pending.shift();
    }
  };

  return {
    recordPendingSpawn(entry: LaneSpawnRequest) {
      prunePending();
      pending.push({ ...entry, createdAt: now() });
      prunePending();
    },
    bindSpawnedSession(event: { childSessionKey: string; agentId: string; label?: string; requesterSessionKey?: string }) {
      prunePending();
      const label = event.label?.trim();
      if (!label || !event.requesterSessionKey) return;
      const idx = pending.findIndex((item) => item.label === label && item.targetAgentId === event.agentId &&
        item.requesterSessionKey === event.requesterSessionKey);
      if (idx < 0) return;
      const [resolved] = pending.splice(idx, 1);
      if (active.size >= MAX_ACTIVE) {
        const oldest = active.keys().next().value;
        if (oldest) active.delete(oldest);
      }
      active.set(event.childSessionKey, { squadId: resolved!.squadId, profileId: resolved!.profileId, agentId: event.agentId, boundAt: now() });
    },
    releaseSession(sessionKey: string | undefined) {
      if (sessionKey) active.delete(sessionKey);
    },
    getActiveLane(sessionKey: string | undefined): ActiveLane | undefined {
      if (!sessionKey) return undefined;
      const found = active.get(sessionKey);
      return found ? { squadId: found.squadId, profileId: found.profileId, ...(found.agentId ? { agentId: found.agentId } : {}) } : undefined;
    },
  };
}

export type LaneSessionRegistry = ReturnType<typeof createLaneSessionRegistry>;
export type ToolGateDecision = { allowed: true } | { allowed: false; reason: string };

function extractProxiedToolName(params: Record<string, unknown> | undefined): string | undefined {
  for (const key of ["id", "name", "tool"]) {
    const value = params?.[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function extractProxiedToolArgs(params: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  for (const key of ["arguments", "args", "input", "params"]) {
    const value = params?.[key];
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  }
  return undefined;
}

/** Human-readable summary of one declarative argument-level rule for prompts and context. */
export function formatToolArgRule(rule: ToolArgRule): string {
  const parts: string[] = [];
  if (rule.denyParams?.length) parts.push(`denyParams=[${rule.denyParams.join(", ")}]`);
  if (rule.params) {
    for (const [key, c] of Object.entries(rule.params)) {
      const checks: string[] = [];
      if (c.required) checks.push("required");
      if (c.in?.length) checks.push(`in=${JSON.stringify(c.in)}`);
      if (c.notIn?.length) checks.push(`notIn=${JSON.stringify(c.notIn)}`);
      if (c.prefix?.length) checks.push(`prefix=${JSON.stringify(c.prefix)}`);
      if (c.denySubstring?.length) checks.push(`denySub=${JSON.stringify(c.denySubstring)}`);
      parts.push(`${key}(${checks.join("; ")})`);
    }
  }
  return `${rule.tool}: ${parts.join(", ") || "restricted"}`;
}

/** Evaluates declarative, fail-closed argument-level rules matching `toolName`. */
export function evaluateToolArgRules(
  scopeLabel: string,
  rules: readonly ToolArgRule[] | undefined,
  toolName: string,
  params?: Record<string, unknown>,
): ToolGateDecision {
  if (!rules?.length) return { allowed: true };
  const matched = rules.filter((rule) => matchesToolPattern(toolName, rule.tool));
  if (!matched.length) return { allowed: true };

  for (const rule of matched) {
    const needsArgs =
      Boolean(rule.denyParams?.length) ||
      Object.values(rule.params ?? {}).some(
        (c) => c.required || c.in?.length || c.prefix?.length,
      );
    if (!params || typeof params !== "object" || Array.isArray(params)) {
      if (needsArgs) {
        return {
          allowed: false,
          reason: `${scopeLabel} requires verified arguments for "${toolName}" (rule "${rule.tool}").`,
        };
      }
      continue;
    }
    for (const deniedKey of rule.denyParams ?? []) {
      if (Object.prototype.hasOwnProperty.call(params, deniedKey) && params[deniedKey] !== undefined) {
        return {
          allowed: false,
          reason: `${scopeLabel} forbids parameter "${deniedKey}" on "${toolName}" (rule "${rule.tool}").`,
        };
      }
    }
    for (const [key, constraint] of Object.entries(rule.params ?? {})) {
      const present = Object.prototype.hasOwnProperty.call(params, key) && params[key] !== undefined && params[key] !== null;
      const value = params[key];
      if (!present) {
        if (constraint.required) {
          return {
            allowed: false,
            reason: `${scopeLabel} requires parameter "${key}" on "${toolName}" (rule "${rule.tool}").`,
          };
        }
        continue;
      }
      if (constraint.required && typeof value === "string" && !value.trim()) {
        return {
          allowed: false,
          reason: `${scopeLabel} requires non-empty parameter "${key}" on "${toolName}" (rule "${rule.tool}").`,
        };
      }
      if (constraint.in?.length) {
        if ((typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") ||
            !constraint.in.includes(value)) {
          return {
            allowed: false,
            reason: `${scopeLabel} restricts "${key}" on "${toolName}" to ${JSON.stringify(constraint.in)}.`,
          };
        }
      }
      if (constraint.notIn?.length) {
        if ((typeof value === "string" || typeof value === "number" || typeof value === "boolean") &&
            constraint.notIn.includes(value)) {
          return {
            allowed: false,
            reason: `${scopeLabel} forbids value ${JSON.stringify(value)} for "${key}" on "${toolName}".`,
          };
        }
      }
      if (constraint.prefix?.length) {
        if (typeof value !== "string" || !constraint.prefix.some((p) => value.startsWith(p))) {
          return {
            allowed: false,
            reason: `${scopeLabel} requires "${key}" on "${toolName}" to start with one of ${JSON.stringify(constraint.prefix)}.`,
          };
        }
      }
      if (constraint.denySubstring?.length) {
        const text = typeof value === "string" ? value : JSON.stringify(value);
        const hit = constraint.denySubstring.find((sub) => text.includes(sub));
        if (hit !== undefined) {
          return {
            allowed: false,
            reason: `${scopeLabel} blocks "${key}" containing ${JSON.stringify(hit)} on "${toolName}".`,
          };
        }
      }
    }
  }
  return { allowed: true };
}

function usesLaneOnlyTool(
  member: SquadFirstClassMember,
  profiles: readonly SquadEphemeral[],
  toolName: string,
  params?: Record<string, unknown>,
  readHostConfig?: () => unknown,
): boolean {
  if (member.source === "host" || !member.tools?.allow?.length) return false;
  const laneTools = runtimeLaneToolGrants(profiles);
  // A manifest edit takes effect before the next provisioning pass updates the native allowlist.
  const appliedAllow = asRecord(agentEntry(readHostConfig?.(), member.id)?.tools)?.allow;
  if (Array.isArray(appliedAllow)) {
    laneTools.push(...appliedAllow.filter((entry): entry is string => typeof entry === "string"));
  }
  const standingAllows = toolPolicy.createToolPolicyMatcher({ allow: [...member.tools.allow, ...memberToolGrants(member)] });
  const laneOnly = (name: string) => matchesAny(name, laneTools) && !standingAllows(name);
  const target = isProxyExecutionTool(toolName) ? extractProxiedToolName(params) : undefined;
  return laneOnly(toolName) || Boolean(target && laneOnly(target));
}

// Sessions with host-managed tool lists still need rules for both the wrapper and its target.
function evaluateHostToolArgRules(
  scopeLabel: string,
  rules: readonly ToolArgRule[] | undefined,
  toolName: string,
  params?: Record<string, unknown>,
): ToolGateDecision {
  const decision = evaluateToolArgRules(scopeLabel, rules, toolName, params);
  const lowered = normalizeRuntimeToolName(toolName);
  if (!decision.allowed || !rules?.length || !isProxyExecutionTool(toolName)) return decision;
  const target = extractProxiedToolName(params);
  if (!target) return { allowed: false, reason: `${scopeLabel} blocked ${lowered} without a target tool id/name.` };
  return evaluateHostToolArgRules(scopeLabel, rules, target, extractProxiedToolArgs(params));
}

export function evaluateLaneToolCall(
  profile: SquadEphemeral,
  toolName: string,
  params?: Record<string, unknown>,
): ToolGateDecision {
  const lowered = normalizeRuntimeToolName(toolName);
  const allow = profile.tools?.allow;
  const deny = profile.tools?.deny;
  if (matchesAny(toolName, deny)) {
    return { allowed: false, reason: `Lane "${profile.id}" denies "${toolName}".` };
  }
  const args = evaluateToolArgRules(`Lane "${profile.id}"`, profile.tools?.rules, toolName, params);
  if (!args.allowed) return args;
  if (isProxyExecutionTool(toolName)) {
    const target = extractProxiedToolName(params);
    if (!target) {
      return { allowed: false, reason: `Lane "${profile.id}" blocked ${lowered} without a target tool id/name.` };
    }
    return evaluateLaneToolCall(profile, target, extractProxiedToolArgs(params));
  }
  if (lowered === "tool_search" || lowered === "tool_describe") {
    if (!allow?.length || allowsMcp(allow) || matchesAny(lowered, allow)) {
      return { allowed: true };
    }
    return { allowed: false, reason: `Lane "${profile.id}" does not allow MCP discovery tool "${toolName}".` };
  }
  if (allow?.length && !matchesAny(toolName, allow)) {
    return { allowed: false, reason: `Lane "${profile.id}" restricts tools to [${allow.join(", ")}]; "${toolName}" is not permitted.` };
  }
  return args;
}

/** Prompt-level `toolsAllow` list for a spawned ephemeral lane (physically removes unlisted tools). */
export function resolveLaneToolsAllow(profile: SquadEphemeral): string[] | undefined {
  const allow = profile.tools?.allow;
  if (!allow?.length) return undefined;
  return scopedPromptTools(allow, profile.tools?.deny);
}

function isScopedDirector(
  manifest: SquadManifest,
  member: SquadFirstClassMember,
): { scoped: boolean; lanes: SquadEphemeral[]; strictSpecialistDirector: boolean } {
  const isSpecDir = member.tier === "specialist" && (isDirectorRole(member.role) || Boolean(member.domain));
  const callerLanes = profilesForCaller(manifest, member.id);
  const lanes = isSpecDir
    ? callerLanes.filter((p) => p.owner === member.id || (Boolean(member.domain) && p.domain === member.domain))
    : callerLanes.filter((p) => Boolean(p.tools?.allow?.length));
  const hasScopedLanes = lanes.some((p) => Boolean(p.tools?.allow?.length));
  const strictSpecialistDirector = isSpecDir && hasScopedLanes;
  const scoped = strictSpecialistDirector || (Boolean(member.tools?.allow?.length) && hasScopedLanes);
  return { scoped, lanes, strictSpecialistDirector };
}

function resolveMemberToolsAllow(member: SquadFirstClassMember): string[] {
  const allow = [...(member.tools?.allow ?? []), ...memberToolGrants(member)];
  const tools = scopedPromptTools(allow, member.tools?.deny);
  return allowsMcp(tools) ? tools : tools.filter((tool) => !TOOL_SEARCH_CONTROL_TOOLS.has(normalizeRuntimeToolName(tool)));
}

/** Prompt-level `toolsAllow` list for directors/coordinators with tool-scoped lanes. */
export function resolveDirectorToolsAllow(
  manifest: SquadManifest,
  member: SquadFirstClassMember,
): string[] | undefined {
  const { scoped, lanes, strictSpecialistDirector } = isScopedDirector(manifest, member);
  if (!scoped) return undefined;
  const deny = member.tools?.deny;
  if (strictSpecialistDirector) {
    const candidates = dedupeTools([
      ...(member.tools?.allow?.length ? member.tools.allow : DIRECTOR_ORCHESTRATOR_TOOLS),
      ...DIRECTOR_ALWAYS_ALLOWED_PATTERNS,
    ]);
    return candidates.filter((entry) => {
      const lowered = entry.trim().toLowerCase();
      if (entry.includes("__") || TOOL_SEARCH_CONTROL_TOOLS.has(lowered)) return false;
      if (matchesAny(entry, deny)) return false;
      if (matchesAny(entry, DIRECTOR_ALWAYS_ALLOWED_PATTERNS)) return true;
      const laneOwns = lanes.some((l) => matchesAny(entry, l.tools?.allow) && !matchesAny(entry, l.tools?.deny));
      return !laneOwns;
    });
  }
  return resolveMemberToolsAllow(member);
}

export function evaluateDirectorToolCall(
  manifest: SquadManifest,
  member: SquadFirstClassMember,
  toolName: string,
  params?: Record<string, unknown>,
): ToolGateDecision {
  const isSpecDir = member.tier === "specialist" && (isDirectorRole(member.role) || Boolean(member.domain));
  const { scoped, lanes, strictSpecialistDirector } = isScopedDirector(manifest, member);
  const role = member.role ?? member.id;
  if (!scoped && !(isSpecDir && lanes.length > 0)) {
    return evaluateHostToolArgRules(`As ${role}`, member.tools?.rules, toolName, params);
  }

  const laneRefs = lanes.map((l) => `eph:${l.id}`).join(", ");
  const lowered = normalizeRuntimeToolName(toolName);
  if (matchesAny(toolName, member.tools?.deny)) {
    return { allowed: false, reason: `As ${role}, "${toolName}" is denied by your manifest policy.` };
  }
  if (strictSpecialistDirector || (isSpecDir && lanes.length > 0)) {
    if (TOOL_SEARCH_CONTROL_TOOLS.has(lowered) || toolName.includes("__")) {
      return {
        allowed: false,
        reason: `As ${role}, you do not have access to MCP tools or MCP tool search — your role is strictly planning and routing. Spawn a scoped lane via sessions_spawn(label="eph:<id>"): ${laneRefs}.`,
      };
    }
    if (matchesAny(toolName, DIRECTOR_ALWAYS_ALLOWED_PATTERNS)) {
      return evaluateToolArgRules(`As ${role}`, member.tools?.rules, toolName, params);
    }
    const matching = lanes.filter(
      (l) => matchesAny(toolName, l.tools?.allow) && !matchesAny(toolName, l.tools?.deny),
    );
    if (matching.length > 0) {
      return {
        allowed: false,
        reason: `As ${role}, do not execute "${toolName}" directly. Plan the work and delegate via sessions_spawn(label="eph:<id>"): ${matching.map((l) => `eph:${l.id}`).join(", ")}.`,
      };
    }
    if (member.tools?.allow?.length && !matchesAny(toolName, member.tools.allow)) {
      return {
        allowed: false,
        reason: `As ${role}, "${toolName}" is outside your director allowlist. Route execution through your lanes via sessions_spawn(label="eph:<id>"): ${laneRefs}.`,
      };
    }
    return evaluateToolArgRules(`As ${role}`, member.tools?.rules, toolName, params);
  }

  // Coordinator / non-specialist with explicit tools.allow + runtime-scoped lanes.
  if (isProxyExecutionTool(toolName)) {
    const args = evaluateToolArgRules(`As ${role}`, member.tools?.rules, toolName, params);
    if (!args.allowed) return args;
    const target = extractProxiedToolName(params);
    if (!target) {
      return { allowed: false, reason: `As ${role}, blocked ${lowered} without a target tool id/name.` };
    }
    if (!allowsMcp(member.tools?.allow) && !matchesAny(target, member.tools?.allow)) {
      return {
        allowed: false,
        reason: `As ${role}, "${target}" is not in your allowlist. Delegate via sessions_spawn(label="eph:<id>"): ${laneRefs}.`,
      };
    }
    return evaluateDirectorToolCall(manifest, member, target, extractProxiedToolArgs(params));
  }
  if (matchesAny(toolName, resolveMemberToolsAllow(member))) {
    return evaluateToolArgRules(`As ${role}`, member.tools?.rules, toolName, params);
  }
  const matching = lanes.filter(
    (l) => matchesAny(toolName, l.tools?.allow) && !matchesAny(toolName, l.tools?.deny),
  );
  if (matching.length > 0) {
    return {
      allowed: false,
      reason: `As ${role}, do not execute lane tool "${toolName}" directly. Delegate via sessions_spawn(label="eph:<id>"): ${matching.map((l) => `eph:${l.id}`).join(", ")}.`,
    };
  }
  return {
    allowed: false,
    reason: `As ${role}, "${toolName}" is outside your allowlist. Route execution through your lanes via sessions_spawn(label="eph:<id>"): ${laneRefs}.`,
  };
}

export type LaneRuntimeEnforcementDeps = {
  registry: LaneSessionRegistry;
  readHostConfig?: () => unknown;
  squadForId: (squadId: string) => SquadManifest | undefined;
  listManifests: () => readonly SquadManifest[];
};

export function registerLaneRuntimeEnforcement(api: OpenClawPluginApi, deps: LaneRuntimeEnforcementDeps): void {
  api.on("subagent_spawned", (event, ctx) => {
    deps.registry.bindSpawnedSession({ ...event, requesterSessionKey: ctx.requesterSessionKey });
  });
  api.on("subagent_ended", (event) => {
    deps.registry.releaseSession(event.targetSessionKey);
  });
  api.on("session_end", (event) => {
    deps.registry.releaseSession(event.sessionKey);
  });
  api.on("before_tool_call", (event, ctx) => {
    const codeModeControl = isCodeModeControlCall(event, ctx);
    const activeLane = deps.registry.getActiveLane(ctx?.sessionKey);
    if (activeLane) {
      const manifest = deps.squadForId(activeLane.squadId);
      const profile = manifest?.ephemerals.find((e) => e.id === activeLane.profileId);
      if (!profile || activeLane.agentId !== ctx?.agentId) {
        return { block: true, blockReason: "The active lane policy could not be verified. Start a new scoped lane." };
      }
      // Outer Code Mode JS cells and `wait` only orchestrate; inner bridged tool calls remain gated below.
      if (codeModeControl) return undefined;
      const decision = evaluateLaneToolCall(profile, event.toolName, event.params);
      if (!decision.allowed) return { block: true, blockReason: decision.reason };
      if (profile.tools?.allow?.length) return undefined;
    }
    if (ctx?.agentId) {
      const claim = findNativeAgentClaim(deps.listManifests(), ctx.agentId);
      if (claim === "ambiguous") return { block: true, blockReason: "The agent's squad policy could not be verified." };
      if (!claim) return undefined;
      const { manifest, member } = claim;
      // Direct backing launches carry the host's backing agent identity without a lane binding.
      if (!("tier" in member)) {
        if (codeModeControl) return undefined;
        const decision = evaluateHostToolArgRules(`Lane "${member.id}"`, member.tools?.rules, event.toolName, event.params);
        return decision.allowed ? undefined : { block: true, blockReason: decision.reason };
      }
      const profiles = profilesForCaller(manifest, member.id);
      const spawned = isSpawnedSession(ctx.sessionKey);
      if (!activeLane && spawned && profiles.some(hasRuntimeToolPolicy)) {
        return { block: true, blockReason: "This child session has no verified lane policy. Use a scoped lane." };
      }
      // Standing members may run Code Mode control calls; inner bridged calls still hit this hook without toolKind.
      if (codeModeControl) return undefined;
      if (usesLaneOnlyTool(member, profiles, event.toolName, event.params, deps.readHostConfig)) {
        return { block: true, blockReason: "This tool is available only in a verified lane that allows it." };
      }
      if (activeLane) return undefined;
      const decision = spawned
        ? evaluateHostToolArgRules(`As ${member.role ?? member.id}`, member.tools?.rules, event.toolName, event.params)
        : evaluateDirectorToolCall(manifest, member, event.toolName, event.params);
      return decision.allowed ? undefined : { block: true, blockReason: decision.reason };
    }
    return undefined;
  }, { priority: 10 });
  api.on("before_prompt_build", (_event, ctx) => {
    const activeLane = deps.registry.getActiveLane(ctx?.sessionKey);
    if (activeLane) {
      const manifest = deps.squadForId(activeLane.squadId);
      const profile = manifest?.ephemerals.find((e) => e.id === activeLane.profileId);
      if (!profile || activeLane.agentId !== ctx?.agentId) return { toolsAllow: [] };
      const toolsAllow = resolveLaneToolsAllow(profile);
      return toolsAllow ? { toolsAllow } : undefined;
    }
    if (ctx?.agentId) {
      const claim = findNativeAgentClaim(deps.listManifests(), ctx.agentId);
      if (claim === "ambiguous") return { toolsAllow: [] };
      if (!claim || !("tier" in claim.member)) return undefined;
      const { manifest, member } = claim;
      if (isSpawnedSession(ctx.sessionKey)) {
        return profilesForCaller(manifest, member.id).some(hasRuntimeToolPolicy) ? { toolsAllow: [] } : undefined;
      }
      const toolsAllow = resolveDirectorToolsAllow(manifest, member);
      return toolsAllow ? { toolsAllow } : undefined;
    }
    return undefined;
  });
}
