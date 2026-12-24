// Operator CLI for the Swarm bridge: `clawsquads swarm export|sync|status`.
import { listWorkflows, type SquadManifest, type SquadWorkflow } from "../../manifest/squad-manifest.js";
import { swarmEngineAdapter } from "../../workflow/adapters/swarm-adapter.js";
import { formatSwarmState } from "../../swarm/swarm-format.js";
import { resolveSwarmRunReference } from "../../swarm/swarm-paths.js";
import { exportSquadSwarmBundle, ingestSwarmRun, listSwarmRuns, readSwarmState } from "../../swarm/swarm-sync.js";
import { loadManifest, type CliCommand, type CliContext } from "../helpers.js";

type SwarmOptions = {
  squad?: string;
  workflow?: string;
  run?: string;
  runId?: string;
  format?: string;
  monitor?: boolean;
  stdout?: boolean;
  json?: boolean;
};

type Fail = (opts: SwarmOptions, errors: string[]) => never;

function pickWorkflow(manifest: SquadManifest, id: string | undefined): { workflow: SquadWorkflow } | { errors: string[] } {
  const workflows = listWorkflows(manifest);
  const wanted = id?.trim();
  if (wanted) {
    const found = workflows.find((entry) => entry.id === wanted);
    return found ? { workflow: found } : { errors: [`no workflow ${JSON.stringify(wanted)} in squad ${manifest.id}`] };
  }
  if (workflows.length === 1) return { workflow: workflows[0]! };
  return { errors: [workflows.length ? `pass --workflow <id>; squad ${manifest.id} has ${workflows.map((entry) => entry.id).join(", ")}` : `squad ${manifest.id} has no workflows`] };
}

/** `--run` is a run id under the squad's swarms directory, or a run directory path. */
function runTarget(manifest: SquadManifest, run: string): { dir: string } | { errors: string[] } {
  const dir = resolveSwarmRunReference(manifest.sharedDir, run);
  return dir.ok ? { dir: dir.path } : { errors: dir.errors };
}

export function registerSwarmCommands(command: CliCommand, ctx: CliContext): void {
  const { api, writeJson, writeText, registry } = ctx;
  const fail: Fail = (opts, errors) => {
    if (opts.json) writeJson({ ok: false, errors });
    throw new Error(errors.join("; "));
  };
  const swarm = command.command("swarm").description("Export a squad workflow to a Swarm run, and sync the Swarm board back");

  swarm
    .command("export")
    .description("Write a swarm-plan-v1 run (plan, workers, profiles, brief) under the squad's shared swarms directory")
    .requiredOption("--squad <id>", "Squad id in the squads home")
    .option("--workflow <id>", "Workflow id (optional when the squad has one workflow)")
    .option("--run-id <id>", "Run id: lowercase letters, digits, - or _ (default: workflow id plus a timestamp)")
    .option("--format <format>", "Print the export instead of writing a run: json or markdown")
    .option("--stdout", "Print the swarm-plan-v1 JSON instead of writing a run", false)
    .option("--monitor", "Add a read-only monitor worker", false)
    .option("--json", "Print JSON", false)
    .action(async (opts: SwarmOptions) => {
      const { manifest } = await loadManifest({ squad: opts.squad }, registry);
      const picked = pickWorkflow(manifest, opts.workflow);
      if ("errors" in picked) return fail(opts, picked.errors);
      if (opts.stdout || opts.format) {
        const exported = swarmEngineAdapter.exportSpec!(manifest, picked.workflow, { format: opts.format ?? "json" });
        if (!exported.ok) return fail(opts, exported.errors);
        if (opts.json) writeJson({ ok: true, ...exported.spec });
        else writeText(exported.spec.content);
        return;
      }
      const result = await exportSquadSwarmBundle(manifest, picked.workflow, {
        ...(opts.runId?.trim() ? { runId: opts.runId.trim() } : {}),
        ...(opts.monitor ? { monitor: true } : {}),
      });
      if (!result.ok) return fail(opts, result.errors);
      if (opts.json) {
        writeJson({ ok: true, runId: result.runId, runDir: result.runDir, files: result.files, launch: result.launch, warnings: result.warnings });
        return;
      }
      api.logger.info(`wrote swarm run ${result.runId} to ${result.runDir}`);
      api.logger.info(`workers: ${result.launch.workers.map((worker) => worker.name).join(", ")}; threads: ${result.launch.threads}${result.launch.verifier ? `; verifier: ${result.launch.verifier}` : ""}`);
      api.logger.info(`next: give brief.md to a Swarm-capable lead, save its board as events.jsonl, then \`swarm sync --squad ${manifest.id} --run ${result.runId}\``);
    });

  swarm
    .command("sync")
    .description("Fold a Swarm run's board transcript back into thread, worker and step status")
    .requiredOption("--squad <id>", "Squad id in the squads home")
    .requiredOption("--run <id-or-dir>", "Run id under the squad's swarms directory, or a run directory")
    .option("--json", "Print JSON", false)
    .action(async (opts: SwarmOptions) => {
      const { manifest } = await loadManifest({ squad: opts.squad }, registry);
      const target = runTarget(manifest, opts.run!);
      if ("errors" in target) return fail(opts, target.errors);
      const result = await ingestSwarmRun(manifest, target.dir, { persist: true });
      if (!result.ok) return fail(opts, result.errors);
      if (opts.json) {
        const { plan: _plan, rosterWorkers: _roster, ...state } = result.state;
        writeJson({ ok: true, statePath: result.statePath, squad: result.squad, state });
        return;
      }
      writeText(formatSwarmState(result.state, result.squad));
    });

  swarm
    .command("status")
    .description("Show one Swarm run's status without saving, or list the squad's runs")
    .requiredOption("--squad <id>", "Squad id in the squads home")
    .option("--run <id-or-dir>", "Run id or run directory; omit to list runs")
    .option("--json", "Print JSON", false)
    .action(async (opts: SwarmOptions) => {
      const { manifest } = await loadManifest({ squad: opts.squad }, registry);
      if (!opts.run?.trim()) {
        const runs = await listSwarmRuns(manifest.sharedDir);
        if (opts.json) writeJson({ ok: true, squad: manifest.id, runs });
        else if (!runs.length) api.logger.info(`no swarm runs for squad ${manifest.id}`);
        else for (const run of runs) api.logger.info(`${run.runId}${run.workflowId ? ` (${run.workflowId})` : ""}${run.synced ? " [synced]" : ""}`);
        return;
      }
      const target = runTarget(manifest, opts.run);
      if ("errors" in target) return fail(opts, target.errors);
      const result = await readSwarmState(manifest.sharedDir, target.dir, { artifactDirs: [manifest.sharedDir], mounts: [{ from: manifest.sharedMount, to: manifest.sharedDir }] });
      if (!result.ok) return fail(opts, result.errors);
      if (opts.json) {
        const { plan: _plan, rosterWorkers: _roster, ...state } = result.state;
        writeJson({ ok: true, state });
        return;
      }
      writeText(formatSwarmState(result.state));
    });
}
