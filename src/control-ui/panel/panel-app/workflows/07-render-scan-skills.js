import { appendEphemerals } from "../../../../tab-rules/edit-model.js";
import { SNAPSHOT, esc, squadQuery, state } from "../core/01-squad-query.js";
import { displayNameOf } from "../journey/03-card-retry-button.js";
import { applyScanModels, buildScanEphemerals, pairScanProposal, renderScanChecklist, renderScanConfirm, renderScanProposal, scanCandidates, scanDraft, scanLead } from "../squad/06-render-ephemeral-facts.js";
import { workflowStepDetailsMarkup } from "./07c-workflow-width-for-chars.js";
import { errorsMarkup, setErrors } from "../forms/09-field-markup.js";
import { finishJobRef, jobNotice, post, postJob, setJobRef, toast, waitJob } from "../core/11-read-form.js";
import { poll, render } from "../drawers/12-first-drawer-control.js";
import { go } from "../core/13b-on-browse-click.js";
/** The whole /add=scan drawer: a constant header over the confirm, proposal or checklist state. The proposal takes priority:
 * it is only reachable from the checklist, so a stale draft.confirming falls back safely. */
export function renderScanSkills() {
  var coordinatorId = scanLead();
  var header = '<button type="button" class="x" data-close="1" aria-label="Close">✕</button><h2>Scan ' + esc(coordinatorId) + "'s workspace skills</h2>";
  if (state.scanAskResult) return header + renderScanProposal();
  if (scanDraft().confirming) return header + renderScanConfirm();
  return header + errorsMarkup("drawer") + renderScanChecklist();
}
/** Posts ephemerals (checked plain derivations or the approved proposal) as one manifest edit through the nonce-gated route: clone the manifest, append them, POST.
 * Only reached from a Confirm/Approve button; guards against double clicks; returns whether it succeeded so callers reset view state only then. */
async function postScanEphemerals(ephemerals) {
  if (state.scanAddBusy) return false;
  state.scanAddBusy = true;
  render();
  var manifest = JSON.parse(JSON.stringify(SNAPSHOT.manifest));
  manifest.ephemerals = manifest.ephemerals.concat(applyScanModels(ephemerals));
  var body = await post("/plugins/clawsquads/panel/manifest", { nonce: SNAPSHOT.nonce, manifest: manifest }, "drawer");
  state.scanAddBusy = false;
  if (!body || !body.ok) {
    render();
    return false;
  }
  state.discover = null;
  return true;
}
/** The squad the page shows now: "" when none is configured. */
function activeSquadId() {
  return SNAPSHOT.configured !== false && SNAPSHOT.manifest ? SNAPSHOT.manifest.id : "";
}
/** Scans the squad's members for ephemeral candidates. A reply that lands after a squad switch, or once the session
 * went stale, is dropped: enterSquad() already reset the discover state the new squad owns. */
