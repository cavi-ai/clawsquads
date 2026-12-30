import { SNAPSHOT, esc, squadQuery, state } from "../../panel/panel-app/core/01-squad-query.js";
import { findMember, viewHead } from "../../panel/panel-app/squad/04b-empty-catalog.js";
import { errorsMarkup } from "../../panel/panel-app/forms/09-field-markup.js";
import { render } from "../../panel/panel-app/drawers/12-first-drawer-control.js";
import { libraryItems, libraryListGroups } from "./camera-and-data.js";
import { libraryClipSendState, libraryHeaderMarkup, libraryReaderMarkup, libraryRowMarkup, librarySelectedItem, libraryStoreLine } from "./markup-and-setup.js";
import { libraryScene } from "./scene-layout.js";
import { libraryApplyMatrixStyle, libraryCounters, libraryMaybeDecrypt } from "./projection-and-matrix.js";
import { drawSpace } from "./canvas-draw.js";
export function librarySelectedNodeId() {
  if (state.librarySel) return state.librarySel;
  var n = state.libraryNode;
  return n === "sun" || (n && String(n).indexOf("member:") === 0) ? n : null;
}
/** Whether the map is shown: the view opens on it, until the visitor turns it off. */
export function libraryMapOn() {
  return state.libraryMap !== false;
}
/** What a hidden button says about its node. */
function libraryNodeLabel(node, scene) {
  if (node.kind === "sun") return node.label + ", library, " + node.count + " shared items";
  if (node.kind === "planet") return node.label + ", member, " + node.count + " items";
  var owner = scene.byId[node.owner];
  return node.itemKind + ": " + node.item.title + ", " + (owner ? owner.label : "library");
}
/** The canvas's accessible name: how many of each thing the scene holds. */
function libraryCanvasLabel(scene) {
  var c = scene.counts;
  return "Library map: " + c.members + (c.members === 1 ? " member, " : " members, ") + c.pages + (c.pages === 1 ? " page, " : " pages, ") + c.facts + (c.facts === 1 ? " fact, " : " facts, ") + c.clips + (c.clips === 1 ? " clip, " : " clips, ") + c.files + (c.files === 1 ? " file" : " files");
}
/** A visually hidden list with one button per node, in scene order, so Tab and Enter reach everything the canvas draws. */
function libraryNodeListMarkup(scene) {
  var html = '<ul class="lib-sr" aria-label="Library nodes">';
  for (var i = 0; i < scene.nodes.length; i++) {
    var n = scene.nodes[i];
    var face = n.kind === "planet" && findMember(n.memberId) && findMember(n.memberId).hasAvatar ? '<img data-avatar="' + esc(n.memberId) + '" alt="">' : "";
    html += '<li><button type="button" data-lib-node="' + esc(n.id) + '" data-lib-kind="' + esc(n.kind) + '">' + face + esc(libraryNodeLabel(n, scene)) + "</button></li>";
  }
  return html + "</ul>";
}
/** The glass overlay on the map: the library's name and what it holds, the camera buttons, the moon legend, and the gestures. */
function libraryHudMarkup(scene) {
  var c = scene.counts;
  function stat(n, one, many) { return "<span><b>" + n + "</b> " + (n === 1 ? one : many) + "</span>"; }
  function cam(how, label, path) {
    return '<button type="button" class="lib-hud-btn" data-lib-cam="' + how + '" aria-label="' + label + '" title="' + label + '"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="' + path + '"/></svg></button>';
  }
  return (
    '<div class="lib-hud lib-hud-top"><div class="lib-hud-card lib-hud-title"><span class="lib-hud-eyebrow">Squad library</span><span class="lib-hud-name">' + esc(scene.nodes[0].label) + "</span></div>" +
    '<div class="lib-hud-card lib-hud-stats">' + stat(c.members, "member", "members") + stat(c.pages, "page", "pages") + stat(c.facts, "fact", "facts") + stat(c.clips + c.files, "clip or file", "clips &amp; files") + "</div></div>" +
    '<div class="lib-hud lib-hud-cam" role="group" aria-label="Map camera">' + cam("out", "Zoom out", "M3.5 8h9") + cam("reset", "Reset view", "M8 2.5v2M8 11.5v2M2.5 8h2M11.5 8h2M8 5.5a2.5 2.5 0 1 1 0 5a2.5 2.5 0 1 1 0-5") + cam("in", "Zoom in", "M3.5 8h9M8 3.5v9") + "</div>" +
    '<div class="lib-hud lib-hud-legend" aria-hidden="true"><span><i class="lk lk-page"></i>Pages</span><span><i class="lk lk-fact"></i>Facts</span><span><i class="lk lk-file"></i>Clips &amp; files</span></div>' +
    '<div class="lib-hud lib-hud-hint" aria-hidden="true"><kbd>Drag</kbd> orbit <kbd>Alt + scroll</kbd> zoom <kbd>M</kbd> Matrix</div>'
  );
}
/** The reader for a planet or the sun: its name, what it holds, and a row per item that opens it. */
function libraryOwnerReaderMarkup(node, scene) {
  var kinds = { page: 0, fact: 0, file: 0, clip: 0 };
  var rows = "";
  for (var i = 0; i < scene.nodes.length; i++) {
    var m = scene.nodes[i];
    if (m.kind !== "moon" || m.owner !== node.id) continue;
    kinds[m.itemKind]++;
    rows += libraryRowMarkup(m.item, state.librarySel);
  }
  var meta = (node.kind === "sun" ? "library" : "member") + " · " + kinds.page + " pages · " + kinds.fact + " facts · " + kinds.clip + " clips · " + kinds.file + " files";
  return '<div class="lib-reader-head"><h3>' + esc(node.label) + '</h3><div class="dim">' + esc(meta) + "</div></div>" + (rows || '<div class="dim">Nothing here yet.</div>');
}
/** The reader's content: the open row, else the chosen planet or sun, else the prompt. */
function libraryReaderHtml(all) {
  var errors = errorsMarkup("library");
  var item = librarySelectedItem(all);
  if (item) return errors + libraryReaderMarkup(item, state.library, state.libraryDoc, libraryClipSendState(item.key));
  var scene = libraryScene();
  var node = scene && state.libraryNode ? scene.byId[state.libraryNode] : null;
  if (node && node.kind !== "moon") return errors + libraryOwnerReaderMarkup(node, scene);
  return errors + libraryReaderMarkup(null, state.library, null);
}

