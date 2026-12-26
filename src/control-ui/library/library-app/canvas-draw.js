import { creatureCells, state } from "../../panel/panel-app/core/01-squad-query.js";
import { libraryCamera } from "./camera-and-data.js";
import { libraryBackingSize, libraryFitCamera, libraryLabelPlan, libraryMatchMap, libraryPlace, libraryScene } from "./scene-layout.js";
import { librarySelectedNodeId } from "./reader-and-render.js";
import { libraryDrawMatrixBody, libraryFaceImage, libraryFaceOf, libraryMatrixPalette, libraryMoonColor, libraryPalette, libraryRainStart, libraryReducedMotion, projectPoint } from "./projection-and-matrix.js";
import { matrixHash } from "./matrix.js";
import { libraryDrawBackdrop, libraryDrawEcliptic, libraryDrawFocusRing, libraryDrawHalo, libraryDrawLinkArc, libraryDrawOrbit, libraryDrawPlate, libraryDrawStars, libraryDrawSun, libraryDrawVignette, libraryDrawWorldBase, libraryDrawWorldLight, libraryMoonPath, libraryPlanetHue } from "./canvas-bodies.js";
export function libraryHitTest(cx, cy) {
  var hits = state.libraryHits || [];
  var best = null;
  var bestScore = 0;
  for (var i = 0; i < hits.length; i++) {
    var d = Math.sqrt((hits[i].x - cx) * (hits[i].x - cx) + (hits[i].y - cy) * (hits[i].y - cy));
    if (d > hits[i].r + 6) continue;
    var score = d - hits[i].r;
    if (!best || score < bestScore || (score === bestScore && hits[i].depth < best.depth)) {
      best = hits[i];
      bestScore = score;
    }
  }
  return best ? best.id : null;
}
function libraryRingPath(ctx, radius, cam) {
  ctx.beginPath();
  for (var s = 0; s <= 72; s++) {
    var a = (s / 72) * Math.PI * 2;
    var pt = projectPoint({ x: radius * Math.cos(a), y: 0, z: radius * Math.sin(a) }, cam);
    if (s === 0) ctx.moveTo(pt.sx, pt.sy);
    else ctx.lineTo(pt.sx, pt.sy);
  }
}
/** A member's planet: a lit world in the member's hue wearing its emoji, avatar or creature, shaded by the same light.
 * (lx, ly) is the unit vector toward the sun on screen. */
