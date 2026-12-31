// Makes an ephemeral profile actually take effect.
//
// A plugin cannot call the spawn seam itself: `spawnSubagentDirect` has exactly one non-test caller
// (the built-in `sessions_spawn` tool), it is absent from the plugin SDK, OpenClaw's package
// `exports` map has no wildcard so deep imports are blocked, and gateway requests are refused to
// non-bundled plugins. What a plugin *can* do is intercept the tool call: `before_tool_call` may
// return replacement `params`, and the agent runtime feeds those to the real executor.
//
// So a profile stops being advice the model may ignore. The caller marks a spawn as belonging to a
// profile, and this hook writes the profile's settings into the call on the way through.
//
// Selection rides the existing `label` parameter (`label: "eph:<id>"`) rather than a new field,
// because `sessions_spawn` has a fixed schema this plugin does not control. It is stateless — no
// dependence on run context, which is cleared at turn boundaries.

import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import type { OpenClawPluginApi } from "../../../api.js";
import { readStringParam } from "openclaw/plugin-sdk/param-readers";
import { normalizeAgentId } from "openclaw/plugin-sdk/routing";
import { configuredAgentModel, configuredChildModel, modelFallbacks } from "../../host/catalog/model-catalog.js";
import { agentEntry } from "../../host/host-sandbox.js";
import { resolveHostSwarmConfig } from "../../host/swarm-config.js";
import { appliedBackingIssue, collectorRunsAsCaller, hasEphemeralBacking, hasRuntimeToolPolicy, isOwnedBackingWorkspace, listEphemeralBackings } from "./ephemeral-backing.js";
import { findEphemeralProfile, profilesForCaller } from "./ephemeral-profile.js";
import { formatToolArgRule, SCOPED_LANE_LABEL_PREFIX, type LaneSpawnRequest } from "./lane-runtime-enforce.js";
import { formatInlineRuntimeSkills, isExplicitSkillPath, resolveRuntimeProfileSkills } from "../profile-skills.js";
import { ephemeralSpawnIssue, listFirstClassMembers, profilePermittedModels, type SquadEphemeral, type SquadManifest } from "../../manifest/squad-manifest.js";
import { findNativeAgentClaim, isAuthorizedSharedRef, type SquadRouter } from "../../squad/squad-registry.js";
import { localSpawnTarget, verifyModelRoutes } from "../../squad/routing/model-routing.js";
import { exactLaneModel, laneModelIssue, laneModelKey, readReservedLaneModels } from "../../squad/routing/lane-model-policy.js";
import { preferredSpawnModel } from "../../squad/routing/member-model.js";
import type { ClawCommandRunner } from "../../runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "../../runners/gateway-rpc.js";
import { fail, failureText, recordOrEmpty, type Failure } from "../../values.js";

/** The tool whose params carry a spawn. */
export const SPAWN_TOOL_NAME = "sessions_spawn";

/** Marker prefix on `label` that binds a spawn to a declared profile. */
export const PROFILE_LABEL_PREFIX = "eph:";

const PROFILE_LABEL_RE = /^eph:([a-z0-9][a-z0-9-]*)\s*(?:[-—]\s*(.*))?$/i;

export type EphemeralSpawnHookDeps = {
  run?: ClawCommandRunner;
  callGateway?: GatewayRpcCaller;
  reservedLaneModels?: readonly string[];
  readHostConfig?: () => unknown;
  /** The spawning agent's own squad. */
  router: SquadRouter;
  listManifests: () => readonly SquadManifest[];
  /** Every squad declaring a profile with this id — the fallback for a spawner that is in no squad. */
  squadsForProfile: (profileId: string) => SquadManifest[];
  /** Records a pending lane spawn so subagent_spawned binds its child session for runtime enforcement. */
  onLaneSpawn?: (entry: LaneSpawnRequest) => void;
  /** Resolves safe directories used to read and inline declared runtime `skills[]` on spawn. */
  skillSearchDirs?: (manifest: SquadManifest, callerId?: string, ownerId?: string) => { baseDir?: string; searchDirs: string[] };
};

/**
 * Which squad's profile a spawn names: the spawner's own squad when it has one (decideSpawn then
 * refuses a profile that squad does not declare), else the one squad declaring that profile; none
 * or several is a refusal that names them, never a guess.
 */
