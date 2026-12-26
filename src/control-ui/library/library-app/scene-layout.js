import { SNAPSHOT, state } from "../../panel/panel-app/core/01-squad-query.js";
import { displayNameOf } from "../../panel/panel-app/journey/03-card-retry-button.js";
import { libraryItems, libraryShownItems } from "./camera-and-data.js";
import { bodyPosition, projectPoint } from "./projection-and-matrix.js";
function libraryOrbitRadii(n) {
  var out = [];
  var step = n > 1 ? Math.min(0.8, 3.6 / (n - 1)) : 0;
  for (var i = 0; i < n; i++) out.push(1.8 + step * i);
  return out;
}
/** Slots for count moons around an owner disc of radius ownerR (px): rings of 8, 12, 16 ... moons, the first 30 px out and each next ring 22 px further. */
function libraryMoonSlots(count, ownerR) {
  var out = [];
  var ring = 0;
  while (out.length < count) {
    var n = Math.min(8 + ring * 4, count - out.length);
    for (var i = 0; i < n; i++) {
      out.push({ ring: ring, angle: (Math.PI * 2 * i) / n + ring * 0.5, radius: ownerR + 30 + ring * 22, speed: (ring % 2 ? -1 : 1) * 0.35 / (1 + ring * 0.3) });
    }
    ring++;
  }
  return out;
}
/** The node a row orbits: its member's planet, else the sun (shared files, squad and domain facts, pages of several or no members). */
function libraryOwnerNodeId(item, planetByMember) {
  if (item.kind === "page") return planetByMember[item.owner] ? "member:" + item.owner : "sun";
  if (item.kind === "fact") {
    var m = String(item.owner).split("/").pop();
    return item.owner !== "squad" && planetByMember[m] ? "member:" + m : "sun";
  }
  return "sun";
}
/** The scene as plain data: the sun, one planet per member on its own ring, and one moon per row of
 * items around its owner (a row with raw true is a small moon). Nodes come in reading order: sun, its moons, then each planet and its moons. Pure. */
