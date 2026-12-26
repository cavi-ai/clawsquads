import { state } from "../../panel/panel-app/core/01-squad-query.js";
import { projectPoint } from "./projection-and-matrix.js";
import { matrixHash, matrixSeededRandom } from "./matrix.js";
/** A member planet's hue: one of twelve curated hues, picked by a hash of its id. Pure. */
export function libraryPlanetHue(id) {
  var hues = [205, 268, 172, 328, 28, 148, 292, 192, 8, 232, 52, 312];
  return hues[matrixHash(id) % hues.length];
}
/** The deep-space field behind the map: a navy well lit from the centre and two faint nebulae in the skin's accents. */
export function libraryDrawBackdrop(ctx, W, H, palette) {
  var reach = Math.max(W, H);
  var base = ctx.createRadialGradient(W / 2, H * 0.45, 0, W / 2, H / 2, reach * 0.75);
  base.addColorStop(0, "#111a3a");
  base.addColorStop(0.55, "#080d22");
  base.addColorStop(1, "#03050e");
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, W, H);
  libraryNebula(ctx, W, H, W * 0.18, H * 0.2, reach * 0.5, palette.cyan, 0.16);
  libraryNebula(ctx, W, H, W * 0.84, H * 0.82, reach * 0.55, palette.hot, 0.12);
}
function libraryNebula(ctx, W, H, x, y, r, color, alpha) {
  var g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, color);
  g.addColorStop(1, "transparent");
  ctx.globalAlpha = alpha;
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.globalAlpha = 1;
}
/** The edge darkening drawn over the scene, so the eye settles on the sun. */
export function libraryDrawVignette(ctx, W, H) {
  var g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.78);
  g.addColorStop(0, "rgba(2, 4, 12, 0)");
  g.addColorStop(1, "rgba(2, 4, 12, 0.62)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}
/** Three layers of round, tinted, twinkling stars; the near layer follows the camera furthest. Still at t = 0. */
export function libraryDrawStars(ctx, W, H, cam, t) {
  if (!state.libraryStars) {
    var rnd = matrixSeededRandom(2024);
    var counts = [120, 60, 22];
    state.libraryStars = [];
    for (var layer = 0; layer < 3; layer++) {
      var arr = [];
      for (var i = 0; i < counts[layer]; i++) {
        var tint = rnd();
        arr.push({ u: rnd(), v: rnd(), a: 0.3 + rnd() * 0.55, ph: rnd() * 6.283, sp: 0.6 + rnd() * 1.4, c: tint < 0.72 ? "218, 228, 255" : tint < 0.9 ? "255, 232, 200" : "170, 240, 255" });
      }
      state.libraryStars.push(arr);
    }
  }
  var shifts = [8, 18, 34];
  var sizes = [0.6, 0.95, 1.4];
  for (var l = 0; l < 3; l++) {
    var dx = cam.yaw * shifts[l];
    var dy = cam.pitch * shifts[l] * 0.5;
    var stars = state.libraryStars[l];
    for (var s = 0; s < stars.length; s++) {
      var st = stars[s];
      var x = (((st.u * W + dx) % W) + W) % W;
      var y = (((st.v * H + dy) % H) + H) % H;
      ctx.fillStyle = "rgba(" + st.c + ", " + (st.a * (0.62 + 0.38 * Math.sin(t * st.sp + st.ph))).toFixed(3) + ")";
      ctx.beginPath();
      ctx.arc(x, y, sizes[l], 0, Math.PI * 2);
      ctx.fill();
      if (l === 2 && st.a > 0.7) {
        ctx.fillRect(x - 3.5, y - 0.35, 7, 0.7);
        ctx.fillRect(x - 0.35, y - 3.5, 0.7, 7);
      }
    }
  }
}
/** A soft disc of light in the ecliptic around the sun, flattened by the camera's tilt, so the orbits read as one plane. */
export function libraryDrawEcliptic(ctx, sun, cam, maxRadius) {
  var reach = Math.max(1, maxRadius) * 1.15 * cam.unit * (cam.zoom || 1);
  ctx.save();
  ctx.translate(sun.x, sun.y);
  ctx.scale(cam.sx || 1, Math.max(0.18, Math.sin(cam.pitch || 0)));
  var g = ctx.createRadialGradient(0, 0, 0, 0, 0, reach);
  g.addColorStop(0, "rgba(255, 196, 120, 0.10)");
  g.addColorStop(0.4, "rgba(120, 150, 255, 0.06)");
  g.addColorStop(1, "rgba(120, 150, 255, 0)");
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, 0, reach, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}
/** One orbit ring in the ecliptic: the far half faint, the near half brighter, so the plane reads in depth. */
export function libraryDrawOrbit(ctx, radius, cam, far, near, width) {
  ctx.lineWidth = width;
  for (var pass = 0; pass < 2; pass++) {
    ctx.strokeStyle = pass ? near : far;
    ctx.beginPath();
    var prev = null;
    for (var s = 0; s <= 120; s++) {
      var a = (s / 120) * Math.PI * 2;
      var pt = projectPoint({ x: radius * Math.cos(a), y: 0, z: radius * Math.sin(a) }, cam);
      if (prev && (pt.depth <= 0) === (pass === 1)) {
        ctx.moveTo(prev.sx, prev.sy);
        ctx.lineTo(pt.sx, pt.sy);
      }
      prev = pt;
    }
    ctx.stroke();
  }
  ctx.lineWidth = 1;
}
/** The sun: a breathing corona, slow rays, a white-hot core shading to the skin's gold and orange, and a darkened limb. */
export function libraryDrawSun(ctx, p, t, palette) {
  var glow = p.r * 3.6 * (1 + 0.05 * Math.sin(t * 1.4));
  var corona = ctx.createRadialGradient(p.x, p.y, p.r * 0.5, p.x, p.y, glow);
  corona.addColorStop(0, "rgba(255, 214, 128, 0.55)");
  corona.addColorStop(0.35, "rgba(255, 150, 70, 0.16)");
  corona.addColorStop(1, "rgba(255, 120, 40, 0)");
  ctx.fillStyle = corona;
  ctx.beginPath();
  ctx.arc(p.x, p.y, glow, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "rgba(255, 226, 160, 0.09)";
  for (var i = 0; i < 12; i++) {
    var a = t * 0.06 + (i / 12) * Math.PI * 2;
    var len = p.r * (1.9 + 0.45 * Math.sin(t * 0.9 + i * 1.7));
    ctx.beginPath();
    ctx.moveTo(p.x + Math.cos(a - 0.09) * p.r * 0.92, p.y + Math.sin(a - 0.09) * p.r * 0.92);
    ctx.lineTo(p.x + Math.cos(a) * len, p.y + Math.sin(a) * len);
    ctx.lineTo(p.x + Math.cos(a + 0.09) * p.r * 0.92, p.y + Math.sin(a + 0.09) * p.r * 0.92);
    ctx.closePath();
    ctx.fill();
  }
  ctx.save();
  ctx.shadowColor = palette.orange;
  ctx.shadowBlur = 34;
  var body = ctx.createRadialGradient(p.x - p.r * 0.3, p.y - p.r * 0.32, p.r * 0.05, p.x, p.y, p.r);
  body.addColorStop(0, "#fffbea");
  body.addColorStop(0.42, palette.gold);
  body.addColorStop(1, palette.orange);
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  var limb = ctx.createRadialGradient(p.x, p.y, p.r * 0.55, p.x, p.y, p.r);
  limb.addColorStop(0, "rgba(120, 40, 0, 0)");
  limb.addColorStop(1, "rgba(120, 40, 0, 0.32)");
  ctx.fillStyle = limb;
  ctx.beginPath();
  ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
  ctx.fill();
}
/** A world's surface under its face: atmosphere, a body in its hue lit from the sun's side, cloud bands and a polar cap.
 * (lx, ly) is the unit vector toward the sun on screen. */
export function libraryDrawWorldBase(ctx, p, hue, seed, lx, ly) {
  var r = p.r;
  var atmo = ctx.createRadialGradient(p.x, p.y, r * 0.9, p.x, p.y, r * 1.6);
  atmo.addColorStop(0, "hsla(" + hue + ", 90%, 68%, 0.34)");
  atmo.addColorStop(1, "hsla(" + hue + ", 90%, 68%, 0)");
  ctx.fillStyle = atmo;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r * 1.6, 0, Math.PI * 2);
  ctx.fill();
  var body = ctx.createRadialGradient(p.x + lx * r * 0.38, p.y + ly * r * 0.38, r * 0.05, p.x, p.y, r);
  body.addColorStop(0, "hsl(" + hue + ", 92%, 80%)");
  body.addColorStop(0.4, "hsl(" + ((hue + 12) % 360) + ", 74%, 56%)");
  body.addColorStop(0.78, "hsl(" + ((hue + 28) % 360) + ", 66%, 37%)");
  body.addColorStop(1, "hsl(" + ((hue + 42) % 360) + ", 62%, 24%)");
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.save();
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
  ctx.clip();
  var bands = 3 + (seed % 3);
  for (var b = 0; b < bands; b++) {
    var by = p.y - r + (2 * r * (b + 0.5)) / bands;
    var bh = ((2 * r) / bands) * 0.34;
    ctx.fillStyle = "hsla(" + ((hue + b * 18) % 360) + ", 55%, 72%, " + (0.1 + (b % 2) * 0.06) + ")";
    ctx.fillRect(p.x - r, by - bh / 2, 2 * r, bh);
  }
  ctx.fillStyle = "hsla(" + hue + ", 30%, 94%, 0.22)";
  ctx.beginPath();
  ctx.ellipse(p.x, p.y - r * 0.76, r * 0.46, r * 0.16, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}
/** The light over a world and its face: the night side turned away from the sun, a specular glint, and a rim in its hue. */
export function libraryDrawWorldLight(ctx, p, hue, lx, ly) {
  var r = p.r;
  var nx = p.x + lx * r * 0.55;
  var ny = p.y + ly * r * 0.55;
  var night = ctx.createRadialGradient(nx, ny, r * 0.3, nx, ny, r * 1.75);
  night.addColorStop(0, "rgba(3, 5, 16, 0)");
  night.addColorStop(1, "rgba(3, 5, 16, 0.7)");
  ctx.fillStyle = night;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
  ctx.fill();
  var sx = p.x + lx * r * 0.45;
  var sy = p.y + ly * r * 0.45;
  var spec = ctx.createRadialGradient(sx, sy, 0, sx, sy, r * 0.55);
  spec.addColorStop(0, "rgba(255, 255, 255, 0.36)");
  spec.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = spec;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "hsla(" + hue + ", 95%, 86%, 0.55)";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.lineWidth = 1;
}
/** The path of a moon's shape: a fact is a diamond, a file or clip a rounded square, a page a disc. */
export function libraryMoonPath(ctx, node, p) {
  ctx.beginPath();
  if (node.itemKind === "fact") {
    ctx.moveTo(p.x, p.y - p.r - 1);
    ctx.lineTo(p.x + p.r + 1, p.y);
    ctx.lineTo(p.x, p.y + p.r + 1);
    ctx.lineTo(p.x - p.r - 1, p.y);
    ctx.closePath();
  } else if (node.itemKind === "file" || node.itemKind === "clip") {
    var k = p.r - 0.5;
    var c = Math.min(2.5, k * 0.45);
    ctx.moveTo(p.x - k + c, p.y - k);
    ctx.arcTo(p.x + k, p.y - k, p.x + k, p.y + k, c);
    ctx.arcTo(p.x + k, p.y + k, p.x - k, p.y + k, c);
    ctx.arcTo(p.x - k, p.y + k, p.x - k, p.y - k, c);
    ctx.arcTo(p.x - k, p.y - k, p.x + k, p.y - k, c);
    ctx.closePath();
  } else {
    ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
  }
}
/** A soft halo in a colour behind a lit body. */
export function libraryDrawHalo(ctx, p, color, reach) {
  var g = ctx.createRadialGradient(p.x, p.y, p.r * 0.6, p.x, p.y, p.r * reach);
  g.addColorStop(0, color);
  g.addColorStop(1, "transparent");
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(p.x, p.y, p.r * reach, 0, Math.PI * 2);
  ctx.fill();
}
/** The marks around a chosen or pointed-at body: a selected body gets a pulsing gold double halo (a planet also a dashed
 * orbit in its hue), a hovered or focused one a cyan glow ring, and a moon matching the search a thin cyan ring. */
export function libraryDrawFocusRing(ctx, node, p, how, t, palette) {
  ctx.globalAlpha = 1;
  if (how === "sel") {
    var pulse = 0.6 + 0.4 * Math.sin(t * 3);
    ctx.save();
    ctx.shadowColor = palette.gold;
    ctx.shadowBlur = 14;
    ctx.strokeStyle = palette.gold;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r + 5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    ctx.strokeStyle = "rgba(255, 236, 170, " + (0.22 + 0.3 * pulse).toFixed(3) + ")";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r + 9 + 2 * pulse, 0, Math.PI * 2);
    ctx.stroke();
    if (node.kind === "planet") {
      var hue = libraryPlanetHue(node.memberId);
      ctx.strokeStyle = "hsla(" + hue + ", 90%, 78%, 0.7)";
      ctx.setLineDash([3, 5]);
      ctx.lineDashOffset = -t * 14;
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, p.r + 18, (p.r + 18) * 0.38, -0.25, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineDashOffset = 0;
    }
  } else if (how === "hover") {
    ctx.save();
    ctx.shadowColor = palette.cyan;
    ctx.shadowBlur = 10;
    ctx.strokeStyle = palette.cyan;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r + 4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  } else {
    ctx.strokeStyle = palette.cyan;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r + 3, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.lineWidth = 1;
}
/** A link between the selected body and another: a glowing arc bowed off the straight line, with a spark running along it. */
export function libraryDrawLinkArc(ctx, a, b, t, i, palette) {
  var cx = (a.x + b.x) / 2 - (b.y - a.y) * 0.18;
  var cy = (a.y + b.y) / 2 + (b.x - a.x) * 0.18;
  ctx.globalAlpha = 0.85;
  ctx.save();
  ctx.shadowColor = palette.gold;
  ctx.shadowBlur = 8;
  ctx.strokeStyle = palette.gold;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.quadraticCurveTo(cx, cy, b.x, b.y);
  ctx.stroke();
  ctx.restore();
  var u = (t * 0.45 + i * 0.17) % 1;
  var v = 1 - u;
  ctx.globalAlpha = 1;
  ctx.fillStyle = "#fff8e1";
  ctx.beginPath();
  ctx.arc(v * v * a.x + 2 * v * u * cx + u * u * b.x, v * v * a.y + 2 * v * u * cy + u * u * b.y, 2.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = 1;
}
/** A label's glass plate: a dark rounded pill with a hairline edge, gold when the body is selected. */
export function libraryDrawPlate(ctx, box, sel, palette) {
  var r = box.h / 2;
  ctx.beginPath();
  ctx.moveTo(box.x + r, box.y);
  ctx.arcTo(box.x + box.w, box.y, box.x + box.w, box.y + box.h, r);
  ctx.arcTo(box.x + box.w, box.y + box.h, box.x, box.y + box.h, r);
  ctx.arcTo(box.x, box.y + box.h, box.x, box.y, r);
  ctx.arcTo(box.x, box.y, box.x + box.w, box.y, r);
  ctx.closePath();
  ctx.fillStyle = "rgba(6, 10, 26, 0.74)";
  ctx.fill();
  ctx.strokeStyle = sel ? palette.gold : "rgba(190, 210, 255, 0.16)";
  ctx.lineWidth = 1;
  ctx.stroke();
}
