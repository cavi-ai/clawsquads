// Backing agents: persistent host boundary created ONLY for ephemerals that opt into
// `isolation: "backing"`, `memory: "private"`, or per-profile `openshellPolicy`.
//
// Runtime-scoped ephemerals (`isolation: "runtime"` or omitted) enforce `tools.allow`,
// `tools.deny`, `tools.rules`, and bounded `skills` directly on the verified child session
// via `lane-runtime-enforce.ts` and `ephemeral-spawn-hook.ts` — creating zero backing agents.
import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { normalizeAgentId } from "openclaw/plugin-sdk/routing";

import type { OpenClawPluginApi } from "../../../api.js";
import { configuredModel, hostModelFallbacks } from "../../host/catalog/model-catalog.js";
import { agentEntry, hostDefaultBackend, openshellPlugin } from "../../host/host-sandbox.js";
import { commandErrorMessage, type ClawCommandRunner } from "../../runners/claws-add-runner.js";
import { ephemeralSpawnIssue, listFirstClassMembers, PRIVATE_MEMORY_TOOLS, squadHostBoundary, type SquadHostBoundary, type SquadManifest } from "../../manifest/squad-manifest.js";
import { seedFileFromSource } from "../../squad/lifecycle/squad-apply.js";
import { resolveMemberWorkspace } from "../../host/member/member-folder.js";
import { resolveBundledPortrait } from "../../templates/bundled-portraits.js";
import { exactLaneModel } from "../../squad/routing/lane-model-policy.js";
import { expandHome, recordOrEmpty } from "../../values.js";

/** The host's agent id ceiling (`normalization-core/src/agent-id.ts`). */
const HOST_AGENT_ID_MAX = 64;
const BACKING_PORTRAIT_FILE = "clawsquads-portrait.webp";

export type EphemeralBacking = {
  ephemeralId: string;
  agentId: string;
  workspace: string;
  owner?: string;
  domain?: string;
  attachedOwner?: boolean;
  requiresExplicitApproval?: true;
  memory?: "private";
  toolsAllow: string[];
  toolsDeny?: string[];
  model?: string;
  allowedModels?: string[];
  skills?: string[];
  persona?: string;
  avatar?: string;
};

/** `<squad>-eph-<id>`; past the host's 64-character limit, a prefix plus a hash of the full id. */
export function backingAgentId(squadId: string, ephemeralId: string): string {
  const full = `${squadId}-eph-${ephemeralId}`;
  if (full.length <= HOST_AGENT_ID_MAX) return full;
  const hash = createHash("sha256").update(full).digest("hex").slice(0, 8);
  return `${full.slice(0, HOST_AGENT_ID_MAX - hash.length - 1).replace(/-+$/, "")}-${hash}`;
}

export function hasEphemeralBacking(profile: SquadManifest["ephemerals"][number]): boolean {
  if (!profile.tools?.allow?.length) return false;
  if (profile.isolation === "runtime") return false;
  return (
    profile.isolation === "backing" ||
    profile.memory === "private" ||
    profile.openshellPolicy !== undefined
  );
}

export function hasRuntimeToolPolicy(profile: SquadManifest["ephemerals"][number]): boolean {
  return !hasEphemeralBacking(profile) && Boolean(
    profile.tools?.allow?.length || profile.tools?.deny?.length || profile.tools?.rules?.length,
  );
}

export function collectorRunsAsCaller(profile: SquadManifest["ephemerals"][number]): boolean {
  return hasRuntimeToolPolicy(profile) || Boolean(profile.owner && !hasEphemeralBacking(profile));
}

export function isRuntimeScopedProfile(profile: SquadManifest["ephemerals"][number]): boolean {
  return (
    Boolean(
      profile.tools?.allow?.length ||
        profile.tools?.deny?.length ||
        profile.tools?.rules?.length ||
        profile.skills?.length ||
        profile.persona,
    ) && !hasEphemeralBacking(profile)
  );
}

export function isOwnedBackingWorkspace(agentId: string, workspace: unknown): boolean {
  return agentId.includes("-eph-") && typeof workspace === "string" && path.basename(workspace).startsWith(`${agentId}.owner-`);
}

