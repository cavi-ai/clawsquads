// Agent tools for the Swarm bridge: `squad_swarm_export` writes a swarm-plan-v1 run for the caller's
// squad, `squad_swarm_sync` folds that run's board back into thread, worker and step status. Both
// answer from the caller's own squad, found via `ctx.agentId`, and take a run id, never a path.
import { Type } from "typebox";
import type { OpenClawPluginApi } from "../../api.js";
import { listWorkflows, type SquadManifest } from "../manifest/squad-manifest.js";
import { notAMemberMessage, type SquadRouter } from "../squad/squad-registry.js";
import { formatSwarmState } from "./swarm-format.js";
import { resolveSwarmRunDir } from "./swarm-paths.js";
import { exportSquadSwarmBundle, ingestSwarmRun, listSwarmRuns } from "./swarm-sync.js";

type ToolResult = { content: { type: "text"; text: string }[]; details: Record<string, unknown> };

const reply = (text: string, details: Record<string, unknown> = {}): ToolResult => ({ content: [{ type: "text", text }], details });

function squadOrReply(router: SquadRouter, agentId: string | undefined): { manifest: SquadManifest } | { reply: ToolResult } {
  const manifest = router.squadFor(agentId);
  if (manifest) return { manifest };
  const squads = router.squadIds();
  return { reply: reply(notAMemberMessage(agentId, squads), { squad: null, squads }) };
}

export function registerSwarmTools(api: OpenClawPluginApi, deps: { router: SquadRouter }): void {
  const { router } = deps;

  api.registerTool(
    (ctx) => ({
      name: "squad_swarm_export",
      label: "Squad swarm export",
      description:
        "Export one of your squad's workflows as a swarm-plan-v1 run (plan, worker roster with a read-only verifier, profiles, coordinator brief) under the shared swarms directory, ready for a Swarm-capable lead. Returns the run id to sync later.",
      parameters: Type.Object({
        workflow: Type.Optional(Type.String({ description: "Workflow id; optional when the squad has exactly one workflow." })),
        runId: Type.Optional(Type.String({ description: "Run id (lowercase letters, digits, - or _). Defaults to the workflow id plus a timestamp." })),
        monitor: Type.Optional(Type.Boolean({ description: "Also add a read-only monitor worker that nudges the lead when the board stalls." })),
      }),
      async execute(_toolCallId, params) {
        const squad = squadOrReply(router, ctx.agentId);
        if ("reply" in squad) return squad.reply;
        const { manifest } = squad;
        const input = params as { workflow?: string; runId?: string; monitor?: boolean };
        const workflows = listWorkflows(manifest);
        const workflow = input.workflow?.trim()
          ? workflows.find((entry) => entry.id === input.workflow!.trim())
          : workflows.length === 1 ? workflows[0] : undefined;
        if (!workflow) {
          const ids = workflows.map((entry) => entry.id);
          return reply(ids.length ? `Name the workflow to export. Choose from ${ids.join(", ")}.` : `Squad ${manifest.id} has no workflows to export.`, { exported: false, workflows: ids });
        }
        const result = await exportSquadSwarmBundle(manifest, workflow, {
          ...(input.runId?.trim() ? { runId: input.runId.trim() } : {}),
          ...(input.monitor ? { monitor: true } : {}),
        });
        if (!result.ok) return reply(`Swarm export failed: ${result.errors.join("; ")}`, { exported: false, errors: result.errors });
        const text = [
          `Exported workflow ${workflow.id} as swarm run ${result.runId}: ${result.launch.workers.length} worker(s), ${result.launch.threads} thread(s)${result.launch.verifier ? `, verifier @${result.launch.verifier}` : ""}.`,
          `Give brief.md in the swarms/${result.runId}/ folder of your shared directory to a Swarm-capable lead. Save its board to events.jsonl there, then call squad_swarm_sync with run "${result.runId}".`,
        ].join("\n");
        return reply(text, { exported: true, runId: result.runId, launch: result.launch, warnings: result.warnings });
      },
    }),
    { name: "squad_swarm_export" },
  );

  api.registerTool(
    (ctx) => ({
      name: "squad_swarm_sync",
      label: "Squad swarm sync",
      description:
        "Fold an exported swarm run's board transcript (events.jsonl) back into your squad: per-thread and per-worker status (working, waiting, done, blocked), steps awaiting approval, and the screenshot timeline. Unsafe screenshot paths are refused.",
      parameters: Type.Object({
        run: Type.Optional(Type.String({ description: "Run id from squad_swarm_export; optional when the squad has exactly one run." })),
      }),
      async execute(_toolCallId, params) {
        const squad = squadOrReply(router, ctx.agentId);
        if ("reply" in squad) return squad.reply;
        const { manifest } = squad;
        const runs = await listSwarmRuns(manifest.sharedDir);
        const requested = (params as { run?: string }).run?.trim() || (runs.length === 1 ? runs[0]!.runId : "");
        if (!requested) {
          const ids = runs.map((entry) => entry.runId);
          return reply(ids.length ? `Name the run to sync. Choose from ${ids.join(", ")}.` : "There are no swarm runs yet; call squad_swarm_export first.", { synced: false, runs: ids });
        }
        const dir = resolveSwarmRunDir(manifest.sharedDir, requested);
        if (!dir.ok) return reply(`Swarm sync refused: ${dir.errors.join("; ")}`, { synced: false, errors: dir.errors });
        const result = await ingestSwarmRun(manifest, dir.path, { persist: true });
        if (!result.ok) return reply(`Swarm sync failed: ${result.errors.join("; ")}`, { synced: false, errors: result.errors });
        const { plan: _plan, rosterWorkers: _roster, ...state } = result.state;
        return reply(formatSwarmState(result.state, result.squad), { synced: true, runId: state.runId, state, squad: result.squad });
      },
    }),
    { name: "squad_swarm_sync" },
  );
}