export function resolveSpawnSquad(
  deps: EphemeralSpawnHookDeps,
  agentId: string | undefined,
  profileId: string,
): { ok: true; manifest: SquadManifest } | Failure {
  if (agentId && findNativeAgentClaim(deps.listManifests(), agentId) === "ambiguous") {
    return fail(`Multiple squad roles claim OpenClaw agent ${agentId}. Choose a unique member or profile id.`);
  }
  const own = deps.router.squadFor(agentId);
  if (own) {
    return { ok: true, manifest: own };
  }
  const matches = deps.squadsForProfile(profileId);
  if (matches.length === 1) {
    return { ok: true, manifest: matches[0]! };
  }
  const squads = deps.router.squadIds();
  if (matches.length === 0) {
    return fail(
      squads.length
        ? `no squad declares an ephemeral profile ${JSON.stringify(profileId)} (squads: ${squads.join(", ")})`
        : `no squad exists on this host, so profile ${JSON.stringify(profileId)} cannot be applied`,
    );
  }
  return fail(`profile ${JSON.stringify(profileId)} is declared by several squads (${matches.map((m) => m.id).join(", ")}) and ${agentId ? JSON.stringify(agentId) : "the caller"} is a member of none; spawn as a member of the squad you mean`);
}

export type ProfileLabel = { profileId: string; rest?: string };

/** Parse `eph:<id>` (optionally `eph:<id> - human label`) out of a spawn label. */
export function parseProfileLabel(label: unknown): ProfileLabel | undefined {
  if (typeof label !== "string") {
    return undefined;
  }
  const match = PROFILE_LABEL_RE.exec(label.trim());
  if (!match) {
    return undefined;
  }
  const rest = match[2]?.trim();
  return { profileId: match[1]!.toLowerCase(), ...(rest ? { rest } : {}) };
}

export type SpawnDecision =
  | { kind: "ignore" }
  | { kind: "block"; reason: string }
  | { kind: "apply"; params: Record<string, unknown>; profileId: string; applied: string[] };

/**
 * Decide what to do with one spawn call. Pure, so the policy is testable without a host.
 *
 * An unlabelled spawn is left alone — squads do not own every spawn in the process. A labelled
 * spawn naming a profile that does not exist is blocked rather than run unconfigured: silently
 * running it would produce exactly the unbounded subagent the profile existed to prevent.
 */
function collectorBriefLines(params: Record<string, unknown>): string[] {
  if (params.collect !== true) return [];
  return [
    "Collector mode: one-shot run (sessions_send is unsupported; deliver a complete final answer in this turn).",
    "Approvals: operator approval prompts are disabled in collectors; any action needing approval is denied immediately — report denials clearly.",
    "Result size: final answers over 100 KB are truncated (resultTruncated: true); write larger reports to a file and return its path.",
    ...(params.outputSchema !== undefined
      ? ["Structured output: submit the final value matching outputSchema through the structured_output tool (at most one retry after validation failure)."]
      : []),
  ];
}

function collectorParamIssue(params: Record<string, unknown>, profile?: SquadEphemeral): string | undefined {
  if (params.collect !== true) {
    if (params.outputSchema !== undefined || params.groupId !== undefined) {
      return "Swarm parameters outputSchema and groupId require collect: true.";
    }
    return undefined;
  }
  if (profile && (params.runtime === "acp" || (params.runtime === undefined && profile.runtime === "acp"))) {
    return `Ephemeral profile ${JSON.stringify(profile.id)} uses runtime "acp", which is incompatible with Swarm collector mode (collect: true supports native OpenClaw sub-agents only).`;
  }
  if (params.thread === true || params.visible === true || params.mode === "session") {
    return "Swarm collector spawns (collect: true) do not support thread, visible, or session mode.";
  }
  return undefined;
}

function applyCollectorDefault(
  params: Record<string, unknown>,
  defaultAgentId: string,
  pinnedCaller?: string,
): string | undefined {
  if (!defaultAgentId || params.agentId !== undefined) return;
  const normalized = normalizeAgentId(defaultAgentId);
  if (!pinnedCaller && normalized !== defaultAgentId.toLowerCase()) {
    return `tools.swarm.defaultAgentId contains invalid agentId ${JSON.stringify(defaultAgentId)}.`;
  }
  params.agentId = pinnedCaller ?? normalized;
}

