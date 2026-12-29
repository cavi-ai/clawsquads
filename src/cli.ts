// Operator CLI: init, plan, apply, status. Every command resolves the same manifest and derives
// the same plan, so what `plan` prints is exactly what `apply` performs.
import { mutateConfigFile } from "openclaw/plugin-sdk/config-mutation";
import type { OpenClawPluginApi } from "../api.js";
import { registerDashboardCommands } from "./cli/commands/cmd-dashboard.js";
import { registerBriefCommands } from "./cli/commands/cmd-brief.js";
import { registerHistoryCommands } from "./cli/commands/cmd-history.js";
import { registerHostCommands } from "./cli/commands/cmd-host.js";
import { registerLedgerCommands } from "./cli/commands/cmd-ledger.js";
import { registerMemoryCommands } from "./cli/commands/cmd-memory.js";
import { registerOpsCommands } from "./cli/commands/cmd-ops.js";
import { registerProfileCommands } from "./cli/commands/cmd-profile.js";
import { registerSetupCommands } from "./cli/commands/cmd-setup.js";
import { registerSwarmCommands } from "./cli/commands/cmd-swarm.js";
import { registerWorkflowCommands } from "./cli/commands/cmd-workflow.js";
import { registerWorkshopCommands } from "./cli/commands/cmd-workshop.js";
import { defaultWriteJson, defaultWriteText, loadManifest, type ClawsquadsCliDeps, type CliContext } from "./cli/helpers.js";
import type { ClawsquadsPluginConfig } from "./config.js";
import { resolveSquadsDir } from "./config.js";
import { createBindAllowlistProbe } from "./host/host-config-schema.js";
import { openLedger, resolveLedgerPath } from "./ledger/store.js";
import { registerLibraryCommands, type LibraryCliContext } from "./library/library-cli.js";
import { SQUAD_MANIFEST_ENV_KEY } from "./manifest/squad-manifest-file.js";
import { openclawCliRunner } from "./runners/claws-add-runner.js";
import { patchHasPendingBindAllowlist, type SquadMemberConfigPatch } from "./squad/squad-config-patch.js";
import { createSquadRegistry } from "./squad/squad-registry.js";
import { createWorkflowProposalStore, resolveWorkflowProposalsDir } from "./workflow/workflow-proposals.js";

export type { ClawsquadsCliDeps };

export function registerClawsquadsCli(
  api: OpenClawPluginApi,
  pluginConfig: ClawsquadsPluginConfig,
  deps: ClawsquadsCliDeps = {},
): void {
  const writeJson = deps.writeJson ?? defaultWriteJson;
  const writeText = deps.writeText ?? defaultWriteText;
  const mutateConfig = deps.mutateConfig ?? mutateConfigFile;
  const hostAcceptsBindAllowlist =
    deps.hostAcceptsBindAllowlist ?? createBindAllowlistProbe(openclawCliRunner());
  const runClawCommand = deps.runClawCommand ?? openclawCliRunner();
  const registry =
    deps.registry ??
    createSquadRegistry({
      squadsDir: resolveSquadsDir(pluginConfig),
      extraManifestPaths: () => [pluginConfig.manifestPath, process.env[SQUAD_MANIFEST_ENV_KEY]],
      logger: api.logger,
    });
  const ledger = deps.ledger ?? openLedger(resolveLedgerPath(pluginConfig));
  const workflowProposals = deps.workflowProposals ?? createWorkflowProposalStore(resolveWorkflowProposalsDir(pluginConfig), undefined, ledger);
  const canWriteBindAllowlist = async (patch: SquadMemberConfigPatch): Promise<boolean> =>
    patchHasPendingBindAllowlist(patch) && (await hostAcceptsBindAllowlist());

  const readHostConfig = deps.readHostConfig ?? (() => api.config);

  const ctx: CliContext = {
    api,
    pluginConfig,
    deps,
    writeJson,
    writeText,
    mutateConfig,
    hostAcceptsBindAllowlist,
    runClawCommand,
    registry,
    ledger,
    workflowProposals,
    canWriteBindAllowlist,
    readHostConfig,
  };

  api.registerCli(({ program }) => {
    const command = program
      .command("clawsquads")
      .description("Provision squads of agents with shared and private workspaces");

    registerHostCommands(command, ctx);
    registerLibraryCommands(command, {
      ledger,
      hostConfig: api.config,
      logger: api.logger,
      writeJson,
      run: runClawCommand,
      mutateConfig: mutateConfig as LibraryCliContext["mutateConfig"],
      loadManifest: (opts) => loadManifest(opts, registry),
    });
    registerSetupCommands(command, ctx);
    registerOpsCommands(command, ctx);
    registerWorkflowCommands(command, ctx);
    registerLedgerCommands(command, ctx);
    registerMemoryCommands(command, ctx);
    registerProfileCommands(command, ctx);
    registerDashboardCommands(command, ctx);
    registerHistoryCommands(command, ctx);
    registerBriefCommands(command, ctx);
    registerWorkshopCommands(command, ctx);
    registerSwarmCommands(command, ctx);
  }, {
    commands: ["clawsquads"],
    descriptors: [
      { name: "clawsquads", description: "Create, inspect, and manage OpenClaw agent squads", hasSubcommands: true },
    ],
  });
}
