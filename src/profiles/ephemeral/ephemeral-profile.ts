// Ephemeral spawn profiles: config without identity.
//
// A profile is a named bundle of subagent settings — model, thinking, tool policy (allow/deny/rules),
// skills, mount roots, timeout. Runtime-scoped profiles enforce tool policies and inline verified
// skills directly on the child session with zero backing agents. Only `isolation: "backing"`,
// `memory: "private"`, or per-profile `openshellPolicy` creates a persistent backing agent.
//
// The spawn seam accepts `agentId`, `model`, `thinking` and `runTimeoutSeconds` per call; skills and
// mount roots have no per-spawn surface at all (see PROFILE_SUPPORT_NOTE). Splitting `applied`
// from `requiresProfileSupport` keeps that honest: a caller can see exactly which parts of a profile
// the runtime will enforce instead of assuming all of it took effect.
//
// `applied` is not advice. ephemeral-spawn-hook.ts injects these fields into the spawn call itself,
// so a run gets them whether or not the model remembered to pass them.
import path from "node:path";
import { toolPolicy } from "openclaw/plugin-sdk/agent-harness-runtime";
import { backingAgentId, hasEphemeralBacking } from "./ephemeral-backing.js";
import { ephemeralSpawnIssue, effortToThinking, listFirstClassMembers, type SquadEphemeral, type SquadManifest, type ToolArgRule } from "../../manifest/squad-manifest.js";

export const PROFILE_SUPPORT_NOTE =
  "Managed members with an explicit tool allowlist provide runtime lane tools to their spawned sessions. ClawSquads enforces the lane's policy in the verified child session and includes skill references and persona guidance in its task. Private memory and OpenShell policies use a backing agent. Shared roots are declared only.";

/**
 * Overrides the spawn seam accepts per call, and that this plugin injects.
 *
 * `runTimeoutSeconds` belongs here, not in the pending set: it has been a documented spawn
 * parameter all along, and reporting it as unenforceable was simply wrong.
 */
export type EphemeralSpawnOverrides = {
  /** The backing agent the spawn runs as; set only for profiles requiring backing isolation. */
  agentId?: string;
  model?: string;
  thinking?: string;
  runTimeoutSeconds?: number;
};

/** Profile fields with no per-spawn surface. Declared, surfaced, never silently claimed. */
export type EphemeralUnenforcedFields = {
  toolsAllow?: string[];
  toolsDeny?: string[];
  skills?: string[];
  sharedRoots?: string[];
  persona?: boolean;
};

export type ResolvedEphemeralProfile = {
  id: string;
  identity?: { name?: string };
  role?: string;
  purpose: string;
  owner?: string;
  domain?: string;
  memory?: "private";
  /** Optional per-spawn model allowlist; callers may select any permitted model via `params.model`. */
  allowedModels?: string[];
  /** Applied by the current runtime through documented spawn overrides. */
  applied: EphemeralSpawnOverrides;
  /** Runtime-enforced tool policy when running without a persistent backing agent. */
  runtimeTools?: { allow?: string[]; deny?: string[]; rules?: ToolArgRule[] };
  /** Skill references included in the spawned lane's task. */
  runtimeSkills?: string[];
  /** True when persona markdown is injected at runtime without a backing agent. */
  runtimePersona?: boolean;
  /** Skill refs that `up` attempts to install in the backing agent's workspace. */
  workspaceSkills?: string[];
  /** Declared but not yet enforceable without host profile support. Empty when nothing is pending. */
  requiresProfileSupport: EphemeralUnenforcedFields;
};

function nonEmpty<T>(values: T[] | undefined): T[] | undefined {
  return values && values.length ? values : undefined;
}

