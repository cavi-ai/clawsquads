// Per-member squad config patch: the shared mount, delegation, and the squad-tool grant.
//
// A Template's sandbox block has no bind surface, so the squad writes its own wiring here for every
// member, and `apply`/`remove` keep it current.
//
// Every standing member gets the agent-level `tools.alsoAllow`: Workboard's worker tools are optional
// plugin tools, so without it a dispatched member can run a card but never finish it. A member that
// runs sandboxed (squad-sandboxed, or sandboxed by the host for a host member) also gets the sandbox
// layer's `tools.sandbox.tools.alsoAllow`, even when the squad has no shared mount.
//
// A member this plugin creates in a sandboxed squad gets `mode: "all"`, `scope: "session"`,
// `workspaceAccess: "rw"`, plus Docker binds, or on OpenShell `backend: "openshell"` and no docker key
// (OpenShell refuses binds). A host member's sandbox is the host's: the squad bind is only appended to
// its own binds, and its mode, backend, image and network are never written.
import { applyAttachedToolPolicy, mergeStrings, undoAttachedToolPolicy, type AttachedPolicyChange } from "./member-tool-policy.js";
import { BIND_ALLOWLIST_KEY } from "../host/host-config-schema.js";
import { configuredModel, setAgentPrimary } from "../host/catalog/model-catalog.js";
import { effortToThinking, type ThinkingLevel } from "../manifest/squad-manifest.js";
import { backingIdsForMember } from "../profiles/ephemeral/ephemeral-backing.js";
import { allowsSpawnCollectors, expandAllowlistWithMcp } from "../profiles/ephemeral/ephemeral-profile.js";
import type { SquadConfiguredAction } from "./lifecycle/squad-plan.js";
import { COORDINATOR_DASHBOARD_TOOLS, COORDINATOR_GRANTED_TOOLS, MEMBER_GRANTED_TOOLS, MEMORY_HOST_TOOLS, SWARM_COLLECTOR_TOOLS } from "./squad-tools.js";

/** First occurrence wins, so the member's own order leads and the squad grant follows. */
function dedupe(list: readonly string[]): string[] {
  return [...new Set(list)];
}

/** The agent-level and sandbox-level tool blocks for one member, in whichever shape its loadout needs. */
function memberTools(action: SquadConfiguredAction, grant: readonly string[], sandboxed: boolean): SquadMemberConfigEntry["tools"] {
  const allow = action.tools?.allow;
  const deny = action.tools?.deny?.length ? [...action.tools.deny] : undefined;
  const collector = allowsSpawnCollectors(allow, deny) ? SWARM_COLLECTOR_TOOLS : [];
  if (!allow) {
    return {
      alsoAllow: [...grant],
      ...(deny ? { deny } : {}),
      ...(sandboxed ? { sandbox: { tools: { alsoAllow: [...grant, ...MEMORY_HOST_TOOLS, ...collector], ...(deny ? { deny: [...deny] } : {}) } } } : {}),
    };
  }
  const expanded = expandAllowlistWithMcp(allow, action.tools?.deny);
  const fullDeny = deny ?? [];
  return {
    profile: "full",
    allow: dedupe([...expanded, ...grant, ...collector]),
    deny: fullDeny,
    ...(sandboxed ? { sandbox: { tools: { allow: dedupe([...expanded, ...grant, ...MEMORY_HOST_TOOLS, ...collector]), deny: [...fullDeny] } } } : {}),
  };
}

/**
 * Lobster grant matrix: the coordinator gets it unless the manifest sets
 * `lobster: false`; a specialist gets it only when the manifest sets `lobster: true`.
 */
export function lobsterGranted(member: { tier: "coordinator" | "specialist"; lobster?: boolean }): boolean {
  return member.tier === "coordinator" ? member.lobster !== false : member.lobster === true;
}

export function memberToolGrants(member: { tier: "coordinator" | "specialist"; lobster?: boolean }): string[] {
  return [
    ...MEMBER_GRANTED_TOOLS,
    ...(lobsterGranted(member) ? COORDINATOR_GRANTED_TOOLS : []),
    ...(member.tier === "coordinator" ? COORDINATOR_DASHBOARD_TOOLS : []),
  ];
}

