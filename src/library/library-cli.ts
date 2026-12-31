// `clawsquads library plan | setup | status`: the squad library on the Knowledge plugin.

import type { OpenClawPluginApi } from "../../api.js";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";
import type { SquadManifest } from "../manifest/squad-manifest.js";
import {
  formatLibraryPlan,
  libraryStatus,
  planLibrary,
  type LibraryMode,
} from "./knowledge-setup.js";
import { readHostLibraryConfig, runLibrarySetup, type PingMembersOptions } from "./library-run.js";

type RegisterCliParams = Parameters<Parameters<OpenClawPluginApi["registerCli"]>[0]>[0];
type CliCommand = ReturnType<RegisterCliParams["program"]["command"]>;

type LibraryOptions = {
  manifest?: string;
  squad?: string;
  mode?: string;
  switchMemory?: boolean;
  ping?: boolean;
  json?: boolean;
};

export type LibraryCliContext = {
  ledger?: PingMembersOptions["ledger"];
  readHostConfig?: () => unknown;
  logger: { info: (line: string) => void };
  writeJson: (value: unknown) => void;
  run: ClawCommandRunner;
  mutateConfig: (params: { mutate: (draft: Record<string, unknown>) => void }) => Promise<unknown>;
  loadManifest: (opts: { manifest?: string; squad?: string }) => Promise<{ manifest: SquadManifest }>;
};

function parseMode(value: string | undefined): LibraryMode {
  if (value === "team" || value === "own") return value;
  throw new Error("Pass --mode team (one shared library) or --mode own (each member keeps its own).");
}

export function registerLibraryCommands(command: CliCommand, ctx: LibraryCliContext): void {
  const library = command.command("library").description("Set up the squad library on the Knowledge plugin");
  const scope = (cmd: CliCommand) =>
    cmd
      .option("--manifest <path>", "Squad manifest path")
      .option("--squad <id>", "Squad id in the squads home")
      .option("--json", "Print JSON", false);

  scope(library.command("plan").description("Show the config changes a library setup would make; changes nothing"))
    .option("--mode <mode>", "team (one shared library) or own (isolated per member)")
    .option("--switch-memory", "Allow replacing another memory provider", false)
    .action(async (opts: LibraryOptions) => {
      const mode = parseMode(opts.mode);
      const { manifest } = await ctx.loadManifest(opts);
      const plan = planLibrary({
        manifest,
        hostConfig: await readHostLibraryConfig(ctx.run),
        mode,
        switchMemory: opts.switchMemory === true,
      });
      if (opts.json) ctx.writeJson(plan);
      else for (const line of formatLibraryPlan(plan)) ctx.logger.info(line);
    });

  scope(library.command("setup").description("Apply the library plan, write LIBRARY.md and ask each member to read it"))
    .option("--mode <mode>", "team (one shared library) or own (isolated per member)")
    .option("--switch-memory", "Allow replacing another memory provider", false)
    .option("--no-ping", "Do not create the read-the-guide cards")
    .action(async (opts: LibraryOptions) => {
      const mode = parseMode(opts.mode);
      const { manifest } = await ctx.loadManifest(opts);
      const result = await runLibrarySetup({
        manifest,
        ledger: ctx.ledger,
        hostConfig: ctx.readHostConfig?.(),
        mode,
        switchMemory: opts.switchMemory === true,
        noPing: opts.ping === false,
        run: ctx.run,
        mutateConfig: ctx.mutateConfig,
      });
      if (opts.json) ctx.writeJson(result);
      else {
        for (const change of result.applied) ctx.logger.info(`set ${change.path}`);
        if (result.file) ctx.logger.info(`${result.file.state} ${result.file.path}`);
        for (const card of result.cards?.created ?? []) ctx.logger.info(`created card ${card.cardId} for ${card.member}`);
        for (const card of result.cards?.reused ?? []) ctx.logger.info(`open card ${card.cardId} kept for ${card.member}`);
        for (const card of result.cards?.failed ?? []) ctx.logger.info(`card for ${card.member} failed: ${card.error}`);
        for (const refusal of result.refusals) ctx.logger.info(`refused: ${refusal.message}`);
      }
      if (result.refusals.length) throw new Error(`library setup refused: ${result.refusals[0]!.message}`);
      const failed = result.cards?.failed[0];
      if (failed) throw new Error(`library setup incomplete: guide card for ${failed.member} failed: ${failed.error}`);
    });

  scope(library.command("status").description("Show whether Knowledge is on and who the squad store holds")).action(
    async (opts: LibraryOptions) => {
      const { manifest } = await ctx.loadManifest(opts);
      const status = libraryStatus(manifest, await readHostLibraryConfig(ctx.run));
      if (opts.json) {
        ctx.writeJson(status);
        return;
      }
      ctx.logger.info(`knowledge: ${status.knowledgeEnabled ? "enabled" : "not enabled"}; memory slot: ${status.memorySlot ?? "(unset)"}`);
      ctx.logger.info(
        status.storePresent
          ? `store ${status.storeKey}: ${status.storeMembers.join(", ") || "(no members)"}`
          : `store ${status.storeKey}: not configured`,
      );
      if (status.storePresent && status.missingMembers.length) {
        ctx.logger.info(`missing from the store: ${status.missingMembers.join(", ")}`);
      }
    },
  );
}
