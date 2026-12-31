import { splitList } from "../../../../tab-rules/edit-model.js";
import { SNAPSHOT, esc } from "./01-squad-query.js";
import { creatureFace } from "./01b-creature-face.js";
import { kebab } from "../drawers/04-create-draft.js";
import { findEphemeral, findMember } from "../squad/04b-empty-catalog.js";
import { refreshSessionNonce } from "./11-read-form.js";
import { render } from "../drawers/12-first-drawer-control.js";
import { STOCK_DOMAINS, catalogStock, stockFind, stockForRole, toolsWord } from "../drawers/12a-welcome-view.js";
import { loadoutHidden } from "../drawers/12b-create-starter.js";
import { setChoiceFieldValue } from "./13b-on-browse-click.js";
export function loadoutSet(key, csv, typed) {
  var hidden = loadoutHidden(key);
  if (hidden) hidden.value = csv;
  render();
  var input = document.querySelector('#drawer [data-tok-input="' + key + '"]');
  if (input) {
    input.value = typed || "";
    input.focus();
  }
}
export function loadoutFill() {
  var hidden = loadoutHidden("toolsAllow");
  var roleEl = document.querySelector('#drawer [data-f="role"]');
  var stock = stockForRole(roleEl ? roleEl.value : "");
  if (hidden && stock) loadoutSet("toolsAllow", (stock.tools || []).join(", "), "");
}

// ---- Stock Templates in the ADD wizard --------------------------------------------------------
export function stockPickerMarkup(selectedRef) {
  var stock = catalogStock();
  if (!stock.length) return "";
  var tiles = "";
  for (var i = 0; i < stock.length; i++) {
    var t = stock[i];
    tiles +=
      '<button type="button" class="tile" data-stock-pick="' + esc(t.id) + '" aria-pressed="' + (t.ref === selectedRef ? "true" : "false") + '">' +
      '<div class="face">' + (t.emoji ? esc(t.emoji) : creatureFace(t.id || t.name || "member")) + "</div>" +
      '<div class="name">' + esc(t.name) + "</div>" +
      '<div class="role">' + esc(t.role) + " · " + esc(toolsWord((t.tools || []).length)) + "</div></button>";
  }
  return (
    '<div class="field"><span class="lbl">Ready-made members</span>' +
    '<div class="grid arche-grid" role="group" aria-label="Ready-made members">' + tiles + "</div>" +
    '<p class="dim">Or type any other Template below.</p></div>'
  );
}
function stockMemberId(t) {
  var base = kebab(t.name) || t.id;
  var id = base;
  for (var n = 2; findMember(id) || findEphemeral(id); n++) id = base + "-" + n;
  return id;
}
export function pickStockTemplate(stockId) {
  var t = stockFind(function (s) { return s.id === stockId; });
  if (!t) return;
  var ref = document.querySelector('#drawer [data-f="template"]');
  if (ref) ref.value = t.ref;
  var idEl = document.querySelector('#drawer [data-f="id"]');
  if (idEl) idEl.value = stockMemberId(t);
  setChoiceFieldValue("role", t.role);
  if (STOCK_DOMAINS[t.role]) setChoiceFieldValue("domain", STOCK_DOMAINS[t.role]);
  var tiles = document.querySelectorAll("#drawer [data-stock-pick]");
  for (var i = 0; i < tiles.length; i++) tiles[i].setAttribute("aria-pressed", tiles[i].getAttribute("data-stock-pick") === stockId ? "true" : "false");
}


// ---- Browse buttons: an in-panel folder browser over the host's fs.listDir (browse-dir action) ----
// Every directory input gets a Browse button and a live hint. The browser is a modal (#browse)
// outside render()'s DOM, so a poll's re-render never closes it; all of its logic below is plain
// functions of (state in, markup out) so the pure ones are unit-tested without a DOM.
var BROWSE_TIMEOUT_MS = 20000;
var DIR_HINT_MAX_ENTRIES = 8;
export var DIR_HINTS = {};
var DIR_HINT_SEQ = {};
export var BROWSE = null;

/** What kind of directory input a data-f key is, or null. mode: one path or a comma list;
 * missing: whether an absent folder is created on save ("create") or is an error ("error"). */