/**
 * Who a member may spawn. An empty allowlist is not the same as leaving the field out: unset
 * resolves to self-spawn only and otherwise falls back to the host's
 * `agents.defaults.subagents.allowAgents` (upstream `agents/subagents/spawn/subagent-target-policy.ts`
 * and `agents/spawn-plan.ts`), so on a host carrying a fleet-wide default every specialist would inherit
 * delegation rights the squad never granted. `[]` is the squad's own closed roster, and it is what
 * upstream's own `agents team create` writes for a specialist.
 */
export type SquadMemberSubagents = {
  allowAgents: string[];
  delegationMode?: "prefer";
  delegateToolsTo?: string[];
  delegateToolsWithoutOwnAllowlist?: boolean;
};

// A new template arrives with its own primary. Keep this write instruction out of host JSON.
const initialTemplateModel = Symbol("initialTemplateModel");

export type SquadMemberConfigEntry = {
  [initialTemplateModel]?: boolean;
  model?: string;
  thinkingDefault?: ThinkingLevel;
  /**
   * Present only for a member this plugin provisioned. A host-source member's subagent policy is
   * the host's, the same boundary its sandbox setting sits behind, so it is reported by the
   * `coordinator-undelegated` method rule instead of written here.
   */
  subagents?: SquadMemberSubagents;
  /** An explicit opt-out sets mode alone on a managed member. */
  sandbox?: {
    /** Members this plugin creates: the session sandbox the squad requires. */
    mode?: "all" | "off";
    scope?: "session";
    workspaceAccess?: "rw";
    /** Set only when the manifest names a backend; absent follows the gateway's own. */
    backend?: "docker" | "openshell";
    docker?: {
      binds: string[];
      allowedBindSources: string[];
      image?: string;
      network?: string;
    };
  };
  /**
   * Open member: additive `alsoAllow` at the agent level (and the sandbox layer when sandboxed).
   * Narrow member (its manifest entry has `tools.allow`): `profile: "full"` with `allow`/`deny`
   * instead, since the host refuses `allow` and `alsoAllow` together in one scope; the sandbox layer
   * follows the same rule in its own scope.
   */
  tools: {
    alsoAllow?: string[];
    profile?: "full";
    allow?: string[];
    deny?: string[];
    sandbox?: {
      tools: {
        alsoAllow?: string[];
        allow?: string[];
        deny?: string[];
      };
    };
  };
  /**
   * Present only when the caller passes `sharedDir`: adds the squad's shared directory to the
   * member's own `memory_search` index, so a file any member writes into the shared workspace is
   * findable there too. The host resolves this path itself (an absolute path), so it holds for a
   * sandboxed member the same as an unsandboxed one (packages/memory-host-sdk/src/host/internal.ts:113-127).
   */
  memory?: {
    search: {
      extraPaths: string[];
    };
  };
};

export type SquadMemberConfigPatch = {
  agents: {
    entries: Record<string, SquadMemberConfigEntry>;
  };
};

export type BuildMemberConfigPatchOptions = {
  hasModel?: (agentId: string) => boolean;
  /** Whether the agent was registered before provisioning. */
  hasAgent?: (agentId: string) => boolean;
  /** Explicit setup choice for managed members. Adopted agents retain the host mode. */
  sandboxEnabled?: boolean;
  /**
   * Whether the host itself already sandboxes this agent (`agents.entries.<id>.sandbox.mode !==
   * "off"`). Only consulted for an attach action: this plugin does not own that agent's sandbox
   * setting, so absent a positive answer an attach action never gets a sandbox block. Ignored for
   * members this plugin creates, whose sandbox comes from the squad's own manifest instead.
   */
  hostSandboxed?: (agentId: string) => boolean;
  /** The host's effective sandbox backend for an agent (its own, else the defaults'); undefined when neither is set. */
  hostBackend?: (agentId: string) => string | undefined;
  /** The squad's shared directory. Given, every standing member's entry indexes it for memory_search. */
  sharedDir?: string;
  backings?: readonly { agentId: string; owner?: string; domain?: string }[];
  /** Managed members' runtime lane grants, inherited by verified child sessions. */
  runtimeLaneTools?: (agentId: string) => readonly string[];
  /** True when a member has callable ephemeral lanes (triggers `delegationMode: "prefer"`). */
  hasCallableLanes?: (agentId: string) => boolean;
  /** True when a lane must name its own agent to override the host's Swarm default. */
  allowSelfCollectorTarget?: (agentId: string) => boolean;
  /** Authorized cross-squad shared service member ids the consumer coordinator may spawn. */
  sharedMemberIds?: readonly string[];
};

