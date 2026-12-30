import { capitalize, formForArchetype, formForEphemeral, formForHostAgent, formForMember, formForSquad } from "../../../../tab-rules/edit-model.js";
import { PANEL_VALUES } from "../../panel-values.js";
import { SNAPSHOT, esc, faceMarkup, state, updatedFooter } from "../core/01-squad-query.js";
import { existingLeadDomains, squadFormWithProjects } from "../core/01b-creature-face.js";
import { formForAssign, formForIdentity, formForTemplate, hostAddPick, memberCard, selectedMemberModel } from "./02-form-for-host-agent.js";
import { renderGuardDrawer } from "./02b-preserved-work-task.js";
import { displayNameOf } from "../journey/03-card-retry-button.js";
import { catalogOrLoading, findEphemeral, findMember, findSharedMember, gatewayKnownCount, renderWiring, totalFacts } from "../squad/04b-empty-catalog.js";
import { memberCardInner } from "../squad/05-member-status.js";
import { renderMemberFacts, upCommand } from "../squad/05b-away-recap-markup.js";
import { addNewMarkup, addWhoMarkup, findArchetype, hasUsableHostAgent, renderDiscoverEphemerals, renderEphemeralFacts, renderShapePicker } from "../squad/06-render-ephemeral-facts.js";
import { renderScanSkills } from "../workflows/07-render-scan-skills.js";
import { renderWorkflowDesign } from "../workflows/07b-render-workflow-proposal-review.js";
import { renderMcpProfilerDrawer } from "../workflows/07d-mcp-profiler.js";
import { errorsMarkup, identityFactsHtml, renderDispatchConfirm, renderForm } from "./09-field-markup.js";
import { KANBAN_DOTS, KANBAN_LABELS } from "../results/10a-render-roi-strip.js";
import { renderCardDrawer } from "../drawers/10b-card-drawer.js";
import { post } from "../core/11-read-form.js";
import { confirmDanger } from "../core/11c-danger-confirm.js";
import { render } from "../drawers/12-first-drawer-control.js";
import { historyMarkup } from "../views/17-history.js";
import { inferenceMarkupFor } from "../../../inference/inference-app/inference.js";
/** Squad settings' extra, non-manifest line: the up command an unprovisioned member's drift notice also shows. */
export function restyleCardMarkup() {
  var vibe = (state && state.restyleVibe) || "";
  var busy = !!(state && state.restyleBusy);
  var status = (state && state.restyleStatus) || "";
  var coord = SNAPSHOT.manifest.coordinator.id;
  var presets = PANEL_VALUES.RESTYLE_VIBE_PRESETS;
  var pills = "";
  for (var i = 0; i < presets.length; i++) {
    pills += '<button type="button" class="style-pill" data-restyle-vibe="' + esc(presets[i][1]) + '">' + esc(presets[i][0]) + "</button>";
  }
  return (
    '<div class="studio-card" data-restyle-card="1">' +
    '<h4>Ask ' + esc(coord) + ' to restyle this screen</h4>' +
    '<div class="style-pills">' + pills + "</div>" +
    '<input type="text" data-restyle-input="1" aria-label="Restyle direction" placeholder="Describe your ideal look & vibe…" value="' + esc(vibe) + '"' + (busy ? " disabled" : "") + ">" +
    '<div class="row" style="margin:0">' +
    '<button type="button" class="btn ghost sm" data-restyle-send="1"' + (busy ? " disabled" : "") + ">" + (busy ? "Sending…" : "Ask agent to restyle & save") + "</button>" +
    '<button type="button" class="btn ghost sm" data-studio-copy="skin-design"' + (busy ? " disabled" : "") + '>Copy prompt</button>' +
    "</div>" +
    studioBriefMarkup("skin-design") +
    (status ? '<p class="dim" role="status" style="margin:0">' + esc(status) + "</p>" : "") +
    "</div>"
  );
}
function artStyleStudioMarkup() {
  var styles = PANEL_VALUES.ART_STYLES;
  var active = (state && state.artStyleId) || styles[0][0];
  var customNote = (state && state.artStyleCustom) || "";
  var busy = !!(state && state.artStyleBusy);
  var status = (state && state.artStyleStatus) || "";
  var coord = SNAPSHOT.manifest.coordinator.id;
  var pills = "";
  for (var i = 0; i < styles.length; i++) {
    pills += '<button type="button" class="style-pill' + (active === styles[i][0] ? " on" : "") + '" aria-pressed="' + (active === styles[i][0]) + '" data-art-style="' + esc(styles[i][0]) + '">' + esc(styles[i][2] + " " + styles[i][1]) + "</button>";
  }
  var members = SNAPSHOT.members || [];
  var preview = "";
  for (var m = 0; m < members.length; m++) {
    preview += '<span class="studio-member"><span class="face avatar sm">' + faceMarkup(members[m]) + "</span><span>" + esc(displayNameOf(members[m].id)) + "</span></span>";
  }
  return (
    '<div class="studio-card" data-art-studio="1">' +
    "<h4>Team art-style &amp; avatar studio</h4>" +
    '<div class="style-pills">' + pills + "</div>" +
    '<input type="text" data-art-style-custom="1" aria-label="Custom art direction" placeholder="Optional art direction" value="' + esc(customNote) + '"' + (busy ? " disabled" : "") + ">" +
    (preview ? '<div class="studio-preview">' + preview + "</div>" : "") +
    '<div class="row" style="margin:0">' +
    '<button type="button" class="btn ghost sm" data-avatar-pack-send="1"' + (busy ? " disabled" : "") + ">" + (busy ? "Sending…" : "Ask " + esc(coord) + " for cohesive PNGs") + "</button>" +
    '<button type="button" class="btn ghost sm" data-studio-copy="avatar-pack-design"' + (busy ? " disabled" : "") + '>Copy art prompt</button>' +
    "</div>" +
    studioBriefMarkup("avatar-pack-design") +
    (status ? '<p class="dim" role="status" style="margin:0">' + esc(status) + "</p>" : "") +
    "</div>"
  );
}
function studioBriefMarkup(action) {
  var brief = state.studioBrief;
  return brief && brief.action === action ? '<pre class="studio-brief"><code>' + esc(brief.prompt) + "</code></pre>" : "";
}
export function artStyleStudioSectionMarkup() {
  var open = !!(state && state.studioAutoOpen);
  return '<details class="medit" data-studio-section="1"' + (open ? " open" : "") + "><summary>Team art-style &amp; avatar studio</summary>" + artStyleStudioMarkup() + "</details>";
}
export function squadSettingsExtra() {
  var cmd = upCommand();
  return (
    '<div style="margin-top:10px"><button type="button" class="btn" data-up-open="1">START SQUAD</button></div>' +
    '<p class="dim" style="margin:10px 0 4px">Or in a terminal</p>' +
    "<code>" + esc(cmd) + "</code>" +
    '<div><button type="button" class="btn ghost" data-copy="' + esc(cmd) + '">Copy</button></div>' +
    '<p class="dim" style="margin:10px 0 4px">Library and squads folder</p>' +
    inferenceMarkupFor("all") +
    renderDiscoverEphemerals() +
    exportTemplatesMarkup(state.exportBusy, state.exportResult) +
    historyMarkup(state.history, state.historyBusy) +
    '<div style="margin-top:16px;padding-top:12px;border-top:1px solid var(--tile2)">' +
    '<button type="button" class="btn danger" data-remove-squad="1">Disband squad</button>' +
    "</div>"
  );
}

