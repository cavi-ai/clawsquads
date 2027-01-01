import { PANEL_VALUES } from "../../panel-values.js";
import { SNAPSHOT, activateSubtab, state, switchSquad } from "./01-squad-query.js";
import { addProjectRow, removeProjectRow } from "./01b-creature-face.js";
import { askGuardRevoke, runGuardAllow, runOpenShellAction, saveOpenShellPresets, startCard } from "../forms/02b-preserved-work-task.js";
import { approveCard, cancelCard, giveWork, retryCard, returnCard } from "./03-card-actions.js";
import { submitCreate } from "../drawers/04-create-draft.js";
import { modelSuggestClick, refreshCatalog } from "../squad/04b-empty-catalog.js";
import { commandFill, needsSkip } from "../squad/05-member-status.js";
import { rejectPendingWorkflow, reviewPendingWorkflow } from "../squad/05b-away-recap-markup.js";
import { askDiscardReview, runReview } from "../squad/05c-review-queue.js";
import { reviewDiffClick } from "../squad/05d-review-diff.js";
import { addDiscoverEphemeral, approveScanProposal, beginScanConfirm, cancelScanConfirm, confirmScanAdd, discardScanProposal, dismissDiscoverCandidate, fetchDiscoverEphemerals, runScanAsk } from "../workflows/07-render-scan-skills.js";
import { addWorkflowDraftStep, approveWorkflowProposal, askDeleteWorkflow, askWorkflowPropose, buildManualWorkflowDraft, discardWorkflowProposal, moveWorkflowDraftStep, openWorkflowEditor, refineWorkflowWithAgent, removeWorkflowDraftStep, resetWorkflowDraft } from "../workflows/07b-render-workflow-proposal-review.js";
import { addWorkflowPattern, approveWorkflowGate, resumeDirectWorkflowAction, runWorkflowStart } from "../workflows/07c-workflow-width-for-chars.js";
import { handleMcpProfilerClick } from "../workflows/07d-mcp-profiler.js";
import { decideGradeSuggestion, resumeWorkflowLangGraph, resumeWorkflowLobster, runWorkflowGrade, runWorkflowLangGraph, runWorkflowLobster, saveWorkflowGradeRating } from "../workflows/08-render-workflow-card.js";
import { runWorkflowEngineCompareAction } from "../workflows/08a-workflow-engine-compare.js";
import { runHealthFix, runHealthSuggestModels } from "../squad/08c-health-fixes.js";
import { clearErrors } from "../forms/09-field-markup.js";
import { askVoiceClear, initVoiceDraft, nativeVoiceAction, runExportTemplatesAction, saveVoice } from "../forms/09b-restyle-card-markup.js";
import { beginTeach, cancelTeach, submitTeach } from "../results/10a-render-roi-strip.js";
import { openCard } from "../drawers/10b-card-drawer.js";
import { openAgentCardModal } from "../drawers/10c-agent-card-modal.js";
import { copyText, post, reloadPanelSession, saveFile, toast } from "./11-read-form.js";
import { removeClick, runDispatchAction, runMove, runReconcileAction, runSyncBoardAction, save } from "./11b-resume-job.js";
import { confirmDanger } from "./11c-danger-confirm.js";
import { poll, render } from "../drawers/12-first-drawer-control.js";
import { grantAskAccess, setupSystemAgent } from "../drawers/12a-welcome-view.js";
import { openAgentChat } from "../drawers/12b-create-starter.js";
import { go } from "./13b-on-browse-click.js";
function handlePanelNavAndBoardClick(ev) {
  var v = ev.target.closest(".views a");
  if (v) {
    ev.preventDefault();
    var navHref = v.getAttribute("href");
    if (navHref === "#workflows" && state.view === "#workshop") state.workflowsSubtab = "dag";
    go(navHref);
    return true;
  }
  var sub = ev.target.closest("[data-subtab]");
  if (sub) {
    activateSubtab(sub.getAttribute("data-subtab"));
    return true;
  }
  var cr = ev.target.closest("[data-create]");
  if (cr) {
    void submitCreate();
    return true;
  }
  var sw2 = ev.target.closest("[data-switch]");
  if (sw2) {
    void switchSquad(sw2.dataset.switch);
    return true;
  }
  var sv = ev.target.closest("[data-save]");
  if (sv) {
    void save("save");
    return true;
  }
  var gw = ev.target.closest("[data-give-work]");
  if (gw) {
    void giveWork();
    return true;
  }
  var cs = ev.target.closest("[data-card-start]");
  if (cs) {
    void startCard(cs.dataset.cardStart);
    return true;
  }
  var cc = ev.target.closest("[data-card-cancel]");
  if (cc) {
    void cancelCard(cc.dataset.cardCancel, cc.hasAttribute("data-archive-running"), Number(cc.dataset.cardRevision));
    return true;
  }
  var skipTop = ev.target.closest("[data-needs-skip]");
  if (skipTop) {
    needsSkip(skipTop.getAttribute("data-needs-skip"));
    return true;
  }
  if (ev.target.closest("[data-away-close]")) {
    if (state.away) state.away.closed = true;
    render();
    return true;
  }
  var ca = ev.target.closest("[data-card-approve]");
  if (ca) {
    void approveCard(ca.dataset.cardApprove);
    return true;
  }
  if (reviewDiffClick(ev)) return true;
  var rr = ev.target.closest("[data-review-run]");
  if (rr) {
    void runReview(rr.dataset.reviewRun);
    return true;
  }
  var rd = ev.target.closest("[data-review-discard]");
  if (rd) {
    void askDiscardReview(rd.dataset.reviewDiscard, Number(rd.dataset.cardRevision));
    return true;
  }
  var cardRetry = ev.target.closest("[data-card-retry]");
  if (cardRetry) {
    void retryCard(cardRetry.dataset.cardRetry);
    return true;
  }
  var retOpen = ev.target.closest("[data-return-open]");
  if (retOpen) {
    state.returnFor = retOpen.getAttribute("data-return-open");
    state.returnNote = "";
    clearErrors();
    render();
    var retNote = document.querySelector("#drawer [data-return-note]");
    if (retNote) retNote.focus();
    return true;
  }
  if (ev.target.closest("[data-return-cancel]")) {
    state.returnFor = "";
    state.returnNote = "";
    clearErrors();
    render();
    return true;
  }
  var retSend = ev.target.closest("[data-return-send]");
  if (retSend) {
    void returnCard(retSend.getAttribute("data-return-send"));
    return true;
  }
  var ch = ev.target.closest("[data-card-history]");
  if (ch) {
    state.cardHistoryOpen = !(ch.parentNode && ch.parentNode.open);
    return true;
  }
  var cmdFill = ev.target.closest("[data-cmd-fill]");
  if (cmdFill) {
    commandFill(cmdFill.getAttribute("data-cmd-fill"));
    return true;
  }
  var wpick = ev.target.closest("[data-work-pick]");
  if (wpick) {
    state.workMember = wpick.dataset.workPick;
    render();
    var escapedMember = typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(state.workMember)
      : String(state.workMember).replace(/["\\]/g, "\\$&");
    var pickAgain = document.querySelector('[data-work-pick="' + escapedMember + '"]');
    if (pickAgain) pickAgain.focus();
    return true;
  }
  if (ev.target.closest("[data-toggle-flight]")) {
    state.showAllFlight = !state.showAllFlight;
    render();
    return true;
  }
  if (ev.target.closest("[data-toggle-finished]")) {
    state.showAllFinished = !state.showAllFinished;
    render();
    return true;
  }
  var tgs = ev.target.closest("[data-toggle-scopes]");
  if (tgs) {
    state.showAllScopes = !state.showAllScopes;
    render();
    return true;
  }
  if (removeClick(ev.target)) return true;
  var dp = ev.target.closest("[data-dispatch]");
  if (dp) {
    void runDispatchAction();
    return true;
  }
  var nsa = ev.target.closest("[data-next-action]");
  if (nsa) {
    if (nsa.dataset.nextAction === "upsert-board") void runSyncBoardAction();
    return true;
  }
  return false;
}

function handlePanelHealthAndScanClick(ev) {
  var rec = ev.target.closest("[data-reconcile]");
  if (rec) {
    void runReconcileAction();
    return true;
  }
  var hfix = ev.target.closest("[data-health-fix]");
  if (hfix) {
    void runHealthFix(hfix.getAttribute("data-health-fix"), !!hfix.closest("#drawer"));
    return true;
  }
  if (ev.target.closest("[data-health-suggest-models]")) {
    runHealthSuggestModels();
    return true;
  }
  if (ev.target.closest("[data-open-staffing]")) {
    state.membersSubtab = "staffing";
    go("#select");
    return true;
  }
  var exp = ev.target.closest("[data-export-templates]");
  if (exp) {
    void runExportTemplatesAction(exp.dataset.exportTemplates === "1");
    return true;
  }
  var sadd = ev.target.closest("[data-scan-add]");
  if (sadd) {
    beginScanConfirm();
    return true;
  }
  var sconf = ev.target.closest("[data-scan-confirm-add]");
  if (sconf) {
    void confirmScanAdd();
    return true;
  }
  var scancl = ev.target.closest("[data-scan-cancel-add]");
  if (scancl) {
    cancelScanConfirm();
    return true;
  }
  var sask = ev.target.closest("[data-scan-ask]");
  if (sask) {
    void runScanAsk();
    return true;
  }
  var sappr = ev.target.closest("[data-scan-approve]");
  if (sappr) {
    void approveScanProposal();
    return true;
  }
  var sdisc = ev.target.closest("[data-scan-discard]");
  if (sdisc) {
    discardScanProposal();
    return true;
  }
  var discScan = ev.target.closest("[data-discover-scan]");
  if (discScan) {
    void fetchDiscoverEphemerals();
    return true;
  }
  var discAdd = ev.target.closest("[data-discover-add]");
  if (discAdd) {
    var discName = discAdd.getAttribute("data-discover-add");
    if (state.discover) {
      for (var di = 0; di < state.discover.length; di++) {
        if (state.discover[di].name === discName) {
          void addDiscoverEphemeral(state.discover[di]);
          break;
        }
      }
    }
    return true;
  }
  var discDismiss = ev.target.closest("[data-discover-dismiss]");
  if (discDismiss) {
    dismissDiscoverCandidate(discDismiss.getAttribute("data-discover-dismiss"));
    return true;
  }
  return false;
}

async function discardLobsterCheckpoint(checkpointFile, slot) {
  var squadId = SNAPSHOT.squad?.id;
  var ok = await confirmDanger({
    title: "Discard stale Lobster checkpoint?",
    message: "Clears the unreadable checkpoint so the workflow can start again.",
    confirmLabel: "Discard checkpoint",
  });
  if (!ok || SNAPSHOT.squad?.id !== squadId) return;
  var reply = await post("/plugins/clawsquads/panel/action", {
    nonce: SNAPSHOT.nonce,
    action: "workflow-lobster-discard-checkpoint",
    args: { checkpointFile: checkpointFile, confirm: true },
  }, slot);
  if (!reply || !reply.ok) { render(); return; }
  clearErrors();
  toast("Discarded stale Lobster checkpoint.", "ok");
  render();
  void poll();
}

function handlePanelWorkflowClick(ev) {
  var discardCp = ev.target.closest("[data-discard-lobster-checkpoint]");
  if (discardCp) {
    var cpFile = discardCp.getAttribute("data-discard-lobster-checkpoint") || "";
    if (cpFile) void discardLobsterCheckpoint(cpFile, discardCp.closest("#drawer") ? "drawer" : "work");
    return true;
  }
  var wfask = ev.target.closest("[data-workflow-ask]");
  if (wfask) { void askWorkflowPropose(); return true; }
  var wfappr = ev.target.closest("[data-workflow-approve]");
  if (wfappr) {
    if (wfappr.hasAttribute("data-wf-id") && wfappr.hasAttribute("data-wf-step")) {
      void approveWorkflowGate(wfappr);
    } else {
      void approveWorkflowProposal();
    }
    return true;
  }
  var wfpReview = ev.target.closest("[data-wfpending-review]");
  if (wfpReview) { reviewPendingWorkflow(wfpReview.getAttribute("data-wfpending-review")); return true; }
  var wfpReject = ev.target.closest("[data-wfpending-reject]");
  if (wfpReject) { void rejectPendingWorkflow(wfpReject.getAttribute("data-wfpending-reject"), wfpReject.getAttribute("data-proposal-id")); return true; }
  var wfdisc = ev.target.closest("[data-workflow-discard]");
  if (wfdisc) { discardWorkflowProposal(); return true; }
  var projAdd = ev.target.closest("[data-project-add]");
  if (projAdd) { addProjectRow(); return true; }
  var projRemove = ev.target.closest("[data-project-remove]");
  if (projRemove) { removeProjectRow(projRemove.getAttribute("data-project-remove")); return true; }
  var wfadv = ev.target.closest("[data-workflow-start]");
  if (wfadv) { void runWorkflowStart(wfadv.dataset.workflowStart); return true; }
  var wfDirect = ev.target.closest("[data-wf-direct-run]");
  if (wfDirect) { void runWorkflowStart(wfDirect.getAttribute("data-wf-direct-run"), { engine: "direct" }); return true; }
  var wfWb = ev.target.closest("[data-wf-workboard-run]");
  if (wfWb) { void runWorkflowStart(wfWb.getAttribute("data-wf-workboard-run"), { engine: "workboard" }); return true; }
  var wfDirectResume = ev.target.closest("[data-wf-direct-resume]");
  if (wfDirectResume) { void resumeDirectWorkflowAction(wfDirectResume); return true; }
  var wfgrade = ev.target.closest("[data-workflow-grade]");
  if (wfgrade) { void runWorkflowGrade(wfgrade.getAttribute("data-workflow-grade")); return true; }
  var wfrate = ev.target.closest("[data-grade-rate-save]");
  if (wfrate) { void saveWorkflowGradeRating(wfrate); return true; }
  var suggestion = ev.target.closest("[data-grade-decision]");
  if (suggestion) { void decideGradeSuggestion(suggestion); return true; }
  var wflob = ev.target.closest("[data-workflow-lobster-run]");
  if (wflob) { void runWorkflowLobster(wflob.getAttribute("data-workflow-lobster-run")); return true; }
  var wflobr = ev.target.closest("[data-workflow-lobster-resume]");
  if (wflobr) { void resumeWorkflowLobster(wflobr.getAttribute("data-wf-id"), wflobr.getAttribute("data-workflow-lobster-resume")); return true; }
  var wfedit = ev.target.closest("[data-wf-edit]");
  if (wfedit) { openWorkflowEditor(wfedit.getAttribute("data-wf-edit"), ""); return true; }
  if (ev.target.closest("[data-wf-new]")) {
    resetWorkflowDraft();
    clearErrors();
    go(state.view + "/add=workflow");
    return true;
  }
  var wfDel = ev.target.closest("[data-wf-delete]");
  if (wfDel) {
    if (state.errorsAt === "workflow-delete") clearErrors();
    void askDeleteWorkflow(wfDel.getAttribute("data-wf-delete") || "");
    return true;
  }
  var wfeditStep = ev.target.closest("[data-wf-edit-step]");
  if (wfeditStep) {
    var pair = String(wfeditStep.getAttribute("data-wf-edit-step") || "").split(":");
    openWorkflowEditor(pair[0], pair.slice(1).join(":"));
    return true;
  }
  if (ev.target.closest("[data-wf-blank]")) { buildManualWorkflowDraft(); return true; }
  if (ev.target.closest("[data-wf-step-add]")) { addWorkflowDraftStep(); return true; }
  var wfPhase = ev.target.closest("[data-wf-phase-select]");
  if (wfPhase) {
    state.workflowFocusStep = wfPhase.getAttribute("data-wf-phase-select") || "";
    state.workflowShowAll = false;
    render();
    return true;
  }
  if (ev.target.closest("[data-wf-toggle-all]")) {
    state.workflowShowAll = !state.workflowShowAll;
    render();
    return true;
  }
  var wfRefStep = ev.target.closest("[data-wf-refine-step]");
  if (wfRefStep) { void refineWorkflowWithAgent(wfRefStep.getAttribute("data-wf-refine-step") || ""); return true; }
  if (ev.target.closest("[data-wf-refine-all]")) { void refineWorkflowWithAgent(""); return true; }
  var wfEngineRun = ev.target.closest("[data-wf-engine-run]");
  if (wfEngineRun) { void runWorkflowStart(wfEngineRun.getAttribute("data-wf-engine-run"), { engine: wfEngineRun.getAttribute("data-engine") || "" }); return true; }
  var wfCompare = ev.target.closest("[data-wf-engine-compare]");
  if (wfCompare) { void runWorkflowEngineCompareAction(wfCompare.getAttribute("data-wf-engine-compare") || ""); return true; }
  if (ev.target.closest("[data-reload-session]")) { void reloadPanelSession(); return true; }
  var wfLgRun = ev.target.closest("[data-wf-langgraph-run]");
  if (wfLgRun) { void runWorkflowLangGraph(wfLgRun.getAttribute("data-wf-langgraph-run") || ""); return true; }
  var wfLgResume = ev.target.closest("[data-wf-langgraph-resume]");
  if (wfLgResume) { void resumeWorkflowLangGraph(wfLgResume.getAttribute("data-wf-id"), wfLgResume.getAttribute("data-wf-lg-approval"), wfLgResume.getAttribute("data-wf-langgraph-resume")); return true; }
  var wfLangExport = ev.target.closest("[data-wf-export-langgraph]");
  if (wfLangExport) {
    var wfExportId = wfLangExport.getAttribute("data-wf-export-langgraph");
    var wfExportFormat = wfLangExport.getAttribute("data-format") || "json";
    if (wfLangExport.disabled || !wfExportId) return true;
    wfLangExport.disabled = true;
    void post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "workflow-engine-export", args: { workflowId: wfExportId, engine: "langgraph", format: wfExportFormat } }, "work").then(function (reply) {
      wfLangExport.disabled = false;
      if (!reply || !reply.ok) {
        toast("Could not export the workflow: " + ((reply && reply.errors && reply.errors.join(", ")) || "the gateway did not return a specification"), "err");
        return;
      }
      saveFile(reply.filename, reply.content, wfExportFormat === "python" ? "text/x-python" : "application/json");
    });
    return true;
  }
  return false;
}

