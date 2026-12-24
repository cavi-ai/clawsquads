// Runtime tool-boundary enforcement for ephemeral lanes and specialist directors.
//
// Directors keep a lean orchestration surface in `squad.json` and have ZERO direct access to MCPs,
// tool-search discovery (`tool_search`, `tool_describe`, `tool_call`), or lane-owned execution
// tools. Spawned ephemeral lanes get their declared `tools.allow` / `tools.deny` enforced on both
// direct calls and proxied `tool_call` invocations without requiring `*-eph-*` backing agents.
import type { OpenClawPluginApi } from "../../../api.js";
import { listFirstClassMembers, type SquadEphemeral, type SquadFirstClassMember, type SquadManifest } from "../../manifest/squad-manifest.js";
import { COORDINATOR_DASHBOARD_TOOLS, COORDINATOR_GRANTED_TOOLS, MEMBER_GRANTED_TOOLS } from "../../squad/squad-tools.js";
import { DIRECTOR_ORCHESTRATOR_TOOLS, isDirectorRole } from "../director-profiles.js";
import { profilesForCaller } from "./ephemeral-profile.js";

const PENDING_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING = 256;
const MAX_ACTIVE = 512;

export const TOOL_SEARCH_CONTROL_TOOLS: ReadonlySet<string> = new Set([
  "tool_search",
  "tool_describe",
  "tool_call",
]);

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

