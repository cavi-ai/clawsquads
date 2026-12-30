import { SNAPSHOT, ago, state } from "../../panel/panel-app/core/01-squad-query.js";
import { parseHash } from "../../panel/panel-app/squad/04b-empty-catalog.js";
import { post } from "../../panel/panel-app/core/11-read-form.js";
import { render } from "../../panel/panel-app/drawers/12-first-drawer-control.js";
import { hashWithWf } from "../../panel/panel-app/core/13b-on-browse-click.js";
import { libraryCamera, libraryClampPitch, libraryClampZoom, libraryResetCamera } from "./camera-and-data.js";
import { libraryScene } from "./scene-layout.js";
import { libraryKick, libraryMapOn, libraryReloadNow, openLibraryItem, openLibraryPage, renderLibraryInto, renderLibraryRail, renderLibraryReader } from "./reader-and-render.js";
import { libraryReducedMotion, libraryToggleMatrix } from "./projection-and-matrix.js";
import { libraryHitTest } from "./canvas-draw.js";
function libraryChooseNode(id) {
  var scene = libraryScene();
  var node = scene ? scene.byId[id] : null;
  if (!node) return;
  if (node.kind === "moon") void openLibraryItem(id);
  else librarySelect(id);
}
/** Selects the sun or a planet: the hash carries the selection (so a reload or a shared link lands on it),
 * but only the reader re-renders — a full render() would tear the canvas down mid-frame. A host that
 * refuses replaceState falls back to the hash change, which the hashchange listener turns into a full render. */
function librarySelect(bodyId) {
  state.librarySel = null;
  state.libraryDoc = null;
  if (state.libraryDecrypt && state.libraryDecrypt.raf) cancelAnimationFrame(state.libraryDecrypt.raf);
  state.libraryDecrypt = null;
  var hash = hashWithWf("#library/lib=" + encodeURIComponent(bodyId));
  try {
    history.replaceState(null, "", hash);
  } catch (e) {
    location.hash = hash;
    return;
  }
  parseHash();
  renderLibraryRail();
}

/** ISO timestamp to "ago" text via the shared ago(ms) helper — Date.parse of an unparsable string
 * is NaN, which ago() already renders as "—". */
export function agoIso(iso) {
  return ago(Date.parse(iso));
}

document.addEventListener("keydown", function (ev) {
  if (state.view !== "#library") return;
  var inDrawer = ev.target && ev.target.closest && ev.target.closest("#drawer");
  if (inDrawer) return;
  var isSearch = ev.target && ev.target.matches && ev.target.matches("[data-lib-search]");
  if (isSearch) {
    if (ev.key === "Escape") ev.target.blur();
    if (ev.key === "ArrowDown") {
      var firstRow = document.querySelector("#view-library [data-lib-item]");
      if (firstRow) { ev.preventDefault(); firstRow.focus(); }
    }
    return;
  }
  var row = ev.target && ev.target.closest && ev.target.closest("[data-lib-item]");
  if (row && (ev.key === "ArrowDown" || ev.key === "ArrowUp")) {
    ev.preventDefault();
    var rows = Array.prototype.slice.call(document.querySelectorAll("#view-library [data-lib-item]"));
    var at = rows.indexOf(row) + (ev.key === "ArrowDown" ? 1 : -1);
    if (rows[at]) rows[at].focus();
    return;
  }
  var inView = !!(ev.target && ev.target.closest && ev.target.closest("#view-library"));
  if (ev.key === "Escape" && inView && state.librarySel) {
    state.librarySel = null;
    state.libraryDoc = null;
    renderLibraryReader();
    return;
  }
  var typing = ev.target && ev.target.closest && ev.target.closest("input, textarea, select, [contenteditable]");
  if ((ev.key === "m" || ev.key === "M") && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !typing && (inView || ev.target === document.body)) {
    ev.preventDefault();
    libraryToggleMatrix();
    return;
  }
  if (ev.key === "/" && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !typing && (inView || ev.target === document.body)) {
    ev.preventDefault();
    var input = document.querySelector("[data-lib-search]");
    if (input) input.focus();
    return;
  }
  // The map's own keys (arrows orbit, +/- zoom) apply only while the canvas has focus; every node is
  // also a hidden button, so Tab and Enter reach them without the canvas.
  if (!(ev.target && ev.target.id === "lib-space")) return;
  var cam = libraryCamera();
  var keyMoved = true;
  if (ev.key === "ArrowLeft") cam.yaw -= 0.15;
  else if (ev.key === "ArrowRight") cam.yaw += 0.15;
  else if (ev.key === "ArrowUp") cam.pitch = libraryClampPitch(cam.pitch - 0.1);
  else if (ev.key === "ArrowDown") cam.pitch = libraryClampPitch(cam.pitch + 0.1);
  else if (ev.key === "+" || ev.key === "=") cam.zoom = libraryClampZoom(cam.zoom * 1.15);
  else if (ev.key === "-") cam.zoom = libraryClampZoom(cam.zoom / 1.15);
  else keyMoved = false;
  if (keyMoved) {
    ev.preventDefault();
    libraryKick();
  }
});

