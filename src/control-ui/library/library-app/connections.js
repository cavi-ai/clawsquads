import { esc, state } from "../../panel/panel-app/core/01-squad-query.js";
import { inferenceMarkupFor } from "../../inference/inference-app/inference.js";
import { librarySharedFiles } from "./camera-and-data.js";
import { libraryConnectionsChoice, libraryConnectionsExpanded, libSetupKnowledgeMarkup, libSetupState } from "./markup-and-setup.js";

function libraryAdapterLabel(adapterId) {
  if (adapterId === "obsidian-vault") return "Obsidian Vault";
  if (adapterId === "sqlite-markdown") return "SQLite + Markdown";
  if (adapterId === "openclaw-canonical") return "OpenClaw Canonical";
  return "OpenClaw Knowledge";
}

function statusPill(text, cls) {
  return '<span class="lib-conn-pill ' + cls + '">' + esc(text) + "</span>";
}

/** Returns ordered status rows tagged by scope ("squad" vs "host") so storage ownership stays explicit. */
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
  var files = librarySharedFiles(snapshot);
  var clipCount = 0;
  var fileCount = 0;
  for (var fi = 0; fi < files.length; fi++) {
    if (files[fi].clip) clipCount += 1;
    else fileCount += 1;
  }
  var wiki = snapshot && snapshot.wiki;
  var wikiPages = wiki && wiki.ok && wiki.data ? (typeof wiki.data.total === "number" ? wiki.data.total : (wiki.data.pages || []).length) : 0;
  var out = [{
    id: "memory",
    scope: "squad",
    name: "Squad memory",
    status: allMemErrored ? "error" : "connected",
    statusLabel: allMemErrored ? "Unavailable" : "Connected",
    detail: adapterId === "knowledge" ? "Local squad facts" : adapterLabel,
    path: (snapshot && snapshot.memory && snapshot.memory.dir) || "",
    countLabel: factCount + (factCount === 1 ? " fact" : " facts"),
    action: null,
  }, {
    id: "shared",
    scope: "squad",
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
      scope: "squad",
      name: "Obsidian Vault",
      status: obsOk ? "connected" : "error",
      statusLabel: obsOk ? "Connected" : "Unavailable",
      detail: obsOk ? "Read-only vault mirror for this squad" : ((wiki && wiki.reason) || "Could not read vault"),
      path: (snapshot && snapshot.vaultPath) || (obsOk && wiki.data.vaultPath) || "",
      countLabel: wikiPages + (wikiPages === 1 ? " page" : " pages"),
      action: { label: "Squad settings", attrs: 'data-goto="/node=squad"' },
    });
    return out;
  }
  if (!k) {
    out.push({ id: "knowledge", scope: "host", name: "OpenClaw Knowledge", status: "checking", statusLabel: "Checking…", detail: "Reading host Knowledge status.", path: "", countLabel: "", action: null });
  } else if (k.error) {
    out.push({ id: "knowledge", scope: "host", name: "OpenClaw Knowledge", status: "error", statusLabel: "Unavailable", detail: String(k.error), path: "", countLabel: "", action: null });
  } else if (k.enabled && k.store) {
    var memberCount = k.store.members.length;
    var connected = memberCount > 0 && !k.missing.length;
    var kDetail = k.store.label + " · " + memberCount + (memberCount === 1 ? " standing agent" : " standing agents") + " (ephemerals excluded)";
    out.push({ id: "knowledge", scope: "host", name: "OpenClaw Knowledge", status: connected ? "connected" : "off", statusLabel: connected ? "Connected" : memberCount ? "Partial squad access" : "No squad access", detail: kDetail, path: "", countLabel: "", action: null });
  } else if (k.enabled) {
    var label = k.isolated ? "Individual libraries" : "No squad store";
    var detail = k.isolated ? "Each standing agent (coordinator and specialists) has its own Knowledge store; ephemeral profiles do not." : "Knowledge is active on this host.";
    out.push({ id: "knowledge", scope: "host", name: "OpenClaw Knowledge", status: k.isolated ? "individual" : "off", statusLabel: label, detail: detail, path: "", countLabel: "", action: null });
  } else {
    out.push({ id: "knowledge", scope: "host", name: "OpenClaw Knowledge", status: "off", statusLabel: "Off on host", detail: "Knowledge plugin is off on this OpenClaw host.", path: "", countLabel: "", action: null });
  }
  var wikiPath = (wiki && wiki.ok && wiki.data && wiki.data.vaultPath) || (lib && lib.vaultPath) || "";
  var wikiScopeNote = lib && lib.scope === "agent" ? "One per agent on host." : "Host-wide wiki vault.";
  if (wiki && wiki.ok) {
    out.push({ id: "wiki", scope: "host", name: "OpenClaw Memory Wiki", status: "connected", statusLabel: "Connected", detail: wikiScopeNote, path: wikiPath, countLabel: wikiPages + (wikiPages === 1 ? " page" : " pages"), action: null });
  } else if (lib && lib.exists && !lib.enabled) {
    out.push({ id: "wiki", scope: "host", name: "OpenClaw Memory Wiki", status: "off", statusLabel: "Plugin off", detail: "Folder exists on host, but memory-wiki is disabled. " + wikiScopeNote, path: wikiPath, countLabel: "", action: null });
  } else if (lib && !lib.exists) {
    out.push({ id: "wiki", scope: "host", name: "OpenClaw Memory Wiki", status: "off", statusLabel: "Not created yet", detail: "No host wiki folder created yet. " + wikiScopeNote, path: wikiPath, countLabel: "", action: null });
  } else if (wiki && wiki.ok === false) {
    out.push({ id: "wiki", scope: "host", name: "OpenClaw Memory Wiki", status: "error", statusLabel: "Unavailable", detail: String(wiki.reason || "Wiki unavailable on host."), path: wikiPath, countLabel: "", action: null });
  } else {
    out.push({ id: "wiki", scope: "host", name: "OpenClaw Memory Wiki", status: "checking", statusLabel: "Checking…", detail: "Reading host wiki status.", path: wikiPath, countLabel: "", action: null });
  }
  return out;
}