function dirFieldSpec(key) {
  if (key === "sharedDir") return { mode: "single", missing: "create", label: "shared dir" };
  if (key === "workflowsDir") return { mode: "single", missing: "create", label: "workflows folder" };
  if (key === "wfDir") return { mode: "single", missing: "create", label: "workflow folder" };
  if (key === "privateRoot") return { mode: "single", missing: "create", label: "private root" };
  if (key === "libraryPath") return { mode: "single", missing: "error", label: "library folder" };
  if (key === "squadsDirPath") return { mode: "single", missing: "create", label: "squads folder" };
  if (key === "sharedRoots") return { mode: "list", missing: "error", label: "shared roots" };
  if (key === "extraSharedRoots") return { mode: "list", missing: "error", label: "extra shared roots" };
  if (/^projPath_/.test(String(key))) return { mode: "single", missing: "error", label: "project path" };
  return null;
}
export function isAbsolutePath(p) {
  return /^(\/|[A-Za-z]:[\\\/])/.test(String(p || ""));
}
/** The Browse button and the live hint under one directory input. The hint text survives a
 * re-render only while the input still holds the value it was computed for. */
export function dirBarMarkup(key, value, hints) {
  var spec = dirFieldSpec(key);
  var hint = hints && hints[key];
  var shown = hint && hint.value === value && hint.text;
  return (
    '<div class="dirbar"><button type="button" class="btn ghost" data-browse="' + esc(key) + '" aria-label="Browse for ' +
    esc(spec ? spec.label : "a folder") + '">Browse…</button>' +
    '<span class="dirhint' + (shown ? " " + esc(hint.kind) : "") + '" data-dir-hint="' + esc(key) + '" role="status" aria-live="polite">' +
    (shown ? esc(hint.text) : "") + "</span></div>"
  );
}
/** The hint for a checked input from one result per path ({ path, status: exists|missing|relative|error }). */
function dirHintFor(spec, results) {
  if (!results || !results.length) return null;
  var missing = [];
  var relative = [];
  var errored = [];
  for (var i = 0; i < results.length; i++) {
    var r = results[i];
    if (r.status === "missing") missing.push(r.path);
    else if (r.status === "relative") relative.push(r.path);
    else if (r.status === "error") errored.push(r);
  }
  if (missing.length) {
    if (spec.mode === "single") {
      return spec.missing === "create" ? { kind: "note", text: "will be created on save" } : { kind: "error", text: "folder not found" };
    }
    return { kind: "error", text: "folder not found: " + missing.join(", ") };
  }
  if (relative.length) return { kind: "warn", text: "not an absolute path: " + relative[0] };
  if (errored.length) return { kind: "warn", text: "could not check: " + errored[0].error };
  return { kind: "ok", text: results.length === 1 ? "exists" : "all " + results.length + " exist" };
}
/** The folder the browser opens on: the input's value (a list's last entry), else "" (the host's home). */
function browseStartPath(value, mode) {
  var items = mode === "list" ? splitList(value) : [String(value || "").trim()];
  var last = items.length ? items[items.length - 1] : "";
  return isAbsolutePath(last) ? last : "";
}
/** The parent of a path, "/" for a top-level folder, "" (the host's home) at the root. */
function browseParentPath(p) {
  var s = String(p || "").replace(/[\/\\]+$/, "");
  if (!s) return "";
  var i = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
  if (i < 0) return "";
  if (i === 0) return "/";
  var head = s.slice(0, i);
  return /^[A-Za-z]:$/.test(head) ? head + "\\" : head;
}
/** What "Use this folder" writes: the path itself, or for a comma list the path appended once. */
function browseApplyPick(mode, current, picked) {
  if (mode !== "list") return picked;
  var items = splitList(current);
  if (items.indexOf(picked) === -1) items.push(picked);
  return items.join(", ");
}
/** Arrow-key movement among the listing's rows: the data-bf key to focus, or null to leave the key alone. */
export function browseNextFocus(keys, current, press) {
  var rows = [];
  for (var i = 0; i < keys.length; i++) if (keys[i].indexOf("e:") === 0) rows.push(keys[i]);
  var at = rows.indexOf(current);
  if (at === -1 || !rows.length) return null;
  if (press === "ArrowDown") return rows[Math.min(at + 1, rows.length - 1)];
  if (press === "ArrowUp") return at === 0 ? "up" : rows[at - 1];
  if (press === "Home") return rows[0];
  if (press === "End") return rows[rows.length - 1];
  return null;
}
/** The browser dialog for one BROWSE state: a loading bar while a listing is in flight, the current
 * path (editable, Enter jumps), Up/Home, the folder rows, an inline error with Retry, Show hidden,
 * Use this folder. */