/** The view's HTML: search and type chips, the space canvas across the full width, then the grouped
 * list beside the reader. Tolerates a null state.library (still loading or failed); never throws. */
function renderLibrary() {
  var snapshot = state.library;
  var counters = libraryCounters(snapshot);
  var type = state.libraryType || "all";
  var all = libraryItems(snapshot);
  var showRaw = !!state.libraryRaw;
  var rawTotal = 0;
  var counts = { page: 0, fact: 0, file: 0, clip: 0 };
  for (var c = 0; c < all.length; c++) {
    if (all[c].raw) rawTotal++;
    if (showRaw || !all[c].raw) counts[all[c].kind]++;
  }
  var mapOn = libraryMapOn();
  function chip(t, label, n) {
    return '<button type="button" class="lib-chip' + (type === t ? " on" : "") + '" data-lib-type="' + t + '" aria-pressed="' + (type === t) + '">' + label + (n === null ? "" : " <b>" + n + "</b>") + "</button>";
  }
  var strip = '<div class="lib-strip">';
  strip += '<input data-lib-search placeholder="Search titles and facts" aria-label="Search the library" value="' + esc(state.libraryQuery || "") + '">';
  strip += '<span class="lib-filters" role="group" aria-label="Show">' + chip("all", "All", null) + chip("page", "Pages", counts.page) + chip("fact", "Facts", counts.fact) + chip("clip", "Clips", counts.clip) + chip("file", "Files", counts.file) + "</span>";
  strip += '<span class="lib-views" role="group" aria-label="View">';
  strip += '<button type="button" class="lib-chip lib-view' + (mapOn && !state.libraryMatrix ? " on" : "") + '" data-lib-map aria-pressed="' + (mapOn && !state.libraryMatrix) + '">Map</button>';
  strip += '<button type="button" class="lib-chip lib-view' + (state.libraryMatrix ? " on" : "") + '" data-lib-matrix aria-pressed="' + !!state.libraryMatrix + '" title="Matrix mode (m)">Matrix</button></span>';
  if (counters.shown < counters.total) strip += '<span class="dim">' + counters.shown + " of " + counters.total + " pages in this squad's slice</span>";
  var clipCount = snapshot && snapshot.shared && snapshot.shared.clips;
  if (clipCount && clipCount.shown < clipCount.total) strip += '<span class="dim">Newest ' + clipCount.shown + " of " + clipCount.total + " clips</span>";
  if (state.libraryError) strip += '<span class="warn">' + esc(state.libraryError) + "</span>";
  strip += "</div>";
  if (rawTotal) {
    strip += '<div class="lib-rawline"><span class="dim">' + rawTotal + " raw memory note" + (rawTotal === 1 ? "" : "s") + (showRaw ? " shown" : " hidden") + '</span><button type="button" class="lib-textbtn" data-lib-raw="1">' + (showRaw ? "Hide" : "Show") + "</button></div>";
  }
  var scene = mapOn ? libraryScene() : null;
  var space = "";
  if (mapOn) {
    space =
      '<div class="lib-space-wrap">' + (state.libraryMatrix ? '<canvas id="lib-rain" aria-hidden="true"></canvas>' : "") +
      '<canvas id="lib-space" tabindex="0" aria-label="' + esc(scene ? libraryCanvasLabel(scene) : "Library map") + '"></canvas>' +
      (scene ? libraryHudMarkup(scene) + libraryNodeListMarkup(scene) : "") + "</div>";
  }
  var adapterId = (snapshot && snapshot.memoryAdapter) || "knowledge";
  var adapterLabel = adapterId === "obsidian-vault" ? "Obsidian Vault" : adapterId === "sqlite-markdown" ? "SQLite + Markdown" : adapterId === "openclaw-canonical" ? "OpenClaw Canonical" : "OpenClaw Knowledge";
  var tagsList = (snapshot && snapshot.tags) || [];
  var statusBar =
    '<div class="lib-status-bar">' +
    '<span class="chip lo">Adapter: ' + esc(adapterLabel) + "</span>" +
    (snapshot && snapshot.vaultPath ? '<code class="lib-vault-pill" title="' + esc(snapshot.vaultPath) + '">' + esc(snapshot.vaultPath) + "</code>" : "") +
    '<span class="dim">' + counts.page + " pages · " + counts.fact + " facts · " + counts.clip + " clips · " + counts.file + " files · " + tagsList.length + " tags</span>" +
    "</div>";
  var scopeFilter = state.libraryScope || "all";
  var activeTag = state.libraryTag || "";
  function scopeChip(id, label) {
    var on = scopeFilter === id;
    return '<button type="button" class="lib-chip' + (on ? " on" : "") + '" data-lib-scope="' + id + '" aria-pressed="' + on + '">' + label + '</button>';
  }
  var scopeBar =
    '<div class="lib-facets">' +
    '<span class="lib-filters" role="group" aria-label="Scope">' +
    scopeChip("all", "All scopes") + scopeChip("shared", "Shared context") + scopeChip("member", "Member memory") + "</span>" +
    (tagsList.length || activeTag
      ? '<span class="lib-tag-row" role="group" aria-label="Tags">' +
        tagsList.slice(0, 12).map(function (entry) {
          var on = activeTag === entry.tag;
          return '<button type="button" class="lib-tag-pill' + (on ? " on" : "") + '" data-lib-tag="' + esc(entry.tag) + '" aria-pressed="' + on + '">#' + esc(entry.tag) + ' <b>' + entry.count + "</b></button>";
        }).join("") +
        (activeTag ? '<button type="button" class="lib-textbtn" data-lib-tag="">Clear tag</button>' : "") +
        "</span>"
      : "") +
    "</div>";
  var left;
  if (!snapshot) {
    left = '<div class="dim lib-empty">' + (state.libraryError ? "The library could not load." : "Loading the library…") + "</div>";
  } else {
    var groups = libraryListGroups(all, type, state.libraryQuery, showRaw);
    if (scopeFilter !== "all" || activeTag) {
      var filteredGroups = [];
      for (var gf = 0; gf < groups.length; gf++) {
        var isSharedGrp = groups[gf].owner === "squad" || groups[gf].owner === "shared";
        if (scopeFilter === "shared" && !isSharedGrp) continue;
        if (scopeFilter === "member" && isSharedGrp) continue;
        var keptItems = groups[gf].items;
        if (activeTag) {
          keptItems = [];
          for (var ki = 0; ki < groups[gf].items.length; ki++) {
            var cand = groups[gf].items[ki];
            var hit = false;
            if (cand.kind === "fact") {
              hit = (cand.ref.tags || []).indexOf(activeTag) !== -1;
            } else if (cand.kind === "page" && snapshot.wiki && snapshot.wiki.ok) {
              var pgs = snapshot.wiki.data.pages || [];
              for (var pi = 0; pi < pgs.length; pi++) {
                if (pgs[pi].path === cand.ref && pgs[pi].tags && pgs[pi].tags.indexOf(activeTag) !== -1) hit = true;
              }
            }
            if (hit) keptItems.push(cand);
          }
        }
        if (keptItems.length) filteredGroups.push({ owner: groups[gf].owner, label: groups[gf].label, raw: groups[gf].raw, items: keptItems });
      }
      groups = filteredGroups;
    }
    var savedTotal = all.length - rawTotal;
    left = savedTotal ? "" : '<div class="dim lib-empty">Nothing saved yet. Facts the squad learns and files it shares show up here.</div>';
    if (!groups.length) {
      if (savedTotal) left = '<div class="dim lib-empty">Nothing matches.</div>';
    } else {
      for (var g = 0; g < groups.length; g++) {
        left += '<div class="lib-group' + (groups[g].raw ? " raw" : "") + '"><div class="lib-owner">' + esc(groups[g].label) + ' <span class="dim">' + groups[g].items.length + "</span></div>";
        for (var r = 0; r < groups[g].items.length; r++) left += libraryRowMarkup(groups[g].items[r], state.librarySel);
        left += "</div>";
      }
    }
  }
  var reader = '<article id="lib-rail" class="panel lib-reader">' + libraryReaderHtml(all) + "</article>";
  var store = libraryStoreLine();
  return viewHead("Library", "Notes, facts and files the squad can find again." + (store ? " " + store + "." : "")) + libraryHeaderMarkup(snapshot) + statusBar + strip + scopeBar + space + '<div class="lib-grid"><div class="lib-list" role="list">' + left + "</div>" + reader + "</div>";
}

