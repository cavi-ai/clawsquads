import { splitList } from "../../../../tab-rules/edit-model.js";
import { isTemporaryPath } from "../../../../tab-rules/workflow-path-repair.js";
import { SNAPSHOT, ago, coordinatorSessionKey, esc, sessionKeyLine, state } from "../core/01-squad-query.js";
import { kebab } from "../drawers/04-create-draft.js";
import { pendingWorkflowById } from "../squad/05b-away-recap-markup.js";
import { renderWorkflowStepRow } from "./07-render-scan-skills.js";
import { workflowProjectOf } from "./08-render-workflow-card.js";
import { clearErrors, errorsMarkup, setErrors } from "../forms/09-field-markup.js";
import { post, postJob, progressMarkup, readForm, setJobRef, toast } from "../core/11-read-form.js";
import { confirmDanger } from "../core/11c-danger-confirm.js";
import { poll, render } from "../drawers/12-first-drawer-control.js";
import { DIR_HINTS, dirBarMarkup } from "../core/13-loadout-set.js";
import { go, syncWfHash } from "../core/13b-on-browse-click.js";
/** The proposal review: state.workflowProposal's steps, each an editable renderWorkflowStepRow, plus a phase stepper bar
 * (one phase focused by default, with a Show all toggle) and inline agent refinement controls. Approve/Discard fire only on an explicit click. */
