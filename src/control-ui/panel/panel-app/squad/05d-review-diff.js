import { PANEL_VALUES } from "../../panel-values.js";
import { SNAPSHOT, esc, squadQuery, state } from "../core/01-squad-query.js";
import { patchLiveCard } from "../forms/02b-preserved-work-task.js";
import { setErrors } from "../forms/09-field-markup.js";
import { post, toast } from "../core/11-read-form.js";
import { poll, render } from "../drawers/12-first-drawer-control.js";
/** One file's patch as lines: each line's kind and, where the new file has the line, its number there. */
function diffLines(patch) {
  var out = [];
  var rows = String(patch || "").split("\n");
  var next = 0;
  var inHunk = false;
  for (var i = 0; i < rows.length; i++) {
    var text = rows[i];
    var head = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (head) {
      next = Number(head[1]);
      inHunk = true;
      out.push({ kind: "hunk", text: text });
      continue;
    }
    if (!inHunk || (text === "" && i === rows.length - 1)) continue;
    var mark = text.charAt(0);
    if (mark === "+") out.push({ kind: "add", text: text, line: next++ });
    else if (mark === "-") out.push({ kind: "del", text: text });
    else if (mark === "\\") out.push({ kind: "meta", text: text });
    else out.push({ kind: "ctx", text: text, line: next++ });
  }
  return out;
}
/** One comment under a line of the diff. */
function reviewNoteMarkup(who, text, extra) {
  return '<div class="rdiff-note' + (who === "You" ? " mine" : "") + '"><b>' + who + "</b> " + esc(text) + (extra || "") + "</div>";
}
/** One open file of the diff: its lines, each followed by the comments left on it. Line 0 is the file itself. */
function reviewDiffFileMarkup(it, file, mine, revision) {
  var lines = diffLines(file.patch);
  var draft = state.diffDraft && state.diffDraft.cardId === it.cardId && state.diffDraft.file === file.file ? state.diffDraft : null;
  var shown = {};
  for (var s = 0; s < lines.length; s++) if (lines[s].line) shown[lines[s].line] = true;
  function notesAt(line) {
    var html = "";
    for (var r = 0; r < it.comments.length; r++) {
      var cm = it.comments[r];
      if (cm.file !== file.file) continue;
      if (line ? cm.line === line : !cm.line || !shown[cm.line]) html += reviewNoteMarkup("Reviewer", (!line && cm.line ? "line " + cm.line + ": " : "") + cm.body);
    }
    for (var m = 0; m < mine.length; m++) {
      if (mine[m].revision !== revision || mine[m].file !== file.file || (mine[m].line || 0) !== line) continue;
      html += reviewNoteMarkup("You", mine[m].body, ' <button type="button" class="btn link sm" data-diff-note-remove="' + m + '">Remove</button>');
    }
    if (draft && (draft.line || 0) === line) {
      html += '<div class="rdiff-note draft"><textarea data-diff-draft="1" rows="2" maxlength="' + PANEL_VALUES.REVIEW_NOTE_LIMIT + '" aria-label="Comment on ' + esc(file.file) + (line ? " line " + line : "") + '">' + esc(draft.body || "") + "</textarea>" +
        '<button type="button" class="btn sm" data-diff-draft-add="1">Add comment</button><button type="button" class="btn ghost sm" data-diff-draft-cancel="1">Cancel</button></div>';
    }
    return html;
  }
  var html = '<div class="rdiff-lines">' + notesAt(0) +
    '<button type="button" class="btn link sm" data-diff-at="' + esc(file.file) + '" data-diff-line="0">Comment on the file</button>' +
    (lines.length ? "" : '<p class="dim">No text lines to show.</p>');
  for (var l = 0; l < lines.length; l++) {
    var ln = lines[l];
    html += '<div class="rdiff-l ' + ln.kind + '"><span class="rdiff-n">' + (ln.line || "") + "</span>" +
      (ln.line ? '<button type="button" class="rdiff-add" data-diff-at="' + esc(file.file) + '" data-diff-line="' + ln.line + '" aria-label="Comment on line ' + ln.line + '">+</button>' : "<span></span>") +
      "<code>" + esc(ln.text) + "</code></div>" + (ln.line ? notesAt(ln.line) : "");
  }
  return html + "</div>";
}
/** The diff under a review row: each changed file, the open ones with their lines and comments, then the send. */
export function reviewDiffMarkup(it) {
  var view = state.diffView;
  if (!view || view.cardId !== it.cardId) return "";
  if (view.loading) return '<div class="rdiff"><p class="dim">Reading the diff…</p></div>';
  if (view.error || !view.diff) return '<div class="rdiff"><p class="review-err">' + esc(view.error || "no answer") + "</p></div>";
  var diff = view.diff;
  var mine = (state.diffNotes && state.diffNotes[it.cardId]) || [];
  var stale = mine.some(function (note) { return note.revision !== diff.revision; });
  var html = diff.files.length ? "" : '<p class="dim">The branch changes no file yet.</p>';
  for (var f = 0; f < diff.files.length; f++) {
    var file = diff.files[f];
    var open = view.open[file.file] === true;
    html += '<div class="rdiff-file"><button type="button" class="rdiff-name" data-diff-file="' + esc(file.file) + '" aria-expanded="' + open + '">' + esc(file.file) +
      (file.cut ? ' <span class="dim">cut at ' + diff.fileMaxBytes + " bytes</span>" : "") + "</button>" + (open ? reviewDiffFileMarkup(it, file, mine, diff.revision) : "") + "</div>";
  }
  return '<div class="rdiff">' + html + '<div class="rdiff-foot">' +
    (diff.more ? '<span class="dim">' + diff.more + (diff.more === 1 ? " more file is" : " more files are") + " not shown.</span>" : "") +
    (diff.uncommitted ? '<span class="dim">The worktree holds work that is not committed yet; the next review commits it.</span>' : "") +
    (stale ? '<details><summary>Draft comments from the previous diff</summary>' + mine.filter(function (note) {
      return note.revision !== diff.revision;
    }).map(function (note) { return reviewNoteMarkup("You", note.file + (note.line ? ":" + note.line : "") + ": " + note.body); }).join("") +
      '<button type="button" class="btn ghost sm" data-diff-clear-stale="1">Remove previous drafts</button></details>' : "") +
    (mine.length ? '<button type="button" class="btn sm" data-diff-send="' + esc(it.cardId) + '"' + (state.diffSendBusy || stale ? " disabled" : "") + ">" + (state.diffSendBusy ? "Sending…" : "Send back with " + mine.length + (mine.length === 1 ? " comment" : " comments")) + "</button>" : "") +
    "</div></div>";
}
/** Opens a card's diff, read from the server each time, or closes the one that is open. */
function toggleReviewDiff(cardId) {
  state.diffDraft = null;
  if (state.diffView && state.diffView.cardId === cardId) {
    state.diffView = null;
    render();
    return;
  }
  var squad = squadQuery();
  var request = { cardId: cardId, loading: true, open: Object.create(null) };
  state.diffView = request;
  render();
  void fetch(location.pathname + "?diff=" + encodeURIComponent(cardId) + squad + "&token=" + encodeURIComponent(SNAPSHOT.readToken || ""), { credentials: "include" })
    .then(function (r) { return r.json().catch(function () { return { ok: false, errors: ["HTTP " + r.status] }; }); })
    .catch(function (e) { return { ok: false, errors: [String((e && e.message) || e)] }; })
    .then(function (body) {
      if (state.diffView !== request || squad !== squadQuery()) return;
      var open = Object.create(null);
      if (body && body.ok && body.diff.files.length) open[body.diff.files[0].file] = true;
      state.diffView = body && body.ok ? { cardId: cardId, diff: body.diff, open: open } : { cardId: cardId, error: (body && body.errors && body.errors[0]) || "no answer", open: open };
      render();
    });
}
/** Sends a card back to its member with the comments the operator left on its diff. */
async function sendDiffComments(cardId) {
  var notes = state.diffNotes[cardId] || [];
  var view = state.diffView;
  if (!notes.length || state.diffSendBusy || !view || view.cardId !== cardId || !view.diff) return;
  var revision = view.diff.revision;
  if (notes.some(function (note) { return note.revision !== revision; })) return;
  var request = Symbol();
  state.diffSendBusy = request;
  function stale() { return state.diffSendBusy !== request; }
  render();
  var body = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "card-return", args: { cardId: cardId, comments: notes, diffRevision: revision } }, "work", stale);
  if (stale()) return;
  state.diffSendBusy = false;
  if (body && body.ok) {
    delete state.diffNotes[cardId];
    if (state.diffView === view) {
      state.diffView = null;
      state.diffDraft = null;
    }
    if (body.started === false) setErrors(["It is back in To do but did not start: " + body.startError], "work");
    patchLiveCard(cardId, body.started === false ? "todo" : "running");
    toast("Sent back with " + notes.length + (notes.length === 1 ? " comment." : " comments."), "ok");
  }
  render();
  void poll();
}
/** Takes a click on a review row's diff; true when the click was one of its controls. */
export function reviewDiffClick(ev) {
  var toggle = ev.target.closest("[data-review-diff]");
  if (toggle) {
    toggleReviewDiff(toggle.getAttribute("data-review-diff"));
    return true;
  }
  var view = state.diffView;
  if (!view) return false;
  if (ev.target.closest("[data-diff-clear-stale]")) {
    state.diffNotes[view.cardId] = (state.diffNotes[view.cardId] || []).filter(function (note) { return note.revision === view.diff.revision; });
    render();
    return true;
  }
  var fileButton = ev.target.closest("[data-diff-file]");
  if (fileButton) {
    var name = fileButton.getAttribute("data-diff-file");
    view.open[name] = !view.open[name];
    render();
    return true;
  }
  var at = ev.target.closest("[data-diff-line]");
  if (at) {
    // A comment being typed moves with the operator to the line picked next.
    state.diffDraft = { cardId: view.cardId, file: at.getAttribute("data-diff-at"), line: Number(at.getAttribute("data-diff-line")) || undefined, body: state.diffDraft ? state.diffDraft.body : "" };
    render();
    var box = document.querySelector("[data-diff-draft]");
    if (box) box.focus();
    return true;
  }
  if (ev.target.closest("[data-diff-draft-cancel]")) {
    state.diffDraft = null;
    render();
    return true;
  }
  if (ev.target.closest("[data-diff-draft-add]")) {
    var draft = state.diffDraft;
    var text = draft ? String(draft.body || "").trim() : "";
    if (!text) return true;
    var note = { file: draft.file, body: text, revision: view.diff.revision };
    if (draft.line) note.line = draft.line;
    (state.diffNotes[draft.cardId] || (state.diffNotes[draft.cardId] = [])).push(note);
    state.diffDraft = null;
    render();
    return true;
  }
  var remove = ev.target.closest("[data-diff-note-remove]");
  if (remove) {
    (state.diffNotes[view.cardId] || []).splice(Number(remove.getAttribute("data-diff-note-remove")), 1);
    render();
    return true;
  }
  var send = ev.target.closest("[data-diff-send]");
  if (send) {
    void sendDiffComments(send.getAttribute("data-diff-send"));
    return true;
  }
  return false;
}
/** The caret of the comment being typed on a diff, when that box has the focus. */
export function reviewDraftCaret() {
  var el = document.activeElement;
  return el && el.matches && el.matches("[data-diff-draft]") ? [el.selectionStart, el.selectionEnd] : null;
}
/** Puts the focus and the caret back in the comment box after the view was rebuilt. */
export function reviewDraftRestore(caret) {
  var el = caret && document.querySelector("[data-diff-draft]");
  if (!el) return;
  el.focus();
  try { el.setSelectionRange(caret[0], caret[1]); } catch (e) { /* the box takes no caret */ }
}