export async function fetchDiscoverEphemerals() {
  if (state.discoverBusy) return;
  var squadId = activeSquadId();
  var gen = (state.discoverGen || 0) + 1;
  state.discoverGen = gen;
  var gone = function () { return state.stale || state.discoverGen !== gen || activeSquadId() !== squadId; };
  state.discoverBusy = true;
  state.discover = null;
  state.discoverUnscanned = [];
  render();
  try {
    var r = await fetch(location.pathname + "?scan=ephemerals&async=1" + squadQuery() + "&token=" + encodeURIComponent(SNAPSHOT.readToken || ""), { credentials: "include" });
    var body = await r.json();
    if (gone()) return;
    if (body && body.jobId) {
      var ref = body.jobId + ".scan-ephemerals";
      setJobRef(ref);
      var job = await waitJob(body.jobId, "discover", undefined, squadId, "scan-ephemerals", gone);
      if (!job || gone()) return;
      finishJobRef(ref, job);
      if (job.state === "done" && job.result && job.result.candidates) {
        state.discover = job.result.candidates;
        state.discoverUnscanned = job.result.unscanned || [];
        jobNotice("scan-ephemerals", { ok: true });
      } else {
        toast("Discover scan failed: " + ((job.errors && job.errors[0]) || "no answer"), "err");
      }
    } else if (body && body.candidates) {
      state.discover = body.candidates;
      state.discoverUnscanned = body.unscanned || [];
    } else {
      toast("Discover scan failed: " + ((body && body.errors && body.errors[0]) || "no answer"), "err");
    }
  } catch (e) {
    if (gone()) return;
    toast("Discover scan failed: " + String((e && e.message) || e), "err");
  }
  state.discoverBusy = false;
  render();
}
export async function addDiscoverEphemeral(candidate) {
  if (state.scanAddBusy) return;
  state.scanAddBusy = true;
  render();
  /** @type {{ manifest?: any, errors?: string[] }} */
  var appended = appendEphemerals(SNAPSHOT.manifest, [candidate.proposedEphemeral]);
  if (appended.errors) {
    state.scanAddBusy = false;
    setErrors(appended.errors, state.add || state.node || state.move ? "drawer" : "discover");
    render();
    return;
  }
  var body = await post("/plugins/clawsquads/panel/manifest", { nonce: SNAPSHOT.nonce, manifest: appended.manifest }, state.add || state.node || state.move ? "drawer" : "discover");
  state.scanAddBusy = false;
  if (!body || !body.ok) {
    render();
    return;
  }
  if (state.discover) {
    state.discover = state.discover.filter(function (c) { return c.name !== candidate.name; });
  }
  go(state.view);
  void poll();
}
export function dismissDiscoverCandidate(name) {
  state.discoverDismissed.push(name);
  render();
}
/** "Add checked": opens the confirm step (renderScanConfirm) — never posts anything itself. */
export function beginScanConfirm() {
  var ephemerals = buildScanEphemerals(scanCandidates(), scanDraft().checked);
  if (!ephemerals.length) return;
  scanDraft().confirming = true;
  render();
}
export function cancelScanConfirm() {
  scanDraft().confirming = false;
  render();
}
/** The confirm step's own Confirm button: posts exactly what renderScanConfirm() just showed, then
 * drops the whole scan draft and returns to the squad view on success. */
export async function confirmScanAdd() {
  var draft = scanDraft();
  var ephemerals = buildScanEphemerals(scanCandidates(), draft.checked);
  if (!ephemerals.length) return;
  var ok = await postScanEphemerals(ephemerals);
  if (!ok) return;
  state.scan = null;
  go(state.view);
  void poll();
}
/** "Ask <coordinator> to set these up": posts scan-propose for the checked candidates, busy-guarded, and lands the reply in state.scanAskResult for renderScanProposal.
 * A failed or non-JSON reply leaves it null (post() sets state.errors), so the checklist stays and shows the error. */
export async function runScanAsk() {
  if (state.scanAskBusy) return;
  var draft = scanDraft();
  var candidates = scanCandidates();
  var asked = [];
  for (var i = 0; i < candidates.length; i++) {
    if (draft.checked[candidates[i].name]) asked.push(candidates[i]);
  }
  if (!asked.length) return;
  var names = [];
  for (var j = 0; j < asked.length; j++) names.push(asked[j].name);
  var askSquadId = activeSquadId();
  var askGen = (state.scanAskGen || 0) + 1;
  state.scanAskGen = askGen;
  var gone = function () { return state.stale || state.scanAskGen !== askGen || activeSquadId() !== askSquadId; };
  state.scanAskBusy = true;
  state.scanAskResult = null;
  render();
  var askArgs = { skills: names };
  if (scanLead() !== SNAPSHOT.manifest.coordinator.id) askArgs.lead = scanLead();
  var body = await postJob("scan-propose", askArgs, "scan-ask", "drawer", gone);
  if (gone()) return;
  state.scanAskBusy = false;
  if (!body || !body.ok) {
    render();
    return;
  }
  state.scanAskResult = { candidates: asked, proposal: body.proposal || [], sessionKey: body.sessionKey || "" };
  render();
}
export function discardScanProposal() {
  state.scanAskResult = null;
  render();
}
/** The proposal review's Approve button: re-pairs via pairScanProposal() as displayed, falls back to each row's plain derivation
 * for uncovered candidates, then posts through postScanEphemerals(). */