/** The generated id alone is not proof of ownership. Check again inside the config lease. */
export function backingCollision(backing: EphemeralBacking, workspace: unknown): string | undefined {
  if (typeof workspace === "string" && workspace.trim()) {
    const resolved = expandHome(workspace, homedir());
    if (path.isAbsolute(resolved) && path.resolve(resolved) === backing.workspace) {
      try {
        const dir = lstatSync(resolved);
        if (dir.isDirectory() && path.dirname(realpathSync(resolved)) === realpathSync(path.dirname(backing.workspace))) return;
      } catch (error) {
        // A registered but not yet initialized agent can have a missing workspace on retry.
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      }
    }
  }
  return `Backing agent ${backing.agentId} does not own the expected workspace ${backing.workspace}. Choose another profile id.`;
}

/** One backing per ephemeral that requires backing isolation, in manifest order. */
export function listEphemeralBackings(manifest: SquadManifest): EphemeralBacking[] {
  const backings: EphemeralBacking[] = [];
  const hostAttached = squadHostBoundary(manifest) === "host-attached";
  const attached = new Set(listFirstClassMembers(manifest).filter((m) => m.source === "host").map((m) => m.id));
  for (const ephemeral of manifest.ephemerals) {
    const allow = ephemeral.tools?.allow ?? [];
    if (!hasEphemeralBacking(ephemeral)) continue;
    const agentId = backingAgentId(manifest.id, ephemeral.id);
    const deny = ephemeral.tools?.deny ?? [];
    backings.push({
      ephemeralId: ephemeral.id,
      agentId,
      // Reassigning a profile must not expose an old owner's notes, even through ordinary file tools.
      workspace: resolveMemberWorkspace(manifest, ephemeral.owner ? `${agentId}.owner-${ephemeral.owner}` : agentId),
      ...(ephemeral.owner ? { owner: ephemeral.owner } : {}),
      ...(ephemeral.domain ? { domain: ephemeral.domain } : {}),
      ...(ephemeral.owner && attached.has(ephemeral.owner) ? { attachedOwner: true } : {}),
      ...(hostAttached ? { requiresExplicitApproval: true } : {}),
      ...(ephemeral.memory ? { memory: ephemeral.memory } : {}),
      toolsAllow: [...allow],
      ...(deny.length ? { toolsDeny: [...deny] } : {}),
      ...(ephemeral.model ? { model: ephemeral.model } : {}),
      ...(ephemeral.allowedModels?.length ? { allowedModels: [...ephemeral.allowedModels] } : {}),
      ...(ephemeral.skills?.length ? { skills: [...ephemeral.skills] } : {}),
      ...(ephemeral.persona ? { persona: ephemeral.persona } : {}),
      ...(ephemeral.identity?.avatar ? { avatar: ephemeral.identity.avatar } : {}),
    });
  }
  return backings;
}

/** Returns the sorted backing agent ids a standing member may spawn, respecting owner and domain. */
export function backingIdsForMember(
  backings: readonly { agentId: string; owner?: string; domain?: string }[],
  member: { agentId: string; tier: "coordinator" | "specialist"; domain?: string },
): string[] {
  return backings
    .filter((b) => !ephemeralSpawnIssue({ ...b, id: b.agentId }, { ...member, id: member.agentId }))
    .map((b) => b.agentId)
    .sort();
}

export function unapprovedBacking(
  missing: readonly EphemeralBacking[], approved: readonly string[] = [],
): EphemeralBacking | undefined {
  return missing.find((backing) => !approved.includes(backing.agentId));
}

export function backingApprovalMessage(ids: readonly string[]): string {
  return `New persistent backing agents require explicit approval: ${ids.join(", ")}. Review the picker and workspace changes, then approve these exact IDs in the tab or with --approve-backing <id> on clawsquads up.`;
}

export type BackingAgentsResult = {
  created: string[];
  existing: string[];
  failed?: { id: string; error: string };
};