function renderWorkflowProposalReview() {
  var proposal = state.workflowProposal;
  var lockedIds = workflowLockedStepIds(proposal);
  var focusId = (state && state.workflowFocusStep) || (proposal.steps[0] && proposal.steps[0].id) || "";
  var focusValid = false;
  for (var fv = 0; fv < proposal.steps.length; fv++) {
    if (proposal.steps[fv].id === focusId) { focusValid = true; break; }
  }
  if (!focusValid && proposal.steps[0]) {
    focusId = proposal.steps[0].id;
    state.workflowFocusStep = focusId;
  } else if (!state.workflowFocusStep && focusId) {
    state.workflowFocusStep = focusId;
  }
  var showAll = !!(state && state.workflowShowAll);
  var pills = "";
  for (var s = 0; s < proposal.steps.length; s++) {
    var st = proposal.steps[s];
    var active = !showAll && st.id === focusId;
    var label = (s + 1) + " · " + (st.title || st.id).slice(0, 22);
    pills +=
      '<button type="button" class="wf-phase-pill' + (active ? " on" : "") + '" aria-pressed="' + active + '" data-wf-phase-select="' + esc(st.id) + '">' +
      (st.approval && st.approval.prompt ? "🔒 " : "") + esc(label) + "</button>";
  }
  var stepper =
    '<div class="wf-stepper" role="group" aria-label="Workflow phases">' + pills +
    '<div class="wf-stepper-meta">' +
    '<button type="button" class="btn ghost sm" data-wf-toggle-all="1">' + (showAll ? "Focus 1 phase" : "Show all") + "</button>" +
    '<button type="button" class="btn ghost sm" data-wf-step-add="1"' + (state.workflowSaveBusy || proposal.steps.length >= 32 ? " disabled" : "") + ">+ Phase</button>" +
    "</div></div>";
  var rows = "";
  for (var i = 0; i < proposal.steps.length; i++) rows += renderWorkflowStepRow(proposal.steps[i], i, proposal.steps, lockedIds);
  var pendingEntry = state.workflowPendingId ? pendingWorkflowById(state.workflowPendingId) : null;
  if (pendingEntry && pendingEntry.proposalId !== state.workflowPendingRevision) pendingEntry = null;
  var coordinatorId = (SNAPSHOT && SNAPSHOT.manifest && SNAPSHOT.manifest.coordinator && SNAPSHOT.manifest.coordinator.id) || (SNAPSHOT && SNAPSHOT.members && SNAPSHOT.members[0] && SNAPSHOT.members[0].id) || "coordinator";
  var refineBusy = !!(state && state.workflowRefineBusy);
  var wholeRefine =
    '<div class="wf-refine-bar wf-refine-bar--whole">' +
    '<input type="text" data-wf-refine-input="__all__" aria-label="Workflow refinement instructions" placeholder="Ask ' + esc(coordinatorId) + ' to revise the whole workflow…" value="' + esc((state.workflowRefineDrafts && state.workflowRefineDrafts.__all__) || "") + '"' + (refineBusy || state.workflowSaveBusy ? " disabled" : "") + ">" +
    '<button type="button" class="btn ghost sm" data-wf-refine-all="1"' + (refineBusy || state.workflowSaveBusy ? " disabled" : "") + ">" + (refineBusy ? "Revising…" : "Ask agent to revise") + "</button>" +
    "</div>";
  var reviewMetaParts = [];
  var inPlaceBanner = workflowInPlaceBanner(proposal);
  if (inPlaceBanner) reviewMetaParts.push(inPlaceBanner);
  if (pendingEntry) reviewMetaParts.push('<p class="dim wfpending-by">Submitted by ' + esc(pendingEntry.submittedBy || "an agent") + " " + ago(Date.parse(pendingEntry.submittedAt)) + ". Nothing is saved until you approve.</p>");
  if (proposal.goal) reviewMetaParts.push('<p class="wf-review-goal">' + esc(proposal.goal) + "</p>");
  if (workflowProjectOf(proposal)) reviewMetaParts.push('<p class="dim wf-review-project">Project: ' + esc(workflowProjectOf(proposal).name || proposal.project) + " — " + esc(workflowProjectOf(proposal).path) + "</p>");
  var reviewMeta = reviewMetaParts.length ? '<div class="wf-review-meta">' + reviewMetaParts.join("") + "</div>" : "";
  var wfDefaultRoot = (SNAPSHOT && SNAPSHOT.squad && SNAPSHOT.squad.workflowsDir) || (SNAPSHOT && SNAPSHOT.squad && SNAPSHOT.squad.sharedDir ? SNAPSHOT.squad.sharedDir + "/workflows" : "");
  var wfDirPlaceholder = wfDefaultRoot ? wfDefaultRoot + "/" + proposal.id : "";
  return (
    reviewMeta +
    '<div class="form"><div class="field"><span class="lbl">Workflow name (optional)</span><input data-f="wfName" value="' + esc(proposal.name || "") + '"></div>' +
    '<div class="field"><span class="lbl">Workflow folder (optional)</span><input data-f="wfDir" value="' + esc(proposal.dir || "") + '" placeholder="' + esc(wfDirPlaceholder) + '"><p class="dim">Organized into briefs/, inputs/, and runs/. Leave blank for default or browse to link a custom folder.</p>' + dirBarMarkup("wfDir", proposal.dir || "", DIR_HINTS) + "</div>" +
    stepper + rows + "</div>" +
    wholeRefine +
    sessionKeyLine(state.workflowSessionKey) +
    errorsMarkup("drawer") +
    '<div class="wf-drawer-actions">' +
    '<button type="button" class="btn" data-workflow-approve="1"' + (refineBusy || state.workflowSaveBusy ? " disabled" : "") + ">" + (state.workflowSaveBusy ? "Saving…" : "Approve and save") + "</button>" +
    (state.workflowPendingId
      ? '<button type="button" class="btn ghost" data-wfpending-reject="' + esc(state.workflowPendingId) + '"' + (state.workflowSaveBusy ? " disabled" : "") + ">Reject</button>" +
        '<button type="button" class="btn ghost" data-workflow-discard="1"' + (state.workflowSaveBusy ? " disabled" : "") + ">Close</button>"
      : '<button type="button" class="btn ghost" data-workflow-discard="1"' + (state.workflowSaveBusy ? " disabled" : "") + ">Discard</button>") +
    "</div>" + progressMarkup("workflow-save", "Saving the workflow", state.workflowSaveBusy)
  );
}
/** The whole /add=workflow drawer: the goal box (state.workflowProposal null) or the proposal review.
 * Ask disables the goal field and itself and names who is working while in flight. */
