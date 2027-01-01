import { capitalize } from "../../../../tab-rules/edit-model.js";
import { SNAPSHOT, esc, state } from "../core/01-squad-query.js";
import { projectsEditorMarkup } from "../core/01b-creature-face.js";
import { readyCardCount } from "./02-form-for-host-agent.js";
import { displayNameOf } from "../core/03-card-actions.js";
import { findEphemeral } from "../squad/04b-empty-catalog.js";
import { hostScanMarkup } from "../squad/06-render-ephemeral-facts.js";
import { DECLARED_NOT_ENFORCED, FIELD_LABELS, HIDDEN_FIELDS } from "../workflows/08-render-workflow-card.js";
import { fieldFindings } from "../squad/08b-team-check-model.js";
import { renderBudgetOrToolsFieldMarkup, renderChoiceOrSkillsFieldMarkup, renderHostOrMemberFieldMarkup, renderSquadOrAssignFieldMarkup } from "./09a-field-controls.js";
import { squadSettingsExtra } from "./09b-restyle-card-markup.js";
import { progressMarkup } from "../core/11-read-form.js";
import { stockPickerMarkup } from "../core/13-loadout-set.js";
function fieldMarkup(key, value, form) {
  var label = FIELD_LABELS[key] || key;
  var findings = fieldFindings(form.kind, form.id, key);
  var findingsHtml = "";
  for (var fi = 0; fi < findings.length; fi++) {
    findingsHtml += '<div class="finding ' + findings[fi].severity + '">' + esc(findings[fi].message) + "</div>";
  }
  var html = renderChoiceOrSkillsFieldMarkup(key, value, label, form, findingsHtml);
  if (html !== null) return html;
  html = renderHostOrMemberFieldMarkup(key, value, label, form, findingsHtml);
  if (html !== null) return html;
  html = renderSquadOrAssignFieldMarkup(key, value, label, form, findingsHtml);
  if (html !== null) return html;
  html = renderBudgetOrToolsFieldMarkup(key, value, label, form, findingsHtml);
  if (html !== null) return html;
  return '<label>' + esc(label) + '<input data-f="' + key + '" value="' + esc(value) + '"></label>' + findingsHtml;
}

/** Which of a form's fields render inline ("simple") vs behind the collapsed <details> "Advanced" (renderFormFields), one rule per form shape keyed by
 * kind and (for member forms) fields.source. "id" is a token for the operator-typed-id <label>, not a real form.fields key. Pure. */
