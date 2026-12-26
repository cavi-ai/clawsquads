import { AVATAR_MAX_CHARS, projectRowsFromFields } from "../../../../tab-rules/edit-model.js";
import { creatureCells, esc, state } from "./01-squad-query.js";
import { currentForm } from "./11-read-form.js";
import { render } from "../drawers/12-first-drawer-control.js";
import { DIR_HINTS, dirBarMarkup } from "./13-loadout-set.js";
/** The creature as an inline SVG string (pure; same id, same string). */
export function creatureFace(id) {
  var cells = creatureCells(id);
  var rects = "";
  for (var i = 0; i < cells.length; i++) {
    rects += '<rect x="' + cells[i].x + '" y="' + cells[i].y + '" width="1" height="1" fill="' + cells[i].c + '"/>';
  }
  return '<svg class="creature" viewBox="0 0 7 7" width="100%" height="100%" shape-rendering="crispEdges" aria-hidden="true" focusable="false">' + rects + "</svg>";
}

/** "frontend-lead" -> "Frontend Lead": words split on "-" and "_", each capitalised; a 2-4 letter
 * token with no vowel, or one of the known acronyms, stays upper case. */
export function humanizeId(id) {
  var acronyms = { api: 1, ui: 1, ux: 1, qa: 1, ai: 1 };
  var parts = String(id == null ? "" : id).split(/[-_]+/);
  var out = [];
  for (var i = 0; i < parts.length; i++) {
    var word = parts[i];
    if (!word) continue;
    var lower = word.toLowerCase();
    var shout = acronyms[lower] === 1 || (lower.length >= 2 && lower.length <= 4 && /^[a-z]+$/.test(lower) && !/[aeiouy]/.test(lower));
    out.push(shout ? lower.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1));
  }
  return out.join(" ");
}

/** Buckets one 0-255 channel value into a 16-step retro palette: 255 -> 240, 128 -> 128, 0 -> 0. */
function quantizeChannel(value) {
  return Math.min(240, Math.floor(value / 16) * 16);
}

/** Quantizes an ImageData's RGB channels in place (alpha untouched) for the 16-bit avatar filter. */
export function quantizePixels(imageData) {
  var data = imageData.data;
  for (var i = 0; i < data.length; i += 4) {
    data[i] = quantizeChannel(data[i]);
    data[i + 1] = quantizeChannel(data[i + 1]);
    data[i + 2] = quantizeChannel(data[i + 2]);
  }
  return imageData;
}

// ---------------------------------------------------------------------------------------------
// The edit model (formForMember, formForSquad, buildProposedManifest and the rest), its
// ID_PATTERN, THINKING_VALUES and SKIN_* tables come from src/tab-rules/edit-model.ts.

// The sentinel a CHOICES <select> carries when the operator picked "Custom…"; readForm() resolves
// it to the sibling [data-f-custom] input's actual value before it ever reaches buildProposedManifest.
export var CUSTOM_SENTINEL = "__custom__";
// The skin <select>'s option for building a skin from scratch. It starts with "_", so it never collides with a real skin id;
// save()/resolveSkinSave rewrite it to the draft's derived id before the POST.
export var SKIN_CUSTOMIZE_SENTINEL = "__customize__";

/** "" when a data URI of the given length fits AVATAR_MAX_CHARS, else the message handleAvatarFileChange shows
 * instead of filling the avatar input. */
export function avatarSizeWarning(dataUrlLength) {
  if (dataUrlLength <= AVATAR_MAX_CHARS) return "";
  return "That image is " + dataUrlLength + " characters — over the " + AVATAR_MAX_CHARS + "-character limit the squad file accepts. Pick a smaller image, or paste a URL instead.";
}

var PROJECT_FIELD = /^proj(Id|Name|Path|Isolate)_/;
/** The squad form with state.projectRows (after an add/remove) standing in for the manifest's own
 * project rows; state.projectRows null leaves the form as formForSquad built it. */
export function squadFormWithProjects(form) {
  if (!state.projectRows) return form;
  var fields = {};
  for (var key in form.fields) if (!PROJECT_FIELD.test(key)) fields[key] = form.fields[key];
  for (var i = 0; i < state.projectRows.length; i++) {
    var row = state.projectRows[i];
    fields["projId_" + row.uid] = row.id;
    fields["projName_" + row.uid] = row.name;
    fields["projPath_" + row.uid] = row.path;
    fields["projIsolate_" + row.uid] = row.isolate || "";
  }
  return { kind: form.kind, id: form.id, isNew: form.isNew, fields: fields };
}
/** The Projects list inside the squad drawer's Advanced group: one row of inputs per project plus Add. */
export function projectsEditorMarkup(form) {
  var rows = projectRowsFromFields(/** @type {Record<string, string>} */ (form.fields));
  var html = "";
  for (var i = 0; i < rows.length; i++) {
    var uid = esc(rows[i].uid);
    html +=
      '<div class="row" data-project-row="' + uid + '" style="display:flex;gap:6px;flex-wrap:wrap;margin:6px 0">' +
      '<input data-f="projId_' + uid + '" value="' + esc(rows[i].id) + '" placeholder="id" aria-label="Project id" style="flex:0 1 110px">' +
      '<input data-f="projName_' + uid + '" value="' + esc(rows[i].name) + '" placeholder="Name (optional)" aria-label="Project name" style="flex:0 1 140px">' +
      '<input data-f="projPath_' + uid + '" value="' + esc(rows[i].path) + '" placeholder="/absolute/path" aria-label="Project path" style="flex:1 1 220px">' +
      '<select data-f="projIsolate_' + uid + '" aria-label="How cards work in this project" style="flex:0 1 190px">' +
      '<option value=""' + (rows[i].isolate ? "" : " selected") + ">Cards share the folder</option>" +
      '<option value="worktree"' + (rows[i].isolate === "worktree" ? " selected" : "") + ">Each card on its own branch</option></select>" +
      '<button type="button" class="btn ghost" data-project-remove="' + uid + '">Remove</button>' +
      '<div style="flex-basis:100%">' + dirBarMarkup("projPath_" + rows[i].uid, rows[i].path, DIR_HINTS) + "</div></div>";
  }
  return (
    '<div class="field"><span class="lbl">Projects</span>' +
    '<p class="dim cap">Repos or project folders a workflow can be scoped to.</p>' +
    html +
    '<button type="button" class="btn ghost" data-project-add="1">Add project</button></div>'
  );
}
/** Add project: keeps every row's live text, appends a blank row under a fresh uid. */
export function addProjectRow() {
  var form = currentForm();
  if (!form) return;
  var rows = projectRowsFromFields(/** @type {Record<string, string>} */ (form.fields));
  rows.push({ uid: "n" + state.projectUid, id: "", name: "", path: "", isolate: "" });
  state.projectUid = state.projectUid + 1;
  state.projectRows = rows;
  render();
}
export function removeProjectRow(uid) {
  var form = currentForm();
  if (!form) return;
  var rows = projectRowsFromFields(/** @type {Record<string, string>} */ (form.fields));
  var kept = [];
  for (var i = 0; i < rows.length; i++) if (rows[i].uid !== uid) kept.push(rows[i]);
  state.projectRows = kept;
  render();
}

/** Domains already claimed by a specialist: the fallback set when deriveDomain's guess collides,
 * matching deriveHostMember server-side. */
export function existingLeadDomains(manifest) {
  var set = new Set();
  if (manifest && manifest.specialists) {
    for (var i = 0; i < manifest.specialists.length; i++) {
      if (manifest.specialists[i].domain) set.add(manifest.specialists[i].domain);
    }
  }
  return set;
}

