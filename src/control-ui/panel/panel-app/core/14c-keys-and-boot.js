import { splitList } from "../../../../tab-rules/edit-model.js";
import { SNAPSHOT, state } from "./01-squad-query.js";
import { activeOpenShellPresets } from "../forms/02b-preserved-work-task.js";
import { parseHash } from "../squad/04b-empty-catalog.js";
import { awayReturn, commandFill, commandSync, onNeedsKeydown } from "../squad/05-member-status.js";
import { pollTick, stopPollTimer } from "../squad/05b-away-recap-markup.js";
import { openWorkflowEditor } from "../workflows/07b-render-workflow-proposal-review.js";
import { clearMcpPreview, mcpDraft, mcpSelectedServerNames, mcpUsedProfileIds } from "../workflows/07d-mcp-profiler.js";
import { clearErrors } from "../forms/09-field-markup.js";
import { initVoiceDraft } from "../forms/09b-restyle-card-markup.js";
import { submitDashboardDesign } from "../results/10-dash-task-rows.js";
import { openCard } from "../drawers/10b-card-drawer.js";
import { applySkin, resumeJob } from "./11b-resume-job.js";
import { render } from "../drawers/12-first-drawer-control.js";
import { catalogProposals, welcomeDraft } from "../drawers/12a-welcome-view.js";
import { askDisband, closeStartStep, createStarter, csvAdd, csvPop, csvRemove, loadoutHidden, openStartStep, startUp, upCanStart } from "../drawers/12b-create-starter.js";
import { askRejectProposal, dismissProposal, focusProposalEdit, onProposalChipClick, removeProposalEphemeral, saveProposalEdit, updateProposalDraftField } from "../drawers/12c-squad-proposals.js";
import { loadoutFill, loadoutSet, pickStockTemplate } from "./13-loadout-set.js";
import { go } from "./13b-on-browse-click.js";
import { previewSkinDraft } from "../workflows/14-remember-scan-model.js";
document.addEventListener("click", function (ev) {
  var t = ev.target && ev.target.closest ? ev.target : null;
  if (!t) return;
  var hit;
  if (t.closest("[data-w-create]")) { void createStarter(); return; }
  if (t.closest("[data-w-custom]")) { state.welcomeMode = "custom"; render(); return; }
  if (t.closest("[data-w-back]")) { state.welcomeMode = ""; clearErrors(); render(); return; }
  if (t.closest("[data-up-open]")) { go("#fight"); void openStartStep(""); return; }
  if (t.closest("[data-up-start]")) { void startUp(); return; }
  if (t.closest("[data-up-close]")) { closeStartStep(); return; }
  if ((hit = t.closest("[data-prop-approve]"))) { void openStartStep(hit.getAttribute("data-prop-approve")); return; }
  if ((hit = t.closest("[data-prop-edit]"))) {
    var editId = hit.getAttribute("data-prop-edit");
    var found = catalogProposals().filter(function (p) { return p.id === editId; })[0];
    if (found) state.propEdit = { id: editId, squad: JSON.parse(JSON.stringify(found.squad)) };
    render();
    return;
  }
  if ((hit = t.closest("[data-prop-save]"))) { void saveProposalEdit(hit.getAttribute("data-prop-save")); return; }
  if (t.closest("[data-prop-cancel]")) { state.propEdit = null; render(); return; }
  if ((hit = t.closest("[data-prop-rm]"))) {
    if (state.propEdit) state.propEdit.squad.specialists.splice(Number(hit.getAttribute("data-prop-rm")), 1);
    render();
    return;
  }
  if ((hit = t.closest("[data-pedit-remove-eph]"))) {
    removeProposalEphemeral(Number(hit.getAttribute("data-pedit-remove-eph")));
    return;
  }
  if ((hit = t.closest("[data-prop-dismiss]"))) {
    dismissProposal(hit.getAttribute("data-prop-dismiss"));
    return;
  }
  if ((hit = t.closest("[data-prop-edit-focus]"))) {
    focusProposalEdit(hit.getAttribute("data-prop-edit-focus"));
    return;
  }
  if (t.closest("[data-remove-squad]")) { void askDisband(); return; }
  if ((hit = t.closest("[data-prop-reject]"))) { void askRejectProposal(hit.getAttribute("data-prop-reject")); return; }
  if (t.closest("[data-proposal-chip]")) { onProposalChipClick(); return; }
  if ((hit = t.closest("[data-stock-pick]"))) { pickStockTemplate(hit.getAttribute("data-stock-pick")); return; }
  if ((hit = t.closest("[data-tok-remove]"))) {
    var rk = hit.getAttribute("data-tok-remove");
    var rh = loadoutHidden(rk);
    if (rh) loadoutSet(rk, csvRemove(rh.value, hit.getAttribute("data-tok")), "");
    return;
  }
  if ((hit = t.closest("[data-tok-add]"))) {
    var ak = hit.getAttribute("data-tok-add");
    var ah = loadoutHidden(ak);
    var typed = document.querySelector('#drawer [data-tok-input="' + ak + '"]');
    if (ah) loadoutSet(ak, csvAdd(ah.value, hit.getAttribute("data-tok")), typed ? typed.value : "");
    return;
  }
  if (t.closest("[data-loadout-fill]")) { loadoutFill(); return; }
  if ((hit = t.closest("[data-dashboard-design]"))) { void submitDashboardDesign(hit); return; }
});
document.addEventListener("change", function (ev) {
  if (ev.target && ev.target.matches && ev.target.matches("[data-up-backing-ack]") && state.up) {
    state.up.backingAck = !!ev.target.checked;
    render();
    return;
  }
  if (ev.target && ev.target.matches && ev.target.matches("[data-up-ack]") && state.up) {
    state.up.ack = !!ev.target.checked;
    var startBtn = ev.target.closest(".start")?.querySelector("[data-up-start]");
    if (startBtn) startBtn.disabled = !upCanStart(state.up);
  }
  if (ev.target && ev.target.matches && ev.target.matches("[data-openshell-preset]")) {
    var presetId = ev.target.getAttribute("data-openshell-preset");
    var draft = activeOpenShellPresets().slice();
    var idx = draft.indexOf(presetId);
    if (ev.target.checked && idx < 0) draft.push(presetId);
    if (!ev.target.checked && idx >= 0) draft.splice(idx, 1);
    var existingDraft = state.openshellPresetsDraft;
    state.openshellPresetsDraft = { presets: draft, baseDigest: existingDraft ? existingDraft.baseDigest : SNAPSHOT.manifestDigest ?? null };
    return;
  }
  if (ev.target && ev.target.matches && ev.target.matches("[data-pf]")) {
    updateProposalDraftField(ev.target.getAttribute("data-pf"), ev.target.value);
  }
  if (ev.target && ev.target.matches && ev.target.matches("[data-pedit]")) {
    updateProposalDraftField(ev.target.getAttribute("data-pedit"), ev.target.value);
  }
});
document.addEventListener("input", function (ev) {
  var el = ev.target;
  if (el && el.matches && el.matches("[data-return-note]")) state.returnNote = el.value;
  if (el && el.matches && el.matches("[data-diff-draft]") && state.diffDraft) state.diffDraft.body = el.value;
  if (el && el.matches && el.matches("[data-w]")) welcomeDraft()[el.getAttribute("data-w")] = el.value;
  if (el && el.matches && el.matches("[data-pf]") && el.tagName === "INPUT") {
    updateProposalDraftField(el.getAttribute("data-pf"), el.value);
  }
  if (el && el.matches && el.matches("[data-pedit]") && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) {
    updateProposalDraftField(el.getAttribute("data-pedit"), el.value);
  }
});
window.addEventListener("message", function (ev) {
  if (window.parent === window || ev.source !== window.parent) return;
  var data = ev && ev.data;
  if (!data || data.type !== "openclaw:widget-theme" || !data.tokens || typeof data.tokens !== "object") return;
  state.hostTheme = { mode: data.mode === "light" ? "light" : "dark", tokens: data.tokens };
  if (document.querySelector("#drawer [data-skin-editor]:not([hidden])")) previewSkinDraft();
  else if (SNAPSHOT && SNAPSHOT.skin) applySkin(SNAPSHOT.skin);
});
document.addEventListener("keydown", function (ev) {
  var tab = ev.target;
  if (!tab || !tab.matches || !tab.matches(".sub-pill") || ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
  var tabs = Array.from(tab.parentElement.querySelectorAll(".sub-pill"));
  var index = tabs.indexOf(tab);
  if (ev.key === "ArrowRight") index = (index + 1) % tabs.length;
  else if (ev.key === "ArrowLeft") index = (index - 1 + tabs.length) % tabs.length;
  else if (ev.key === "Home") index = 0;
  else if (ev.key === "End") index = tabs.length - 1;
  else return;
  ev.preventDefault();
  tabs[index].click();
});
// Capture: the drawer's Enter-saves rule must not see the Enter that adds a token.
document.addEventListener("keydown", function (ev) {
  var el = ev.target;
  if (!el || !el.matches || !el.matches("[data-tok-input]")) return;
  var key = el.getAttribute("data-tok-input");
  var hidden = loadoutHidden(key);
  if (!hidden) return;
  if ((ev.key === "Enter" || ev.key === ",") && el.value.trim() !== "") {
    ev.preventDefault();
    ev.stopPropagation();
    loadoutSet(key, csvAdd(hidden.value, el.value), "");
  } else if (ev.key === "Backspace" && el.value === "" && splitList(hidden.value).length) {
    ev.preventDefault();
    loadoutSet(key, csvPop(hidden.value), "");
  }
}, true);
// Enter or Space on a wiring card opens that member, as a click does.
document.addEventListener("keydown", function (ev) {
  var el = ev.target;
  if ((ev.key !== "Enter" && ev.key !== " ") || !el || !el.classList || !el.classList.contains("wnode")) return;
  ev.preventDefault();
  go(state.view + "/node=" + encodeURIComponent(el.getAttribute("data-id")));
});
document.addEventListener("input", function (ev) {
  if (ev.target && ev.target.matches && ev.target.matches('[data-work="task"]')) commandSync(ev.target);
});
document.addEventListener("keydown", function (ev) {
  if (ev.key !== "Tab" || ev.shiftKey || !ev.target || !ev.target.matches || !ev.target.matches('[data-work="task"]')) return;
  var first = document.querySelector("[data-cmd-suggest] [data-cmd-fill]");
  if (!first) return;
  ev.preventDefault();
  commandFill(first.getAttribute("data-cmd-fill"));
});
document.addEventListener("input", function (ev) {
  if (!ev.target || !ev.target.matches || !ev.target.matches("input[data-voice-field]")) return;
  if (!state.voiceDraft) state.voiceDraft = initVoiceDraft(state.faceFor);
  state.voiceDraft[ev.target.getAttribute("data-voice-field")] = ev.target.value;
  var saveBtn = document.querySelector("#drawer [data-voice-save]");
  if (saveBtn) saveBtn.disabled = state.saveBusy || !String(state.voiceDraft.voiceId || "").trim();
});
document.addEventListener("input", function (ev) {
  var el = ev.target;
  if (!el || !el.matches) return;
  if (el.matches("[data-dashboard-prompt]")) {
    state.dashboardDesigner.prompt = el.value;
    return;
  }
  if (el.matches("[data-mcp-input]")) mcpDraft().rawTools = el.value;
  else if (el.matches("[data-mcp-max]")) mcpDraft().maxPerProfile = el.value;
  else if (el.matches("[data-mcp-prefix]")) mcpDraft().prefix = el.value;
  else return;
  clearMcpPreview();
});
document.addEventListener("change", function (ev) {
  var el = ev.target;
  if (!el || !el.matches || !el.matches("[data-mcp-server]")) return;
  if (!state.mcpSelectedServers) state.mcpSelectedServers = {};
  var name = el.getAttribute("data-mcp-server");
  state.mcpSelectedServers[name] = !!el.checked;
  var card = el.closest(".mcp-srv-card");
  if (card) card.classList.toggle("selected", !!el.checked);
  var probeBtn = document.querySelector("#drawer [data-mcp-probe]");
  if (probeBtn) {
    var count = mcpSelectedServerNames().length;
    probeBtn.disabled = !count || !!state.mcpBusy || !!state.mcpSaveBusy;
    probeBtn.textContent = state.mcpBusy ? "Inspecting…" : "Inspect & split (" + count + ")";
  }
});
document.addEventListener("change", function (ev) {
  var el = ev.target;
  if (!el || !el.matches || !el.matches("[data-mcp-pick]")) return;
  if (!state.mcpPicked) state.mcpPicked = {};
  state.mcpPicked[el.getAttribute("data-mcp-pick")] = !!el.checked;
  var saveBtn = document.querySelector("#drawer [data-mcp-save]");
  var countEl = document.querySelector("#drawer [data-mcp-selected-count]");
  var count = 0;
  var eligible = 0;
  var profiles = (state.mcpPlan && state.mcpPlan.profiles) || [];
  var existing = mcpUsedProfileIds();
  for (var i = 0; i < profiles.length; i++) {
    if (!existing[profiles[i].id]) {
      eligible++;
      if (state.mcpPicked[profiles[i].id]) count++;
    }
  }
  if (saveBtn) {
    saveBtn.disabled = !count || !!state.mcpSaveBusy;
    saveBtn.textContent = state.mcpSaveBusy ? "Adding…" : "Add selected (" + count + ")";
  }
  if (countEl) {
    countEl.textContent = count + " of " + eligible + " selected";
  }
});
document.addEventListener("change", function (ev) {
  if (!ev.target || !ev.target.matches || !ev.target.matches('select[data-w="preset"]')) return;
  welcomeDraft().preset = ev.target.value;
  delete welcomeDraft().backend;
  delete welcomeDraft().roleModels;
  delete welcomeDraft().specialistModel;
  delete welcomeDraft().lead;
  render();
  var picker = document.querySelector('select[data-w="preset"]');
  if (picker) picker.focus();
});
document.addEventListener("keydown", function (ev) {
  if (ev.key !== "Enter" && ev.key !== " ") return;
  var el = ev.target;
  if (!el || !el.matches) return;
  if (ev.key === "Enter" && el.matches("[data-dashboard-prompt]")) {
    ev.preventDefault();
    void submitDashboardDesign(el);
    return;
  }
  if (el.matches('g.wf-click[data-card][role="button"]')) {
    ev.preventDefault();
    openCard(el.getAttribute("data-card"));
  } else if (el.matches('g.wf-click[data-wf-edit-step][role="button"]')) {
    ev.preventDefault();
    var pair = String(el.getAttribute("data-wf-edit-step") || "").split(":");
    openWorkflowEditor(pair[0], pair.slice(1).join(":"));
  }
});
applySkin(SNAPSHOT.skin);
parseHash();
render();
void pollTick();
document.addEventListener("keydown", onNeedsKeydown);
document.addEventListener("visibilitychange", function () {
  if (document.hidden) {
    stopPollTimer();
    state.hiddenAt = Date.now();
    return;
  }
  awayReturn(state.hiddenAt, Date.now());
  state.hiddenAt = 0;
  void pollTick();
});
void resumeJob();
if (state.openCardOnLoad) {
  var initialCard = state.openCardOnLoad;
  state.openCardOnLoad = null;
  openCard(initialCard);
}
if (state.openStartOnLoad) {
  state.openStartOnLoad = false;
  try { history.replaceState(null, "", "#fight"); } catch (e) { /* an opaque-origin preview keeps the hash */ }
  void openStartStep("");
}
