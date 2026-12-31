// Shared core for "write a squad member's cosmetic identity" — to the manifest, and to the host
// config once the member is provisioned. `clawsquads identity set` (cli.ts) and the panel's action
// route (control-ui/panel-actions.ts) both call this, so a tab click and a CLI invocation enforce
// exactly the same tier rules, the same provisioned-avatar refusal, and the same host push.
import { mutateConfigFile } from "openclaw/plugin-sdk/config-mutation";
import { agentEntry } from "../host/host-sandbox.js";
import { writeManifestAtomic } from "../manifest/manifest-write.js";
import { manifestReadDigest } from "../manifest/squad-manifest-file.js";
import { commandErrorMessage, type ClawCommandRunner } from "./claws-add-runner.js";
import { listFirstClassMembers, parseSquadManifest, type SquadManifest } from "../manifest/squad-manifest.js";
import { createHostAgentLister, isMemberProvisioned, readSquadStatus } from "../squad/health/squad-status.js";
import { backingCollision, listEphemeralBackings } from "../profiles/ephemeral/ephemeral-backing.js";
import { recordOrEmpty } from "../values.js";

/** A data URI or an https URL passes straight through to a provisioned member's host identity. */
const AVATAR_REMOTE_RE = /^(data:|https:\/\/)/i;

export type MemberTier = "coordinator" | "specialist" | "ephemeral";

export function findMemberTier(manifest: SquadManifest, memberId: string): MemberTier | undefined {
  if (manifest.coordinator.id === memberId) return "coordinator";
  if (manifest.specialists.some((specialist) => specialist.id === memberId)) return "specialist";
  if (manifest.ephemerals.some((ephemeral) => ephemeral.id === memberId)) return "ephemeral";
  return undefined;
}

type IdentityPatchInput = Record<string, string | undefined>;
type MutateIdentityConfig = (params: { mutate: (draft: Record<string, unknown>) => void }) => Promise<unknown>;

export async function syncBackingIdentity(
  manifest: SquadManifest,
  profileId: string,
  { name, emoji }: { name?: string; emoji?: string },
  mutateConfig: MutateIdentityConfig = mutateConfigFile,
): Promise<{ host: string; writeError?: string }> {
  const backing = listEphemeralBackings(manifest).find((entry) => entry.ephemeralId === profileId);
  if (!backing) return { host: "skipped: not provisioned" };
  if (name === undefined && emoji === undefined) return { host: "skipped: no identity changes" };
  const missing = new Error("Backing agent is not registered");
  let collision: Error | undefined;
  try {
    await mutateConfig({ mutate: (draft) => {
      const target = agentEntry(draft, backing.agentId);
      if (!target) throw missing;
      const conflict = backingCollision(backing, target.workspace);
      if (conflict) {
        collision = new Error(conflict);
        throw collision;
      }
      target.identity = {
        ...recordOrEmpty(target.identity),
        ...(name !== undefined ? { name } : {}),
        ...(emoji !== undefined ? { emoji } : {}),
      };
    } });
    return { host: "written" };
  } catch (error) {
    if (error === missing) return { host: "skipped: not provisioned" };
    const message = String(error);
    const host = `failed: ${message}`;
    if (collision && error === collision) return { host };
    return { host, writeError: message };
  }
}

/** Merges only the defined fields of `patch` onto `existing`; an untouched, absent identity stays absent. */
function mergeIdentity<T extends IdentityPatchInput>(
  existing: T | undefined,
  patch: IdentityPatchInput,
): T | undefined {
  const next: IdentityPatchInput = { ...(existing ?? {}) };
  let changed = false;
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) {
      next[key] = value;
      changed = true;
    }
  }
  return (changed || existing ? next : undefined) as T | undefined;
}

export type SetMemberIdentityInput = {
  manifest: SquadManifest;
  manifestPath: string;
  memberId: string;
  name?: string;
  emoji?: string;
  avatar?: string;
  theme?: string;
};

export type SetMemberIdentityResult =
  | { ok: true; manifest: SquadManifest; host: string }
  | { ok: false; errors: string[] };

