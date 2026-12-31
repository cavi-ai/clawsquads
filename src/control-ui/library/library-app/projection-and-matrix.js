import { SNAPSHOT, state } from "../../panel/panel-app/core/01-squad-query.js";
import { prefersReducedMotion } from "../../panel/panel-app/core/03-card-actions.js";
import { findMember } from "../../panel/panel-app/squad/04b-empty-catalog.js";
import { avatarLoaded } from "../../panel/panel-app/core/11b-resume-job.js";
import { render } from "../../panel/panel-app/drawers/12-first-drawer-control.js";
import { libraryItems } from "./camera-and-data.js";
import { librarySelectedItem } from "./markup-and-setup.js";
import { libraryKick, librarySelectedNodeId } from "./reader-and-render.js";
import { matrixCluster, matrixDecryptFrame, matrixHash, matrixInitials, matrixRainColumns, matrixRainStep, matrixSeededRandom, matrixStaticField } from "./matrix.js";
export function libraryCounters(snapshot) {
  if (!snapshot) return { facts: 0, factsByScope: [], pagesByKind: {}, shown: 0, total: 0, files: 0 };
  var scopes = (snapshot.memory && snapshot.memory.scopes) || [];
  var facts = 0;
  var factsByScope = [];
  for (var i = 0; i < scopes.length; i++) {
    var n = scopes[i].facts ? scopes[i].facts.length : 0;
    facts += n;
    factsByScope.push({ label: scopes[i].label, n: n });
  }
  var pagesByKind = {};
  var wiki = snapshot.wiki;
  var pages = wiki && wiki.ok ? wiki.data.pages : [];
  for (var j = 0; j < pages.length; j++) {
    var k = pages[j].kind;
    pagesByKind[k] = (pagesByKind[k] || 0) + 1;
  }
  var shown = wiki && wiki.ok ? wiki.data.shown : 0;
  var total = wiki && wiki.ok ? wiki.data.total : 0;
  var files = snapshot.shared && snapshot.shared.files ? snapshot.shared.files.length : 0;
  return { facts: facts, factsByScope: factsByScope, pagesByKind: pagesByKind, shown: shown, total: total, files: files };
}

/** One body's position in orbital space at time t (seconds): angle around its orbit, tilted by its
 * inclination about the x axis, plus its parent's own position when it orbits one. Pure math. */
export function bodyPosition(body, t, byId) {
  var orbit = body.orbit || {};
  var radius = orbit.radius || 0;
  var angle = (orbit.phase || 0) + (orbit.speed || 0) * t;
  var x = radius * Math.cos(angle);
  var zz = radius * Math.sin(angle);
  var incl = orbit.inclination || 0;
  var y = zz * Math.sin(incl);
  var z = zz * Math.cos(incl);
  if (orbit.parent && byId && byId[orbit.parent]) {
    var parentPos = bodyPosition(byId[orbit.parent], t, byId);
    x += parentPos.x;
    y += parentPos.y;
    z += parentPos.z;
  }
  return { x: x, y: y, z: z };
}

/** Rotates a 3D point by the camera's yaw (about y) then pitch (about x) and projects it with a
 * simple perspective divide: the eye sits cam.eye (default 8) orbit units from the sun, cam.unit is the
 * pixel size of one orbit unit at the sun, and cam.sx (default 1) stretches the scene sideways to fill a
 * wide canvas. Pure math, no DOM. */
export function projectPoint(p, cam) {
  var yaw = cam.yaw || 0;
  var pitch = cam.pitch || 0;
  var x1 = p.x * Math.cos(yaw) + p.z * Math.sin(yaw);
  var z1 = -p.x * Math.sin(yaw) + p.z * Math.cos(yaw);
  var y1 = p.y;
  var y2 = y1 * Math.cos(pitch) - z1 * Math.sin(pitch);
  var z2 = y1 * Math.sin(pitch) + z1 * Math.cos(pitch);
  var x2 = x1;
  var unit = cam.unit || 0.7 * Math.min(cam.w, cam.h) / 8;
  var eye = cam.eye || 8;
  var k = (cam.zoom || 1) * unit * eye / (eye + z2);
  return { sx: cam.w / 2 + x2 * k * (cam.sx || 1), sy: cam.h / 2 + y2 * k, depth: z2, scale: k };
}

/** The palette drawSpace paints with, read fresh every frame so a skin switch takes effect
 * immediately; falls back to the arcade tokens if a custom skin ever drops one of these vars. */
