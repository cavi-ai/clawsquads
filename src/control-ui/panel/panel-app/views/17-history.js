import { SNAPSHOT, ago, esc, squadQuery, state } from "../core/01-squad-query.js";
import { setErrors } from "../forms/09-field-markup.js";
import { post, toast } from "../core/11-read-form.js";
import { confirmDanger } from "../core/11c-danger-confirm.js";
import { render } from "../drawers/12-first-drawer-control.js";
// ---------------------------------------------------------------------------------------------
// HISTORY: Squad settings' changes block. The page reads the kept revisions at ?history=1 and posts
// Undo, Restore and a version raise with the digest of the manifest it holds.
/** The three versions a version can be raised to; null when it is not three whole numbers. */
function nextVersions(version) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(String(version))) return null;
  var parts = String(version).split(".").map(BigInt);
  return { patch: parts[0] + "." + parts[1] + "." + (parts[2] + 1n), minor: parts[0] + "." + (parts[1] + 1n) + ".0", major: (parts[0] + 1n) + ".0.0" };
}
/** Render manifest revision diff lines with add/del/hunk styling, omitting noisy file headers. */
function historyDiffMarkup(lines) {
  var rows = "";
  var list = lines || [];
  for (var i = 0; i < list.length; i++) {
    var line = String(list[i]);
    if (line.indexOf("--- ") === 0 || line.indexOf("+++ ") === 0) continue;
    var cls = line.indexOf("@@") === 0 ? "hist-hunk" : line.charAt(0) === "+" ? "hist-add" : line.charAt(0) === "-" ? "hist-del" : "hist-ctx";
    rows += '<div class="hist-line ' + cls + '">' + esc(line) + "</div>";
  }
  if (!rows) rows = '<div class="hist-line hist-ctx dim">Nothing to compare: no earlier change is kept.</div>';
  return '<div class="hist-diff" role="region" aria-label="Revision changes">' + rows + "</div>";
}
/** Squad settings' changes block: the squad's version and what it can be raised to, the revisions kept for the manifest, what the open one changed, Restore, and Undo. */
export function historyMarkup(history, busy) {
  var head = '<p class="dim" style="margin:10px 0 4px">Changes to this squad</p>';
  var version = SNAPSHOT.manifest && SNAPSHOT.manifest.version;
  var next = version ? nextVersions(version) : null;
  if (next) {
    var raise = "";
    var parts = ["patch", "minor", "major"];
    for (var p = 0; p < parts.length; p++) {
      raise += ' <button type="button" class="btn link" data-history-bump="' + parts[p] + '"' + (busy ? " disabled" : "") + ">" + esc(next[parts[p]]) + "</button>";
    }
    head += '<div class="kv"><span>' + esc("Version " + version) + "</span><span>Raise to" + raise + "</span></div>";
  }
  if (!history || history.squad !== SNAPSHOT.squad.id) {
    return head + '<div><button type="button" class="btn ghost" data-history-load="1">Show changes</button></div>';
  }
  var list = history.rows || [];
  if (!list.length) return head + '<p class="dim">' + (history.busy ? "Reading the changes" : "No change is kept yet.") + "</p>";
  var rows = "";
  for (var i = 0; i < list.length; i++) {
    var row = list[i];
    var age = ago(Date.parse(row.at));
    var open = history.diffRev === row.rev;
    rows +=
      '<div class="kv"><span>' + esc("#" + row.rev + " · " + row.actor + " · " + (age === "now" || age === "—" ? age : age + " ago")) + "</span><span>" +
      esc(row.summary || "") +
      ' <button type="button" class="btn link" data-history-diff="' + esc(String(row.rev)) + '">' + (open ? "Hide" : "What changed") + "</button>" +
      (i > 0 ? ' <button type="button" class="btn danger sm" data-history-restore="' + esc(String(row.rev)) + '"' + (busy ? " disabled" : "") + ">Restore</button>" : "") +
      "</span></div>";
    if (open) {
      rows += historyDiffMarkup(history.diff);
    }
  }
  var undo = list.length > 1
    ? '<div><button type="button" class="btn danger" data-history-undo="1"' + (busy ? " disabled" : "") + ">Undo the last change</button></div>"
    : "";
  return head + rows + undo;
}
/** Reads the revisions kept for the open squad's manifest into state.history. */
function loadHistory() {
  var squadId = SNAPSHOT.squad.id;
  state.history = { squad: squadId, busy: true };
  render();
  void fetch(location.pathname + "?history=1" + squadQuery() + "&token=" + encodeURIComponent(SNAPSHOT.readToken || ""), { credentials: "include" })
    .then(function (r) { return r.ok ? r.json() : null; })
    .catch(function () { return null; })
    .then(function (body) {
      if (!state.history || state.history.squad !== squadId || SNAPSHOT.squad.id !== squadId) return;
      if (!body || !body.ok) {
        state.history = null;
        setErrors(["Could not read this squad's changes."], "drawer");
      } else {
        state.history = { squad: squadId, rows: (body.current ? [body.current] : []).concat(body.revisions || []) };
      }
      render();
    });
}
/** Shows what one revision changed, or hides it when it is the one shown. */
function toggleHistoryDiff(rev) {
  var history = state.history;
  if (!history) return;
  if (history.diffRev === rev) {
    history.diffRev = null;
    history.diff = null;
    render();
    return;
  }
  void fetch(location.pathname + "?history=1&rev=" + encodeURIComponent(String(rev)) + squadQuery() + "&token=" + encodeURIComponent(SNAPSHOT.readToken || ""), { credentials: "include" })
    .then(function (r) { return r.ok ? r.json() : null; })
    .catch(function () { return null; })
    .then(function (body) {
      if (state.history !== history) return;
      if (!body || !body.ok) setErrors(["Could not read that change."], "drawer");
      else {
        history.diffRev = rev;
        history.diff = body.diff || [];
      }
      render();
    });
}
/** Posts one change to the manifest with the digest of the manifest the page holds, then reads the changes again; the gateway refuses it when the squad changed after this page read it. */
function runHistoryWrite(action, args, done, baseDigest) {
  if (state.historyBusy) return Promise.resolve();
  var request = Symbol();
  state.historyBusy = request;
  function stale() { return state.historyBusy !== request; }
  render();
  args.baseDigest = baseDigest === undefined ? SNAPSHOT.manifestDigest : baseDigest;
  return post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: action, args: args }, "drawer", stale).then(function (result) {
    if (stale()) return;
    state.historyBusy = false;
    var ok = !!(result && result.ok);
    if (ok) {
      state.projectRows = null;
      state.openshellPresetsDraft = null;
    }
    render(ok);
    if (ok) toast(done(result), "ok");
    if (result && state.history && state.history.squad === SNAPSHOT.squad.id) loadHistory();
  });
}
/** Restores the manifest as it was before the last change. */
function runHistoryUndo(baseDigest) {
  return runHistoryWrite("manifest-undo", {}, function () { return "Undone: the squad is as it was before the last change."; }, baseDigest);
}
/** Makes a kept revision the squad's manifest again. */
function runHistoryRestore(rev, baseDigest) {
  return runHistoryWrite("manifest-restore", { rev: rev }, function () { return "Restored revision " + rev + ". Undo the last change takes it back."; }, baseDigest);
}
/** What the danger dialog asks before Undo or Restore replaces the squad's settings. */
function historyAsk(kind, rev) {
  if (kind === "undo") {
    return {
      title: "Undo the last change?",
      message: "The squad's settings go back to revision #" + rev + ". The undo is kept as a change of its own, so Restore can bring the undone settings back.",
      confirmLabel: "Undo change",
    };
  }
  return {
    title: "Restore revision #" + rev + "?",
    message: "The squad's settings become what they were at revision #" + rev + ". Undo the last change takes it back.",
    confirmLabel: "Restore #" + rev,
  };
}
/** Asks in the danger dialog before undoing the last change; only its red button undoes it. */
function askHistoryUndo() {
  var rows = state.history && state.history.rows;
  if (state.historyBusy || !rows || rows.length < 2) return Promise.resolve();
  var baseDigest = rows[0].digest || SNAPSHOT.manifestDigest || "";
  return confirmDanger(historyAsk("undo", rows[1].rev)).then(function (ok) {
    if (ok) return runHistoryUndo(baseDigest);
  });
}
/** Asks in the danger dialog before restoring a kept revision; only its red button restores it. */
function askHistoryRestore(rev) {
  if (state.historyBusy) return Promise.resolve();
  var baseDigest = state.history?.rows?.[0]?.digest || SNAPSHOT.manifestDigest || "";
  return confirmDanger(historyAsk("restore", rev)).then(function (ok) {
    if (ok) return runHistoryRestore(rev, baseDigest);
  });
}
/** Raises one part of the squad's version. */
function runHistoryBump(part) {
  return runHistoryWrite("manifest-bump", { part: part }, function (result) { return "The squad is now version " + result.to + "."; });
}
document.addEventListener("click", function (ev) {
  if (ev.target.closest("[data-history-load]")) {
    loadHistory();
    return;
  }
  var historyDiff = ev.target.closest("[data-history-diff]");
  if (historyDiff) {
    toggleHistoryDiff(Number(historyDiff.getAttribute("data-history-diff")));
    return;
  }
  if (ev.target.closest("[data-history-undo]")) {
    void askHistoryUndo();
    return;
  }
  var historyRestore = ev.target.closest("[data-history-restore]");
  if (historyRestore) {
    void askHistoryRestore(Number(historyRestore.getAttribute("data-history-restore")));
    return;
  }
  var historyBump = ev.target.closest("[data-history-bump]");
  if (historyBump) void runHistoryBump(historyBump.getAttribute("data-history-bump"));
});