function librarySceneBuild(sunLabel, planets, items) {
  var radii = libraryOrbitRadii(planets.length);
  var sun = { id: "sun", kind: "sun", label: sunLabel, owner: null, r: 30, count: 0, orbit: { radius: 0, inclination: 0, phase: 0, speed: 0 } };
  var planetNodes = [];
  var byMember = {};
  for (var i = 0; i < planets.length; i++) {
    var pn = {
      id: "member:" + planets[i].memberId, kind: "planet", memberId: planets[i].memberId, label: planets[i].label, owner: "sun", r: 25, count: 0,
      orbit: { radius: radii[i], inclination: 0, phase: (Math.PI * 2 * i) / planets.length + 0.6, speed: 0.16 / radii[i] },
    };
    planetNodes.push(pn);
    byMember[pn.memberId] = pn;
  }
  var owned = { sun: [] };
  for (var p = 0; p < planetNodes.length; p++) owned[planetNodes[p].id] = [];
  for (var k = 0; k < items.length; k++) owned[libraryOwnerNodeId(items[k], byMember)].push(items[k]);
  /** @type {any[]} */
  var nodes = [sun];
  var byId = { sun: sun };
  var counts = { members: planetNodes.length, pages: 0, facts: 0, files: 0, clips: 0 };
  function addMoons(owner) {
    var list = owned[owner.id];
    var slots = libraryMoonSlots(list.length, owner.r);
    owner.count = list.length;
    for (var m = 0; m < list.length; m++) {
      var it = list[m];
      var text = String(it.title);
      var moon = { id: it.key, kind: "moon", itemKind: it.kind, label: text.length > 26 ? text.slice(0, 25) + "…" : text, owner: owner.id, r: it.raw ? 3 : 6, raw: !!it.raw, count: 0, slot: slots[m], item: it };
      nodes.push(moon);
      byId[moon.id] = moon;
      counts[it.kind + "s"]++;
    }
  }
  addMoons(sun);
  for (var q = 0; q < planetNodes.length; q++) {
    nodes.push(planetNodes[q]);
    byId[planetNodes[q].id] = planetNodes[q];
    addMoons(planetNodes[q]);
  }
  return { nodes: nodes, byId: byId, planets: planetNodes, counts: counts, moons: nodes.length - 1 - planetNodes.length };
}
/** The members that become planets: the snapshot's planet bodies, shown under their display names. */
function libraryPlanets(snapshot) {
  var bodies = snapshot && snapshot.space ? snapshot.space.bodies : [];
  var out = [];
  for (var i = 0; i < bodies.length; i++) {
    if (bodies[i].kind === "planet" && bodies[i].ref && bodies[i].ref.member) out.push({ memberId: bodies[i].ref.member, label: displayNameOf(bodies[i].ref.member) });
  }
  return out;
}
/** The sun's label: the Knowledge library's own label once Knowledge is set up, else "Shared folder". */
function librarySunLabel() {
  var k = state.live && state.live.knowledge;
  return k && !k.error && k.enabled && k.store && k.store.label ? String(k.store.label) : "Shared folder";
}
/** The current scene, rebuilt only when the snapshot, the live data, the squad's members or the raw toggle change. */
export function libraryScene() {
  if (!state.library) return null;
  var c = state.libraryScene;
  var showRaw = !!state.libraryRaw;
  if (c && c.lib === state.library && c.live === state.live && c.members === SNAPSHOT.members && c.raw === showRaw) return c.scene;
  var scene = librarySceneBuild(librarySunLabel(), libraryPlanets(state.library), libraryShownItems(libraryItems(state.library), showRaw));
  state.libraryScene = { lib: state.library, live: state.live, members: SNAPSHOT.members, raw: showRaw, scene: scene };
  return scene;
}
/** True when a node (or its text) contains the query; an empty query matches everything. Pure. */
function libraryNodeMatches(node, query) {
  var q = String(query || "").toLowerCase();
  if (!q) return true;
  var text = node.label + " " + (node.memberId || "") + (node.item ? " " + node.item.title + " " + (node.item.sub || "") + " " + node.item.owner : "");
  return text.toLowerCase().indexOf(q) !== -1;
}
/** Which nodes stay bright for a query: matching nodes, and the planet and sun that hold a match. Pure. */
export function libraryMatchMap(scene, query) {
  var out = {};
  var any = false;
  for (var i = 0; i < scene.nodes.length; i++) out[scene.nodes[i].id] = libraryNodeMatches(scene.nodes[i], query);
  if (!query) return out;
  for (var j = 0; j < scene.nodes.length; j++) {
    var n = scene.nodes[j];
    if (!out[n.id]) continue;
    any = true;
    if (n.kind === "moon") out[n.owner] = true;
  }
  if (any) for (var p = 0; p < scene.planets.length; p++) if (out[scene.planets[p].id]) out.sun = true;
  return out;
}
/** The canvas backing store for a CSS size and device pixel ratio, so it stays sharp on retina. Pure. */
export function libraryBackingSize(cssW, cssH, dpr) {
  var d = dpr > 0 ? dpr : 1;
  return { w: Math.max(1, Math.round(cssW * d)), h: Math.max(1, Math.round(cssH * d)) };
}
/** A planet's disc diameter: 44 to 56 px, larger on the near side of its ring. Pure. */
function libraryPlanetDiameter(ratio) {
  return Math.max(44, Math.min(56, 50 + (ratio - 1) * 50));
}
/** Fits the camera to the canvas: the outermost ring fills the height, stretched sideways to fill the width. Pure on cam. */
export function libraryFitCamera(cam, W, H, maxRadius) {
  cam.w = W;
  cam.h = H;
  cam.eye = 30;
  var reach = Math.max(1, maxRadius) * 1.1;
  var unit = Math.max(16, Math.min((H / 2 - 74) / (reach * 0.75), (W / 2 - 80) / reach));
  cam.unit = unit;
  cam.sx = Math.max(1, Math.min(3, (W / 2 - 80) / (reach * unit)));
}
/** Screen position, radius and depth of every node at time t: the sun and planets through the camera, each moon on its slot around its owner. Pure. */
export function libraryPlace(scene, cam, t) {
  var pos = {};
  var byId = scene.byId;
  for (var i = 0; i < scene.nodes.length; i++) {
    var n = scene.nodes[i];
    if (n.kind === "moon") continue;
    var pr = projectPoint(bodyPosition(n, t, byId), cam);
    var ratio = pr.scale / ((cam.zoom || 1) * cam.unit);
    pos[n.id] = { x: pr.sx, y: pr.sy, depth: pr.depth, r: n.kind === "sun" ? n.r : libraryPlanetDiameter(ratio) / 2 };
  }
  for (var j = 0; j < scene.nodes.length; j++) {
    var m = scene.nodes[j];
    if (m.kind !== "moon") continue;
    var o = pos[m.owner];
    var a = m.slot.angle + m.slot.speed * t;
    pos[m.id] = { x: o.x + Math.cos(a) * m.slot.radius, y: o.y + Math.sin(a) * m.slot.radius * 0.62, depth: o.depth - Math.sin(a) * 0.5, r: m.r };
  }
  return pos;
}
function libraryBoxesOverlap(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}
/** Places labels in the order given: each takes the first of below, above, right, left, further below or above that
 * touches no label already placed and no obstacle box; a soft obstacle (a moon's dot) is avoided when a spot
 * allows and tolerated otherwise; a label with no other free spot is dropped. Pure. */
