// Built-in WorkflowEngineAdapter for the embedded `@clawdbot/lobster/core` pipeline runtime.
import type { SquadManifest, SquadWorkflow } from "../../manifest/squad-manifest.js";
import { shouldBypassWorkboardForWorkflow } from "../../workboard/dispatch-confinement.js";
import { validateSquadPipeline } from "../lobster/lobster-pipeline.js";
import { resumeSquadLobsterWorkflow, runSquadLobsterWorkflow } from "../lobster/lobster-runner.js";
import type {
  WorkflowEngineAdapter,
  WorkflowEngineCompatibility,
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
  options?: { hostConfig?: unknown },
): { ok: true; spec: WorkflowEngineExport } | { ok: false; errors: string[] } {
  const { bypass: direct } = shouldBypassWorkboardForWorkflow(manifest, workflow, options?.hostConfig);
  const checked = validateSquadPipeline(manifest, workflow, { direct });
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
  compatibility(): WorkflowEngineCompatibility {
    return { compatible: true };
  },
  exportSpec: exportLobster,
  async run(ctx: WorkflowEngineRunContext): Promise<WorkflowEngineRunResult> {
    const run = ctx.run ?? ctx.panelDeps?.run;
    const callGateway = ctx.callGateway ?? ctx.panelDeps?.callGateway;
    const ledger = ctx.panelDeps?.ledger ?? (ctx.args?.ledger as import("../../ledger/ledger-types.js").LedgerStatus & import("../../ledger/ledger-types.js").WorkflowApprovalPort | undefined);
    const gatewayUrl = typeof ctx.args?.gatewayUrl === "string" ? ctx.args.gatewayUrl : undefined;
    const gatewayToken = typeof ctx.args?.gatewayToken === "string" ? ctx.args.gatewayToken : undefined;
    const res = await runSquadLobsterWorkflow({
      manifest: ctx.manifest,
      manifestPath: ctx.manifestPath ?? ctx.panelDeps?.manifestPath,
      registry: ctx.squadRegistry ?? ctx.panelDeps?.registry,
      workflow: ctx.workflow,
      args: ctx.args,
      gatewayUrl,
      gatewayToken,
      hostConfig: ctx.hostConfig ?? ctx.panelDeps?.readHostConfig?.(),
      env: ctx.env,
      signal: ctx.signal,
      stateDir: ctx.stateDir,
      board: ctx.board ?? ctx.panelDeps?.workboard,
      ...(run ? { approvals: { run, callGateway, ledger } } : {}),
      ...(ctx.panelDeps?.lobsterRuntime ? { runtime: ctx.panelDeps.lobsterRuntime } : {}),
    });
    if (!res.ok) return { ok: false, engine: "lobster", errors: res.errors };
    return { ...res, engine: "lobster", workflowId: ctx.workflow.id };
  },
  async resume(ctx: WorkflowEngineResumeContext): Promise<WorkflowEngineRunResult> {
    const cancel = ctx.args?.cancel === true;
    const run = ctx.run ?? ctx.panelDeps?.run;
    const callGateway = ctx.callGateway ?? ctx.panelDeps?.callGateway;
    const ledger = ctx.panelDeps?.ledger ?? (ctx.args?.ledger as import("../../ledger/ledger-types.js").LedgerStatus & import("../../ledger/ledger-types.js").WorkflowApprovalPort | undefined);
    const gatewayUrl = typeof ctx.args?.gatewayUrl === "string" ? ctx.args.gatewayUrl : undefined;
    const gatewayToken = typeof ctx.args?.gatewayToken === "string" ? ctx.args.gatewayToken : undefined;
    const res = await resumeSquadLobsterWorkflow({
      manifest: ctx.manifest,
      registry: ctx.squadRegistry ?? ctx.panelDeps?.registry,
      workflowId: typeof ctx.args?.workflowId === "string" ? ctx.args.workflowId.trim() : undefined,
      token: ctx.token,
      approvalId: ctx.approvalId,
      approve: ctx.approved,
      cancel,
      gatewayUrl,
      gatewayToken,
      hostConfig: ctx.hostConfig ?? ctx.panelDeps?.readHostConfig?.(),
      env: ctx.env,
      signal: ctx.signal,
      stateDir: ctx.stateDir,
      board: ctx.board ?? ctx.panelDeps?.workboard,
      ...(run ? { approvals: { run, callGateway, ledger } } : {}),
      ...(ctx.panelDeps?.lobsterRuntime ? { runtime: ctx.panelDeps.lobsterRuntime } : {}),
    });
    if (!res.ok) return { ok: false, engine: "lobster", errors: res.errors };
    return { ...res, engine: "lobster" };
  },
};
