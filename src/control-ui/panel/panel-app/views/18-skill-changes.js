import { SNAPSHOT, ago, esc, squadQuery, state } from "../core/01-squad-query.js";
import { displayNameOf } from "../journey/03-card-retry-button.js";
import { clearErrors, errorsMarkup } from "../forms/09-field-markup.js";
import { post, progressMarkup, toast } from "../core/11-read-form.js";
import { confirmDanger } from "../core/11c-danger-confirm.js";
import { poll, render } from "../drawers/12-first-drawer-control.js";
// ---------------------------------------------------------------------------------------------
// SKILL CHANGES: the SQUAD view's block. One row per member and skill from the snapshot. An open
// row reads what the host's Skill workshop recorded for that skill at ?skillChanges=1, shows the
// lines of one change with &change=<id>, and offers Undo on the newest change only, behind the danger dialog.
/** One entry per member and skill, in the order of each one's newest change. */
export function skillChangeGroups() {
  var changes = SNAPSHOT.skillChanges || [];
  var groups = [];
  var seen = Object.create(null);
  for (var i = 0; i < changes.length; i++) {
    var c = changes[i];
    var key = c.member + "/" + c.skillName;
    var group = seen[key];
    if (!group) {
      group = seen[key] = { key: key, member: c.member, skill: c.skillName, count: 0, latest: c };
      groups.push(group);
    }
    group.count += 1;
  }
  return groups;
}
/** The word a table holds for a key of its own; "" for any other key. */
function ownWord(words, key) {
  return Object.prototype.hasOwnProperty.call(words, key) ? words[key] : "";
}
/** An age as the block says it: "now", "56 d ago". */
function skillAgo(ms) {
  var age = ago(ms);
  return age === "now" || age === "—" ? age : age + " ago";
}
/** What the tab's own record calls a change, in the row's words. */
function skillActionWord(action) {
  return ownWord({ created: "created", updated: "changed", removed: "removed" }, action) || String(action || "changed");
}
/** What the host's record calls a change. */
function skillFeedWords(action) {
  var words = { create: "Created the skill", patch: "Changed its instructions", write_file: "Wrote a support file", remove_file: "Removed a support file", archive: "Archived the skill", restore: "Restored an earlier copy" };
  return ownWord(words, action) || String(action || "Changed the skill");
}
/** Who made a change: the member itself, or the host's reviewer, cleanup or operator. */
function skillActorWords(actor, member) {
  if (!actor || actor === "agent") return displayNameOf(member);
  return ownWord({ review: "a learning review", curator: "skill cleanup", user: "the operator" }, actor) || String(actor);
}
/** How a skill reached the member when Skill workshop did not make it. */
function skillSourceWords(source) {
  return ownWord({ clawhub: "installed from ClawHub", "source-install": "installed from source", upload: "uploaded", plugin: "shipped by a plugin" }, source);
}
/** True when undoing the change archives the skill: nothing older exists to go back to. */
function skillUndoArchives(change) {
  return change.undo === "archive";
}
/** A change's lines, each marked as added, removed or a position. */
function skillDiffMarkup(lines) {
  var out = "";
  for (var i = 0; i < lines.length; i++) {
    var line = String(lines[i]);
    var head = line.indexOf("@@") === 0 || line.indexOf("--- ") === 0 || line.indexOf("+++ ") === 0;
    var cls = head ? "hunk" : line.charAt(0) === "+" ? "add" : line.charAt(0) === "-" ? "del" : "";
    out += (cls ? '<span class="' + cls + '">' : "<span>") + esc(line) + "</span>\n";
  }
  return out;
}
/** What the danger dialog asks before an undo: back to the saved copy, or archived when nothing older exists. */
function skillUndoAsk(member, skill, change) {
  var archives = skillUndoArchives(change);
  return {
    title: "Undo this change to " + skill + "?",
    message: archives
      ? "Undo archives " + skill + ": " + displayNameOf(member) + " stops using it. Skill workshop on the host can restore it."
      : "Undo puts " + skill + " back to the copy saved before this change. The host saves the current text first, so Skill workshop can bring it back.",
    confirmLabel: archives ? "Archive " + skill : "Undo change",
  };
}
/** One change of the open skill: what it did, who made it and when, why, its lines, and the red Undo on the newest. */
function skillChangeMarkup(group, detail, change, newest) {
  var shown = detail.diffChange === change.id;
  var when = new Date(change.at).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  var acts = '<button type="button" class="btn link" data-skill-diff="' + esc(change.id) + '" aria-expanded="' + (shown ? "true" : "false") + '">' + (shown ? "Hide the lines" : "What changed") + "</button>";
  var undo = "";
  if (newest && change.undo) {
    var busy = !!state.skillUndoBusy;
    acts += '<button type="button" class="btn danger" data-skill-undo="' + esc(change.id) + '"' + (busy ? " disabled" : "") + ">" + (busy ? "Undoing…" : "Undo this change") + "</button>";
    if (busy) undo = progressMarkup("skillundo", "Restoring the skill", true);
  }
  var lines = "";
  if (shown && detail.diffBusy) lines = progressMarkup("skilldiff", "Reading the lines", true);
  else if (shown && detail.diff && detail.diff.length) lines = '<pre class="sc-diff">' + skillDiffMarkup(detail.diff) + "</pre>";
  else if (shown) lines = '<p class="sc-why dim">' + esc(detail.diffNote || "No line of SKILL.md changed.") + "</p>";
  return (
    '<div class="sc-change"><div class="sc-change-head"><b>' + esc(skillFeedWords(change.action)) + '</b><span class="dim">' +
    esc("by " + skillActorWords(change.actor, group.member) + " · " + when + " · " + skillAgo(change.at)) + "</span></div>" +
    (change.summary ? '<p class="sc-why">' + esc(change.summary) + "</p>" : "") +
    '<div class="sc-acts">' + acts + "</div>" + undo + (newest ? errorsMarkup("skills") : "") + lines + "</div>"
  );
}
/** What shows under an open row: the wait, a failed read with a way to read again, or the skill's changes. A refused undo is said here, beside the change it was for. */
function skillDetailMarkup(group) {
  var detail = state.skillDetail && state.skillDetail.key === group.key ? state.skillDetail : null;
  var open = '<div class="sc-detail" role="region" aria-label="' + esc("Changes to " + group.skill) + '">';
  if (!detail || detail.busy) return open + progressMarkup("skilldetail", "Reading the changes", true) + errorsMarkup("skills") + "</div>";
  if (detail.failed) {
    return open + '<p class="sc-why">' + esc(detail.failed) + '</p><div class="sc-acts"><button type="button" class="btn ghost" data-skill-reload="' + esc(group.key) + '">Read again</button></div>' + errorsMarkup("skills") + "</div>";
  }
  var changes = detail.changes || [];
  if (!changes.length) {
    var from = skillSourceWords(group.latest.source);
    return open + '<p class="sc-why">' + esc("Skill workshop on the host lists no change to " + group.skill + ", so there is nothing to show or undo here." + (from ? " The skill was " + from + "." : "")) + "</p>" + errorsMarkup("skills") + "</div>";
  }
  var rows = "";
  for (var i = 0; i < changes.length; i++) rows += skillChangeMarkup(group, detail, changes[i], i === 0);
  return open + rows + "</div>";
}
/** The block: one row per skill a member's work changed. Renders nothing for a squad with no skill change. */
export function renderSkillChangesStrip() {
  var groups = skillChangeGroups();
  if (!groups.length) return "";
  var rows = "";
  for (var i = 0; i < groups.length; i++) {
    var g = groups[i];
    var open = state.skillOpen === g.key;
    rows +=
      '<div class="sc-item' + (open ? " open" : "") + '"><button type="button" class="sc-row" data-skill-open="' + esc(g.key) + '" aria-expanded="' + (open ? "true" : "false") + '">' +
      '<span class="sc-skill">' + esc(g.skill) + '</span><span class="sc-member">' + esc(displayNameOf(g.member)) + "</span>" +
      '<span class="sc-count dim">' + g.count + (g.count === 1 ? " change" : " changes") + "</span>" +
      '<span class="sc-when dim">' + esc("last " + skillActionWord(g.latest.action) + " " + skillAgo(Date.parse(g.latest.updatedAt))) + "</span>" +
      '<span class="sc-caret" aria-hidden="true"></span></button>' +
      (open ? skillDetailMarkup(g) : "") + "</div>";
  }
  return (
    '<section class="panel skill-changes"><h2>Skill changes</h2><p class="dim sc-lead">Open a skill to see what changed and why, and to undo its last change.</p>' +
    rows + (state.skillOpen ? "" : errorsMarkup("skills")) + "</section>"
  );
}
/** Where the host's record of one skill is read; with a change id, that change's lines. */
function skillChangeUrl(key, change) {
  var cut = key.indexOf("/");
  return (
    location.pathname + "?skillChanges=1&member=" + encodeURIComponent(key.slice(0, cut)) + "&skill=" + encodeURIComponent(key.slice(cut + 1)) +
    (change ? "&change=" + encodeURIComponent(change) : "") + squadQuery() + "&token=" + encodeURIComponent(SNAPSHOT.readToken || "")
  );
}
/** Puts the keyboard back on one of the block's controls after the block was rebuilt, when nothing else holds it. */
function focusSkillControl(attr, value, root) {
  var active = document.activeElement;
  if (active && active !== document.body) return;
  var controls = (root || document).querySelectorAll(".skill-changes [" + attr + "]");
  for (var i = 0; i < controls.length; i++) {
    if (controls[i].getAttribute(attr) === value && !controls[i].disabled) {
      controls[i].focus({ preventScroll: true });
      return;
    }
  }
}
/** What a rebuild of the Squad view must not lose in the block: the control that has the keyboard, and how far the shown lines are scrolled. */
export function skillBlockKept(root) {
  var kept = { attr: "", value: "", lines: null, scroll: 0 };
  var active = document.activeElement;
  var attrs = ["data-skill-open", "data-skill-reload", "data-skill-diff", "data-skill-undo"];
  if (active && active.closest && active.closest(".skill-changes")) {
    for (var i = 0; i < attrs.length; i++) {
      if (active.hasAttribute(attrs[i])) {
        kept.attr = attrs[i];
        kept.value = active.getAttribute(attrs[i]);
        break;
      }
    }
  }
  var lines = (root || document).querySelector(".skill-changes .sc-diff");
  if (lines && state.skillDetail) {
    kept.lines = state.skillDetail.diffChange || null;
    kept.scroll = lines.scrollTop;
  }
  return kept;
}
/** Gives the rebuilt block back what skillBlockKept read from the one before it. */
export function restoreSkillBlock(kept, root) {
  var lines = (root || document).querySelector(".skill-changes .sc-diff");
  if (lines && kept.scroll && state.skillDetail && state.skillDetail.diffChange === kept.lines) lines.scrollTop = kept.scroll;
  if (kept.attr) focusSkillControl(kept.attr, kept.value, root);
}
/** Reads the changes the host recorded for the open skill into state.skillDetail. */
function loadSkillChanges(key) {
  var detail = { key: key, busy: true };
  state.skillDetail = detail;
  render();
  focusSkillControl("data-skill-open", key);
  return fetch(skillChangeUrl(key, null), { credentials: "include" })
    .then(function (r) { return r.json(); })
    .catch(function () { return null; })
    .then(function (body) {
      if (state.skillDetail !== detail) return;
      detail.busy = false;
      if (!body || !body.ok) detail.failed = (body && body.errors && body.errors[0]) || "Could not read this skill's changes.";
      else detail.changes = body.changes || [];
      render();
      focusSkillControl("data-skill-open", key);
    });
}
/** Opens a skill's row and reads its changes, or closes the row when it is the open one. */
function openSkillChanges(key) {
  clearErrors();
  if (state.skillOpen === key) {
    state.skillOpen = null;
    state.skillDetail = null;
    render();
    focusSkillControl("data-skill-open", key);
    return Promise.resolve();
  }
  state.skillOpen = key;
  return loadSkillChanges(key);
}
/** Shows the lines one change changed, or hides them when they are the ones shown. */
function toggleSkillDiff(changeId) {
  var detail = state.skillDetail;
  if (!detail || !detail.changes) return Promise.resolve();
  detail.diff = null;
  detail.diffNote = null;
  if (detail.diffChange === changeId) {
    detail.diffChange = null;
    detail.diffBusy = false;
    render();
    focusSkillControl("data-skill-diff", changeId);
    return Promise.resolve();
  }
  detail.diffChange = changeId;
  detail.diffBusy = true;
  render();
  focusSkillControl("data-skill-diff", changeId);
  return fetch(skillChangeUrl(detail.key, changeId), { credentials: "include" })
    .then(function (r) { return r.json(); })
    .catch(function () { return null; })
    .then(function (body) {
      if (state.skillDetail !== detail || detail.diffChange !== changeId) return;
      detail.diffBusy = false;
      if (!body || !body.ok) detail.diffNote = (body && body.errors && body.errors[0]) || "Could not read that change.";
      else {
        detail.diff = body.diff || [];
        detail.diffNote = body.note || null;
      }
      render();
      focusSkillControl("data-skill-diff", changeId);
    });
}
/** Asks in the danger dialog before undoing the open skill's newest change; only its red button undoes it. */
function beginSkillUndo(id) {
  var detail = state.skillDetail;
  var newest = detail && detail.changes ? detail.changes[0] : null;
  if (state.skillUndoBusy || !newest || !newest.undo || newest.id !== id) return Promise.resolve();
  clearErrors();
  var cut = detail.key.indexOf("/");
  return confirmDanger(skillUndoAsk(detail.key.slice(0, cut), detail.key.slice(cut + 1), newest)).then(function (ok) {
    if (ok) return confirmSkillUndo(id);
  });
}
/** Posts the undo of the open skill's newest change, naming that change so a newer one is never undone in its place, then reads the skill's changes again. */
async function confirmSkillUndo(id) {
  var detail = state.skillDetail;
  var newest = detail && detail.changes ? detail.changes[0] : null;
  if (state.skillUndoBusy || !newest || !newest.undo || newest.id !== id) return;
  var cut = detail.key.indexOf("/");
  var skill = detail.key.slice(cut + 1);
  state.skillUndoBusy = true;
  render();
  var body = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "workshop-undo", args: { skill: skill, member: detail.key.slice(0, cut), change: newest.id, confirm: true } }, "skills");
  state.skillUndoBusy = false;
  var ok = !!(body && body.ok);
  if (ok) toast(skillUndoArchives(newest) ? "Undone: " + skill + " is archived." : "Undone: " + skill + " is as it was before its last change.", "ok");
  if (state.skillDetail === detail) await loadSkillChanges(detail.key);
  else render();
  if (ok) void poll();
}
document.addEventListener("click", function (ev) {
  var row = ev.target.closest("[data-skill-open]");
  if (row) {
    void openSkillChanges(row.getAttribute("data-skill-open"));
    return;
  }
  var reload = ev.target.closest("[data-skill-reload]");
  if (reload) {
    void loadSkillChanges(reload.getAttribute("data-skill-reload"));
    return;
  }
  var lines = ev.target.closest("[data-skill-diff]");
  if (lines) {
    void toggleSkillDiff(lines.getAttribute("data-skill-diff"));
    return;
  }
  var undo = ev.target.closest("[data-skill-undo]");
  if (undo) void beginSkillUndo(undo.getAttribute("data-skill-undo"));
});