/** Squad settings' Template packages block: export (and optionally build) beside the manifest. */
function exportTemplatesMarkup(busy, result) {
  var resultHtml = "";
  if (result && result.ok) {
    var rows = "";
    for (var i = 0; i < result.members.length; i++) {
      var m = result.members[i];
      rows += "<li><code>" + esc(m.artifact || m.packageDir) + "</code></li>";
    }
    for (var j = 0; j < result.skipped.length; j++) {
      rows += '<li class="dim">' + esc(result.skipped[j].id + ": " + result.skipped[j].reason) + "</li>";
    }
    resultHtml = '<ul class="export-paths">' + rows + "</ul>";
  } else if (result && result.errors) {
    resultHtml = '<ul class="errs"><li>' + esc(result.errors.join("; ")) + "</li></ul>";
  }
  var dis = busy ? " disabled" : "";
  return (
    '<p class="dim" style="margin:10px 0 4px">Template packages</p>' +
    '<div class="row" style="display:flex;gap:8px;flex-wrap:wrap">' +
    '<button type="button" class="btn ghost" data-export-templates="0"' + dis + ">" + (busy ? "Exporting…" : "Export") + "</button>" +
    '<button type="button" class="btn ghost" data-export-templates="1"' + dis + ">Export and build</button></div>" +
    resultHtml
  );
}