/**
 * The delegation allowlist for one member this plugin creates. The coordinator gets every other standing member —
 * host-attached ones and authorized shared service refs included, since a target only has to name an agent in the host roster —
 * plus the native delegation preference. Specialists get only their named delegates.
 * Each managed member also gets the backing agents of profiles it may spawn.
 */
function memberSubagents(
  action: Exclude<SquadConfiguredAction, { kind: "attach" }>,
  actions: SquadConfiguredAction[],
  options: BuildMemberConfigPatchOptions,
): SquadMemberSubagents {
  const { backings = [], hasCallableLanes, sharedMemberIds, allowSelfCollectorTarget } = options;
  const backing = backingIdsForMember(backings, action);
  // Sorted, not in action order: `plan` walks the roster while `apply` groups created members before
  // attaches, so an unsorted list would make the previewed patch differ from the written one for a
  // squad that declares a host member before a provisioned one.
  const localOthers = actions
    .filter((other) => other.agentId !== action.agentId &&
      (action.tier === "coordinator" || (other.tier === "specialist" && action.delegates?.includes(other.agentId))))
    .map((other) => other.agentId);
  const shared = action.tier === "coordinator" && sharedMemberIds?.length
    ? sharedMemberIds.filter((id) => id !== action.agentId)
    : [];
  const others = dedupe([...localOthers, ...shared]).sort();
  const prefer = others.length > 0 || backing.length > 0 || hasCallableLanes?.(action.agentId) === true;
  return {
    allowAgents: [...others, ...backing, ...(allowSelfCollectorTarget?.(action.agentId) ? [action.agentId] : [])],
    ...(prefer ? { delegationMode: "prefer" as const } : {}),
    ...(backing.length > 0 ? { delegateToolsTo: [...backing], delegateToolsWithoutOwnAllowlist: true } : {}),
  };
}

/**
 * Builds the per-member patch: the tool grant for every standing member, the delegation allowlist
 * for every member this plugin provisions, plus the shared mount and the sandbox-layer grant for
 * members whose squad sandboxes them.
 */
export function buildMemberConfigPatch(
  actions: SquadConfiguredAction[],
  options: BuildMemberConfigPatchOptions = {},
): SquadMemberConfigPatch {
  const entries: Record<string, SquadMemberConfigEntry> = {};
  const memory = options.sharedDir
    ? { memory: { search: { extraPaths: [options.sharedDir] } } }
    : {};
  for (const action of actions) {
    const grant = memberToolGrants(action);
    const delegation =
      action.kind !== "attach"
        ? { subagents: memberSubagents(action, actions, options) }
        : {};
    const sandboxed =
      action.kind !== "attach" ? Boolean(action.sharedMountConfig) : options.hostSandboxed?.(action.agentId) === true;
    const hostBackend = options.hostBackend?.(action.agentId);
    const mount = action.sharedMountConfig;
    const laneTools = action.kind !== "attach" && action.tools?.allow?.length
      ? options.runtimeLaneTools?.(action.agentId) ?? []
      : [];
    const tools = memberTools(action, [...grant, ...laneTools], sandboxed);
    const common = {
      ...delegation,
      ...memory,
      tools,
      ...(action.kind !== "attach" && action.model && !options.hasModel?.(action.agentId)
        ? { model: action.model, ...(action.kind === "template" && !options.hasAgent?.(action.agentId) ? { [initialTemplateModel]: true } : {}) }
        : {}),
      ...(action.effort ? { thinkingDefault: effortToThinking(action.effort) } : {}),
    };
    if (!sandboxed || !mount) {
      entries[action.agentId] = options.sandboxEnabled === false && action.kind !== "attach"
        ? { ...common, sandbox: { mode: "off" } }
        : common;
      continue;
    }
    if (action.kind !== "attach") {
      const backend = mount.backend ?? hostBackend ?? "docker";
      const session = { mode: "all" as const, scope: "session" as const, workspaceAccess: "rw" as const };
      entries[action.agentId] = {
        ...common,
        sandbox:
          backend === "openshell"
            ? { ...session, ...(mount.backend ? { backend: mount.backend } : {}) }
            : {
                ...session,
                ...(mount.backend ? { backend: mount.backend } : {}),
                docker: {
                  binds: mount.binds,
                  allowedBindSources: mount.allowedBindSources,
                  ...(mount.image ? { image: mount.image } : {}),
                  ...(mount.network ? { network: mount.network } : {}),
                },
              },
      };
      continue;
    }
    entries[action.agentId] =
      (hostBackend ?? "docker") !== "docker" || mount.binds.length === 0
        ? common
        : {
            ...common,
            sandbox: { docker: { binds: mount.binds, allowedBindSources: mount.allowedBindSources } },
          };
  }
  return { agents: { entries } };
}

