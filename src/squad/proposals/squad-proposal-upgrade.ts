import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { configuredAgentModel } from "../../host/catalog/model-catalog.js";
import { agentEntry } from "../../host/host-sandbox.js";
import {
  listFirstClassMembers,
  listWorkflows,
  newSquadSandbox,
  type SquadManifest,
} from "../../manifest/squad-manifest.js";
import { SQUAD_VERSION_DEFAULT } from "../../manifest/squad-version.js";
import type { ProposalEphemeral, ProposalInstall, ProposalMember, ProposalSquad } from "./squad-proposals.js";

export type SquadProposalMode = "create" | "upgrade";

export type SquadProfileDiff = {
  id: string;
  name?: string;
  change: "added" | "updated" | "removed";
  beforeModel?: string;
  afterModel?: string;
  beforeToolCount?: number;
  afterToolCount?: number;
  beforeDenyCount?: number;
  afterDenyCount?: number;
  fields: string[];
};

export type SquadMemberDiff = {
  id: string;
  name?: string;
  change: "added" | "updated" | "removed";
  beforeModel?: string;
  afterModel?: string;
  retainedModel?: string;
  fields: string[];
};

export type SquadEntityDiff = {
  id: string;
  name?: string;
  change: "added" | "updated" | "removed";
};

export type SquadUpgradeDiff = {
  hasChanges: boolean;
  settingsChanged: string[];
  members: SquadMemberDiff[];
  profiles: SquadProfileDiff[];
  workflows: SquadEntityDiff[];
  unchangedCounts: {
    members: number;
    profiles: number;
    workflows: number;
  };
};

export function normalizeThemeName(theme: string): string {
  return theme.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || theme;
}

export function manifestMember(
  member: ProposalMember,
  theme: string | undefined,
  specialist: boolean,
): Record<string, unknown> {
  const identity = {
    ...(member.name ? { name: member.name } : {}),
    ...(member.emoji ? { emoji: member.emoji } : {}),
    ...(theme ? { theme } : {}),
  };
  const sourceField =
    member.source === "host"
      ? { source: "host" as const }
      : member.template
        ? { source: "template" as const, template: member.template }
        : {};
  return {
    id: member.id,
    role: member.role,
    ...(specialist && member.domain ? { domain: member.domain } : {}),
    ...(specialist && member.delegates ? { delegates: member.delegates } : {}),
    ...(member.model ? { model: member.model } : {}),
    ...sourceField,
    ...(Object.keys(identity).length ? { identity } : {}),
    ...(member.tools ? { tools: member.tools } : {}),
    ...(member.skills?.length ? { skills: member.skills } : {}),
    ...(member.persona ? { persona: member.persona } : {}),
    ...(member.effort ? { effort: member.effort } : {}),
    ...(member.voice ? { voice: member.voice } : {}),
    ...(member.openshellPolicy ? { openshellPolicy: member.openshellPolicy } : {}),
  };
}

export function manifestEphemeral(ephemeral: ProposalEphemeral): Record<string, unknown> {
  const identity = {
    ...(ephemeral.name ? { name: ephemeral.name } : {}),
    ...(ephemeral.emoji ? { emoji: ephemeral.emoji } : {}),
  };
  return {
    id: ephemeral.id,
    ...(ephemeral.role ? { role: ephemeral.role } : {}),
    purpose: ephemeral.purpose,
    ...(Object.keys(identity).length ? { identity } : {}),
    ...(ephemeral.owner ? { owner: ephemeral.owner } : {}),
    ...(ephemeral.memory ? { memory: ephemeral.memory } : {}),
    ...(ephemeral.model ? { model: ephemeral.model } : {}),
    ...(ephemeral.allowedModels?.length ? { allowedModels: [...ephemeral.allowedModels] } : {}),
    ...(ephemeral.thinking ? { thinking: ephemeral.thinking } : {}),
    ...(ephemeral.effort ? { effort: ephemeral.effort } : {}),
    ...(ephemeral.persona ? { persona: ephemeral.persona } : {}),
    ...(ephemeral.tools ? { tools: ephemeral.tools } : {}),
    ...(ephemeral.skills ? { skills: ephemeral.skills } : {}),
    ...(ephemeral.runTimeoutSeconds !== undefined ? { runTimeoutSeconds: ephemeral.runTimeoutSeconds } : {}),
    ...(ephemeral.openshellPolicy ? { openshellPolicy: ephemeral.openshellPolicy } : {}),
    ...(ephemeral.isolation ? { isolation: ephemeral.isolation } : {}),
  };
}

