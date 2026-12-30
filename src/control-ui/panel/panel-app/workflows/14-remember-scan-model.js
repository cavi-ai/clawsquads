import { SKIN_SHAPE_DEFAULTS, SKIN_SHAPE_FIELDS, SKIN_TOKEN_KEYS, capitalize } from "../../../../tab-rules/edit-model.js";
import { SNAPSHOT, state } from "../core/01-squad-query.js";
import { createDraft, deriveCreateDirs, kebab } from "../drawers/04-create-draft.js";
import { refreshCatalog } from "../squad/04b-empty-catalog.js";
import { scanDraft } from "../squad/06-render-ephemeral-facts.js";
import { pickWorkflow } from "./08-render-workflow-card.js";
import { SKIN_IMPORT_MAX_BYTES, handleAvatarFileChange, normalizeColorInputHex, parseImportedSkin, skinDraftCollision, skinDraftFromFields } from "../squad/08b-team-check-model.js";
import { readForm } from "../core/11-read-form.js";
import { applySkin } from "../core/11b-resume-job.js";
import { render } from "../drawers/12-first-drawer-control.js";
import { welcomeDraft } from "../drawers/12a-welcome-view.js";
import { inferenceCall } from "../../../inference/inference-app/inference.js";
/** The model <select> on a scan preview row (scanModelSelectMarkup) changed: remember the pick in the
 * scan draft with no render(), so a poll's re-render reads it back and Confirm/Approve posts it. */
function rememberScanModel(el) {
  var draft = scanDraft();
  if (!draft.models) draft.models = {};
  draft.models[el.getAttribute("data-f-eph-model")] = el.value;
}
document.addEventListener("click", async function (ev) {
  if (ev.target && ev.target.closest && ev.target.closest("[data-models-recheck]")) {
    if (state.recheckingModels) return;
    state.recheckingModels = true;
    render();
    var checked = await inferenceCall("models-recheck", {});
    state.recheckingModels = false;
    state.modelCheckError = !checked || !checked.ok;
    if (!state.modelCheckError) {
      state.cachedModels = checked.models;
      if (state.catalog) state.catalog.models = checked.models;
      refreshCatalog();
    }
    render();
    return;
  }
  var button = ev.target && ev.target.closest && ev.target.closest("[data-gguf-search]");
  if (!button || (state.ggufDiscovery && state.ggufDiscovery.busy)) return;
  var family = button.parentElement.querySelector("[data-gguf-family]").value;
  state.ggufDiscovery = { family: family, busy: true };
  render();
  var reply = await inferenceCall("gguf-search", { family: family });
  state.ggufDiscovery = reply && reply.ok ? { family: family, rows: reply.candidates } :
    { family: family, error: "Hugging Face search unavailable. Try again or use OpenClaw setup." };
  render();
});
document.addEventListener("change", function (ev) {
  if (ev.target && ev.target.matches && ev.target.matches("[data-f-eph-model]")) rememberScanModel(ev.target);
});
document.addEventListener("change", function (ev) {
  if (ev.target.matches && ev.target.matches("[data-role-model]")) {
    var setup = ev.target.closest(".welcome") ? welcomeDraft() : createDraft();
    var role = ev.target.dataset.roleModel;
    if (!setup.roleModels) setup.roleModels = Object.create(null);
    if (ev.target.value) setup.roleModels[role] = ev.target.value;
    else delete setup.roleModels[role];
    render();
    return;
  }
  if (ev.target.matches && ev.target.matches('[data-w="lead"],[data-w="backend"],[data-w="localModel"],[data-w="specialistModel"]')) {
    var w = welcomeDraft();
    w[ev.target.dataset.w] = ev.target.value;
    if (ev.target.dataset.w === "lead" && w.roleModels) {
      var preset = (SNAPSHOT.presets || []).find(function (p) { return p.name === w.preset; });
      if (preset && preset.coordinator) delete w.roleModels[preset.coordinator.id];
    }
    render();
    return;
  }
  if (ev.target && ev.target.matches && ev.target.matches('[data-w="modelRouting"], #view-create [data-f="modelRouting"]')) {
    var d = ev.target.matches("[data-w]") ? welcomeDraft() : createDraft();
    d.modelRouting = ev.target.value;
    delete d.roleModels;
    delete d.specialistModel;
    render();
    return;
  }
  if (ev.target && ev.target.matches && ev.target.matches("[data-workflow-pick]")) pickWorkflow(ev.target.value);
});
document.addEventListener("change", function (ev) {
  if (ev.target && ev.target.matches && ev.target.matches("[data-ask-agent]")) {
    state.askAgent = ev.target.value;
    render();
  }
  if (ev.target && ev.target.matches && ev.target.matches("[data-ask-theme]")) {
    state.askTheme = ev.target.value;
    render();
  }
});
/** CHANGE FACE's avatar file picker (fieldMarkup's [data-avatar-file]) — a separate small listener,
 * not another branch of the big one above, so handleAvatarFileChange stays reachable by a test
 * without faking every other drawer control. */
