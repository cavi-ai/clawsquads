import { SNAPSHOT, esc, state } from "../../panel/panel-app/core/01-squad-query.js";
import { refreshSessionNonce } from "../../panel/panel-app/core/11-read-form.js";
import { render } from "../../panel/panel-app/drawers/12-first-drawer-control.js";
import { DIR_HINTS, dirBarMarkup, isAbsolutePath } from "../../panel/panel-app/core/13-loadout-set.js";
import { libraryReloadNow } from "../../library/library-app/reader-and-render.js";

var INFER_VAULT_KEY = "plugins.entries.memory-wiki.config.vault.path";
var INFER_SQUADS_KEY = "plugins.entries.clawsquads.config.squadsDir";

/** The UI state, created lazily: typed values by field key, the open confirm, a busy flag, a note. */
function inferState() {
  if (!state.infer) state.infer = { values: {}, editing: {}, confirm: null, busy: false, error: null, note: null, loading: false, failed: false };
  return state.infer;
}

/** The confirm a write needs, as plain data: what is changed, the exact lines the operator reads, and
 * the action + args one Confirm click sends. status is inference-status's reply. */
function inferConfirmFor(kind, status, value) {
  var lib = status && status.library;
  var enableLine = lib && !lib.enabled ? "Also enable memory-wiki (openclaw plugins enable memory-wiki)." : "";
  var enable = !!(lib && !lib.enabled);
  if (kind === "link") {
    var lines = [
      "Warning: affects ALL agents and squads on this OpenClaw host (not just this squad).",
      "Set " + INFER_VAULT_KEY + " to " + value,
    ];
    if (enableLine) lines.push(enableLine);
    return { kind: kind, title: "Update host-wide memory-wiki vault", lines: lines, action: "library-link", args: { path: value, enable: enable, confirm: true } };
  }
  if (kind === "init") {
    var initLines = [
      "Warning: affects ALL agents and squads on this OpenClaw host (not just this squad).",
      "Run openclaw wiki init to create the library at " + (lib ? lib.vaultPath : ""),
    ];
    if (enableLine) initLines.push(enableLine);
    return { kind: kind, title: "Create host-wide memory-wiki vault", lines: initLines, action: "library-init", args: { enable: enable, confirm: true }, progress: true };
  }
  var sq = status && status.squadsDir;
  return {
    kind: "squads",
    title: "Use this squads folder",
    lines: [
      "Set " + INFER_SQUADS_KEY + " to " + value,
      "The folder is created if it is missing.",
      "Squads already in " + (sq ? sq.path : "the current folder") + " stay where they are.",
    ],
    action: "squads-dir-set",
    args: { path: value, confirm: true },
  };
}

/** The confirm strip: the lines, a Confirm and a Cancel, and a progress bar while it runs. */
function inferConfirmMarkup(confirm, busy) {
  var html = '<div class="infer-confirm" role="group" aria-label="' + esc(confirm.title) + '"><b>' + esc(confirm.title) + "</b>";
  for (var i = 0; i < confirm.lines.length; i++) html += "<p>" + esc(confirm.lines[i]) + "</p>";
  html += '<div class="infer-load" role="progressbar" aria-label="Working"' + (busy ? "" : " hidden") + "><i></i></div>";
  html +=
    '<div class="row"><button type="button" class="btn danger" data-infer-confirm="1"' + (busy ? " disabled" : "") + ">" + (busy ? "Working…" : "Confirm") + "</button>" +
    '<button type="button" class="btn ghost" data-infer-cancel="1"' + (busy ? " disabled" : "") + ">Cancel</button></div></div>";
  return html;
}

/** One editable folder row: the input, Browse and the live hint (dirBarMarkup), and the button that opens the confirm. */
function inferEditorMarkup(key, value, button, hints) {
  return (
    '<div class="infer-edit"><label>Folder<input data-f="' + key + '" value="' + esc(value) + '"></label>' +
    dirBarMarkup(key, value, hints) +
    '<div class="row"><button type="button" class="btn" data-infer-ask="' + key + '">' + esc(button) + "</button>" +
    '<button type="button" class="btn ghost" data-infer-edit-close="' + key + '">Close</button></div></div>'
  );
}