function libraryDrawPlanet(ctx, node, p, palette, lx, ly) {
  var hue = libraryPlanetHue(node.memberId);
  libraryDrawWorldBase(ctx, p, hue, matrixHash(node.memberId), lx, ly);
  var face = libraryFaceOf(node.memberId);
  var img = face.avatar ? libraryFaceImage(node.memberId) : null;
  if (img) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r - 2, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(img, p.x - p.r + 2, p.y - p.r + 2, 2 * p.r - 4, 2 * p.r - 4);
    ctx.restore();
  } else if (!face.emoji) {
    var cells = creatureCells(node.memberId);
    var cell = (p.r * 1.5) / 7;
    for (var ci = 0; ci < cells.length; ci++) {
      ctx.fillStyle = cells[ci].c;
      ctx.fillRect(Math.round(p.x - cell * 3.5 + cells[ci].x * cell), Math.round(p.y - cell * 3.5 + cells[ci].y * cell), Math.ceil(cell), Math.ceil(cell));
    }
  } else {
    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
    ctx.shadowBlur = 6;
    ctx.shadowOffsetY = 1;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = palette.bg;
    ctx.font = Math.round(p.r) + 'px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
    ctx.fillText(face.emoji, p.x, p.y + 1);
    ctx.restore();
  }
  libraryDrawWorldLight(ctx, p, hue, lx, ly);
}
/** A moon in the colour of what it holds, shaped by its kind and cut like a gem; a raw memory note stays a small flat dot. */
function libraryDrawMoon(ctx, node, p, palette) {
  ctx.fillStyle = libraryMoonColor(node, palette);
  if (node.raw) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  libraryMoonPath(ctx, node, p);
  ctx.fill();
  var g = ctx.createRadialGradient(p.x - p.r * 0.35, p.y - p.r * 0.4, p.r * 0.1, p.x, p.y, p.r * 1.3);
  g.addColorStop(0, "rgba(255, 255, 255, 0.6)");
  g.addColorStop(0.45, "rgba(255, 255, 255, 0)");
  g.addColorStop(1, "rgba(0, 0, 0, 0.45)");
  ctx.fillStyle = g;
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.5)";
  ctx.lineWidth = 1;
  ctx.stroke();
}
/** The thread from each moon to its owner: in the owner's hue and faint, gold and bright when the moon or its owner is chosen. */
function libraryDrawTethers(ctx, scene, pos, selId, mx, mp, palette) {
  for (var mi = 0; mi < scene.nodes.length; mi++) {
    var moon = scene.nodes[mi];
    if (moon.kind !== "moon") continue;
    var lit = selId === moon.id || selId === moon.owner;
    var owner = scene.byId[moon.owner];
    ctx.globalAlpha = lit ? 0.9 : mx ? 0.12 : 0.16;
    if (mx) ctx.strokeStyle = lit ? mp.white : mp.dim;
    else ctx.strokeStyle = lit ? palette.gold : owner && owner.kind === "planet" ? "hsl(" + libraryPlanetHue(owner.memberId) + ", 80%, 72%)" : "hsl(40, 90%, 72%)";
    ctx.beginPath();
    ctx.moveTo(pos[moon.owner].x, pos[moon.owner].y);
    ctx.lineTo(pos[moon.id].x, pos[moon.id].y);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}
/** The orbit rings: Matrix mode keeps its flat green rings; the map draws each ring in depth, the selected planet's in its hue. */
function libraryDrawRings(ctx, scene, cam, selId, mx, mp) {
  for (var rp = 0; rp < scene.planets.length; rp++) {
    var planet = scene.planets[rp];
    var ringSel = selId === planet.id;
    if (mx) {
      ctx.globalAlpha = ringSel ? 0.95 : 0.5;
      ctx.strokeStyle = ringSel ? mp.green : mp.dim;
      libraryRingPath(ctx, planet.orbit.radius, cam);
      ctx.stroke();
      continue;
    }
    ctx.globalAlpha = 1;
    if (ringSel) {
      var hue = libraryPlanetHue(planet.memberId);
      libraryDrawOrbit(ctx, planet.orbit.radius, cam, "hsla(" + hue + ", 90%, 75%, 0.3)", "hsla(" + hue + ", 90%, 78%, 0.75)", 1.5);
    } else {
      libraryDrawOrbit(ctx, planet.orbit.radius, cam, "rgba(160, 190, 255, 0.07)", "rgba(160, 190, 255, 0.2)", 1);
    }
  }
  ctx.globalAlpha = 1;
}

/** Draws one frame of the library scene onto #lib-space and, while motion is on, schedules the next.
 * An absent canvas (view not current, or DOM not ready yet) is a no-op. A still scene is drawn at t = 0
 * and redrawn only through libraryKick(). */
export function drawSpace(now) {
  var canvas = document.getElementById("lib-space");
  state.libraryRaf = null;
  if (!canvas) return;
  if (document.hidden) {
    state.libraryRaf = requestAnimationFrame(drawSpace);
    return;
  }
  var motion = !libraryReducedMotion();
  var mx = !!state.libraryMatrix;
  if (mx) libraryRainStart();
  else state.libraryRain = null;
  // Matrix mode shares its frames with the rain: a moving scene is drawn 30 times a second, not 60.
  if (mx && motion && state.libraryDrawnAt && now - state.libraryDrawnAt < 30) {
    state.libraryRaf = requestAnimationFrame(drawSpace);
    return;
  }
  state.libraryDrawnAt = now;
  var mp = libraryMatrixPalette();
  var rect = canvas.getBoundingClientRect();
  var dpr = window.devicePixelRatio || 1;
  var back = libraryBackingSize(rect.width, rect.height, dpr);
  if (canvas.width !== back.w) canvas.width = back.w;
  if (canvas.height !== back.h) canvas.height = back.h;
  var ctx = canvas.getContext("2d");
  if (!ctx) return;
  if (motion) state.libraryRaf = requestAnimationFrame(drawSpace);
  var W = rect.width;
  var H = rect.height;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  var scene = libraryScene();
  state.libraryHits = [];
  if (!scene) return;
  if (!state.libraryT0) state.libraryT0 = now;
  var t = motion ? (now - state.libraryT0) / 1000 : 0;
  var palette = libraryPalette();
  var bodyFont = getComputedStyle(document.body).fontFamily || "sans-serif";
  var sun = null;
  var cam = libraryCamera();
  var maxRadius = scene.planets.length ? scene.planets[scene.planets.length - 1].orbit.radius : 1;
  libraryFitCamera(cam, W, H, maxRadius);
  var pos = libraryPlace(scene, cam, t);
  var query = state.libraryQuery || "";
  var match = libraryMatchMap(scene, query);
  var selId = librarySelectedNodeId();
  var hoverId = state.libraryHover || null;
  var focusId = state.libraryFocus || null;
  var edges = state.library.space ? state.library.space.edges : [];
  if (!mx) {
    libraryDrawBackdrop(ctx, W, H, palette);
    libraryDrawStars(ctx, W, H, cam, t);
    libraryDrawEcliptic(ctx, pos.sun, cam, maxRadius);
  }

  ctx.lineWidth = 1;
  libraryDrawRings(ctx, scene, cam, selId, mx, mp);
  libraryDrawTethers(ctx, scene, pos, selId, mx, mp, palette);
  for (var e = 0; e < edges.length; e++) {
    if (!selId || (edges[e].from !== selId && edges[e].to !== selId) || !pos[edges[e].from] || !pos[edges[e].to]) continue;
    if (!mx) {
      libraryDrawLinkArc(ctx, pos[edges[e].from], pos[edges[e].to], t, e, palette);
      continue;
    }
    ctx.globalAlpha = 0.8;
    ctx.strokeStyle = mp.white;
    ctx.beginPath();
    ctx.moveTo(pos[edges[e].from].x, pos[edges[e].from].y);
    ctx.lineTo(pos[edges[e].to].x, pos[edges[e].to].y);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  sun = pos.sun;
  var order = scene.nodes.slice().sort(function (a, b) { return pos[b.id].depth - pos[a.id].depth; });
  for (var k = 0; k < order.length; k++) {
    var node = order[k];
    var p = pos[node.id];
    var isSel = selId === node.id;
    var ringAt = isSel ? 5 : node.id === hoverId || node.id === focusId ? 4 : query && match[node.id] && node.kind === "moon" ? 3 : 0;
    ctx.globalAlpha = (match[node.id] ? 1 : 0.2) * (node.raw ? 0.5 : 1);
    if (mx) {
      libraryDrawMatrixBody(ctx, node, p, isSel, mp);
    } else if (node.kind === "sun") {
      libraryDrawSun(ctx, p, t, palette);
    } else if (node.kind === "planet") {
      var ldx = sun.x - p.x;
      var ldy = sun.y - p.y;
      var ll = Math.sqrt(ldx * ldx + ldy * ldy) || 1;
      libraryDrawPlanet(ctx, node, p, palette, ldx / ll, ldy / ll);
    } else {
      if (ringAt && !node.raw) libraryDrawHalo(ctx, p, libraryMoonColor(node, palette), 3.2);
      libraryDrawMoon(ctx, node, p, palette);
    }
    if (ringAt && mx) {
      ctx.globalAlpha = 1;
      ctx.strokeStyle = isSel ? mp.white : mp.green;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r + ringAt, 0, Math.PI * 2);
      ctx.stroke();
      ctx.lineWidth = 1;
    } else if (ringAt) {
      libraryDrawFocusRing(ctx, node, p, ringAt === 5 ? "sel" : ringAt === 4 ? "hover" : "match", t, palette);
    }
    state.libraryHits.push({ id: node.id, x: p.x, y: p.y, r: p.r, depth: p.depth });
  }
  ctx.globalAlpha = 1;
  if (!mx) libraryDrawVignette(ctx, W, H);

  if (mx) ctx.font = "12px " + mp.font;
  else ctx.font = "600 12px " + bodyFont;
  var plan = libraryLabelPlan(scene, pos, { selId: selId, hoverId: hoverId, focusId: focusId, query: query, match: match }, function (s) { return ctx.measureText(s).width; }, W, H);
  var cands = plan.cands;
  var placed = plan.placed;
  var textOf = {};
  for (var c2 = 0; c2 < cands.length; c2++) textOf[cands[c2].id] = cands[c2].text;
  ctx.textBaseline = "middle";
  ctx.shadowBlur = 0;
  for (var pl = 0; pl < placed.length; pl++) {
    var labelSel = selId === placed[pl].id;
    ctx.globalAlpha = match[placed[pl].id] ? 1 : 0.35;
    if (mx) {
      // A dark plate keeps a label readable over the rain.
      ctx.fillStyle = mp.plate;
      ctx.fillRect(placed[pl].x, placed[pl].y, ctx.measureText(textOf[placed[pl].id]).width + 6, placed[pl].h);
      ctx.fillStyle = labelSel ? mp.white : mp.green;
      ctx.fillText(textOf[placed[pl].id], placed[pl].x + 3, placed[pl].y + placed[pl].h / 2);
      continue;
    }
    libraryDrawPlate(ctx, placed[pl], labelSel, palette);
    ctx.fillStyle = labelSel ? "#fff3c4" : "#eef1ff";
    ctx.fillText(textOf[placed[pl].id], placed[pl].x + 8, placed[pl].y + placed[pl].h / 2 + 0.5);
  }
  ctx.textBaseline = "alphabetic";
  ctx.globalAlpha = 1;
  state.libraryLabels = placed;
}

/** Chooses a node: a moon opens its row in the reader; the sun or a planet shows what it holds. */
