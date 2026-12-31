// Panel actions for workflow grading, optional operator ratings/comments, and applying
// impartial auditor suggestions through skill_workshop or pending workflow proposals.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { runWorkflowAudit } from "../../../audit/workflow-auditor.js";
import { compareWorkflowGrades } from "../../../audit/workflow-trends.js";
import { listFirstClassMembers, listWorkflows, type SquadManifest, type SquadWorkflow } from "../../../manifest/squad-manifest.js";
import { removedApprovalSteps } from "../../../workflow/workflow-apply.js";
import { validateWorkflowProposal, workflowProposalId } from "../../../workflow/workflow-proposals.js";
import { workflowRevision } from "../../../workflow/workflow-run.js";
import { str } from "../../../actions/helpers.js";
import type { PanelActionDeps, PanelActionResult } from "../../../actions/types.js";
import { runWorkflowPropose } from "../../../actions/workflow-actions.js";
import { teachMemberSkill } from "./scan-and-workshop-actions.js";

export async function runWorkflowGradeAction(
  deps: PanelActionDeps,
  manifest: SquadManifest,
  args: Record<string, unknown>,
): Promise<PanelActionResult> {
  const workflowId = str(args.workflowId)?.trim();
  if (!workflowId) return { ok: false, errors: ["workflow-grade needs workflowId"] };
  const workflow = listWorkflows(manifest).find((wf) => wf.id === workflowId);
  if (!workflow) {
    return { ok: false, errors: [`no workflow ${JSON.stringify(workflowId)} in squad ${manifest.id}`] };
  }
  if (!deps.ledger) {
    return { ok: false, errors: ["ledger unavailable"] };
  }
  const runNumber = args.runNumber;
  if (runNumber !== undefined && (typeof runNumber !== "number" || !Number.isSafeInteger(runNumber) || runNumber < 1)) {
    return { ok: false, errors: ["runNumber must be a positive whole number"] };
  }
  const explicitModel = str(args.auditorModel)?.trim() || undefined;
  const res = await runWorkflowAudit(
    { run: deps.run, ledger: deps.ledger, registry: deps.registry, now: deps.now, hostConfig: deps.readHostConfig?.(), callGateway: deps.callGateway },
    {
      manifest,
      workflow,
      manifestPath: deps.manifestPath,
      runNumber,
      explicitModel,
      trigger: "on-demand",
    },
  );
  if (!res.ok) return { ok: false, errors: res.errors };
  return { ok: true, grade: res.grade, selection: res.selection, trend: res.trend };
}

export async function runWorkflowRateAction(
  deps: PanelActionDeps,
  manifest: SquadManifest,
  args: Record<string, unknown>,
): Promise<PanelActionResult> {
  const gradeId = str(args.gradeId)?.trim();
  if (!gradeId) return { ok: false, errors: ["workflow-rate needs gradeId"] };
  const ledger = deps.ledger;
  if (!ledger || ledger.unavailable) {
    return { ok: false, errors: [`workflow rating unavailable: ${ledger?.unavailable ?? "no ledger"}`] };
  }
  const existing = ledger.getWorkflowGrade(gradeId);
  if (!existing || existing.squad !== manifest.id) {
    return { ok: false, errors: [`no workflow grade ${JSON.stringify(gradeId)} in squad ${manifest.id}`] };
  }
  if (args.score === undefined && args.comment === undefined) {
    return { ok: false, errors: ["provide score (0-100) and/or comment"] };
  }
  const score =
    args.score === undefined ? undefined : args.score === null ? null : typeof args.score === "number" ? args.score : Number.NaN;
  const comment =
    args.comment === undefined ? undefined : args.comment === null ? null : typeof args.comment === "string" ? args.comment : undefined;
  if (args.comment !== undefined && args.comment !== null && typeof args.comment !== "string") {
    return { ok: false, errors: ["comment must be a string or null"] };
  }
  try {
    const updated = ledger.rateWorkflowGrade(gradeId, {
      score,
      comment,
      at: (deps.now ?? Date.now)(),
    });
    if (!updated) return { ok: false, errors: [`no workflow grade ${JSON.stringify(gradeId)}`] };
    const trend = compareWorkflowGrades(
      ledger.listWorkflowGrades({ squad: manifest.id, workflow: updated.workflow, limit: 50 }),
    );
    return { ok: true, grade: updated, trend };
  } catch (error) {
    return { ok: false, errors: [formatErrorMessage(error)] };
  }
}

