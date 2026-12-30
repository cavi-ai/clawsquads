import { SKIN_SHAPE_DEFAULTS, SKIN_SHAPE_FIELDS, SKIN_TOKEN_KEYS, capitalize } from "../../../../tab-rules/edit-model.js";
import { SNAPSHOT, esc, state } from "../core/01-squad-query.js";
import { CUSTOM_SENTINEL, avatarSizeWarning } from "../core/01b-creature-face.js";
import { kebab } from "../journey/04-journey-after-render.js";
import { teamCheckLine } from "../forms/09-field-markup.js";
import { progressMarkup } from "../core/11-read-form.js";
export var RUNS_IN_HELP = {
  openshell: "Each member works in its own OpenShell sandbox. It can only reach what the OpenShell policy allows.",
  docker: "Each member works in its own Docker container.",
  off: "Members work directly on this computer.",
  "": "Members run the way this gateway runs every agent.",
};
export var TEMPLATE_ROLE_REFS = ["role:coordinator", "role:researcher", "role:writer", "role:reviewer"];

// TEAM CHECK — the doctor's findings for the current snapshot, rendered as a strip on FIGHT and as
// per-field lines in the drawer's forms. SNAPSHOT.doctor carries rules-without-host-context findings
// on every GET, and the host-context findings from the last save right after one.
/** Splits the doctor's findings into errors and warnings; pure, no closure over SNAPSHOT. */
export function teamCheckModel(findings) {
  var list = findings || [];
  var errors = [];
  var warns = [];
  for (var i = 0; i < list.length; i++) {
    if (list[i].severity === "error") errors.push(list[i]);
    else warns.push(list[i]);
  }
  return { errors: errors, warns: warns };
}
/** Every SNAPSHOT.doctor finding with this exact code, in table order — pure, no closure. */
function syncFindings(findings, code) {
  var list = findings || [];
  var out = [];
  for (var i = 0; i < list.length; i++) {
    if (list[i].code === code) out.push(list[i]);
  }
  return out;
}
/**
 * SYNC (inside TEAM CHECK): two lines, board and memory, read off SNAPSHOT.doctor's board-sync/memory-sync findings. No finding reads as
 * the calm default ("in sync" / "nothing to sync yet"); otherwise the finding's own message. A brand-new squad has no memory-sync finding
 * (register.ts's syncDoctorFields forwards only an existing memory tree), so it reads "nothing to sync yet". The Reconcile button posts the
 * "reconcile" action (busy/result shape as runSyncBoardAction); reconcile only creates, so orphans stay findings for the operator.
 */
export function renderSyncBlock() {
  if (SNAPSHOT.syncPending) {
    return (
      '<div class="syncblock"><span class="lbl">Sync</span>' +
      '<div class="dim">Board: checking…</div><div class="dim">Memory: checking…</div></div>'
    );
  }
  var board = syncFindings(SNAPSHOT.doctor, "board-sync");
  var mem = syncFindings(SNAPSHOT.doctor, "memory-sync");
  var boardMsgs = [];
  for (var bi = 0; bi < board.length; bi++) boardMsgs.push(board[bi].message);
  var memMsgs = [];
  for (var mi = 0; mi < mem.length; mi++) memMsgs.push(mem[mi].message);
  var boardLine = boardMsgs.length
    ? '<div class="warn">Board: ' + esc(boardMsgs.join(" · ")) + "</div>"
    : '<div class="dim">Board: in sync.</div>';
  var memLine = memMsgs.length
    ? '<div class="warn">Memory: ' + esc(memMsgs.join(" · ")) + "</div>"
    : '<div class="dim">Memory: nothing to sync yet.</div>';
  var busy = state.reconcileBusy;
  var resultHtml = state.reconcileResult ? '<p class="dim">' + esc(state.reconcileResult) + "</p>" : "";
  return (
    '<div class="syncblock">' +
    '<span class="lbl">Sync</span>' +
    boardLine +
    memLine +
    '<div class="row">' +
    '<button type="button" class="btn ghost" data-reconcile' + (busy ? " disabled" : "") + ">" + (busy ? "Reconciling…" : "Reconcile") + "</button>" + progressMarkup("reconcile", "Reconciling", busy) +
    '<span class="dim">Creates the board and a memory folder for each current member. It never deletes: an orphan card or memory scope stays listed above until you decide.</span>' +
    "</div>" +
    resultHtml +
    "</div>"
  );
}
/** Squad staffing & health checks relocated from Workshop into Team Check (broad-lead-tools,
 * model-assignment, idle-member). Pure over the snapshot so it runs cleanly in tests too. */