function workflowInPlaceBanner(proposal) {
  if (!state.workflowEditing) return "";
  var existing = ((SNAPSHOT && SNAPSHOT.manifest && SNAPSHOT.manifest.workflows) || []).find(function (w) { return w.id === proposal.id; });
  if (!existing) return "";
  var existingIds = Object.create(null);
  var existingSteps = existing.steps || [];
  for (var i = 0; i < existingSteps.length; i++) existingIds[existingSteps[i].id] = true;
  var added = 0;
  var kept = 0;
  var steps = proposal.steps || [];
  for (var j = 0; j < steps.length; j++) {
    if (existingIds[steps[j].id]) kept += 1;
    else added += 1;
  }
  return '<p class="dim wf-review-inplace">Updating existing workflow "' + esc(existing.name || existing.id) + '" (' + esc(existing.id) + ") in place · +" + added + " added · " + kept + " kept</p>";
}
/** The design drawer's Target workflow <select>: Auto, each existing workflow, or separate new workflow. */
function workflowTargetSelectMarkup(disabled) {
  var workflows = (SNAPSHOT && SNAPSHOT.manifest && SNAPSHOT.manifest.workflows) || [];
  if (!workflows.length) return "";
  var picked = state.workflowAskDraft?.targetWorkflowId || "";
  var options = '<option value=""' + (picked === "" ? " selected" : "") + ">Auto (update matching workflow or create new)</option>";
  for (var i = 0; i < workflows.length; i++) {
    var wf = workflows[i];
    var selected = picked === wf.id ? " selected" : "";
    var stepCount = Array.isArray(wf.steps) ? wf.steps.length : 0;
    options += '<option value="' + esc(wf.id) + '"' + selected + ">Update existing: " + esc(wf.name || wf.id) + " (" + stepCount + " steps)</option>";
  }
  options += '<option value="__new__"' + (picked === "__new__" ? " selected" : "") + ">Create a separate new workflow</option>";
  return '<div class="field"><span class="lbl">Target workflow</span><select data-f="wfTarget"' + (disabled ? " disabled" : "") + ">" + options + "</select></div>";
}
/** The design drawer's Project <select>: "Squad-wide" (empty value) plus every manifest project. The
 * choice is read back with readForm() (data-f="wfProject"), so a poll's re-render keeps it. */