export function formatMemberConfigPatch(patch: SquadMemberConfigPatch): string {
  return JSON.stringify(patch, null, 2);
}

/** True when there is no standing member to configure, so callers can skip the section entirely. */
export function isEmptyMemberConfigPatch(patch: SquadMemberConfigPatch): boolean {
  return Object.keys(patch.agents.entries).length === 0;
}

/**
 * Surfaced wherever the shared-mount patch is shown or applied on a host whose strict docker schema
 * has no bind allowlist: there the allowlist is reported, never written, and a
 * sandboxed member cannot be dispatched with the shared mount attached.
 */
export const BIND_ALLOWLIST_PENDING_NOTE =
  "this host's config schema has no agents.entries.<id>.sandbox.docker.allowedBindSources; binds are written, the bind allowlist is not.";

/** True when a member carries a bind allowlist, which only a host listing the field can store. */
export function patchHasPendingBindAllowlist(patch: SquadMemberConfigPatch): boolean {
  return Object.values(patch.agents.entries).some(
    (entry) => (entry.sandbox?.docker?.allowedBindSources.length ?? 0) > 0,
  );
}

/**
 * The member and plugin config used for squad provisioning. Index signatures keep unrelated host
 * settings opaque. The attachment record lives in the same config mutation as its tool grants.
 */
export type ConfigAgentEntry = {
  model?: unknown;
  subagents?: Record<string, unknown>;
  sandbox?: { docker?: Record<string, unknown>; [key: string]: unknown };
  tools?: {
    alsoAllow?: unknown;
    profile?: unknown;
    allow?: unknown;
    deny?: unknown;
    sandbox?: { tools?: Record<string, unknown> };
    [key: string]: unknown;
  };
  memory?: {
    search?: { extraPaths?: unknown; [key: string]: unknown };
    [key: string]: unknown;
  };
  [key: string]: unknown;
};

type ConfigPluginEntry = {
  config?: Record<string, unknown>;
  [key: string]: unknown;
};

export type HostConfigDraft = {
  tools?: ConfigAgentEntry["tools"];
  agents?: {
    entries?: Record<string, ConfigAgentEntry | undefined>;
  };
  plugins?: {
    entries?: Record<string, ConfigPluginEntry | undefined>;
  };
};

// The docker keys every host config accepts. The bind allowlist (`allowedBindSources`) is written
// only when the host's schema lists it — see host-config-schema — and is removed
// alongside these.
const OWNED_DOCKER_KEYS = ["binds", "image", "network"] as const;
const REMOVED_DOCKER_KEYS = [...OWNED_DOCKER_KEYS, BIND_ALLOWLIST_KEY] as const;

type ConfigTools = NonNullable<ConfigAgentEntry["tools"]>;
type AttachedToolChange = { agent?: AttachedPolicyChange; sandbox?: AttachedPolicyChange };
function attachedToolChanges(draft: HostConfigDraft): Record<string, AttachedToolChange> {
  return (draft.plugins?.entries?.clawsquads?.config?.attachedToolChanges ?? {}) as Record<string, AttachedToolChange>;
}

function recordAttachedToolChange(draft: HostConfigDraft, id: string, change: AttachedToolChange): void {
  const previous = attachedToolChanges(draft);
  if (!change.agent && !change.sandbox && !Object.hasOwn(previous, id)) return;
  const plugins = (draft.plugins ??= {});
  const entries = (plugins.entries ??= {});
  const config = ((entries.clawsquads ??= {}).config ??= {});
  const changes = {
    ...previous,
    [id]: {
      ...(change.agent ? { agent: change.agent } : {}),
      ...(change.sandbox ? { sandbox: change.sandbox } : {}),
    },
  };
  if (!change.agent && !change.sandbox) delete changes[id];
  if (Object.keys(changes).length) config.attachedToolChanges = changes;
  else delete config.attachedToolChanges;
}

/** The narrow shape this plugin writes: `profile: "full"` with an `allow` list. */
function isNarrowTools(tools: ConfigTools): boolean {
  return tools.profile === "full" && Array.isArray(tools.allow);
}