export function staffingChecksModel(snapshot, idleMembers) {
  var manifest = snapshot && snapshot.manifest;
  if (!manifest) return [];
  var out = [];
  var ephs = manifest.ephemerals || [];
  var members = [manifest.coordinator].concat(manifest.specialists || []).filter(Boolean);
  var directorRe = /\b(director|lead|orchestrator|manager|producer|coordinator|head|chief)\b/i;
  if (ephs.length) {
    for (var i = 0; i < members.length; i++) {
      var m = members[i];
      var isCoord = i === 0;
      var isDir = directorRe.test(m.role || "");
      var delegates = Array.isArray(m.delegates) && m.delegates.length > 0;
      if (!isCoord && !isDir && !delegates) continue;
      if (m.tools && m.tools.allow && m.tools.allow.length) continue;
      out.push({
        kind: "broad-lead-tools",
        memberId: m.id,
        title: "Narrow " + m.id + "'s tool allowlist",
        detail: "Omits tools.allow while " + ephs.length + (ephs.length === 1 ? " ephemeral profile exists." : " ephemeral profiles exist."),
      });
    }
  }
  if (ephs.length >= 2) {
    var unset = [];
    var models = {};
    var modelCount = 0;
    for (var ei = 0; ei < ephs.length; ei++) {
      var em = (ephs[ei].model || "").trim();
      if (!em) unset.push(ephs[ei].id);
      else {
        if (!models[em]) { models[em] = true; modelCount++; }
      }
    }
    if (unset.length >= 2) {
      out.push({
        kind: "model-assignment",
        title: "Assign explicit models to " + unset.length + " ephemerals",
        detail: "Unset: " + unset.join(", "),
      });
    } else if (unset.length === 0 && modelCount === 1) {
      var sharedKey = Object.keys(models)[0];
      out.push({
        kind: "model-assignment",
        title: "Review shared model across " + ephs.length + " ephemerals",
        detail: "All ephemerals share " + sharedKey + ".",
      });
    }
  }
  for (var check of idleMembers || []) out.push({ kind: "idle-member", ...check });
  return out;
}
export function renderStaffingCheckItems(checks) {
  if (!checks || !checks.length) return "";
  var rows = "";
  for (var i = 0; i < checks.length; i++) {
    var c = checks[i];
    var acts = [];
    if (c.kind === "broad-lead-tools") {
      if (c.memberId) acts.push('<button type="button" class="btn ghost sm" data-goto="/node=' + esc(encodeURIComponent(c.memberId)) + '">Edit ' + esc(c.memberId) + "</button>");
      acts.push('<button type="button" class="btn ghost sm" data-goto="/add=mcp">Profile MCP</button>');
    } else if (c.kind === "model-assignment") {
      acts.push('<button type="button" class="btn sm" data-health-suggest-models="1">Suggest models</button>');
      acts.push('<button type="button" class="btn ghost sm" data-subtab="members:roster">Open Roster</button>');
    } else if (c.memberId) {
      acts.push('<button type="button" class="btn ghost sm" data-goto="/node=' + esc(encodeURIComponent(c.memberId)) + '">Open ' + esc(c.memberId) + "</button>");
      acts.push('<button type="button" class="btn ghost sm" data-chat-member="' + esc(c.memberId) + '">Open chat</button>');
    }
    rows +=
      '<div class="health-item">' +
      '<div class="health-item-body"><strong>' + esc(c.title) + '</strong><span class="health-msg">' + esc(c.detail) + "</span></div>" +
      (acts.length ? '<div class="health-item-acts">' + acts.join("") + "</div>" : "") +
      "</div>";
  }
  return (
    '<article class="health-group warn" data-health-code="staffing-checks">' +
    '<div class="health-group-head"><div class="health-group-meta">' +
    '<div class="health-group-title">Staffing checks<span class="health-group-count">' + checks.length + "</span></div>" +
    '<p class="health-group-hint">Role, model, and idle-member checks derived from the current roster.</p>' +
    "</div></div>" +
    '<div class="health-items">' + rows + "</div></article>"
  );
}
function renderStaffingChecks() {
  var checks = staffingChecksModel(SNAPSHOT, state.live?.idleMembers);
  if (!checks.length) return "";
  var rows = "";
  for (var i = 0; i < checks.length; i++) {
    var c = checks[i];
    var act = c.memberId
      ? ' <button type="button" class="btn ghost sm" data-goto="/node=' + esc(encodeURIComponent(c.memberId)) + '">Open ' + esc(c.memberId) + "</button>"
      : "";
    rows += '<div class="warn staffing-check"><strong>' + esc(c.title) + "</strong> — " + esc(c.detail) + act + "</div>";
  }
  return '<div class="staffing-checks"><span class="lbl">Staffing &amp; health</span>' + rows + "</div>";
}
/** TEAM CHECK: errors render open; warnings collapse into "N notes", excluding board-sync/memory-sync (SYNC shows those).
 * The strip always renders for a configured squad: SYNC's lines and the Reconcile button are a standing status. */