function workflowProjectSelectMarkup(disabled) {
  var projects = SNAPSHOT.manifest.projects || [];
  var options = '<option value="">Squad-wide</option>';
  for (var i = 0; i < projects.length; i++) {
    var selected = state.workflowAskDraft?.project === projects[i].id ? " selected" : "";
    options += '<option value="' + esc(projects[i].id) + '"' + selected + '>' + esc(projects[i].name || projects[i].id) + " — " + esc(projects[i].path) + "</option>";
  }
  return '<div class="field"><span class="lbl">Project</span><select data-f="wfProject"' + (disabled ? " disabled" : "") + ">" + options + "</select></div>";
}
export function renderWorkflowDesign() {
  var coordinatorId = (SNAPSHOT && SNAPSHOT.manifest && SNAPSHOT.manifest.coordinator && SNAPSHOT.manifest.coordinator.id) || (SNAPSHOT && SNAPSHOT.members && SNAPSHOT.members[0] && SNAPSHOT.members[0].id) || "coordinator";
  var header = '<button type="button" class="x" data-close="1" aria-label="Close">✕</button><h2>' +
    (state.workflowEditing ? "Edit workflow" : "Design a workflow") + "</h2>";
  if (state.workflowProposal) return header + renderWorkflowProposalReview();
  var busy = state.workflowAskBusy;
  var askLabel = busy ? "Asking " + esc(coordinatorId) + "…" : "Ask " + esc(coordinatorId);
  var askHint = progressMarkup("workflow-ask", "Asking " + coordinatorId, busy) +
    sessionKeyLine(busy ? coordinatorSessionKey(coordinatorId, "design") : state.workflowSessionKey);
  return (
    header +
    '<p class="dim" style="margin:0 0 10px">' + esc(coordinatorId) + " reads this goal and proposes a graph of steps with dependencies. Nothing is saved until you review and approve it below.</p>" +
    '<div class="form">' + workflowTargetSelectMarkup(busy) + workflowProjectSelectMarkup(busy) +
    '<div class="field"><span class="lbl">Goal</span><textarea data-f="goal" rows="4"' + (busy ? " disabled" : "") + ">" + esc(state.workflowAskDraft?.goal || "") + "</textarea></div></div>" +
    errorsMarkup("drawer") +
    '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">' +
    '<button type="button" class="btn" data-workflow-ask="1"' + (busy ? " disabled" : "") + ">" + askLabel + "</button>" +
    '<button type="button" class="btn ghost" data-wf-blank="1"' + (busy ? " disabled" : "") + ">Build manually</button>" +
    "</div>" +
    askHint
  );
}
/** The same drawer and step IDs can belong to unrelated workflow drafts. */
export function resetWorkflowDraft(keepDrawer) {
  if (/[.](workflow-propose|workflow-refine)$/.test(state.jobRef || "")) setJobRef("");
  if (!keepDrawer) state._drawerKey = "";
  state.workflowAskDraft = null;
  state.workflowAskRequest = null;
  state.workflowAskBusy = false;
  state.workflowProposal = null;
  state.workflowPendingId = null;
  state.workflowPendingRevision = null;
  state.workflowPathRepairSource = null;
  state.workflowRefineBusy = false;
  state.workflowRefineDrafts = null;
  state.workflowSessionKey = "";
  state.workflowFocusStep = "";
  state.workflowEditing = false;
  state.workflowSourceRevision = null;
}
export function finishWorkflowReview() {
  var otherDrawer = state.node || state.move || (state.add && state.add !== "workflow");
  resetWorkflowDraft(otherDrawer);
  if (otherDrawer) render();
  else go(state.view);
}
export function savedWorkflowRevision(id) {
  var revision = SNAPSHOT.workflowRevisions?.[id];
  return typeof revision === "string" ? revision : null;
}
export function openWorkflowEditor(workflowId, focusStepId) {
  var list = (SNAPSHOT.manifest && SNAPSHOT.manifest.workflows) || [];
  var target = null;
  for (var i = 0; i < list.length; i++) {
    if (list[i].id === workflowId) { target = list[i]; break; }
  }
  if (!target) return;
  resetWorkflowDraft();
  state.workflowProposal = JSON.parse(JSON.stringify(target));
  state.workflowSourceRevision = savedWorkflowRevision(workflowId);
  state.workflowFocusStep = focusStepId || "";
  state.workflowEditing = true;
  clearErrors();
  go(state.view + "/add=workflow");
}
/** Only edits and pending revisions may replace a saved workflow. Keep suffixes inside the manifest limit. */
export function newWorkflowId(baseId) {
  var existing = (SNAPSHOT.manifest && SNAPSHOT.manifest.workflows) || [];
  var used = Object.create(null);
  for (var i = 0; i < existing.length; i++) used[existing[i].id] = true;
  var id = baseId;
  var n = 2;
  while (used[id]) {
    var suffix = "-" + n++;
    id = baseId.slice(0, 48 - suffix.length) + suffix;
  }
  return id;
}
export function buildManualWorkflowDraft() {
  var goal = workflowGoalValue();
  var project = workflowProjectValue();
  var baseId = (goal ? kebab(goal).slice(0, 32) : "") || "new-workflow";
  var draft = {
    id: newWorkflowId(baseId),
    name: goal ? goal.slice(0, 60) : "New workflow",
    steps: [{ id: "step-1", title: "First step", runner: SNAPSHOT.manifest.coordinator.id }],
  };
  if (goal) draft.goal = goal;
  if (project) draft.project = project;
  state.workflowProposal = draft;
  state.workflowPendingId = null;
  state.workflowPendingRevision = null;
  state.workflowPathRepairSource = null;
  state.workflowSessionKey = "";
  state.workflowFocusStep = "";
  clearErrors();
  render();
}
export function addWorkflowDraftStep() {
  var synced = workflowProposalFromForm();
  if (state.workflowSaveBusy || !synced || synced.steps.length >= 32) return;
  var used = Object.create(null);
  for (var i = 0; i < synced.steps.length; i++) used[synced.steps[i].id] = true;
  var original = (SNAPSHOT.manifest.workflows || []).find(function (workflow) { return workflow.id === synced.id; });
  for (var j = 0; original && j < original.steps.length; j++) used[original.steps[j].id] = true;
  var cards = state.live && state.live.cards;
  var cardIds = (cards && cards.ok && cards.data && cards.data.workflowCardIds) || {};
  var prefix = "clawsquads:" + SNAPSHOT.squad.id + ":" + synced.id + ":";
  var n = synced.steps.length + 1;
  while (used["step-" + n] || cardIds[prefix + "step-" + n]) n++;
  synced.steps.push({ id: "step-" + n, title: "New step", runner: SNAPSHOT.manifest.coordinator.id });
  state.workflowProposal = synced;
  state.workflowFocusStep = "step-" + n;
  // The synced dependency IDs may have changed since the checkboxes were drawn.
  render(true);
}
export function removeWorkflowDraftStep(index) {
  if (state.workflowSaveBusy) return;
  var synced = workflowProposalFromForm();
  if (!synced || synced.steps.length <= 1) return;
  var removed = synced.steps[index];
  if (!removed) return;
  var next = [];
  for (var i = 0; i < synced.steps.length; i++) {
    if (i === index) continue;
    var step = synced.steps[i];
    if (step.needs && step.needs.length) {
      var filtered = [];
      for (var j = 0; j < step.needs.length; j++) if (step.needs[j] !== removed.id) filtered.push(step.needs[j]);
      if (filtered.length) step.needs = filtered;
      else delete step.needs;
    }
    next.push(step);
  }
  synced.steps = next;
  state.workflowProposal = synced;
  if (state.workflowFocusStep === removed.id) state.workflowFocusStep = "";
  // The remaining rows have shifted. Their values are already saved in the draft above.
  render(true);
}
export function moveWorkflowDraftStep(index, delta) {
  if (state.workflowSaveBusy) return;
  var synced = workflowProposalFromForm();
  var target = index + delta;
  if (!synced || !synced.steps[index] || (delta !== -1 && delta !== 1) || !synced.steps[target]) return;
  var tmp = synced.steps[index];
  synced.steps[index] = synced.steps[target];
  synced.steps[target] = tmp;
  state.workflowProposal = synced;
  state.workflowFocusStep = synced.steps[target].id;
  state._drawerKey = "";
  render(true);
}
/** Workboard cards and approvals address a saved workflow's steps by ID. */
function workflowLockedStepIds(proposal) {
  var saved = (SNAPSHOT.manifest.workflows || []).find(function (workflow) { return workflow.id === proposal.id; });
  var cards = state.live && state.live.cards;
  var runs = cards && cards.ok && cards.data && cards.data.workflowRuns;
  if (!saved || (runs && !Object.prototype.hasOwnProperty.call(runs, saved.id))) return new Set();
  return new Set(saved.steps.map(function (step) { return step.id; }));
}
function workflowTargetValue() {
  var el = document.querySelector('#drawer [data-f="wfTarget"]');
  return el ? el.value : "";
}
function workflowProjectValue() {
  var el = document.querySelector('#drawer [data-f="wfProject"]');
  return el ? el.value : "";
}
function workflowGoalValue() {
  var el = document.querySelector('#drawer [data-f="goal"]');
  return el ? el.value.trim() : "";
}
/** Lands a proposed workflow draft in review state, updating an existing workflow in place unless __new__ was requested. */
export function applyProposedWorkflowDraft(proposal, opts) {
  var existing = ((SNAPSHOT && SNAPSHOT.manifest && SNAPSHOT.manifest.workflows) || []).find(function (w) { return w.id === proposal.id; });
  if (existing && (!opts || opts.targetWorkflowId !== "__new__")) {
    proposal.id = existing.id;
    state.workflowEditing = true;
    state.workflowSourceRevision = (opts && opts.sourceRevision) || savedWorkflowRevision(existing.id);
    if (!(opts && opts.project) && existing.project) proposal.project = existing.project;
    if (!proposal.dir && existing.dir && !isTemporaryPath(existing.dir)) proposal.dir = existing.dir;
    if (!proposal.engine && existing.engine) proposal.engine = existing.engine;
  } else {
    proposal.id = newWorkflowId(proposal.id);
    state.workflowEditing = false;
    state.workflowSourceRevision = null;
  }
  state.workflowProposal = proposal;
  state.workflowPendingId = null;
  state.workflowPendingRevision = null;
  state.workflowPathRepairSource = opts?.repairPaths && existing ? existing : null;
}
/** "Ask <coordinator>": posts workflow-propose for the typed goal, busy-guarded, and lands the reply in state.workflowProposal for renderWorkflowProposalReview.
 * A failed or non-JSON reply leaves it null (post() sets state.errors), so the goal box stays up and shows the error. */