function drawerSections(form) {
  var fields = form.fields || {};
  if (form.kind === "member" && fields.source === "host") {
    // The Existing-agent form: hostAgent is the only simple field; role/domain (pre-derived) move to Advanced.
    return { simple: ["hostAgent"], advanced: ["role", "domain"] };
  }
  if (form.kind === "member" && fields.source === "template" && form.isNew) {
    return { simple: ["id", "template"], advanced: ["role", "domain"] };
  }
  if (form.kind === "member") {
    // New member / an existing member's edit form: name & emoji editable inline, id (new only), role, model stay simple.
    var simple = [];
    if (form.isNew) simple.push("id");
    if (Object.prototype.hasOwnProperty.call(fields, "name")) simple.push("name");
    if (Object.prototype.hasOwnProperty.call(fields, "emoji")) simple.push("emoji");
    simple.push("role", "model");
    if (Object.prototype.hasOwnProperty.call(fields, "toolsAllow")) simple.push("toolsAllow");
    if (Object.prototype.hasOwnProperty.call(fields, "toolsDeny")) simple.push("toolsDeny");
    var advanced = [];
    if (Object.prototype.hasOwnProperty.call(fields, "domain")) advanced.push("domain");
    if (Object.prototype.hasOwnProperty.call(fields, "extraSharedRoots")) advanced.push("extraSharedRoots");
    if (Object.prototype.hasOwnProperty.call(fields, "budgetTokens")) advanced.push("budgetTokens", "budgetPeriod");
    if (Object.prototype.hasOwnProperty.call(fields, "runtimeType")) advanced.push("runtimeType", "acpAgent", "acpBackend", "acpModel", "acpSwarm");
    return { simple: simple, advanced: advanced };
  }
  if (form.kind === "ephemeral") {
    // Keep personal identity, role, purpose and model visible. Owner and memory stay next to the explicit tool list.
    var esimple = [];
    if (form.isNew) esimple.push("id");
    if (Object.prototype.hasOwnProperty.call(fields, "name")) esimple.push("name");
    if (Object.prototype.hasOwnProperty.call(fields, "emoji")) esimple.push("emoji");
    if (Object.prototype.hasOwnProperty.call(fields, "role")) esimple.push("role");
    esimple.push("purpose", "model");
    return { simple: esimple, advanced: ["allowedModels", "domain", "thinking", "runTimeoutSeconds", "owner", "memory", "toolsAllow", "toolsDeny", "skills", "sharedRoots"] };
  }
  if (form.kind === "squad") {
    // Name, Look, Where work runs, and Memory adapter stay inline; Docker image/network and dashboards move to Advanced.
    var squadAdvanced = ["sandboxImage", "sandboxNetwork"];
    if (Object.prototype.hasOwnProperty.call(fields, "boardAdapter")) squadAdvanced.push("boardAdapter");
    if (Object.prototype.hasOwnProperty.call(fields, "workflowEngine")) squadAdvanced.push("workflowEngine");
    if (Object.prototype.hasOwnProperty.call(fields, "squadBudgetTokens")) squadAdvanced.push("squadBudgetTokens", "squadBudgetPeriod", "squadBudgetWarnAt");
    if (Object.prototype.hasOwnProperty.call(fields, "namingTheme")) squadAdvanced.push("namingTheme");
    return { simple: ["name", "skin", "runsIn", "memoryAdapter", "memoryVaultPath", "workflowsDir"], advanced: squadAdvanced.concat(["dashboards"]) };
  }
  if (form.kind === "assign") {
    // task + who stay simple (who defaults to the coordinator, see formForAssign); priority/notes move to Advanced.
    return { simple: ["task", "assignMember"], advanced: ["priority", "notes"] };
  }
  // identity (CHANGE FACE) and any other shape: unchanged, flat layout — every field simple.
  var allKeys = [];
  for (var k in fields) allKeys.push(k);
  return { simple: allKeys, advanced: [] };
}

function renderFormFields(form) {
  // The Existing-agent form's id is the chosen hostAgent, not something the operator types.
  var isHostAdd = !!(form.fields && form.fields.source === "host");
  var idField = form.isNew && !isHostAdd ? '<label>Id<input data-f="id" value="' + esc(form.id) + '"></label>' : "";
  var sections = drawerSections(form);
  function renderKeys(keys) {
    var normal = "";
    var decl = "";
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (key === "id") { normal += idField; continue; }
      if (HIDDEN_FIELDS[key]) continue;
      var html = fieldMarkup(key, form.fields[key], form);
      if (DECLARED_NOT_ENFORCED[key] && form.kind !== "member") decl += html;
      else normal += html;
    }
    if (decl) {
      normal +=
        '<div class="decl"><p class="dim cap">Tools allow creates a dedicated agent at setup and limits it to those tools.</p>' +
        decl + "</div>";
    }
    return normal;
  }
  var simpleHtml = renderKeys(sections.simple);
  var advancedHtml = renderKeys(sections.advanced);
  // The squad form's Up command block lives inside Advanced.
  if (form.kind === "squad") advancedHtml = fieldMarkup("skinEditor", form.fields.skin, form) + advancedHtml + projectsEditorMarkup(form) + squadSettingsExtra();
  var advancedBlock = advancedHtml ? "<details><summary>Advanced</summary>" + advancedHtml + "</details>" : "";
  // The Existing-agent form's escape hatch to the New member / Ephemeral tiles: /add=new (renderDrawer, addNewMarkup).
  var newAgentLink = isHostAdd
    ? '<div class="row"><button type="button" class="btn link" data-goto="/add=new">Advanced: create a new agent instead</button></div>'
    : "";
  var stockHtml = form.kind === "member" && form.isNew && form.fields && form.fields.source === "template" ? stockPickerMarkup(form.fields.template) : "";
  return stockHtml + simpleHtml + advancedBlock + newAgentLink;
}