function handlePanelStudioAndVoiceClick(ev) {
  if (ev.target.closest("[data-open-studio]")) {
    state.studioAutoOpen = true;
    go(state.view + "/node=squad");
    state.studioAutoOpen = false;
    return true;
  }
  var restyleVibeBtn = ev.target.closest("[data-restyle-vibe]");
  if (restyleVibeBtn) {
    state.restyleVibe = restyleVibeBtn.getAttribute("data-restyle-vibe") || "";
    state.studioBrief = null;
    render();
    return true;
  }
  if (ev.target.closest("[data-restyle-send]")) {
    var rInput = document.querySelector('#drawer [data-restyle-input]');
    var vibeText = (rInput ? rInput.value : (state.restyleVibe || "")).trim();
    if (!vibeText || state.restyleBusy) return true;
    state.restyleVibe = vibeText;
    state.restyleBusy = true;
    var restyleSquad = SNAPSHOT.squad.id;
    state.restyleStatus = "Sending restyle brief to coordinator…";
    render();
    void post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "skin-design", args: { vibe: vibeText } }, "drawer").then(function (res) {
      if (SNAPSHOT.squad?.id !== restyleSquad) return;
      state.restyleBusy = false;
      state.restyleStatus = res && res.ok ? (res.started === false ? "Restyle card queued. " + (res.startError || "") : "Restyle brief sent to " + res.coordinatorId + ".") : ((res && res.errors && res.errors.join(", ")) || "Could not send restyle brief.");
      render();
    });
    return true;
  }
  var artStyleBtn = ev.target.closest("[data-art-style]");
  if (artStyleBtn) {
    state.artStyleId = artStyleBtn.getAttribute("data-art-style") || "";
    state.studioBrief = null;
    render();
    return true;
  }
  if (ev.target.closest("[data-avatar-pack-send]")) {
    var cInput = document.querySelector('#drawer [data-art-style-custom]');
    var customStyle = (cInput ? cInput.value : (state.artStyleCustom || "")).trim();
    var styleId = state.artStyleId || PANEL_VALUES.DEFAULT_ART_STYLE;
    if (state.artStyleBusy) return true;
    state.artStyleCustom = customStyle;
    state.artStyleBusy = true;
    var artSquad = SNAPSHOT.squad.id;
    state.artStyleStatus = "Sending avatar pack brief to coordinator…";
    render();
    void post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "avatar-pack-design", args: { styleId: styleId, customStyle: customStyle } }, "drawer").then(function (res) {
      if (SNAPSHOT.squad?.id !== artSquad) return;
      state.artStyleBusy = false;
      state.artStyleStatus = res && res.ok ? (res.started === false ? "Avatar pack card queued. " + (res.startError || "") : "Avatar pack brief sent to " + res.coordinatorId + ".") : ((res && res.errors && res.errors.join(", ")) || "Could not send avatar pack brief.");
      render();
    });
    return true;
  }
  var copyBrief = ev.target.closest("[data-studio-copy]");
  if (copyBrief) {
    if (copyBrief.disabled) return true;
    var action = copyBrief.getAttribute("data-studio-copy");
    var brief = action === "skin-design"
      ? { vibe: state.restyleVibe || "", preview: true }
      : { styleId: state.artStyleId || undefined, customStyle: state.artStyleCustom || "", preview: true };
    copyBrief.disabled = true;
    void post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: action, args: brief }, "drawer").then(function (res) {
      copyBrief.disabled = false;
      if (!res || !res.ok) return;
      state.studioBrief = { action: action, prompt: res.prompt };
      render();
      copyText(res.prompt);
    });
    return true;
  }
  var wfStepRm = ev.target.closest("[data-wf-step-remove]");
  if (wfStepRm) {
    removeWorkflowDraftStep(Number(wfStepRm.getAttribute("data-wf-step-remove")));
    return true;
  }
  var wfStepMv = ev.target.closest("[data-wf-step-move]");
  if (wfStepMv) {
    var mvParts = String(wfStepMv.getAttribute("data-wf-step-move") || "").split(":");
    moveWorkflowDraftStep(Number(mvParts[0]), Number(mvParts[1]));
    return true;
  }
  if (handleMcpProfilerClick(ev.target)) return true;
  var wfpat = ev.target.closest("[data-wf-use-pattern]");
  if (wfpat) {
    void addWorkflowPattern(wfpat.dataset.wfUsePattern);
    return true;
  }
  var mv = ev.target.closest("[data-move]");
  if (mv) {
    runMove(mv.dataset.move);
    return true;
  }
  var fc = ev.target.closest("[data-face]");
  var vc = ev.target.closest("[data-voice]");
  if (vc) { state.faceFor = vc.dataset.voice; state.voiceDraft = initVoiceDraft(vc.dataset.voice); state.voiceDraftFor = vc.dataset.voice; state.nativeVoicePreview = null; runMove("voice"); return true; }
  if (ev.target.closest("[data-voice-save]")) { void saveVoice(false); return true; }
  if (ev.target.closest("[data-voice-clear]")) { void askVoiceClear(); return true; }
  if (ev.target.closest("[data-native-preview]")) { void nativeVoiceAction("voice-tts-preview"); return true; }
  if (ev.target.closest("[data-native-apply]")) { void nativeVoiceAction("voice-tts-apply"); return true; }
  if (ev.target.closest("[data-native-restore]")) { void nativeVoiceAction("voice-tts-restore"); return true; }
  if (ev.target.closest("[data-openshell-write]")) { void runOpenShellAction("openshell-policies-write"); return true; }
  if (ev.target.closest("[data-openshell-lint]")) { void runOpenShellAction("openshell-policies-lint"); return true; }
  if (ev.target.closest("[data-openshell-apply]")) { void runOpenShellAction("openshell-policies-apply"); return true; }
  if (ev.target.closest("[data-openshell-save-presets]")) { void saveOpenShellPresets(); return true; }
  if (fc) {
    state.faceFor = fc.dataset.face;
    runMove("identity");
    return true;
  }
  var rc = ev.target.closest("[data-refresh-catalog]");
  if (rc) {
    refreshCatalog();
    return true;
  }
  if (modelSuggestClick(ev)) return true;
  return false;
}

