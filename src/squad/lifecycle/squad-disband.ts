// Disbanding a squad: its members stop being members and stay agents. The squad section and the
// member skill leave each workspace, the per-member config this plugin wrote is unwritten, and the
// squad's own files are removed. Member workspaces and files in the shared folder are kept.
import fs from "node:fs/promises";
import path from "node:path";
import { listHostAgents, type HostAgent } from "../../host/host-roster.js";
import { memberFolder, resolveMemberWorkspace } from "../../host/member/member-folder.js";
import { removeManifestHistory, SQUAD_HISTORY_DIR } from "../../manifest/squad-history.js";
import { listFirstClassMembers, listSharedMembers, type SquadManifest } from "../../manifest/squad-manifest.js";
import { listEphemeralBackings } from "../../profiles/ephemeral/ephemeral-backing.js";
import { removeMemberNotes, removeMemberSkill } from "../../profiles/member/member-note.js";
import type { ClawCommandRunner } from "../../runners/claws-add-runner.js";
import { squadPipelinePath, validateSquadPipeline } from "../../workflow/lobster/lobster-pipeline.js";
import { removeWorkflowSchedules, withWorkflowScheduleLock } from "../../workflow/workflow-schedules.js";
import { removeMemberConfigPatch, type HostConfigDraft } from "../squad-config-patch.js";
import { buildSquadPlan } from "./squad-plan.js";
import { SQUAD_MANIFEST_FILE_NAME, type SquadRegistry } from "../squad-registry.js";

export type DisbandConfigWriter = (params: {
  writeOptions?: { allowConfigSizeDrop?: boolean };
  mutate: (draft: Record<string, unknown>) => void;
}) => Promise<unknown>;

export type DisbandDeps = {
  run: ClawCommandRunner;
  /** Unwrites the per-member config `up` wrote. Without it the config is left and reported. */
  mutateConfig?: DisbandConfigWriter;
  listAgents?: (run: ClawCommandRunner) => Promise<HostAgent[]>;
  /** Optional registry or sibling manifests checked to guard against breaking cross-squad sharedMembers refs. */
  registry?: SquadRegistry;
  otherManifests?: readonly SquadManifest[];
  /** Override the home-squad disband guard when other squads still reference its members. */
  allowSharedConsumers?: boolean;
};

export type DisbandResult = {
  /** Every member of the squad: each is still an agent on the gateway. */
  agents: string[];
  /** Files changed in member workspaces, as `<member>: <file>`. */
  cleaned: string[];
  skipped: { id: string; reason: string }[];
  /** Folders inside the squad folder that were left in place. */
  kept: string[];
  config: "removed" | "left";
  /** Present when disbanding proceeded despite consumer squads still referencing a member. */
  warnings?: string[];
};

export type SharedConsumerRef = { memberId: string; consumerSquadId: string };

/** Lists every other squad's `sharedMembers` reference pointing at a standing member owned by `manifest`. */
export function sharedConsumersOf(
  manifest: SquadManifest,
  otherManifests: readonly SquadManifest[],
): SharedConsumerRef[] {
  const owned = new Set(listFirstClassMembers(manifest).map((member) => member.id));
  const refs: SharedConsumerRef[] = [];
  for (const other of otherManifests) {
    if (other.id === manifest.id) continue;
    for (const ref of listSharedMembers(other)) {
      if (ref.homeSquad === manifest.id && owned.has(ref.id)) {
        refs.push({ memberId: ref.id, consumerSquadId: other.id });
      }
    }
  }
  return refs;
}

const realOrUndefined = (target: string) => fs.realpath(target).catch(() => undefined);
const isInside = (root: string, target: string) => target !== root && target.startsWith(root + path.sep);

/**
 * The real path of a squad's own folder when it is one this install manages: listed in the registry,
 * not external, and a direct child of the squads home. Undefined for anything else.
 */
export async function managedSquadDir(registry: SquadRegistry, squadId: string, manifestPath: string): Promise<string | undefined> {
  const squadsDir = path.resolve(registry.squadsDir);
  const resolved = path.resolve(manifestPath);
  const squadDir = path.dirname(resolved);
  const entry = registry.get(squadId);
  const realSquadsDir = await realOrUndefined(squadsDir);
  const realSquadDir = await realOrUndefined(squadDir);
  const managed = entry && !entry.external && entry.path === resolved && path.basename(resolved) === SQUAD_MANIFEST_FILE_NAME &&
    path.dirname(squadDir) === squadsDir && realSquadsDir && realSquadDir === path.join(realSquadsDir, path.basename(squadDir)) &&
    (await realOrUndefined(resolved)) === path.join(realSquadDir, SQUAD_MANIFEST_FILE_NAME);
  return managed ? realSquadDir : undefined;
}

async function removeEmptyDir(dir: string): Promise<void> {
  await fs.rmdir(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT" && error.code !== "ENOTDIR" && error.code !== "ENOTEMPTY" && error.code !== "EEXIST") throw error;
  });
}

/**
 * Takes the squad apart. `squadDir` is the squad's own folder, already checked by the caller to be a
 * managed one; nothing outside it is deleted, and a member workspace is only ever edited.
 */