/** The manifest object the proposal would create, shaped like instantiatePreset's output. */
export function proposalManifestObject(squad: ProposalSquad, install: ProposalInstall): unknown {
  return {
    schemaVersion: 1,
    version: squad.version ?? SQUAD_VERSION_DEFAULT,
    id: squad.id,
    name: squad.name,
    ...(squad.modelRouting ? { modelRouting: squad.modelRouting } : {}),
    sharedDir: path.resolve(install.sharedDir),
    privateRoot: path.resolve(install.privateRoot),
    sharedMount: "/squad",
    coordinator: manifestMember(squad.coordinator, squad.theme, false),
    specialists: squad.specialists.map((member) => manifestMember(member, squad.theme, true)),
    ephemerals: (squad.ephemerals ?? []).map(manifestEphemeral),
    ...(squad.theme ? { ui: { namingTheme: normalizeThemeName(squad.theme) } } : {}),
    ...(squad.workflows?.length ? { workflows: squad.workflows } : {}),
    ...(squad.projects?.length ? { projects: squad.projects } : {}),
    sandbox: newSquadSandbox(squad.sandbox),
  };
}

function mergeUpgradeMember(
  member: ProposalMember,
  theme: string | undefined,
  specialist: boolean,
  currentMember: SquadManifest["coordinator"] | SquadManifest["specialists"][number] | undefined,
): Record<string, unknown> {
  const base = manifestMember(member, theme, specialist);
  if (!currentMember) return base;
  const baseIdentity = (base.identity as Record<string, unknown> | undefined) ?? {};
  const preservedAvatar = currentMember.identity?.avatar;
  const preservedTheme = theme === undefined ? currentMember.identity?.theme : undefined;
  const mergedIdentity =
    preservedAvatar !== undefined || preservedTheme !== undefined
      ? {
          ...baseIdentity,
          ...(preservedAvatar !== undefined ? { avatar: preservedAvatar } : {}),
          ...(preservedTheme !== undefined ? { theme: preservedTheme } : {}),
        }
      : base.identity;
  return {
    ...(currentMember.extraSharedRoots?.length ? { extraSharedRoots: currentMember.extraSharedRoots } : {}),
    ...(currentMember.lobster !== undefined ? { lobster: currentMember.lobster } : {}),
    ...(currentMember.budget ? { budget: currentMember.budget } : {}),
    ...(currentMember.runtime ? { runtime: currentMember.runtime } : {}),
    ...(currentMember.sharedWith?.length ? { sharedWith: currentMember.sharedWith } : {}),
    ...base,
    ...(mergedIdentity && Object.keys(mergedIdentity as Record<string, unknown>).length ? { identity: mergedIdentity } : {}),
  };
}

function mergeUpgradeEphemeral(
  ephemeral: ProposalEphemeral,
  currentEphemeral: SquadManifest["ephemerals"][number] | undefined,
): Record<string, unknown> {
  const base = manifestEphemeral(ephemeral);
  if (!currentEphemeral) return base;
  const baseIdentity = (base.identity as Record<string, unknown> | undefined) ?? {};
  const preservedAvatar = currentEphemeral.identity?.avatar;
  const mergedIdentity = preservedAvatar !== undefined ? { ...baseIdentity, avatar: preservedAvatar } : base.identity;
  return {
    ...(currentEphemeral.domain ? { domain: currentEphemeral.domain } : {}),
    ...(currentEphemeral.sharedRoots?.length ? { sharedRoots: currentEphemeral.sharedRoots } : {}),
    ...(currentEphemeral.runtime ? { runtime: currentEphemeral.runtime } : {}),
    ...base,
    ...(mergedIdentity && Object.keys(mergedIdentity as Record<string, unknown>).length ? { identity: mergedIdentity } : {}),
  };
}

function mergeUpgradeSandbox(
  currentSandbox: SquadManifest["sandbox"],
  requested: NonNullable<ProposalSquad["sandbox"]>,
): SquadManifest["sandbox"] {
  const next = newSquadSandbox(requested);
  if (!next.enabled) return next;
  if (next.backend === "docker") {
    return {
      ...(currentSandbox.image ? { image: currentSandbox.image } : {}),
      ...(currentSandbox.network ? { network: currentSandbox.network } : {}),
      ...next,
    };
  }
  if (next.backend === "openshell") {
    return {
      ...(currentSandbox.openshellPolicy ? { openshellPolicy: currentSandbox.openshellPolicy } : {}),
      ...next,
    };
  }
  return { ...currentSandbox, ...next };
}