/** Drops whichever tool shape an earlier apply wrote, so switching a member between shapes leaves one. */
function clearOwnedToolsShape(tools: ConfigTools): void {
  const narrow = isNarrowTools(tools);
  delete tools.alsoAllow;
  if (narrow) {
    delete tools.profile;
    delete tools.allow;
    delete tools.deny;
  }
  const policy = tools.sandbox?.tools;
  if (policy) {
    delete policy.alsoAllow;
    if (narrow) {
      delete policy.allow;
      delete policy.deny;
    }
  }
}

const ENV_REF_RE = /\$\{[^}]+\}/;

function containsEnvRef(value: unknown): boolean {
  if (typeof value === "string") return ENV_REF_RE.test(value);
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const p = (value as { path?: unknown }).path;
    return typeof p === "string" && ENV_REF_RE.test(p);
  }
  return false;
}

export function extraPathMatches(item: unknown, targetPath: string): boolean {
  if (item === targetPath) return true;
  if (item && typeof item === "object" && !Array.isArray(item)) {
    return (item as { path?: unknown }).path === targetPath;
  }
  return false;
}

export type ApplyMemberConfigPatchOptions = {
  /** Members that are host agents this plugin attached: their sandbox settings are merged into, never replaced. */
  attachedIds?: ReadonlySet<string>;
  /** Also write `allowedBindSources`; pass true only when the host schema accepts it. Default false. */
  writeBindAllowlist?: boolean;
};

/**
 * Merges the patch into a host config draft: each member's agent entry gains the agent-level tool
 * grant, a provisioned member's also its delegation allowlist, and a sandboxed member's also the
 * squad's docker binds and the sandbox-layer grant.
 * Idempotent — re-applying sets the same values — and it only writes the owned fields, so an agent
 * entry the host populated (and any operator-authored `allow`/`deny` at either layer) keeps
 * everything else.
 */
