// `clawsquads export`: writes one Template package per `agent` member into a directory next to the
// manifest, so a squad's members can be versioned, built with `openclaw templates build`, and added
// again as `source: "template"` members. Beside them it writes the squad itself, for `clawsquads
// import` on another host. Each export reflects the manifest as it is now: files are rewritten,
// never seeded.
import fs from "node:fs/promises";
import path from "node:path";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";
import { commandErrorMessage } from "../runners/claws-add-runner.js";
import { parseRoleRef } from "../manifest/role-source.js";
import { listFirstClassMembers, listProjects, listWorkflows, type SquadFirstClassMember, type SquadManifest } from "../manifest/squad-manifest.js";
import { hasEphemeralBacking } from "../profiles/ephemeral/ephemeral-backing.js";
import type { ProposalMember, ProposalSquad } from "../squad/proposals/squad-proposals.js";
import { buildMemberTemplatePackage } from "./template-package.js";

export const TEMPLATE_EXPORT_DIRNAME = "templates";
/** The squad itself, beside its members' packages: what `clawsquads import --from` reads. */
export const SQUAD_EXPORT_FILE = "squad-export.json";

export type SquadExportDocument = { goal: string; squad: ProposalSquad };

const KEPT_MODEL_WHY = "The model this member ran on in the exported squad.";
const KEPT_BACKING_WHY = "Retained from exported squad.";

/**
 * The squad as a proposal another host can file: members, ephemerals, workflows, projects and the
 * sandbox policy, without this host's squad folders. A member exported as a package is named as
 * that package, relative to the export directory.
 */
export function squadExportDocument(manifest: SquadManifest, packaged: ReadonlySet<string>): SquadExportDocument {
  const model = (entry: { model?: string; allowedModels?: readonly string[] }) => ({
    ...(entry.model ? { model: entry.model } : {}),
    ...(entry.allowedModels?.length ? { allowedModels: [...entry.allowedModels] } : {}),
    ...(entry.model || entry.allowedModels?.length ? { modelWhy: KEPT_MODEL_WHY } : {}),
  });
  const member = (entry: SquadFirstClassMember): ProposalMember => {
    const domain = "domain" in entry ? entry.domain : undefined;
    const source = packaged.has(entry.id)
      ? { source: "template" as const, template: `./${entry.id}` }
      : entry.source === "template" && entry.template
        ? { source: "template" as const, template: entry.template }
        : entry.source === "host"
          ? { source: "host" as const }
          : {};
    return {
      id: entry.id,
      ...(entry.identity?.name ? { name: entry.identity.name } : entry.source === "host" ? {} : { name: entry.id }),
      ...(entry.identity?.emoji ? { emoji: entry.identity.emoji } : {}),
      role: entry.role ?? parseRoleRef(entry.template ?? "") ?? domain ?? "member",
      ...(domain ? { domain } : {}),
      ...("delegates" in entry && entry.delegates?.length ? { delegates: [...entry.delegates] } : {}),
      ...source,
      ...model(entry),
      ...(entry.effort ? { effort: entry.effort } : {}),
      ...(entry.persona ? { persona: entry.persona } : {}),
      ...(entry.tools ? { tools: entry.tools } : {}),
      ...(entry.skills?.length ? { skills: entry.skills } : {}),
      ...(entry.voice ? { voice: entry.voice } : {}),
      ...(entry.openshellPolicy ? { openshellPolicy: entry.openshellPolicy } : {}),
      why: `Exported from squad ${manifest.id}.`,
    };
  };
  const [coordinator, ...specialists] = listFirstClassMembers(manifest);
  const workflows = listWorkflows(manifest);
  const projects = listProjects(manifest);
  return {
    goal: `Recreate squad ${manifest.name ?? manifest.id} from its export.`,
    squad: {
      id: manifest.id,
      name: manifest.name ?? manifest.id,
      version: manifest.version,
      ...(manifest.modelRouting ? { modelRouting: manifest.modelRouting } : {}),
      coordinator: member(coordinator!),
      specialists: specialists.map(member),
      ...(manifest.ephemerals.length
        ? {
            ephemerals: manifest.ephemerals.map((entry) => ({
              id: entry.id,
              ...(entry.identity?.name ? { name: entry.identity.name } : {}),
              ...(entry.identity?.emoji ? { emoji: entry.identity.emoji } : {}),
              ...(entry.role ? { role: entry.role } : {}),
              purpose: entry.purpose,
              ...(entry.owner ? { owner: entry.owner } : {}),
              ...(entry.memory ? { memory: entry.memory } : {}),
              ...(entry.isolation ? { isolation: entry.isolation } : {}),
              ...(hasEphemeralBacking(entry) ? { backingWhy: KEPT_BACKING_WHY } : {}),
              ...model(entry),
              ...(entry.thinking ? { thinking: entry.thinking } : {}),
              ...(entry.effort ? { effort: entry.effort } : {}),
              ...(entry.persona ? { persona: entry.persona } : {}),
              ...(entry.tools ? { tools: entry.tools } : {}),
              ...(entry.skills?.length ? { skills: entry.skills } : {}),
              ...(entry.openshellPolicy ? { openshellPolicy: entry.openshellPolicy } : {}),
            })),
          }
        : {}),
      ...(workflows.length ? { workflows } : {}),
      ...(projects.length ? { projects } : {}),
      sandbox: {
        enabled: manifest.sandbox.enabled,
        ...(manifest.sandbox.backend ? { backend: manifest.sandbox.backend } : {}),
        ...(manifest.sandbox.openshellPolicy ? { openshellPolicy: manifest.sandbox.openshellPolicy } : {}),
      },
    },
  };
}

