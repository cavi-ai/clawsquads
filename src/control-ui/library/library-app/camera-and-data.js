import { state } from "../../panel/panel-app/core/01-squad-query.js";
import { displayNameOf } from "../../panel/panel-app/journey/03-card-retry-button.js";
/** Lazily creates (and returns) the orbit camera state: yaw/pitch/zoom plus the canvas's last
 * known backing-store size in device pixels, used by projectPoint(). */
export function libraryCamera() {
  if (!state.libraryCam) state.libraryCam = { yaw: 0.5, pitch: 0.85, zoom: 1, w: 0, h: 0 };
  return state.libraryCam;
}
/** Zoom stays between 0.5 and 2.5, tilt between 0.25 and 1.35 rad. */
export function libraryClampZoom(z) {
  return Math.max(0.5, Math.min(2.5, z));
}
export function libraryClampPitch(p) {
  return Math.max(0.25, Math.min(1.35, p));
}
export function libraryResetCamera() {
  var cam = libraryCamera();
  cam.yaw = 0.5;
  cam.pitch = 0.85;
  cam.zoom = 1;
}

/** Every page, fact, clip, and shared file in the LIBRARY snapshot as one flat list of rows. A page
 * belongs to its one agent, or to the squad when it names several or none; a fact belongs to its
 * memory scope; a clip and a file belong to the shared dir. A clip row carries its title, and its
 * site and tags as the detail the search reads. A source page that names agents is a raw memory
 * note (the host's automatic import): raw is true and its title loses the "Memory Bridge (...): " lead.
 * Every row carries tags (string[]; a plain file has none), so one tag filter reads every kind alike. Pure. */
export function libraryItems(snapshot) {
  var items = [];
  if (!snapshot) return items;
  var pages = snapshot.wiki && snapshot.wiki.ok ? snapshot.wiki.data.pages : [];
  for (var i = 0; i < pages.length; i++) {
    var pg = pages[i];
    var owner = pg.agentIds && pg.agentIds.length === 1 ? pg.agentIds[0] : "squad";
    var raw = pg.kind === "source" && !!(pg.agentIds && pg.agentIds.length);
    var title = pg.title || pg.path;
    if (raw) title = String(title).replace(/^Memory Bridge \([^)]*\):\s*/, "") || pg.path;
    items.push({ kind: "page", key: "page:" + pg.path, title: title, sub: pg.kind, owner: owner, updatedAt: pg.updatedAt, ref: pg.path, raw: raw, tags: libraryTags(pg.tags) });
  }
  var scopes = (snapshot.memory && snapshot.memory.scopes) || [];
  for (var s2 = 0; s2 < scopes.length; s2++) {
    var facts = scopes[s2].facts || [];
    for (var f = 0; f < facts.length; f++) {
      var fact = facts[f];
      var factTags = libraryTags(fact.tags);
      items.push({ kind: "fact", key: "fact:" + scopes[s2].label + ":" + (fact.id || s2 + ":" + f), title: fact.text, sub: factTags.join(", "), owner: scopes[s2].label, updatedAt: fact.updatedAt, ref: fact, raw: false, tags: factTags });
    }
  }
  var files = librarySharedFiles(snapshot);
  for (var k = 0; k < files.length; k++) {
    var cm = files[k].clip;
    if (cm) {
      var site = String(cm.source).replace(/^https?:\/\//i, "").split("/")[0];
      var clipTags = libraryTags(cm.tags);
      items.push({ kind: "clip", key: "file:" + files[k].name, title: cm.title || files[k].name, sub: [site].concat(clipTags).join(" · "), owner: "shared", updatedAt: files[k].mtime, ref: files[k].name, raw: false, tags: clipTags });
      continue;
    }
    items.push({ kind: "file", key: "file:" + files[k].name, title: files[k].name, sub: files[k].bytes + " bytes", owner: "shared", updatedAt: files[k].mtime, ref: files[k].name, raw: false, tags: [] });
  }
  return items;
}
/** A tag list as strings, empty when absent or not a list. Pure. */
function libraryTags(tags) {
  return Array.isArray(tags) ? tags.map(String) : [];
}
export function librarySharedFiles(snapshot) {
  var files = snapshot && snapshot.shared && snapshot.shared.files;
  return Array.isArray(files) ? files.filter(function (file) { return file && file.kind === "file" && !file.hidden; }) : [];
}
/** Rows of one type ("all" keeps every type) whose title, detail, or owner contains query,
 * case-insensitively. Pure. */
function filterLibraryItems(items, type, query) {
  var q = String(query || "").toLowerCase();
  var out = [];
  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    if (type && type !== "all" && it.kind !== type) continue;
    if (q && (String(it.title) + " " + String(it.sub || "") + " " + it.owner).toLowerCase().indexOf(q) === -1) continue;
    out.push(it);
  }
  return out;
}
/** Rows grouped by owner: the squad first, then the shared dir, then every other owner by name;
 * inside a group, most recently updated first. Pure.
 * @returns {{ owner: any, label: string, raw?: boolean, items: any[] }[]} */
function groupLibraryItems(items) {
  var byOwner = {};
  var owners = [];
  for (var i = 0; i < items.length; i++) {
    var o = items[i].owner;
    if (!byOwner[o]) { byOwner[o] = []; owners.push(o); }
    byOwner[o].push(items[i]);
  }
  function rank(o) { return o === "squad" ? 0 : o === "shared" ? 1 : 2; }
  owners.sort(function (x, y) { return rank(x) - rank(y) || (x < y ? -1 : x > y ? 1 : 0); });
  var groups = [];
  for (var g = 0; g < owners.length; g++) {
    var list = byOwner[owners[g]].slice().sort(function (x, y) {
      return String(y.updatedAt || "").localeCompare(String(x.updatedAt || ""));
    });
    groups.push({ owner: owners[g], label: owners[g] === "squad" ? "Squad" : owners[g] === "shared" ? "Shared files" : displayNameOf(owners[g]), items: list });
  }
  return groups;
}
/** The rows the list and map show: every row when showRaw, else only the saved ones. Pure. */
export function libraryShownItems(items, showRaw) {
  if (showRaw) return items;
  var out = [];
  for (var i = 0; i < items.length; i++) if (!items[i].raw) out.push(items[i]);
  return out;
}
/** The list's groups for a type and query: the saved groups, then (when showRaw) the raw memory groups headed "Raw memory · <name>". Pure. */
export function libraryListGroups(all, type, query, showRaw) {
  var kept = filterLibraryItems(all, type, query);
  var saved = [];
  var raw = [];
  for (var i = 0; i < kept.length; i++) (kept[i].raw ? raw : saved).push(kept[i]);
  var groups = groupLibraryItems(saved);
  if (showRaw) {
    var rg = groupLibraryItems(raw);
    for (var g = 0; g < rg.length; g++) {
      rg[g].label = "Raw memory · " + rg[g].label;
      rg[g].raw = true;
      groups.push(rg[g]);
    }
  }
  return groups;
}
/** Inline markdown on already-escaped text: code spans, bold, italic, wiki links (a button that
 * opens that page in the reader), and [text](url) links shown as text plus the address, since the
 * sandboxed frame cannot navigate anywhere. */