/** Resolves one declared ephemeral into applied overrides plus what still needs host support. */
export function resolveEphemeralProfile(
  manifest: SquadManifest,
  ephemeral: SquadEphemeral,
): ResolvedEphemeralProfile {
  const sharedRoots = nonEmpty([
    // Private notes use the backing workspace only. Keep explicitly requested roots visible for review.
    ...(ephemeral.memory === "private" ? [] : [path.resolve(manifest.sharedDir)]),
    ...(ephemeral.sharedRoots ?? []).map((root) => path.resolve(root)),
  ]);
  const backed = hasEphemeralBacking(ephemeral);
  const skills = nonEmpty(ephemeral.skills);
  const allow = nonEmpty(ephemeral.tools?.allow);
  const deny = nonEmpty(ephemeral.tools?.deny);
  const rules = nonEmpty(ephemeral.tools?.rules);
  const allowedModels = nonEmpty(ephemeral.allowedModels);
  const defaultModel = ephemeral.model ?? allowedModels?.[0];
  const thinking = ephemeral.thinking ?? (ephemeral.effort ? effortToThinking(ephemeral.effort) : undefined);
  const pending: EphemeralUnenforcedFields = {
    ...(sharedRoots ? { sharedRoots } : {}),
  };
  const runtimeTools = !backed && (allow || deny || rules)
    ? {
        ...(allow ? { allow: [...allow] } : {}),
        ...(deny ? { deny: [...deny] } : {}),
        ...(rules ? { rules: structuredClone(rules) } : {}),
      }
    : undefined;
  return {
    id: ephemeral.id,
    ...(ephemeral.identity?.name ? { identity: { name: ephemeral.identity.name } } : {}),
    ...(ephemeral.role ? { role: ephemeral.role } : {}),
    purpose: ephemeral.purpose,
    ...(ephemeral.owner ? { owner: ephemeral.owner } : {}),
    ...(ephemeral.domain ? { domain: ephemeral.domain } : {}),
    ...(ephemeral.memory ? { memory: ephemeral.memory } : {}),
    ...(allowedModels ? { allowedModels: [...allowedModels] } : {}),
    applied: {
      ...(backed ? { agentId: backingAgentId(manifest.id, ephemeral.id) } : {}),
      ...(defaultModel ? { model: defaultModel } : {}),
      ...(thinking ? { thinking } : {}),
      ...(ephemeral.runTimeoutSeconds !== undefined
        ? { runTimeoutSeconds: ephemeral.runTimeoutSeconds }
        : {}),
    },
    ...(runtimeTools ? { runtimeTools } : {}),
    ...(!backed && skills ? { runtimeSkills: [...skills] } : {}),
    ...(!backed && ephemeral.persona ? { runtimePersona: true } : {}),
    ...(backed && skills ? { workspaceSkills: [...skills] } : {}),
    requiresProfileSupport: pending,
  };
}

/** Profiles the caller is allowed to spawn. */
export function profilesForCaller(manifest: SquadManifest, caller?: string): SquadEphemeral[] {
  const member = listFirstClassMembers(manifest).find((entry) => entry.id === caller);
  return manifest.ephemerals.filter((profile) => !ephemeralSpawnIssue(profile, member));
}

// OpenClaw resolves these policy aliases before exposing tools to the model.
const RUNTIME_TOOL_ALIASES = new Map([
  ["bash", "exec"],
  ["apply-patch", "apply_patch"],
  ["tool_call", "dispatch_action"],
  ["cron", "automations"],
]);

export function normalizeRuntimeToolName(tool: string): string {
  const name = tool.trim().toLowerCase();
  return RUNTIME_TOOL_ALIASES.get(name) ?? name;
}

export const TOOL_SEARCH_CONTROL_TOOLS: ReadonlySet<string> = new Set([
  "tool_search",
  "tool_describe",
  "tool_call",
  "dispatch_action",
]);

