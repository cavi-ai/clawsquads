// Built-in WorkflowEngineAdapter for OpenClaw Workboard card-based execution.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { listProjects, type SquadManifest, type SquadWorkflow } from "../../manifest/squad-manifest.js";
import { computeWaves, workboardDependencyErrors } from "../../tab-rules/workflow-waves.js";
import { resolveBoardAdapterId } from "../../workboard/adapters/index.js";
import { shouldBypassWorkboardForWorkflow } from "../../workboard/dispatch-confinement.js";
import { runWorkflowApprove, runWorkflowStart } from "../workboard-workflow.js";
import type {
  WorkflowEngineAdapter,
  WorkflowEngineCompatibility,
  WorkflowEngineResumeContext,
  WorkflowEngineRunContext,
  WorkflowEngineRunResult,
  WorkflowEngineValidation,
} from "../engine-adapter.js";

function validateWorkboardWorkflow(manifest: SquadManifest, workflow: SquadWorkflow): WorkflowEngineValidation {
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
  const warnings: string[] = [];
  for (const step of workflow.steps) {
    if (ephemeralIds.has(step.runner)) {
      warnings.push(`step ${JSON.stringify(step.id)} uses ephemeral profile ${JSON.stringify(step.runner)} and runs manually outside Workboard`);
    }
  }
  return {
    ok: true,
    waves,
    approvalSteps,
    runnableSteps,
    ...(warnings.length ? { warnings } : {}),
  };
}

export const workboardEngineAdapter: WorkflowEngineAdapter = {
  id: "workboard",
  label: "OpenClaw Workboard",
  description: "Creates linked Workboard cards for standing members and holds gated steps until approved.",
  capabilities: {
    parallel: true,
    approvalGates: true,
    resume: true,
  },
  validate: validateWorkboardWorkflow,
  compatibility(manifest: SquadManifest, workflow: SquadWorkflow, hostConfig: unknown): WorkflowEngineCompatibility {
    if (resolveBoardAdapterId(manifest, hostConfig) === "internal") {
      return { compatible: true };
    }
    const bypass = shouldBypassWorkboardForWorkflow(manifest, workflow, hostConfig);
    if (!bypass.bypass) return { compatible: true };
    const message =
      bypass.reason === "workboard-disabled"
        ? "Workboard plugin is disabled; use direct, lobster, or internal board."
        : `Restricted Workboard cards are not supported on OpenShell runners (${bypass.runners.join(", ")}); use direct, lobster, or internal board.`;
    return {
      compatible: false,
      reason: bypass.reason,
      warnings: [message],
      fallbackEngine: "direct",
    };
  },
  async run(ctx: WorkflowEngineRunContext): Promise<WorkflowEngineRunResult> {
    if (!ctx.panelDeps) {
      return { ok: false, engine: "workboard", errors: ["workboard engine requires panelDeps (run, createLinkedCard, ledger)"] };
    }
    const res = await runWorkflowStart(ctx.panelDeps, ctx.manifest, {
      ...(ctx.args ?? {}),
      workflowId: ctx.workflow.id,
    });
    if (!res.ok) return { ok: false, engine: "workboard", errors: res.errors };
    const pending = Array.isArray(res.pendingApprovals) && res.pendingApprovals.length > 0;
    return { ...res, engine: "workboard", status: pending ? "needs_approval" : "ok" };
  },
  async resume(ctx: WorkflowEngineResumeContext): Promise<WorkflowEngineRunResult> {
    if (!ctx.panelDeps) {
      return { ok: false, engine: "workboard", errors: ["workboard engine resume requires panelDeps"] };
    }
    if (!ctx.stepId) {
      return { ok: false, engine: "workboard", errors: ["workboard engine resume requires stepId"] };
    }
    const res = await runWorkflowApprove(ctx.panelDeps, ctx.manifest, {
      ...(ctx.args ?? {}),
      workflowId: ctx.workflow.id,
      stepId: ctx.stepId,
    }, ctx.approved);
    if (!res.ok) return {
      ok: false, engine: "workboard", errors: res.errors,
      ...(res.discardConfirmationRequired ? { discardConfirmationRequired: true } : {}),
    };
    const pending = Array.isArray(res.pendingApprovals) && res.pendingApprovals.length > 0;
    return { ...res, engine: "workboard", status: ctx.approved ? (pending ? "needs_approval" : "ok") : "cancelled" };
  },
};
