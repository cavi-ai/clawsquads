import { SNAPSHOT, esc, state } from "../../panel/panel-app/core/01-squad-query.js";
import { displayNameOf } from "../../panel/panel-app/core/03-card-actions.js";
import { degradedNote } from "../../panel/panel-app/squad/04b-empty-catalog.js";
import { errorsMarkup } from "../../panel/panel-app/forms/09-field-markup.js";
import { post, progressMarkup } from "../../panel/panel-app/core/11-read-form.js";
import { poll, render } from "../../panel/panel-app/drawers/12-first-drawer-control.js";
import { libraryItems, librarySharedFiles } from "./camera-and-data.js";
import { renderMarkdown } from "./markdown.js";
import { libraryReloadNow, openLibraryItem } from "./reader-and-render.js";
import { agoIso } from "./events-and-boot.js";
import { inferenceMarkupFor } from "../../inference/inference-app/inference.js";
export function librarySelectedItem(items) {
  if (!state.librarySel) return null;
  for (var i = 0; i < items.length; i++) if (items[i].key === state.librarySel) return items[i];
  // The clip can be opened before the refreshed snapshot arrives or after it ages out of the list.
  var saved = state.libClip && state.libClip.result;
  if (saved && saved.fileKey === state.librarySel && saved.relPath) {
    return { key: saved.fileKey, kind: "clip", title: saved.relPath, owner: "shared", ref: saved.relPath };
  }
  return null;
}
/** The meta bar of a clip note: where it came from (as text, never a link), when it was clipped and
 * its tags. A note the squad's clip writer did not save also gets the button that sends it to the
 * squad's clips, with how the last send went. */
function libraryClipBar(clip, send) {
  if (!clip) return "";
  var bar = '<code class="lib-source-url">' + esc(clip.source) + '</code><button type="button" class="btn ghost sm" data-copy="' + esc(clip.source) + '">Copy source URL</button>';
  if (clip.created) bar += '<span class="chip">Clipped ' + esc(String(clip.created).slice(0, 10)) + "</span>";
  var tags = clip.tags || [];
  for (var ti = 0; ti < tags.length; ti++) bar += '<span class="chip lo">' + esc(tags[ti]) + "</span>";
  if (!clip.saved && send) {
    bar += '<button type="button" class="btn sm" data-clip-send="1"' + (send.busy ? " disabled" : "") + ">" + (send.sending ? "Sending…" : "Send to " + esc(send.to)) + "</button>";
    if (send.error) bar += '<span class="warn" role="alert">' + esc(send.error) + "</span>";
    if (send.result) {
      bar += '<span class="dim" role="status">' + (send.result.existing ? "Already a squad clip" : "Saved as a squad clip") +
        (send.result.card ? ", assigned to " + esc(displayNameOf(send.result.card.member)) : "") + "</span>";
    }
  }
  return '<div class="lib-meta-bar">' + bar + "</div>";
}
/** The reader pane for the selected row: a page's rendered body (or its loading/error line), a
 * fact's full text and details, a clip or Markdown file rendered under its clip meta bar, or plain
 * text for other shared files. Every string goes through esc(). */