/** Creates each backing agent the roster lacks with `agents add`; stops at the first refusal. */
export async function addBackingAgents(
  run: ClawCommandRunner,
  backings: EphemeralBacking[],
  readRoster: () => Promise<Array<{ id: string; workspace?: string }>>,
  approved?: readonly string[],
): Promise<BackingAgentsResult> {
  const created: string[] = [];
  const existing: string[] = [];
  if (!backings.length) return { created, existing };
  const known = new Map((await readRoster()).map((agent) => [agent.id, agent.workspace]));
  // Omission is only trusted for fully managed provisioning, never for an attached host.
  const denied = unapprovedBacking(backings.filter((entry) =>
    !known.has(entry.agentId) && (approved !== undefined || entry.requiresExplicitApproval)), approved);
  if (denied) return { created, existing, failed: { id: denied.agentId, error: backingApprovalMessage([denied.agentId]) } };
  for (const backing of backings) {
    if (!known.has(backing.agentId)) continue;
    const error = backingCollision(backing, known.get(backing.agentId));
    if (error) return { created, existing, failed: { id: backing.agentId, error } };
  }
  for (const backing of backings) {
    if (known.has(backing.agentId)) {
      existing.push(backing.agentId);
    } else {
      const initialModel = backing.model ?? backing.allowedModels?.[0];
      const added = await run([
        "agents", "add", backing.agentId, "--non-interactive", "--workspace", backing.workspace,
        ...(initialModel ? ["--model", initialModel] : []),
        "--json",
      ]);
      if (added.code !== 0) {
        return { created, existing, failed: { id: backing.agentId, error: commandErrorMessage(added) } };
      }
      created.push(backing.agentId);
    }
    if (backing.avatar) {
      const issue = backingCollision(backing, backing.workspace);
      if (issue) return { created, existing, failed: { id: backing.agentId, error: issue } };
      try {
        const portrait = resolveBundledPortrait(backing.avatar);
        if (!portrait) throw new Error("Unknown bundled portrait.");
        await seedFileFromSource(path.join(backing.workspace, BACKING_PORTRAIT_FILE), portrait);
      } catch (error) {
        return { created, existing, failed: { id: backing.agentId, error: `Installing profile portrait failed: ${formatErrorMessage(error)}` } };
      }
    }
  }
  return { created, existing };
}

type BackingConfigTarget = {
  identity?: { avatar?: string; [key: string]: unknown };
  sandbox?: Record<string, unknown>;
  tools?: Record<string, unknown>;
  subagents?: Record<string, unknown>;
  memory?: { search?: Record<string, unknown>; [key: string]: unknown };
  [key: string]: unknown;
};

export type ApplyBackingConfigOptions = {
  sandbox?: { enabled: boolean; backend?: "docker" | "openshell"; image?: string; network?: string };
  hostDefaultBackend?: string;
  /** Fully managed provisioning may initialize the route of an existing backing. */
  hostBoundary?: SquadHostBoundary;
};

/** Global memory roots are additive in OpenClaw. Clearing agent extraPaths cannot remove them. */
export function assertBackingMemoryScope(
  backings: readonly EphemeralBacking[],
  hostConfig: unknown,
  sandbox: ApplyBackingConfigOptions["sandbox"],
): void {
  const privateProfiles = backings.filter((b) => b.memory === "private");
  if (!privateProfiles.length) return;
  if (!sandbox?.enabled) throw new Error("Private profile memory requires a sandbox. Choose OpenShell or Docker.");
  for (const profile of privateProfiles) {
    if (!profile.owner || PRIVATE_MEMORY_TOOLS.some((tool) => !profile.toolsAllow.includes(tool) || profile.toolsDeny?.includes(tool))) {
      throw new Error(`Private memory for ${profile.ephemeralId} needs an owner and explicit ${PRIVATE_MEMORY_TOOLS.join(", ")} tools.`);
    }
  }
  if (hostConfig === undefined) return;
  const cfg = hostConfig as OpenClawPluginApi["config"];
  const slot = cfg?.plugins?.slots?.memory;
  if (!cfg || cfg.plugins?.enabled === false || (slot !== undefined && slot !== "memory-core") ||
      cfg.plugins?.entries?.["memory-core"]?.enabled === false || cfg.memory?.search?.enabled === false) {
    throw new Error("Private profile memory requires OpenClaw memory-core and memory search to be enabled.");
  }
  const backend = sandbox.backend ?? hostDefaultBackend(hostConfig);
  if (backend === "openshell" && openshellPlugin(hostConfig).mode === "remote") {
    throw new Error("Private profile memory needs OpenShell mirror mode to persist notes in the backing workspace.");
  }
  for (const profile of privateProfiles) {
    // Attached members keep their own delegation policy. An explicit empty array overrides defaults.
    if (profile.attachedOwner && profile.owner) {
      const owner = agentEntry(hostConfig, profile.owner) as BackingConfigTarget | undefined;
      const allowed = owner?.subagents?.allowAgents ?? cfg.agents?.defaults?.subagents?.allowAgents;
      if (!owner || !Array.isArray(allowed) || !allowed.some((id) => typeof id === "string" && id.trim() &&
          (id.trim() === "*" || normalizeAgentId(id) === profile.agentId))) {
        throw new Error(`To let attached owner ${profile.owner} use ${profile.ephemeralId}, add ${profile.agentId} to agents.entries.${profile.owner}.subagents.allowAgents in OpenClaw.`);
      }
    }
    const target = agentEntry(hostConfig, profile.agentId) as BackingConfigTarget | undefined;
    const extra = target?.memory?.search?.extraPaths;
    if (cfg.memory?.search?.extraPaths?.length || (extra !== undefined && (!Array.isArray(extra) || extra.length))) {
      throw new Error(`Private memory for ${profile.ephemeralId} cannot include OpenClaw memory.search.extraPaths. Use a profile without private memory or remove the extra roots.`);
    }
  }
}