export function matchesToolPattern(toolName: string, pattern: string): boolean {
  const name = toolName.trim().toLowerCase();
  const pat = pattern.trim().toLowerCase();
  if (!name || !pat) return false;
  if (pat === "*" || name === pat) return true;
  if (!pat.includes("*")) return false;
  const escaped = pat.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`).test(name);
}

const matchesAny = (toolName: string, patterns: readonly string[] | undefined): boolean =>
  Boolean(patterns?.some((pattern) => matchesToolPattern(toolName, pattern)));

export type ActiveLane = { squadId: string; profileId: string; agentId?: string };
type PendingSpawn = { requesterAgentId?: string; squadId: string; profileId: string; label: string; createdAt: number };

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
    recordPendingSpawn(entry: { requesterAgentId?: string; squadId: string; profileId: string; label: string }) {
      prunePending();
      pending.push({ ...entry, createdAt: now() });
      prunePending();
    },
    bindSpawnedSession(
      event: { childSessionKey: string; agentId?: string; label?: string },
      resolveByLabel?: (agentId: string | undefined, label: string | undefined) => { squadId: string; profileId: string } | undefined,
    ) {
      prunePending();
      const label = event.label?.trim();
      const idx = pending.findIndex((item) => (!label || item.label === label) && (!event.agentId || !item.requesterAgentId || item.requesterAgentId === event.agentId));
      const matched = idx >= 0 ? pending.splice(idx, 1)[0] : undefined;
      const resolved = matched ?? resolveByLabel?.(event.agentId, label);
      if (!resolved) return;
      if (active.size >= MAX_ACTIVE) {
        const oldest = active.keys().next().value;
        if (oldest) active.delete(oldest);
      }
      active.set(event.childSessionKey, { squadId: resolved.squadId, profileId: resolved.profileId, ...(event.agentId ? { agentId: event.agentId } : {}), boundAt: now() });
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

export function evaluateLaneToolCall(
  profile: SquadEphemeral,
  toolName: string,
  params?: Record<string, unknown>,
): ToolGateDecision {
  const lowered = toolName.trim().toLowerCase();
  const allow = profile.tools?.allow;
  const deny = profile.tools?.deny;
  if (lowered === "tool_call") {
    const target = extractProxiedToolName(params);
    if (!target) {
      return { allowed: false, reason: `Lane "${profile.id}" blocked tool_call without a target tool id/name.` };
    }
    return evaluateLaneToolCall(profile, target);
  }
  if (lowered === "tool_search" || lowered === "tool_describe") {
    if (matchesAny(lowered, deny)) {
      return { allowed: false, reason: `Lane "${profile.id}" denies "${toolName}".` };
    }
    if (!allow?.length || allow.some((p) => p.includes("__") || p.trim() === "*" || matchesToolPattern(lowered, p))) {
      return { allowed: true };
    }
    return { allowed: false, reason: `Lane "${profile.id}" does not allow MCP discovery tool "${toolName}".` };
  }
  if (matchesAny(toolName, deny)) {
    return { allowed: false, reason: `Lane "${profile.id}" denies "${toolName}".` };
  }
  if (allow?.length && !matchesAny(toolName, allow)) {
    return { allowed: false, reason: `Lane "${profile.id}" restricts tools to [${allow.join(", ")}]; "${toolName}" is not permitted.` };
  }
  return { allowed: true };
}

export function evaluateDirectorToolCall(
  manifest: SquadManifest,
  member: SquadFirstClassMember,
  toolName: string,
): ToolGateDecision {
  if (member.tier !== "specialist" || (!isDirectorRole(member.role) && !member.domain)) {
    return { allowed: true };
  }
  const lanes = profilesForCaller(manifest, member.id).filter(
    (p) => p.owner === member.id || (Boolean(member.domain) && p.domain === member.domain),
  );
  if (!lanes.some((p) => Boolean(p.tools?.allow?.length))) return { allowed: true };
  if (matchesAny(toolName, DIRECTOR_ALWAYS_ALLOWED_PATTERNS)) return { allowed: true };

  const role = member.role ?? member.id;
  const laneRefs = lanes.map((l) => `eph:${l.id}`).join(", ");
  const lowered = toolName.trim().toLowerCase();
  if (TOOL_SEARCH_CONTROL_TOOLS.has(lowered) || toolName.includes("__")) {
    return {
      allowed: false,
      reason: `As ${role}, you do not have access to MCP tools or MCP tool search — your role is strictly planning and routing. Spawn a scoped lane via sessions_spawn(label="eph:<id>"): ${laneRefs}.`,
    };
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
  return { allowed: true };
}

export type LaneRuntimeEnforcementDeps = {
  registry: LaneSessionRegistry;
  squadForId: (squadId: string) => SquadManifest | undefined;
  squadForMember: (agentId: string) => SquadManifest | undefined;
};

const LABEL_PROFILE_RE = /^([a-z0-9][a-z0-9-]*)(?:\s+[—-]\s+.*)?$/i;

export function registerLaneRuntimeEnforcement(api: OpenClawPluginApi, deps: LaneRuntimeEnforcementDeps): void {
  api.on("subagent_spawned", (event) => {
    deps.registry.bindSpawnedSession(
      { childSessionKey: event.childSessionKey, agentId: event.agentId, label: event.label },
      (agentId, label) => {
        if (!agentId || !label) return undefined;
        const manifest = deps.squadForMember(agentId);
        const profileId = LABEL_PROFILE_RE.exec(label)?.[1]?.toLowerCase();
        if (!manifest || !profileId) return undefined;
        return manifest.ephemerals.some((e) => e.id === profileId) ? { squadId: manifest.id, profileId } : undefined;
      },
    );
  });
  api.on("subagent_ended", (event) => {
    deps.registry.releaseSession(event.targetSessionKey);
  });
  api.on("session_end", (event) => {
    deps.registry.releaseSession(event.sessionKey);
  });
  api.on("before_tool_call", (event, ctx) => {
    const activeLane = deps.registry.getActiveLane(ctx?.sessionKey);
    if (activeLane) {
      const manifest = deps.squadForId(activeLane.squadId);
      const profile = manifest?.ephemerals.find((e) => e.id === activeLane.profileId);
      if (!profile) return undefined;
      const decision = evaluateLaneToolCall(profile, event.toolName, event.params);
      return decision.allowed ? undefined : { block: true, blockReason: decision.reason };
    }
    if (!isSpawnedSession(ctx?.sessionKey) && ctx?.agentId) {
      const manifest = deps.squadForMember(ctx.agentId);
      const member = manifest ? listFirstClassMembers(manifest).find((entry) => entry.id === ctx.agentId) : undefined;
      if (!manifest || !member) return undefined;
      const decision = evaluateDirectorToolCall(manifest, member, event.toolName);
      return decision.allowed ? undefined : { block: true, blockReason: decision.reason };
    }
    return undefined;
  });
}