/** What every lane reads before its task: what it is, that it holds no card, and what its reply must carry. */
export function laneBrief(
  manifest: SquadManifest,
  profile: { id: string; purpose: string; memory?: "private" },
  params?: Record<string, unknown>,
): string {
  return [
    `You are the ${profile.id} lane of the ${manifest.id} squad. A squad member started you for the one task below.`,
    ...(profile.purpose.trim() ? [`Your part: ${profile.purpose.trim()}`] : []),
    "You hold no Workboard card and you are not a squad member: leave Workboard and squad tools alone.",
    ...collectorBriefLines(params ?? {}),
    profile.memory === "private"
      ? "Reply with approved conclusions and any blocked work. Keep private notes and raw sources in your own workspace."
      : "Reply with what you made, the full paths of its files, and anything you could not do. Only cite files that exist.",
  ].join("\n");
}

function acpProfileIssue(manifest: SquadManifest, profile: SquadManifest["ephemerals"][number]): string | undefined {
  if (profile.runtime !== "acp") {
    return `Ephemeral profile ${JSON.stringify(profile.id)} does not allow runtime "acp". Declare runtime: "acp" on the profile to enable it.`;
  }
  if (
    manifest.sandbox.enabled || manifest.modelRouting === "local-only" ||
    profile.owner || profile.memory === "private" || profile.tools || profile.openshellPolicy ||
    profile.sharedRoots?.length || profile.runTimeoutSeconds !== undefined
  ) {
    return `Ephemeral profile ${JSON.stringify(profile.id)} needs the native subagent runtime to enforce its squad and profile restrictions.`;
  }
}

export type ProfileSpawnModelResult =
  | { ok: true; model?: string; overridden: boolean }
  | { ok: false; reason: string };

/**
 * Resolves the model for a profile spawn.
 * - Without `allowedModels`: `profile.model` pins; omitted inherits.
 * - With `allowedModels`: caller's `requested` must match the unique permitted set
 *   `[...(profile.model ? [profile.model] : []), ...profile.allowedModels]` (canonical `laneModelKey`
 *   when exact), or the spawn is blocked cleanly; omitted defaults to `profile.model ?? profile.allowedModels[0]`.
 */
export function resolveProfileSpawnModel(
  profile: Pick<SquadEphemeral, "id" | "model" | "allowedModels">,
  requested: unknown,
): ProfileSpawnModelResult {
  if (!profile.allowedModels?.length) {
    return { ok: true, ...(profile.model !== undefined ? { model: profile.model } : {}), overridden: false };
  }
  const permitted = profilePermittedModels(profile);
  if (requested === undefined) {
    return { ok: true, model: profile.model ?? profile.allowedModels[0], overridden: false };
  }
  if (typeof requested !== "string" || !requested.trim()) {
    return {
      ok: false,
      reason: `Model override for ephemeral profile ${JSON.stringify(profile.id)} must be a non-empty model key. Allowed models: ${permitted.join(", ")}.`,
    };
  }
  const trimmed = requested.trim();
  const reqKey = exactLaneModel(trimmed) ? laneModelKey(trimmed) : trimmed;
  const matched = permitted.find((entry) => (exactLaneModel(entry) ? laneModelKey(entry) : entry) === reqKey);
  if (!matched) {
    return {
      ok: false,
      reason: `Model ${JSON.stringify(trimmed)} is not allowed for ephemeral profile ${JSON.stringify(profile.id)}. Allowed models: ${permitted.join(", ")}.`,
    };
  }
  return { ok: true, model: matched, overridden: true };
}

