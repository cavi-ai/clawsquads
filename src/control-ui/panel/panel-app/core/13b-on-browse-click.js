import { MEMORY_ADAPTER_HELP, deriveDomain, inferHostRole } from "../../../../tab-rules/edit-model.js";
import { SNAPSHOT, state, switchSquad } from "./01-squad-query.js";
import { CUSTOM_SENTINEL, SKIN_CUSTOMIZE_SENTINEL, existingLeadDomains } from "./01b-creature-face.js";
import { audioCtx, giveWork } from "../journey/03-card-retry-button.js";
import { createDraft, setCoordinator, toggleMember } from "../journey/04-journey-after-render.js";
import { catalogOrLoading, parseHash, resetCatalog } from "../squad/04b-empty-catalog.js";
import { ensureHostScan, hostScanMarkup, scanDraft } from "../squad/06-render-ephemeral-facts.js";
import { refineWorkflowWithAgent } from "../workflows/07b-render-workflow-proposal-review.js";
import { RUNS_IN_HELP, catalogSandboxBackend, runsInShowsDocker } from "../squad/08b-team-check-model.js";
import { clearErrors } from "../forms/09-field-markup.js";
import { initVoiceDraft, saveVoice } from "../forms/09b-restyle-card-markup.js";
import { syncMemberRuntime } from "./11-read-form.js";
import { applySkin, save } from "./11b-resume-job.js";
import { render } from "../drawers/12-first-drawer-control.js";
import { openCard } from "../drawers/10b-card-drawer.js";
import { BROWSE, browseClose, browseLoad, browseNextFocus, browseOpen, browseRender, browseUse, isAbsolutePath, onDirFocusOut } from "./13-loadout-set.js";
import { previewSkinDraft } from "../workflows/14-remember-scan-model.js";
function onBrowseClick(ev) {
  var t = ev.target;
  if (!t || !t.closest) return;
  var open = t.closest("[data-browse]");
  if (open) {
    browseOpen(open.getAttribute("data-browse"));
    return;
  }
  if (!BROWSE) return;
  if (t.closest("[data-browse-close]")) {
    browseClose();
    return;
  }
  var enter = t.closest("[data-browse-enter]");
  if (enter) {
    void browseLoad(enter.getAttribute("data-browse-enter"));
    return;
  }
  if (t.closest("[data-browse-up]")) {
    if (BROWSE.parent) void browseLoad(BROWSE.parent);
    return;
  }
  if (t.closest("[data-browse-home]")) {
    void browseLoad("");
    return;
  }
  if (t.closest("[data-browse-retry]")) {
    void browseLoad(BROWSE.failedPath);
    return;
  }
  if (t.closest("[data-browse-use]")) browseUse();
}
function onBrowseChange(ev) {
  var t = ev.target;
  if (!BROWSE || !t || !t.matches || !t.matches("[data-browse-hidden]")) return;
  BROWSE.showHidden = t.checked;
  browseRender();
}
function onBrowseKeydown(ev) {
  if (!BROWSE) return;
  var host = document.getElementById("browse");
  var t = ev.target;
  if (!host || !t || !t.closest || !t.closest("#browse")) return;
  if (ev.key === "Escape") {
    ev.preventDefault();
    ev.stopPropagation();
    browseClose();
    return;
  }
  if (ev.key === "Enter" && t.matches && t.matches('[data-bf="path"]')) {
    ev.preventDefault();
    var typed = String(t.value || "").trim();
    if (isAbsolutePath(typed)) void browseLoad(typed);
    else {
      BROWSE.error = "enter an absolute path";
      browseRender();
    }
    return;
  }
  if (ev.key === "Tab") {
    var stops = host.querySelectorAll("button:not([disabled]), input");
    if (!stops.length) return;
    var first = stops[0];
    var last = stops[stops.length - 1];
    if (ev.shiftKey && (t === first || t.classList.contains("browse-box"))) {
      ev.preventDefault();
      last.focus();
    } else if (!ev.shiftKey && t === last) {
      ev.preventDefault();
      first.focus();
    }
    return;
  }
  var all = host.querySelectorAll("[data-bf]");
  var keys = [];
  for (var i = 0; i < all.length; i++) keys.push(all[i].getAttribute("data-bf"));
  var go = browseNextFocus(keys, t.getAttribute("data-bf"), ev.key);
  if (go) {
    ev.preventDefault();
    var dest = host.querySelector('[data-bf="' + go + '"]');
    if (dest) dest.focus();
  }
}
document.addEventListener("focusout", onDirFocusOut);
document.addEventListener("click", onBrowseClick);
document.addEventListener("change", onBrowseChange);
document.addEventListener("keydown", onBrowseKeydown, true);