export function libraryPalette() {
  var style = getComputedStyle(document.documentElement);
  function tok(name, fallback) {
    var v = style.getPropertyValue(name);
    return v && v.trim() ? v.trim() : fallback;
  }
  return {
    gold: tok("--gold", "#ffd23f"),
    cyan: tok("--cyan", "#29e6ff"),
    ink: tok("--ink", "#f4f1ff"),
    bg: tok("--bg", "#14113f"),
    hot: tok("--hot", "#ff2e88"),
    lime: tok("--lime", "#6cff5c"),
    orange: tok("--orange", "#ff8a3d"),
    dim: tok("--dim", "#9a94c9"),
  };
}

/** True when the scene stays still: the visitor prefers reduced motion or the skin turns its motion off. */
export function libraryReducedMotion() {
  return prefersReducedMotion();
}
/** True when the visitor's system asks for reduced motion: Matrix mode then shows one still field and no decrypt. */
function libraryMatrixStill() {
  return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}
export function libraryMatrixPalette() {
  return { green: "#00ff41", dim: "#008f11", white: "#ffffff", head: "#d8ffd8", deep: "#001a06", plate: "rgba(0, 0, 0, 0.78)", font: '"SF Mono", Menlo, Consolas, "Courier New", monospace' };
}

/** Matrix mode's stylesheet exists only while the mode is on, so turning it off leaves the squad's
 * skin exactly as the panel stylesheet draws it. */
export function libraryApplyMatrixStyle(section, on) {
  var el = document.getElementById("lib-matrix-style");
  if (!on) {
    if (el && el.parentNode) el.parentNode.removeChild(el);
    section.removeAttribute("data-matrix");
    return;
  }
  section.setAttribute("data-matrix", "1");
  if (el) return;
  el = document.createElement("style");
  el.id = "lib-matrix-style";
  var m = libraryMatrixPalette();
  el.textContent =
    "#view-library[data-matrix] .lib-space-wrap { background: #000 !important; border-color: " + m.dim + " !important; box-shadow: inset 0 0 90px rgba(0, 255, 65, 0.10) !important; }" +
    "#view-library[data-matrix] #lib-rain { pointer-events: none; opacity: 0.62; }" +
    "#view-library[data-matrix] .lib-space-wrap::after { content: ''; position: absolute; left: 0; top: 0; width: 100%; height: 100%; pointer-events: none; background: radial-gradient(ellipse at center, rgba(0, 0, 0, 0.78) 0%, rgba(0, 0, 0, 0.42) 46%, rgba(0, 0, 0, 0) 80%); }" +
    "#view-library[data-matrix] .lib-hud-card, #view-library[data-matrix] .lib-hud-cam, #view-library[data-matrix] .lib-hud-legend, #view-library[data-matrix] .lib-hud-hint { background: rgba(0, 0, 0, 0.8) !important; border-color: " + m.dim + " !important; color: " + m.green + " !important; font-family: " + m.font + "; box-shadow: none !important; }" +
    "#view-library[data-matrix] .lib-hud-eyebrow, #view-library[data-matrix] .lib-hud-stats span, #view-library[data-matrix] .lib-hud-btn { color: " + m.green + " !important; }" +
    "#view-library[data-matrix] .lib-strip, #view-library[data-matrix] .lib-row, #view-library[data-matrix] .lib-chip, #view-library[data-matrix] .lib-owner, #view-library[data-matrix] .lib-reader-head h3 { font-family: " + m.font + "; }";
  document.head.appendChild(el);
}

var MATRIX_STEP_MS = 55;
/** Paints the rain on #lib-rain. The canvas holds one pixel per CSS pixel and is never cleared: each
 * step lays a thin black wash over what is there and draws only the glyphs that moved, so trails fade
 * on their own. A canvas the page just made, or one that changed size, starts black with the same
 * columns. A still visitor gets one sparse field. */