export type SetMemberIdentityDeps = {
  /** Shells `agents set-identity` for a provisioned member; injected so a test never spawns the real CLI. */
  run: ClawCommandRunner;
  mutateConfig?: MutateIdentityConfig;
  /** Defaults to the real fs-backed status read. */
  readStatus?: typeof readSquadStatus;
  /** Defaults to the real atomic writer. */
  writeManifest?: typeof writeManifestAtomic;
};

export async function setMemberIdentity(
  input: SetMemberIdentityInput,
  deps: SetMemberIdentityDeps,
): Promise<SetMemberIdentityResult> {
  const { manifest, memberId } = input;
  const tier = findMemberTier(manifest, memberId);
  if (!tier) {
    const known = [
      ...listFirstClassMembers(manifest).map((member) => member.id),
      ...manifest.ephemerals.map((ephemeral) => ephemeral.id),
    ].join(", ");
    return {
      ok: false,
      errors: [`${JSON.stringify(memberId)} is not a member of squad ${manifest.id}. Members: ${known}.`],
    };
  }
  if (tier === "ephemeral" && (input.avatar !== undefined || input.theme !== undefined)) {
    return { ok: false, errors: ["ephemeral profiles accept only --name and --emoji."] };
  }

  const readStatus = deps.readStatus ?? readSquadStatus;
  let provisioned = false;
  if (tier !== "ephemeral") {
    const member = listFirstClassMembers(manifest).find((entry) => entry.id === memberId);
    const status =
      member && member.source !== "agent"
        ? await readStatus(manifest, { listHostAgentIds: createHostAgentLister(deps.run) })
        : await readStatus(manifest);
    const memberStatus = status.members.find((entry) => entry.id === memberId);
    provisioned = memberStatus !== undefined && isMemberProvisioned(memberStatus);
  }

  if (input.avatar !== undefined && provisioned && !AVATAR_REMOTE_RE.test(input.avatar)) {
    return {
      ok: false,
      errors: ["provisioned members take a data URI or URL; file avatars ship with the package via `up`"],
    };
  }

  const next = structuredClone(manifest);
  if (tier === "coordinator") {
    next.coordinator.identity = mergeIdentity(next.coordinator.identity, {
      name: input.name,
      emoji: input.emoji,
      avatar: input.avatar,
      theme: input.theme,
    });
  } else if (tier === "specialist") {
    const specialist = next.specialists.find((entry) => entry.id === memberId)!;
    specialist.identity = mergeIdentity(specialist.identity, {
      name: input.name,
      emoji: input.emoji,
      avatar: input.avatar,
      theme: input.theme,
    });
  } else {
    const ephemeral = next.ephemerals.find((entry) => entry.id === memberId)!;
    ephemeral.identity = mergeIdentity(ephemeral.identity, { name: input.name, emoji: input.emoji });
  }

  const parsed = parseSquadManifest(next);
  if (!parsed.ok) {
    return {
      ok: false,
      errors: [`identity update produced an invalid manifest: ${parsed.errors.join("; ")}`],
    };
  }
  const writeManifest = deps.writeManifest ?? writeManifestAtomic;
  await writeManifest(input.manifestPath, parsed.manifest, { baseDigest: manifestReadDigest(manifest) });

  let host: string;
  if (tier === "ephemeral") {
    ({ host } = await syncBackingIdentity(parsed.manifest, memberId, input, deps.mutateConfig));
  } else if (!provisioned) {
    host = "skipped: not provisioned";
  } else {
    const args = ["agents", "set-identity", "--agent", memberId];
    if (input.name !== undefined) args.push("--name", input.name);
    if (input.theme !== undefined) args.push("--theme", input.theme);
    if (input.emoji !== undefined) args.push("--emoji", input.emoji);
    if (input.avatar !== undefined) args.push("--avatar", input.avatar);
    args.push("--json");
    const result = await deps.run(args);
    host = result.code === 0 ? "written" : `failed: ${commandErrorMessage(result)}`;
  }

  return { ok: true, manifest: parsed.manifest, host };
}