export function normalizeMcpToolName(raw: string): string {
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

export const matchesAnyToolPattern = (toolName: string, patterns: readonly string[] | undefined): boolean =>
  Boolean(patterns?.some((pattern) => matchesToolPattern(toolName, pattern)));

const isToolGroup = (entry: string) => normalizeRuntimeToolName(entry).startsWith("group:");

/** Keep MCP pattern matching and delegate group membership to the host. */
export function policyAllowsTool(name: string, allow: readonly string[], deny?: readonly string[]): boolean {
  return matchesAnyToolPattern(name, allow) ||
    (allow.some(isToolGroup) && toolPolicy.createToolPolicyMatcher({ allow: [...allow], deny: deny && [...deny] })(name));
}

export function createToolDenyMatcher(deny: readonly string[] | undefined): (name: string) => boolean {
  if (!deny?.length) return () => false;
  const permits = toolPolicy.createToolPolicyMatcher({ deny: [...deny] });
  return (name) => matchesAnyToolPattern(name, deny) || !permits(name);
}

export const allowsMcpTools = (patterns: readonly string[] | undefined): boolean =>
  Boolean(patterns?.some((p) => p.includes("__") || p.trim() === "*"));

/** Whether the caller's spawn permission warrants the implicit collector reader grant. */
export function allowsSpawnCollectors(
  allow: readonly string[] | undefined,
  deny: readonly string[] | undefined,
): boolean {
  const denied = createToolDenyMatcher(deny);
  if (denied("sessions_spawn") || denied("agents_wait")) return false;
  return allow === undefined || policyAllowsTool("sessions_spawn", allow, deny);
}

export function expandMcpToolNames(list: readonly string[]): string[] {
  return [...new Set(list.filter((entry) => entry.trim().length > 0).flatMap((entry) => {
    const bare = normalizeMcpToolName(entry);
    return bare.includes("__") ? [entry, bare, `mcp__${bare}`] : [entry];
  }))];
}

export function scopedPromptTools(allow: readonly string[], deny: readonly string[] | undefined): string[] {
  const denied = createToolDenyMatcher(deny);
  const expanded = allow.some(isToolGroup) ? toolPolicy.expandToolGroups([...allow]) : allow;
  return expandAllowlistWithMcp(expanded, deny).filter((entry) => !denied(entry));
}

/** Expands MCP entries and adds discovery/proxy control tools for allowlists that permit MCP. */
export function expandAllowlistWithMcp(allow: readonly string[], deny: readonly string[] | undefined): string[] {
  const active = allow.filter((entry) => !matchesAnyToolPattern(entry, deny));
  const out = [...allow];
  if (allowsMcpTools(active)) {
    for (const control of TOOL_SEARCH_CONTROL_TOOLS) {
      if (!matchesAnyToolPattern(control, deny)) out.push(control);
    }
  }
  return expandMcpToolNames(out);
}

export function runtimeLaneToolGrants(profiles: readonly SquadEphemeral[]): string[] {
  // A lane may use a group the parent already has, but cannot grant that group to the parent.
  return [...new Set(
    profiles
      .filter((profile) => !hasEphemeralBacking(profile))
      .flatMap((profile) => {
        const allow = (profile.tools?.allow ?? [])
          .map(normalizeRuntimeToolName)
          .filter((tool) => tool && !isToolGroup(tool));
        return allow.length ? scopedPromptTools(allow, profile.tools?.deny) : [];
      }),
  )];
}

export function resolveEphemeralProfiles(manifest: SquadManifest): ResolvedEphemeralProfile[] {
  return manifest.ephemerals.map((ephemeral) => resolveEphemeralProfile(manifest, ephemeral));
}

export function findEphemeralProfile(
  manifest: SquadManifest,
  profileId: string,
): ResolvedEphemeralProfile | undefined {
  const ephemeral = manifest.ephemerals.find((entry) => entry.id === profileId.trim());
  return ephemeral ? resolveEphemeralProfile(manifest, ephemeral) : undefined;
}

/** Compact profile listing for the spawning agent: what exists, and what it is for. */
export function formatEphemeralProfiles(profiles: ResolvedEphemeralProfile[]): string {
  if (profiles.length === 0) {
    return "This squad declares no ephemeral profiles.";
  }
  const lines = [
    `${profiles.length} lane(s). Start one with sessions_spawn and label "eph:<id>". Write its task in the spawn. Standing members own Workboard cards.`,
    "",
  ];
  for (const profile of profiles) {
    const applied = [
      profile.owner ? `owner ${profile.owner}` : undefined,
      profile.memory ? "private workspace memory" : undefined,
      profile.applied.agentId ? `tools scoped, runs as ${profile.applied.agentId}` : undefined,
      profile.runtimeTools ? `runtime-scoped tools` : undefined,
      profile.runtimeSkills?.length ? `skills ${profile.runtimeSkills.join(", ")}` : undefined,
      profile.applied.model ? `model ${profile.applied.model}` : undefined,
      profile.allowedModels?.length ? `allowed models ${profile.allowedModels.join(", ")}` : undefined,
      profile.applied.thinking ? `thinking ${profile.applied.thinking}` : undefined,
      profile.applied.runTimeoutSeconds !== undefined
        ? `timeout ${profile.applied.runTimeoutSeconds}s`
        : undefined,
    ].filter(Boolean);
    lines.push(
      `- ${profile.id}: ${profile.purpose}${applied.length ? ` [${applied.join(", ")}]` : ""}`,
    );
  }
  return lines.join("\n");
}