/** Whether the custom-look editor shows its live preview in a drawer this navigation keeps open. */
function skinEditorStaysOpen(nodeBefore) {
  var editor = document.querySelector("#drawer [data-skin-editor]");
  return !!(editor && !editor.hidden && state.node && state.node === nodeBefore);
}
/** A hash navigation the tab did not write itself (a link, the address bar, Back): re-derives the view from the hash,
 * drops the card drawer a hash without /card= left behind, reasserts the skin unless its editor stays open, and opens
 * the card a #<view>/card=<id> link names. */
export function onPanelHashChange() {
  var nodeBefore = state.node;
  parseHash();
  state.projectRows = null;
  syncWfHash();
  clearErrors();
  state.moveResult = null;
  state.syncBoardResult = null;
  state.reconcileResult = null;
  // The catalog is per-squad; clear it on a switch so the tab does not offer another coordinator's skills.
  // CATALOG_GEN drops a fetch still in flight for the squad switched away from.
  var curSquadId = SNAPSHOT && SNAPSHOT.configured !== false && SNAPSHOT.manifest ? SNAPSHOT.manifest.id : "";
  if (state.catalogSquadId !== curSquadId) {
    resetCatalog();
  }
  if (!/\/card=/.test(location.hash || "")) {
    state.cardView = null;
    state.cardDetail = null;
    state.hostScan = null;
  }
  if (!skinEditorStaysOpen(nodeBefore)) applySkin(SNAPSHOT.skin);
  if (state.openCardOnLoad) {
    var card = state.openCardOnLoad;
    state.openCardOnLoad = null;
    openCard(card);
    return;
  }
  render();
}
window.addEventListener("hashchange", onPanelHashChange);
/** hash with the picked workflow's &wf=<id> suffix (any earlier one replaced): the WORKFLOWS pick rides
 * every hash the tab writes, so it survives navigation, a poll's re-render and a reload. */
export function hashWithWf(hash) {
  var base = String(hash).replace(/&wf=[^&\/]*/, "").replace(/&job=[^&\/]*/, "");
  if (state.wf) base += "&wf=" + encodeURIComponent(state.wf);
  return state.jobRef ? base + "&job=" + encodeURIComponent(state.jobRef) : base;
}
/** Keep a reload on the job's squad, including after an in-place squad switch.
 * Unpinned pages still open on the gateway's last selection. */
function panelNavigationUrl(hash) {
  if (!SNAPSHOT.squad?.id) return hash;
  var url = new URL(location.href);
  if (!state.jobRef && !url.searchParams.has("squad")) return hash;
  url.searchParams.set("squad", SNAPSHOT.squad.id);
  url.hash = hash;
  return url.toString();
}
/** Rewrites the current hash so it carries state.wf — after a pick, and after a navigation that
 * arrived without it (an <a href="#cabinet"> click). replaceState fires no hashchange. */