export async function askWorkflowPropose() {
  if (state.workflowAskBusy || state.workflowProposal) return;
  var goal = workflowGoalValue();
  if (!goal) return;
  var project = workflowProjectValue();
  var targetWorkflowId = workflowTargetValue();
  var askArgs = { goal: goal };
  if (project) askArgs.project = project;
  if (targetWorkflowId) askArgs.targetWorkflowId = targetWorkflowId;
  state.workflowAskDraft = askArgs;
  state.workflowAskRequest = askArgs;
  state.workflowAskBusy = true;
  render();
  var body = await postJob("workflow-propose", askArgs, "workflow-ask", "drawer");
  if (state.workflowAskRequest !== askArgs) return;
  state.workflowAskRequest = null;
  state.workflowAskBusy = false;
  if (state.workflowProposal) { render(); return; }
  state.workflowSessionKey = body?.sessionKey || "";
  if (!body || !body.ok || !body.proposal) { render(); return; }
  // The operator's Project pick is the only source of a workflow's project: whatever the
  // coordinator's reply carried is dropped, the pick (or its absence) is written on.
  delete body.proposal.project;
  if (project) body.proposal.project = project;
  applyProposedWorkflowDraft(body.proposal, {
    project: project,
    targetWorkflowId: targetWorkflowId,
    sourceRevision: body.sourceRevision,
  });
  render();
}
async function runWorkflowRefineJob(proposal, current, args, onSuccess) {
  if (state.workflowPendingId) {
    args.pendingId = state.workflowPendingId;
    args.proposalId = state.workflowPendingRevision;
  }
  if (state.workflowPathRepairSource) args.pathRepairSource = state.workflowPathRepairSource;
  var request = {};
  state.workflowRefineBusy = request;
  clearErrors();
  render();
  var body = await postJob("workflow-refine", args, "workflow-ask", "drawer");
  if (state.workflowRefineBusy !== request) return;
  state.workflowRefineBusy = false;
  if (state.workflowProposal === proposal && body?.sessionKey) state.workflowSessionKey = body.sessionKey;
  if (!body || !body.ok || !body.proposal) { render(); return; }
  if (state.add !== "workflow" || state.workflowProposal !== proposal || JSON.stringify(workflowProposalFromForm()) !== JSON.stringify(current)) {
    toast("The workflow draft changed while refinement was running. Ask again to revise the current draft.", "err");
    render();
    return;
  }
  state.workflowProposal = body.proposal;
  if (args.repairPaths && !state.workflowPathRepairSource) state.workflowPathRepairSource = current;
  if (onSuccess) onSuccess();
  render(true);
}
export async function refineWorkflowWithAgent(stepId) {
  if (state.workflowRefineBusy || state.workflowSaveBusy) return;
  var key = stepId || "__all__";
  var inputEl = document.querySelector('#drawer [data-wf-refine-input="' + key.replace(/"/g, '\\"') + '"]');
  var instruction = inputEl ? inputEl.value.trim() : "";
  if (!instruction) return;
  var current = workflowProposalFromForm();
  if (!current) return;
  var proposal = state.workflowProposal;
  var stepIndex = stepId ? proposal.steps.findIndex(function (step) { return step.id === stepId; }) : -1;
  if (stepId && stepIndex < 0) return;
  if (!state.workflowRefineDrafts) state.workflowRefineDrafts = Object.create(null);
  state.workflowRefineDrafts[key] = instruction;
  var args = { workflow: current, instruction: instruction };
  if (state.workflowSourceRevision) args.sourceRevision = state.workflowSourceRevision;
  if (state.workflowEditing) args.editing = true;
  if (stepIndex >= 0) args.stepId = current.steps[stepIndex].id;
  await runWorkflowRefineJob(proposal, current, args, function () {
    state.workflowRefineDrafts[key] = "";
    if (args.stepId) state.workflowFocusStep = args.stepId;
  });
}
/** Asks the coordinator to replace temporary paths in the open workflow proposal draft. */
export async function repairWorkflowDraftPaths() {
  if (state.workflowRefineBusy || state.workflowSaveBusy) return;
  var current = workflowProposalFromForm();
  if (!current) return;
  var args = {
    workflow: current,
    repairPaths: true,
    editing: state.workflowEditing,
    sourceRevision: state.workflowSourceRevision,
    instruction: "Replace every temporary path (tmp, .tmp, /tmp) in dir, inputs, outputs, notes, and check with durable workflow paths under briefs/, inputs/, or runs/ while preserving existing steps and approvals.",
  };
  await runWorkflowRefineJob(state.workflowProposal, current, args);
}
export function discardWorkflowProposal() {
  var close = state.workflowPendingId || state.workflowEditing;
  resetWorkflowDraft();
  if (close) { go(state.view); return; }
  render();
}
/** The edited proposal Approve is about to post: state.workflowProposal's id/goal untouched, each step's fields overlaid
 * with readForm()'s live DOM values (as currentForm() does for a NodeForm). */
function workflowProposalFromForm() {
  var proposal = state.workflowProposal;
  if (!proposal) return null;
  var live = readForm();
  var lockedIds = workflowLockedStepIds(proposal);
  var usedIds = new Set(proposal.steps.map(function (step) { return step.id; }));
  lockedIds.forEach(function (id) { usedIds.add(id); });
  var renamed = Object.create(null);
  var finalIds = [];
  for (var idIdx = 0; idIdx < proposal.steps.length; idIdx++) {
    var baseForId = proposal.steps[idIdx];
    var rawId = live["wfStepId" + idIdx] !== undefined ? live["wfStepId" + idIdx].trim() : baseForId.id;
    var cleanId = rawId === baseForId.id ? baseForId.id : kebab(rawId);
    var finalId = !lockedIds.has(baseForId.id) && cleanId && !usedIds.has(cleanId) ? cleanId : baseForId.id;
    usedIds.add(finalId);
    renamed[baseForId.id] = finalId;
    finalIds.push(finalId);
  }
  var steps = [];
  for (var i = 0; i < proposal.steps.length; i++) {
    var base = proposal.steps[i];
    var title = live["wfTitle" + i] !== undefined ? live["wfTitle" + i].trim() : base.title;
    var runner = live["wfRunner" + i] !== undefined ? live["wfRunner" + i] : base.runner;
    var rawNeeds = live["wfNeeds" + i] !== undefined ? splitList(live["wfNeeds" + i]) : (base.needs || []);
    var needs = [];
    var seenNeeds = Object.create(null);
    for (var nIdx = 0; nIdx < rawNeeds.length; nIdx++) {
      var mapped = renamed[rawNeeds[nIdx]] || rawNeeds[nIdx];
      if (!mapped || mapped === finalIds[i] || seenNeeds[mapped]) continue;
      seenNeeds[mapped] = true;
      needs.push(mapped);
    }
    var priority = live["wfPriority" + i] !== undefined ? live["wfPriority" + i] : (base.priority || "");
    var notes = live["wfNotes" + i] !== undefined ? live["wfNotes" + i].trim() : (base.notes || "");
    var selected = live["wfEphemeral" + i];
    var context = selected === undefined ? base.ephemeralMode === "context" : selected.startsWith("context:");
    var ephemeral = selected === undefined ? base.ephemeral : selected.replace(/^context:/, "").trim();
    var approvalPrompt = live["wfApproval" + i] !== undefined ? live["wfApproval" + i].trim() : ((base.approval && base.approval.prompt) || "");
    var check = live["wfCheck" + i] !== undefined ? live["wfCheck" + i].trim() : (base.check || "");
    var out = { id: finalIds[i], title: title || base.title, runner: runner };
    if (needs.length) out.needs = needs;
    if (priority) out.priority = priority;
    if (notes) out.notes = notes;
    if (approvalPrompt) out.approval = { prompt: approvalPrompt };
    if (ephemeral) {
      out.ephemeral = ephemeral;
      if (context) out.ephemeralMode = "context";
    }
    if (base.inputs) out.inputs = base.inputs;
    if (base.outputs) out.outputs = base.outputs;
    if (check) out.check = check;
    steps.push(out);
  }
  var name = live.wfName !== undefined ? live.wfName.trim() : (proposal.name || "");
  var wfDir = live.wfDir !== undefined ? live.wfDir.trim() : (proposal.dir || "");
  var result = { id: proposal.id, steps: steps };
  if (name) result.name = name;
  if (wfDir) result.dir = wfDir;
  if (proposal.goal) result.goal = proposal.goal;
  if (proposal.project) result.project = proposal.project;
  if (proposal.engine) result.engine = proposal.engine;
  return result;
}
/** Approve: builds the edited workflow from the live form and posts it as one manifest edit (clone SNAPSHOT.manifest,
 * upsert manifest.workflows by id) through the nonce-gated route. Only an explicit click reaches here. */
export async function approveWorkflowProposal() {
  if (state.workflowSaveBusy || state.workflowRefineBusy) return;
  var workflow = workflowProposalFromForm();
  if (!workflow) return;
  var proposal = state.workflowProposal;
  if ((state.workflowEditing || state.workflowPendingId) && savedWorkflowRevision(workflow.id) !== (state.workflowSourceRevision || null)) {
    setErrors(["This workflow changed. Review the current version before saving."], "drawer");
    render();
    return;
  }
  var submitted = JSON.stringify(workflow);
  if (!state.workflowEditing && !state.workflowPendingId) workflow.id = newWorkflowId(workflow.id);
  state.workflowSaveBusy = proposal;
  render();
  var manifest = JSON.parse(JSON.stringify(SNAPSHOT.manifest));
  var existing = manifest.workflows || [];
  var next = [];
  var replaced = false;
  for (var i = 0; i < existing.length; i++) {
    if (existing[i].id === workflow.id) {
      next.push(workflow);
      replaced = true;
    } else {
      next.push(existing[i]);
    }
  }
  if (!replaced) next.push(workflow);
  manifest.workflows = next;
  var save = { nonce: SNAPSHOT.nonce, manifest: manifest };
  if (state.workflowPathRepairSource) save.pathRepairSource = { ...state.workflowPathRepairSource, id: workflow.id };
  // A pending (agent-submitted) proposal is retired by the server once this manifest write succeeds.
  if (state.workflowPendingId) {
    save.approvedWorkflow = state.workflowPendingId;
    save.approvedProposalId = state.workflowPendingRevision;
  }
  var body = await post("/plugins/clawsquads/panel/manifest", save, "drawer");
  if (state.workflowSaveBusy !== proposal) return;
  state.workflowSaveBusy = false;
  if (state.workflowProposal !== proposal || !body || !body.ok) { render(); return; }
  // Edits made while the write was in flight belong to the workflow just saved.
  var latest = state.add === "workflow" ? workflowProposalFromForm() : null;
  if (latest && JSON.stringify(latest) !== submitted) {
    latest.id = workflow.id;
    state.workflowProposal = latest;
    state.workflowEditing = true;
    state.workflowSourceRevision = savedWorkflowRevision(workflow.id);
    state.workflowPendingId = null;
    state.workflowPendingRevision = null;
    state.workflowPathRepairSource = null;
    render(true);
    void poll();
    return;
  }
  finishWorkflowReview();
  void poll();
}
/** What the danger dialog asks before a workflow is deleted. */
function workflowDeleteAsk(workflow) {
  return { title: "Delete " + (workflow.name || workflow.id) + "?", message: "The workflow and its steps are removed from this squad.", confirmLabel: "Delete workflow" };
}
/** Asks in the danger dialog before deleting a saved workflow; only its red button deletes it. */
export function askDeleteWorkflow(workflowId) {
  var workflow = ((SNAPSHOT.manifest && SNAPSHOT.manifest.workflows) || []).filter(function (w) { return w.id === workflowId; })[0];
  if (state.workflowSaveBusy || !workflow) return Promise.resolve();
  var baseDigest = SNAPSHOT.manifestDigest || "";
  return confirmDanger(workflowDeleteAsk(workflow)).then(function (ok) {
    if (ok) return deleteWorkflow(workflowId, baseDigest);
  });
}
async function deleteWorkflow(workflowId, baseDigest) {
  if (state.workflowSaveBusy || !workflowId) return;
  var manifest = JSON.parse(JSON.stringify(SNAPSHOT.manifest));
  var existing = manifest.workflows || [];
  var next = [];
  for (var i = 0; i < existing.length; i++) {
    if (existing[i].id !== workflowId) next.push(existing[i]);
  }
  if (next.length === existing.length) return;
  if (next.length) manifest.workflows = next;
  else delete manifest.workflows;
  state.wfDeleteFor = workflowId;
  state.workflowSaveBusy = manifest;
  render();
  var body = await post("/plugins/clawsquads/panel/manifest", { nonce: SNAPSHOT.nonce, manifest: manifest, baseDigest: baseDigest }, "workflow-delete");
  if (state.workflowSaveBusy !== manifest) return;
  state.workflowSaveBusy = false;
  if (!body || !body.ok) { render(); return; }
  state.wfDeleteFor = "";
  // A later workflow may reuse this ID. Its controls must not inherit a checkpoint.
  if (state.jobRef && state.workflowStart?.[workflowId]?.jobRef === state.jobRef) setJobRef("");
  var caches = [state.workflowStart, state.workflowLobster, state.workflowLangGraph, state.workflowEngineCompare, state.workflowGradeUi];
  for (var c = 0; c < caches.length; c++) if (caches[c]) delete caches[c][workflowId];
  if (state.wf === workflowId) {
    state.wf = "";
    if (typeof syncWfHash === "function") syncWfHash();
  }
  render();
  void poll();
}
// ---------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------
// WORKFLOWS (BOARD view): every manifest.workflows entry as an SVG graph plus its steps, laid out from SNAPSHOT.manifest.workflows by
// computeWaves (src/tab-rules/workflow-waves.ts) and workflowLayoutGraph (src/tab-rules/graph-layout.ts). Renders "" for a squad with no
// workflows; nothing here writes manifest.workflows.
export function workflowFindStep(steps, id) {
  for (var i = 0; i < steps.length; i++) if (steps[i].id === id) return steps[i];
  return null;
}