export function renderTeamCheck() {
  var model = teamCheckModel(SNAPSHOT.doctor);
  var otherWarns = [];
  for (var k = 0; k < model.warns.length; k++) {
    var code = model.warns[k].code;
    if (code !== "board-sync" && code !== "memory-sync") otherWarns.push(model.warns[k]);
  }
  var staffing = typeof staffingChecksModel === "function" ? staffingChecksModel(SNAPSHOT, state.live?.idleMembers) : [];
  var summary = "Team check";
  if (model.errors.length) summary += " · " + model.errors.length + (model.errors.length === 1 ? " problem" : " problems");
  else if (otherWarns.length + staffing.length) {
    var noteCount = otherWarns.length + staffing.length;
    summary += " · " + noteCount + (noteCount === 1 ? " note" : " notes");
  }
  var html = '<details class="teamcheck" data-keep="teamcheck"><summary' + (model.errors.length ? ' class="ko"' : "") + ">" + esc(summary) + "</summary>";
  for (var i = 0; i < model.errors.length; i++) {
    var f = model.errors[i];
    html += teamCheckLine("err", f);
  }
  for (var j = 0; j < otherWarns.length; j++) {
    var w = otherWarns[j];
    html += teamCheckLine("warn", w);
  }
  html += typeof renderStaffingChecks === "function" ? renderStaffingChecks() : "";
  if (model.errors.length + otherWarns.length + staffing.length > 0) {
    html += '<div class="teamcheck-fix-link"><button type="button" class="btn ghost sm" data-open-staffing="1">Open Staffing &amp; Health</button></div>';
  }
  html += renderSyncBlock();
  return html + "</details>";
}
/** The squad's catalog sandbox backend ("docker", "openshell") or "" while the catalog is loading or silent. */
export function catalogSandboxBackend() {
  var src = state.catalog && state.catalog.sandbox;
  return src && src.ok && src.data && src.data.backend ? String(src.data.backend) : "";
}
/** Whether the Docker image and network fields apply to a "Where work runs" choice. */
export function runsInShowsDocker(choice, catalogBackend) {
  return choice === "docker" || (choice === "" && catalogBackend === "docker");
}
/** The "Where work runs" select with its one-line help under it. */
export function runsInFieldMarkup(label, value, findingsHtml) {
  var backend = catalogSandboxBackend();
  var names = { openshell: "OpenShell", docker: "Docker" };
  var rows = [
    ["", "The gateway's default" + (names[backend] ? " (" + names[backend] + ")" : "")],
    ["openshell", "OpenShell"],
    ["docker", "Docker"],
    ["off", "This computer, no sandbox"],
  ];
  var options = "";
  for (var i = 0; i < rows.length; i++) {
    options += '<option value="' + rows[i][0] + '"' + (value === rows[i][0] ? " selected" : "") + ">" + esc(rows[i][1]) + "</option>";
  }
  return (
    "<label>" + esc(label) + '<select data-f="runsIn">' + options + "</select></label>" +
    '<p class="dim" data-runs-help="1">' + esc(RUNS_IN_HELP[value] || RUNS_IN_HELP[""]) + "</p>" +
    '<div style="margin:4px 0"><button type="button" class="btn ghost sm" data-move="guard">OpenShell guard &amp; policies</button></div>' +
    findingsHtml
  );
}
/** Findings that point at one field of one form: member forms map to coordinator / specialists.<index>. */
export function fieldFindings(kind, id, key) {
  var f = SNAPSHOT.doctor || [];
  var prefix = null;
  if (kind === "member") {
    if (SNAPSHOT.manifest.coordinator.id === id) prefix = "coordinator";
    else for (var i = 0; i < SNAPSHOT.manifest.specialists.length; i++) if (SNAPSHOT.manifest.specialists[i].id === id) prefix = "specialists." + i;
  } else if (kind === "ephemeral") {
    for (var j = 0; j < SNAPSHOT.manifest.ephemerals.length; j++) if (SNAPSHOT.manifest.ephemerals[j].id === id) prefix = "ephemerals." + j;
  } else if (kind === "squad") prefix = "";
  if (prefix === null) return [];
  var want = prefix ? prefix + "." + key : key;
  var squadPaths = { runsIn: ["sandbox.enabled", "sandbox.backend"], sandboxImage: ["sandbox.image"], sandboxNetwork: ["sandbox.network"] };
  var extra = kind === "squad" ? squadPaths[key] : null;
  return f.filter(function (x) { return x.path === want || (extra && extra.indexOf(x.path) !== -1); });
}