export function decideSpawn(
  manifest: SquadManifest | null,
  params: Record<string, unknown>,
  callerId?: string,
): SpawnDecision {
  const parsed = parseProfileLabel(params.label);
  if (!parsed) {
    return { kind: "ignore" };
  }
  if (!manifest) {
    return {
      kind: "block",
      reason:
        `Spawn labelled ${JSON.stringify(String(params.label))} names an ephemeral profile, but no ` +
        `squad manifest is configured for this install, so the profile cannot be resolved.`,
    };
  }

  const profile = findEphemeralProfile(manifest, parsed.profileId);
  if (!profile) {
    const known = profilesForCaller(manifest, callerId).map((entry) => entry.id);
    return {
      kind: "block",
      reason:
        `No ephemeral profile ${JSON.stringify(parsed.profileId)} in squad ${manifest.id}. ` +
        (known.length ? `Available profiles: ${known.join(", ")}.` : "No profiles are available to you."),
    };
  }

  // The profile wins over whatever the caller passed. A profile that a caller can override is not a
  // policy, and the caller already opted in by labelling the spawn.
  const next: Record<string, unknown> = { ...params };
  const applied: string[] = [];
  const { agentId, thinking, runTimeoutSeconds } = profile.applied;
  const member = listFirstClassMembers(manifest).find((entry) => entry.id === callerId);
  const access = ephemeralSpawnIssue(profile, member);
  if (access) return { kind: "block", reason: access };
  const rawProfile = manifest.ephemerals.find((entry) => entry.id === profile.id)!;
  const collectIssue = collectorParamIssue(params, rawProfile);
  if (collectIssue) return { kind: "block", reason: collectIssue };
  const modelChoice = resolveProfileSpawnModel(rawProfile, params.model);
  if (!modelChoice.ok) return { kind: "block", reason: modelChoice.reason };
  if (params.runtime === "acp" || (params.runtime === undefined && rawProfile.runtime === "acp")) {
    const issue = acpProfileIssue(manifest, rawProfile);
    if (issue) return { kind: "block", reason: issue };
    next.runtime = "acp";
    applied.push("runtime=acp");
  }
  if (profile.owner && !agentId && params.agentId !== undefined && params.agentId !== callerId) {
    return { kind: "block", reason: `Run ${profile.id} as its owner ${profile.owner}.` };
  }
  if (agentId !== undefined) {
    // The host's per-agent tools.allow is the boundary; the host refuses the spawn if the backing
    // agent is missing or the spawner may not target it, so it never runs unscoped.
    next.agentId = agentId;
    applied.push(`agentId=${agentId}`);
  }
  // A lane sees only its task, so the task opens with what the lane is and what it sends back.
  if (typeof params.task === "string" && params.task.trim()) {
    const persona = rawProfile.persona?.trim();
    const skills = rawProfile.skills?.length
      ? `Required skills: ${rawProfile.skills.join(", ")}. Read each skill's SKILL.md before executing.`
      : undefined;
    const toolBounds = [
      rawProfile.tools?.allow?.length ? `Allowed tools: ${rawProfile.tools.allow.join(", ")}.` : undefined,
      rawProfile.tools?.deny?.length ? `Denied tools: ${rawProfile.tools.deny.join(", ")}.` : undefined,
      rawProfile.tools?.rules?.length ? `Enforced tool rules: ${rawProfile.tools.rules.map(formatToolArgRule).join(" | ")}.` : undefined,
    ].filter(Boolean).join(" ");
    const guidance = [persona, skills, toolBounds || undefined];
    if (profile.memory === "private") {
      guidance.push("Use memory_search and memory_get for prior notes. Write private notes to memory/*.md in your own workspace.");
      applied.push("memory=private");
    }
    next.task = [laneBrief(manifest, profile, params), ...(guidance.some(Boolean) ? [`Profile guidance:\n${guidance.filter(Boolean).join("\n")}`] : []), `Requested task:\n${params.task}`].join("\n\n");
    if (persona) applied.push("persona");
    if (skills) applied.push("skills");
    if (toolBounds) applied.push("tools");
  }
  if (modelChoice.model !== undefined) {
    next.model = modelChoice.model;
    applied.push(`model=${modelChoice.model}`);
  }
  if (thinking !== undefined) {
    next.thinking = thinking;
    applied.push(`thinking=${thinking}`);
  }
  if (runTimeoutSeconds !== undefined) {
    next.runTimeoutSeconds = runTimeoutSeconds;
    applied.push(`runTimeoutSeconds=${runTimeoutSeconds}`);
  }

  // Strip the marker so the run is labelled for a human, not for this hook.
  next.label = parsed.rest ? `${profile.id} — ${parsed.rest}` : profile.id;

  return { kind: "apply", params: next, profileId: profile.id, applied };
}

