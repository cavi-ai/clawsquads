import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import {
  listFirstClassMembers,
  listProjects,
  listSharedMembers,
  type SquadManifest,
  type SquadWorkflow,
  type SquadWorkflowStep,
} from "../../manifest/squad-manifest.js";
import { computeWaves, workboardDependencyErrors } from "../../tab-rules/workflow-waves.js";
import type { WorkflowEngineValidation } from "../engine-adapter.js";

export function isDirectApprovalStep(step: SquadWorkflowStep, ephemeralIds: ReadonlySet<string>): boolean {
  return Boolean(step.approval) && !ephemeralIds.has(step.runner);
}

/** Dry run, initial dispatch and approval all check the same graph and roster. */
export function validateDirectWorkflow(manifest: SquadManifest, workflow: SquadWorkflow): WorkflowEngineValidation {
  const ephemeralIds = new Set(manifest.ephemerals.map((profile) => profile.id));
  const errors = workboardDependencyErrors(workflow.steps, ephemeralIds);
  if (workflow.steps.length === 0) errors.push(`workflow ${JSON.stringify(workflow.id)} has no steps`);
  const standing = new Set([...listFirstClassMembers(manifest), ...listSharedMembers(manifest)].map(member => member.id));
  for (const step of workflow.steps) {
    if (!standing.has(step.runner) && !ephemeralIds.has(step.runner)) {
      errors.push(`step ${JSON.stringify(step.id)} names unknown runner ${JSON.stringify(step.runner)} in squad ${manifest.id}`);
    }
  }
  if (workflow.project && !listProjects(manifest).some((entry) => entry.id === workflow.project)) {
    errors.push(`workflow ${JSON.stringify(workflow.id)} names unknown project ${JSON.stringify(workflow.project)}`);
  }
  const isolationError = directProjectIsolationError(manifest, workflow);
  if (isolationError) errors.push(isolationError);
  if (errors.length) return { ok: false, errors };
  let waves: string[][];
  try {
    waves = computeWaves(workflow.steps);
  } catch (error) {
    return { ok: false, errors: [formatErrorMessage(error)] };
  }
  const stepById = new Map(workflow.steps.map((step) => [step.id, step]));
  const stepOrder = waves.flat();
  const runnableSteps = stepOrder.filter((id) => !ephemeralIds.has(stepById.get(id)!.runner));
  const approvalSteps = stepOrder.filter((id) => isDirectApprovalStep(stepById.get(id)!, ephemeralIds));
  const warnings = workflow.steps
    .filter((step) => ephemeralIds.has(step.runner))
    .map((step) => `step ${JSON.stringify(step.id)} uses ephemeral profile ${JSON.stringify(step.runner)} and runs manually`);
  return { ok: true, waves, approvalSteps, runnableSteps, ...(warnings.length ? { warnings } : {}) };
}

export function directProjectIsolationError(manifest: SquadManifest, workflow: SquadWorkflow): string | undefined {
  const project = workflow.project && listProjects(manifest).find((entry) => entry.id === workflow.project);
  if (project && project.isolate === "worktree") {
    return `Project ${JSON.stringify(project.id)} requires worktree isolation. Use the Workboard workflow engine for this project.`;
  }
}