/** The settings block. scope: "library" (library only), "squads" (squads folder only) or "all". Shows
 * the detected value with its source, and the buttons that change it. status null = still loading. */
function inferenceBlockMarkup(status, ui, scope, hints) {
  var out = '<div class="infer" data-infer="' + scope + '">';
  if (!status) {
    return out + '<p class="dim">' + (ui.failed ? "Could not read the host's settings." : "Reading the host's settings…") + "</p></div>";
  }
  var show = function (name) { return scope === "all" || scope === name; };
  var confirm = ui.confirm;
  if (show("library")) {
    var lib = status.library;
    out += '<p class="infer-line"><b>Host memory-wiki</b> <span class="infer-scope">Host-wide</span> ' + esc(lib.vaultPath) + ' <span class="dim">(' + esc(lib.source) + (lib.scope === "agent" ? ", one per agent" : "") + ")</span> ";
    out += lib.enabled ? "" : '<span class="warn">memory-wiki is off</span> ';
    out += lib.exists ? '<span class="infer-ok">found</span>' : '<span class="warn">not created yet</span>';
    out += "</p>";
    out += '<div class="row">';
    if (!lib.exists || !lib.enabled) out += '<button type="button" class="btn" data-infer-ask="init">Create library</button>';
    out += '<button type="button" class="btn ghost" data-infer-ask-edit="libraryPath">Link existing library…</button></div>';
    if (ui.editing.libraryPath) out += inferEditorMarkup("libraryPath", ui.values.libraryPath !== undefined ? ui.values.libraryPath : lib.vaultPath, "Link", hints);
    if (confirm && (confirm.kind === "link" || confirm.kind === "init")) out += inferConfirmMarkup(confirm, ui.busy);
  }
  if (show("squads")) {
    var sq = status.squadsDir;
    out += '<p class="infer-line"><b>Squads folder</b> ' + esc(sq.path) + ' <span class="dim">(' + esc(sq.source) + ")</span> ";
    out += sq.exists ? '<span class="infer-ok">found</span>' : '<span class="warn">will be created</span>';
    out += "</p>";
    if (sq.savedPath) out += '<p class="dim">Saved as ' + esc(sq.savedPath) + "; it applies when the gateway reloads its plugins.</p>";
    out += '<div class="row"><button type="button" class="btn ghost" data-infer-ask-edit="squadsDirPath">Change folder…</button></div>';
    if (ui.editing.squadsDirPath) out += inferEditorMarkup("squadsDirPath", ui.values.squadsDirPath !== undefined ? ui.values.squadsDirPath : (sq.savedPath || sq.path), "Use", hints);
    if (confirm && confirm.kind === "squads") out += inferConfirmMarkup(confirm, ui.busy);
  }
  if (ui.error) out += '<p class="warn" role="alert">' + esc(ui.error) + "</p>";
  if (ui.note) out += '<p class="infer-ok" role="status">' + esc(ui.note) + "</p>";
  return out + "</div>";
}

export function inferenceMarkupFor(scope) {
  return inferenceBlockMarkup(state.inference || null, inferState(), scope, DIR_HINTS);
}

/** One round trip. A refusal keeps the confirm open and shows the first error; a spent or expired
 * nonce says to reload. Returns the parsed reply or null. */
export async function inferenceCall(action, args, _retried) {
  var body = { nonce: SNAPSHOT.nonce, action: action, args: args };
  var squad = SNAPSHOT.configured !== false && SNAPSHOT.squad ? SNAPSHOT.squad.id : undefined;
  if (squad) body.squad = squad;
  var r;
  var parsed;
  try {
    r = await fetch("/plugins/clawsquads/panel/action", { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify(body) });
    try {
      parsed = await r.json();
    } catch (e) {
      parsed = { ok: false, errors: ["HTTP " + r.status] };
    }
  } catch (e) {
    return { ok: false, errors: ["could not reach the gateway: " + String((e && e.message) || e)] };
  }
  if (squad && SNAPSHOT.squad && SNAPSHOT.squad.id !== squad) return { ok: false, stale: true, errors: ["squad changed"] };
  if (!_retried && r.status === 401 && parsed && parsed.code === "nonce") {
    var refreshed = await refreshSessionNonce();
    if (squad && SNAPSHOT.squad && SNAPSHOT.squad.id !== squad) return { ok: false, stale: true, errors: ["squad changed"] };
    if (refreshed) return inferenceCall(action, args, true);
  }
  if (parsed && typeof parsed.nonce === "string" && parsed.nonce && SNAPSHOT.nonce === body.nonce) SNAPSHOT.nonce = parsed.nonce;
  if (!parsed || typeof parsed !== "object") parsed = { ok: false, errors: ["request failed"] };
  if (!parsed.ok && !parsed.errors) parsed.errors = ["request failed"];
  return parsed;
}