/** Posts export-templates and keeps the reply (package paths or the refusal) for the block above. */
export async function runExportTemplatesAction(build) {
  if (state.exportBusy) return;
  state.exportBusy = true;
  render();
  var body = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "export-templates", args: { build: build } }, "drawer");
  state.exportBusy = false;
  state.exportResult = body || { ok: false, errors: ["no reply from the gateway"] };
  render();
}

function declaredVoiceOf(id) {
  var source = SNAPSHOT.voices;
  if (source && source.ok && source.members && Object.prototype.hasOwnProperty.call(source.members, id)) {
    return source.members[id] || null;
  }
  var members = SNAPSHOT.members || [];
  for (var i = 0; i < members.length; i++) {
    if (members[i].id === id) return members[i].voice || null;
  }
  return null;
}

function voiceProvidersList() {
  var source = SNAPSHOT.voices;
  if (source && source.ok && Array.isArray(source.providers) && source.providers.length) return source.providers;
  return ["openai", "elevenlabs", "google", "microsoft"];
}

export function initVoiceDraft(id) {
  var saved = declaredVoiceOf(id);
  var providers = voiceProvidersList();
  var savedProvider = (saved && saved.provider) || "";
  var known = !savedProvider || providers.indexOf(savedProvider) !== -1;
  return {
    voiceId: (saved && saved.voiceId) || "",
    label: (saved && saved.label) || "",
    provider: known ? savedProvider : "__custom__",
    providerCustom: known ? "" : savedProvider,
    modelId: (saved && saved.modelId) || "",
    auto: (saved && saved.auto) || "",
  };
}

function resolveVoiceDraftProvider(draft) {
  if (!draft) return "";
  return draft.provider === "__custom__" ? String(draft.providerCustom || "").trim() : String(draft.provider || "").trim();
}

