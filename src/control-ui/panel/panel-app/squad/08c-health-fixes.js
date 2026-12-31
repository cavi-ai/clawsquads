import { SNAPSHOT, activateSubtab, esc, state } from "../core/01-squad-query.js";
import { displayNameOf } from "../core/03-card-actions.js";
import { startModelSuggest } from "./04b-empty-catalog.js";
import { renderStaffingCheckItems, renderSyncBlock, staffingChecksModel, teamCheckModel } from "./08b-team-check-model.js";
import { clearErrors, errorsMarkup } from "../forms/09-field-markup.js";
import { post, toast } from "../core/11-read-form.js";
import { poll, render } from "../drawers/12-first-drawer-control.js";

var PROSE_SKILL_REF_RE = /[\w./@-]+\/SKILL\.md\b|[\w./@-]+\.skill\b/gi;
var URL_SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
var DRIVE_OR_SCHEME_RE = /^[a-z][a-z0-9+.-]{1,}:\//i;
var NOTE_PATH_RE = /(?:^|[\s([`"'])([\w.<>/@~%+:\\-]+)/g;
var STATIC_BRIEF_RE = /(?:^|[-_/])(brief|runner|protocol|answer|guide|rules)/i;

function workflowSharedRoots(manifest) {
  if (!manifest) return [];
  var roots = [];
  if (manifest.sharedDir) roots.push(String(manifest.sharedDir));
  if (manifest.sandbox && manifest.sandbox.enabled && manifest.sharedMount) roots.push(String(manifest.sharedMount));
  return roots;
}

function isTempWorkflowPath(raw, roots) {
  var value = String(raw || "").trim();
  if (!value || URL_SCHEME_RE.test(value) || DRIVE_OR_SCHEME_RE.test(value)) return false;
  var relative = value;
  var parts = value.split(/[/\\]+/);
  if (parts.indexOf("..") === -1) {
    var list = Array.isArray(roots) ? roots : [];
    for (var i = 0; i < list.length; i++) {
      var prefix = String(list[i] || "").replace(/[/\\]+$/, "");
      if (prefix && (value === prefix || value.indexOf(prefix + "/") === 0 || value.indexOf(prefix + "\\") === 0)) {
        relative = value.slice(prefix.length);
        break;
      }
    }
  }
  var segs = relative.split(/[/\\]+/);
  for (var s = 0; s < segs.length; s++) {
    var low = segs[s].toLowerCase();
    if (low === "tmp" || low === ".tmp") return true;
  }
  return false;
}

function findTempNoteRefs(text, roots) {
  if (!text) return [];
  var re = new RegExp(NOTE_PATH_RE.source, "g");
  var seen = Object.create(null);
  var out = [];
  var match;
  while ((match = re.exec(String(text))) !== null) {
    var ref = match[1].replace(/[.,;:!?]+$/, "");
    var stripped = ref.replace(/[/\\]+$/, "");
    var sep = Math.max(stripped.lastIndexOf("/"), stripped.lastIndexOf("\\"));
    if (sep >= 0 && isTempWorkflowPath(stripped.slice(0, sep), roots) && !seen[ref]) {
      seen[ref] = true;
      out.push(ref);
    }
  }
  return out;
}

function durableWorkflowPath(raw, kind) {
  var value = String(raw || "").trim();
  var trailing = /[/\\]$/.test(value) ? "/" : "";
  var norm = value.replace(/\\/g, "/").replace(/\/+$/, "");
  var segs = norm.split("/").filter(Boolean);
  var lastTmp = -1;
  for (var i = 0; i < segs.length; i++) {
    var low = segs[i].toLowerCase();
    if (low === "tmp" || low === ".tmp") lastTmp = i;
  }
  var tail = lastTmp >= 0 ? segs.slice(lastTmp + 1) : segs;
  var clean = tail.filter(function (seg) { return seg && seg !== "." && seg !== ".."; });
  if (!clean.length) clean = ["artifact"];
  if (clean[0] === "runs" || clean[0] === "briefs" || clean[0] === "inputs") {
    return clean.join("/") + trailing;
  }
  var bucket = kind === "output" ? "runs" : (STATIC_BRIEF_RE.test(clean.join("/")) ? "briefs" : "inputs");
  return bucket + "/" + clean.join("/") + trailing;
}

function rewriteTempRefsInText(text, roots, producerMap) {
  var refs = findTempNoteRefs(text, roots);
  if (!refs.length) return { text: text, count: 0 };
  refs.sort(function (a, b) { return b.length - a.length; });
  var next = String(text);
  for (var i = 0; i < refs.length; i++) {
    var ref = refs[i];
    var replacement = producerMap[ref] || durableWorkflowPath(ref, "input");
    next = next.split(ref).join(replacement);
  }
  return { text: next, count: refs.length };
}

function dedupeStrings(list) {
  var seen = Object.create(null);
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var item = list[i];
    if (seen[item]) continue;
    seen[item] = true;
    out.push(item);
  }
  return out;
}

function rewriteWorkflowTempPaths(manifest, targetId) {
  var roots = workflowSharedRoots(manifest);
  var changed = 0;
  var rewrites = 0;
  if (targetId === "*" && manifest.workflowsDir && isTempWorkflowPath(manifest.workflowsDir)) {
    delete manifest.workflowsDir;
    changed += 1;
    rewrites += 1;
  }
  var workflows = Array.isArray(manifest.workflows) ? manifest.workflows : [];
  for (var wi = 0; wi < workflows.length; wi++) {
    var wf = workflows[wi];
    if (!wf || (targetId !== "*" && wf.id !== targetId)) continue;
    var wfChanged = false;
    if (wf.dir && isTempWorkflowPath(wf.dir)) {
      delete wf.dir;
      wfChanged = true;
      rewrites += 1;
    }
    var steps = Array.isArray(wf.steps) ? wf.steps : [];
    var producerMap = Object.create(null);
    for (var o = 0; o < steps.length; o++) {
      var oStep = steps[o];
      if (!oStep || !Array.isArray(oStep.outputs)) continue;
      var nextOut = [];
      var outChanged = false;
      for (var oi = 0; oi < oStep.outputs.length; oi++) {
        var rawOut = String(oStep.outputs[oi] || "");
        var keyOut = rawOut.trim();
        if (isTempWorkflowPath(keyOut, roots)) {
          var mappedOut = producerMap[keyOut] || durableWorkflowPath(keyOut, "output");
          producerMap[keyOut] = mappedOut;
          nextOut.push(mappedOut);
          outChanged = true;
          rewrites += 1;
        } else {
          nextOut.push(rawOut);
        }
      }
      if (outChanged) {
        oStep.outputs = dedupeStrings(nextOut);
        wfChanged = true;
      }
    }
    for (var s = 0; s < steps.length; s++) {
      var step = steps[s];
      if (!step) continue;
      if (Array.isArray(step.inputs)) {
        var nextIn = [];
        var inChanged = false;
        for (var ii = 0; ii < step.inputs.length; ii++) {
          var rawIn = String(step.inputs[ii] || "");
          var keyIn = rawIn.trim();
          if (isTempWorkflowPath(keyIn, roots)) {
            nextIn.push(producerMap[keyIn] || durableWorkflowPath(keyIn, "input"));
            inChanged = true;
            rewrites += 1;
          } else {
            nextIn.push(rawIn);
          }
        }
        if (inChanged) {
          step.inputs = dedupeStrings(nextIn);
          wfChanged = true;
        }
      }
      if (typeof step.notes === "string") {
        var notesFix = rewriteTempRefsInText(step.notes, roots, producerMap);
        if (notesFix.count > 0) {
          step.notes = notesFix.text;
          rewrites += notesFix.count;
          wfChanged = true;
        }
      }
      if (typeof step.check === "string") {
        var checkFix = rewriteTempRefsInText(step.check, roots, producerMap);
        if (checkFix.count > 0) {
          step.check = checkFix.text;
          rewrites += checkFix.count;
          wfChanged = true;
        }
      }
    }
    if (wfChanged) changed += 1;
  }
  return { changed: changed, rewrites: rewrites };
}

function normalizeSkillRef(ref) {
  return String(ref || "").trim().replace(/^\.\//, "");
}

function humanizeCode(code) {
  var text = String(code || "Issue").replace(/[-_]+/g, " ").trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "Issue";
}

function safeDisplayName(id) {
  if (!id) return "";
  try {
    var name = typeof displayNameOf === "function" ? displayNameOf(id) : id;
    return name || id;
  } catch (e) {
    return id;
  }
}

function skillRefSlug(ref) {
  var match = /^skills\/([a-z0-9][a-z0-9-]*)\/SKILL\.md$/.exec(ref);
  return match ? match[1] : "";
}

/** Extracts skill paths referenced in an ephemeral's purpose/persona that are missing from skills[]. */
export function extractUnboundProseSkills(ephemeral) {
  if (!ephemeral) return [];
  var prose = [ephemeral.purpose, ephemeral.persona].filter(Boolean).join("\n");
  if (!prose) return [];
  var bound = Object.create(null);
  var existing = Array.isArray(ephemeral.skills) ? ephemeral.skills : [];
  for (var b = 0; b < existing.length; b++) {
    var normBound = normalizeSkillRef(existing[b]);
    bound[normBound] = true;
  }
  var matches = prose.match(new RegExp(PROSE_SKILL_REF_RE.source, "gi")) || [];
  var seen = Object.create(null);
  var missing = [];
  for (var i = 0; i < matches.length; i++) {
    var ref = normalizeSkillRef(matches[i]);
    var slug = skillRefSlug(ref);
    if (!ref || bound[ref] || (slug && bound[slug]) || seen[ref]) continue;
    seen[ref] = true;
    missing.push(ref);
  }
  return missing;
}

/** Maps a doctor finding's dotted path to an editable squad entity or section. */
export function resolveFindingTarget(manifest, findingPath) {
  var raw = String(findingPath || "").trim();
  if (!raw) return null;
  var parts = raw.split(".");
  var head = parts[0];
  if (head === "coordinator" && manifest && manifest.coordinator && manifest.coordinator.id) {
    return { kind: "member", id: manifest.coordinator.id, label: safeDisplayName(manifest.coordinator.id) };
  }
  if (head === "specialists" && manifest && Array.isArray(manifest.specialists) && /^[0-9]+$/.test(parts[1] || "")) {
    var spec = manifest.specialists[Number(parts[1])];
    if (spec && spec.id) return { kind: "member", id: spec.id, label: safeDisplayName(spec.id) };
  }
  if (head === "ephemerals" && manifest && Array.isArray(manifest.ephemerals) && /^[0-9]+$/.test(parts[1] || "")) {
    var eph = manifest.ephemerals[Number(parts[1])];
    if (eph && eph.id) return { kind: "ephemeral", id: eph.id, label: safeDisplayName(eph.id) };
  }
  if (head === "workflowsDir") return { kind: "workflows-dir", id: "workflowsDir", label: "Workflows folder" };
  if (head === "workflows" && manifest && Array.isArray(manifest.workflows) && /^[0-9]+$/.test(parts[1] || "")) {
    var wf = manifest.workflows[Number(parts[1])];
    if (wf && wf.id) return { kind: "workflow", id: wf.id, label: wf.name || wf.id };
  }
  if (head === "projects") return { kind: "projects", id: "squad", label: "Projects" };
  if (head === "sandbox" || head === "memory" || head === "board" || head === "budget" || head === "ui" || head === "openshell") {
    return { kind: "squad", id: "squad", label: "Squad settings" };
  }
  return null;
}

function findEphemeralEntry(manifest, id) {
  var list = manifest && Array.isArray(manifest.ephemerals) ? manifest.ephemerals : [];
  for (var i = 0; i < list.length; i++) if (list[i] && list[i].id === id) return list[i];
  return null;
}

/** Pure manifest transformer for 1-click Staffing & Health fixes. Never mutates the input manifest. */
export function buildHealthFixManifest(manifest, fixKind, targetId) {
  if (!manifest) {
    return { error: "Squad manifest is unavailable." };
  }
  var next = JSON.parse(JSON.stringify(manifest));
  if (fixKind === "fix-workflow-tmp") {
    var wfFix = rewriteWorkflowTempPaths(next, targetId);
    if (!wfFix.rewrites) return { error: "No temporary workflow paths were found." };
    var wfSummary = "Rewrote " + wfFix.rewrites + " temporary workflow " + (wfFix.rewrites === 1 ? "path" : "paths") + " into durable workflow folders.";
    return { manifest: next, summary: wfSummary, changed: wfFix.changed };
  }
  if (!Array.isArray(next.ephemerals)) {
    return { error: "Squad manifest is unavailable." };
  }
  var ephs = next.ephemerals;
  if (fixKind === "bind-skills") {
    var updatedEphs = 0;
    var boundTotal = 0;
    for (var j = 0; j < ephs.length; j++) {
      var ep = ephs[j];
      if (!ep) continue;
      if (targetId !== "*" && ep.id !== targetId) continue;
      var missing = extractUnboundProseSkills(ep);
      if (!missing.length) continue;
      var skills = Array.isArray(ep.skills) ? ep.skills.slice() : [];
      var seen = Object.create(null);
      for (var s = 0; s < skills.length; s++) seen[normalizeSkillRef(skills[s])] = true;
      for (var m = 0; m < missing.length; m++) {
        if (seen[missing[m]]) continue;
        seen[missing[m]] = true;
        skills.push(missing[m]);
        boundTotal += 1;
      }
      ep.skills = skills;
      updatedEphs += 1;
    }
    if (!updatedEphs) return { error: "No unbound skill paths were found in prose." };
    var skillSummary = targetId === "*"
      ? "Bound " + boundTotal + (boundTotal === 1 ? " skill" : " skills") + " across " + updatedEphs + (updatedEphs === 1 ? " ephemeral." : " ephemerals.")
      : "Bound " + boundTotal + (boundTotal === 1 ? " skill" : " skills") + " on " + safeDisplayName(targetId) + ".";
    return { manifest: next, summary: skillSummary, changed: updatedEphs };
  }
  return { error: "Unknown health fix: " + String(fixKind || "") };
}

function cleanFindingMessage(message, target) {
  var text = String(message || "").trim();
  if (!text) return "";
  if (target && target.id) {
    var id = target.id;
    var quoted = '"' + id + '" ';
    if (text.indexOf(quoted) === 0) text = text.slice(quoted.length);
    else if (text.indexOf(id + " ") === 0) text = text.slice(id.length + 1);
  }
  if (text && !/[.!?]$/.test(text)) text += ".";
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function actionBtn(label, attrs, cls, disabled) {
  return '<button type="button" class="' + (cls || "btn ghost sm") + '" ' + attrs + (disabled ? " disabled" : "") + ">" + esc(label) + "</button>";
}

function gotoAttr(target) {
  return 'data-goto="' + esc(target) + '"';
}

function groupMeta(code) {
  if (code === "ephemeral-prose-skill-unbound") {
    return { title: "Unbound skills referenced in prose", hint: "Bind referenced skill paths into skills[] so they load reliably at runtime." };
  }
  if (code === "workflow-tmp-path") {
    return { title: "Temporary workflow paths", hint: "Move workflow folders, inputs, and outputs from tmp/.tmp into durable workflow folders (briefs/, inputs/, runs/)." };
  }
  if (code === "workflow-tmp-note-ref") {
    return { title: "Temporary paths in workflow notes", hint: "Update workflow notes and checks to reference durable workflow folders instead of tmp/.tmp." };
  }
  if (code === "model-unknown") {
    return { title: humanizeCode(code), hint: "Review model assignments across the squad to match availability." };
  }
  if (code === "sandbox-worker-tools") {
    return { title: "Sandbox worker tools missing", hint: "" };
  }
  if (/^openshell-/.test(code)) {
    return { title: humanizeCode(code), hint: "Review OpenShell policies and squad sandbox settings." };
  }
  return { title: humanizeCode(code) };
}

/** Groups doctor findings by code (excluding board-sync/memory-sync), errors first, with target metadata. */
export function groupDoctorFindings(findings, manifest) {
  var list = Array.isArray(findings) ? findings : [];
  var sorted = [];
  for (var s = 0; s < list.length; s++) {
    var f = list[s];
    if (!f || f.code === "board-sync" || f.code === "memory-sync") continue;
    if (f.severity === "error") sorted.push(f);
  }
  for (var w = 0; w < list.length; w++) {
    var fw = list[w];
    if (!fw || fw.code === "board-sync" || fw.code === "memory-sync") continue;
    if (fw.severity !== "error") sorted.push(fw);
  }
  var byCode = Object.create(null);
  var groups = [];
  for (var i = 0; i < sorted.length; i++) {
    var item = sorted[i];
    var code = item.code || "issue";
    var group = byCode[code];
    if (!group) {
      var meta = groupMeta(code);
      group = {
        code: code,
        severity: item.severity === "error" ? "error" : "warn",
        title: meta.title,
        hint: meta.hint ?? String(item.fix || "").trim(),
        items: [],
      };
      byCode[code] = group;
      groups.push(group);
    }
    var target = resolveFindingTarget(manifest, item.path);
    var unboundSkills = code === "ephemeral-prose-skill-unbound" && target && target.kind === "ephemeral"
      ? extractUnboundProseSkills(findEphemeralEntry(manifest, target.id))
      : [];
    group.items.push({
      finding: item,
      target: target,
      message: cleanFindingMessage(item.message, target),
      unboundSkills: unboundSkills,
    });
  }
  return groups;
}

function groupHeaderActions(group, manifest, busy) {
  var code = group.code;
  var acts = [];
  if (code === "ephemeral-prose-skill-unbound") {
    var bindable = group.items.filter(function (entry) { return entry.unboundSkills.length > 0; }).length;
    if (bindable > 0) acts.push(actionBtn("Bind all skills (" + bindable + ")", 'data-health-fix="bind-skills:*"', "btn sm", busy));
  } else if (code === "workflow-tmp-path" || code === "workflow-tmp-note-ref") {
    var tmpTargets = Object.create(null);
    var tmpCount = 0;
    for (var ti = 0; ti < group.items.length; ti++) {
      var t = group.items[ti].target;
      var tk = t ? t.kind + ":" + t.id : "workflows-dir:*";
      if (!tmpTargets[tk]) { tmpTargets[tk] = true; tmpCount += 1; }
    }
    if (tmpCount > 0) acts.push(actionBtn("Fix all workflow paths (" + tmpCount + ")", 'data-health-fix="fix-workflow-tmp:*"', "btn sm", busy));
  } else if (code === "model-unknown") {
    acts.push(actionBtn("Suggest models", 'data-health-suggest-models="1"', "btn sm"));
  } else if (/^openshell-/.test(code)) {
    acts.push(actionBtn("OpenShell policies", 'data-move="guard"', "btn sm"));
    acts.push(actionBtn("Squad settings", gotoAttr("/node=squad"), "btn ghost sm"));
  } else if (code === "sandbox-worker-tools") {
    acts.push(actionBtn("Squad settings", gotoAttr("/node=squad"), "btn ghost sm"));
  } else if (manifest && manifest.coordinator && manifest.coordinator.id && !group.items.some(function (entry) { return entry.target; })) {
    acts.push(actionBtn("Ask " + safeDisplayName(manifest.coordinator.id), 'data-chat-member="' + esc(manifest.coordinator.id) + '"', "btn ghost sm"));
  }
  return acts.join("");
}

function itemActions(code, entry, busy) {
  var target = entry.target;
  var acts = [];
  if (code === "ephemeral-prose-skill-unbound") {
    if (target && target.kind === "ephemeral") {
      if (entry.unboundSkills.length > 0) {
        acts.push(actionBtn("Bind skills", 'data-health-fix="' + esc("bind-skills:" + target.id) + '"', "btn ghost sm", busy));
      }
      acts.push(actionBtn("Edit", gotoAttr("/node=" + encodeURIComponent(target.id)), "btn ghost sm"));
    }
  } else if (code === "workflow-tmp-path" || code === "workflow-tmp-note-ref") {
    if (target && target.kind === "workflow") {
      acts.push(actionBtn("Fix workflow paths", 'data-health-fix="' + esc("fix-workflow-tmp:" + target.id) + '"', "btn ghost sm", busy));
      acts.push(actionBtn("Edit workflow", 'data-wf-edit="' + esc(target.id) + '"', "btn ghost sm"));
    } else {
      acts.push(actionBtn("Fix workflow paths", 'data-health-fix="fix-workflow-tmp:*"', "btn ghost sm", busy));
    }
  } else if (target) {
    if (target.kind === "member" || target.kind === "ephemeral") {
      acts.push(actionBtn("Edit " + target.label, gotoAttr("/node=" + encodeURIComponent(target.id)), "btn ghost sm"));
    } else if (target.kind === "workflow") {
      acts.push(actionBtn("Edit workflow", 'data-wf-edit="' + esc(target.id) + '"', "btn ghost sm"));
    } else {
      acts.push(actionBtn(target.kind === "projects" ? "Add project" : "Squad settings", gotoAttr("/node=squad"), "btn ghost sm"));
    }
  }
  return acts.join("");
}

function renderHealthGroup(group, manifest, busy) {
  var sevCls = group.severity === "error" ? "err" : "warn";
  var headActs = groupHeaderActions(group, manifest, busy);
  var rows = "";
  for (var i = 0; i < group.items.length; i++) {
    var entry = group.items[i];
    var targetHtml = entry.target ? '<span class="health-target">' + esc(entry.target.label) + "</span>" : "";
    var msgText = entry.message;
    if (group.code === "ephemeral-prose-skill-unbound" && entry.unboundSkills.length > 0) {
      msgText = "References unbound skill" + (entry.unboundSkills.length === 1 ? "" : "s") + ": " + entry.unboundSkills.join(", ") + ".";
    }
    if (group.code === "sandbox-worker-tools" && entry.finding.fix) msgText += " " + entry.finding.fix;
    var actsHtml = itemActions(group.code, entry, busy);
    rows +=
      '<div class="health-item">' +
      '<div class="health-item-body">' + targetHtml + '<span class="health-msg">' + esc(msgText) + "</span></div>" +
      (actsHtml ? '<div class="health-item-acts">' + actsHtml + "</div>" : "") +
      "</div>";
  }
  return (
    '<article class="health-group ' + sevCls + '" data-health-code="' + esc(group.code) + '">' +
    '<div class="health-group-head">' +
    '<div class="health-group-meta">' +
    '<div class="health-group-title">' + esc(group.title) + '<span class="health-group-count">' + group.items.length + "</span></div>" +
    (group.hint ? '<p class="health-group-hint">' + esc(group.hint) + "</p>" : "") +
    "</div>" +
    (headActs ? '<div class="health-group-acts">' + headActs + "</div>" : "") +
    "</div>" +
    '<div class="health-items">' + rows + "</div>" +
    "</article>"
  );
}

/** Dedicated Members → Staffing & Health view: grouped actionable cards, staffing checks, and sync controls. */
export function renderStaffingHealthView() {
  var model = teamCheckModel(SNAPSHOT.doctor);
  var otherWarns = [];
  for (var k = 0; k < model.warns.length; k++) {
    var code = model.warns[k].code;
    if (code !== "board-sync" && code !== "memory-sync") otherWarns.push(model.warns[k]);
  }
  var staffing = staffingChecksModel(SNAPSHOT, state.live && state.live.idleMembers);
  var busy = !!state.healthFixBusy;
  var groups = groupDoctorFindings(SNAPSHOT.doctor, SNAPSHOT.manifest);
  var summary =
    '<div class="staffing-view-summary" aria-label="Health summary">' +
    '<div class="staffing-stat ' + (model.errors.length ? "err" : "ok") + '"><b>' + model.errors.length + "</b><small>" + (model.errors.length === 1 ? "Problem" : "Problems") + "</small></div>" +
    '<div class="staffing-stat ' + (otherWarns.length ? "warn" : "ok") + '"><b>' + otherWarns.length + "</b><small>" + (otherWarns.length === 1 ? "Doctor note" : "Doctor notes") + "</small></div>" +
    '<div class="staffing-stat ' + (staffing.length ? "warn" : "ok") + '"><b>' + staffing.length + "</b><small>" + (staffing.length === 1 ? "Staffing check" : "Staffing checks") + "</small></div>" +
    "</div>";
  var groupsHtml = "";
  for (var g = 0; g < groups.length; g++) groupsHtml += renderHealthGroup(groups[g], SNAPSHOT.manifest, busy);
  var staffingHtml = renderStaffingCheckItems(staffing);
  var healthy = !model.errors.length && !otherWarns.length && !staffing.length
    ? '<p class="dim">No problems or staffing warnings right now.</p>'
    : "";
  var body = groupsHtml || staffingHtml ? '<div class="health-groups">' + groupsHtml + staffingHtml + "</div>" : "";
  return (
    '<section class="panel staffing-view-panel"><h2>Staffing &amp; Health</h2>' +
    summary + errorsMarkup("staffing") + healthy + body + renderSyncBlock() + "</section>"
  );
}

/** Runs one 1-click Staffing & Health manifest fix (`<fixKind>:<targetId>`). */
export async function runHealthFix(spec) {
  if (state.healthFixBusy) return;
  var raw = String(spec || "");
  var sep = raw.indexOf(":");
  if (sep < 1) return;
  var fixKind = raw.slice(0, sep);
  var targetId = raw.slice(sep + 1);
  var built = buildHealthFixManifest(SNAPSHOT.manifest, fixKind, targetId);
  if (built.error) {
    toast(built.error, "err");
    return;
  }
  var errSlot = state.errorsAt || "staffing";
  state.healthFixBusy = true;
  render();
  var body = await post("/plugins/clawsquads/panel/manifest", { nonce: SNAPSHOT.nonce, manifest: built.manifest }, errSlot);
  state.healthFixBusy = false;
  if (!body || !body.ok) {
    render();
    return;
  }
  clearErrors();
  toast(built.summary, "ok");
  render();
  void poll();
}

/** Jumps to Members → Roster and starts the shared model-suggestion flow. */
export function runHealthSuggestModels() {
  activateSubtab("members:roster");
  startModelSuggest();
}