/** Replaces the LIBRARY markup and restores focus and scroll, keeping #lib-space alive when unchanged. */
export function renderLibraryInto(section) {
  var active = document.activeElement;
  var searchFocused = !!(active && active.matches && active.matches("[data-lib-search]"));
  var caret = searchFocused && typeof active.selectionStart === "number" ? active.selectionStart : 0;
  var rowKey = active && active.getAttribute ? active.getAttribute("data-lib-item") : null;
  var nodeKey = active && active.getAttribute ? active.getAttribute("data-lib-node") : null;
  var cameraKey = active && active.getAttribute ? active.getAttribute("data-lib-cam") : null;
  var chipKey = active && active.getAttribute ? active.getAttribute("data-lib-type") : null;
  var scopeKey = active && active.getAttribute ? active.getAttribute("data-lib-scope") : null;
  var tagKey = active && active.getAttribute ? active.getAttribute("data-lib-tag") : null;
  var fieldAttr = active && active.hasAttribute && active.hasAttribute("data-clip-field") ? "data-clip-field" : "data-f";
  var fieldKey = active && section.contains(active) ? active.getAttribute(fieldAttr) : null;
  var fieldCaret = fieldKey && typeof active.selectionStart === "number" ? [active.selectionStart, active.selectionEnd] : null;
  var canvasFocused = !!(active && active.id === "lib-space");
  var rawFocused = !!(active && active.matches && active.matches("[data-lib-raw]"));
  var listScroll = section.querySelector(".lib-list");
  var scrollTop = listScroll ? listScroll.scrollTop : 0;
  var readerScroll = section.querySelector(".lib-reader");
  var readerScrollTop = readerScroll ? readerScroll.scrollTop : 0;
  var prevWrap = section.querySelector(".lib-space-wrap");
  var prevCanvas = prevWrap && prevWrap.querySelector("#lib-space");
  var prevHasRain = !!(prevWrap && prevWrap.querySelector("#lib-rain"));
  var reuseSpace = !!(prevCanvas && libraryMapOn() && prevHasRain === !!state.libraryMatrix);
  var prevOverlays = reuseSpace ? prevWrap.innerHTML : "";
  libraryApplyMatrixStyle(section, !!state.libraryMatrix);
  section.innerHTML = renderLibrary();
  if (reuseSpace) {
    var newWrap = section.querySelector(".lib-space-wrap");
    if (newWrap && newWrap.parentNode) {
      var newCanvas = newWrap.querySelector("#lib-space");
      var nextLabel = newCanvas && newCanvas.getAttribute("aria-label");
      var nextOverlays = newWrap.innerHTML;
      if (nextLabel !== null && nextLabel !== undefined) prevCanvas.setAttribute("aria-label", nextLabel);
      if (nextOverlays !== prevOverlays && !canvasFocused) {
        var nodes = Array.prototype.slice.call(prevWrap.childNodes);
        for (var ni = 0; ni < nodes.length; ni++) {
          if (nodes[ni] !== prevCanvas && nodes[ni].id !== "lib-rain") prevWrap.removeChild(nodes[ni]);
        }
        var freshNodes = Array.prototype.slice.call(newWrap.childNodes);
        for (var fi = 0; fi < freshNodes.length; fi++) {
          if (freshNodes[fi].id !== "lib-space" && freshNodes[fi].id !== "lib-rain") prevWrap.appendChild(freshNodes[fi]);
        }
      }
      newWrap.parentNode.replaceChild(prevWrap, newWrap);
    }
  }
  var list = section.querySelector(".lib-list");
  if (list) list.scrollTop = scrollTop;
  var reader = section.querySelector(".lib-reader");
  if (reader && readerScrollTop) reader.scrollTop = readerScrollTop;
  libraryMaybeDecrypt();
  if (canvasFocused) {
    var canvasEl = document.getElementById("lib-space");
    if (canvasEl) canvasEl.focus({ preventScroll: true });
  }
  if (searchFocused) {
    var input = section.querySelector("[data-lib-search]");
    if (input) {
      input.focus();
      if (typeof input.setSelectionRange === "function") input.setSelectionRange(caret, caret);
    }
  } else if (fieldKey) {
    var field = section.querySelector("[" + fieldAttr + '="' + CSS.escape(fieldKey) + '"]');
    if (field) {
      field.focus();
      if (fieldCaret) field.setSelectionRange(fieldCaret[0], fieldCaret[1]);
    }
  } else if (nodeKey) {
    var nodeEl = section.querySelector('[data-lib-node="' + CSS.escape(nodeKey) + '"]');
    if (nodeEl) nodeEl.focus();
  } else if (cameraKey) {
    var cameraButton = section.querySelector('[data-lib-cam="' + CSS.escape(cameraKey) + '"]');
    if (cameraButton) cameraButton.focus({ preventScroll: true });
  } else if (rowKey) {
    var row = section.querySelector('[data-lib-item="' + CSS.escape(rowKey) + '"]');
    if (row) row.focus();
  } else if (chipKey) {
    var chipEl = section.querySelector('[data-lib-type="' + CSS.escape(chipKey) + '"]');
    if (chipEl) chipEl.focus();
  } else if (scopeKey !== null) {
    var scopeEl = section.querySelector('[data-lib-scope="' + CSS.escape(scopeKey) + '"]');
    if (scopeEl) scopeEl.focus({ preventScroll: true });
  } else if (tagKey !== null) {
    var tagEl = section.querySelector('[data-lib-tag="' + CSS.escape(tagKey) + '"]');
    if (tagEl) tagEl.focus({ preventScroll: true });
  } else if (rawFocused) {
    var rawEl = section.querySelector("[data-lib-raw]");
    if (rawEl) rawEl.focus();
  }
}