/** The <option>s for a choice list (already sorted by the caller): rows without other:true first, then
 * one <optgroup label="Other models"> holding the rows flagged other:true. value picks the selected
 * row. Pure. */
export function optionsMarkup(list, value) {
  var main = "";
  var other = "";
  for (var j = 0; j < list.length; j++) {
    var opt = '<option value="' + esc(list[j].value) + '"' + (value === list[j].value ? " selected" : "") + (list[j].disabled ? " disabled" : "") + ">" + esc(list[j].label) + "</option>";
    if (list[j].other) other += opt;
    else main += opt;
  }
  return main + (other ? '<optgroup label="Other models">' + other + "</optgroup>" : "");
}
/** Keep existing model choices visible, but only offer verified routes for a new assignment. */
export function modelChoiceRows(models, routing) {
  var rows = [];
  for (var i = 0; i < models.length; i++) {
    var m = models[i];
    var disabled = m.available !== true || (routing === "local-only" && m.local !== true);
    rows.push({
      value: m.key,
      label: m.name + (m.isDefault ? " (default)" : "") + (m.available == null ? " · unverified" : !m.available ? " · unavailable" : disabled ? " · requires local" : ""),
      disabled: disabled,
      other: disabled,
    });
  }
  return rows;
}
/** The control for one CHOICES field (model/role/domain): a <select data-f=key> of "" (Inherit for model, None for role/domain), list (sorted by the caller),
 * then Custom…; a sibling <input data-f-custom=key> holds a value not in list, shown and preselected as Custom… so a manifest value with no catalog match is never dropped.
 * !ok falls back to a plain text input plus the reason, except model, which stays a <select> (Inherit, Custom…) with the reason under it.
 * Pure; the caller resolves the catalog source first. */