function configureBackingMemory(target: BackingConfigTarget, backing: EphemeralBacking, hostConfig: unknown): void {
  const memory = (target.memory ??= {});
  const search = (memory.search ??= {});
  search.enabled = backing.memory === "private";
  search.rememberAcrossConversations = false;
  if (backing.memory !== "private") return;
  // Native local embeddings are safe to retain. All other providers can send notes to a server.
  const provider = search.provider ?? (hostConfig as OpenClawPluginApi["config"]).memory?.search?.provider;
  search.provider = provider === "local" ? "local" : "none";
  search.fallback = "none";
  search.sources = ["memory"];
  search.experimental = { sessionMemory: false };
  search.extraPaths = [];
}

export function backingMemoryMatches(backing: EphemeralBacking, target: BackingConfigTarget, hostConfig: unknown): boolean {
  const expected: BackingConfigTarget = { memory: { search: { ...target.memory?.search } } };
  configureBackingMemory(expected, backing, hostConfig);
  const fs = target.tools?.fs as { workspaceOnly?: boolean } | undefined;
  return isDeepStrictEqual(expected.memory?.search, target.memory?.search) &&
    (backing.memory !== "private" || fs?.workspaceOnly === true);
}

/** Build the same managed fields for writeback and spawn checks without changing the live config. */
function backingPermissions(
  target: BackingConfigTarget,
  backing: EphemeralBacking,
  sandbox: ApplyBackingConfigOptions["sandbox"],
  defaultBackend: string,
) {
  const tools = { ...target.tools };
  const policy = () => ({ allow: [...backing.toolsAllow], ...(backing.toolsDeny ? { deny: [...backing.toolsDeny] } : {}) });
  delete tools.alsoAllow;
  delete tools.deny;
  Object.assign(tools, { profile: "full", swarm: false }, policy());
  if (backing.memory === "private") {
    tools.fs = { ...(tools.fs as Record<string, unknown> | undefined), workspaceOnly: true };
  }
  const permissions: BackingConfigTarget = { tools, subagents: { ...target.subagents, allowAgents: [] } };
  if (!sandbox) return permissions;
  const isolation: Record<string, unknown> = { ...target.sandbox, mode: sandbox.enabled ? "all" : "off" };
  permissions.sandbox = isolation;
  if (!sandbox.enabled) return permissions;
  isolation.scope = "session";
  isolation.workspaceAccess = "rw";
  if (sandbox.backend) isolation.backend = sandbox.backend;
  else delete isolation.backend;
  if ((sandbox.backend ?? defaultBackend) === "openshell") {
    delete isolation.docker;
  } else {
    const docker = { ...(isolation.docker as Record<string, unknown> | undefined) };
    // Backings use their own workspace. Never carry forward another role's mounts or old network.
    for (const key of ["binds", "allowedBindSources", "dangerouslyAllowExternalBindSources", "image", "network"]) delete docker[key];
    if (sandbox.image) docker.image = sandbox.image;
    if (sandbox.network) docker.network = sandbox.network;
    if (Object.keys(docker).length) isolation.docker = docker;
    else delete isolation.docker;
  }
  tools.sandbox = { ...(tools.sandbox as Record<string, unknown> | undefined), tools: policy() };
  return permissions;
}