/** Inner markup for `.lib-status-bar`: truthful connection pills, item counts, Quick clip, and Connections toggle. */
export function libraryStatusBarInnerMarkup(snapshot, counts, tagsCount) {
  var adapterId = (snapshot && snapshot.memoryAdapter) || "knowledge";
  var k = state.live && state.live.knowledge;
  var entries = libraryConnectionsModel(snapshot);
  var knowledgeEntry = null;
  var wikiEntry = null;
  var connectedCount = 0;
  for (var i = 0; i < entries.length; i++) {
    if (entries[i].status === "connected") connectedCount += 1;
    if (entries[i].id === "knowledge") knowledgeEntry = entries[i];
    if (entries[i].id === "wiki") wikiEntry = entries[i];
  }
  var pills = "";
  var connectedVaultPath = "";
  if (adapterId === "obsidian-vault") {
    var obsOk = !!(snapshot && snapshot.wiki && snapshot.wiki.ok);
    pills += statusPill(obsOk ? "Obsidian Vault · Connected" : "Obsidian Vault · Unavailable", obsOk ? "ok" : "err");
    if (obsOk) connectedVaultPath = (snapshot && snapshot.vaultPath) || (snapshot.wiki.data && snapshot.wiki.data.vaultPath) || "";
  } else {
    if (knowledgeEntry.status !== "connected") {
      pills += statusPill(adapterId === "knowledge" ? "Local folder" : libraryAdapterLabel(adapterId) + " · Local", "ok");
    }
    if (k && !k.error && k.enabled === false) {
      pills += statusPill("Knowledge: off", "off");
    } else if (knowledgeEntry.status !== "checking") {
      var storeLabel = knowledgeEntry.status === "connected" && k.store.label ? ": " + k.store.label : "";
      pills += statusPill(knowledgeEntry.name + " · " + knowledgeEntry.statusLabel + storeLabel, knowledgeEntry.status);
    }
    if (wikiEntry) {
      if (wikiEntry.status === "connected") {
        pills += statusPill("Wiki · Connected", "ok");
        connectedVaultPath = wikiEntry.path || "";
      } else if (wikiEntry.status !== "checking") {
        pills += statusPill("Wiki: " + wikiEntry.statusLabel.toLowerCase(), wikiEntry.status);
      }
    }
  }
  var expanded = libraryConnectionsExpanded(snapshot);
  var vaultPill = connectedVaultPath ? '<code class="lib-vault-pill" title="' + esc(connectedVaultPath) + '">' + esc(connectedVaultPath) + "</code>" : "";
  return (
    pills + vaultPill +
    '<span class="dim">' + counts.page + " pages · " + counts.fact + " facts · " + counts.clip + " clips · " + counts.file + " files · " + tagsCount + " tags</span>" +
    '<span class="lib-bar-acts">' +
    '<button type="button" class="btn ghost sm" data-lib-clip-toggle="1" aria-expanded="' + (state.libClipOpen ? "true" : "false") + '">Quick clip</button>' +
    '<button type="button" class="btn ghost sm lib-conn-toggle" data-lib-connections="1" aria-expanded="' + (expanded ? "true" : "false") + '">Connections (' + connectedCount + "/" + entries.length + ")</button>" +
    "</span>"
  );
}

