import { PANEL_VALUES } from "../../panel-values.js";
import { PANEL_NAMING_THEMES, SNAPSHOT, activateSubtab, state, switchSquad } from "./01-squad-query.js";
import { addProjectRow, removeProjectRow } from "./01b-creature-face.js";
import { askGuardRevoke, runGuardAllow, runOpenShellAction, saveOpenShellPresets, startCard } from "../forms/02b-preserved-work-task.js";
import { approveCard, giveWork, retryCard, returnCard, victory } from "../journey/03-card-retry-button.js";
import { createDraft, submitCreate } from "../journey/04-journey-after-render.js";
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
import { clearErrors } from "../forms/09-field-markup.js";
import { askVoiceClear, initVoiceDraft, nativeVoiceAction, runExportTemplatesAction, saveVoice } from "../forms/09b-restyle-card-markup.js";
import { beginTeach, cancelTeach, submitTeach } from "../results/10a-render-roi-strip.js";
import { openCard } from "../drawers/10b-card-drawer.js";
import { openAgentCardModal } from "../drawers/10c-agent-card-modal.js";
import { copyText, post, reloadPanelSession, saveFile, toast } from "./11-read-form.js";
import { removeClick, runDispatchAction, runMove, runReconcileAction, runSyncBoardAction, save } from "./11b-resume-job.js";
import { render } from "../drawers/12-first-drawer-control.js";
import { grantAskAccess, setupSystemAgent } from "../drawers/12a-welcome-view.js";
import { openAgentChat } from "../drawers/12b-create-starter.js";
import { go } from "./13b-on-browse-click.js";
/** The panel's click router: menus, subtabs, nav links and every data-* action button. */
export function onPanelClick(ev) {
  var wfItem = ev.target.closest(".wf-menu button");
  var wfMenus = document.querySelectorAll("details.wf-more[open]");
  for (var wm = 0; wm < wfMenus.length; wm++) if (wfItem || !wfMenus[wm].contains(/** @type {Node} */ (ev.target))) wfMenus[wm].open = false;
  var v = ev.target.closest(".views a");
  if (v) {
    ev.preventDefault();
    var navHref = v.getAttribute("href");
    if (navHref === "#workflows" && state.view === "#workshop") state.workflowsSubtab = "dag";
    if (navHref === "#cabinet" && state.view === "#journey") state.boardSubtab = "kanban";
    go(navHref);
    return;
  }
  var sub = ev.target.closest("[data-subtab]");
  if (sub) {
    activateSubtab(sub.getAttribute("data-subtab"));
    return;
  }
  var cr = ev.target.closest("[data-create]");
  if (cr) {
    void submitCreate();
    return;
  }
  var sw2 = ev.target.closest("[data-switch]");
  if (sw2) {
    void switchSquad(sw2.dataset.switch);
    return;
  }
  var sv = ev.target.closest("[data-save]");
  if (sv) {
    void save("save");
    return;
  }
  var gw = ev.target.closest("[data-give-work]");
  if (gw) {
    void giveWork();
    return;
  }
  var cs = ev.target.closest("[data-card-start]");
  if (cs) {
    void startCard(cs.dataset.cardStart);
    return;
  }
  var skipTop = ev.target.closest("[data-needs-skip]");
  if (skipTop) {
    needsSkip(skipTop.getAttribute("data-needs-skip"));
    return;
  }
  if (ev.target.closest("[data-away-close]")) {
    if (state.away) state.away.closed = true;
    render();
    return;
  }
  if (ev.target.closest("[data-away-replay]")) {
    state.replaySince = state.away ? state.away.since : 0;
    if (state.away) state.away.closed = true;
    go("#journey");
    return;
  }
  var ca = ev.target.closest("[data-card-approve]");
  if (ca) {
    void approveCard(ca.dataset.cardApprove);
    return;
  }
  if (reviewDiffClick(ev)) return;
  var rr = ev.target.closest("[data-review-run]");
  if (rr) {
    void runReview(rr.dataset.reviewRun);
    return;
  }
  var rd = ev.target.closest("[data-review-discard]");
  if (rd) {
    void askDiscardReview(rd.dataset.reviewDiscard);
    return;
  }
  var cr = ev.target.closest("[data-card-retry]");
  if (cr) {
    void retryCard(cr.dataset.cardRetry);
    return;
  }
  var retOpen = ev.target.closest("[data-return-open]");
  if (retOpen) {
    state.returnFor = retOpen.getAttribute("data-return-open");
    state.returnNote = "";
    clearErrors();
    render();
    var retNote = document.querySelector("#drawer [data-return-note]");
    if (retNote) retNote.focus();
    return;
  }
  if (ev.target.closest("[data-return-cancel]")) {
    state.returnFor = "";
    state.returnNote = "";
    clearErrors();
    render();
    return;
  }
  var retSend = ev.target.closest("[data-return-send]");
  if (retSend) {
    void returnCard(retSend.getAttribute("data-return-send"));
    return;
  }
  var ch = ev.target.closest("[data-card-history]");
  if (ch) {
    state.cardHistoryOpen = !(ch.parentNode && ch.parentNode.open);
    return;
  }
  var cmdFill = ev.target.closest("[data-cmd-fill]");
  if (cmdFill) {
    commandFill(cmdFill.getAttribute("data-cmd-fill"));
    return;
  }
  var wpick = ev.target.closest("[data-work-pick]");
  if (wpick) {
    state.workMember = wpick.dataset.workPick;
    render();
    var pickAgain = document.querySelector('[data-work-pick="' + state.workMember + '"]');
    if (pickAgain) pickAgain.focus();
    return;
  }
  if (ev.target.closest("[data-toggle-flight]")) {
    state.showAllFlight = !state.showAllFlight;
    render();
    return;
  }
  if (ev.target.closest("[data-toggle-finished]")) {
    state.showAllFinished = !state.showAllFinished;
    render();
    return;
  }
  var tgs = ev.target.closest("[data-toggle-scopes]");
  if (tgs) {
    state.showAllScopes = !state.showAllScopes;
    render();
    return;
  }
  if (removeClick(ev.target)) return;
  var dp = ev.target.closest("[data-dispatch]");
  if (dp) {
    void runDispatchAction();
    return;
  }
  var nsa = ev.target.closest("[data-next-action]");
  if (nsa) {
    if (nsa.dataset.nextAction === "upsert-board") void runSyncBoardAction();
    return;
  }
  var rec = ev.target.closest("[data-reconcile]");
  if (rec) {
    void runReconcileAction();
    return;
  }
  var exp = ev.target.closest("[data-export-templates]");
  if (exp) {
    void runExportTemplatesAction(exp.dataset.exportTemplates === "1");
    return;
  }
  var sadd = ev.target.closest("[data-scan-add]");
  if (sadd) {
    beginScanConfirm();
    return;
  }
  var sconf = ev.target.closest("[data-scan-confirm-add]");
  if (sconf) {
    void confirmScanAdd();
    return;
  }
  var scancl = ev.target.closest("[data-scan-cancel-add]");
  if (scancl) {
    cancelScanConfirm();
    return;
  }
  var sask = ev.target.closest("[data-scan-ask]");
  if (sask) {
    void runScanAsk();
    return;
  }
  var sappr = ev.target.closest("[data-scan-approve]");
  if (sappr) {
    void approveScanProposal();
    return;
  }
  var sdisc = ev.target.closest("[data-scan-discard]");
  if (sdisc) {
    discardScanProposal();
    return;
  }
  var discScan = ev.target.closest("[data-discover-scan]");
  if (discScan) {
    void fetchDiscoverEphemerals();
    return;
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
    return;
  }
  var discDismiss = ev.target.closest("[data-discover-dismiss]");
  if (discDismiss) {
    dismissDiscoverCandidate(discDismiss.getAttribute("data-discover-dismiss"));
    return;
  }
  var wfask = ev.target.closest("[data-workflow-ask]");
  if (wfask) {
    void askWorkflowPropose();
    return;
  }
  var wfappr = ev.target.closest("[data-workflow-approve]");
  if (wfappr) {
    if (wfappr.hasAttribute("data-wf-id") && wfappr.hasAttribute("data-wf-step")) {
      void approveWorkflowGate(wfappr);
    } else {
      void approveWorkflowProposal();
    }
    return;
  }
  var wfpReview = ev.target.closest("[data-wfpending-review]");
  if (wfpReview) {
    reviewPendingWorkflow(wfpReview.getAttribute("data-wfpending-review"));
    return;
  }
  var wfpReject = ev.target.closest("[data-wfpending-reject]");
  if (wfpReject) {
    void rejectPendingWorkflow(wfpReject.getAttribute("data-wfpending-reject"), wfpReject.getAttribute("data-proposal-id"));
    return;
  }
  var wfdisc = ev.target.closest("[data-workflow-discard]");
  if (wfdisc) {
    discardWorkflowProposal();
    return;
  }
  var projAdd = ev.target.closest("[data-project-add]");
  if (projAdd) {
    addProjectRow();
    return;
  }
  var projRemove = ev.target.closest("[data-project-remove]");
  if (projRemove) {
    removeProjectRow(projRemove.getAttribute("data-project-remove"));
    return;
  }
  var wfadv = ev.target.closest("[data-workflow-start]");
  if (wfadv) {
    void runWorkflowStart(wfadv.dataset.workflowStart);
    return;
  }
  var wfDirect = ev.target.closest("[data-wf-direct-run]");
  if (wfDirect) {
    void runWorkflowStart(wfDirect.getAttribute("data-wf-direct-run"), { engine: "direct" });
    return;
  }
  var wfWb = ev.target.closest("[data-wf-workboard-run]");
  if (wfWb) {
    void runWorkflowStart(wfWb.getAttribute("data-wf-workboard-run"), { engine: "workboard" });
    return;
  }
  var wfDirectResume = ev.target.closest("[data-wf-direct-resume]");
  if (wfDirectResume) {
    void resumeDirectWorkflowAction(wfDirectResume);
    return;
  }
  var wfgrade = ev.target.closest("[data-workflow-grade]");
  if (wfgrade) {
    void runWorkflowGrade(wfgrade.getAttribute("data-workflow-grade"));
    return;
  }
  var wfrate = ev.target.closest("[data-grade-rate-save]");
  if (wfrate) {
    void saveWorkflowGradeRating(wfrate);
    return;
  }
  var suggestion = ev.target.closest("[data-grade-decision]");
  if (suggestion) {
    void decideGradeSuggestion(suggestion);
    return;
  }
  var wflob = ev.target.closest("[data-workflow-lobster-run]");
  if (wflob) {
    void runWorkflowLobster(wflob.getAttribute("data-workflow-lobster-run"));
    return;
  }
  var wflobr = ev.target.closest("[data-workflow-lobster-resume]");
  if (wflobr) {
    void resumeWorkflowLobster(wflobr.getAttribute("data-wf-id"), wflobr.getAttribute("data-workflow-lobster-resume"));
    return;
  }
  var wfedit = ev.target.closest("[data-wf-edit]");
  if (wfedit) {
    openWorkflowEditor(wfedit.getAttribute("data-wf-edit"), "");
    return;
  }
  if (ev.target.closest("[data-wf-new]")) {
    resetWorkflowDraft();
    clearErrors();
    go(state.view + "/add=workflow");
    return;
  }
  var wfDel = ev.target.closest("[data-wf-delete]");
  if (wfDel) {
    if (state.errorsAt === "workflow-delete") clearErrors();
    void askDeleteWorkflow(wfDel.getAttribute("data-wf-delete") || "");
    return;
  }
  var wfeditStep = ev.target.closest("[data-wf-edit-step]");
  if (wfeditStep) {
    var pair = String(wfeditStep.getAttribute("data-wf-edit-step") || "").split(":");
    openWorkflowEditor(pair[0], pair.slice(1).join(":"));
    return;
  }
  if (ev.target.closest("[data-wf-blank]")) {
    buildManualWorkflowDraft();
    return;
  }
  if (ev.target.closest("[data-wf-step-add]")) {
    addWorkflowDraftStep();
    return;
  }
  var wfPhase = ev.target.closest("[data-wf-phase-select]");
  if (wfPhase) {
    state.workflowFocusStep = wfPhase.getAttribute("data-wf-phase-select") || "";
    state.workflowShowAll = false;
    render();
    return;
  }
  if (ev.target.closest("[data-wf-toggle-all]")) {
    state.workflowShowAll = !state.workflowShowAll;
    render();
    return;
  }
  var wfRefStep = ev.target.closest("[data-wf-refine-step]");
  if (wfRefStep) {
    void refineWorkflowWithAgent(wfRefStep.getAttribute("data-wf-refine-step") || "");
    return;
  }
  if (ev.target.closest("[data-wf-refine-all]")) {
    void refineWorkflowWithAgent("");
    return;
  }
  var wfEngineRun = ev.target.closest("[data-wf-engine-run]");
  if (wfEngineRun) {
    void runWorkflowStart(wfEngineRun.getAttribute("data-wf-engine-run"), { engine: wfEngineRun.getAttribute("data-engine") || "" });
    return;
  }
  var wfCompare = ev.target.closest("[data-wf-engine-compare]");
  if (wfCompare) {
    void runWorkflowEngineCompareAction(wfCompare.getAttribute("data-wf-engine-compare") || "");
    return;
  }
  if (ev.target.closest("[data-reload-session]")) {
    void reloadPanelSession();
    return;
  }
  var wfLgRun = ev.target.closest("[data-wf-langgraph-run]");
  if (wfLgRun) {
    void runWorkflowLangGraph(wfLgRun.getAttribute("data-wf-langgraph-run") || "");
    return;
  }
  var wfLgResume = ev.target.closest("[data-wf-langgraph-resume]");
  if (wfLgResume) {
    void resumeWorkflowLangGraph(wfLgResume.getAttribute("data-wf-id"), wfLgResume.getAttribute("data-wf-lg-approval"), wfLgResume.getAttribute("data-wf-langgraph-resume"));
    return;
  }
  var wfLangExport = ev.target.closest("[data-wf-export-langgraph]");
  if (wfLangExport) {
    var wfExportId = wfLangExport.getAttribute("data-wf-export-langgraph");
    var wfExportFormat = wfLangExport.getAttribute("data-format") || "json";
    if (wfLangExport.disabled || !wfExportId) return;
    wfLangExport.disabled = true;
    void post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "workflow-engine-export", args: { workflowId: wfExportId, engine: "langgraph", format: wfExportFormat } }, "work").then(function (reply) {
      wfLangExport.disabled = false;
      if (!reply || !reply.ok) {
        toast("Could not export the workflow: " + ((reply && reply.errors && reply.errors.join(", ")) || "the gateway did not return a specification"), "err");
        return;
      }
      saveFile(reply.filename, reply.content, wfExportFormat === "python" ? "text/x-python" : "application/json");
    });
    return;
  }
  if (ev.target.closest("[data-open-studio]")) {
    state.studioAutoOpen = true;
    go(state.view + "/node=squad");
    state.studioAutoOpen = false;
    return;
  }
  var genThemeBtn = ev.target.closest("[data-generate-theme-names]");
  if (genThemeBtn) {
    var themes = typeof PANEL_NAMING_THEMES !== "undefined" ? PANEL_NAMING_THEMES : [];
    var sel = document.querySelector('#view-create select[data-f="namingTheme"]');
    var themeId = (sel && sel.value) || "";
    var picked = themes.find(function (t) { return t.id === themeId; }) || themes[0];
    if (picked && picked.names && picked.names.length) {
      var d = createDraft();
      d.namingTheme = picked.id;
      if (sel) sel.value = picked.id;
      var inputs = document.querySelectorAll("#view-create [data-member-name]");
      var taken = {};
      var nextMap = {};
      var cursor = Math.floor(Math.random() * picked.names.length);
      for (var ii = 0; ii < inputs.length; ii++) {
        var nameVal = "";
        for (var tries = 0; tries < picked.names.length; tries++) {
          var cand = picked.names[(cursor + tries) % picked.names.length];
          if (!taken[cand.toLowerCase()]) { nameVal = cand; cursor = (cursor + tries + 1) % picked.names.length; break; }
        }
        if (!nameVal) { nameVal = picked.names[ii % picked.names.length] + " " + (Math.floor(ii / picked.names.length) + 2); }
        taken[nameVal.toLowerCase()] = 1;
        inputs[ii].value = nameVal;
        var rid = inputs[ii].getAttribute("data-member-name");
        if (rid) nextMap[rid] = nameVal;
      }
      d.memberNames = nextMap;
    }
    return;
  }
  var funNameBtn = ev.target.closest("[data-fun-name]");
  if (funNameBtn) {
    var targetId = funNameBtn.getAttribute("data-fun-name") || "";
    var themesList = typeof PANEL_NAMING_THEMES !== "undefined" ? PANEL_NAMING_THEMES : [];
    var activeTheme = (SNAPSHOT && SNAPSHOT.squad && SNAPSHOT.squad.namingTheme) || "";
    var themeObj = themesList.find(function (t) { return t.id === activeTheme; });
    var pool = themeObj && themeObj.names && themeObj.names.length ? themeObj.names : PANEL_VALUES.FUN_NAMES;
    var used = {};
    var allRoster = ((SNAPSHOT && SNAPSHOT.members) || []).concat((SNAPSHOT && SNAPSHOT.ephemerals) || []);
    for (var ur = 0; ur < allRoster.length; ur++) {
      if (allRoster[ur].id === targetId) continue;
      var rn = allRoster[ur].identity && allRoster[ur].identity.name;
      if (rn) used[String(rn).trim().toLowerCase()] = 1;
    }
    var nameInput = document.querySelector('#drawer input[data-f="name"]');
    if (nameInput) {
      var cur = nameInput.value.trim();
      var idx = pool.indexOf(cur);
      var chosen = "";
      for (var step = 1; step <= pool.length; step++) {
        var nextCand = pool[(idx + step) % pool.length];
        if (!used[nextCand.toLowerCase()]) { chosen = nextCand; break; }
      }
      nameInput.value = chosen || pool[(idx + 1) % pool.length];
      nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    }
    return;
  }
  var restyleVibeBtn = ev.target.closest("[data-restyle-vibe]");
  if (restyleVibeBtn) {
    state.restyleVibe = restyleVibeBtn.getAttribute("data-restyle-vibe") || "";
    state.studioBrief = null;
    render();
    return;
  }
  if (ev.target.closest("[data-restyle-send]")) {
    var rInput = document.querySelector('#drawer [data-restyle-input]');
    var vibeText = (rInput ? rInput.value : (state.restyleVibe || "")).trim();
    if (!vibeText || state.restyleBusy) return;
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
    return;
  }
  var artStyleBtn = ev.target.closest("[data-art-style]");
  if (artStyleBtn) {
    state.artStyleId = artStyleBtn.getAttribute("data-art-style") || "";
    state.studioBrief = null;
    render();
    return;
  }
  if (ev.target.closest("[data-avatar-pack-send]")) {
    var cInput = document.querySelector('#drawer [data-art-style-custom]');
    var customStyle = (cInput ? cInput.value : (state.artStyleCustom || "")).trim();
    var styleId = state.artStyleId || PANEL_VALUES.DEFAULT_ART_STYLE;
    if (state.artStyleBusy) return;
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
    return;
  }
  var copyBrief = ev.target.closest("[data-studio-copy]");
  if (copyBrief) {
    if (copyBrief.disabled) return;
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
    return;
  }
  var wfStepRm = ev.target.closest("[data-wf-step-remove]");
  if (wfStepRm) {
    removeWorkflowDraftStep(Number(wfStepRm.getAttribute("data-wf-step-remove")));
    return;
  }
  var wfStepMv = ev.target.closest("[data-wf-step-move]");
  if (wfStepMv) {
    var mvParts = String(wfStepMv.getAttribute("data-wf-step-move") || "").split(":");
    moveWorkflowDraftStep(Number(mvParts[0]), Number(mvParts[1]));
    return;
  }
  if (handleMcpProfilerClick(ev.target)) return;
  var wfpat = ev.target.closest("[data-wf-use-pattern]");
  if (wfpat) {
    void addWorkflowPattern(wfpat.dataset.wfUsePattern);
    return;
  }
  var mv = ev.target.closest("[data-move]");
  if (mv) {
    runMove(mv.dataset.move);
    return;
  }
  var fc = ev.target.closest("[data-face]");
  var vc = ev.target.closest("[data-voice]");
  if (vc) { state.faceFor = vc.dataset.voice; state.voiceDraft = initVoiceDraft(vc.dataset.voice); state.voiceDraftFor = vc.dataset.voice; state.nativeVoicePreview = null; runMove("voice"); return; }
  if (ev.target.closest("[data-voice-save]")) { void saveVoice(false); return; }
  if (ev.target.closest("[data-voice-clear]")) { void askVoiceClear(); return; }
  if (ev.target.closest("[data-native-preview]")) { void nativeVoiceAction("voice-tts-preview"); return; }
  if (ev.target.closest("[data-native-apply]")) { void nativeVoiceAction("voice-tts-apply"); return; }
  if (ev.target.closest("[data-native-restore]")) { void nativeVoiceAction("voice-tts-restore"); return; }
  if (ev.target.closest("[data-openshell-write]")) { void runOpenShellAction("openshell-policies-write"); return; }
  if (ev.target.closest("[data-openshell-lint]")) { void runOpenShellAction("openshell-policies-lint"); return; }
  if (ev.target.closest("[data-openshell-apply]")) { void runOpenShellAction("openshell-policies-apply"); return; }
  if (ev.target.closest("[data-openshell-save-presets]")) { void saveOpenShellPresets(); return; }
  if (fc) {
    state.faceFor = fc.dataset.face;
    runMove("identity");
    return;
  }
  var rc = ev.target.closest("[data-refresh-catalog]");
  if (rc) {
    refreshCatalog();
    return;
  }
  if (modelSuggestClick(ev)) return;
  var vt = ev.target.closest("[data-victory-test]");
  if (vt) {
    var vsel = document.querySelector('#drawer select[data-f="victory"]');
    victory((vsel && vsel.value) || "banner", null);
    return;
  }
  var dt = ev.target.closest("[data-dashtab]");
  if (dt) {
    state.dashboardTab = dt.dataset.dashtab;
    render();
    return;
  }
  var gt = ev.target.closest("[data-goto]");
  if (gt) {
    go(state.view + gt.dataset.goto);
    return;
  }
  var toView = ev.target.closest("[data-view]");
  if (toView) {
    go("#" + toView.getAttribute("data-view"));
    return;
  }
  var cm = ev.target.closest("[data-chat-member]");
  if (cm) {
    ev.stopPropagation();
    openAgentChat(cm.getAttribute("data-chat-member"));
    return;
  }
  var ag = ev.target.closest("[data-ask-grant]");
  if (ag) {
    void grantAskAccess(ag.getAttribute("data-ask-grant"));
    return;
  }
  if (ev.target.closest("[data-system-setup]")) {
    void setupSystemAgent();
    return;
  }
  var t = ev.target.closest("[data-id]");
  if (t) {
    if (t.hasAttribute("data-agent-card") && typeof openAgentCardModal === "function") {
      openAgentCardModal(t.dataset.id);
    } else {
      go(state.view + "/node=" + encodeURIComponent(t.dataset.id));
    }
    return;
  }
  var x = ev.target.closest("[data-close]");
  if (x) {
    go(state.view);
    return;
  }
  var kc = ev.target.closest("[data-card]");
  if (kc) {
    if (kc.classList.contains("jnode")) state.journeyReturn = kc.getAttribute("data-card");
    openCard(kc.getAttribute("data-card"));
    return;
  }
  var cs = ev.target.closest("[data-card-session]");
  if (cs) {
    var cd = state.cardDetail && state.cardDetail.card;
    // The host's one frame-to-parent bridge: it validates the frame and the key, then opens that
    // session in chat. No URL or credential crosses it.
    if (cd && cd.sessionKey && window.parent && window.parent !== window) {
      var msg = { type: "openclaw-plugin-session-open", sessionKey: cd.sessionKey };
      if (cd.agentId) msg.agentId = cd.agentId;
      window.parent.postMessage(msg, "*");
    }
    return;
  }
  var c = ev.target.closest("[data-copy]");
  if (c) {
    copyText(c.dataset.copy);
  }
  var guardAllow = ev.target.closest("[data-guard-allow]");
  if (guardAllow) {
    void runGuardAllow(guardAllow);
    return;
  }
  var guardRevoke = ev.target.closest("[data-guard-revoke]");
  if (guardRevoke) {
    void askGuardRevoke(guardRevoke);
    return;
  }
  var teachOpen = ev.target.closest("[data-teach-open]");
  if (teachOpen) {
    var teachCard = state.cardDetail && state.cardDetail.card;
    if (teachCard) beginTeach(teachCard.id);
    return;
  }
  var teachCancel = ev.target.closest("[data-teach-cancel]");
  if (teachCancel) {
    cancelTeach();
    return;
  }
  var teachSubmit = ev.target.closest("[data-teach-submit]");
  if (teachSubmit) {
    void submitTeach();
    return;
  }
}
document.addEventListener("click", onPanelClick);