document.addEventListener("change", function (ev) {
  if (ev.target && ev.target.matches && ev.target.matches("[data-avatar-file]")) {
    handleAvatarFileChange(
      ev.target,
      document.querySelector('#drawer [data-f="avatar"]'),
      document.querySelector("#drawer [data-avatar-warn]"),
    );
  }
});
/** Populates the skin customizer editor fields from a validated Skin object and triggers live preview. */
function applyImportedSkinToEditor(editor, skin) {
  if (!editor || !skin) return;
  var nameEl = editor.querySelector('[data-f="skinName"]');
  if (nameEl) nameEl.value = skin.label;
  var fontEl = editor.querySelector('[data-f="skinFont"]');
  if (fontEl) fontEl.value = skin.font || "";
  var draftId = kebab(skin.label).slice(0, 32) || "custom";
  var idPreviewEl = editor.querySelector("[data-skin-id-preview]");
  if (idPreviewEl) idPreviewEl.textContent = draftId;
  var collisionEl = editor.querySelector("[data-skin-collision]");
  if (collisionEl) {
    var collisionLabel = skinDraftCollision(draftId, SNAPSHOT.skins);
    collisionEl.hidden = !collisionLabel;
    collisionEl.textContent = collisionLabel ? 'This replaces the existing "' + collisionLabel + '" skin.' : "";
  }
  for (var i = 0; i < SKIN_TOKEN_KEYS.length; i++) {
    var tk = SKIN_TOKEN_KEYS[i];
    var hex = skin.tokens[tk];
    var txt = editor.querySelector('[data-f="skinColor' + capitalize(tk) + '"]');
    if (txt) txt.value = hex;
    var pick = editor.querySelector('[data-skin-colorpick="' + tk + '"]');
    if (pick) pick.value = normalizeColorInputHex(hex);
  }
  for (var s = 0; s < SKIN_SHAPE_FIELDS.length; s++) {
    var sk = SKIN_SHAPE_FIELDS[s][0];
    var val = (skin.shape && skin.shape[sk]) || SKIN_SHAPE_DEFAULTS[sk];
    var radios = editor.querySelectorAll('[data-f="skinShape' + capitalize(sk) + '"]');
    for (var r = 0; r < radios.length; r++) radios[r].checked = radios[r].value === val;
  }
  var pixEl = editor.querySelector('[data-f="skinFlagPixelate"]');
  if (pixEl) pixEl.checked = !!(skin.flags && skin.flags.pixelate);
  var scanEl = editor.querySelector('[data-f="skinFlagScanlines"]');
  if (scanEl) scanEl.checked = !!(skin.flags && skin.flags.scanlines);
  previewSkinDraft();
}
function handleSkinImportFileChange(fileInput) {
  var file = fileInput && fileInput.files && fileInput.files[0];
  if (!file) return;
  fileInput.value = "";
  var selection = {};
  state.skinImport = selection;
  var currentEditor = function () {
    return state.skinImport === selection && document.querySelector("#drawer [data-skin-editor]:not([hidden])");
  };
  var showStatus = function (editor, text, isErr) {
    if (!editor) return;
    selection.message = text;
    selection.error = isErr;
    var statusEl = editor.querySelector("[data-skin-import-status]");
    if (!statusEl) return;
    statusEl.hidden = false;
    statusEl.className = isErr ? "warn" : "ok";
    statusEl.textContent = text;
  };
  if (file.size > SKIN_IMPORT_MAX_BYTES) {
    showStatus(currentEditor(), "Skin file is too large (max 32 KB).", true);
    return;
  }
  var reader = new FileReader();
  reader.onload = function () {
    var editor = currentEditor();
    if (!editor) return;
    var parsed = parseImportedSkin(String(reader.result || ""));
    if (!parsed.ok) {
      showStatus(editor, parsed.errors[0], true);
      return;
    }
    applyImportedSkinToEditor(editor, parsed.skin);
    showStatus(editor, "Loaded " + parsed.skin.label + ". Click Save to apply.", false);
  };
  reader.onerror = function () {
    showStatus(currentEditor(), "Could not read skin file.", true);
  };
  reader.readAsText(file);
}
document.addEventListener("change", function (ev) {
  if (ev.target && ev.target.matches && ev.target.matches("[data-skin-import]")) {
    handleSkinImportFileChange(ev.target);
  }
});
/** Refreshes the CREATE view's derived id/Files-preview/Shared dir/Private root inputs in place, skipping any the operator has typed into
 * (idEdited/sharedDirEdited/privateRootEdited). Shared by the four input listeners; avoids a full render(), which would detach the input being typed into and drop focus. */
function refreshCreateDerived() {
  var d = createDraft();
  var derived = deriveCreateDirs(d);
  if (!d.idEdited) {
    var idInput = document.querySelector('#view-create [data-f="id"]');
    if (idInput) idInput.value = derived.id;
    var filesPreview = document.querySelector("#view-create [data-create-files]");
    if (filesPreview) filesPreview.textContent = "Files: " + derived.home + "/{squad.json, shared, private}";
  }
  if (!d.sharedDirEdited) {
    var sharedInput = document.querySelector('#view-create [data-f="sharedDir"]');
    if (sharedInput) sharedInput.value = derived.sharedDir;
  }
  if (!d.privateRootEdited) {
    var privateInput = document.querySelector('#view-create [data-f="privateRoot"]');
    if (privateInput) privateInput.value = derived.privateRoot;
  }
}
/** "Bg2" -> "bg2" — the inverse of capitalize(), turning a data-f suffix back into the token/shape
 * key it names. */