/** Builds a merged manifest object for upgrading an existing squad while preserving manifest-only fields. */
export function upgradeManifestObject(current: SquadManifest, squad: ProposalSquad): Record<string, unknown> {
  const currentMembers = new Map<string, SquadManifest["coordinator"] | SquadManifest["specialists"][number]>([
    [current.coordinator.id, current.coordinator],
    ...current.specialists.map((member) => [member.id, member] as const),
  ]);
  const currentEphemerals = new Map(current.ephemerals.map((entry) => [entry.id, entry] as const));
  const modelRouting = squad.modelRouting ?? current.modelRouting;
  const ui = squad.theme
    ? { ...(current.ui ?? {}), namingTheme: normalizeThemeName(squad.theme) }
    : current.ui;
  const sandbox = squad.sandbox !== undefined ? mergeUpgradeSandbox(current.sandbox, squad.sandbox) : current.sandbox;
  const projects = squad.projects !== undefined ? squad.projects : current.projects;
  const workflows = squad.workflows !== undefined ? squad.workflows : current.workflows;
  const ephemerals =
    squad.ephemerals === undefined
      ? current.ephemerals
      : squad.ephemerals.map((entry) => mergeUpgradeEphemeral(entry, currentEphemerals.get(entry.id)));

  return {
    schemaVersion: current.schemaVersion,
    version: squad.version ?? current.version,
    id: current.id,
    name: squad.name,
    ...(modelRouting !== undefined ? { modelRouting } : {}),
    sharedDir: current.sharedDir,
    privateRoot: current.privateRoot,
    sharedMount: current.sharedMount,
    ...(current.workflowsDir !== undefined ? { workflowsDir: current.workflowsDir } : {}),
    ...(current.workflowEngine !== undefined ? { workflowEngine: current.workflowEngine } : {}),
    ...(current.sharedMembers !== undefined ? { sharedMembers: current.sharedMembers } : {}),
    ...(current.memory !== undefined ? { memory: current.memory } : {}),
    ...(current.board !== undefined ? { board: current.board } : {}),
    ...(current.budget !== undefined ? { budget: current.budget } : {}),
    ...(current.audit !== undefined ? { audit: current.audit } : {}),
    coordinator: mergeUpgradeMember(squad.coordinator, squad.theme, false, currentMembers.get(squad.coordinator.id)),
    specialists: squad.specialists.map((member) =>
      mergeUpgradeMember(member, squad.theme, true, currentMembers.get(member.id)),
    ),
    ephemerals,
    ...(ui !== undefined ? { ui } : {}),
    ...(workflows !== undefined ? { workflows } : {}),
    ...(projects !== undefined ? { projects } : {}),
    sandbox,
  };
}

function changedObjectFields(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  ignored: ReadonlySet<string>,
): string[] {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((key) => !ignored.has(key));
  return keys.filter((key) => !isDeepStrictEqual(before[key], after[key]));
}

const toolAllowCount = (tools?: { allow?: readonly string[] }): number | undefined =>
  tools?.allow ? tools.allow.length : undefined;

const toolDenyCount = (tools?: { deny?: readonly string[] }): number | undefined =>
  tools?.deny?.length ? tools.deny.length : undefined;