function browseMarkup(b) {
  var rows = "";
  var hiddenCount = 0;
  for (var i = 0; i < b.entries.length; i++) {
    var e = b.entries[i];
    if (e.hidden) {
      hiddenCount++;
      if (!b.showHidden) continue;
    }
    rows +=
      '<button type="button" class="browse-row" data-bf="e:' + i + '" data-browse-enter="' + esc(e.path) + '" title="' + esc(e.path) + '">' +
      '<span aria-hidden="true">📁 </span>' + esc(e.name) + "</button>";
  }
  var listHtml = rows || '<p class="dim browse-empty">' + (b.path ? "No subfolders here." : "Loading…") + "</p>";
  return (
    '<div class="browse-back" data-browse-close="1"></div>' +
    '<div class="browse-box" role="dialog" aria-modal="true" aria-labelledby="browse-title" tabindex="-1">' +
    '<h2 id="browse-title">Choose a folder · ' + esc(b.label) + "</h2>" +
    '<div class="browse-load" role="progressbar" aria-label="Loading folders"' + (b.busy ? "" : " hidden") + "><i></i></div>" +
    '<div class="browse-path">' +
    '<button type="button" class="btn ghost" data-bf="up" data-browse-up="1"' + (b.parent ? "" : " disabled") + ">Up</button>" +
    '<button type="button" class="btn ghost" data-bf="home" data-browse-home="1">Home</button>' +
    '<input data-bf="path" value="' + esc(b.path) + '" aria-label="Folder path" spellcheck="false"></div>' +
    (b.error ? '<div class="browse-err" role="alert">' + esc(b.error) + ' <button type="button" class="btn ghost" data-bf="retry" data-browse-retry="1">Retry</button></div>' : "") +
    '<div class="browse-list">' + listHtml + "</div>" +
    '<label class="chk browse-hidden"><input type="checkbox" data-bf="hidden" data-browse-hidden="1"' + (b.showHidden ? " checked" : "") +
    "> Show hidden" + (hiddenCount ? " (" + hiddenCount + ")" : "") + "</label>" +
    '<div class="browse-actions"><button type="button" class="btn" data-bf="use" data-browse-use="1"' + (b.path && !b.busy ? "" : " disabled") + ">Use this folder</button>" +
    '<button type="button" class="btn ghost" data-bf="cancel" data-browse-close="1">Cancel</button></div></div>'
  );
}
function browseHost() {
  var host = document.getElementById("browse");
  if (!host) {
    host = document.createElement("div");
    host.id = "browse";
    document.body.appendChild(host);
  }
  return host;
}
function browseInputFor(key) {
  var sel = '[data-f="' + String(key).replace(/"/g, "") + '"]';
  return document.querySelector("#drawer " + sel) || document.querySelector("#view-create " + sel) || document.querySelector("#view-library " + sel);
}
/** One browse-dir round trip, never touching state.errors or render(): a timeout, a network error and a
 * host error all come back as { ok: false, errors }, missing:true when the folder is not there. */
