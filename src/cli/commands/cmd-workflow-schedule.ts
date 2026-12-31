// `clawsquads workflow schedule|unschedule`: a squad workflow started on a schedule by the host's own
// Automations. The automation holds a command, so a scheduled start makes no model call.
import { deletedWorkflowRunnerReason } from "../../host/host-sandbox.js";
import { listWorkflows, type SquadManifest } from "../../manifest/squad-manifest.js";
import { openclawCliArgv } from "../../runners/claws-add-runner.js";
import { parseJsonOutput } from "../cli-output.js";
import type { CliCommand, CliContext } from "../helpers.js";
import { failureText, fail, type Failure } from "../../values.js";
import { resolveWorkflowEngine } from "../../workflow/adapters/index.js";
import { automationError, removeWorkflowSchedules, withWorkflowScheduleLock, workflowScheduleKey } from "../../workflow/workflow-schedules.js";
export { workflowScheduleKey } from "../../workflow/workflow-schedules.js";

/** What a scheduled start runs: the workflow's configured engine (defaulting to workboard). */
export const workflowStartArgs = (squadId: string, workflowId: string, engine = "workboard"): string[] => [
  "clawsquads", "workflow", "run", "--squad", squadId, "--workflow", workflowId, "--engine", engine,
];

type ScheduleOptions = { squad?: string; workflow?: string; cron?: string; tz?: string; every?: string; at?: string; disabled?: boolean; json?: boolean };
type When = { ok: true; flags: string[]; words: string } | Failure;

export type WorkflowCommandHelpers = {
  fail: (opts: { json?: boolean }, errors: string[]) => void;
  squad: (squadId: string) => SquadManifest | null;
  unknownSquad: (squadId: string) => string;
};

function scheduleWhen(opts: ScheduleOptions): When {
  for (const flag of ["cron", "every", "at", "tz"] as const) {
    if (opts[flag] !== undefined && !opts[flag].trim()) return fail(`--${flag} must not be blank`);
  }
  const given = ([["--cron", opts.cron], ["--every", opts.every], ["--at", opts.at]] as const).flatMap(([flag, value]) => (value?.trim() ? [{ flag, value: value.trim() }] : []));
  if (given.length !== 1) return fail("pass exactly one of --cron <expr>, --every <duration> or --at <when>");
  const { flag, value } = given[0]!;
  const tz = opts.tz?.trim();
  if (tz && flag === "--every") return fail("--tz goes with --cron or --at");
  const zone = tz ? ` (${tz})` : "";
  const words = flag === "--cron" ? `cron ${value}${zone}` : flag === "--every" ? `every ${value}` : `once at ${value}${zone}`;
  return { ok: true, flags: [flag, value, ...(tz ? ["--tz", tz] : [])], words };
}

type HostAutomation = { id: string; enabled: boolean };

export function registerWorkflowScheduleCommands(workflowCommand: CliCommand, ctx: CliContext, helpers: WorkflowCommandHelpers): void {
  const { api, deps, writeJson, runClawCommand } = ctx;
  const cliArgv = deps.cliArgv ?? ((args: readonly string[]) => openclawCliArgv(args));

  workflowCommand
    .command("schedule")
    .description("Start a squad workflow on a schedule through the host's Automations")
    .requiredOption("--squad <id>", "Squad id in the squads home")
    .requiredOption("--workflow <id>", "Workflow id to start")
    .option("--cron <expr>", 'Cron expression, such as "0 9 * * 1-5"')
    .option("--tz <iana>", "Timezone for --cron or --at")
    .option("--every <duration>", "Interval, such as 6h")
    .option("--at <when>", "One start at an ISO time")
    .option("--disabled", "Save the automation switched off", false)
    .option("--json", "Print JSON", false)
    .action((opts: ScheduleOptions) => withWorkflowScheduleLock((opts.squad as string).trim(), async () => {
      const squadId = (opts.squad as string).trim();
      const workflowId = (opts.workflow as string).trim();
      const manifest = helpers.squad(squadId);
      if (!manifest) return helpers.fail(opts, [helpers.unknownSquad(squadId)]);
      const workflow = listWorkflows(manifest).find((entry) => entry.id === workflowId);
      if (!workflow) {
        return helpers.fail(opts, [`no workflow ${JSON.stringify(workflowId)} in squad ${squadId}`]);
      }
      const missingRunner = deletedWorkflowRunnerReason(ctx.readHostConfig(), workflow.steps, manifest.ephemerals);
      if (missingRunner) return helpers.fail(opts, [missingRunner]);
      const when = scheduleWhen(opts);
      if (!when.ok) return helpers.fail(opts, when.errors);
      const resolved = resolveWorkflowEngine(manifest, workflow, ctx.readHostConfig(), { defaultEngine: "workboard" });
      if (!resolved.ok) return helpers.fail(opts, [failureText(resolved)]);
      const command = cliArgv(workflowStartArgs(squadId, workflowId, resolved.effectiveEngine));
      if (!command) return helpers.fail(opts, ["cannot locate the OpenClaw CLI entry to schedule (process.argv[1] is empty)"]);
      const key = workflowScheduleKey(squadId, workflowId);
      const added = await runClawCommand([
        "automations", "add",
        "--name", `ClawSquads: ${workflowId} in ${squadId}`,
        "--description", `Starts workflow ${workflowId} of squad ${squadId} on the board.`,
        "--declaration-key", key,
        "--command-argv", JSON.stringify(command),
        "--no-deliver", "--json",
        ...when.flags,
        ...(opts.disabled ? ["--disabled"] : []),
      ]);
      if (added.code !== 0) return helpers.fail(opts, [`the host did not schedule ${workflowId}: ${automationError(added)}`]);
      // The host preserves the enabled state when updating an existing declaration.
      const saved = parseJsonOutput<{ job?: HostAutomation }>(added.stdout)?.job;
      if (opts.json) {
        writeJson({ ok: true, squad: squadId, workflowId, declarationKey: key, schedule: when.words, ...(saved ? { enabled: saved.enabled, automationId: saved.id } : {}) });
        return;
      }
      const off = saved ? !saved.enabled : Boolean(opts.disabled);
      api.logger.info(`scheduled ${workflowId} of ${squadId}: ${when.words}${off ? ", switched off" : ""}${saved ? ` (automation ${saved.id})` : ""}`);
      if (off && saved && !opts.disabled) api.logger.info(`It was switched off before and stays off. Switch it on with: openclaw automations enable ${saved.id}`);
      api.logger.info("Each start puts the workflow's steps on the board with no model call. Edit or pause it in the host's Automations.");
    }));

  workflowCommand
    .command("unschedule")
    .description("Remove a squad workflow's schedule from the host's Automations")
    .requiredOption("--squad <id>", "Squad id in the squads home")
    .requiredOption("--workflow <id>", "Workflow id")
    .option("--json", "Print JSON", false)
    .action(async (opts: { squad?: string; workflow?: string; json?: boolean }) => {
      const squadId = (opts.squad as string).trim();
      const workflowId = (opts.workflow as string).trim();
      const removed = await withWorkflowScheduleLock(squadId, () => removeWorkflowSchedules(runClawCommand, squadId, workflowId));
      if (!removed.ok) return helpers.fail(opts, removed.errors);
      const { ids } = removed;
      if (opts.json) {
        writeJson({ ok: true, squad: squadId, workflowId, removed: ids });
        return;
      }
      api.logger.info(ids.length ? `removed the schedule of ${workflowId} in ${squadId}` : `${workflowId} in ${squadId} has no schedule`);
    });
}