export function computeSquadUpgradeDiff(current: SquadManifest, next: SquadManifest, hostConfig?: unknown): SquadUpgradeDiff {
  const settingsChanged: string[] = [];
  if (current.name !== next.name) settingsChanged.push("name");
  if (current.version !== next.version) settingsChanged.push("version");
  if (current.modelRouting !== next.modelRouting) settingsChanged.push("modelRouting");
  if (!isDeepStrictEqual(current.ui, next.ui)) settingsChanged.push("ui");
  if (!isDeepStrictEqual(current.sandbox, next.sandbox)) settingsChanged.push("sandbox");
  if (!isDeepStrictEqual(current.projects ?? [], next.projects ?? [])) settingsChanged.push("projects");

  const ignoredMemberKeys = new Set(["id", "tier"]);
  const beforeMembers = new Map(listFirstClassMembers(current).map((member) => [member.id, member] as const));
  const afterMembers = new Map(listFirstClassMembers(next).map((member) => [member.id, member] as const));
  const members: SquadMemberDiff[] = [];
  let unchangedMembers = 0;
  for (const [id, after] of afterMembers) {
    const before = beforeMembers.get(id);
    if (!before) {
      members.push({
        id,
        ...(after.identity?.name ? { name: after.identity.name } : {}),
        change: "added",
        ...(after.model ? { afterModel: after.model } : {}),
        fields: [],
      });
      continue;
    }
    const fields = changedObjectFields(before, after, ignoredMemberKeys);
    if (!fields.length) {
      unchangedMembers += 1;
      continue;
    }
    const name = after.identity?.name ?? before.identity?.name;
    const hostModel = fields.includes("model") && next.modelRouting !== "local-only" && agentEntry(hostConfig, id)
      ? configuredAgentModel(hostConfig, id)
      : undefined;
    members.push({
      id,
      ...(name ? { name } : {}),
      change: "updated",
      ...(before.model ? { beforeModel: before.model } : {}),
      ...(after.model ? { afterModel: after.model } : {}),
      ...(hostModel && hostModel !== after.model ? { retainedModel: hostModel } : {}),
      fields,
    });
  }
  for (const [id, before] of beforeMembers) {
    if (afterMembers.has(id)) continue;
    members.push({
      id,
      ...(before.identity?.name ? { name: before.identity.name } : {}),
      change: "removed",
      ...(before.model ? { beforeModel: before.model } : {}),
      fields: [],
    });
  }

  const ignoredProfileKeys = new Set(["id"]);
  const beforeProfiles = new Map(current.ephemerals.map((entry) => [entry.id, entry] as const));
  const afterProfiles = new Map(next.ephemerals.map((entry) => [entry.id, entry] as const));
  const profiles: SquadProfileDiff[] = [];
  let unchangedProfiles = 0;
  for (const [id, after] of afterProfiles) {
    const before = beforeProfiles.get(id);
    const afterToolCount = toolAllowCount(after.tools);
    const afterDenyCount = toolDenyCount(after.tools);
    if (!before) {
      profiles.push({
        id,
        ...(after.identity?.name ? { name: after.identity.name } : {}),
        change: "added",
        ...(after.model ? { afterModel: after.model } : {}),
        ...(afterToolCount !== undefined ? { afterToolCount } : {}),
        ...(afterDenyCount !== undefined ? { afterDenyCount } : {}),
        fields: [],
      });
      continue;
    }
    const fields = changedObjectFields(before, after, ignoredProfileKeys);
    if (!fields.length) {
      unchangedProfiles += 1;
      continue;
    }
    const name = after.identity?.name ?? before.identity?.name;
    const beforeToolCount = toolAllowCount(before.tools);
    const beforeDenyCount = toolDenyCount(before.tools);
    profiles.push({
      id,
      ...(name ? { name } : {}),
      change: "updated",
      ...(before.model ? { beforeModel: before.model } : {}),
      ...(after.model ? { afterModel: after.model } : {}),
      ...(beforeToolCount !== undefined ? { beforeToolCount } : {}),
      ...(afterToolCount !== undefined ? { afterToolCount } : {}),
      ...(beforeDenyCount !== undefined ? { beforeDenyCount } : {}),
      ...(afterDenyCount !== undefined ? { afterDenyCount } : {}),
      fields,
    });
  }
  for (const [id, before] of beforeProfiles) {
    if (afterProfiles.has(id)) continue;
    const beforeToolCount = toolAllowCount(before.tools);
    const beforeDenyCount = toolDenyCount(before.tools);
    profiles.push({
      id,
      ...(before.identity?.name ? { name: before.identity.name } : {}),
      change: "removed",
      ...(before.model ? { beforeModel: before.model } : {}),
      ...(beforeToolCount !== undefined ? { beforeToolCount } : {}),
      ...(beforeDenyCount !== undefined ? { beforeDenyCount } : {}),
      fields: [],
    });
  }

  const beforeWorkflows = new Map(listWorkflows(current).map((wf) => [wf.id, wf] as const));
  const afterWorkflows = new Map(listWorkflows(next).map((wf) => [wf.id, wf] as const));
  const workflows: SquadEntityDiff[] = [];
  let unchangedWorkflows = 0;
  for (const [id, after] of afterWorkflows) {
    const before = beforeWorkflows.get(id);
    if (!before) {
      workflows.push({ id, ...(after.name ? { name: after.name } : {}), change: "added" });
      continue;
    }
    if (isDeepStrictEqual(before, after)) {
      unchangedWorkflows += 1;
      continue;
    }
    const name = after.name ?? before.name;
    workflows.push({ id, ...(name ? { name } : {}), change: "updated" });
  }
  for (const [id, before] of beforeWorkflows) {
    if (afterWorkflows.has(id)) continue;
    workflows.push({ id, ...(before.name ? { name: before.name } : {}), change: "removed" });
  }

  return {
    hasChanges: settingsChanged.length > 0 || members.length > 0 || profiles.length > 0 || workflows.length > 0,
    settingsChanged,
    members,
    profiles,
    workflows,
    unchangedCounts: {
      members: unchangedMembers,
      profiles: unchangedProfiles,
      workflows: unchangedWorkflows,
    },
  };
}
