import { SNAPSHOT, esc, state } from "../../panel/panel-app/core/01-squad-query.js";
import { displayNameOf } from "../../panel/panel-app/journey/03-card-retry-button.js";
import { degradedNote } from "../../panel/panel-app/squad/04b-empty-catalog.js";
import { errorsMarkup } from "../../panel/panel-app/forms/09-field-markup.js";
import { post, progressMarkup } from "../../panel/panel-app/core/11-read-form.js";
import { poll, render } from "../../panel/panel-app/drawers/12-first-drawer-control.js";
import { libraryItems } from "./camera-and-data.js";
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
function libSetupState() {
  if (!state.libSetup) state.libSetup = { choice: null, mode: null, switchMemory: false, plan: null, planning: false, busy: false, done: false, errors: null };
  return state.libSetup;
}
/** True when the snapshot already holds saved facts, non-hidden shared files/clips, or wiki pages. */
function libraryHasSavedItems(snapshot) {
  if (!snapshot) return false;
  var scopes = snapshot.memory && Array.isArray(snapshot.memory.scopes) ? snapshot.memory.scopes : [];
  for (var i = 0; i < scopes.length; i++) {
    if (scopes[i] && Array.isArray(scopes[i].facts) && scopes[i].facts.length > 0) return true;
  }
  var files = snapshot.shared && Array.isArray(snapshot.shared.files) ? snapshot.shared.files : [];
  for (var j = 0; j < files.length; j++) {
    if (files[j] && !files[j].hidden) return true;
  }
  return !!(snapshot.wiki && snapshot.wiki.ok && snapshot.wiki.data && Array.isArray(snapshot.wiki.data.pages) && snapshot.wiki.data.pages.length > 0);
}
/** True while the squad has no library home and no saved items yet: Knowledge is off and no wiki folder exists. */
function libSetupApplies(snapshot) {
  if (state.libSetup && state.libSetup.done) return false;
  // A poll can see Knowledge enabled while the operator still has a preview or an unfinished setup.
  if (state.libSetup && state.libSetup.choice === "knowledge" && state.libSetup.mode) return true;
  if (libraryHasSavedItems(snapshot)) return false;
  var k = state.live && state.live.knowledge;
  var lib = state.inference && state.inference.library;
  return !!(k && !k.error && k.enabled === false && lib && lib.exists === false);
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
    return "Create the library " + (after && after.label ? "“" + after.label + "”" : "") + " for " + n + (n === 1 ? " member." : " members.");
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
function libSetupKnowledgeMarkup(u) {
  return (
    '<fieldset class="libq"' + (u.busy || u.planning ? " disabled" : "") + '><legend>How should the library be shared?</legend>' +
    '<label class="chk"><input type="radio" name="libmode" data-libsetup-mode="team"' + (u.mode === "team" ? " checked" : "") + "> One shared library for the team</label>" +
    '<label class="chk"><input type="radio" name="libmode" data-libsetup-mode="own"' + (u.mode === "own" ? " checked" : "") + "> One library per member</label></fieldset>" +
    libSetupPlanMarkup(u) + errorsMarkup("libsetup", u.errors)
  );
}
/** The "Give the squad a library" panel: the two ways to give the squad one. */
function libSetupPanelMarkup() {
  var u = libSetupState();
  var html =
    '<section class="panel libsetup"><h2>Give the squad a library</h2>' +
    "<p>A library is where every member keeps notes, facts and guides the whole squad can find again.</p>" +
    '<div class="row"><button type="button" class="btn" data-libsetup-choice="knowledge" aria-pressed="' + (u.choice === "knowledge") + '"' + (u.busy || u.planning ? " disabled" : "") + '>Set up on Knowledge</button>' +
    '<button type="button" class="btn ghost" data-libsetup-choice="wiki" aria-pressed="' + (u.choice === "wiki") + '"' + (u.busy || u.planning ? " disabled" : "") + '>Use a wiki folder</button></div>';
  if (u.choice === "knowledge") html += libSetupKnowledgeMarkup(u);
  else if (u.choice === "wiki") html += inferenceMarkupFor("library");
  return html + "</section>";
}
function libraryAdapterLabel(adapterId) {
  if (adapterId === "obsidian-vault") return "Obsidian Vault";
  if (adapterId === "sqlite-markdown") return "SQLite + Markdown";
  if (adapterId === "openclaw-canonical") return "OpenClaw Canonical";
  return "OpenClaw Knowledge";
}
/** Returns ordered status rows for every library data source so the bar and Connections panel stay truthful. */
export function libraryConnectionsModel(snapshot) {
  var adapterId = (snapshot && snapshot.memoryAdapter) || "knowledge";
  var adapterLabel = libraryAdapterLabel(adapterId);
  var k = state.live && state.live.knowledge;
  var lib = state.inference && state.inference.library;
  var scopes = snapshot && snapshot.memory && Array.isArray(snapshot.memory.scopes) ? snapshot.memory.scopes : [];
  var factCount = 0;
  var memErrors = 0;
  for (var si = 0; si < scopes.length; si++) {
    factCount += Array.isArray(scopes[si].facts) ? scopes[si].facts.length : 0;
    if (scopes[si].error) memErrors += 1;
  }
  var allMemErrored = scopes.length > 0 && memErrors === scopes.length;
  var files = snapshot && snapshot.shared && Array.isArray(snapshot.shared.files) ? snapshot.shared.files : [];
  var clipCount = 0;
  var fileCount = 0;
  for (var fi = 0; fi < files.length; fi++) {
    if (files[fi].hidden) continue;
    if (files[fi].clip) clipCount += 1;
    else fileCount += 1;
  }
  var wiki = snapshot && snapshot.wiki;
  var wikiPages = wiki && wiki.ok && wiki.data ? (typeof wiki.data.total === "number" ? wiki.data.total : (wiki.data.pages || []).length) : 0;
  var out = [{
    id: "memory",
    name: "Squad memory",
    status: allMemErrored ? "error" : "connected",
    statusLabel: allMemErrored ? "Unavailable" : "Connected",
    detail: adapterId === "knowledge" ? "Local squad facts" : adapterLabel,
    path: (snapshot && snapshot.memory && snapshot.memory.dir) || "",
    countLabel: factCount + (factCount === 1 ? " fact" : " facts"),
    action: null,
  }, {
    id: "shared",
    name: "Shared folder",
    status: snapshot && snapshot.shared && snapshot.shared.reason ? "error" : "connected",
    statusLabel: snapshot && snapshot.shared && snapshot.shared.reason ? "Unavailable" : "Connected",
    detail: (snapshot && snapshot.shared && snapshot.shared.reason) || "Shared files and web clips",
    path: (snapshot && snapshot.shared && snapshot.shared.dir) || "",
    countLabel: clipCount + (clipCount === 1 ? " clip" : " clips") + " · " + fileCount + (fileCount === 1 ? " file" : " files"),
    action: null,
  }];
  if (adapterId === "obsidian-vault") {
    var obsOk = !!(wiki && wiki.ok);
    out.push({
      id: "obsidian",
      name: "Obsidian Vault",
      status: obsOk ? "connected" : "error",
      statusLabel: obsOk ? "Connected" : "Unavailable",
      detail: obsOk ? "Read-only vault mirror" : ((wiki && wiki.reason) || "Could not read vault"),
      path: (snapshot && snapshot.vaultPath) || (obsOk && wiki.data.vaultPath) || "",
      countLabel: wikiPages + (wikiPages === 1 ? " page" : " pages"),
      action: { label: "Squad settings", attrs: 'data-goto="/node=squad"' },
    });
    return out;
  }
  if (!k) {
    out.push({ id: "knowledge", name: "OpenClaw Knowledge", status: "checking", statusLabel: "Checking…", detail: "Reading host Knowledge status.", path: "", countLabel: "", action: null });
  } else if (k.error) {
    out.push({ id: "knowledge", name: "OpenClaw Knowledge", status: "error", statusLabel: "Unavailable", detail: String(k.error), path: "", countLabel: "", action: null });
  } else if (k.enabled) {
    var kDetail = k.store ? k.store.label + " · " + k.store.members.length + (k.store.members.length === 1 ? " member" : " members") : "Knowledge is on";
    out.push({ id: "knowledge", name: "OpenClaw Knowledge", status: "connected", statusLabel: "Connected", detail: kDetail, path: "", countLabel: "", action: null });
  } else {
    out.push({ id: "knowledge", name: "OpenClaw Knowledge", status: "off", statusLabel: "Not connected", detail: "Knowledge plugin is off on this host.", path: "", countLabel: "", action: { label: "Set up on Knowledge", attrs: 'data-libsetup-choice="knowledge"' } });
  }
  var wikiPath = (wiki && wiki.ok && wiki.data && wiki.data.vaultPath) || (lib && lib.vaultPath) || "";
  if ((wiki && wiki.ok && wikiPages > 0) || (lib && lib.exists && lib.enabled)) {
    out.push({ id: "wiki", name: "Wiki folder", status: "connected", statusLabel: "Connected", detail: "Linked wiki vault", path: wikiPath, countLabel: wikiPages + (wikiPages === 1 ? " page" : " pages"), action: { label: "Manage wiki", attrs: 'data-libsetup-choice="wiki"' } });
  } else if (lib && lib.exists && !lib.enabled) {
    out.push({ id: "wiki", name: "Wiki folder", status: "off", statusLabel: "Plugin off", detail: "Folder exists, but memory-wiki is disabled.", path: wikiPath, countLabel: "", action: { label: "Enable wiki", attrs: 'data-libsetup-choice="wiki"' } });
  } else if (lib && !lib.exists) {
    out.push({ id: "wiki", name: "Wiki folder", status: "off", statusLabel: "Not set up", detail: "No wiki folder created yet.", path: wikiPath, countLabel: "", action: { label: "Use a wiki folder", attrs: 'data-libsetup-choice="wiki"' } });
  } else if (wiki && wiki.ok === false) {
    out.push({ id: "wiki", name: "Wiki folder", status: "off", statusLabel: "Not connected", detail: String(wiki.reason || "Wiki unavailable."), path: wikiPath, countLabel: "", action: { label: "Configure wiki", attrs: 'data-libsetup-choice="wiki"' } });
  } else {
    out.push({ id: "wiki", name: "Wiki folder", status: "checking", statusLabel: "Checking…", detail: "Reading wiki status.", path: wikiPath, countLabel: "", action: null });
  }
  return out;
}
function statusPill(text, cls) {
  return '<span class="lib-conn-pill ' + cls + '">' + esc(text) + "</span>";
}
/** Inner markup for `.lib-status-bar`: truthful connection pills, item counts, and Connections toggle. */
export function libraryStatusBarInnerMarkup(snapshot, counts, tagsCount) {
  var adapterId = (snapshot && snapshot.memoryAdapter) || "knowledge";
  var k = state.live && state.live.knowledge;
  var entries = libraryConnectionsModel(snapshot);
  var wikiEntry = null;
  var connectedCount = 0;
  for (var i = 0; i < entries.length; i++) {
    if (entries[i].status === "connected") connectedCount += 1;
    if (entries[i].id === "wiki") wikiEntry = entries[i];
  }
  var pills = "";
  if (adapterId === "obsidian-vault") {
    var obsOk = !!(snapshot && snapshot.wiki && snapshot.wiki.ok);
    pills += statusPill(obsOk ? "Obsidian Vault · Connected" : "Obsidian Vault · Unavailable", obsOk ? "ok" : "err");
  } else if (k && !k.error && k.enabled) {
    pills += statusPill("OpenClaw Knowledge · Connected" + (k.store && k.store.label ? ": " + k.store.label : ""), "ok");
    if (wikiEntry && wikiEntry.status === "connected") pills += statusPill("Wiki · Connected", "ok");
  } else {
    pills += statusPill(adapterId === "knowledge" ? "Local folder" : libraryAdapterLabel(adapterId) + " · Local", "ok");
    if (k && !k.error && k.enabled === false) pills += statusPill("Knowledge: off", "off");
    if (wikiEntry) {
      if (wikiEntry.status === "connected") pills += statusPill("Wiki · Connected", "ok");
      else if (wikiEntry.status === "off") pills += statusPill("Wiki: " + wikiEntry.statusLabel.toLowerCase(), "off");
    }
  }
  var expanded = !!state.libraryConnectionsOpen || (!libSetupApplies(snapshot) && !!(state.libSetup && (state.libSetup.choice === "knowledge" || state.libSetup.choice === "wiki")));
  var vaultPill = snapshot && snapshot.vaultPath ? '<code class="lib-vault-pill" title="' + esc(snapshot.vaultPath) + '">' + esc(snapshot.vaultPath) + "</code>" : "";
  return (
    pills + vaultPill +
    '<span class="dim">' + counts.page + " pages · " + counts.fact + " facts · " + counts.clip + " clips · " + counts.file + " files · " + tagsCount + " tags</span>" +
    '<button type="button" class="btn ghost sm lib-conn-toggle" data-lib-connections="1" aria-expanded="' + (expanded ? "true" : "false") + '">Connections (' + connectedCount + "/" + entries.length + ")</button>"
  );
}
/** Collapsible Connections panel listing every connected and unconnected library source with actions. */
export function libraryConnectionsPanelMarkup(snapshot) {
  var u = libSetupState();
  var inlineSetup = !libSetupApplies(snapshot) && (u.choice === "knowledge" || u.choice === "wiki");
  if (!state.libraryConnectionsOpen && !inlineSetup) return "";
  var entries = libraryConnectionsModel(snapshot);
  var connectedCount = 0;
  var rows = "";
  for (var i = 0; i < entries.length; i++) {
    var e = entries[i];
    if (e.status === "connected") connectedCount += 1;
    var pathHtml = e.path
      ? '<div class="lib-conn-path"><code>' + esc(e.path) + '</code><button type="button" class="btn ghost sm" data-copy="' + esc(e.path) + '">Copy</button></div>'
      : "";
    var actHtml = e.action ? '<button type="button" class="btn ghost sm" ' + e.action.attrs + ">" + esc(e.action.label) + "</button>" : "";
    rows +=
      '<div class="lib-conn-row" data-conn-id="' + esc(e.id) + '">' +
      '<span class="lib-conn-dot ' + esc(e.status) + '" aria-hidden="true"></span>' +
      '<div class="lib-conn-main">' +
      '<div class="lib-conn-name"><b>' + esc(e.name) + "</b>" + statusPill(e.statusLabel, e.status) + (e.countLabel ? '<span class="dim">' + esc(e.countLabel) + "</span>" : "") + "</div>" +
      (e.detail ? '<div class="lib-conn-detail">' + esc(e.detail) + "</div>" : "") +
      pathHtml + "</div>" +
      (actHtml ? '<div class="lib-conn-acts">' + actHtml + "</div>" : "") +
      "</div>";
  }
  var setupHtml = "";
  if (inlineSetup) {
    setupHtml =
      '<div class="lib-conn-setup"><div class="lib-conn-head"><b>' +
      (u.choice === "knowledge" ? "Set up OpenClaw Knowledge" : "Configure wiki folder") +
      '</b><button type="button" class="btn ghost sm" data-libsetup-choice="">Close</button></div>' +
      (u.choice === "knowledge" ? libSetupKnowledgeMarkup(u) : inferenceMarkupFor("library")) +
      "</div>";
  }
  return (
    '<section class="lib-connections" aria-label="Library connections">' +
    '<div class="lib-conn-head"><div><b>Connections</b> <span class="dim">' + connectedCount + " of " + entries.length + " connected</span></div>" +
    '<button type="button" class="btn ghost sm" data-lib-connections="1">Close</button></div>' +
    '<div class="lib-conn-list">' + rows + "</div>" + setupHtml + "</section>"
  );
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
function libClipPanelMarkup() {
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
    '<details class="libdetails libclip" data-keep="libclip"><summary>ClawClip &amp; quick clip</summary>' +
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
    "</div></div></details>"
  );
}
/** The library the squad reads and how many members share it ("Crew library · 4 members"), "" while knowledge is off. */
export function libraryStoreLine() {
  var k = state.live && state.live.knowledge;
  if (!k || k.error || !k.enabled || libSetupApplies()) return "";
  return k.store ? k.store.label + " · " + k.store.members.length + (k.store.members.length === 1 ? " member" : " members") : "Knowledge is on";
}
/** What the LIBRARY view opens with: the setup panel when there is no library, else who is missing from it and a closed Details. */
export function libraryHeaderMarkup(snapshot) {
  if (snapshot && snapshot.memoryAdapter === "obsidian-vault") {
    var problem = snapshot.wiki && !snapshot.wiki.ok ? '<p class="warn" role="alert">' + esc(snapshot.wiki.reason) + "</p>" : "";
    return problem + libClipPanelMarkup();
  }
  var u = libSetupState();
  var k = state.live && state.live.knowledge;
  var html = "";
  if (u.done) html += '<p class="ok" role="status">Library ready. Each member got a card with the guide.</p>';
  if (k && k.error) html += degradedNote([[{ ok: false, reason: k.error, errorSummary: k.errorSummary }, "Library"]]);
  // Once the switch has taken effect, only the unfinished guide and cards need a retry.
  if (k && !k.error && k.enabled && u.choice === "knowledge" && u.plan && (u.busy || u.errors)) {
    return html + '<section class="panel libsetup">' + errorsMarkup("libsetup", u.errors) + libSetupSubmitMarkup(u) + "</section>";
  }
  if (libSetupApplies(snapshot)) return html + libSetupPanelMarkup();
  if (k && !k.error && k.enabled) {
    if (k.store && k.missing && k.missing.length) {
      var names = [];
      for (var i = 0; i < k.missing.length; i++) names.push(esc(displayNameOf(k.missing[i])));
      html += '<p class="warn">Not in the library yet: ' + names.join(", ") + "</p>";
    }
  }
  var wikiNote = snapshot && snapshot.wiki && snapshot.wiki.ok === false ? '<p class="dim">Wiki: ' + esc(snapshot.wiki.reason) + "</p>" : "";
  return html + '<details class="libdetails" data-keep="libdetails"><summary>Where the squad\'s memory lives</summary>' + inferenceMarkupFor("library") + wikiNote + "</details>" + libClipPanelMarkup();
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
  if (ev.target.closest && ev.target.closest("[data-lib-connections]")) {
    var nextOpen = !state.libraryConnectionsOpen;
    state.libraryConnectionsOpen = nextOpen;
    if (!nextOpen && state.libSetup) state.libSetup.choice = null;
    render();
    return;
  }
  var choice = ev.target.closest && ev.target.closest("[data-libsetup-choice]");
  if (choice) {
    var picked = choice.getAttribute("data-libsetup-choice") || null;
    libSetupState().choice = picked;
    if (picked && !libSetupApplies(state.library)) state.libraryConnectionsOpen = true;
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