export function libraryReaderMarkup(item, snapshot, doc, send) {
  if (!item) return '<div class="dim lib-empty">Pick a page, fact, or file on the left to read it.</div>';
  var scopeLabel = item.owner === "squad" || item.owner === "shared" ? "Shared context" : displayNameOf(item.owner);
  var relPath = typeof item.ref === "string" ? item.ref : "";
  var crumb = '<div class="lib-breadcrumb dim">' + esc(scopeLabel) + " › " + esc(item.kind) + (relPath ? " › <code>" + esc(relPath) + "</code>" : "") +
    (relPath ? ' <button type="button" class="btn ghost sm" data-copy="' + esc(relPath) + '">Copy path</button>' : "") + "</div>";
  var meta = esc(item.kind) + " · " + esc(item.owner) + (item.updatedAt ? " · " + esc(agoIso(item.updatedAt)) : "");
  var html = '<div class="lib-reader-head">' + crumb + '<h3>' + esc(item.kind === "fact" ? "Fact" : item.title) + '</h3><div class="dim">' + meta + "</div></div>";
  if (item.kind === "fact") {
    var fact = item.ref;
    html += '<div class="lib-doc"><p>' + esc(fact.text) + "</p>";
    if (fact.tags && fact.tags.length) {
      html += '<div class="lib-meta-bar">' + fact.tags.map(function (t) { return '<button type="button" class="lib-tag-pill" data-lib-tag="' + esc(t) + '">#' + esc(t) + "</button>"; }).join("") + "</div>";
    }
    if (fact.source) html += '<p class="dim">Source: ' + esc(fact.source) + "</p>";
    if (fact.createdAt) html += '<p class="dim">Created ' + esc(agoIso(fact.createdAt)) + "</p>";
    if (fact.id) {
      html += '<div class="lib-meta-bar"><button type="button" class="btn ghost sm" data-lib-forget="' + esc(fact.id) + '">Forget fact</button></div>';
    }
    return html + "</div>";
  }
  if (!doc || doc.key !== item.key || doc.loading) return html + '<div class="dim">Opening…</div>';
  if (doc.error) return html + '<div class="warn">Could not open: ' + esc(doc.error) + "</div>";
  if (item.kind === "file" || item.kind === "clip") {
    var isMd = typeof item.ref === "string" && item.ref.slice(-3).toLowerCase() === ".md";
    if (!isMd) return html + '<pre class="lib-code">' + esc(doc.body) + "</pre>";
    return html + libraryClipBar(doc.clip, send) + '<div class="lib-doc">' + renderMarkdown(doc.body) + "</div>";
  }
  var backlinks = (snapshot && snapshot.backlinks && snapshot.backlinks[item.ref]) || [];
  var backHtml = backlinks.length
    ? '<section class="lib-backlinks"><h4>Referenced by (' + backlinks.length + ')</h4><div class="lib-tag-row">' +
      backlinks.map(function (target) {
        return '<button type="button" class="lib-textbtn" data-lib-open="' + esc(target) + '">' + esc(target) + "</button>";
      }).join("") +
      "</div></section>"
    : "";
  return html + libraryClipBar(doc.clip, send) + '<div class="lib-doc">' + renderMarkdown(doc.body) + "</div>" + backHtml;
}
/** One list row: a real button, so Tab/Enter/Space work and arrows move between rows. */
export function libraryRowMarkup(item, selectedKey) {
  var sel = item.key === selectedKey;
  return (
    '<button type="button" class="lib-row' + (item.raw ? " raw" : "") + (sel ? " sel" : "") + '" data-lib-item="' + esc(item.key) + '" data-kind="' + esc(item.kind) + '"' + (sel ? ' aria-current="true"' : "") + ">" +
    '<span class="lib-kind">' + esc(item.kind === "page" ? item.sub || "page" : item.kind) + "</span>" +
    '<span class="lib-title">' + esc(String(item.title).slice(0, 140)) + "</span>" +
    (item.updatedAt ? '<span class="dim lib-age">' + esc(agoIso(item.updatedAt)) + "</span>" : "") +
    "</button>"
  );
}