export function applyMemberConfigPatch(
  draft: HostConfigDraft,
  patch: SquadMemberConfigPatch,
  options: ApplyMemberConfigPatchOptions = {},
): void {
  const writtenDockerKeys: readonly string[] = options.writeBindAllowlist
    ? REMOVED_DOCKER_KEYS
    : OWNED_DOCKER_KEYS;
  const agents = (draft.agents ??= {});
  const entries = (agents.entries ??= {});
  for (const [id, entry] of Object.entries(patch.agents.entries)) {
    const target = (entries[id] ??= {});
    // A primary may have changed between preview and the locked write.
    if (entry.model !== undefined && (entry[initialTemplateModel] || !configuredModel(target.model))) {
      setAgentPrimary(target, entry.model);
    }
    if (entry.thinkingDefault !== undefined) target.thinkingDefault = entry.thinkingDefault;
    const attached = Boolean(options.attachedIds?.has(id));
    const tools = (target.tools ??= {});
    const changes = attachedToolChanges(draft);
    const previous = Object.hasOwn(changes, id) ? changes[id] : undefined;
    const change: AttachedToolChange = {};
    if (attached) {
      change.agent = applyAttachedToolPolicy("agent", tools, entry.tools, previous?.agent, { deny: draft.tools?.deny });
    } else {
      undoAttachedToolPolicy(tools, previous?.agent, { deny: draft.tools?.deny });
      clearOwnedToolsShape(tools);
      if (entry.tools.alsoAllow) tools.alsoAllow = [...entry.tools.alsoAllow];
      if (entry.tools.allow) {
        tools.profile = "full";
        tools.allow = [...entry.tools.allow];
        tools.deny = [...(entry.tools.deny ?? [])];
      } else if (entry.tools.deny?.length) {
        change.agent = applyAttachedToolPolicy("agent", tools, { deny: entry.tools.deny }, undefined, { deny: draft.tools?.deny });
      }
    }
    if (entry.subagents) {
      const subagents = (target.subagents ??= {});
      subagents.allowAgents = [...entry.subagents.allowAgents];
      if (entry.subagents.delegationMode) {
        subagents.delegationMode = entry.subagents.delegationMode;
      } else {
        delete subagents.delegationMode;
      }
      if (entry.subagents.delegateToolsTo?.length) {
        subagents.delegateToolsTo = [...entry.subagents.delegateToolsTo];
        subagents.delegateToolsWithoutOwnAllowlist = true;
      } else {
        delete subagents.delegateToolsTo;
        delete subagents.delegateToolsWithoutOwnAllowlist;
      }
    }
    if (entry.sandbox && options.attachedIds?.has(id)) {
      if (entry.sandbox.docker) {
        const sandbox = (target.sandbox ??= {});
        const docker = (sandbox.docker ??= {});
        docker.binds = mergeStrings(docker.binds, entry.sandbox.docker.binds);
        if (options.writeBindAllowlist) {
          docker[BIND_ALLOWLIST_KEY] = mergeStrings(docker[BIND_ALLOWLIST_KEY], entry.sandbox.docker.allowedBindSources);
        }
      }
    } else if (entry.sandbox) {
      const sandbox = (target.sandbox ??= {});
      for (const key of ["mode", "scope", "workspaceAccess"] as const) {
        if (entry.sandbox[key] !== undefined) sandbox[key] = entry.sandbox[key];
      }
      if (entry.sandbox.backend) {
        sandbox.backend = entry.sandbox.backend;
      } else {
        delete sandbox.backend;
      }
      if (entry.sandbox.docker) {
        const docker = (sandbox.docker ??= {});
        const source = entry.sandbox.docker as Record<string, unknown>;
        for (const key of writtenDockerKeys) {
          if (source[key] !== undefined) {
            docker[key] = source[key];
          } else {
            delete docker[key];
          }
        }
      } else if (sandbox.docker) {
        for (const key of REMOVED_DOCKER_KEYS) delete sandbox.docker[key];
        if (Object.keys(sandbox.docker).length === 0) delete sandbox.docker;
      }
    }
    if (entry.tools.sandbox || previous?.sandbox) {
      const sandboxTools = (tools.sandbox ??= {});
      const policy = (sandboxTools.tools ??= {});
      const layer = entry.tools.sandbox?.tools ?? {};
      if (attached) {
        change.sandbox = applyAttachedToolPolicy("sandbox", policy, layer, previous?.sandbox, draft.tools?.sandbox?.tools);
        if (!Object.keys(policy).length) delete sandboxTools.tools;
        if (!Object.keys(sandboxTools).length) delete tools.sandbox;
      } else {
        undoAttachedToolPolicy(policy, previous?.sandbox, draft.tools?.sandbox?.tools);
        if (layer.alsoAllow) policy.alsoAllow = [...layer.alsoAllow];
        if (layer.allow) {
          policy.allow = [...layer.allow];
          policy.deny = [...(layer.deny ?? [])];
        } else if (layer.deny?.length) {
          change.sandbox = applyAttachedToolPolicy("sandbox", policy, { deny: layer.deny }, undefined, draft.tools?.sandbox?.tools);
        }
        if (!Object.keys(policy).length) delete sandboxTools.tools;
        if (!Object.keys(sandboxTools).length) delete tools.sandbox;
      }
    }
    recordAttachedToolChange(draft, id, change);
    if (entry.memory) {
      const memory = (target.memory ??= {});
      const search = (memory.search ??= {});
      const existingRaw = Array.isArray(search.extraPaths) ? search.extraPaths : [];
      if (attached && existingRaw.some(containsEnvRef)) {
        // Leave env-ref extraPaths untouched so OpenClaw's config writer accepts the mutation.
      } else {
        const toAppend = entry.memory.search.extraPaths.filter(
          (candidate) => !existingRaw.some((item) => extraPathMatches(item, candidate)),
        );
        if (toAppend.length > 0) {
          search.extraPaths = [...existingRaw, ...toAppend];
        } else if (!Array.isArray(search.extraPaths)) {
          search.extraPaths = [];
        }
      }
    }
  }
}

/**
 * Removes exactly what {@link applyMemberConfigPatch} wrote for the named members: the delegation
 * allowlist, the squad's own bind (and, when it was the only bind, the image, network and allowlist
 * that came with it), and the tool grant at both layers. Empty containers are
 * pruned, an operator's own `subagents` keys and `allow`/`deny` at either layer survive, and the
 * agent roster entry itself (with an agent member's sandbox mode) is left in place: the host config
 * refuses to drop roster entries through a plain mutation.
 */