export async function disbandSquad(deps: DisbandDeps, manifest: SquadManifest, squadDir: string): Promise<DisbandResult> {
  const siblings =
    deps.otherManifests ??
    deps.registry?.list().flatMap((entry) => (entry.manifest && entry.id !== manifest.id ? [entry.manifest] : [])) ??
    [];
  const consumers = sharedConsumersOf(manifest, siblings);
  const warnings = consumers.map(
    (ref) => `squad ${JSON.stringify(ref.consumerSquadId)} still references shared member ${JSON.stringify(ref.memberId)} from ${JSON.stringify(manifest.id)}`,
  );
  if (consumers.length && !deps.allowSharedConsumers) {
    throw new Error(
      `Cannot disband squad ${JSON.stringify(manifest.id)} while other squads still reference its shared members: ${warnings.join("; ")}. Remove those sharedMembers entries first or pass allowSharedConsumers: true.`,
    );
  }
  return withWorkflowScheduleLock(manifest.id, async () => {
    const schedules = await removeWorkflowSchedules(deps.run, manifest.id);
    if (!schedules.ok) throw new Error(schedules.errors.join("\n"));
    const result = await disbandAfterUnscheduling(deps, manifest, squadDir);
    return warnings.length ? { ...result, warnings } : result;
  });
}

async function disbandAfterUnscheduling(deps: DisbandDeps, manifest: SquadManifest, squadDir: string): Promise<DisbandResult> {
  const members = listFirstClassMembers(manifest);
  const roster = await (deps.listAgents ?? listHostAgents)(deps.run).catch((): HostAgent[] => []);
  const cleaned: string[] = [];
  const skipped: { id: string; reason: string }[] = [];
  const keep = new Set<string>();
  const workspaces = [...roster.map((agent) => agent.workspace), ...listEphemeralBackings(manifest).map((backing) => backing.workspace)];
  for (const workspace of workspaces) {
    const real = workspace ? await realOrUndefined(workspace) : undefined;
    if (real && (real === squadDir || isInside(squadDir, real))) keep.add(real);
  }

  let config: DisbandResult["config"] = "left";
  if (deps.mutateConfig) {
    const attached = new Set(members.filter((member) => member.source === "host").map((member) => member.id));
    await deps.mutateConfig({
      writeOptions: { allowConfigSizeDrop: true },
      mutate: (draft) => removeMemberConfigPatch(draft as HostConfigDraft, members.map((member) => member.id), path.resolve(manifest.sharedDir), attached),
    });
    config = "removed";
  }

  for (const member of members) {
    const planned = member.source === "host" ? undefined : resolveMemberWorkspace(manifest, member.id);
    const workspace = roster.find((agent) => agent.id === member.id)?.workspace || planned;
    for (const candidate of new Set([workspace, planned])) {
      const real = candidate ? await realOrUndefined(candidate) : undefined;
      if (real && isInside(squadDir, real)) keep.add(real);
    }
    if (!workspace || !(await realOrUndefined(workspace))) {
      skipped.push({ id: member.id, reason: workspace ? "its workspace is not on disk" : "the host roster reports no workspace" });
      continue;
    }
    for (const outcome of [...(await removeMemberNotes(workspace, manifest.id)), await removeMemberSkill(workspace, manifest.id)]) {
      if (outcome.state === "removed") cleaned.push(`${member.id}: ${outcome.file}`);
      else if (outcome.state === "refused") skipped.push({ id: member.id, reason: outcome.reason ?? `${outcome.file} was not changed` });
    }
  }

  const occupied = (target: string) => [...keep].some((workspace) => workspace === target || isInside(workspace, target) || isInside(target, workspace));
  const shared = await realOrUndefined(manifest.sharedDir);
  if (shared && isInside(squadDir, shared) && !occupied(shared)) {
    const folder = await memberFolder(shared);
    const charter = buildSquadPlan(manifest).actions.find((action) => action.kind === "file" && action.target === path.join(path.resolve(manifest.sharedDir), "SQUAD.md"));
    if (charter && "contents" in charter && (await folder.readText("SQUAD.md").catch(() => undefined)) === charter.contents) {
      await folder.remove("SQUAD.md");
    }
    for (const workflow of manifest.workflows ?? []) {
      const pipeline = path.relative(shared, squadPipelinePath(shared, workflow.id));
      const checked = validateSquadPipeline(manifest, workflow);
      if (checked.ok && (await folder.readText(pipeline).catch(() => undefined)) === checked.yaml) await folder.remove(pipeline);
    }
    await removeEmptyDir(path.join(shared, "pipelines"));
    if ((await fs.readdir(shared)).length > 0) keep.add(shared);
    else await removeEmptyDir(shared);
  }
  const manifestPath = path.join(squadDir, SQUAD_MANIFEST_FILE_NAME);
  const history = path.join(squadDir, SQUAD_HISTORY_DIR);
  if (!occupied(history)) {
    await removeManifestHistory(manifestPath);
    await removeEmptyDir(history);
  }
  const privateRoot = await realOrUndefined(manifest.privateRoot);
  if (privateRoot && isInside(squadDir, privateRoot) && !occupied(privateRoot)) await removeEmptyDir(privateRoot);
  await fs.rm(manifestPath, { force: true });
  await removeEmptyDir(squadDir);
  return { agents: members.map((member) => member.id), cleaned, skipped, kept: [...keep].sort(), config };
}