/** An explicit target can reach a backing without a profile label, even from outside the squad. */
export function backingOwnerIssue(
  manifests: readonly SquadManifest[], target: string, caller?: string, hostConfig?: unknown,
  launch?: { tool: string; params: Record<string, unknown> },
): string | undefined {
  const agentId = normalizeAgentId(target);
  const workspace = agentEntry(hostConfig, agentId)?.workspace;
  const ownerWorkspace = isOwnedBackingWorkspace(agentId, workspace);
  const claim = findNativeAgentClaim(manifests, agentId);
  if (claim === "ambiguous") return `Multiple squad roles claim OpenClaw agent ${agentId}. Choose a unique member or profile id.`;
  if (launch && claim && caller) {
    const source = findNativeAgentClaim(manifests, normalizeAgentId(caller));
    if (source === "ambiguous") return `Multiple squad roles claim OpenClaw agent ${caller}.`;
    if (source && source.manifest.id !== claim.manifest.id &&
      (!("tier" in claim.member) || !isAuthorizedSharedRef(claim.manifest, source.manifest, agentId))) {
      return "tier" in claim.member
        ? `Squad ${source.manifest.id} is not authorized to launch shared member ${agentId}.`
        : `Squad ${source.manifest.id} is not authorized to launch profile backing ${agentId}.`;
    }
  }
  const profile = claim && !("tier" in claim.member) ? claim.member : undefined;
  if (claim && profile && (profile.domain || profile.owner)) {
    const member = listFirstClassMembers(claim.manifest).find((entry) => entry.id === caller);
    const access = ephemeralSpawnIssue(profile, member);
    if (access) return access;
  }
  if (claim && profile && launch?.params.runtime === "acp") {
    const issue = acpProfileIssue(claim.manifest, profile);
    if (issue) return issue;
  }
  if (ownerWorkspace && !profile?.owner) {
    return "This backing workspace belongs to a previous profile owner. Use a new profile ID.";
  }
  if (claim && profile) {
    const { manifest } = claim;
    const backing = listEphemeralBackings(manifest).find((entry) => entry.agentId === agentId);
    if (!backing) return "Unable to verify the profile backing. Review the profile and run clawsquads up.";
    if (backing.memory === "private" && launch) {
      const { params } = launch;
      const placement = params.placement as { kind?: unknown } | undefined;
      if (launch.tool !== SPAWN_TOOL_NAME || (params.runtime !== undefined && params.runtime !== "subagent") ||
          (placement !== undefined && placement?.kind !== "local") || params.visible === true || params.thread === true ||
          params.worktree === true || params.cwd !== undefined || params.projectId !== undefined || params.projectGitUrl !== undefined) {
        return `Use sessions_spawn for ${backing.ephemeralId} with its local backing workspace.`;
      }
    }
    return appliedBackingIssue(backing, hostConfig, manifest.sandbox);
  }
}

function checkSpawnTarget(
  deps: EphemeralSpawnHookDeps, target: string, caller: string | undefined, tool: string, params: Record<string, unknown>,
): string | undefined {
  try {
    return backingOwnerIssue(deps.listManifests(), target, caller, deps.readHostConfig?.(), { tool, params });
  } catch (error) {
    return formatErrorMessage(error);
  }
}

function checkLaneModelPolicy(
  deps: EphemeralSpawnHookDeps,
  target: string | undefined,
  model: unknown,
  params: Record<string, unknown>,
  caller?: string,
): { block: true; blockReason: string } | { model: string } | undefined {
  let reserved: readonly string[];
  try {
    reserved = deps.reservedLaneModels ?? readReservedLaneModels();
  } catch (error) {
    return { block: true, blockReason: formatErrorMessage(error) };
  }
  const placement = params.placement as { kind?: unknown } | undefined;
  const nonNativePlacement = Boolean((placement && placement.kind !== "local") || params.deviceId !== undefined);
  if (model === undefined) {
    if (!reserved.length) return undefined;
    if (nonNativePlacement || params.runtime === "acp") {
      return { block: true, blockReason: "Cannot verify the lane model policy for execution outside the native Gateway route." };
    }
    if (!deps.readHostConfig) return { block: true, blockReason: "Gateway model policy is unavailable; cannot verify this lane." };
    if (!target) return { block: true, blockReason: "Cannot verify the inherited default model against reserved lane model policy." };
    try {
      const hostConfig = deps.readHostConfig();
      const child = configuredChildModel(hostConfig, target);
      const inheritedModel = child?.model ?? configuredAgentModel(hostConfig, target);
      if (!inheritedModel) {
        return { block: true, blockReason: "Cannot verify the inherited default model against reserved lane model policy." };
      }
      const issue = laneModelIssue(hostConfig, target, inheritedModel, reserved);
      if (issue) return { block: true, blockReason: issue };
      const defaults = recordOrEmpty(recordOrEmpty(recordOrEmpty(hostConfig).agents).defaults);
      const subFallbacks = modelFallbacks(
        recordOrEmpty(agentEntry(hostConfig, target)?.subagents).model,
        recordOrEmpty(defaults.subagents).model,
      );
      if (!subFallbacks) {
        return { block: true, blockReason: "Cannot verify the executing agent's subagent model fallbacks." };
      }
      for (const fallback of subFallbacks) {
        const fbIssue = laneModelIssue(hostConfig, target, fallback, reserved);
        if (fbIssue) return { block: true, blockReason: fbIssue };
      }
      // With no configured child primary, the host can inherit a live session model.
      return !child && target === caller ? { model: inheritedModel } : undefined;
    } catch (error) {
      return { block: true, blockReason: formatErrorMessage(error) };
    }
  }
  if (!exactLaneModel(model)) return { block: true, blockReason: "Set an explicit provider/model key on the ephemeral profile." };
  if (!deps.readHostConfig) return { block: true, blockReason: "Gateway model policy is unavailable; cannot verify this lane." };
  try {
    const issue = laneModelIssue(deps.readHostConfig(), target, model, reserved);
    if (nonNativePlacement || (params.runtime === "acp" && reserved.length > 0)) {
      return { block: true, blockReason: "Cannot verify the lane model policy for execution outside the native Gateway route." };
    }
    return issue ? { block: true, blockReason: issue } : undefined;
  } catch (error) {
    return { block: true, blockReason: formatErrorMessage(error) };
  }
}

