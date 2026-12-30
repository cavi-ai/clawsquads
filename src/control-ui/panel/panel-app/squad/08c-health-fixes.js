import { SNAPSHOT, activateSubtab, esc, state } from "../core/01-squad-query.js";
import { displayNameOf } from "../journey/03-card-retry-button.js";
import { startModelSuggest } from "./04b-empty-catalog.js";
import { renderStaffingCheckItems, renderSyncBlock, staffingChecksModel, teamCheckModel } from "./08b-team-check-model.js";
import { errorsMarkup } from "../forms/09-field-markup.js";
import { post, toast } from "../core/11-read-form.js";
import { confirmDanger } from "../core/11c-danger-confirm.js";
import { poll, render } from "../drawers/12-first-drawer-control.js";

export var DEFAULT_EPHEMERAL_TIMEOUT_SECONDS = 300;
var PROSE_SKILL_REF_RE = /[\w./@-]+\/SKILL\.md\b|[\w./@-]+\.skill\b/gi;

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

/** Extracts skill paths referenced in an ephemeral's purpose/persona that are missing from skills[]. */
export function extractUnboundProseSkills(ephemeral) {
  if (!ephemeral) return [];
  var prose = [ephemeral.purpose, ephemeral.persona].filter(Boolean).join("\n");
  if (!prose) return [];
  var bound = Object.create(null);
  var existing = Array.isArray(ephemeral.skills) ? ephemeral.skills : [];
  for (var b = 0; b < existing.length; b++) bound[normalizeSkillRef(existing[b])] = true;
  var matches = prose.match(new RegExp(PROSE_SKILL_REF_RE.source, "gi")) || [];
  var seen = Object.create(null);
  var missing = [];
  for (var i = 0; i < matches.length; i++) {
    var ref = normalizeSkillRef(matches[i]);
    if (!ref || bound[ref] || seen[ref]) continue;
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
  if (!manifest || !Array.isArray(manifest.ephemerals)) {
    return { error: "Squad manifest is unavailable." };
  }
  var next = JSON.parse(JSON.stringify(manifest));
  var ephs = next.ephemerals;
  if (fixKind === "set-timeout") {
    var timed = 0;
    for (var i = 0; i < ephs.length; i++) {
      var e = ephs[i];
      if (!e) continue;
      if (targetId !== "*" && e.id !== targetId) continue;
      if (typeof e.runTimeoutSeconds === "number" && e.runTimeoutSeconds > 0) continue;
      e.runTimeoutSeconds = DEFAULT_EPHEMERAL_TIMEOUT_SECONDS;
      timed += 1;
    }
    if (!timed) return { error: "No matching ephemerals needed a timeout." };
    var timeoutSummary = targetId === "*"
      ? "Set " + DEFAULT_EPHEMERAL_TIMEOUT_SECONDS + "s timeout on " + timed + (timed === 1 ? " ephemeral." : " ephemerals.")
      : "Set " + DEFAULT_EPHEMERAL_TIMEOUT_SECONDS + "s timeout on " + safeDisplayName(targetId) + ".";
    return { manifest: next, summary: timeoutSummary, changed: timed };
  }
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
  if (fixKind === "remove-ephemeral") {
    var kept = [];
    var removed = 0;
    for (var r = 0; r < ephs.length; r++) {
      if (ephs[r] && ephs[r].id === targetId) { removed += 1; continue; }
      kept.push(ephs[r]);
    }
    if (!removed) return { error: "Ephemeral " + targetId + " was not found." };
    next.ephemerals = kept;
    return { manifest: next, summary: "Removed ephemeral " + safeDisplayName(targetId) + ".", changed: removed };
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
  if (code === "ephemeral-missing-tools") {
    return { title: "Ephemerals missing a tool policy", hint: "Scope each ephemeral to least-privilege tools so it does not inherit the full host catalog." };
  }
  if (code === "ephemeral-missing-timeout") {
    return { title: "Ephemerals missing a run timeout", hint: "Set a positive runTimeoutSeconds so spawned runs cannot hang indefinitely." };
  }
  if (code === "ephemeral-prose-skill-unbound") {
    return { title: "Unbound skills referenced in prose", hint: "Bind referenced skill paths into skills[] so they load reliably at runtime." };
  }
  if (code === "ephemeral-unreferenced-workflow") {
    return { title: "Ephemerals outside workflows", hint: "Keep profiles available for on-demand runs or add them to a workflow step." };
  }
  if (code === "ephemeral-missing-model") {
    return { title: "Ephemerals missing a model", hint: "Assign an explicit provider/model key so spawns are not blocked." };
  }
  if (code === "model-unknown" || code === "model-tier-waste" || code === "provider-monoculture") {
    return { title: humanizeCode(code), hint: "Review model assignments across the squad to match cost, availability, and diversity." };
  }
  if (code === "host-unsandboxed") {
    return { title: "Unsandboxed host agents", hint: "Adopted host agents keep their host sandbox setting. Review squad sandbox settings if needed." };
  }
  if (code === "squad-no-projects") {
    return { title: "No project roots registered", hint: "Register at least one project directory so workflows anchor workspace boundaries." };
  }
  if (code === "broad-lead-tools") {
    return { title: "Lead tool allowlist is broad", hint: "Narrow tools.allow on coordinators and directors that delegate to ephemeral profiles." };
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
  var count = group.items.length;
  var acts = [];
  if (code === "ephemeral-missing-tools") {
    acts.push(actionBtn("Profile MCP tools", gotoAttr("/add=mcp"), "btn sm"));
  } else if (code === "ephemeral-missing-timeout") {
    acts.push(actionBtn("Set " + DEFAULT_EPHEMERAL_TIMEOUT_SECONDS + "s on all (" + count + ")", 'data-health-fix="set-timeout:*"', "btn sm", busy));
  } else if (code === "ephemeral-prose-skill-unbound") {
    var bindable = group.items.filter(function (entry) { return entry.unboundSkills.length > 0; }).length;
    if (bindable > 0) acts.push(actionBtn("Bind all skills (" + bindable + ")", 'data-health-fix="bind-skills:*"', "btn sm", busy));
  } else if (code === "ephemeral-unreferenced-workflow") {
    acts.push(actionBtn("Open Workflows", 'data-subtab="workflows:dag"', "btn ghost sm"));
  } else if (code === "ephemeral-missing-model" || code === "model-unknown" || code === "model-tier-waste" || code === "provider-monoculture") {
    acts.push(actionBtn("Suggest models", 'data-health-suggest-models="1"', "btn sm"));
  } else if (code === "host-unsandboxed") {
    acts.push(actionBtn("Squad settings", gotoAttr("/node=squad"), "btn ghost sm"));
  } else if (/^openshell-/.test(code)) {
    acts.push(actionBtn("OpenShell policies", 'data-move="guard"', "btn sm"));
    acts.push(actionBtn("Squad settings", gotoAttr("/node=squad"), "btn ghost sm"));
  } else if (code === "sandbox-worker-tools") {
    acts.push(actionBtn("Squad settings", gotoAttr("/node=squad"), "btn ghost sm"));
  } else if (code === "squad-no-projects") {
    acts.push(actionBtn("Add project", gotoAttr("/node=squad"), "btn sm"));
  } else if (code === "broad-lead-tools") {
    acts.push(actionBtn("Profile MCP tools", gotoAttr("/add=mcp"), "btn ghost sm"));
  } else if (manifest && manifest.coordinator && manifest.coordinator.id && !group.items.some(function (entry) { return entry.target; })) {
    acts.push(actionBtn("Ask " + safeDisplayName(manifest.coordinator.id), 'data-chat-member="' + esc(manifest.coordinator.id) + '"', "btn ghost sm"));
  }
  return acts.join("");
}

function itemActions(code, entry, busy) {
  var target = entry.target;
  var acts = [];
  if (code === "ephemeral-missing-tools") {
    if (target && target.kind === "ephemeral") acts.push(actionBtn("Edit tools", gotoAttr("/node=" + encodeURIComponent(target.id)), "btn ghost sm"));
    acts.push(actionBtn("Profile MCP", gotoAttr("/add=mcp"), "btn ghost sm"));
  } else if (code === "ephemeral-missing-timeout") {
    if (target && target.kind === "ephemeral") {
      acts.push(actionBtn("Set " + DEFAULT_EPHEMERAL_TIMEOUT_SECONDS + "s", 'data-health-fix="' + esc("set-timeout:" + target.id) + '"', "btn ghost sm", busy));
      acts.push(actionBtn("Edit", gotoAttr("/node=" + encodeURIComponent(target.id)), "btn ghost sm"));
    }
  } else if (code === "ephemeral-prose-skill-unbound") {
    if (target && target.kind === "ephemeral") {
      if (entry.unboundSkills.length > 0) {
        acts.push(actionBtn("Bind skills", 'data-health-fix="' + esc("bind-skills:" + target.id) + '"', "btn ghost sm", busy));
      }
      acts.push(actionBtn("Edit", gotoAttr("/node=" + encodeURIComponent(target.id)), "btn ghost sm"));
    }
  } else if (code === "ephemeral-unreferenced-workflow") {
    if (target && target.kind === "ephemeral") {
      acts.push(actionBtn("Edit", gotoAttr("/node=" + encodeURIComponent(target.id)), "btn ghost sm"));
      acts.push(actionBtn("Remove", 'data-health-remove-eph="' + esc(target.id) + '"', "btn ghost sm health-btn-danger", busy));
    }
  } else if (code === "ephemeral-missing-model") {
    if (target && target.kind === "ephemeral") acts.push(actionBtn("Edit", gotoAttr("/node=" + encodeURIComponent(target.id)), "btn ghost sm"));
    acts.push(actionBtn("Suggest models", 'data-health-suggest-models="' + esc(target ? "profile:" + target.id : "row") + '"', "btn ghost sm"));
  } else if (code === "host-unsandboxed") {
    if (target && (target.kind === "member" || target.kind === "ephemeral")) {
      acts.push(actionBtn("Open " + target.label, gotoAttr("/node=" + encodeURIComponent(target.id)), "btn ghost sm"));
    }
  } else if (code === "broad-lead-tools") {
    if (target && target.kind === "member") acts.push(actionBtn("Edit " + target.label, gotoAttr("/node=" + encodeURIComponent(target.id)), "btn ghost sm"));
    acts.push(actionBtn("Profile MCP", gotoAttr("/add=mcp"), "btn ghost sm"));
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
  state.healthFixBusy = true;
  render();
  var body = await post("/plugins/clawsquads/panel/manifest", { nonce: SNAPSHOT.nonce, manifest: built.manifest }, "staffing");
  state.healthFixBusy = false;
  if (!body || !body.ok) {
    render();
    return;
  }
  toast(built.summary, "ok");
  render();
  void poll();
}

export async function askRemoveEphemeral(ephId) {
  if (!ephId || state.healthFixBusy) return;
  var label = safeDisplayName(ephId);
  var ok = await confirmDanger({
    title: "Remove " + label + "?",
    message: "No workflow step references this profile. Removing it also makes it unavailable for on-demand runs.",
    confirmLabel: "Remove " + label,
  });
  if (ok) await runHealthFix("remove-ephemeral:" + ephId);
}

/** Jumps to Members → Roster and starts the shared model-suggestion flow. */
export function runHealthSuggestModels() {
  activateSubtab("members:roster");
  startModelSuggest();
}
