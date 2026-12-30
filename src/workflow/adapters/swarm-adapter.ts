// Built-in WorkflowEngineAdapter for Swarm: compiles a squad workflow into a canonical `swarm-plan-v1`
// bundle (plan, worker roster, profiles, coordinator brief) that any Swarm-capable harness or ACP
// lead can launch. `run` materializes the bundle under `<sharedDir>/swarms/<runId>/`; the board
// comes back through `squad_swarm_sync` / `clawsquads swarm sync`.
import { renderSwarmBrief } from "../../swarm/swarm-brief.js";
import { compileSwarmBundle, SWARM_PLAN_SCHEMA, swarmExportRestrictions, validateSwarmWorkflow } from "../../swarm/swarm-plan.js";
import { defaultSwarmRunId, exportSquadSwarmBundle } from "../../swarm/swarm-sync.js";
import type { SquadManifest, SquadWorkflow } from "../../manifest/squad-manifest.js";
import type {
  WorkflowEngineAdapter,
  WorkflowEngineCompatibility,
  WorkflowEngineExport,
  WorkflowEngineRunContext,
  WorkflowEngineRunResult,
} from "../engine-adapter.js";

function exportSwarm(
  manifest: SquadManifest,
  workflow: SquadWorkflow,
  options?: { format?: string },
): { ok: true; spec: WorkflowEngineExport } | { ok: false; errors: string[] } {
  const format = (options?.format ?? "json").trim().toLowerCase();
  if (format !== "json" && format !== "markdown" && format !== "md") {
    return { ok: false, errors: [`unknown swarm export format ${JSON.stringify(format)}; use json or markdown`] };
  }
  const compiled = compileSwarmBundle(manifest, workflow, { runId: defaultSwarmRunId(workflow.id) });
  if (!compiled.ok) return compiled;
  const { bundle } = compiled;
  const shape = { waves: bundle.waves, approvalSteps: bundle.approvalSteps, runnableSteps: bundle.runnableSteps };
  if (format === "json") {
    const content = `${JSON.stringify({ schema: SWARM_PLAN_SCHEMA, plan: bundle.plan, workers: bundle.workers, profiles: bundle.profiles }, null, 2)}\n`;
    return { ok: true, spec: { engine: "swarm", format: "json", filename: `${workflow.id}.swarm-plan.json`, content, ...shape } };
  }
  return { ok: true, spec: { engine: "swarm", format: "markdown", filename: `${workflow.id}.swarm-brief.md`, content: renderSwarmBrief(bundle), ...shape } };
}

export const swarmEngineAdapter: WorkflowEngineAdapter = {
  id: "swarm",
  label: "Swarm",
  description: "Compiles workflows to a swarm-plan-v1 bundle (threads, worker roster, verifier, brief) for any Swarm-capable lead and syncs the board back.",
  capabilities: {
    parallel: true,
    approvalGates: false,
    resume: false,
    exportFormat: SWARM_PLAN_SCHEMA,
  },
  validate: validateSwarmWorkflow,
  compatibility(manifest, workflow): WorkflowEngineCompatibility {
    const errors = swarmExportRestrictions(manifest, workflow);
    return errors.length ? { compatible: false, reason: errors.join("; ") } : { compatible: true };
  },
  exportSpec: exportSwarm,
  async run(ctx: WorkflowEngineRunContext): Promise<WorkflowEngineRunResult> {
    const runId = typeof ctx.args?.runId === "string" && ctx.args.runId.trim() ? ctx.args.runId.trim() : undefined;
    const res = await exportSquadSwarmBundle(ctx.manifest, ctx.workflow, {
      ...(runId ? { runId } : {}),
      ...(ctx.args?.monitor === true ? { monitor: true } : {}),
    });
    if (!res.ok) return { ok: false, engine: "swarm", errors: res.errors };
    return {
      ok: true,
      engine: "swarm",
      status: "exported",
      workflowId: ctx.workflow.id,
      runId: res.runId,
      runDir: res.runDir,
      files: res.files,
      launch: res.launch,
      ...(res.warnings.length ? { warnings: res.warnings } : {}),
      message: `Swarm bundle written. Hand brief.md to a Swarm-capable lead, then sync with \`openclaw clawsquads swarm sync --squad ${ctx.manifest.id} --run ${res.runId}\`.`,
    };
  },
};