export async function approveScanProposal() {
  var askResult = state.scanAskResult;
  if (!askResult) return;
  var rows = pairScanProposal(askResult.candidates, askResult.proposal).rows;
  var ephemerals = [];
  for (var i = 0; i < rows.length; i++) ephemerals.push(rows[i].proposed || rows[i].plain);
  if (!ephemerals.length) return;
  var ok = await postScanEphemerals(ephemerals);
  if (!ok) return;
  state.scan = null;
  state.scanAskResult = null;
  go(state.view);
  void poll();
}
// ---------------------------------------------------------------------------------------------
// ---------------------------------------------------------------------------------------------
// DESIGN A WORKFLOW (/add=workflow, the DESIGN WORKFLOW strip button, NEXT STEPS' design-workflow row): the operator types a GOAL,
// workflow-propose runs a real agent turn as the coordinator (tens of seconds), and the reply is a proposal only. Nothing is written until
// the operator edits the step list and clicks Approve, which posts through the nonce-gated manifest route. A step's runner is a <select> of
// the squad's member/ephemeral ids and its needs are checkboxes limited to earlier steps, so a cycle or unknown runner cannot be authored by
// hand; the server (squad-manifest.ts/squad-method.ts) owns final validation. Fields use the drawer's [data-f] convention, so a mid-edit poll
// preserves them through readForm()/applyDraft().
/** The squad's member and ephemeral ids, coordinator first: the only values a step's runner <select> offers
 * (renderWorkflowStepRow appends an unknown proposed runner marked "(unknown)" so the value is never swapped mid-edit). */
function workflowRunnerOptions() {
  var ids = [];
  for (var i = 0; i < SNAPSHOT.members.length; i++) ids.push(SNAPSHOT.members[i].id);
  if (SNAPSHOT.authorizedSharedMembers) ids = ids.concat(SNAPSHOT.authorizedSharedMembers);
  for (var j = 0; j < SNAPSHOT.ephemerals.length; j++) ids.push(SNAPSHOT.ephemerals[j].id);
  return ids;
}
var WORKFLOW_PRIORITIES = ["", "low", "normal", "high", "urgent"];
function workflowPriorityLabel(value) {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : "Default";
}
/** One editable step row: title (text), runner (<select> of workflowRunnerOptions()), needs (a checkbox per earlier step, so a cycle cannot be authored;
 * a dependency already present may name a later row), priority (<select>), notes (text). Each data-f key is index-suffixed (wfTitle0, wfRunner0, wfNeeds0, ...)
 * so readForm()/applyDraft() carry edits through re-renders; workflowProposalFromForm() reads them back. */
