import { seedSquadDashboard } from "../../squad/lifecycle/dashboard-seed.js";
import { failureText } from "../../values.js";
import { loadManifest, type CliCommand, type CliContext, type ManifestOptions } from "../helpers.js";

type DashboardSeedOptions = ManifestOptions & {
  session?: string;
  force?: boolean;
  json?: boolean;
};

export function registerDashboardCommands(command: CliCommand, ctx: CliContext): void {
  const { api, writeJson, runClawCommand, registry } = ctx;
  const dashboardCommand = command
    .command("dashboard")
    .description("Manage themed OpenClaw Session Dashboards for a squad");

  dashboardCommand
    .command("seed")
    .description("Idempotently create a squad's starter themed dashboard tab and widgets")
    .option("--squad <id>", "Squad id in the squads home")
    .option("--manifest <path>", "Path to a squad manifest JSON file")
    .option("--session <sessionKey>", "Target session key (default: coordinator main session)")
    .option("--force", "Re-place widgets even if the squad tab already has them", false)
    .option("--json", "Print JSON", false)
    .action(async (opts: DashboardSeedOptions) => {
      const { manifest } = await loadManifest(opts, registry);
      const res = await seedSquadDashboard({
        manifest,
        run: runClawCommand,
        registry,
        ...(opts.session?.trim() ? { sessionKey: opts.session.trim() } : {}),
        force: opts.force === true,
      });
      if (opts.json) {
        writeJson(res);
      } else if (!res.ok) {
        api.logger.error(`dashboard seed failed for ${manifest.id}: ${failureText(res)}`);
      } else if (res.skipped) {
        api.logger.info(`dashboard already seeded on ${res.sessionKey} (tab "${res.tabId}")`);
      } else {
        const widgets = res.placedWidgets.length ? res.placedWidgets.join(", ") : "none";
        api.logger.info(
          `dashboard seeded on ${res.sessionKey} (tab "${res.tabId}", createdTab=${String(res.createdTab)}, widgets=${widgets})`,
        );
      }
      if (!res.ok) {
        throw new Error(failureText(res));
      }
    });
}