function renderConnectionRows(list) {
  var rows = "";
  for (var i = 0; i < list.length; i++) {
    var e = list[i];
    var pathHtml = e.path
      ? '<div class="lib-conn-path"><code>' + esc(e.path) + '</code><button type="button" class="btn ghost sm" data-copy="' + esc(e.path) + '">Copy</button></div>'
      : "";
    var actHtml = e.action ? '<button type="button" class="btn ghost sm" ' + e.action.attrs + ">" + esc(e.action.label) + "</button>" : "";
    rows +=
      '<div class="lib-conn-row" data-conn-id="' + esc(e.id) + '" data-conn-scope="' + esc(e.scope) + '">' +
      '<span class="lib-conn-dot ' + esc(e.status) + '" aria-hidden="true"></span>' +
      '<div class="lib-conn-main">' +
      '<div class="lib-conn-name"><b>' + esc(e.name) + "</b>" + statusPill(e.statusLabel, e.status) + (e.countLabel ? '<span class="dim">' + esc(e.countLabel) + "</span>" : "") + "</div>" +
      (e.detail ? '<div class="lib-conn-detail">' + esc(e.detail) + "</div>" : "") +
      pathHtml + "</div>" +
      (actHtml ? '<div class="lib-conn-acts">' + actHtml + "</div>" : "") +
      "</div>";
  }
  return rows;
}

/** Collapsible Connections panel separating per-squad storage from read-only host-wide services. */
export function libraryConnectionsPanelMarkup(snapshot) {
  var u = libSetupState();
  if (!libraryConnectionsExpanded(snapshot)) return "";
  var choice = libraryConnectionsChoice(snapshot);
  var entries = libraryConnectionsModel(snapshot);
  var squadEntries = [];
  var hostEntries = [];
  var connectedCount = 0;
  for (var i = 0; i < entries.length; i++) {
    if (entries[i].status === "connected") connectedCount += 1;
    if (entries[i].scope === "host") hostEntries.push(entries[i]);
    else squadEntries.push(entries[i]);
  }
  var squadSection =
    '<div class="lib-conn-section" data-conn-section="squad">' +
    '<div class="lib-conn-section-head"><div><b>This squad</b>' +
    '<p class="lib-conn-section-sub">Scoped only to this squad. Changing these never affects other squads or agents.</p></div>' +
    '<button type="button" class="btn ghost sm" data-goto="/node=squad">Squad memory settings</button></div>' +
    '<div class="lib-conn-list">' + renderConnectionRows(squadEntries) + "</div></div>";
  var hostSection = "";
  if (hostEntries.length) {
    var advDis = u.busy || u.planning ? " disabled" : "";
    var setupBody = choice
      ? '<div class="lib-conn-setup"><div class="lib-conn-head"><b>' +
        (choice === "knowledge" ? "Configure host-wide Knowledge" : "Configure host-wide memory-wiki") +
        '</b><button type="button" class="btn ghost sm" data-libsetup-choice=""' + advDis + '>Close</button></div>' +
        (choice === "knowledge" ? libSetupKnowledgeMarkup(u) : inferenceMarkupFor("library")) +
        "</div>"
      : "";
    var advancedHtml =
      '<details class="lib-host-advanced" data-keep="lib-host-advanced"' + (choice ? " open" : "") + ">" +
      "<summary>Advanced: edit host-wide OpenClaw config…</summary>" +
      '<div class="lib-host-warning" role="note">' +
      "<b>Host-wide config:</b> changes below modify global OpenClaw settings (<code>slots.memory</code> or <code>plugins.entries.memory-wiki.config.vault.path</code>) for ALL squads and agents on this host. To link a folder for this squad only, use Squad memory settings above." +
      "</div>" +
      '<div class="row">' +
      '<button type="button" class="btn ghost sm" data-libsetup-choice="knowledge" aria-pressed="' + (choice === "knowledge") + '"' + advDis + ">Configure host Knowledge</button>" +
      '<button type="button" class="btn ghost sm" data-libsetup-choice="wiki" aria-pressed="' + (choice === "wiki") + '"' + advDis + ">Configure host memory-wiki</button>" +
      "</div>" +
      setupBody +
      "</details>";
    hostSection =
      '<div class="lib-conn-section" data-conn-section="host">' +
      '<div class="lib-conn-section-head"><div><div class="lib-conn-name"><b>Host-wide OpenClaw services</b><span class="lib-scope-badge host">Host-wide</span></div>' +
      '<p class="lib-conn-section-sub">Shared across all squads and agents on this OpenClaw host. Read-only here — use Squad memory settings above for squad-only storage.</p></div></div>' +
      '<div class="lib-conn-list">' + renderConnectionRows(hostEntries) + "</div>" +
      advancedHtml +
      "</div>";
  }
  return (
    '<section class="lib-connections" aria-label="Library connections">' +
    '<div class="lib-conn-head"><div><b>Connections</b> <span class="dim">' + connectedCount + " of " + entries.length + " connected</span></div>" +
    '<button type="button" class="btn ghost sm" data-lib-connections="1">Close</button></div>' +
    squadSection + hostSection + "</section>"
  );
}