function libraryPlaceLabels(cands, obstacles, W, H) {
  var placed = [];
  for (var i = 0; i < cands.length; i++) {
    var c = cands[i];
    var tries = [
      [c.x - c.w / 2, c.y + c.r + 3], [c.x - c.w / 2, c.y - c.r - 3 - c.h], [c.x + c.r + 4, c.y - c.h / 2], [c.x - c.r - 4 - c.w, c.y - c.h / 2],
      [c.x - c.w / 2, c.y + c.r + 3 + c.h], [c.x - c.w / 2, c.y - c.r - 3 - 2 * c.h],
    ];
    var done = false;
    for (var pass = 0; pass < 2 && !done; pass++) {
      for (var t = 0; t < tries.length && !done; t++) {
        var box = { id: c.id, x: Math.max(4, Math.min(W - c.w - 4, tries[t][0])), y: Math.max(4, Math.min(H - c.h - 4, tries[t][1])), w: c.w, h: c.h };
        var free = true;
        for (var o = 0; o < obstacles.length && free; o++) {
          if (obstacles[o].id !== c.id && !(pass === 1 && obstacles[o].soft) && libraryBoxesOverlap(box, obstacles[o])) free = false;
        }
        for (var p = 0; p < placed.length && free; p++) if (libraryBoxesOverlap(box, placed[p])) free = false;
        if (free) {
          placed.push(box);
          done = true;
        }
      }
    }
  }
  return placed;
}
/** Screen radius that clears a planet and every moon orbiting it: the farthest moon centre plus its own radius; a planet with no moons keeps its own. Pure. */
function libraryCloudRadius(scene, pos, planetId) {
  var base = pos[planetId].r;
  var far = base;
  for (var i = 0; i < scene.nodes.length; i++) {
    var n = scene.nodes[i];
    if (n.kind !== "moon" || n.owner !== planetId) continue;
    var d = Math.sqrt(Math.pow(pos[n.id].x - pos[planetId].x, 2) + Math.pow(pos[n.id].y - pos[planetId].y, 2)) + pos[n.id].r;
    if (d > far) far = d;
  }
  return far;
}
/** The label candidates and obstacle boxes for a frame, and the boxes libraryPlaceLabels settles on. A planet's label tries spots
 * just outside its moon cloud. Pure. */
export function libraryLabelPlan(scene, pos, ask, measure, W, H) {
  var cands = [];
  var obstacles = [];
  for (var n2 = 0; n2 < scene.nodes.length; n2++) {
    var nd = scene.nodes[n2];
    var np = pos[nd.id];
    obstacles.push({ id: nd.id, x: np.x - np.r, y: np.y - np.r, w: 2 * np.r, h: 2 * np.r, soft: nd.kind === "moon" });
    var asked = nd.id === ask.selId || nd.id === ask.hoverId || nd.id === ask.focusId;
    if (nd.raw && !asked) continue;
    if (nd.kind === "moon" && !asked && !(ask.query && ask.match[nd.id]) && scene.moons >= 12) continue;
    cands.push({ id: nd.id, text: nd.label, x: np.x, y: np.y, r: nd.kind === "planet" ? libraryCloudRadius(scene, pos, nd.id) : np.r, w: Math.ceil(measure(nd.label)) + 16, h: 20, prio: asked ? 0 : nd.kind === "sun" ? 1 : nd.kind === "planet" ? 2 : 3, depth: np.depth });
  }
  cands.sort(function (a, b) { return a.prio - b.prio || a.depth - b.depth; });
  return { cands: cands, obstacles: obstacles, placed: libraryPlaceLabels(cands, obstacles, W, H) };
}
/** The selected node's id: an open row's key, else the planet or sun chosen on the map. */
