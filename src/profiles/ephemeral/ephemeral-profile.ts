// Ephemeral spawn profiles: config without identity.
//
// A profile is a named bundle of subagent settings — model, thinking, tool policy, skills, mount
// roots, timeout. A backed profile can keep private workspace notes for its owner. A profile with
// `tools.allow` runs as a backing agent (ephemeral-backing.ts), the one host surface that narrows a
// spawned run's tools.
//
// The spawn seam accepts `agentId`, `model`, `thinking` and `runTimeoutSeconds` per call; skills and
// mount roots have no per-spawn surface at all (see PROFILE_SUPPORT_NOTE). Splitting `applied`
// from `requiresProfileSupport` keeps that honest: a caller can see exactly which parts of a profile
// the runtime will enforce instead of assuming all of it took effect.
//
// `applied` is not advice. ephemeral-spawn-hook.ts injects these fields into the spawn call itself,
// so a run gets them whether or not the model remembered to pass them.
import path from "node:path";
import { backingAgentId, hasEphemeralBacking } from "./ephemeral-backing.js";
import { ephemeralSpawnIssue, effortToThinking, listFirstClassMembers, type SquadEphemeral, type SquadManifest } from "../../manifest/squad-manifest.js";

export const PROFILE_SUPPORT_NOTE =
  "Model, thinking, and run timeout are injected into the spawn call. Backed profiles run as their backing agent and include declared persona guidance in the task. Unbacked skills and personas, mount roots, and a tools.deny without tools.allow are declared only.";

/**
 * Overrides the spawn seam accepts per call, and that this plugin injects.
 *
 * `runTimeoutSeconds` belongs here, not in the pending set: it has been a documented spawn
 * parameter all along, and reporting it as unenforceable was simply wrong.
 */
export type EphemeralSpawnOverrides = {
  /** The backing agent the spawn runs as; set only for a profile that declares `tools.allow`. */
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
  purpose: string;
  owner?: string;
  domain?: string;
  memory?: "private";
  /** Applied by the current runtime through documented spawn overrides. */
  applied: EphemeralSpawnOverrides;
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
  const thinking = ephemeral.thinking ?? (ephemeral.effort ? effortToThinking(ephemeral.effort) : undefined);
  const pending: EphemeralUnenforcedFields = {
    ...(!backed && nonEmpty(ephemeral.tools?.deny) ? { toolsDeny: ephemeral.tools?.deny } : {}),
    ...(!backed && skills ? { skills } : {}),
    ...(!backed && ephemeral.persona ? { persona: true } : {}),
    ...(sharedRoots ? { sharedRoots } : {}),
  };
  return {
    id: ephemeral.id,
    purpose: ephemeral.purpose,
    ...(ephemeral.owner ? { owner: ephemeral.owner } : {}),
    ...(ephemeral.domain ? { domain: ephemeral.domain } : {}),
    ...(ephemeral.memory ? { memory: ephemeral.memory } : {}),
    applied: {
      ...(backed ? { agentId: backingAgentId(manifest.id, ephemeral.id) } : {}),
      ...(ephemeral.model ? { model: ephemeral.model } : {}),
      ...(thinking ? { thinking } : {}),
      ...(ephemeral.runTimeoutSeconds !== undefined
        ? { runTimeoutSeconds: ephemeral.runTimeoutSeconds }
        : {}),
    },
    ...(backed && skills ? { workspaceSkills: [...skills] } : {}),
    requiresProfileSupport: pending,
  };
}

/** Profiles the caller is allowed to spawn. */
export function profilesForCaller(manifest: SquadManifest, caller?: string): SquadEphemeral[] {
  const member = listFirstClassMembers(manifest).find((entry) => entry.id === caller);
  return manifest.ephemerals.filter((profile) => !ephemeralSpawnIssue(profile, member));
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
      profile.applied.model ? `model ${profile.applied.model}` : undefined,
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
