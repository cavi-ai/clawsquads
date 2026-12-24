// `clawsquads brief`: the squad brief a standing member's sessions carry.
import { listFirstClassMembers } from "../../manifest/squad-manifest.js";
import { buildSquadBrief, formatSquadBriefDetail, renderSquadRouting } from "../../squad/health/squad-brief.js";
import { SQUAD_COORDINATOR_CONTEXT_MAX_CHARS } from "../../squad/squad-context-hook.js";
import { loadManifest, type CliCommand, type CliContext, type ManifestOptions } from "../helpers.js";

type BriefOptions = ManifestOptions & { member?: string };

export function registerBriefCommands(command: CliCommand, ctx: CliContext): void {
  const { api, writeJson, registry } = ctx;
  command
    .command("brief")
    .description("Print the squad brief of a standing member: its teammates, workflows, profiles and routing")
    .option("--member <id>", "Standing member id (default: the coordinator)")
    .option("--squad <id>", "Squad id in the squads home")
    .option("--manifest <path>", "Squad manifest path")
    .option("--json", "Print JSON", false)
    .action(async (opts: BriefOptions) => {
      const { manifest } = await loadManifest(opts, registry);
      const member = opts.member?.trim() || manifest.coordinator.id;
      const brief = buildSquadBrief(manifest, member);
      if (!brief) {
        const ids = listFirstClassMembers(manifest).map((entry) => entry.id);
        throw new Error(`${JSON.stringify(member)} is not a standing member of squad ${manifest.id}. Members: ${ids.join(", ")}.`);
      }
      if (opts.json) {
        writeJson({ member, brief });
        return;
      }
      const routing = renderSquadRouting(brief, SQUAD_COORDINATOR_CONTEXT_MAX_CHARS);
      const detail = formatSquadBriefDetail(brief);
      api.logger.info(`Squad ${brief.squad.name ?? brief.squad.id} ${brief.squad.version}: brief of ${member} (${brief.self.tier})`);
      for (const block of [routing, detail]) {
        if (block) api.logger.info("\n" + block);
      }
      if (!routing && !detail) api.logger.info("This squad has no other member, workflow or profile to route work to.");
    });
}