function decapitalize(text) {
  return text.charAt(0).toLowerCase() + text.slice(1);
}
/** Re-derives the customize editor's Skin-shaped draft from the DOM (readForm() + skinDraftFromFields) and previews it immediately.
 * Called by every editor control's change/input handler; never a full render(), which would drop keyboard focus/caret. */
export function previewSkinDraft() {
  applySkin(skinDraftFromFields(readForm()));
}
/** The panel's typing: keeps drafts that survive a poll and previews in place, never a full render(). */
export function onPanelInput(ev) {
  var el = ev.target;
  if (!el.matches) return;
  if (el.matches('[data-teach="newSkillName"]')) {
    // No render() — same reasoning as the skill <select>'s change handler: this only needs to
    // survive a poll landing before submit, not repaint anything live.
    state.teachNewSkillName = el.value;
    return;
  }
  if (el.matches('[data-teach="newSkillDescription"]')) {
    state.teachNewSkillDescription = el.value;
    return;
  }
  if (el.matches('[data-teach="goal"]')) {
    state.teachGoal = el.value;
    return;
  }
  if (el.matches('[data-teach="evidence"]')) {
    state.teachEvidence = el.value;
    return;
  }
  if (el.matches("[data-skin-colorpick]")) {
    // The colour picker carries no data-f (readForm() must see only one value per token) — copy its
    // pick into the paired hex text field, then preview from that field the same way a hex paste
    // would, so either control produces the identical draft.
    var hexTarget = document.querySelector('[data-f="skinColor' + capitalize(el.dataset.skinColorpick) + '"]');
    if (hexTarget) hexTarget.value = el.value;
    previewSkinDraft();
    return;
  }
  if (el.matches('[data-f="skinName"]') && el.closest && el.closest("[data-skin-editor]")) {
    // Renaming updates the "saves as" id preview and the collision notice in place — no visual
    // property to re-preview (applySkin never reads label/id), so this skips previewSkinDraft().
    var draftId = kebab(el.value).slice(0, 32) || "custom";
    var idPreviewEl = document.querySelector("[data-skin-id-preview]");
    if (idPreviewEl) idPreviewEl.textContent = draftId;
    var collisionEl = document.querySelector("[data-skin-collision]");
    if (collisionEl) {
      var collisionLabel = skinDraftCollision(draftId, SNAPSHOT.skins);
      collisionEl.hidden = !collisionLabel;
      collisionEl.textContent = collisionLabel ? 'This replaces the existing "' + collisionLabel + '" skin.' : "";
    }
    return;
  }
  if (el.closest && el.closest("[data-skin-editor]")) {
    if (el.matches('[data-f^="skinColor"]')) {
      var token = decapitalize(el.dataset.f.slice("skinColor".length));
      var pickTarget = document.querySelector('[data-skin-colorpick="' + token + '"]');
      if (pickTarget) pickTarget.value = normalizeColorInputHex(el.value);
    }
    previewSkinDraft();
    return;
  }
  if (el.matches('#view-create [data-f="id"]')) {
    var idDraft = createDraft();
    idDraft.idEdited = true;
    idDraft.id = el.value;
    refreshCreateDerived();
    return;
  }
  if (el.matches('#view-create [data-f="name"]')) {
    createDraft().name = el.value;
    refreshCreateDerived();
    return;
  }
  if (el.matches('#view-create [data-f="sharedDir"]')) {
    var sharedDraft = createDraft();
    sharedDraft.sharedDirEdited = true;
    sharedDraft.sharedDir = el.value;
    return;
  }
  if (el.matches('#view-create [data-f="privateRoot"]')) {
    var privDraft = createDraft();
    privDraft.privateRootEdited = true;
    privDraft.privateRoot = el.value;
    refreshCreateDerived();
    return;
  }
  if (el.matches("#view-create [data-member-name]")) {
    var roleId = el.getAttribute("data-member-name");
    if (!roleId) return;
    var d = createDraft();
    if (!d.memberNames) d.memberNames = {};
    if (String(el.value || "").trim()) d.memberNames[roleId] = el.value;
    else delete d.memberNames[roleId];
    return;
  }
  if (el.matches("[data-wf-refine-input]")) {
    var refineKey = el.getAttribute("data-wf-refine-input") || "__all__";
    if (!state.workflowRefineDrafts) state.workflowRefineDrafts = Object.create(null);
    state.workflowRefineDrafts[refineKey] = el.value;
    return;
  }
  if (el.matches("[data-restyle-input]")) {
    state.restyleVibe = el.value;
    return;
  }
  if (el.matches("[data-art-style-custom]")) {
    state.artStyleCustom = el.value;
    return;
  }
}
document.addEventListener("input", onPanelInput);
