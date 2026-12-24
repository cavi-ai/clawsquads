// Built-in WorkflowEngineAdapter that executes waves directly via OpenClaw agent sessions
// with zero Workboard dependency (works natively on OpenShell, Docker, Podman, or host).
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { listProjects, type SquadManifest, type SquadWorkflow } from "../../manifest/squad-manifest.js";
import { computeWaves, workboardDependencyErrors } from "../../tab-rules/workflow-waves.js";
import { createInternalBoardPort, resolveBoardAdapterId } from "../../workboard/adapters/index.js";
import { resumeDirectWorkflow, runDirectWorkflow } from "../direct/direct-runner.js";
import type {
  WorkflowEngineAdapter,
  WorkflowEngineCompatibility,
  WorkflowEngineResumeContext,
  WorkflowEngineRunContext,
  WorkflowEngineRunResult,
  WorkflowEngineValidation,
} from "../engine-adapter.js";

function validateDirectWorkflow(manifest: SquadManifest, workflow: SquadWorkflow): WorkflowEngineValidation {
  const ephemeralIds = new Set(manifest.ephemerals.map((entry) => entry.id));
  const errors = workboardDependencyErrors(workflow.steps, ephemeralIds);
  if (workflow.project && !listProjects(manifest).some((entry) => entry.id === workflow.project)) {
    errors.push(`workflow ${JSON.stringify(workflow.id)} names unknown project ${JSON.stringify(workflow.project)}`);
  }
  let waves: string[][];
  try {
    waves = computeWaves(workflow.steps);
  } catch (error) {
    return { ok: false, errors: [formatErrorMessage(error)] };
  }
  if (workflow.steps.length === 0) {
    errors.push(`workflow ${JSON.stringify(workflow.id)} has no steps`);
  }
  if (errors.length) return { ok: false, errors };
  const stepById = new Map(workflow.steps.map((step) => [step.id, step]));
  const runnableSteps = waves.flat().filter((id) => !ephemeralIds.has(stepById.get(id)!.runner));
  const approvalSteps = runnableSteps.filter((id) => Boolean(stepById.get(id)?.approval));
  const warnings = workflow.steps
    .filter((step) => ephemeralIds.has(step.runner))
    .map((step) => `step ${JSON.stringify(step.id)} uses ephemeral profile ${JSON.stringify(step.runner)} and runs manually`);
  return { ok: true, waves, approvalSteps, runnableSteps, ...(warnings.length ? { warnings } : {}) };
}

export const directEngineAdapter: WorkflowEngineAdapter = {
  id: "direct",
  label: "Direct (OpenClaw Agents)",
  description: "Runs workflow waves directly via OpenClaw agent sessions without Workboard cards (works on OpenShell, Docker, Podman, or host).",
  capabilities: {
    parallel: true,
    approvalGates: true,
    resume: true,
  },
  validate: validateDirectWorkflow,
  compatibility(): WorkflowEngineCompatibility {
    return { compatible: true };
  },
  async run(ctx: WorkflowEngineRunContext): Promise<WorkflowEngineRunResult> {
    const run = ctx.run ?? ctx.panelDeps?.run;
    if (!run) {
      return { ok: false, engine: "direct", errors: ["direct engine requires run"] };
    }
    const callGateway = ctx.callGateway ?? ctx.panelDeps?.callGateway;
    const hostConfig = ctx.hostConfig ?? ctx.panelDeps?.readHostConfig?.();
    const board =
      ctx.board ??
      ctx.panelDeps?.workboard ??
      (resolveBoardAdapterId(ctx.manifest, hostConfig) === "internal"
        ? createInternalBoardPort({ run, callGateway, hostConfig, stateDir: ctx.panelDeps?.boardStateDir })
        : undefined);
    const res = await runDirectWorkflow({
      manifest: ctx.manifest,
      workflow: ctx.workflow,
      run,
      callGateway,
      hostConfig,
      board,
      stateDir: ctx.stateDir,
    });
    if (!res.ok) return { ok: false, engine: "direct", errors: res.errors };
    return { ...res };
  },
  async resume(ctx: WorkflowEngineResumeContext): Promise<WorkflowEngineRunResult> {
    const run = ctx.run ?? ctx.panelDeps?.run;
    if (!run) {
      return { ok: false, engine: "direct", errors: ["direct engine resume requires run"] };
    }
    const runId = typeof ctx.args?.runId === "string" ? ctx.args.runId.trim() : "";
    if (!runId) {
      return { ok: false, engine: "direct", errors: ["direct engine resume requires runId"] };
    }
    const callGateway = ctx.callGateway ?? ctx.panelDeps?.callGateway;
    const hostConfig = ctx.hostConfig ?? ctx.panelDeps?.readHostConfig?.();
    const board =
      ctx.board ??
      ctx.panelDeps?.workboard ??
      (resolveBoardAdapterId(ctx.manifest, hostConfig) === "internal"
        ? createInternalBoardPort({ run, callGateway, hostConfig, stateDir: ctx.panelDeps?.boardStateDir })
        : undefined);
    const res = await resumeDirectWorkflow({
      manifest: ctx.manifest,
      workflow: ctx.workflow,
      runId,
      stepId: ctx.stepId,
      approved: ctx.approved,
      run,
      callGateway,
      hostConfig,
      board,
      stateDir: ctx.stateDir,
    });
    if (!res.ok) return { ok: false, engine: "direct", errors: res.errors };
    return { ...res };
  },
};