async function inferenceLoad() {
  var ui = inferState();
  if (ui.loading) return;
  ui.loading = true;
  var reply = await inferenceCall("inference-status", {});
  ui.loading = false;
  if (reply.ok && reply.status) {
    state.inference = reply.status;
    ui.failed = false;
  } else {
    ui.failed = true;
  }
  render();
}

/** render()'s hook: read the host's settings once, when nothing has asked yet. */
export function inferenceAfterRender() {
  var ui = inferState();
  if (!state.inference && !ui.loading && !ui.failed) void inferenceLoad();
}

function inferenceOpenConfirm(kind, key) {
  var ui = inferState();
  var value = kind === "init" ? "" : String(ui.values[key] !== undefined ? ui.values[key] : "").trim();
  if (kind !== "init" && !value) {
    var st = state.inference;
    value = key === "libraryPath" ? (st ? st.library.vaultPath : "") : (st ? st.squadsDir.path : "");
  }
  if (kind !== "init" && !isAbsolutePath(value)) {
    ui.error = "Enter an absolute folder path, or use Browse.";
    ui.confirm = null;
    render();
    return;
  }
  ui.error = null;
  ui.note = null;
  ui.confirm = inferConfirmFor(kind === "libraryPath" ? "link" : kind === "squadsDirPath" ? "squads" : kind, state.inference, value);
  render();
}

async function inferenceRunConfirm() {
  var ui = inferState();
  var confirm = ui.confirm;
  if (!confirm || ui.busy) return;
  ui.busy = true;
  ui.error = null;
  render();
  var reply = await inferenceCall(confirm.action, confirm.args);
  ui.busy = false;
  if (!reply.ok) {
    ui.error = reply.errors[0];
    render();
    return;
  }
  ui.confirm = null;
  ui.editing = {};
  ui.values = {};
  if (reply.status) state.inference = reply.status;
  ui.note = (confirm.kind === "init" ? "Library created." : confirm.kind === "link" ? "Library linked." : "Squads folder saved.") +
    (reply.deferred ? " The gateway applies it once its current plugin work finishes." : "");
  if (confirm.kind !== "squads") {
    state.library = null;
    state.librarySel = null;
    state.libraryDoc = null;
    libraryReloadNow();
  } else {
    render();
  }
}

function onInferenceClick(ev) {
  var t = ev.target;
  if (!t || !t.closest) return;
  var ui = inferState();
  var askEdit = t.closest("[data-infer-ask-edit]");
  if (askEdit) {
    var editKey = askEdit.getAttribute("data-infer-ask-edit");
    ui.editing[editKey] = true;
    ui.confirm = null;
    render();
    return;
  }
  var closeEdit = t.closest("[data-infer-edit-close]");
  if (closeEdit) {
    delete ui.editing[closeEdit.getAttribute("data-infer-edit-close")];
    ui.confirm = null;
    render();
    return;
  }
  var ask = t.closest("[data-infer-ask]");
  if (ask) {
    var which = ask.getAttribute("data-infer-ask");
    inferenceOpenConfirm(which, which);
    return;
  }
  if (t.closest("[data-infer-confirm]")) {
    void inferenceRunConfirm();
    return;
  }
  if (t.closest("[data-infer-cancel]")) {
    ui.confirm = null;
    render();
  }
}
function onInferenceInput(ev) {
  var el = ev.target;
  if (!el || !el.matches || !el.matches('[data-f="libraryPath"], [data-f="squadsDirPath"]')) return;
  inferState().values[el.getAttribute("data-f")] = el.value;
}
document.addEventListener("click", onInferenceClick);
document.addEventListener("input", onInferenceInput);