function renderVoiceDrawer() {
  var id = state.faceFor;
  if (!id) return "";
  if (!state.voiceDraft || state.voiceDraftFor !== id) {
    state.voiceDraft = initVoiceDraft(id);
    state.voiceDraftFor = id;
  }
  var draft = state.voiceDraft;
  var source = SNAPSHOT.voices;
  var saved = declaredVoiceOf(id);
  var native = source && source.ok && source.nativeTts ? source.nativeTts[id] : null;
  var providers = voiceProvidersList();
  var recoveryCmd = source && source.ok && source.recoveryCommands ? source.recoveryCommands[id] : "";
  var providerOpts = '<option value=""' + (!draft.provider ? " selected" : "") + '>None (store ID only)</option>';
  for (var i = 0; i < providers.length; i++) {
    providerOpts += '<option value="' + esc(providers[i]) + '"' + (draft.provider === providers[i] ? " selected" : "") + ">" + esc(providers[i]) + "</option>";
  }
  providerOpts += '<option value="__custom__"' + (draft.provider === "__custom__" ? " selected" : "") + '>Custom provider…</option>';
  var autoModes = ["off", "inbound", "tagged", "always"];
  var autoOpts = '<option value=""' + (!draft.auto ? " selected" : "") + '>Keep existing setting</option>';
  for (var j = 0; j < autoModes.length; j++) {
    autoOpts += '<option value="' + autoModes[j] + '"' + (draft.auto === autoModes[j] ? " selected" : "") + ">" + autoModes[j] + "</option>";
  }
  var canSave = !state.saveBusy && Boolean(String(draft.voiceId || "").trim());
  var canClear = !state.saveBusy && Boolean(saved && saved.voiceId);
  var canPreview = !state.saveBusy && Boolean(saved && saved.voiceId && saved.provider);
  var nativeLabel = native ? native.configuration : "not_checked";
  var summaryProvider = (saved && saved.provider) || (native && native.provider) || "Unset";
  var summaryAuto = (saved && saved.auto) || (native && native.auto) || "Default";
  var preview = state.nativeVoicePreview;
  return '<button type="button" class="x" data-close="1" aria-label="Close">✕</button>' +
    '<h2>Voice settings · ' + esc(displayNameOf(id)) + '</h2>' +
    (source && !source.ok ? '<p class="dim">' + esc(source.reason) + "</p>" : "") +
    '<div class="kv">' +
      '<span>Voice ID</span><code>' + esc((saved && saved.voiceId) || "Unset") + '</code>' +
      '<span>Provider</span><code>' + esc(summaryProvider) + '</code>' +
      '<span>Native TTS</span><span>' + esc(nativeLabel) + '</span>' +
      '<span>Automatic speech</span><span>' + esc(summaryAuto) + '</span>' +
    '</div>' +
    '<p class="dim">Store any provider-specific voice ID on this standing member. Ephemerals do not inherit standing members’ voices.</p>' +
    '<div class="form">' +
      '<label>Voice ID<input type="text" data-voice-field="voiceId" value="' + esc(draft.voiceId) + '" placeholder="e.g. alloy or provider voice UUID" aria-label="Custom voice ID"></label>' +
      '<label>Label<input type="text" data-voice-field="label" value="' + esc(draft.label) + '" placeholder="Optional display name" aria-label="Voice label"></label>' +
      '<label>Provider<select data-voice-field="provider" aria-label="TTS provider">' + providerOpts + '</select></label>' +
      (draft.provider === "__custom__" ? '<label>Custom provider ID<input type="text" data-voice-field="providerCustom" value="' + esc(draft.providerCustom) + '" placeholder="e.g. my-speech-plugin" aria-label="Custom TTS provider ID"></label>' : "") +
      '<label>Model ID<input type="text" data-voice-field="modelId" value="' + esc(draft.modelId) + '" placeholder="Optional speech model id" aria-label="TTS model ID"></label>' +
      '<label>Automatic speech<select data-voice-field="auto" aria-label="Automatic speech">' + autoOpts + '</select></label>' +
    '</div>' +
    errorsMarkup("drawer") +
    '<div class="row">' +
      '<button type="button" class="btn" data-voice-save="1"' + (canSave ? "" : " disabled") + '>Save voice</button>' +
      '<button type="button" class="btn danger" data-voice-clear="1"' + (canClear ? "" : " disabled") + '>Clear voice</button>' +
      '<button type="button" class="btn ghost" data-close="1">Cancel</button>' +
    '</div>' +
    '<h3>Native OpenClaw TTS</h3>' +
    '<p class="dim">Syncs <code>agents.entries.' + esc(id) + '.tts</code> via the gateway’s leased config route. Unrelated providers and secrets are preserved; redacted snapshots are never overwritten.</p>' +
    '<div class="row"><button type="button" class="btn ghost" data-native-preview="1"' + (canPreview ? "" : " disabled") + '>Preview native TTS sync</button></div>' +
    (preview ? '<div class="panel"><p>Provider: <code>' + esc(preview.provider) + '</code> · Voice ID: <code>' + esc(preview.voiceId) + '</code>' + (preview.modelId ? ' · Model: <code>' + esc(preview.modelId) + '</code>' : "") + ' · Automatic speech: <code>' + esc(preview.auto || "unchanged") + '</code></p><div class="row"><button type="button" class="btn" data-native-apply="1"' + (state.saveBusy ? " disabled" : "") + '>Apply native TTS</button></div></div>' : "") +
    (native && native.canRestore ? '<div class="row"><button type="button" class="btn ghost" data-native-restore="1"' + (state.saveBusy ? " disabled" : "") + '>Restore previous TTS</button></div>' : "") +
    (native && native.canRestore && recoveryCmd ? '<details><summary>Offline recovery</summary><p class="dim">When the gateway refuses live restoration, stop it through its service owner, then run this command.</p><code>' + esc(recoveryCmd) + '</code><button type="button" class="btn ghost" data-copy="' + esc(recoveryCmd) + '">Copy recovery command</button></details>' : "");
}