/** A manifest edit takes effect immediately, while the backing's workspace and policy change only on up. */
export function appliedBackingIssue(backing: EphemeralBacking, hostConfig: unknown, sandbox: SquadManifest["sandbox"]): string | undefined {
  const target = agentEntry(hostConfig, backing.agentId) as BackingConfigTarget | undefined;
  const issue = backingCollision(backing, target?.workspace);
  if (!target || issue) return `OpenClaw has no matching workspace for ${backing.ephemeralId}. Check the owner and run clawsquads up.`;
  assertBackingMemoryScope([backing], hostConfig, sandbox);
  const defaultBackend = hostDefaultBackend(hostConfig);
  if (sandbox.enabled && !sandbox.backend && !["docker", "openshell"].includes(defaultBackend)) {
    return "Unsupported Gateway sandbox backend. Select OpenShell or Docker and run clawsquads up.";
  }
  const expected = backingPermissions(target, backing, sandbox, defaultBackend);
  if (!backingMemoryMatches(backing, target, hostConfig) ||
      !isDeepStrictEqual(target.tools, expected.tools) ||
      !isDeepStrictEqual(target.sandbox, expected.sandbox) ||
      !isDeepStrictEqual(target.subagents, expected.subagents)) {
    return `OpenClaw has not applied the current policy for ${backing.ephemeralId}. Run clawsquads up before spawning.`;
  }
}

/**
 * Writes each backing agent's policy: `tools.profile: "full"` so the global profile cannot hide a
 * listed tool, `tools.swarm: false` so dedicated worker backings cannot start swarms, the exact
 * `tools.allow` (and `tools.deny` when declared), and a closed delegation roster. When
 * `options.sandbox.enabled` is true, also applies the squad's sandbox policy (omitting
 * Docker keys on OpenShell) and mirrors `allow`/`deny` into `tools.sandbox.tools`. Only an entry
 * `agents add` already created is written. Fully managed backings may also materialize a missing
 * model primary for direct sessions, retaining existing fallbacks and policy. Returns the ids written.
 */
export function applyBackingConfig(
  draft: { agents?: { entries?: Record<string, BackingConfigTarget | undefined> } },
  backings: EphemeralBacking[],
  options?: ApplyBackingConfigOptions,
): string[] {
  const written: string[] = [];
  const entries = draft.agents?.entries;
  if (!entries) return written;
  assertBackingMemoryScope(backings, draft, options?.sandbox);
  for (const backing of backings) {
    const target = entries[backing.agentId];
    if (!target) continue;
    const conflict = backingCollision(backing, target.workspace);
    if (conflict) throw new Error(conflict);
  }
  const defaultBackend = options?.hostDefaultBackend ?? hostDefaultBackend(draft);
  for (const backing of backings) {
    const target = entries[backing.agentId];
    if (!target) continue;
    written.push(backing.agentId);
    // A bare registration has only its owned workspace. After other configuration exists, a
    // policy-only call must not take on route write authority without the provisioning plan.
    const canInitializeRoute = options?.hostBoundary === "fully-managed" ||
      (options?.hostBoundary === undefined && Object.keys(target).every((key) => key === "workspace"));
    if (backing.avatar) {
      const identity = (target.identity ??= {});
      identity.avatar ??= BACKING_PORTRAIT_FILE;
    }
    // An attached host retains model authority. Fully managed backings may pin a missing primary
    // without replacing an operator-selected route or dropping effective fallbacks.
    const initialModel = backing.model ?? backing.allowedModels?.[0];
    if (canInitializeRoute && !backing.requiresExplicitApproval && exactLaneModel(initialModel) && !configuredModel(target.model)) {
      const fallbacks = hostModelFallbacks(draft, backing.agentId);
      if (!fallbacks) throw new Error(`Cannot verify the existing model fallbacks for ${backing.agentId}.`);
      const ownModel = recordOrEmpty(target.model);
      target.model = Object.keys(ownModel).length || fallbacks.length
        ? { ...ownModel, primary: initialModel, ...(fallbacks.length && ownModel.fallbacks === undefined ? { fallbacks } : {}) }
        : initialModel;
    }
    configureBackingMemory(target, backing, draft);
    Object.assign(target, backingPermissions(target, backing, options?.sandbox, defaultBackend));
  }
  return written;
}