export function choiceMarkup(key, value, list, ok, reason, defaultModel) {
  if (!ok && key !== "model") {
    return '<input data-f="' + key + '" value="' + esc(value) + '"><p class="dim">' + esc(reason || "") + "</p>";
  }
  var rows = ok ? list : [];
  var inList = false;
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].value === value) { inList = true; break; }
  }
  var isCustom = value !== "" && !inList;
  var emptyLabel = key === "model" ? (defaultModel ? esc(defaultModel) : "Inherit") : "None";
  var options = '<option value=""' + (value === "" ? " selected" : "") + ">" + emptyLabel + "</option>";
  options += optionsMarkup(rows, value);
  options += '<option value="' + CUSTOM_SENTINEL + '"' + (isCustom ? " selected" : "") + ">Custom…</option>";
  return (
    '<select data-f="' + key + '">' + options + "</select>" +
    '<input data-f-custom="' + key + '" value="' + esc(isCustom ? value : "") + '"' + (isCustom ? "" : " hidden") + ">" +
    (ok ? "" : '<p class="dim">' + esc(reason || "") + "</p>")
  );
}

/** The paired hex field's value coerced to the 6-digit #rrggbb a native color input requires: 3-digit expands, 8-digit drops alpha, anything else falls back to black. */
export function normalizeColorInputHex(hex) {
  var v = String(hex || "").trim();
  if (/^#[0-9a-fA-F]{3}$/.test(v)) return "#" + v[1] + v[1] + v[2] + v[2] + v[3] + v[3];
  if (/^#[0-9a-fA-F]{6}$/.test(v)) return v;
  if (/^#[0-9a-fA-F]{8}$/.test(v)) return v.slice(0, 7);
  return "#000000";
}

/** Turns the customize editor's flat field values (readForm()'s shape: skinName, skinColor<Token>, skinShape<Key>, skinFlag<Flag>, skinFont) into the
 * Skin-shaped object (tokens/font/flags/shape) applySkin() and save() need. Pure, so the preview listener, resolveSkinSave and tests drive it from a plain object. */
export function skinDraftFromFields(fields) {
  var tokens = {};
  for (var i = 0; i < SKIN_TOKEN_KEYS.length; i++) {
    var tk = SKIN_TOKEN_KEYS[i];
    tokens[tk] = fields["skinColor" + capitalize(tk)] || "";
  }
  var shape = {};
  for (var s = 0; s < SKIN_SHAPE_FIELDS.length; s++) {
    var shapeKey = SKIN_SHAPE_FIELDS[s][0];
    shape[shapeKey] = fields["skinShape" + capitalize(shapeKey)] || SKIN_SHAPE_DEFAULTS[shapeKey];
  }
  return {
    label: fields.skinName || "",
    tokens: tokens,
    font: fields.skinFont || "",
    flags: { pixelate: !!fields.skinFlagPixelate, scanlines: !!fields.skinFlagScanlines },
    shape: shape,
  };
}

/** "" when no listed skin (SNAPSHOT.skins, shipped and user) carries id, else that skin's label, shown under the Name field so a save
 * that replaces an existing skin is reported, never silent. */
export function skinDraftCollision(id, skins) {
  var list = skins || [];
  for (var i = 0; i < list.length; i++) {
    if (list[i].id === id) return list[i].label;
  }
  return "";
}

export var SKIN_IMPORT_MAX_BYTES = 32768;
/** Validates and normalizes an uploaded skin JSON string into the customizer editor's draft shape.
 * Pure helper (no DOM) so unit tests can verify rejection of invalid JSON, bad hex colors, missing
 * tokens, oversized files, and forbidden CSS font patterns directly. */
export function parseImportedSkin(rawText) {
  var text = String(rawText || "");
  if (new TextEncoder().encode(text).length > SKIN_IMPORT_MAX_BYTES) return { ok: false, errors: ["Skin file is too large (max 32 KB)."] };
  var parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { ok: false, errors: ["Invalid JSON: " + (err && err.message ? err.message : "parse failed")] };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, errors: ["Skin file must be a JSON object."] };
  }
  var label = typeof parsed.label === "string" ? parsed.label.trim() : "";
  if (!label || label.length > 40) {
    return { ok: false, errors: ["Skin label is required (1-40 characters)."] };
  }
  if (!parsed.tokens || typeof parsed.tokens !== "object" || Array.isArray(parsed.tokens)) {
    return { ok: false, errors: ["Skin tokens object is required."] };
  }
  var HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
  var tokens = {};
  for (var i = 0; i < SKIN_TOKEN_KEYS.length; i++) {
    var tk = SKIN_TOKEN_KEYS[i];
    var tv = parsed.tokens[tk];
    if (typeof tv !== "string" || !HEX_RE.test(tv.trim())) {
      return { ok: false, errors: ["Invalid or missing hex color for token: " + tk] };
    }
    tokens[tk] = tv.trim();
  }
  var font = "";
  if (parsed.font !== undefined) {
    if (typeof parsed.font !== "string" || parsed.font.length > 120 || /url\s*\(|@import|;/i.test(parsed.font)) {
      return { ok: false, errors: ["Font stack is invalid or contains forbidden CSS."] };
    }
    font = parsed.font;
  }
  var shape = {};
  var rawShape = parsed.shape && typeof parsed.shape === "object" ? parsed.shape : {};
  for (var s = 0; s < SKIN_SHAPE_FIELDS.length; s++) {
    var sk = SKIN_SHAPE_FIELDS[s][0];
    var opts = SKIN_SHAPE_FIELDS[s][2];
    if (rawShape[sk] !== undefined) {
      if (opts.indexOf(rawShape[sk]) === -1) {
        return { ok: false, errors: ["Invalid shape value for " + sk + ": " + String(rawShape[sk])] };
      }
      shape[sk] = rawShape[sk];
    }
  }
  var rawFlags = parsed.flags === undefined ? {} : parsed.flags;
  if (!rawFlags || typeof rawFlags !== "object" || Array.isArray(rawFlags) ||
      (rawFlags.pixelate !== undefined && typeof rawFlags.pixelate !== "boolean") ||
      (rawFlags.scanlines !== undefined && typeof rawFlags.scanlines !== "boolean")) {
    return { ok: false, errors: ["Skin flags must be booleans."] };
  }
  return {
    ok: true,
    skin: {
      id: typeof parsed.id === "string" ? parsed.id : kebab(label).slice(0, 32),
      label: label,
      tokens: tokens,
      font: font,
      flags: { pixelate: !!rawFlags.pixelate, scanlines: !!rawFlags.scanlines },
      shape: shape,
    },
  };
}

/** The customizer is rendered once per drawer update and revealed by the skin selector. */
export function skinEditorMarkup(fields, isCustomizing, skinImport) {
  var name = fields.skinName || "";
  var id = kebab(name).slice(0, 32) || "custom";
  var collisionLabel = skinDraftCollision(id, SNAPSHOT.skins);
  var colorRows = "";
  for (var i = 0; i < SKIN_TOKEN_KEYS.length; i++) {
    var tk = SKIN_TOKEN_KEYS[i];
    var fk = "skinColor" + capitalize(tk);
    var tv = fields[fk] || "";
    colorRows +=
      '<label style="display:flex;align-items:center;gap:6px;font-size:12px">' + esc(tk) +
      '<input type="color" data-skin-colorpick="' + tk + '" value="' + esc(normalizeColorInputHex(tv)) + '" style="width:28px;height:22px;padding:0;flex:none">' +
      '<input type="text" data-f="' + fk + '" value="' + esc(tv) + '" maxlength="9" style="width:90px">' +
      "</label>";
  }
  var shapeRows = "";
  for (var s = 0; s < SKIN_SHAPE_FIELDS.length; s++) {
    var shapeKey = SKIN_SHAPE_FIELDS[s][0];
    var shapeLabel = SKIN_SHAPE_FIELDS[s][1];
    var options = SKIN_SHAPE_FIELDS[s][2];
    var fkShape = "skinShape" + capitalize(shapeKey);
    var current = fields[fkShape] || SKIN_SHAPE_DEFAULTS[shapeKey];
    var radios = "";
    for (var o = 0; o < options.length; o++) {
      var opt = options[o];
      radios +=
        '<label class="chk"><input type="radio" name="' + fkShape + '" data-f="' + fkShape + '" value="' + opt + '"' +
        (current === opt ? " checked" : "") + ">" + esc(opt) + "</label>";
    }
    shapeRows += '<div class="field"><span class="lbl">' + esc(shapeLabel) + "</span>" + radios + "</div>";
  }
  var pixelateOn = !!fields.skinFlagPixelate;
  var scanlinesOn = !!fields.skinFlagScanlines;
  var collisionHtml = collisionLabel ? 'This replaces the existing "' + esc(collisionLabel) + '" skin.' : "";
  var importMessage = isCustomizing && skinImport && skinImport.message;
  return (
    '<div class="field" data-skin-editor="1"' + (isCustomizing ? "" : " hidden") + '>' +
    '<label>Import skin (.json)<input type="file" accept=".json,application/json" data-skin-import="1"></label>' +
    '<p class="' + (importMessage ? (skinImport.error ? "warn" : "ok") : "dim") + '" data-skin-import-status="1" role="status" aria-live="polite"' +
    (importMessage ? ">" + esc(importMessage) : " hidden>") + "</p>" +
    '<label>Name<input type="text" data-f="skinName" value="' + esc(name) + '"></label>' +
    '<p class="dim">Saves as <span data-skin-id-preview>' + esc(id) + "</span></p>" +
    '<p class="warn" data-skin-collision' + (collisionLabel ? "" : " hidden") + ">" + collisionHtml + "</p>" +
    '<div style="display:flex;flex-wrap:wrap;gap:8px">' + colorRows + "</div>" +
    shapeRows +
    '<label class="chk"><input type="checkbox" data-f="skinFlagPixelate" value="1"' + (pixelateOn ? " checked" : "") + "> Pixelate avatars</label>" +
    '<label class="chk"><input type="checkbox" data-f="skinFlagScanlines" value="1"' + (scanlinesOn ? " checked" : "") + "> Scanlines</label>" +
    '<label>Font<input type="text" data-f="skinFont" value="' + esc(fields.skinFont || "") + '"></label>' +
    "</div>"
  );
}

/** Reads a picked CHANGE FACE avatar file into the sibling avatar text input as a data: URI, refusing (and saying why through warnEl) a result
 * over avatarSizeWarning's limit. Takes its three elements as arguments so a test can drive it without a fake DOM. */
export function handleAvatarFileChange(fileInput, avatarInput, warnEl) {
  var file = fileInput.files && fileInput.files[0];
  if (!file || !avatarInput) return;
  var reader = new FileReader();
  reader.onload = function () {
    var dataUrl = String(reader.result || "");
    var warning = avatarSizeWarning(dataUrl.length);
    if (warning) {
      if (warnEl) {
        warnEl.textContent = warning;
        warnEl.hidden = false;
      }
      fileInput.value = "";
      return;
    }
    avatarInput.value = dataUrl;
    if (warnEl) {
      warnEl.hidden = true;
      warnEl.textContent = "";
    }
  };
  reader.readAsDataURL(file);
}