export function syncWfHash() {
  var next = hashWithWf(location.hash || state.view);
  if (next === location.hash) return;
  try {
    history.replaceState(null, "", panelNavigationUrl(next));
  } catch (e) {
    // an opaque-origin preview refuses it; the in-memory pick still holds until a reload.
  }
}
export function go(hash) {
  state.skinImport = null;
  hash = hashWithWf(hash);
  state.projectRows = null;
  // replaceState keeps view switches out of the Control UI's shared history. A host that refuses
  // it (an opaque-origin preview, for one) must not lose the switch itself.
  try {
    history.replaceState(null, "", panelNavigationUrl(hash));
  } catch (e) {
    location.hash = hash;
  }
  parseHash();
  clearErrors();
  state.moveResult = null;
  state.syncBoardResult = null;
  state.reconcileResult = null;
  // The catalog is per-squad; clear it on a switch so the tab does not offer another coordinator's skills.
  // CATALOG_GEN drops a fetch still in flight for the squad switched away from.
  var curSquadId2 = SNAPSHOT && SNAPSHOT.configured !== false && SNAPSHOT.manifest ? SNAPSHOT.manifest.id : "";
  if (state.catalogSquadId !== curSquadId2) {
    resetCatalog();
  }
  state.hostScan = null;
  state.cardView = null;
  state.cardDetail = null;
  // The skin customize editor's live preview mutates document-level CSS custom properties (applySkin), which the drawer's innerHTML rebuild cannot undo.
  // Reassert the active skin on every navigation so an unsaved preview never strands the tab; a no-op when nothing was previewed.
  applySkin(SNAPSHOT.skin);
  render();
}
// Chiptune victory sound needs a real user gesture inside this opaque-origin frame before the
// AudioContext will run at all — capture (not bubble) so it sees every keydown/click on the page,
// not just ones inside the drawer, and resumes as early as possible.
function resumeAudioForGesture() {
  try {
    audioCtx().resume();
  } catch (e) {
    // no AudioContext in this environment (or resume() rejected) — playFanfare/victory() re-check
    // ctx.state before making sound, so this is silently best-effort.
  }
}
document.addEventListener("keydown", resumeAudioForGesture, true);
document.addEventListener("click", resumeAudioForGesture, true);
document.addEventListener("keydown", function (ev) {
  var inDrawer = ev.target && ev.target.closest && ev.target.closest("#drawer");
  if (!inDrawer) return;
  if (ev.key === "Escape") { ev.preventDefault(); go(state.view); return; }
  var tag = ev.target.tagName;
  if (ev.key === "Enter" && (tag === "INPUT" || tag === "SELECT")) {
    ev.preventDefault();
    if (ev.target.matches("[data-wf-refine-input]")) {
      var phase = ev.target.getAttribute("data-wf-refine-input");
      void refineWorkflowWithAgent(phase === "__all__" ? "" : phase);
      return;
    }
    if (ev.target.matches('[data-restyle-input], [data-art-style-custom], [data-f="libraryPath"], [data-f="squadsDirPath"]')) return;
    if (state.move === "voice") { if (state.voiceDraft && String(state.voiceDraft.voiceId || "").trim()) void saveVoice(false); return; }
    void save("save");
  }
});
/** Enter in WORK's task field submits it — the inline form's own equivalent of the drawer's
 * Enter-saves rule above, since WORK is not a drawer and that listener never sees it. */
document.addEventListener("keydown", function (ev) {
  if (ev.key === "Enter" && ev.target && ev.target.matches && ev.target.matches('[data-work="task"]')) {
    ev.preventDefault();
    void giveWork();
  }
});
/** Sets a CHOICES select (role/domain) to value in place: the matching <option>, else Custom… with the sibling [data-f-custom] unhidden and holding value.
 * Used by the hostAgent change handler to push a freshly derived role/domain into the Advanced fields without a full render() (a closed <details> still holds its inputs). */