function libraryDrawRain(now) {
  var cv = document.getElementById("lib-rain");
  if (!cv) return;
  var rect = cv.getBoundingClientRect();
  var w = Math.max(1, Math.round(rect.width));
  var h = Math.max(1, Math.round(rect.height));
  var still = libraryMatrixStill();
  var rain = state.libraryRain;
  var sized = !!rain && rain.w === w && rain.h === h && rain.still === still;
  var fresh = !sized || rain.cv !== cv;
  if (fresh) {
    cv.width = w;
    cv.height = h;
    var rnd = sized ? rain.rnd : matrixSeededRandom(1337);
    rain = state.libraryRain = { cv: cv, w: w, h: h, still: still, rnd: rnd, last: 0, drawn: false, cols: sized ? rain.cols : still ? [] : matrixRainColumns(w, h, rnd) };
  }
  var rctx = cv.getContext("2d");
  if (!rctx) return;
  var m = libraryMatrixPalette();
  if (fresh) {
    rctx.fillStyle = "#000";
    rctx.fillRect(0, 0, w, h);
  }
  rctx.font = "14px " + m.font;
  rctx.textBaseline = "top";
  if (still) {
    if (rain.drawn) return;
    rain.drawn = true;
    var field = matrixStaticField(w, h, matrixSeededRandom(1337));
    rctx.fillStyle = m.dim;
    for (var s = 0; s < field.length; s++) rctx.fillText(field[s].ch, field[s].x, field[s].y - 16);
    return;
  }
  if (now - rain.last < MATRIX_STEP_MS) return;
  rain.last = now;
  rctx.fillStyle = "rgba(0, 0, 0, 0.075)";
  rctx.fillRect(0, 0, w, h);
  var draws = matrixRainStep(rain.cols, Math.ceil(h / 16), rain.rnd);
  for (var i = 0; i < draws.length; i++) {
    rctx.fillStyle = draws[i].head ? m.head : m.green;
    rctx.fillText(draws[i].ch, draws[i].x, draws[i].y);
  }
}
/** Keeps the rain falling on its own clock while Matrix mode shows, whether or not the scene moves. */
export function libraryRainStart() {
  if (!state.libraryRainRaf) state.libraryRainRaf = requestAnimationFrame(libraryRainFrame);
}
function libraryRainFrame(now) {
  state.libraryRainRaf = 0;
  if (state.view !== "#library" || !state.libraryMatrix || !document.getElementById("lib-rain")) {
    state.libraryRain = null;
    return;
  }
  if (!document.hidden) libraryDrawRain(now);
  if (!(state.libraryRain && state.libraryRain.still)) state.libraryRainRaf = requestAnimationFrame(libraryRainFrame);
}
/** One body in Matrix mode, at the size the map gives it: a black disc with a green edge. The sun
 * holds a cluster of glyphs, a member's planet its initials, and a moon keeps the shape of its kind. */
export function libraryDrawMatrixBody(ctx, node, p, isSel, mp) {
  ctx.lineWidth = node.kind === "moon" ? 1.5 : 2;
  ctx.strokeStyle = isSel ? mp.white : node.raw ? mp.dim : mp.green;
  ctx.fillStyle = node.kind === "moon" ? mp.deep : "#000";
  ctx.beginPath();
  if (node.kind === "moon" && node.itemKind === "fact") {
    ctx.moveTo(p.x, p.y - p.r - 1);
    ctx.lineTo(p.x + p.r + 1, p.y);
    ctx.lineTo(p.x, p.y + p.r + 1);
    ctx.lineTo(p.x - p.r - 1, p.y);
    ctx.closePath();
  } else if (node.kind === "moon" && (node.itemKind === "file" || node.itemKind === "clip")) {
    ctx.rect(p.x - p.r + 1, p.y - p.r + 1, 2 * p.r - 2, 2 * p.r - 2);
  } else {
    ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
  }
  if (node.kind === "sun") {
    ctx.save();
    ctx.shadowColor = mp.green;
    ctx.shadowBlur = 22;
    ctx.fill();
    ctx.restore();
  } else {
    ctx.fill();
  }
  ctx.stroke();
  ctx.lineWidth = 1;
  if (node.kind === "moon") return;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  var rad = p.r;
  if (node.kind === "sun") {
    var cluster = libraryCluster({ id: node.id, size: 12 });
    ctx.save();
    ctx.beginPath();
    ctx.arc(p.x, p.y, Math.max(1, p.r - 2), 0, Math.PI * 2);
    ctx.clip();
    ctx.font = Math.max(12, Math.round(rad * 0.36)) + "px " + mp.font;
    ctx.fillStyle = isSel ? mp.white : mp.green;
    for (var i = 0; i < cluster.length; i++) ctx.fillText(cluster[i].ch, p.x + cluster[i].ox * p.r * 0.8, p.y + cluster[i].oy * p.r * 0.8);
    ctx.restore();
  } else {
    ctx.font = "700 " + Math.max(12, Math.round(rad * 0.72)) + "px " + mp.font;
    ctx.fillStyle = isSel ? mp.white : mp.head;
    ctx.fillText(matrixInitials(node.label), p.x, p.y + 1);
  }
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
}