/** Errors carry the surface that started the request ("work", "skills", "proposals", "drawer",
 * "create", "welcome", "discover"); errorsMarkup(at) renders them only there. */
export function setErrors(list, at) {
  state.errors = list;
  state.errorsAt = at || "";
}
export function clearErrors() {
  state.errors = null;
  state.errorsAt = "";
}
/** An OpenShell team-check finding as { text, fix, tail } (message, its fix, and where to press for the worker tools); null for any other finding. */
function openshellFindingParts(finding) {
  var codes = { "openshell-binds": 1, "openshell-plugin-off": 1, "openshell-image-unset": 1, "openshell-docker-fields": 1, "sandbox-worker-tools": 1 };
  if (!finding || !codes[finding.code]) return null;
  var text = capitalize(String(finding.message || "").trim());
  if (text && !/[.!?]$/.test(text)) text += ".";
  return { text: text, fix: String(finding.fix || "").trim(), tail: finding.code === "sandbox-worker-tools" ? ' Press "Start squad" to grant them.' : "" };
}
/** One team-check line: OpenShell findings as a sentence with the fix beside it, any other finding in its code form. */
export function teamCheckLine(cls, f) {
  var os = openshellFindingParts(f);
  if (os) return '<div class="' + cls + '">' + esc(os.text) + (os.fix ? ' <span class="fix">' + esc(os.fix) + "</span>" : "") + esc(os.tail) + "</div>";
  return '<div class="' + cls + '">' + esc(f.severity + " " + f.code + (f.path ? " " + f.path : "") + ": " + f.message) + "</div>";
}
/** One refused-save finding as a plain sentence: the member's name first when its path names one. */
function findingSentence(finding, manifest) {
  var os = openshellFindingParts(finding);
  if (os) return os.text + (os.fix ? " " + os.fix : "") + os.tail;
  var message = String(finding.message || "");
  var parts = String(finding.path || "").split(".");
  var list = parts[0] === "specialists" ? "specialists" : parts[0] === "ephemerals" ? "ephemerals" : "";
  var member = null;
  if (parts[0] === "coordinator") member = manifest && manifest.coordinator;
  else if (list && /^[0-9]+$/.test(parts[1] || "")) member = manifest && manifest[list] && manifest[list][Number(parts[1])];
  var text = message.replace("is not in the host catalog", "is not in this gateway's model list.");
  if (member && member.id) {
    var lower = text.toLowerCase();
    var idLower = member.id.toLowerCase();
    if (lower.indexOf('"' + idLower + '" ') === 0) text = text.slice(idLower.length + 3);
    else if (lower.indexOf(idLower + " ") === 0) text = text.slice(idLower.length + 1);
  }
  text = capitalize(text);
  if (member && member.id) return displayNameOf(member.id) + ": " + text;
  return text;
}
/** The lines a refused request shows: "Not saved." and one sentence per error finding when the
 * reply carries findings for the proposed manifest, else the reply's own errors. A refused removal
 * names who stays and each workflow step that still uses them. */