export function setChoiceFieldValue(key, value) {
  var sel = document.querySelector('#drawer select[data-f="' + key + '"]');
  if (!sel) return;
  var custom = document.querySelector('#drawer [data-f-custom="' + key + '"]');
  var inList = false;
  for (var i = 0; i < sel.options.length; i++) {
    if (sel.options[i].value === value) { inList = true; break; }
  }
  if (inList) {
    sel.value = value;
    if (custom) { custom.hidden = true; custom.value = ""; }
  } else {
    sel.value = CUSTOM_SENTINEL;
    if (custom) { custom.hidden = false; custom.value = value; }
  }
}
/** The drawer's selects and checkboxes: voice fields, choices with a custom value, and the pickers that reshape the form in place. */
export function onDrawerChange(ev) {
  if (ev.target && ev.target.matches && ev.target.matches("[data-voice-field]")) {
    var vfield = ev.target.getAttribute("data-voice-field");
    if (!state.voiceDraft) state.voiceDraft = initVoiceDraft(state.faceFor);
    var prevProvider = state.voiceDraft.provider;
    state.voiceDraft[vfield] = ev.target.value;
    if (vfield === "provider" && (prevProvider === "__custom__" || ev.target.value === "__custom__")) {
      render();
    }
    return;
  }
  var teachSkill = ev.target.matches && ev.target.matches('[data-teach="skill"]');
  if (teachSkill) {
    // No render(): toggling the New-skill fields in place keeps typed Goal/Evidence text. The pick still goes to state
    // (read back at submit, see renderTeachForm/submitTeach) so a poll's render() cannot revert it.
    state.teachSkill = ev.target.value;
    var newBlock = document.querySelector("[data-teach-new]");
    if (newBlock) newBlock.hidden = ev.target.value !== "__new__";
    return;
  }
  var sw = ev.target.closest && ev.target.closest("#squad-switch, .hh-switch");
  if (sw) {
    if (sw.value === "__new__") { sw.value = SNAPSHOT.configured === false ? "" : SNAPSHOT.squad.id; go("#create"); return; }
    void switchSquad(sw.value);
    return;
  }
  // SCAN SKILLS (/add=scan): a checkbox change just flips that one candidate's entry in
  // state.scan.checked, then a full render() — same "no caret to preserve, so a plain re-render is
  // fine" reasoning as CREATE's Members checklist below.
  var hostChk = ev.target.closest && ev.target.closest("[data-hostscan-check]");
  if (hostChk) {
    if (state.hostScan) state.hostScan.checked[hostChk.getAttribute("data-hostscan-check")] = hostChk.checked;
    return;
  }
  var scanChk = ev.target.closest && ev.target.closest("[data-scan-check]");
  if (scanChk) {
    scanDraft().checked[scanChk.getAttribute("data-scan-check")] = scanChk.checked;
    render();
    return;
  }
  // CREATE's Members checklist: a checkbox/radio change rebuilds the draft via toggleMember/setCoordinator, then a full render()
  // (no caret or arrow-key stepping to preserve, unlike the CHOICES branch below).
  var namingTheme = ev.target.closest && ev.target.closest('#view-create [data-f="namingTheme"]');
  if (namingTheme) {
    createDraft().namingTheme = namingTheme.value;
    return;
  }
  var createChoice = ev.target.closest && ev.target.closest('#view-create [data-f="preset"], #view-create [data-f="backend"], #view-create [data-f="skin"], #view-create [data-f="localModel"], #view-create [data-f="specialistModel"]');
  if (createChoice) {
    createDraft()[createChoice.dataset.f] = createChoice.value;
    if (createChoice.dataset.f === "preset") {
      delete createDraft().roleModels;
      delete createDraft().specialistModel;
      createDraft().coordinator = createChoice.value ? "" : createDraft().members[0] || "";
      createDraft().skin = "";
      createDraft().memberNames = {};
    }
    render();
    return;
  }
  var memberChk = ev.target.closest && ev.target.closest('#view-create [data-f="member"]');
  if (memberChk) {
    state.create = toggleMember(createDraft(), memberChk.value, memberChk.checked);
    render();
    return;
  }
  var coordinatorRadio = ev.target.closest && ev.target.closest('#view-create [data-f="coordinator"]');
  if (coordinatorRadio) {
    state.create = setCoordinator(createDraft(), coordinatorRadio.value);
    if (state.create.preset && state.create.roleModels) {
      var selected = (SNAPSHOT.presets || []).find(function (entry) { return entry.name === state.create.preset; });
      if (selected) delete state.create.roleModels[selected.coordinator.id];
    }
    render();
    return;
  }
  // The skin customize editor's shape radios and flag checkboxes: any change re-derives the draft
  // from the DOM and previews it immediately (task requirement c) — never render() here, same reason
  // as the CHOICES branch below (it would drop focus mid-edit).
  var skinEditorChange = ev.target.closest && ev.target.closest("[data-skin-editor]");
  if (skinEditorChange) {
    if (!ev.target.matches("[data-skin-import]")) previewSkinDraft();
    return;
  }
  // A CHOICES select (model/role/domain): toggle its sibling [data-f-custom] in place, never render(): an arrow-key step through <option>s
  // fires change per step and a re-render would drop focus. The Existing-agent form's hostAgent select has no sibling input (that lookup is a no-op)
  // but needs its read-only model/workspace lines kept in sync the same way.
  var choiceSel = ev.target.closest && ev.target.closest("#drawer select[data-f]");
  if (choiceSel) {
    var choiceKey = choiceSel.dataset.f;
    var customEl = document.querySelector('#drawer [data-f-custom="' + choiceKey + '"]');
    if (customEl) {
      var showCustom = choiceSel.value === CUSTOM_SENTINEL;
      customEl.hidden = !showCustom;
      if (showCustom && typeof customEl.focus === "function") customEl.focus();
    }
    if (choiceKey === "hostAgent") {
      var hostList = catalogOrLoading().agents;
      var chosen = null;
      if (hostList.ok) {
        for (var hi = 0; hi < hostList.data.length; hi++) {
          if (hostList.data[hi].id === choiceSel.value) { chosen = hostList.data[hi]; break; }
        }
      }
      var nameSpan = document.querySelector('#drawer [data-hostinfo="name"]');
      var modelSpan = document.querySelector('#drawer [data-hostinfo="model"]');
      var wsSpan = document.querySelector('#drawer [data-hostinfo="workspace"]');
      var roleSpan = document.querySelector('#drawer [data-hostinfo="role"]');
      var domainSpan = document.querySelector('#drawer [data-hostinfo="domain"]');
      var chosenFace = chosen ? ((chosen.identityEmoji ? chosen.identityEmoji + " " : "") + chosen.name) : "Unknown";
      if (nameSpan) nameSpan.textContent = chosenFace;
      if (modelSpan) modelSpan.textContent = (chosen && chosen.model) || "Default";
      if (wsSpan) wsSpan.textContent = (chosen && chosen.workspace) || "Unknown";
      // role/domain are always recomputed on a hostAgent change, never preserving what was typed for the earlier agent.
      var nextRole = chosen ? inferHostRole(chosen) : "";
      var nextDomain = chosen ? deriveDomain(chosen) : "";
      if (chosen && existingLeadDomains(SNAPSHOT.manifest).has(nextDomain)) nextDomain = chosen.id;
      if (roleSpan) roleSpan.textContent = nextRole;
      if (domainSpan) domainSpan.textContent = nextDomain;
      setChoiceFieldValue("role", nextRole);
      setChoiceFieldValue("domain", nextDomain);
      // "Their ephemerals" follows the pick: ensureHostScan starts the new agent's scan (its gen drops an answer in flight for the earlier one)
      // and the box shows loading.
      ensureHostScan(choiceSel.value);
      var hostBox = document.querySelector("#drawer [data-hostscan-box]");
      if (hostBox) hostBox.outerHTML = hostScanMarkup(state.hostScan, choiceSel.value);
    }
    if (choiceKey === "skin") {
      // Reveal/hide the customize editor in place (it is always rendered, just hidden) and preview its seeded draft or restore the active skin,
      // so the tab never previews a control that no longer shows as selected.
      syncSkinEditor(choiceSel.value === SKIN_CUSTOMIZE_SENTINEL);
    }
  }
}
document.addEventListener("change", onDrawerChange);
/** Follows the "Where work runs" select: the help line and the Docker image/network fields change at once. */
export function syncRunsIn() {
  var sel = document.querySelector('#drawer [data-f="runsIn"]');
  if (!sel) return;
  var help = document.querySelector("#drawer [data-runs-help]");
  if (help) help.textContent = RUNS_IN_HELP[sel.value] || RUNS_IN_HELP[""];
  var boxes = document.querySelectorAll("#drawer [data-docker-only]");
  var show = runsInShowsDocker(sel.value, catalogSandboxBackend());
  for (var i = 0; i < boxes.length; i++) boxes[i].hidden = !show;
}
document.addEventListener("change", function (ev) {
  if (ev.target && ev.target.matches && ev.target.matches('[data-f="runsIn"]')) syncRunsIn();
  if (ev.target && ev.target.matches && ev.target.matches('[data-f="memoryAdapter"]')) syncMemoryAdapter();
  if (ev.target && ev.target.matches && ev.target.matches('[data-f="runtimeType"]')) syncMemberRuntime();
});
/** Follows the Memory adapter select: updates the help line and shows Obsidian vault path only when selected. */
export function syncMemoryAdapter() {
  var sel = document.querySelector('#drawer [data-f="memoryAdapter"]');
  if (!sel) return;
  var help = document.querySelector("#drawer [data-memory-help]");
  if (help) help.textContent = MEMORY_ADAPTER_HELP[sel.value] || "Uses the selected custom memory adapter.";
  var boxes = document.querySelectorAll("#drawer [data-obsidian-only]");
  var show = sel.value === "obsidian-vault";
  for (var i = 0; i < boxes.length; i++) boxes[i].hidden = !show;
}
/** Shows the custom-look editor (opening its Advanced block) only while Customize… is picked. */
export function syncSkinEditor(customizing) {
  if (!customizing) state.skinImport = null;
  var editor = document.querySelector("#drawer [data-skin-editor]");
  if (editor) editor.hidden = !customizing;
  var details = customizing && editor && editor.closest ? editor.closest("details") : null;
  if (details) details.open = true;
  if (customizing) previewSkinDraft();
  else applySkin(SNAPSHOT.skin);
}