/** The glyph cluster that draws a body, built once per body and size from a seed of its id. */
function libraryCluster(body) {
  if (!state.libraryClusters) state.libraryClusters = {};
  var key = body.id + "|" + body.size;
  if (!state.libraryClusters[key]) state.libraryClusters[key] = matrixCluster(body.size, matrixSeededRandom(matrixHash(body.id)));
  return state.libraryClusters[key];
}

/** The page reader's title and first three blocks (a list counts as its first item), the text
 * Matrix mode decrypts. */
function libraryDecryptTargets(rail) {
  var out = [];
  var head = rail.querySelector(".lib-reader-head h3");
  if (head) out.push(head);
  var doc = rail.querySelector(".lib-doc");
  var kids = doc ? doc.children : [];
  for (var i = 0; i < kids.length && out.length < 4; i++) {
    var el = kids[i];
    if ((el.tagName === "UL" || el.tagName === "OL") && el.firstElementChild) el = el.firstElementChild;
    out.push(el);
  }
  return out;
}
/** One decrypt frame: each target shows its text resolving left to right, then its own markup. */
function libraryDecryptStep() {
  var d = state.libraryDecrypt;
  if (!d) return;
  d.raf = 0;
  var rail = document.getElementById("lib-rail");
  if (!rail || librarySelectedNodeId() !== d.key) return;
  var els = libraryDecryptTargets(rail);
  var elapsed = performance.now() - d.t0;
  var done = elapsed >= 500;
  for (var i = 0; i < els.length; i++) {
    var el = els[i];
    if (el.libText === undefined) { el.libHtml = el.innerHTML; el.libText = el.textContent; }
    if (done) el.innerHTML = el.libHtml;
    else el.textContent = matrixDecryptFrame(el.libText, elapsed, Math.random);
  }
  if (!done) d.raf = requestAnimationFrame(libraryDecryptStep);
}
/** Starts (or, after a re-render of the same selection, continues) the decrypt of the reader's title and opening blocks. */
export function libraryMaybeDecrypt() {
  if (!state.libraryMatrix || libraryMatrixStill()) return;
  var id = librarySelectedNodeId();
  if (!id) return;
  var item = librarySelectedItem(libraryItems(state.library));
  var doc = state.libraryDoc;
  if (item && item.kind !== "fact" && (!doc || doc.key !== item.key || doc.loading || doc.error)) return;
  var d = state.libraryDecrypt;
  if (!d || d.key !== id) d = state.libraryDecrypt = { key: id, t0: performance.now(), raf: 0 };
  else if (performance.now() - d.t0 >= 500) return;
  if (d.raf) cancelAnimationFrame(d.raf);
  libraryDecryptStep();
}
/** Flips Matrix mode; turning it on shows the map, which is where it draws. */
export function libraryToggleMatrix() {
  state.libraryMatrix = !state.libraryMatrix;
  if (state.libraryMatrix) state.libraryMap = true;
  state.libraryRain = null;
  render();
}

/** The colour of a moon by what it holds: facts lime, files and clips cyan, pages gold; a raw memory note is dim. */
export function libraryMoonColor(node, palette) {
  if (node.raw) return palette.dim;
  return node.itemKind === "fact" ? palette.lime : node.itemKind === "file" || node.itemKind === "clip" ? palette.cyan : palette.gold;
}
/** What a member's planet wears: its emoji, else its avatar, else its generated creature. */
export function libraryFaceOf(id) {
  var g = state.live && state.live.gateway && state.live.gateway.ok ? state.live.gateway.data[id] : null;
  var m = SNAPSHOT.members ? findMember(id) : null;
  var emoji = (g && g.identity && g.identity.emoji) || (m && m.identity && m.identity.emoji) || "";
  return { emoji: emoji, avatar: !emoji && !!(m && m.hasAvatar) };
}
/** The member's avatar as a loaded image once the panel has fetched it, else null. */
export function libraryFaceImage(id) {
  var src = typeof avatarLoaded !== "undefined" ? avatarLoaded.get(id) : null;
  if (!src) return null;
  if (!state.libraryFaces) state.libraryFaces = {};
  var f = state.libraryFaces[id];
  if (!f || f.src !== src) {
    var img = new Image();
    f = state.libraryFaces[id] = { src: src, img: img, ok: false };
    img.onload = function () { f.ok = true; libraryKick(); };
    img.src = src;
  }
  return f.ok ? f.img : null;
}
/** The node under a point (canvas CSS pixels): the nearest disc within 6 px of its edge, else null. */