document.addEventListener("input", function (ev) {
  if (ev.target && ev.target.matches && ev.target.matches("[data-lib-search]")) {
    state.libraryQuery = ev.target.value;
    var section = document.getElementById("view-library");
    if (section) renderLibraryInto(section);
    libraryKick();
  }
});

document.addEventListener("click", function (ev) {
  if (state.view !== "#library") return;
  var rowBtn = ev.target.closest && ev.target.closest("[data-lib-item]");
  if (rowBtn) {
    void openLibraryItem(rowBtn.getAttribute("data-lib-item"));
    return;
  }
  var chipBtn = ev.target.closest && ev.target.closest("[data-lib-type]");
  if (chipBtn) {
    state.libraryType = chipBtn.getAttribute("data-lib-type");
    var sectionT = document.getElementById("view-library");
    if (sectionT) renderLibraryInto(sectionT);
    libraryKick();
    var listEl = document.querySelector("#view-library .lib-list");
    if (listEl && listEl.scrollIntoView) listEl.scrollIntoView({ behavior: libraryReducedMotion() ? "auto" : "smooth", block: "start" });
    return;
  }
  var scopeBtn = ev.target.closest && ev.target.closest("[data-lib-scope]");
  if (scopeBtn) {
    state.libraryScope = scopeBtn.getAttribute("data-lib-scope") || "all";
    var sectionS = document.getElementById("view-library");
    if (sectionS) renderLibraryInto(sectionS);
    return;
  }
  var tagBtn = ev.target.closest && ev.target.closest("[data-lib-tag]");
  if (tagBtn) {
    var nextTag = tagBtn.getAttribute("data-lib-tag") || "";
    state.libraryTag = state.libraryTag === nextTag ? "" : nextTag;
    var sectionG = document.getElementById("view-library");
    if (sectionG) renderLibraryInto(sectionG);
    return;
  }
  var rawBtn = ev.target.closest && ev.target.closest("[data-lib-raw]");
  if (rawBtn) {
    state.libraryRaw = !state.libraryRaw;
    var sectionR = document.getElementById("view-library");
    if (sectionR) renderLibraryInto(sectionR);
    libraryKick();
    return;
  }
  var mapBtn = ev.target.closest && ev.target.closest("[data-lib-map]");
  if (mapBtn) {
    // From Matrix mode, Map goes back to the plain map; otherwise it shows or hides the map.
    if (state.libraryMatrix) {
      state.libraryMatrix = false;
      state.libraryMap = true;
      state.libraryRain = null;
    } else {
      state.libraryMap = !libraryMapOn();
    }
    render();
    return;
  }
  var matrixBtn = ev.target.closest && ev.target.closest("[data-lib-matrix]");
  if (matrixBtn) {
    libraryToggleMatrix();
    return;
  }
  var wikiLink = ev.target.closest && ev.target.closest("[data-lib-open-title]");
  if (wikiLink) {
    var target = String(wikiLink.getAttribute("data-lib-open-title")).toLowerCase();
    var pagesNow = state.library && state.library.wiki && state.library.wiki.ok ? state.library.wiki.data.pages : [];
    var from = pagesNow.find(function (page) { return "page:" + page.path === state.librarySel; });
    for (var p = 0; p < pagesNow.length; p++) {
      var page = pagesNow[p];
      if (from && page.vaultAgentId !== from.vaultAgentId) continue;
      var pth = (page.vaultAgentId ? page.path.slice(page.vaultAgentId.length + 1) : page.path).toLowerCase();
      var bare = pth.replace(/\.md$/, "");
      if (String(page.title).toLowerCase() === target || pth === target || bare === target || bare.split("/").pop() === target) {
        void openLibraryPage(page.path);
        return;
      }
    }
    return;
  }
  var openBtn = ev.target.closest && ev.target.closest("[data-lib-open]");
  if (openBtn) {
    void openLibraryPage(openBtn.dataset.libOpen);
    return;
  }
  var forgetBtn = ev.target.closest && ev.target.closest("[data-lib-forget]");
  if (forgetBtn) {
    var factId = forgetBtn.getAttribute("data-lib-forget");
    if (!factId || forgetBtn.disabled) return;
    var key = state.librarySel;
    forgetBtn.disabled = true;
    void post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "memory-forget", args: { id: factId } }, "library").then(function (body) {
      if (!body || !body.ok) {
        forgetBtn.disabled = false;
        return;
      }
      if (state.librarySel === key) state.librarySel = "";
      libraryReloadNow();
    });
    return;
  }
  var camBtn = ev.target.closest && ev.target.closest("[data-lib-cam]");
  if (camBtn) {
    var how = camBtn.getAttribute("data-lib-cam");
    var camNow = libraryCamera();
    if (how === "in") camNow.zoom = libraryClampZoom(camNow.zoom * 1.2);
    else if (how === "out") camNow.zoom = libraryClampZoom(camNow.zoom / 1.2);
    else libraryResetCamera();
    libraryKick();
    return;
  }
  var nodeBtn = ev.target.closest && ev.target.closest("[data-lib-node]");
  if (nodeBtn) {
    libraryChooseNode(nodeBtn.getAttribute("data-lib-node"));
    return;
  }
  var canvas = ev.target.closest && ev.target.closest("#lib-space");
  if (canvas) {
    var drag = state.libraryPtr;
    if (drag && drag.moved >= 5) {
      drag.moved = 0;
      return;
    }
    var rect = canvas.getBoundingClientRect();
    var id = libraryHitTest(ev.clientX - rect.left, ev.clientY - rect.top);
    if (id) libraryChooseNode(id);
  }
});
document.addEventListener("pointerdown", function (ev) {
  var cv = ev.target.closest && ev.target.closest("#lib-space");
  if (!cv || state.view !== "#library") return;
  var d = state.libraryPtr || (state.libraryPtr = { pts: {}, moved: 0, pinch: 0 });
  d.pts[ev.pointerId] = { x: ev.clientX, y: ev.clientY };
  d.moved = 0;
  var ids = Object.keys(d.pts);
  if (ids.length === 2) d.pinch = Math.hypot(d.pts[ids[0]].x - d.pts[ids[1]].x, d.pts[ids[0]].y - d.pts[ids[1]].y);
  if (cv.setPointerCapture) {
    try { cv.setPointerCapture(ev.pointerId); } catch (e) { /* capture is best effort */ }
  }
});
document.addEventListener("pointermove", function (ev) {
  var cv = ev.target.closest && ev.target.closest("#lib-space");
  var d = state.libraryPtr;
  if (d && d.pts[ev.pointerId]) {
    var cam = libraryCamera();
    var prev = d.pts[ev.pointerId];
    var ids = Object.keys(d.pts);
    if (ids.length === 1) {
      cam.yaw += (ev.clientX - prev.x) * 0.008;
      cam.pitch = libraryClampPitch(cam.pitch + (ev.clientY - prev.y) * 0.006);
      d.moved += Math.abs(ev.clientX - prev.x) + Math.abs(ev.clientY - prev.y);
    }
    d.pts[ev.pointerId] = { x: ev.clientX, y: ev.clientY };
    if (ids.length === 2) {
      var dist = Math.hypot(d.pts[ids[0]].x - d.pts[ids[1]].x, d.pts[ids[0]].y - d.pts[ids[1]].y);
      if (d.pinch > 0 && dist > 0) cam.zoom = libraryClampZoom(cam.zoom * (dist / d.pinch));
      d.pinch = dist;
      d.moved += 10;
    }
    libraryKick();
    return;
  }
  if (!cv || state.view !== "#library") return;
  var rect = cv.getBoundingClientRect();
  var hit = libraryHitTest(ev.clientX - rect.left, ev.clientY - rect.top);
  cv.style.cursor = hit ? "pointer" : "grab";
  if ((state.libraryHover || null) !== hit) {
    state.libraryHover = hit;
    libraryKick();
  }
});
function libraryPointerEnd(ev) {
  var d = state.libraryPtr;
  if (d && d.pts[ev.pointerId]) delete d.pts[ev.pointerId];
}
document.addEventListener("pointerup", libraryPointerEnd);
document.addEventListener("pointercancel", libraryPointerEnd);
document.addEventListener("pointerout", function (ev) {
  if (ev.target && ev.target.id === "lib-space" && state.libraryHover) {
    state.libraryHover = null;
    libraryKick();
  }
});
document.addEventListener("wheel", function (ev) {
  if (!ev.altKey || ev.ctrlKey || ev.metaKey || !ev.deltaY) return;
  if (state.view !== "#library" || !(ev.target.closest && ev.target.closest("#lib-space"))) return;
  ev.preventDefault();
  var cam = libraryCamera();
  cam.zoom = libraryClampZoom(cam.zoom * (ev.deltaY < 0 ? 1.1 : 1 / 1.1));
  libraryKick();
}, { passive: false });
document.addEventListener("dblclick", function (ev) {
  if (state.view !== "#library" || !(ev.target.closest && ev.target.closest("#lib-space"))) return;
  libraryResetCamera();
  libraryKick();
});
document.addEventListener("focusin", function (ev) {
  var b = ev.target.closest && ev.target.closest("[data-lib-node]");
  state.libraryFocus = b ? b.getAttribute("data-lib-node") : null;
  if (b) libraryKick();
});
document.addEventListener("focusout", function (ev) {
  if (ev.target.closest && ev.target.closest("[data-lib-node]") && state.libraryFocus) {
    state.libraryFocus = null;
    libraryKick();
  }
});