/** What the danger dialog asks before a member's saved voice is cleared. */
function voiceClearAsk(memberId) {
  var name = displayNameOf(memberId);
  return { title: "Clear " + name + "'s voice?", message: "The voice saved for " + name + " is removed from the squad.", confirmLabel: "Clear voice" };
}
/** Asks in the danger dialog before clearing the open member's voice; only its red button clears it, and only for that member. */
export function askVoiceClear() {
  var memberId = state.faceFor;
  if (state.saveBusy || !memberId) return Promise.resolve();
  return confirmDanger(voiceClearAsk(memberId)).then(function (ok) {
    if (ok && state.faceFor === memberId) return saveVoice(true);
  });
}
export async function saveVoice(clear) {
  if (state.saveBusy || !state.faceFor) return;
  var draft = state.voiceDraft || initVoiceDraft(state.faceFor);
  var provider = resolveVoiceDraftProvider(draft);
  var args = clear
    ? { memberId: state.faceFor }
    : {
        memberId: state.faceFor,
        voiceId: String(draft.voiceId || "").trim(),
        ...(provider ? { provider: provider } : {}),
        ...(String(draft.label || "").trim() ? { label: String(draft.label || "").trim() } : {}),
        ...(String(draft.modelId || "").trim() ? { modelId: String(draft.modelId || "").trim() } : {}),
        ...(String(draft.auto || "").trim() ? { auto: String(draft.auto || "").trim() } : {}),
      };
  state.saveBusy = true; render();
  var result = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: clear ? "voice-clear" : "voice-set", args: args }, "drawer");
  state.saveBusy = false;
  if (result && result.ok) {
    state.voiceDraft = initVoiceDraft(state.faceFor);
    state.voiceDraftFor = state.faceFor;
    state.nativeVoicePreview = null;
  }
  render();
}

export async function nativeVoiceAction(action) {
  if (state.saveBusy || !state.faceFor) return;
  state.saveBusy = true; render();
  var args = { memberId: state.faceFor };
  if (action === "voice-tts-apply") { if (!state.nativeVoicePreview) { state.saveBusy = false; render(); return; } args.digest = state.nativeVoicePreview.digest; }
  var result = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: action, args: args }, "drawer");
  state.saveBusy = false;
  if (result && result.ok) state.nativeVoicePreview = result.nativePreview || null;
  else if (action === "voice-tts-apply") state.nativeVoicePreview = null;
  render();
}

export function renderDrawer() {
  if (state.move === "voice") return renderVoiceDrawer();
  if (state.cardView) return renderCardDrawer();
  if (state.move === "guard") return renderGuardDrawer();
  if (state.move === "dispatch") return renderDispatchConfirm();
  if (state.move === "assign") return renderForm(formForAssign(), "");
  if (state.move === "identity") {
    // Reachable with no faceFor only via a restored #move=identity hash (a reload, browser back) —
    // there is no member to target, so render nothing rather than guess one.
    if (!state.faceFor) return "";
    return renderForm(formForIdentity(state.faceFor), identityFactsHtml(state.faceFor));
  }
  if (state.add) {
    // ADD opens directly on the Existing-agent form when the catalog has a squad-eligible host agent; otherwise on the Who step
    // (addWhoMarkup, Existing-agent tile disabled with the reason).
    if (state.add === "*") {
      if (hasUsableHostAgent(state.catalog)) return renderForm(formForHostAgent(catalogOrLoading(), existingLeadDomains(SNAPSHOT.manifest)), "");
      return addWhoMarkup(state.catalog);
    }
    var pick = hostAddPick();
    if (state.add === "host" || pick) {
      var catalog = catalogOrLoading();
      var hostForm = formForHostAgent(catalog, existingLeadDomains(SNAPSHOT.manifest), pick, hostAddPick("role"));
      if (!pick || hostForm.id) return renderForm(hostForm, "");
      var reason = catalog.agents.ok ? "This agent is no longer available to add." : catalog.agents.reason;
      return '<button type="button" class="x" data-close="1" aria-label="Close">✕</button><p class="dim">' + esc(reason) +
        '</p><button type="button" class="btn" data-goto="/add=host">Choose another agent</button>';
    }
    if (state.add === "new") return addNewMarkup();
    if (state.add === "template") return renderForm(formForTemplate(), "");
    if (state.add === "shape:specialist") return renderShapePicker("specialist");
    if (state.add === "shape:ephemeral") return renderShapePicker("ephemeral");
    if (state.add === "scan" || state.add.indexOf("scan:") === 0) return renderScanSkills();
    if (state.add === "mcp") return renderMcpProfilerDrawer();
    if (state.add === "workflow") return renderWorkflowDesign();
    var archetype = findArchetype(state.add);
    if (!archetype) return '<button type="button" class="x" data-close="1" aria-label="Close">✕</button><p class="dim">Unknown archetype: ' + esc(state.add) + "</p>";
    return renderForm(formForArchetype(archetype), "");
  }
  if (!state.node) return "";
  if (state.node === "squad") return renderForm(squadFormWithProjects(formForSquad(SNAPSHOT)), "");
  var id = state.node;
  var member = findMember(id);
  if (member) return renderForm(formForMember(SNAPSHOT, id), renderMemberFacts(member), faceMarkup(member));
  var shared = findSharedMember(id);
  if (shared) {
    var authorized = (SNAPSHOT.authorizedSharedMembers || []).includes(id);
    var homeEditor = "?squad=" + encodeURIComponent(shared.homeSquad) + "#select/node=" + encodeURIComponent(id);
    return '<button type="button" class="x" data-close="1" aria-label="Close">✕</button>' +
      "<h2>" + esc(authorized ? displayNameOf(id) : id) + "</h2>" +
      '<p class="mlede">' + esc([shared.role, shared.homeSquad].filter(Boolean).join(" · ")) + "</p>" +
      (authorized
        ? '<div class="kv"><span>Model</span><span>' + esc(selectedMemberModel(shared) || "Unknown") + "</span></div>" +
          '<div class="row"><a class="btn ghost" href="' + esc(homeEditor) + '">Open in home squad</a></div>'
        : '<p class="dim">Authorization required</p>');
  }
  var eph = findEphemeral(id);
  if (eph) return renderForm(formForEphemeral(SNAPSHOT, id), renderEphemeralFacts(eph), faceMarkup(eph));
  return '<button type="button" class="x" data-close="1" aria-label="Close">✕</button><p class="dim">Unknown node: ' + esc(id) + "</p>";
}