async function browseCall(dirPath, retried) {
  var ctrl = typeof AbortController === "function" ? new AbortController() : null;
  var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, BROWSE_TIMEOUT_MS) : null;
  try {
    var r = await fetch("/plugins/clawsquads/panel/action", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ nonce: SNAPSHOT.nonce, action: "browse-dir", args: dirPath ? { path: dirPath } : {} }),
      signal: ctrl ? ctrl.signal : undefined,
    });
    var parsed;
    try {
      parsed = await r.json();
    } catch (e) {
      parsed = { ok: false, errors: ["HTTP " + r.status] };
    }
    if (parsed.ok) return parsed;
    if (!retried && r.status === 401 && parsed.code === "nonce" && typeof refreshSessionNonce === "function") {
      if (await refreshSessionNonce()) return browseCall(dirPath, true);
    }
    return { ok: false, missing: parsed.missing === true, errors: parsed.errors && parsed.errors.length ? parsed.errors : ["listing failed"] };
  } catch (e) {
    return { ok: false, errors: [ctrl && ctrl.signal.aborted ? "listing timed out" : "could not reach the gateway: " + String((e && e.message) || e)] };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
export function browseRender() {
  var host = browseHost();
  if (!BROWSE) {
    host.innerHTML = "";
    return;
  }
  var active = document.activeElement;
  var prevKey = active && active.getAttribute && host.contains(active) ? active.getAttribute("data-bf") : null;
  host.innerHTML = browseMarkup(BROWSE);
  var next = null;
  if (BROWSE.focusFirst) {
    next = host.querySelector('[data-bf^="e:"]') || host.querySelector('[data-bf="up"]:not([disabled])') || host.querySelector('[data-bf="path"]');
    BROWSE.focusFirst = false;
  } else if (prevKey) {
    next = host.querySelector('[data-bf="' + prevKey + '"]:not([disabled])');
  }
  if (!next) next = host.querySelector(".browse-box");
  if (next && typeof next.focus === "function") next.focus();
}
/** Lists target ("" = the host's home). A start folder that does not exist walks up to its nearest
 * existing parent. A failed listing keeps the previous rows and shows the error inline. */
export async function browseLoad(target) {
  var b = BROWSE;
  if (!b) return;
  b.seq = b.seq + 1;
  var seq = b.seq;
  b.busy = true;
  b.error = null;
  b.failedPath = target;
  browseRender();
  var p = target;
  var result = await browseCall(p);
  while (!result.ok && result.missing && b.walkUp && p) {
    if (BROWSE !== b || b.seq !== seq) return;
    p = browseParentPath(p);
    result = await browseCall(p);
  }
  if (BROWSE !== b || b.seq !== seq) return;
  b.busy = false;
  b.walkUp = false;
  if (result.ok) {
    b.path = result.path;
    b.parent = result.parent || "";
    b.home = result.home || b.home;
    b.entries = result.entries || [];
    b.error = null;
    b.focusFirst = true;
  } else {
    b.error = result.errors[0];
  }
  browseRender();
}
export function browseOpen(key) {
  var spec = dirFieldSpec(key);
  var input = browseInputFor(key);
  if (!spec || !input) return;
  BROWSE = {
    key: key, mode: spec.mode, label: spec.label, path: "", parent: "", home: "", entries: [],
    showHidden: false, busy: true, error: null, seq: 0, walkUp: true, failedPath: "", focusFirst: false,
  };
  void browseLoad(browseStartPath(input.value, spec.mode));
}
export function browseClose() {
  var key = BROWSE ? BROWSE.key : null;
  BROWSE = null;
  browseRender();
  var opener = key ? document.querySelector('[data-browse="' + key + '"]') : null;
  if (opener && typeof opener.focus === "function") opener.focus();
}
export function browseUse() {
  var b = BROWSE;
  if (!b || !b.path || b.busy) return;
  var input = browseInputFor(b.key);
  if (!input) {
    b.error = "that field is no longer on screen; close and reopen Browse";
    browseRender();
    return;
  }
  input.value = browseApplyPick(b.mode, input.value, b.path);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  var key = b.key;
  browseClose();
  void validateDirInput(key, input.value);
}
function setDirHint(key, value, hint) {
  if (hint) DIR_HINTS[key] = { value: value, kind: hint.kind, text: hint.text };
  else delete DIR_HINTS[key];
  var els = document.querySelectorAll('[data-dir-hint="' + key + '"]');
  for (var i = 0; i < els.length; i++) {
    els[i].textContent = hint ? hint.text : "";
    els[i].className = "dirhint" + (hint ? " " + hint.kind : "");
  }
}
/** Live check of a directory input: each path is listed through the host. Never blocks typing or saving. */
async function validateDirInput(key, value) {
  var spec = dirFieldSpec(key);
  if (!spec) return;
  var seq = (DIR_HINT_SEQ[key] || 0) + 1;
  DIR_HINT_SEQ[key] = seq;
  var paths = spec.mode === "list" ? splitList(value) : String(value || "").trim() ? [String(value).trim()] : [];
  if (!paths.length) {
    setDirHint(key, value, null);
    return;
  }
  var pending = document.querySelector('[data-dir-hint="' + key + '"]');
  if (pending) {
    pending.textContent = "checking…";
    pending.className = "dirhint note";
  }
  var results = [];
  for (var i = 0; i < paths.length && i < DIR_HINT_MAX_ENTRIES; i++) {
    var p = paths[i];
    if (!isAbsolutePath(p)) {
      results.push({ path: p, status: "relative" });
      continue;
    }
    var res = await browseCall(p);
    if (DIR_HINT_SEQ[key] !== seq) return;
    results.push(res.ok ? { path: p, status: "exists" } : res.missing ? { path: p, status: "missing" } : { path: p, status: "error", error: res.errors[0] });
  }
  var cur = browseInputFor(key);
  if (cur && cur.value !== value) return;
  setDirHint(key, value, dirHintFor(spec, results));
}
export function onDirFocusOut(ev) {
  var el = ev.target;
  if (!el || !el.matches || !el.matches("[data-f]") || !el.closest) return;
  if (!el.closest("#drawer") && !el.closest("#view-create") && !el.closest("#view-library")) return;
  if (dirFieldSpec(el.dataset.f)) void validateDirInput(el.dataset.f, el.value);
}