export function removeMemberConfigPatch(
  draft: HostConfigDraft,
  memberIds: string[],
  sharedDir?: string,
  attachedIds?: ReadonlySet<string>,
): void {
  const entries = draft.agents?.entries;
  if (!entries) {
    return;
  }
  for (const id of memberIds) {
    const attached = attachedIds?.has(id) === true;
    const target = entries[id];
    if (!target) {
      if (attached) recordAttachedToolChange(draft, id, {});
      continue;
    }
    const subagents = target.subagents;
    if (subagents && !attached) {
      delete subagents.allowAgents;
      delete subagents.delegationMode;
      delete subagents.delegateToolsTo;
      delete subagents.delegateToolsWithoutOwnAllowlist;
      if (Object.keys(subagents).length === 0) {
        delete target.subagents;
      }
    }
    const docker = target.sandbox?.docker;
    const squadBind = (bind: string) => sharedDir !== undefined && bind.split(":")[0] === sharedDir;
    const binds = Array.isArray(docker?.binds) ? docker.binds.filter((bind): bind is string => typeof bind === "string") : [];
    if (docker && binds.some(squadBind)) {
      const kept = binds.filter((bind) => !squadBind(bind));
      // Attaching only appends mounts. The host owns its image and network even if no mounts remain.
      if (attached || kept.length > 0) {
        if (kept.length) docker.binds = kept;
        else delete docker.binds;
        const allowlist = docker[BIND_ALLOWLIST_KEY];
        if (Array.isArray(allowlist) && allowlist.includes(sharedDir)) {
          const sources = allowlist.filter((source) => source !== sharedDir);
          if (sources.length) docker[BIND_ALLOWLIST_KEY] = sources;
          else delete docker[BIND_ALLOWLIST_KEY];
        }
      } else {
        for (const key of REMOVED_DOCKER_KEYS) {
          delete docker[key];
        }
      }
      if (Object.keys(docker).length === 0) {
        delete target.sandbox?.docker;
      }
      if (target.sandbox && Object.keys(target.sandbox).length === 0) {
        delete target.sandbox;
      }
    }
    if (sharedDir) {
      const extraPaths = target.memory?.search?.extraPaths;
      if (Array.isArray(extraPaths)) {
        const kept = extraPaths.filter((entry) => !extraPathMatches(entry, sharedDir));
        if (kept.length === extraPaths.length) {
          // Nothing here was ours to begin with; leave the operator's list exactly as it was.
        } else if (kept.length > 0) {
          target.memory!.search!.extraPaths = kept;
        } else {
          delete target.memory!.search!.extraPaths;
          if (Object.keys(target.memory!.search!).length === 0) {
            delete target.memory!.search;
          }
          if (target.memory && Object.keys(target.memory).length === 0) {
            delete target.memory;
          }
        }
      }
    }
    const tools = target.tools;
    const changes = attachedToolChanges(draft);
    const previous = Object.hasOwn(changes, id) ? changes[id] : undefined;
    if (attached) {
      if (tools) {
        undoAttachedToolPolicy(tools, previous?.agent, { deny: draft.tools?.deny });
        const sandboxPolicy = tools.sandbox?.tools;
        if (sandboxPolicy) {
          undoAttachedToolPolicy(sandboxPolicy, previous?.sandbox, draft.tools?.sandbox?.tools);
          if (!Object.keys(sandboxPolicy).length) delete tools.sandbox?.tools;
        }
        if (tools.sandbox && !Object.keys(tools.sandbox).length) delete tools.sandbox;
        if (!Object.keys(tools).length) delete target.tools;
      }
      recordAttachedToolChange(draft, id, {});
      continue;
    }
    if (previous) recordAttachedToolChange(draft, id, {});
    if (!tools) {
      continue;
    }
    undoAttachedToolPolicy(tools, previous?.agent, { deny: draft.tools?.deny });
    const narrow = isNarrowTools(tools);
    delete tools.alsoAllow;
    if (narrow) {
      delete tools.profile;
      delete tools.allow;
      delete tools.deny;
    }
    const policy = tools.sandbox?.tools;
    if (policy) {
      undoAttachedToolPolicy(policy, previous?.sandbox, draft.tools?.sandbox?.tools);
      delete policy.alsoAllow;
      if (narrow) {
        delete policy.allow;
        delete policy.deny;
      }
      if (Object.keys(policy).length === 0) {
        delete tools.sandbox?.tools;
      }
      if (tools.sandbox && Object.keys(tools.sandbox).length === 0) {
        delete tools.sandbox;
      }
    }
    if (Object.keys(tools).length === 0) {
      delete target.tools;
    }
  }
}