export function renderWorkflowStepRow(step, index, steps, lockedIds) {
  var runnerIds = workflowRunnerOptions();
  var runnerKnown = false;
  var runnerOptions = "";
  for (var r = 0; r < runnerIds.length; r++) {
    if (runnerIds[r] === step.runner) runnerKnown = true;
    runnerOptions += '<option value="' + esc(runnerIds[r]) + '"' + (runnerIds[r] === step.runner ? " selected" : "") + ">" + esc(displayNameOf(runnerIds[r])) + "</option>";
  }
  if (!runnerKnown && step.runner) {
    runnerOptions += '<option value="' + esc(step.runner) + '" selected>' + esc(step.runner) + " (unknown)</option>";
  }
  var ephList = (SNAPSHOT && SNAPSHOT.ephemerals) || [];
  var ephVal = step.ephemeral ? (step.ephemeralMode === "context" ? "context:" : "") + step.ephemeral : "";
  var ephKnown = !ephVal;
  var ephOptions = '<option value=""' + (!ephVal ? " selected" : "") + ">None</option>";
  for (var ep = 0; ep < ephList.length; ep++) {
    var eid = ephList[ep].id;
    if (eid === ephVal) ephKnown = true;
    var privateNotes = ephList[ep].memory === "private";
    ephOptions += '<option value="' + esc(eid) + '"' + (eid === ephVal ? " selected" : "") + ">" + esc(eid) + (privateNotes ? " · Execute" : "") + "</option>";
    if (privateNotes) {
      var contextId = "context:" + eid;
      if (contextId === ephVal) ephKnown = true;
      ephOptions += '<option value="' + esc(contextId) + '"' + (contextId === ephVal ? " selected" : "") + ">" + esc(eid) + " · Notes only</option>";
    }
  }
  if (!ephKnown && ephVal) {
    ephOptions += '<option value="' + esc(ephVal) + '" selected>' + esc(ephVal) + " (unknown)</option>";
  }
  var needsHtml = "";
  for (var e = 0; e < steps.length; e++) {
    var earlier = steps[e];
    var checked = (step.needs || []).indexOf(earlier.id) !== -1;
    if (e === index || (e > index && !checked)) continue;
    needsHtml +=
      '<label class="chk"><input type="checkbox" data-f="wfNeeds' + index + '" value="' + esc(earlier.id) + '"' +
      (checked ? " checked" : "") + ">" + esc(earlier.title || earlier.id) + "</label>";
  }
  if (!needsHtml) needsHtml = '<span class="dim">first step — nothing earlier to depend on</span>';
  var priorityOptions = "";
  for (var p = 0; p < WORKFLOW_PRIORITIES.length; p++) {
    var pv = WORKFLOW_PRIORITIES[p];
    priorityOptions += '<option value="' + pv + '"' + ((step.priority || "") === pv ? " selected" : "") + ">" + workflowPriorityLabel(pv) + "</option>";
  }
  var hasFocus = !!(state && state.workflowFocusStep);
  var focusId = hasFocus ? state.workflowFocusStep : "";
  var isFocused = hasFocus && focusId === step.id;
  var showAll = !hasFocus || !!(state && state.workflowShowAll);
  var isOpen = isFocused || showAll;
  var moveBtns = steps.length > 1
    ? '<button type="button" class="btn ghost sm" data-wf-step-move="' + index + ':-1" aria-label="Move step up"' + (index === 0 ? " disabled" : "") + '>↑</button>' +
      '<button type="button" class="btn ghost sm" data-wf-step-move="' + index + ':1" aria-label="Move step down"' + (index === steps.length - 1 ? " disabled" : "") + '>↓</button>'
    : "";
  var removeBtn = steps.length > 1
    ? '<button type="button" class="btn ghost sm danger" data-wf-step-remove="' + index + '">Remove</button>'
    : "";
  var headerActions = moveBtns || removeBtn
    ? '<div class="row" style="gap:4px;margin:0">' + moveBtns + removeBtn + "</div>"
    : "";
  var hasAdv = !!(step.approval && step.approval.prompt) || !!step.check || !!step.notes || !(lockedIds && lockedIds.has(step.id));
  var advOpen = !!(step.approval && step.approval.prompt) || !!step.check || !!step.notes;
  var runnerLabel = step.runner ? displayNameOf(step.runner) : "Unassigned";
  var gateBadge = step.approval && step.approval.prompt ? '<span class="chip">Approval gate</span>' : "";
  var needsBadge = step.needs && step.needs.length ? '<span class="dim">after ' + esc(step.needs.join(", ")) + "</span>" : "";
  var coordinatorId = (SNAPSHOT && SNAPSHOT.manifest && SNAPSHOT.manifest.coordinator && SNAPSHOT.manifest.coordinator.id) || (SNAPSHOT && SNAPSHOT.members && SNAPSHOT.members[0] && SNAPSHOT.members[0].id) || "coordinator";
  var refineBusy = !!(state && state.workflowRefineBusy);
  var fieldsMarkup =
    '<div class="wf-phase-fields"' + (isOpen ? "" : " hidden") + ">" +
    '<label>Phase title<input data-f="wfTitle' + index + '" value="' + esc(step.title) + '"></label>' +
    '<div class="wf-phase-grid">' +
    '<label>Runner<select data-f="wfRunner' + index + '">' + runnerOptions + "</select></label>" +
    '<label>Priority<select data-f="wfPriority' + index + '">' + priorityOptions + "</select></label>" +
    '<label>Ephemeral<select data-f="wfEphemeral' + index + '">' + ephOptions + "</select></label>" +
    "</div>" +
    '<div><span class="lbl">Depends on</span><div class="wf-needs-pills">' + needsHtml + "</div></div>" +
    '<details class="wf-step-adv"' + (advOpen && hasAdv ? " open" : "") + "><summary>Step ID, approval gate &amp; notes</summary>" +
    '<div class="wf-step-adv-body">' +
    '<label>Step ID<input data-f="wfStepId' + index + '" value="' + esc(step.id) + '" maxlength="48"' + (lockedIds && lockedIds.has(step.id) ? " readonly" : "") + "></label>" +
    '<label>Approval gate prompt (optional)<input data-f="wfApproval' + index + '" value="' + esc((step.approval && step.approval.prompt) || "") + '" placeholder="Ask operator before running this phase"></label>' +
    '<label>Verification check (optional)<textarea data-f="wfCheck' + index + '" rows="2" placeholder="Command or check proving this phase succeeded">' + esc(step.check || "") + '</textarea></label>' +
    '<label>Notes (optional)<textarea data-f="wfNotes' + index + '" rows="3" placeholder="Instructions for this phase">' + esc(step.notes || "") + '</textarea></label>' +
    "</div></details>" +
    workflowStepDetailsMarkup(step, { skipEditable: true }) +
    '<div class="wf-refine-bar">' +
    '<input type="text" data-wf-refine-input="' + esc(step.id) + '" aria-label="Phase refinement instructions" placeholder="Ask ' + esc(coordinatorId) + ' to adjust this phase…" value="' + esc((state.workflowRefineDrafts && state.workflowRefineDrafts[step.id]) || "") + '"' + (refineBusy || state.workflowSaveBusy ? " disabled" : "") + ">" +
    '<button type="button" class="btn ghost sm" data-wf-refine-step="' + esc(step.id) + '"' + (refineBusy || state.workflowSaveBusy ? " disabled" : "") + ">" + (refineBusy ? "Refining…" : "Ask agent") + "</button>" +
    "</div>" +
    "</div>";

  if (!isOpen) {
    return (
      '<div class="wf-phase-collapsed">' +
      '<button type="button" class="wf-phase-summary" data-wf-phase-select="' + esc(step.id) + '">' +
      '<span class="wf-phase-summary-main">' +
      '<span class="wf-phase-summary-copy"><b>Phase ' + (index + 1) + "</b><span>" + esc(step.title || step.id) + "</span></span>" +
      '<span class="wf-phase-summary-meta"><span class="chip">' + esc(runnerLabel) + "</span>" + gateBadge + needsBadge + "</span>" +
      "</span>" +
      '<span class="wf-phase-edit">Edit</span></button>' +
      fieldsMarkup +
      "</div>"
    );
  }
  return (
    '<div class="field wf-phase-card' + (isFocused ? " wf-step-focus" : "") + '">' +
    '<div class="wf-phase-head">' +
    '<div class="wf-phase-title-meta"><span class="lbl">Phase ' + (index + 1) + " of " + steps.length + " · " + esc(step.id) + "</span>" + gateBadge + "</div>" +
    headerActions +
    "</div>" +
    fieldsMarkup +
    "</div>"
  );
}