/**
 * Bind the hook. Filters on tool name inside the handler rather than a registration-time matcher,
 * because the matcher option is not present in every supported host version.
 */
export function registerEphemeralSpawnHook(
  api: OpenClawPluginApi,
  deps: EphemeralSpawnHookDeps,
): void {
  async function checkLocalSpawn(manifest: SquadManifest, caller: string | undefined, params: Record<string, unknown>) {
    try {
      if (!deps.run) throw new Error("Local model verification is unavailable.");
      const hostConfig = deps.readHostConfig?.();
      const target = localSpawnTarget(manifest, caller, params, hostConfig);
      await verifyModelRoutes(manifest, deps.run, hostConfig, target, deps.callGateway);
      return { params: target.model ? { ...params, model: target.model } : params };
    } catch (error) {
      return { block: true, blockReason: formatErrorMessage(error) };
    }
  }
  api.on("before_tool_call", (event, ctx) => {
    // Both native tools can select an agent directly. Only sessions_spawn carries profile overrides.
    if (event.toolName !== SPAWN_TOOL_NAME && event.toolName !== "sessions_create") {
      return undefined;
    }
    const params = { ...event.params };
    if (typeof params.label === "string" && params.label.trim().startsWith(SCOPED_LANE_LABEL_PREFIX)) {
      return { block: true, blockReason: 'Start scoped lanes with label "eph:<profile>".' };
    }
    const explicitTarget = readStringParam(params, "agentId");
    if (explicitTarget) {
      params.agentId = explicitTarget;
      const issue = checkSpawnTarget(deps, explicitTarget, ctx?.agentId, event.toolName, params);
      if (issue) return { block: true, blockReason: issue };
    } else {
      delete params.agentId;
    }
    const swarmDefault = event.toolName === SPAWN_TOOL_NAME && params.collect === true && !explicitTarget
      ? resolveHostSwarmConfig(deps.readHostConfig?.(), ctx?.agentId).defaultAgentId
      : "";
    // Independent sessions use native spawn routing, but their labels are ordinary titles.
    const parsed = event.toolName === SPAWN_TOOL_NAME ? parseProfileLabel(params.label) : undefined;
    if (!parsed) {
      const defaultIssue = applyCollectorDefault(params, swarmDefault);
      if (defaultIssue) return { block: true, blockReason: defaultIssue };
      const rawTarget = typeof params.agentId === "string" ? params.agentId : undefined;
      const inheritedTarget = rawTarget && !explicitTarget;
      if (inheritedTarget) {
        const issue = checkSpawnTarget(deps, rawTarget, ctx?.agentId, event.toolName, params);
        if (issue) return { block: true, blockReason: issue };
      }
      const update = inheritedTarget ? { params } : undefined;
      const own = deps.router.squadFor(ctx?.agentId);
      if (rawTarget) {
        const claim = findNativeAgentClaim(deps.listManifests(), normalizeAgentId(rawTarget));
        if (claim && claim !== "ambiguous" && "tier" in claim.member && claim.manifest.id !== own?.id &&
            (own?.modelRouting === "local-only" || claim.manifest.modelRouting === "local-only")) {
          const id = claim.member.id;
          if (!own) {
            return checkLocalSpawn(claim.manifest, ctx?.agentId, { ...params, agentId: id });
          }
          // Verify only the borrowed host route. A sharing grant does not include private profiles.
          if (!isAuthorizedSharedRef(claim.manifest, own, id)) return { block: true, blockReason: `Unauthorized shared member ${id}.` };
          return checkLocalSpawn({ ...own, modelRouting: "local-only", ephemerals: [],
            specialists: [...own.specialists, { id, source: "host" }] }, ctx?.agentId, params);
        }
        if (claim && claim !== "ambiguous" && !("tier" in claim.member)) {
          const agentId = normalizeAgentId(rawTarget);
          const config = deps.readHostConfig?.();
          const configured = configuredAgentModel(config, agentId);
          const child = configuredChildModel(config, agentId)?.model;
          const modelChoice = resolveProfileSpawnModel(claim.member, params.model);
          if (!modelChoice.ok) return { block: true, blockReason: modelChoice.reason };
          const model = modelChoice.model ?? params.model ?? configured;
          const policy = checkLaneModelPolicy(deps, agentId, model, params);
          if (policy && "block" in policy) return policy;
          if (model === undefined) {
            return claim.manifest.modelRouting === "local-only" || (own?.modelRouting === "local-only" && own.id !== claim.manifest.id)
              ? checkLocalSpawn(claim.manifest.modelRouting === "local-only" ? claim.manifest : own!, ctx?.agentId, params)
              : update;
          }
          const sameRoute = (route: unknown) => exactLaneModel(route) && exactLaneModel(model) && laneModelKey(route) === laneModelKey(model);
          const nativeRoute = event.toolName === "sessions_create"
            ? params.model === undefined && sameRoute(configured)
            : params.model !== undefined
              ? sameRoute(params.model)
              : ctx?.agentId !== agentId && sameRoute(configured) && (!child || sameRoute(child));
          if (!nativeRoute) {
            if (event.toolName !== SPAWN_TOOL_NAME) {
              return { block: true, blockReason: `Use sessions_spawn with label "eph:${claim.member.id}" to pin the backing's lane model.` };
            }
            const next = { ...params, model };
            const localManifest = claim.manifest.modelRouting === "local-only" ? claim.manifest : own?.modelRouting === "local-only" ? own : undefined;
            return localManifest ? checkLocalSpawn(localManifest, ctx?.agentId, next) : { params: next };
          }
          const localManifest = claim.manifest.modelRouting === "local-only" ? claim.manifest : own?.modelRouting === "local-only" ? own : undefined;
          return localManifest ? checkLocalSpawn(localManifest, ctx?.agentId, { ...params, model }) : update;
        }
      }
      if (own?.modelRouting === "local-only") return checkLocalSpawn(own, ctx?.agentId, params);
      if (own?.modelRouting === "prefer-local" && event.toolName === SPAWN_TOOL_NAME && ctx?.agentId) {
        const model = preferredSpawnModel(own, params, deps.readHostConfig?.(), ctx.agentId);
        if (model) return { params: { ...params, model } };
      }
      return update;
    }
    const squad = resolveSpawnSquad(deps, ctx?.agentId, parsed.profileId);
    if (!squad.ok) {
      api.logger.warn(`clawsquads: refused spawn — ${failureText(squad)}`);
      return { block: true, blockReason: failureText(squad) };
    }
    const decision = decideSpawn(squad.manifest, params, ctx?.agentId);
    if (decision.kind === "ignore") {
      return undefined;
    }
    if (decision.kind === "block") {
      api.logger.warn(`clawsquads: refused spawn — ${decision.reason}`);
      return { block: true, blockReason: decision.reason };
    }
    const profile = squad.manifest.ephemerals.find((entry) => entry.id === decision.profileId)!;
    const defaultIssue = applyCollectorDefault(decision.params, swarmDefault, collectorRunsAsCaller(profile) ? ctx?.agentId : undefined);
    if (defaultIssue) return { block: true, blockReason: defaultIssue };
    const target = typeof decision.params.agentId === "string" ? decision.params.agentId : undefined;
    if (target && target !== explicitTarget) {
      const issue = checkSpawnTarget(deps, target, ctx?.agentId, event.toolName, decision.params);
      if (issue) return { block: true, blockReason: issue };
    }
    const targetAgentId = target ? normalizeAgentId(target) : ctx?.agentId;
    const lanePolicy = checkLaneModelPolicy(deps, targetAgentId, decision.params.model, decision.params, ctx?.agentId);
    if (lanePolicy && "block" in lanePolicy) return lanePolicy;
    if (lanePolicy) decision.params.model = lanePolicy.model;
    if (hasRuntimeToolPolicy(profile)) {
      const placement = recordOrEmpty(decision.params.placement);
      if (!deps.onLaneSpawn || !ctx?.sessionKey || !ctx.agentId || targetAgentId !== ctx.agentId ||
          !listFirstClassMembers(squad.manifest).some((member) => member.id === ctx.agentId) ||
          (decision.params.placement !== undefined && placement.kind !== "local") || decision.params.deviceId !== undefined) {
        return { block: true, blockReason: "Runtime-scoped tools require a native child session of a standing squad member on this Gateway." };
      }
      // OpenClaw persists the label before launching the child, including on the collector path.
      decision.params.label = `${SCOPED_LANE_LABEL_PREFIX}${squad.manifest.id}/${profile.id}${parsed.rest ? " — " + parsed.rest : ""}`;
    }
    const finish = (next: Record<string, unknown>) => {
      if (ctx?.sessionKey && targetAgentId) {
        deps.onLaneSpawn?.({
          requesterSessionKey: ctx.sessionKey,
          targetAgentId,
          squadId: squad.manifest.id,
          profileId: decision.profileId,
          label: typeof next.label === "string" ? next.label : decision.profileId,
        });
      }
      return { params: next };
    };
    api.logger.info(
      `clawsquads: applied ephemeral profile ${decision.profileId} of squad ${squad.manifest.id}` +
        (decision.applied.length ? ` (${decision.applied.join(", ")})` : " (no overrides declared)"),
    );
    const runFinal = (next: Record<string, unknown>) =>
      squad.manifest.modelRouting === "local-only"
        ? checkLocalSpawn(squad.manifest, ctx?.agentId, next).then((result) => result.params ? finish(result.params) : result)
        : finish(next);

    // Runtime-scoped lanes inline verified SKILL.md content so sandboxed children never depend on host paths.
    if (!hasEphemeralBacking(profile) && profile.skills?.length) {
      const hostConfig = deps.readHostConfig?.();
      const ownerWs = profile.owner ? agentEntry(hostConfig, profile.owner)?.workspace : undefined;
      const callerWs = ctx?.agentId ? agentEntry(hostConfig, ctx.agentId)?.workspace : undefined;
      const explicitDirs = deps.skillSearchDirs?.(squad.manifest, ctx?.agentId, profile.owner);
      const shouldResolveSkills =
        Boolean(explicitDirs) ||
        profile.skills.some(isExplicitSkillPath) ||
        typeof ownerWs === "string" ||
        typeof callerWs === "string";
      if (shouldResolveSkills) {
        const searchDirs = [
          ...(explicitDirs?.searchDirs ?? []),
          ...(typeof ownerWs === "string" && ownerWs.trim() ? [ownerWs] : []),
          ...(typeof callerWs === "string" && callerWs.trim() ? [callerWs] : []),
        ];
        return resolveRuntimeProfileSkills(profile.skills, {
          baseDir: explicitDirs?.baseDir ?? (typeof ownerWs === "string" ? ownerWs : typeof callerWs === "string" ? callerWs : undefined),
          searchDirs: [...new Set(searchDirs)],
          ...(profile.tools?.allow?.length ? { allowedTools: profile.tools.allow } : {}),
        }).then((skillsResult) => {
          if (skillsResult.missing.length) {
            const detail = skillsResult.missing.map((m) => `${m.ref} (${m.reason})`).join("; ");
            api.logger.warn(`clawsquads: lane "${profile.id}" has unresolved skill(s): ${detail}`);
          }
          const inlineBlock = formatInlineRuntimeSkills(skillsResult.resolved);
          const next = inlineBlock && typeof decision.params.task === "string"
            ? { ...decision.params, task: `${decision.params.task}\n\n${inlineBlock}` }
            : decision.params;
          return runFinal(next);
        });
      }
    }
    return runFinal(decision.params);
  });
}