function handlePanelNavigationAndTeachClick(ev) {
  var dt = ev.target.closest("[data-dashtab]");
  if (dt) {
    state.dashboardTab = dt.dataset.dashtab;
    render();
    return true;
  }
  var gt = ev.target.closest("[data-goto]");
  if (gt) {
    go(state.view + gt.dataset.goto);
    return true;
  }
  var toView = ev.target.closest("[data-view]");
  if (toView) {
    go("#" + toView.getAttribute("data-view"));
    return true;
  }
  var cm = ev.target.closest("[data-chat-member]");
  if (cm) {
    ev.stopPropagation();
    openAgentChat(cm.getAttribute("data-chat-member"));
    return true;
  }
  var ag = ev.target.closest("[data-ask-grant]");
  if (ag) {
    void grantAskAccess(ag.getAttribute("data-ask-grant"));
    return true;
  }
  if (ev.target.closest("[data-system-setup]")) {
    void setupSystemAgent();
    return true;
  }
  var t = ev.target.closest("[data-id]");
  if (t) {
    if (t.hasAttribute("data-agent-card") && typeof openAgentCardModal === "function") {
      openAgentCardModal(t.dataset.id);
    } else {
      go(state.view + "/node=" + encodeURIComponent(t.dataset.id));
    }
    return true;
  }
  var x = ev.target.closest("[data-close]");
  if (x) {
    go(state.view);
    return true;
  }
  var kc = ev.target.closest("[data-card]");
  if (kc) {
    openCard(kc.getAttribute("data-card"));
    return true;
  }
  var cardSession = ev.target.closest("[data-card-session]");
  if (cardSession) {
    var cd = state.cardDetail && state.cardDetail.card;
    // The host's one frame-to-parent bridge: it validates the frame and the key, then opens that
    // session in chat. No URL or credential crosses it.
    if (cd && cd.sessionKey && window.parent && window.parent !== window) {
      var msg = { type: "openclaw-plugin-session-open", sessionKey: cd.sessionKey };
      if (cd.agentId) msg.agentId = cd.agentId;
      window.parent.postMessage(msg, "*");
    }
    return true;
  }
  var c = ev.target.closest("[data-copy]");
  if (c) {
    copyText(c.dataset.copy);
  }
  var guardAllow = ev.target.closest("[data-guard-allow]");
  if (guardAllow) {
    void runGuardAllow(guardAllow);
    return true;
  }
  var guardRevoke = ev.target.closest("[data-guard-revoke]");
  if (guardRevoke) {
    void askGuardRevoke(guardRevoke);
    return true;
  }
  var teachOpen = ev.target.closest("[data-teach-open]");
  if (teachOpen) {
    var teachCard = state.cardDetail && state.cardDetail.card;
    if (teachCard) beginTeach(teachCard.id);
    return true;
  }
  var teachCancel = ev.target.closest("[data-teach-cancel]");
  if (teachCancel) {
    cancelTeach();
    return true;
  }
  var teachSubmit = ev.target.closest("[data-teach-submit]");
  if (teachSubmit) {
    void submitTeach();
    return true;
  }
  return false;
}

/** The panel's click router: menus, subtabs, nav links and every data-* action button. */
export function onPanelClick(ev) {
  var wfItem = ev.target.closest(".wf-menu button");
  var wfMenus = document.querySelectorAll("details.wf-more[open]");
  for (var wm = 0; wm < wfMenus.length; wm++) if (wfItem || !wfMenus[wm].contains(/** @type {Node} */ (ev.target))) wfMenus[wm].open = false;
  if (handlePanelNavAndBoardClick(ev)) return;
  if (handlePanelHealthAndScanClick(ev)) return;
  if (handlePanelWorkflowClick(ev)) return;
  if (handlePanelStudioAndVoiceClick(ev)) return;
  handlePanelNavigationAndTeachClick(ev);
}
document.addEventListener("click", onPanelClick);