/** The LIBRARY setup flow's own state: which choice is open, the plan the host answered, and the run. */
export function libSetupState() {
  if (!state.libSetup) state.libSetup = { choice: null, inConnections: false, mode: null, switchMemory: false, plan: null, planning: false, busy: false, done: false, errors: null };
  return state.libSetup;
}
/** True when the snapshot already holds saved facts, non-hidden shared files/clips, or wiki pages. */
function libraryHasSavedItems(snapshot) {
  if (!snapshot) return false;
  var scopes = snapshot.memory && Array.isArray(snapshot.memory.scopes) ? snapshot.memory.scopes : [];
  for (var i = 0; i < scopes.length; i++) {
    if (scopes[i] && Array.isArray(scopes[i].facts) && scopes[i].facts.length > 0) return true;
  }
  if (librarySharedFiles(snapshot).length) return true;
  return !!(snapshot.wiki && snapshot.wiki.ok && snapshot.wiki.data && Array.isArray(snapshot.wiki.data.pages) && snapshot.wiki.data.pages.length > 0);
}
/** True while the squad has no library home and no saved items yet: Knowledge is off and no wiki folder exists. */
function libSetupApplies(snapshot) {
  var u = state.libSetup;
  if ((u && (u.done || u.inConnections)) || libraryHasSavedItems(snapshot)) return false;
  // A poll can see Knowledge enabled while the operator still has a preview or an unfinished setup.
  if (u && u.choice === "knowledge" && u.mode) return true;
  var k = state.live && state.live.knowledge;
  var lib = state.inference && state.inference.library;
  return !!(k && !k.error && k.enabled === false && lib && lib.exists === false);
}
function libSetupNeedsCompletion(u) {
  var k = state.live && state.live.knowledge;
  return !!(k && !k.error && k.enabled && u.choice === "knowledge" && u.plan && (u.busy || u.errors));
}
function libSetupCompletionInHeader(u, snapshot) {
  return !u.inConnections && libSetupNeedsCompletion(u) && !libraryHasSavedItems(snapshot);
}
export function libraryConnectionsChoice(snapshot) {
  var u = state.libSetup;
  if (!u || (snapshot && snapshot.memoryAdapter === "obsidian-vault") || libSetupApplies(snapshot) || libSetupCompletionInHeader(u, snapshot)) return null;
  return u.choice;
}
export function libraryConnectionsExpanded(snapshot) {
  return !!state.libraryConnectionsOpen || !!(libraryConnectionsChoice(snapshot) && !state.libSetup.inConnections);
}
/** One planned config change in plain words. */
function libSetupChangeText(change) {
  var path = String(change.path || "");
  var after = change.after;
  if (/knowledge\.enabled$/.test(path)) return "Turn Knowledge on.";
  if (/slots\.memory$/.test(path)) {
    if (change.before && change.before !== "none") return "Replace " + change.before + " with Knowledge.";
    return "Use Knowledge for all agents on this host.";
  }
  var storeAt = path.indexOf("stores.");
  if (storeAt !== -1) {
    var n = after && after.agents ? after.agents.length : 0;
    return "Create the library " + (after && after.label ? "“" + after.label + "”" : "") + " for " + n + (n === 1 ? " standing agent." : " standing agents.");
  }
  return "Change " + path + ".";
}
function libSetupRefusalText(refusal) {
  var text = typeof refusal === "string" ? refusal : String((refusal && refusal.message) || refusal);
  var held = /memory slot is ([^;]+);/.exec(text);
  if (!held) return text;
  return held[1].trim().toLowerCase() === "none" ? "This host has no memory provider." : "This host currently uses " + held[1] + " for memory.";
}
function libSetupNeedsMemory(plan) {
  for (var i = 0; plan && i < plan.refusals.length; i++) {
    if (/memory slot/.test(typeof plan.refusals[i] === "string" ? plan.refusals[i] : String(plan.refusals[i] && plan.refusals[i].message))) return true;
  }
  return false;
}
function libSetupPlanMarkup(u) {
  if (u.planning) return progressMarkup("libplan", "Checking what would change", true);
  if (!u.plan) return u.errors ? libSetupSubmitMarkup(u) : "";
  var html = "";
  var needsMemory = libSetupNeedsMemory(u.plan);
  if (u.plan.changes.length) {
    html += '<p class="lbl">This will</p><ul class="plan">';
    for (var i = 0; i < u.plan.changes.length; i++) html += "<li>" + esc(libSetupChangeText(u.plan.changes[i])) + "</li>";
    html += "</ul>";
  } else if (!u.plan.refusals.length) {
    html += '<p class="dim">Nothing needs to change.</p>';
  }
  if (u.plan.refusals.length) {
    html += '<ul class="plan warn">';
    for (var r = 0; r < u.plan.refusals.length; r++) html += "<li>" + esc(libSetupRefusalText(u.plan.refusals[r])) + "</li>";
    html += "</ul>";
  }
  if (needsMemory || u.switchMemory) {
    html += '<label class="chk"><input type="checkbox" data-libsetup-switch="1"' + (u.switchMemory ? " checked" : "") + (u.busy ? " disabled" : "") + "> Switch memory to Knowledge for all agents on this host</label>";
  }
  return html + libSetupSubmitMarkup(u);
}
function libSetupSubmitMarkup(u) {
  var blocked = u.busy || u.planning || (u.plan && u.plan.refusals.length > 0);
  var label = u.busy ? "Setting up…" : !u.plan ? "Review changes" : u.errors ? "Retry setup" : "Set up";
  return '<div class="row"><button type="button" class="btn" data-libsetup-run="1"' + (blocked ? " disabled" : "") + ">" + label + "</button></div>" +
    progressMarkup("libsetup", "Setting up the library", u.busy);
}
/** The Knowledge sharing options + plan + submit markup, shared by the empty-state panel and Connections. */
export function libSetupKnowledgeMarkup(u) {
  // Once the switch takes effect, the remaining work is to deliver the guide and cards.
  if (libSetupNeedsCompletion(u)) return errorsMarkup("libsetup", u.errors) + libSetupSubmitMarkup(u);
  return (
    '<fieldset class="libq"' + (u.busy || u.planning ? " disabled" : "") + '><legend>How should the library be shared?</legend>' +
    '<label class="chk"><input type="radio" name="libmode" data-libsetup-mode="team"' + (u.mode === "team" ? " checked" : "") + "> One shared library for standing agents</label>" +
    '<label class="chk"><input type="radio" name="libmode" data-libsetup-mode="own"' + (u.mode === "own" ? " checked" : "") + "> One library per standing agent</label>" +
    '<p class="dim" style="margin:6px 0 0">Applies to standing agents (coordinator and specialists) only — ephemeral profiles do not get Knowledge stores.</p></fieldset>' +
    libSetupPlanMarkup(u) + errorsMarkup("libsetup", u.errors)
  );
}
/** The "Give the squad a library" panel: squad-scoped setup first, host-wide services explicitly labeled. */
function libSetupPanelMarkup() {
  var u = libSetupState();
  var dis = u.busy || u.planning ? " disabled" : "";
  var html =
    '<section class="panel libsetup"><h2>Give the squad a library</h2>' +
    "<p>Choose storage scoped only to this squad, or open Connections → Advanced to configure host-wide OpenClaw services.</p>" +
    '<div class="row">' +
    '<button type="button" class="btn" data-goto="/node=squad">Configure squad memory</button>' +
    '<button type="button" class="btn ghost" data-libsetup-choice="knowledge" aria-pressed="' + (u.choice === "knowledge") + '"' + dis + ">Set up host Knowledge</button>" +
    '<button type="button" class="btn ghost" data-libsetup-choice="wiki" aria-pressed="' + (u.choice === "wiki") + '"' + dis + ">Use host wiki folder</button></div>";
  if (u.choice === "knowledge") html += libSetupKnowledgeMarkup(u);
  else if (u.choice === "wiki") html += inferenceMarkupFor("library");
  return html + "</section>";
}
function libClipState() {
  if (!state.libClip) {
    state.libClip = { url: "", title: "", tags: "", markdown: "", ingest: true, busy: false, result: null, error: "" };
  }
  return state.libClip;
}
function clipTargetMemberName() {
  var members = (SNAPSHOT && SNAPSHOT.members) || [];
  var pick = null;
  for (var i = 0; i < members.length; i++) {
    if (String(members[i].role || "").toLowerCase() === "librarian") { pick = members[i]; break; }
  }
  if (!pick && SNAPSHOT && SNAPSHOT.manifest && SNAPSHOT.manifest.coordinator) {
    pick = SNAPSHOT.manifest.coordinator;
  }
  if (!pick) return "the coordinator";
  return typeof displayNameOf === "function" ? displayNameOf(pick.id) : pick.id;
}
/** On-demand ClawClip & quick clip drawer rendered only when toggled from the status bar. */
export function libClipDrawerMarkup() {
  if (!state.libClipOpen) return "";
  var c = libClipState();
  var origin = typeof location !== "undefined" && location.origin && location.origin !== "null" ? location.origin : "http://127.0.0.1:18789";
  var squadId = (SNAPSHOT && SNAPSHOT.squad && SNAPSHOT.squad.id) || "";
  var targetName = clipTargetMemberName();
  var extDir = (state.library && state.library.clipExtensionDir) || "";
  var dis = c.busy ? " disabled" : "";
  var resultHtml = "";
  if (c.error) {
    resultHtml += '<p class="warn libclip-msg" role="alert">' + esc(c.error) + "</p>";
  }
  if (c.result) {
    var r = c.result;
    var cardNote = r.card
      ? "Assigned to " + esc(displayNameOf(r.card.member)) + " (" + esc(r.card.id) + ")."
      : r.cardReason
        ? "Saved without a card: " + esc(r.cardReason)
        : r.existing
          ? "Already clipped — kept existing file."
          : "Saved without an ingest card.";
    resultHtml +=
      '<div class="libclip-result" role="status">' +
      '<div><strong>' + (r.existing ? "Clip already saved" : "Clip saved") + "</strong> · <code>" + esc(r.relPath || r.path || "") + "</code></div>" +
      '<div class="dim">' + cardNote + "</div>" +
      (r.fileKey ? '<div class="row"><button type="button" class="btn ghost sm" data-clip-open="' + esc(r.fileKey) + '">Open in reader</button></div>' : "") +
      "</div>";
  }
  return (
    '<section class="lib-clip-panel libclip" aria-label="ClawClip and quick clip">' +
    '<div class="lib-conn-head"><b>ClawClip &amp; quick clip</b>' +
    '<button type="button" class="btn ghost sm" data-lib-clip-toggle="1">Close</button></div>' +
    '<div class="libclip-grid">' +
    '<div class="libclip-setup">' +
    '<h4>Browser extension setup</h4>' +
    '<p class="dim">Load ' + (extDir ? "the extension folder" : "<code>clawclip/</code>") + ' unpacked in <code>chrome://extensions</code>, then paste these gateway details.</p>' +
    '<div class="libclip-kv">' +
    (extDir ? '<span>Extension folder</span><code title="' + esc(extDir) + '">' + esc(extDir) + '</code><button type="button" class="btn ghost sm" data-copy="' + esc(extDir) + '">Copy</button>' : "") +
    '<span>Gateway URL</span><code>' + esc(origin) + '</code><button type="button" class="btn ghost sm" data-copy="' + esc(origin) + '">Copy</button>' +
    '<span>Clip endpoint</span><code>/plugins/clawsquads/clip</code><button type="button" class="btn ghost sm" data-copy="/plugins/clawsquads/clip">Copy</button>' +
    '<span>Squad ID</span><code>' + esc(squadId) + '</code><button type="button" class="btn ghost sm" data-copy="' + esc(squadId) + '">Copy</button>' +
    '<span>Ingest target</span><span>' + esc(targetName) + "</span><span></span>" +
    "</div></div>" +
    '<div class="libclip-form">' +
    '<h4>Quick clip / test clip</h4>' +
    '<label>Source URL<input type="url" data-clip-field="url" value="' + esc(c.url) + '" placeholder="https://example.com/article"' + dis + "></label>" +
    '<label>Title<input type="text" data-clip-field="title" value="' + esc(c.title) + '" placeholder="Article title"' + dis + "></label>" +
    '<label>Tags (comma-separated)<input type="text" data-clip-field="tags" value="' + esc(c.tags) + '" placeholder="research, audio"' + dis + "></label>" +
    '<label>Markdown body<textarea data-clip-field="markdown" rows="4" placeholder="# Key takeaway\n\nPaste notes or markdown to clip..."' + dis + ">" + esc(c.markdown) + "</textarea></label>" +
    '<label class="chk"><input type="checkbox" data-clip-field="ingest"' + (c.ingest ? " checked" : "") + dis + "> Assign ingest card to " + esc(targetName) + "</label>" +
    '<div class="row">' +
    '<button type="button" class="btn" data-clip-submit="1"' + dis + ">" + (c.busy ? "Clipping…" : "Clip to library") + "</button>" +
    '<button type="button" class="btn ghost sm" data-clip-sample="1"' + dis + ">Fill sample clip</button>" +
    "</div>" +
    resultHtml +
    "</div></div></section>"
  );
}
/** The library the squad reads and how many members share it ("Crew library · 4 members"), "" while knowledge is off. */
export function libraryStoreLine() {
  var k = state.live && state.live.knowledge;
  if (!k || k.error || !k.enabled || libSetupApplies(state.library)) return "";
  return k.store ? k.store.label + " · " + k.store.members.length + (k.store.members.length === 1 ? " standing agent" : " standing agents") : "Knowledge is on";
}
/** What the LIBRARY view opens with: only alerts, retry/completion banners, or the genuine empty-state setup panel. */
export function libraryHeaderMarkup(snapshot) {
  if (snapshot && snapshot.memoryAdapter === "obsidian-vault") {
    return snapshot.wiki && !snapshot.wiki.ok ? '<p class="warn" role="alert">' + esc(snapshot.wiki.reason) + "</p>" : "";
  }
  var u = libSetupState();
  var k = state.live && state.live.knowledge;
  var html = "";
  if (u.done) html += '<p class="ok" role="status">Library ready. Each member got a card with the guide.</p>';
  if (k && k.error) html += degradedNote([[{ ok: false, reason: k.error, errorSummary: k.errorSummary }, "Library"]]);
  if (libSetupCompletionInHeader(u, snapshot)) {
    return html + '<section class="panel libsetup">' + libSetupKnowledgeMarkup(u) + "</section>";
  }
  if (libSetupApplies(snapshot)) return html + libSetupPanelMarkup();
  if (k && !k.error && k.enabled && k.store && k.missing && k.missing.length) {
    var names = [];
    for (var i = 0; i < k.missing.length; i++) names.push(esc(displayNameOf(k.missing[i])));
    html += '<p class="warn">Not in the library yet: ' + names.join(", ") + "</p>";
  }
  return html;
}
async function submitQuickClip() {
  var c = libClipState();
  if (c.busy) return;
  var tags = String(c.tags || "").split(",").map(function (t) { return t.trim(); }).filter(Boolean);
  if (!String(c.url || "").trim() || !String(c.title || "").trim()) {
    c.error = "Enter a source URL and title first.";
    render();
    return;
  }
  await sendClip({ url: String(c.url).trim(), title: String(c.title).trim(), tags: tags, markdown: String(c.markdown || ""), ingest: !!c.ingest }, "");
}
/** What the reader shows for sending the open note to the squad's clips: who gets it and how the last send of this note went. */
export function libraryClipSendState(key) {
  var c = state.libClip;
  var mine = !!c && c.sentKey === key;
  return { to: clipTargetMemberName(), busy: !!(c && c.busy), sending: mine && !!c.busy, error: mine ? c.error : "", result: mine ? c.result : null };
}
/** Sends the open note, one the squad's clip writer did not save, through the quick clip's own action, so it gets the same duplicate check and ingest card. */
async function sendOpenNoteAsClip() {
  var doc = state.libraryDoc;
  var item = librarySelectedItem(libraryItems(state.library));
  if (!item || !doc || doc.key !== item.key || !doc.clip || doc.clip.saved) return;
  await sendClip({ url: doc.clip.source, title: doc.clip.title || item.title, tags: doc.clip.tags || [], markdown: String(doc.body || ""), ingest: true }, item.key);
}
/** One clip-create call, for the quick clip form (sentKey "") and for a note sent from the reader (its row key). */
async function sendClip(args, sentKey) {
  var c = libClipState();
  if (c.busy) return;
  c.busy = true;
  c.error = "";
  c.result = null;
  c.sentKey = sentKey;
  render();
  var out = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "clip-create", args: args }, "library");
  if (state.libClip !== c) return;
  c.busy = false;
  if (!out || !out.ok) {
    c.error = (out && out.errors && out.errors.join("; ")) || "Could not save clip.";
    render();
    return;
  }
  c.result = out;
  libraryReloadNow();
  void poll();
}
// Keep the request open through the config write. Replying early closes the host's work scope.
function postLibrarySetup(u, confirm) {
  var args = { mode: u.mode, switchMemory: u.switchMemory, confirm: confirm };
  if (confirm) args.review = u.plan.review;
  return post("/plugins/clawsquads/panel/action", {
    nonce: SNAPSHOT.nonce, action: "library-setup", args: args
  }, "libsetup");
}
async function libSetupPlan() {
  var u = libSetupState();
  if (!u.mode || u.busy || u.planning) return;
  u.planning = true;
  u.errors = null;
  u.plan = null;
  render();
  var body = await postLibrarySetup(u, false);
  if (state.libSetup !== u) return;
  u.planning = false;
  var plan = body && body.ok && body.plan;
  u.plan = plan && typeof plan.review?.target === "string" && typeof plan.review.changes === "string" &&
    Array.isArray(plan.changes) && plan.changes.every(function (change) { return typeof change?.path === "string"; }) &&
    Array.isArray(plan.refusals) && plan.refusals.every(function (line) { return typeof line === "string"; }) ? plan : null;
  if (!u.plan) u.errors = body?.errors?.length ? body.errors : (state.errorsAt === "libsetup" && state.errors) || ["Could not preview library settings."];
  render();
}
async function libSetupRun() {
  var u = libSetupState();
  if (u.busy || u.planning || !u.mode) return;
  if (!u.plan) return libSetupPlan();
  if (u.plan.refusals.length) return;
  u.busy = true;
  u.errors = null;
  render();
  var out = await postLibrarySetup(u, true);
  if (state.libSetup !== u) return;
  u.busy = false;
  if (out && out.ok && (out.guide === "written" || out.guide === "kept") &&
      Number.isSafeInteger(out.cards?.created) && out.cards.created >= 0 &&
      Number.isSafeInteger(out.cards.reused) && out.cards.reused >= 0 &&
      Array.isArray(out.refusals) && !out.refusals.length) {
    u.done = true;
    u.plan = null;
    u.choice = null;
    u.mode = null;
    u.switchMemory = false;
    libraryReloadNow();
    void poll();
    return;
  }
  if (out && out.reviewRequired) {
    u.plan = null;
    u.switchMemory = false;
  }
  u.errors = out?.errors?.length ? out.errors : (state.errorsAt === "libsetup" && state.errors) || ["The gateway did not confirm the library guide and cards."];
  render();
}
document.addEventListener("click", function (ev) {
  if (ev.target.closest && ev.target.closest("[data-lib-clip-toggle]")) {
    state.libClipOpen = !state.libClipOpen;
    render();
    return;
  }
  if (ev.target.closest && ev.target.closest("[data-lib-connections]")) {
    var wasOpen = libraryConnectionsExpanded(state.library);
    if (wasOpen && libraryConnectionsChoice(state.library)) libSetupState().inConnections = true;
    state.libraryConnectionsOpen = !wasOpen;
    render();
    return;
  }
  var choice = ev.target.closest && ev.target.closest("[data-libsetup-choice]");
  if (choice) {
    var u = libSetupState();
    if (u.busy || u.planning) return;
    var picked = choice.getAttribute("data-libsetup-choice") || null;
    var inConnections = !!choice.closest(".lib-connections");
    u.choice = picked;
    u.inConnections = !!picked && inConnections;
    if (inConnections) state.libraryConnectionsOpen = true;
    if (picked === "knowledge") u.done = false;
    render();
    return;
  }
  var run = ev.target.closest && ev.target.closest("[data-libsetup-run]");
  if (run) { void libSetupRun(); return; }
  if (ev.target.closest && ev.target.closest("[data-clip-sample]")) {
    var sc = libClipState();
    sc.url = "https://docs.openclaw.ai/guides/team-libraries";
    sc.title = "Shared Team Libraries with OpenClaw & Obsidian";
    sc.tags = "research, library, workflow";
    sc.markdown = "## Key Takeaways\n\n- Keep verified facts with source citations in the shared library.\n- Route incoming clips to the librarian for deduplication and indexing.\n- Link related concepts with [[team-library]] wikilinks.";
    sc.error = "";
    render();
    return;
  }
  if (ev.target.closest && ev.target.closest("[data-clip-submit]")) {
    void submitQuickClip();
    return;
  }
  if (ev.target.closest && ev.target.closest("[data-clip-send]")) {
    void sendOpenNoteAsClip();
    return;
  }
  var openClip = ev.target.closest && ev.target.closest("[data-clip-open]");
  if (openClip) {
    void openLibraryItem(openClip.getAttribute("data-clip-open"));
    return;
  }
});
document.addEventListener("input", function (ev) {
  var t = ev.target;
  if (!t || !t.matches || !t.matches("[data-clip-field]")) return;
  var field = t.getAttribute("data-clip-field");
  if (field === "ingest") return;
  libClipState()[field] = t.value;
});
document.addEventListener("change", function (ev) {
  var t = ev.target;
  if (!t || !t.matches) return;
  if (t.matches("[data-libsetup-mode]")) {
    libSetupState().mode = t.getAttribute("data-libsetup-mode");
    void libSetupPlan();
  } else if (t.matches("[data-libsetup-switch]")) {
    libSetupState().switchMemory = !!t.checked;
    void libSetupPlan();
  } else if (t.matches('[data-clip-field="ingest"]')) {
    libClipState().ingest = !!t.checked;
  }
});

/** Orbit-ring radii (orbit units) for n members: one ring each, evenly spaced from 1.8, the outermost never past 5.4. */
