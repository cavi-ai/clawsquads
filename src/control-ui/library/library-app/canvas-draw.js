function libraryHitTest(cx, cy) {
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
/** Two layers of stars behind the scene; the near layer follows the camera further than the far one. */
function libraryDrawStars(ctx, W, H, cam, palette) {
  if (!state.libraryStars) {
    var rnd = matrixSeededRandom(2024);
    state.libraryStars = [];
    for (var layer = 0; layer < 2; layer++) {
      var arr = [];
      for (var i = 0; i < (layer ? 40 : 80); i++) arr.push({ u: rnd(), v: rnd() });
      state.libraryStars.push(arr);
    }
  }
  var shifts = [10, 26];
  ctx.fillStyle = palette.ink;
  for (var l = 0; l < 2; l++) {
    ctx.globalAlpha = l ? 0.6 : 0.3;
    var dx = cam.yaw * shifts[l];
    var dy = cam.pitch * shifts[l] * 0.5;
    var size = l ? 2 : 1;
    for (var s = 0; s < state.libraryStars[l].length; s++) {
      var st = state.libraryStars[l][s];
      ctx.fillRect((((st.u * W + dx) % W) + W) % W, (((st.v * H + dy) % H) + H) % H, size, size);
    }
  }
  ctx.globalAlpha = 1;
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
function libraryDrawPlanet(ctx, node, p, palette, bodyFont) {
  var g = ctx.createRadialGradient(p.x - p.r * 0.35, p.y - p.r * 0.35, p.r * 0.1, p.x, p.y, p.r);
  g.addColorStop(0, palette.ink);
  g.addColorStop(1, palette.cyan);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = palette.ink;
  ctx.stroke();
  var face = libraryFaceOf(node.memberId);
  var img = face.avatar ? libraryFaceImage(node.memberId) : null;
  if (img) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r - 2, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(img, p.x - p.r + 2, p.y - p.r + 2, 2 * p.r - 4, 2 * p.r - 4);
    ctx.restore();
    return;
  }
  if (!face.emoji) {
    var cells = creatureCells(node.memberId);
    var cell = (p.r * 1.5) / 7;
    for (var ci = 0; ci < cells.length; ci++) {
      ctx.fillStyle = cells[ci].c;
      ctx.fillRect(Math.round(p.x - cell * 3.5 + cells[ci].x * cell), Math.round(p.y - cell * 3.5 + cells[ci].y * cell), Math.ceil(cell), Math.ceil(cell));
    }
    return;
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = palette.bg;
  ctx.font = Math.round(p.r) + 'px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
  ctx.fillText(face.emoji, p.x, p.y + 1);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
}
function libraryDrawMoon(ctx, node, p, palette) {
  if (node.raw) {
    ctx.fillStyle = libraryMoonColor(node, palette);
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.fillStyle = libraryMoonColor(node, palette);
  ctx.strokeStyle = palette.ink;
  ctx.lineWidth = 1;
  ctx.beginPath();
  if (node.itemKind === "fact") {
    ctx.moveTo(p.x, p.y - p.r - 1);
    ctx.lineTo(p.x + p.r + 1, p.y);
    ctx.lineTo(p.x, p.y + p.r + 1);
    ctx.lineTo(p.x - p.r - 1, p.y);
    ctx.closePath();
  } else if (node.itemKind === "file" || node.itemKind === "clip") {
    ctx.rect(p.x - p.r + 1, p.y - p.r + 1, 2 * p.r - 2, 2 * p.r - 2);
  } else {
    ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
  }
  ctx.fill();
  ctx.stroke();
}

/** Draws one frame of the library scene onto #lib-space and, while motion is on, schedules the next.
 * An absent canvas (view not current, or DOM not ready yet) is a no-op. A still scene is drawn at t = 0
 * and redrawn only through libraryKick(). */
function drawSpace(now) {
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
  if (!mx) libraryDrawStars(ctx, W, H, cam, palette);

  ctx.lineWidth = 1;
  ctx.strokeStyle = mx ? mp.dim : "rgba(255, 255, 255, 0.10)";
  for (var rp = 0; rp < scene.planets.length; rp++) {
    var ringSel = selId === scene.planets[rp].id;
    ctx.globalAlpha = mx ? (ringSel ? 0.95 : 0.5) : 1;
    if (mx) ctx.strokeStyle = ringSel ? mp.green : mp.dim;
    if (!mx) ctx.strokeStyle = ringSel ? "rgba(255, 255, 255, 0.35)" : "rgba(255, 255, 255, 0.10)";
    libraryRingPath(ctx, scene.planets[rp].orbit.radius, cam);
    ctx.stroke();
  }
  for (var mi = 0; mi < scene.nodes.length; mi++) {
    var moon = scene.nodes[mi];
    if (moon.kind !== "moon") continue;
    var lit = selId === moon.id || selId === moon.owner;
    ctx.globalAlpha = lit ? 0.9 : 0.12;
    ctx.strokeStyle = lit ? (mx ? mp.white : palette.gold) : mx ? mp.dim : palette.dim;
    ctx.beginPath();
    ctx.moveTo(pos[moon.owner].x, pos[moon.owner].y);
    ctx.lineTo(pos[moon.id].x, pos[moon.id].y);
    ctx.stroke();
  }
  for (var e = 0; e < edges.length; e++) {
    if (!selId || (edges[e].from !== selId && edges[e].to !== selId) || !pos[edges[e].from] || !pos[edges[e].to]) continue;
    ctx.globalAlpha = 0.8;
    ctx.strokeStyle = mx ? mp.white : palette.gold;
    ctx.beginPath();
    ctx.moveTo(pos[edges[e].from].x, pos[edges[e].from].y);
    ctx.lineTo(pos[edges[e].to].x, pos[edges[e].to].y);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  var order = scene.nodes.slice().sort(function (a, b) { return pos[b.id].depth - pos[a.id].depth; });
  for (var k = 0; k < order.length; k++) {
    var node = order[k];
    var p = pos[node.id];
    var isSel = selId === node.id;
    ctx.globalAlpha = (match[node.id] ? 1 : 0.2) * (node.raw ? 0.5 : 1);
    if (mx) {
      libraryDrawMatrixBody(ctx, node, p, isSel, mp);
    } else if (node.kind === "sun") {
      ctx.save();
      ctx.shadowColor = palette.orange;
      ctx.shadowBlur = 28;
      ctx.fillStyle = palette.gold;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    } else if (node.kind === "planet") {
      libraryDrawPlanet(ctx, node, p, palette, bodyFont);
    } else {
      libraryDrawMoon(ctx, node, p, palette);
    }
    var ringAt = isSel ? 5 : node.id === hoverId || node.id === focusId ? 4 : query && match[node.id] && node.kind === "moon" ? 3 : 0;
    if (ringAt) {
      ctx.globalAlpha = 1;
      ctx.strokeStyle = isSel ? (mx ? mp.white : palette.gold) : mx ? mp.green : palette.cyan;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r + ringAt, 0, Math.PI * 2);
      ctx.stroke();
      ctx.lineWidth = 1;
    }
    state.libraryHits.push({ id: node.id, x: p.x, y: p.y, r: p.r, depth: p.depth });
  }
  ctx.globalAlpha = 1;

  if (mx) ctx.font = "12px " + mp.font;
  else ctx.font = "13px " + bodyFont;
  var plan = libraryLabelPlan(scene, pos, { selId: selId, hoverId: hoverId, focusId: focusId, query: query, match: match }, function (s) { return ctx.measureText(s).width; }, W, H);
  var cands = plan.cands;
  var placed = plan.placed;
  var textOf = {};
  for (var c2 = 0; c2 < cands.length; c2++) textOf[cands[c2].id] = cands[c2].text;
  ctx.textBaseline = "middle";
  if (!mx) {
    ctx.shadowColor = "rgba(0, 0, 0, 0.9)";
    ctx.shadowOffsetX = 1;
    ctx.shadowOffsetY = 1;
  }
  ctx.shadowBlur = 0;
  for (var pl = 0; pl < placed.length; pl++) {
    ctx.globalAlpha = match[placed[pl].id] ? 1 : 0.35;
    if (mx) {
      // A dark plate keeps a label readable over the rain.
      ctx.fillStyle = mp.plate;
      ctx.fillRect(placed[pl].x, placed[pl].y, ctx.measureText(textOf[placed[pl].id]).width + 6, placed[pl].h);
    }
    ctx.fillStyle = mx ? (selId === placed[pl].id ? mp.white : mp.green) : palette.ink;
    ctx.fillText(textOf[placed[pl].id], placed[pl].x + 3, placed[pl].y + placed[pl].h / 2);
  }
  ctx.shadowColor = "transparent";
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
  ctx.textBaseline = "alphabetic";
  ctx.globalAlpha = 1;
  state.libraryLabels = placed;
}

/** Chooses a node: a moon opens its row in the reader; the sun or a planet shows what it holds. */