export type TemplateExportMember = {
  id: string;
  packageDir: string;
  files: string[];
  /** The `.tgz` `templates build` wrote, when the export was asked to build. */
  artifact?: string;
};

export type TemplateExportResult = {
  outDir: string;
  /** The squad itself, written beside the packages for `clawsquads import`. */
  squadFile: string;
  members: TemplateExportMember[];
  /** Members with no package: a host member is not this squad's, a template member already has its source. */
  skipped: { id: string; reason: string }[];
};

/** Default export root: `<manifest dir>/templates`. */
export function defaultTemplateExportDir(manifestPath: string): string {
  return path.join(path.dirname(path.resolve(manifestPath)), TEMPLATE_EXPORT_DIRNAME);
}

/**
 * Writes each agent member's package under `<outDir>/<memberId>`. With `build`, each package is then
 * built with the host's `templates build` into `<outDir>/<memberId>-<version>.tgz`, replacing an
 * earlier artifact of the same name; a refused build is thrown with the host's reason.
 */
export async function exportSquadTemplates(
  manifest: SquadManifest,
  options: { manifestDir: string; outDir: string; build?: ClawCommandRunner },
): Promise<TemplateExportResult> {
  const outDir = path.resolve(options.outDir);
  const members: TemplateExportMember[] = [];
  const skipped: TemplateExportResult["skipped"] = [];
  for (const member of listFirstClassMembers(manifest)) {
    if (member.source === "host") {
      skipped.push({ id: member.id, reason: "host agent, not created by this squad" });
      continue;
    }
    if (member.source === "template") {
      skipped.push({ id: member.id, reason: `added from template ${member.template ?? ""}`.trim() });
      continue;
    }
    const templatePackage = buildMemberTemplatePackage(manifest, member, options.manifestDir);
    const packageDir = path.join(outDir, member.id);
    const files: string[] = [];
    for (const file of templatePackage.files) {
      const target = path.join(packageDir, file.path);
      await fs.mkdir(path.dirname(target), { recursive: true });
      if ("contents" in file) {
        await fs.writeFile(target, file.contents, "utf8");
      } else {
        await fs.copyFile(file.sourcePath, target);
      }
      files.push(file.path);
    }
    const exported: TemplateExportMember = { id: member.id, packageDir, files };
    if (options.build) {
      const version = JSON.parse(await fs.readFile(path.join(packageDir, "package.json"), "utf8")).version as string;
      const artifact = path.join(outDir, `${member.id}-${version}.tgz`);
      // `templates build` refuses to overwrite, and an export always reflects the manifest as it is now.
      await fs.rm(artifact, { force: true });
      const result = await options.build(["templates", "build", packageDir, "--out", artifact]);
      if (result.code !== 0) {
        throw new Error(`templates build ${member.id} failed: ${commandErrorMessage(result)}`);
      }
      exported.artifact = artifact;
    }
    members.push(exported);
  }
  const squadFile = path.join(outDir, SQUAD_EXPORT_FILE);
  await fs.mkdir(outDir, { recursive: true });
  await fs.writeFile(squadFile, `${JSON.stringify(squadExportDocument(manifest, new Set(members.map((member) => member.id))), null, 2)}\n`, "utf8");
  return { outDir, squadFile, members, skipped };
}