export async function runGradeSuggestionAction(
  deps: PanelActionDeps,
  manifest: SquadManifest,
  args: Record<string, unknown>,
): Promise<PanelActionResult> {
  const gradeId = str(args.gradeId)?.trim();
  const suggestionId = str(args.suggestionId)?.trim();
  const decision = args.decision;
  if (!gradeId || !suggestionId || (decision !== "apply" && decision !== "dismiss")) {
    return { ok: false, errors: ["grade-suggestion needs gradeId, suggestionId, and decision (apply|dismiss)"] };
  }
  const ledger = deps.ledger;
  if (!ledger || ledger.unavailable) {
    return { ok: false, errors: [`workflow grade store unavailable: ${ledger?.unavailable ?? "no ledger"}`] };
  }
  const grade = ledger.getWorkflowGrade(gradeId);
  if (!grade || grade.squad !== manifest.id) {
    return { ok: false, errors: [`no workflow grade ${JSON.stringify(gradeId)} in squad ${manifest.id}`] };
  }
  const suggestion = grade.suggestions.find((s) => s.id === suggestionId);
  if (!suggestion) {
    return { ok: false, errors: [`no suggestion ${JSON.stringify(suggestionId)} on grade ${gradeId}`] };
  }
  if (suggestion.status === "applying") {
    return { ok: false, errors: ["This suggestion is being applied."] };
  }
  if (suggestion.status !== "pending") {
    return { ok: false, errors: ["This suggestion has already been decided."] };
  }
  if (decision === "dismiss") {
    const updated = ledger.setGradeSuggestionStatus(gradeId, suggestionId, "dismissed");
    if (!updated) return { ok: false, errors: ["This suggestion has already been decided."] };
    return { ok: true, decision, grade: updated };
  }

  const operatorNote = [
    ...(grade.userScore !== undefined ? [`Operator score: ${grade.userScore}/100`] : []),
    ...(grade.userComment ? [`Operator comment: ${grade.userComment}`] : []),
  ].join("\n");

  if (suggestion.kind === "skill_patch") {
    const member = suggestion.target;
    if (!listFirstClassMembers(manifest).some((m) => m.id === member)) {
      return { ok: false, errors: ["The suggested skill change has no matching squad member."] };
    }
    const evidence = [
      `Impartial audit (${grade.auditorModel}, score ${grade.overallScore}/100) for workflow ${grade.workflow} run #${grade.runNumber}.`,
      `Suggestion: ${suggestion.summary}`,
      `Rationale: ${suggestion.rationale}`,
      ...(operatorNote ? [operatorNote] : []),
    ].join("\n");
    const skillName = suggestion.skillName?.trim();
    if (!ledger.setGradeSuggestionStatus(gradeId, suggestionId, "applying")) {
      return { ok: false, errors: ["This suggestion has already been decided or is being applied."] };
    }
    let res: PanelActionResult;
    try {
      res = await teachMemberSkill(deps, manifest.id, member, {
        cardId: `${grade.workflow}-r${grade.runNumber}`,
        cardTitle: `Audit improvement: ${suggestion.summary}`,
        cardStatus: "review",
        goal: suggestion.summary,
        evidence,
        ...(skillName ? { skill: skillName } : { newSkill: { name: `${grade.workflow}-lessons`.slice(0, 48), description: suggestion.summary.slice(0, 140) } }),
      });
    } catch (error) {
      res = { ok: false, errors: [formatErrorMessage(error)] };
    }
    const updated = ledger.setGradeSuggestionStatus(gradeId, suggestionId, res.ok ? "applied" : "pending");
    if (!updated) return { ok: false, errors: ["Could not record the skill suggestion result."] };
    if (!res.ok) return res;
    return { ...res, decision, kind: suggestion.kind, member, grade: updated };
  }

  if (suggestion.kind === "workflow_patch") {
    if (!deps.workflowProposals) return { ok: false, errors: ["Workflow proposal storage is unavailable."] };
    const workflow = listWorkflows(manifest).find((wf) => wf.id === grade.workflow);
    if (!workflow) return { ok: false, errors: ["The workflow from this audit no longer exists."] };
    const sourceRevision = workflowRevision(workflow);
    if (grade.metrics.revision && sourceRevision !== grade.metrics.revision) {
      return { ok: false, errors: ["The audited workflow changed. Grade its latest run before proposing another revision."] };
    }
    const goal = [
      `Revise this workflow, preserving its goal, existing approvals and artifact handoffs: ${JSON.stringify(workflow)}`,
      `Impartial audit (${grade.auditorModel}, score ${grade.overallScore}/100): ${suggestion.summary}.`,
      `Rationale: ${suggestion.rationale}`,
      ...(operatorNote ? [operatorNote] : []),
    ].join("\n");
    const pending = (await deps.workflowProposals.list(manifest.id)).find(entry => entry.workflow.id === workflow.id);
    const proposed = await runWorkflowPropose(deps, manifest, { goal, ...(workflow.project ? { project: workflow.project } : {}) }, grade.auditorModel);
    if (!proposed.ok) return proposed;
    const latest = deps.getManifest();
    const current = latest && listWorkflows(latest).find(entry => entry.id === workflow.id);
    if (!latest || latest.id !== manifest.id || !current || workflowRevision(current) !== sourceRevision) {
      return { ok: false, errors: ["The audited workflow changed. Grade its latest run before proposing another revision."] };
    }
    const approvals = new Map(workflow.steps.map(step => [step.id, step.approval]));
    const steps = (proposed.proposal as SquadWorkflow).steps.map(({ approval: _approval, ...step }) => {
      const approval = approvals.get(step.id);
      return approval ? { ...step, approval } : step;
    });
    const validated = validateWorkflowProposal(latest, { ...workflow, steps }, deps.readHostConfig?.(), deps.registry);
    if (!validated.ok) return validated;
    const removed = removedApprovalSteps(workflow, validated.workflow);
    if (removed.length) {
      return { ok: false, errors: [`The proposed workflow removes or bypasses a required approval on ${removed.join(", ")}.`] };
    }
    if (workflowRevision(validated.workflow) === sourceRevision) {
      return { ok: false, errors: ["The proposed workflow does not change the current revision."] };
    }
    const stored = await deps.workflowProposals.put(manifest.id, validated.workflow, undefined,
      { gradeId, suggestionId, sourceRevision }, pending ? workflowProposalId(pending) : null);
    if (!stored.ok) return stored;
    const updated = ledger.getWorkflowGrade(gradeId);
    return { ok: true, proposal: stored.entry.workflow, decision, kind: suggestion.kind, grade: updated };
  }

  return { ok: false, errors: ["Apply this suggestion through the squad settings."] };
}