export function refusalLines(parsed, manifest) {
  if (manifest && parsed.findings && parsed.findings.length) {
    var removed = "";
    var current = SNAPSHOT && SNAPSHOT.manifest;
    var lists = ["specialists", "ephemerals"];
    for (var l = 0; current && l < lists.length; l++) {
      var before = current[lists[l]] || [];
      var after = manifest[lists[l]] || [];
      for (var b = 0; b < before.length; b++) {
        var kept = false;
        for (var a = 0; a < after.length; a++) if (after[a].id === before[b].id) kept = true;
        if (!kept && !removed) removed = before[b].id;
      }
    }
    var lines = [];
    var uses = new Set();
    for (var i = 0; i < parsed.findings.length; i++) {
      var finding = parsed.findings[i];
      if (finding.severity !== "error") continue;
      var parts = String(finding.path || "").split(".");
      var missingMember = finding.code === "workflow-unknown-runner" || finding.code === "workflow-unknown-ephemeral";
      var workflow = removed && missingMember && parts[0] === "workflows" && parts[2] === "steps" ? (manifest.workflows || [])[Number(parts[1])] : null;
      var step = workflow && workflow.steps ? workflow.steps[Number(parts[3])] : null;
      if (step && (step.ephemeral === removed || step.runner === removed)) {
        if (uses.has(step)) continue;
        uses.add(step);
        lines.push('Step "' + (step.title || step.id) + '" in ' + (workflow.name || workflow.id) + " still uses " + displayNameOf(removed) + ".");
      } else lines.push(findingSentence(finding, manifest));
    }
    if (uses.size) return [displayNameOf(removed) + " was not removed."].concat(lines, ["Give " + (uses.size === 1 ? "that step" : "those steps") + " to someone else first."]);
    if (lines.length) return ["Not saved."].concat(lines);
  }
  return parsed.errors || ["the gateway gave no reason"];
}
export function errorsMarkup(at, lines) {
  if (!lines && state.errorsAt === at) lines = state.errors;
  if (!lines || !lines.length) return "";
  var html = '<ul class="errs">';
  var hasTmp = false;
  var lobsterCheckpoint = "";
  for (var i = 0; i < lines.length; i++) {
    var line = String(lines[i] || "");
    if (/workflow-tmp-(?:path|note-ref)|uses temporary path|workflow path repair needs/i.test(line)) hasTmp = true;
    var cpMatch = /Cannot verify Lobster checkpoint ([a-z0-9._-]+\.json)|Lobster run awaiting approval \(([a-z0-9._-]+\.json)\) does not match/i.exec(line);
    if (cpMatch && !lobsterCheckpoint) lobsterCheckpoint = cpMatch[1] || cpMatch[2];
    html += "<li>" + esc(lines[i]) + "</li>";
  }
  html += "</ul>";
  if (hasTmp) html += '<div class="row"><button type="button" class="btn sm" data-health-fix="fix-workflow-tmp:*"' + (state.healthFixBusy || (at === "drawer" && state.workflowSaveBusy) ? " disabled" : "") + ">" + (at === "drawer" && state.add === "workflow" ? "Ask AI to fix workflow paths" : "Ask AI to fix all workflow paths") + "</button></div>";
  if (lobsterCheckpoint) html += '<div class="row"><button type="button" class="btn ghost sm" data-discard-lobster-checkpoint="' + esc(lobsterCheckpoint) + '">Discard stale checkpoint</button></div>';
  return html;
}