/** One MEMBERS tile with a keyboard-accessible trading card trigger and a separate Chat action. */
function memberTileMarkup(card) {
  if (!card) return "";
  var cls = "tile" + (card.kind === "coordinator" ? " coordinator" : card.kind === "ephemeral" ? " eph" : "");
  var chat = card.kind !== "ephemeral"
    ? '<button type="button" class="btn ghost sm card-chat" data-chat-member="' + esc(card.id) + '" aria-label="Chat with ' + esc(card.name) + '">Chat</button>'
    : "";
  return '<div class="' + cls + '" data-id="' + esc(card.id) + '" data-agent-card="1">' + memberCardInner(card, true) + chat + "</div>";
}
/** One memory scope as its plain row label: "squad" is the whole squad, "domain/member" and a bare
 * member id use the member's display name, anything else is a domain. */
function scopeRowLabel(label) {
  if (label === "squad") return "Whole squad";
  var slash = label.indexOf("/");
  var memberId = slash === -1 ? label : label.slice(slash + 1);
  if (findMember(memberId)) return displayNameOf(memberId) + (slash === -1 ? "" : " · " + label.slice(0, slash));
  return capitalize(label);
}
/** Roster Readiness & Library Summary Strip: replaces redundant raw fact walls with capability coverage KPIs and a compact Library jump bar. */
function memoryScopesMarkup() {
  var manifest = (SNAPSHOT && SNAPSHOT.manifest) || {};
  var members = (SNAPSHOT && SNAPSHOT.members) || [];
  var ephs = Array.isArray(manifest.ephemerals) ? manifest.ephemerals : ((SNAPSHOT && SNAPSHOT.ephemerals) || []);
  var workflows = Array.isArray(manifest.workflows) ? manifest.workflows : [];
  var totalRoster = members.length + ephs.length;
  var withModels = 0;
  for (var mi = 0; mi < members.length; mi++) if (members[mi] && selectedMemberModel(members[mi])) withModels++;
  var ephModels = 0, ephTools = 0, ephSkills = 0, ephTimeouts = 0, ephCovered = 0;
  var doctor = new Set((SNAPSHOT.doctor || []).map(function (finding) { return finding.code + ":" + finding.path; }));
  var wfRefs = new Set();
  for (var wi = 0; wi < workflows.length; wi++) {
    var steps = (workflows[wi] && workflows[wi].steps) || [];
    for (var si = 0; si < steps.length; si++) {
      if (steps[si] && steps[si].ephemeral) wfRefs.add(steps[si].ephemeral);
      if (steps[si] && steps[si].runner) wfRefs.add(steps[si].runner);
    }
  }
  for (var ei = 0; ei < ephs.length; ei++) {
    var ep = ephs[ei] || {};
    var scope = ":ephemerals." + ei + ".";
    if (ep.model && !doctor.has("ephemeral-missing-model" + scope + "model")) ephModels++;
    if (!doctor.has("ephemeral-missing-tools" + scope + "tools")) ephTools++;
    if (ep.skills && ep.skills.length && !doctor.has("ephemeral-skill-missing" + scope + "skills")) ephSkills++;
    if ((ep.runTimeoutSeconds != null && ep.runTimeoutSeconds > 0) || (ep.applied && ep.applied.runTimeoutSeconds > 0)) ephTimeouts++;
    if (wfRefs.has(ep.id)) ephCovered++;
  }
  withModels += ephModels;

  function kpiTile(label, value, total, sub, zeroBad) {
    var tone = "neutral";
    if (total > 0) {
      if (value >= total) tone = "good";
      else if (zeroBad && value === 0) tone = "bad";
      else tone = "warn";
    }
    var pct = total > 0 ? Math.min(100, Math.round((value / total) * 100)) : 0;
    return (
      '<div class="rs-kpi rs-' + tone + '">' +
        '<span class="rs-kpi-label">' + esc(label) + '</span>' +
        '<b class="rs-kpi-val">' + value + (total > 0 ? '<span class="rs-kpi-of">/' + total + '</span>' : '') + '</b>' +
        '<div class="rs-kpi-bar"><i style="width:' + pct + '%"></i></div>' +
        '<small>' + esc(sub) + '</small>' +
      '</div>'
    );
  }

  var covHtml =
    '<div class="rs-kpis">' +
      '<div class="rs-kpi rs-neutral">' +
        '<span class="rs-kpi-label">Roster size</span>' +
        '<b class="rs-kpi-val">' + totalRoster + '</b>' +
        '<small>' + members.length + (members.length === 1 ? ' member' : ' members') + ' · ' + ephs.length + ' on-demand</small>' +
      '</div>' +
      kpiTile("Models assigned", withModels, totalRoster, withModels === totalRoster ? "All assigned" : "Needs model keys", true) +
      (ephs.length
        ? kpiTile("Tool policies", ephTools, ephs.length, ephTools === ephs.length ? "All scoped" : "Unscoped lanes", true) +
          kpiTile("Bound skills", ephSkills, ephs.length, ephSkills === ephs.length ? "All bound" : "Check SKILL.md bindings", false) +
          kpiTile("Timeouts", ephTimeouts, ephs.length, ephTimeouts === ephs.length ? "All bounded" : "Add runTimeoutSeconds", false) +
          kpiTile("In workflows", ephCovered, ephs.length, workflows.length + (workflows.length === 1 ? " saved workflow" : " saved workflows"), false)
        : '') +
    '</div>';

  var scopes = (SNAPSHOT && SNAPSHOT.scopes) || [];
  var total = totalFacts();
  var chips = "";
  var hiddenEmpty = 0;
  for (var s = 0; s < scopes.length && total > 0; s++) {
    var sc = scopes[s];
    if (!sc.factCount && !state.showAllScopes) { hiddenEmpty++; continue; }
    chips += '<span class="rs-scope-chip">' + esc(scopeRowLabel(sc.label)) + ' <b>' + sc.factCount + '</b></span>';
  }
  var emptyToggle = total > 0 && (hiddenEmpty || state.showAllScopes)
    ? '<button type="button" class="btn ghost sm" data-toggle-scopes="1" aria-pressed="' + (state.showAllScopes ? "true" : "false") + '">' + (state.showAllScopes ? "Hide empty" : "Show all scopes") + "</button>"
    : "";
  var libBar =
    '<div class="rs-lib-bar">' +
      '<div class="rs-lib-meta">' +
        '<span class="rs-lib-title">Library memory</span>' +
        (total > 0
          ? '<span class="rs-lib-total">' + total + (total === 1 ? ' fact' : ' facts') + '</span><div class="rs-scope-chips">' + chips + '</div>'
          : '<span class="dim">Nothing remembered yet.</span>') +
      '</div>' +
      '<div class="rs-lib-actions">' +
        emptyToggle +
        '<button type="button" class="btn ghost sm" data-view="library">Open Library →</button>' +
      '</div>' +
    '</div>';

  return (
    '<section class="panel roster-summary">' +
      '<div class="rs-head"><h2>Roster readiness &amp; memory</h2></div>' +
      covHtml +
      libBar +
    '</section>'
  );
}
export function renderSelect() {
  var members = SNAPSHOT.members;
  var catalog = state.catalog && state.catalog.agents && state.catalog.agents.ok ? state.catalog.agents.data : [];
  var tiles = "";
  for (var i = 0; i < members.length; i++) {
    tiles += memberTileMarkup(memberCard(SNAPSHOT, state.live, catalog, members[i].id));
  }
  for (var j = 0; j < SNAPSHOT.ephemerals.length; j++) {
    tiles += memberTileMarkup(memberCard(SNAPSHOT, state.live, catalog, SNAPSHOT.ephemerals[j].id));
  }

  var memoryHtml = memoryScopesMarkup();
  var gk = gatewayKnownCount();
  var gwFootCls = gk.known !== null && gk.known === gk.total ? "" : "ko";
  var footHtml =
    '<div class="foot">' +
    "<span>Shared folder: " + esc(SNAPSHOT.squad.sharedState === "present" ? "ready" : SNAPSHOT.squad.sharedState) + "</span>" +
    '<span class="' + gwFootCls + '">On the gateway: ' + (gk.known === null ? "—" : gk.known) + " of " + gk.total + "</span>" +
    "<span>" + esc(updatedFooter(state.live ? state.live.at : 0)) + "</span>" +
    "</div>";

  return (
    '<section class="panel"><div class="panel-head"><h2>' + members.length + (members.length === 1 ? " member" : " members") +
      (SNAPSHOT.ephemerals.length ? ", " + SNAPSHOT.ephemerals.length + (SNAPSHOT.ephemerals.length === 1 ? " on-demand profile" : " on-demand profiles") : "") + '</h2>' +
      '<div class="head-actions"><button type="button" class="btn sm" data-goto="/add=*">Add member</button>' +
      '<button type="button" class="btn ghost sm" data-goto="/add=mcp" title="Turn a long MCP tool list into narrow specialist profiles">Profile MCP tools</button></div></div>' +
    '<div class="grid">' + tiles + "</div>" +
    "</section>" + renderWiring() + memoryHtml +
    footHtml
  );
}