/** Loads the snapshot on demand and draws the map while it is shown. */
export function libraryAfterRender() {
  var mapOn = state.view === "#library" && libraryMapOn();
  if (!mapOn && state.libraryRaf) {
    cancelAnimationFrame(state.libraryRaf);
    state.libraryRaf = null;
  }
  if (state.view !== "#library") {
    state.libraryError = null;
    return;
  }
  if (!state.libraryRead && !state.libraryError && (!state.library || state.libraryStale)) {
    void loadLibrary();
  }
  if (mapOn) libraryKick();
}
/** Schedules one frame when none is pending, and watches the canvas for resizes. A static scene
 * (reduced motion, or a skin with motion off) is redrawn only through this. */
export function libraryKick() {
  if (state.view !== "#library" || !libraryMapOn()) return;
  var cv = document.getElementById("lib-space");
  if (cv && state.libraryObserved !== cv && typeof ResizeObserver === "function") {
    if (state.libraryRO) state.libraryRO.disconnect();
    state.libraryRO = new ResizeObserver(function () { libraryKick(); });
    state.libraryRO.observe(cv);
    state.libraryObserved = cv;
  }
  if (!state.libraryRaf) state.libraryRaf = requestAnimationFrame(drawSpace);
}

/** Fetches the LIBRARY snapshot for the current squad. */
async function loadLibrary() {
  var request = {};
  state.libraryRead = request;
  state.libraryStale = false;
  try {
    var r = await fetch(location.pathname + "?library=1" + squadQuery() + "&token=" + encodeURIComponent(SNAPSHOT.readToken || ""), { credentials: "include" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    var library = await r.json();
    if (state.libraryRead !== request) return;
    if (!state.libraryStale) state.library = library;
  } catch (e) {
    if (state.libraryRead !== request) return;
    if (!state.libraryStale) state.libraryError = String((e && e.message) || e);
    state.libraryStale = true;
  }
  state.libraryRead = null;
  if (state.view === "#library") render();
}
/** Invalidates the cached snapshot after a write. The visible view reloads once any pending read ends. */
export function libraryReloadNow() {
  state.libraryStale = true;
  state.libraryError = null;
  render();
}

/** Opens a row in the reader: a fact renders from the snapshot at once; a page or file fetches its
 * body, and an answer that arrives after the operator opened something else is dropped. */
export async function openLibraryItem(key) {
  state.librarySel = key;
  if (state.libraryDecrypt && state.libraryDecrypt.raf) cancelAnimationFrame(state.libraryDecrypt.raf);
  state.libraryDecrypt = null;
  var item = librarySelectedItem(libraryItems(state.library));
  if (!item || item.kind === "fact") {
    state.libraryDoc = null;
    renderLibraryReader();
    return;
  }
  var pending = { key: key, loading: true };
  state.libraryDoc = pending;
  renderLibraryReader();
  var param = item.kind === "page" ? "&page=" + encodeURIComponent(item.ref) : "&file=" + encodeURIComponent(item.ref);
  var doc;
  try {
    var r = await fetch(location.pathname + "?library=1" + squadQuery() + "&token=" + encodeURIComponent(SNAPSHOT.readToken || "") + param, { credentials: "include" });
    var json = await r.json();
    doc = json && json.ok ? { key: key, body: json.body, clip: json.clip } : { key: key, error: (json && json.errors && json.errors[0]) || "HTTP " + r.status };
  } catch (e) {
    doc = { key: key, error: String((e && e.message) || e) };
  }
  if (state.libraryDoc !== pending || state.librarySel !== key) return;
  state.libraryDoc = doc;
  renderLibraryReader();
}
/** Kept for the map's Enter/OPEN path: opens a wiki page by its vault path. */
export function openLibraryPage(path) {
  return openLibraryItem("page:" + path);
}

/** Re-renders the reader and the list's selection mark in place, leaving scroll and focus alone. */
export function renderLibraryReader() {
  var rail = document.getElementById("lib-rail");
  if (rail) rail.innerHTML = libraryReaderHtml(libraryItems(state.library));
  libraryMaybeDecrypt();
  libraryKick();
  var rows = document.querySelectorAll("#view-library [data-lib-item]");
  for (var i = 0; i < rows.length; i++) {
    var on = rows[i].getAttribute("data-lib-item") === state.librarySel;
    rows[i].classList.toggle("sel", on);
    if (on) rows[i].setAttribute("aria-current", "true");
    else rows[i].removeAttribute("aria-current");
  }
}
/** Redraws the reader panel. */
export function renderLibraryRail() {
  renderLibraryReader();
}

/** Counters strip: fact totals, pages by kind (wiki-degraded snapshots contribute none), and the
 * wiki's own shown/total/skipped bookkeeping. A null snapshot is all zeros. */