export function renderForm(form, factsHtml, faceHtml) {
  var errsHtml = errorsMarkup("drawer");
  var title;
  if (form.kind === "squad") title = "Squad settings";
  else if (form.kind === "assign") title = "Give work";
  else if (form.kind === "identity") title = "Change face";
  else if (form.isNew) {
    title =
      form.kind !== "member" ? "Add ephemeral"
        : form.fields.source === "host" ? "Add an existing agent"
          : form.fields.source === "template" ? "Add from a Template"
            : "Add member";
  }
  else title = form.kind === "member" || form.kind === "ephemeral" ? displayNameOf(form.id) : form.id;
  var canRemove =
    !form.isNew &&
    (form.kind === "member" || form.kind === "ephemeral") &&
    form.id !== SNAPSHOT.manifest.coordinator.id;
  var removeBtn = canRemove ? '<button type="button" class="btn danger" data-remove="1">Remove</button>' : "";
  var canChangeFace = !form.isNew && (form.kind === "member" || form.kind === "ephemeral");
  var isMember = !form.isNew && form.kind === "member";
  var faceBtn = canChangeFace ? '<button type="button" class="btn ghost" data-face="' + esc(form.id) + '">Change face</button>' : "";
  var voiceBtn = !form.isNew && form.kind === "member" ? '<button type="button" class="btn ghost" data-voice="' + esc(form.id) + '">Set voice</button>' : "";
  var faceSpan = faceHtml ? '<span class="face">' + faceHtml + "</span> " : "";
  // Every lead's workspace can hold named subagents, not just the coordinator's: /add=scan:<id>.
  var scanBtn =
    !form.isNew && form.kind === "member"
      ? '<button type="button" class="btn ghost" data-goto="' +
        esc(form.id === SNAPSHOT.manifest.coordinator.id ? "/add=scan" : "/add=scan:" + form.id) +
        '">Scan skills</button>'
      : "";
  var formBlock =
    '<div class="form">' + renderFormFields(form) + "</div>" +
    (form.kind === "member" && form.isNew && form.fields.source === "host"
      ? hostScanMarkup(state.hostScan, (state.hostScan && state.hostScan.agent) || form.fields.hostAgent)
      : "") +
    errsHtml +
    '<div class="row" style="margin-top:12px">' +
    '<button type="button" class="btn" data-save="1"' + (state.saveBusy ? " disabled" : "") + ">" + (state.saveBusy ? "Saving…" : "Save") + "</button>" +
    '<button type="button" class="btn ghost" data-close="1">Cancel</button>' +
    faceBtn +
    voiceBtn +
    scanBtn +
    removeBtn +
    "</div>";
  // A member's drawer opens on what it is doing and the way to talk to it; its settings sit one click below.
  var openEdit = !!(state.openMemberEdit && state.openMemberEdit === form.id);
  if (openEdit) state.openMemberEdit = "";
  var body = isMember
    ? '<div class="mact"><button type="button" class="btn" data-first="1" data-chat-member="' + esc(form.id) + '">Chat with ' + esc(displayNameOf(form.id)) + "</button></div>" +
      '<details class="medit"' + (errsHtml || state.saveBusy || openEdit ? " open" : "") + "><summary>Edit " + esc(displayNameOf(form.id)) + "</summary>" + formBlock + "</details>"
    : formBlock;
  return (
    '<button type="button" class="x" data-close="1" aria-label="Close">✕</button>' +
    "<h2>" + faceSpan + esc(title) + "</h2>" +
    (factsHtml || "") +
    body +
    progressMarkup("save", "Saving", !!state.saveBusy)
  );
}

/** The dispatch confirm strip: states what would run and waits for an explicit click on
 * [DISPATCH] — it never fires on its own, not even on Enter (there is no [data-f] field here for
 * the drawer's open-takes-focus/Enter-saves keyboard rule to reach). */
export function renderDispatchConfirm() {
  var ready = readyCardCount(state.live);
  var readyText = ready === null ? "unknown" : String(ready);
  var resultHtml = state.moveResult ? '<p class="dim" style="margin-top:8px">' + esc(state.moveResult) + "</p>" : "";
  return (
    '<button type="button" class="x" data-close="1" aria-label="Close">✕</button>' +
    "<h2>Dispatch the board</h2>" +
    '<div class="kv"><span>Board</span><span>' + esc(SNAPSHOT.workboard.boardId) + "</span>" +
    "<span>Team</span><span>" + esc(SNAPSHOT.team.name) + "</span>" +
    "<span>Ready cards</span><span>" + esc(readyText) + "</span></div>" +
    errorsMarkup("drawer") +
    resultHtml +
    '<div class="row" style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap">' +
    '<button type="button" class="btn danger" data-dispatch="1">Dispatch</button>' +
    '<button type="button" class="btn ghost" data-close="1">Cancel</button>' +
    "</div>"
  );
}

/** The read-only "who this targets" line for the CHANGE FACE drawer — there is no picker here, the
 * node the operator opened it from decides the target. Ephemeral identity supports name and emoji. */
export function identityFactsHtml(id) {
  var text = id + (findEphemeral(id) ? " · ephemeral, name & emoji" : "");
  return '<div class="kv"><span>Member</span><span>' + esc(text) + "</span></div>";
}