function statusClass(status) {
  if (status === "done") return "done";
  if (status === "ready") return "ready";
  return "prog";
}

/** A card status as the kanban column heads word it: "To do", "Doing", "Review", "Blocked", "Done". */
export function kanbanLabel(status) {
  return Object.prototype.hasOwnProperty.call(KANBAN_LABELS, status) ? KANBAN_LABELS[status] : capitalize(String(status || "open"));
}
/** A number tile in the page's words: label and value. */
export function dashTileWords(tile) {
  var title = String(tile.title == null ? "" : tile.title);
  var value = tile.value == null ? "—" : String(tile.value);
  var label = title;
  if (title === "Standing") label = "Members";
  else if (title === "Spawnable") label = "On-demand profiles";
  else if (title === "Gateway known") label = "On this gateway";
  else if (tile.unit) value = value + " " + tile.unit;
  var pair = /^(\d+)\/(\d+)$/.exec(value);
  if (pair) value = pair[1] + " of " + pair[2];
  return { label: label, value: value };
}
/** A card status as a dot and its kanban word, in the colours the Right now rows use. */
export function dashStatusPill(status) {
  var cls = status === "blocked" ? "ko" : status === "running" ? "cyan" : status === "review" ? "gold" : status === "done" ? "ok" : "dim";
  return '<span class="pill ' + cls + '"><i></i>' + esc(kanbanLabel(status)) + "</span>";
}
/** True when every point of a bars series is a card status. */
export function dashIsStatusSeries(series) {
  if (!series.length) return false;
  for (var i = 0; i < series.length; i++) if (!Object.prototype.hasOwnProperty.call(KANBAN_LABELS, series[i].label)) return false;
  return true;
}
/** Cards by status: one segmented bar in kanban colours and a legend of dot, name and count. */
export function dashStatusBar(series) {
  var parts = "";
  var legend = "";
  for (var i = 0; i < series.length; i++) {
    var st = series[i].label;
    var n = Number(series[i].value) || 0;
    var dot = Object.prototype.hasOwnProperty.call(KANBAN_DOTS, st) ? KANBAN_DOTS[st] : "dim";
    if (n > 0) parts += '<i class="' + dot + '" style="flex-grow:' + n + '"></i>';
    legend += '<li><i class="kdot ' + dot + '"></i><span>' + esc(kanbanLabel(st)) + "</span><b>" + n + "</b></li>";
  }
  return '<div class="res-bar" role="img" aria-label="Cards by status">' + parts + '</div><ul class="res-legend">' + legend + "</ul>";
}
