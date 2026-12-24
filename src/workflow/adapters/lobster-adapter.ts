// Built-in WorkflowEngineAdapter for the embedded `@clawdbot/lobster/core` pipeline runtime.
import type { SquadManifest, SquadWorkflow } from "../../manifest/squad-manifest.js";
import { validateSquadPipeline } from "../lobster/lobster-pipeline.js";
import { resumeSquadLobsterWorkflow, runSquadLobsterWorkflow } from "../lobster/lobster-runner.js";
import type {
  WorkflowEngineAdapter,
  WorkflowEngineExport,
  WorkflowEngineResumeContext,
  WorkflowEngineRunContext,
  WorkflowEngineRunResult,
  WorkflowEngineValidation,
} from "../engine-adapter.js";

function validateLobster(manifest: SquadManifest, workflow: SquadWorkflow): WorkflowEngineValidation {
  const checked = validateSquadPipeline(manifest, workflow);
  if (!checked.ok) return { ok: false, errors: checked.errors };
  return {
    ok: true,
    waves: checked.waves,
    approvalSteps: checked.approvalSteps,
    runnableSteps: checked.runnableSteps,
  };
}

function exportLobster(
  manifest: SquadManifest,
  workflow: SquadWorkflow,
): { ok: true; spec: WorkflowEngineExport } | { ok: false; errors: string[] } {
  const checked = validateSquadPipeline(manifest, workflow);
  if (!checked.ok) return { ok: false, errors: checked.errors };
  return {
    ok: true,
    spec: {
      engine: "lobster",
      format: "yaml",
      filename: `${workflow.id}.lobster`,
      content: checked.yaml,
      waves: checked.waves,
      approvalSteps: checked.approvalSteps,
      runnableSteps: checked.runnableSteps,
    },
  };
}

export const lobsterEngineAdapter: WorkflowEngineAdapter = {
  id: "lobster",
  label: "Lobster Pipeline",
  description: "Compiles workflows to `.lobster` YAML pipelines with parallel waves and native approval checkpoints.",
  capabilities: {
    parallel: true,
    approvalGates: true,
    resume: true,
    exportFormat: "yaml",
  },
  validate: validateLobster,
  exportSpec: exportLobster,
  async run(ctx: WorkflowEngineRunContext): Promise<WorkflowEngineRunResult> {
    const res = await runSquadLobsterWorkflow({
      manifest: ctx.manifest,
      workflow: ctx.workflow,
      args: ctx.args,
      hostConfig: ctx.hostConfig ?? ctx.panelDeps?.readHostConfig?.(),
      env: ctx.env,
      signal: ctx.signal,
      ...(ctx.panelDeps ? { approvals: { run: ctx.panelDeps.run, ledger: ctx.panelDeps.ledger }, runtime: ctx.panelDeps.lobsterRuntime } : {}),
    });
    if (!res.ok) return { ok: false, engine: "lobster", errors: res.errors };
    return { ...res, engine: "lobster", workflowId: ctx.workflow.id };
  },
  async resume(ctx: WorkflowEngineResumeContext): Promise<WorkflowEngineRunResult> {
    const cancel = ctx.args?.cancel === true;
    const res = await resumeSquadLobsterWorkflow({
      manifest: ctx.manifest,
      token: ctx.token,
      approvalId: ctx.approvalId,
      approve: ctx.approved,
      cancel,
      hostConfig: ctx.hostConfig ?? ctx.panelDeps?.readHostConfig?.(),
      env: ctx.env,
      signal: ctx.signal,
      ...(ctx.panelDeps ? { approvals: { run: ctx.panelDeps.run, ledger: ctx.panelDeps.ledger }, runtime: ctx.panelDeps.lobsterRuntime } : {}),
    });
    if (!res.ok) return { ok: false, engine: "lobster", errors: res.errors };
    return { ...res, engine: "lobster" };
  },
};
