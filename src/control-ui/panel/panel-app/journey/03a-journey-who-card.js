import { SNAPSHOT, esc, faceMarkup, squadTitle, state } from "../core/01-squad-query.js";
import { guardChipMarkup } from "../forms/02b-preserved-work-task.js";
import { JOURNEY_BOX, JOURNEY_CONFETTI_TOKENS, JOURNEY_GROUND, JOURNEY_H, JOURNEY_HERO_H, JOURNEY_HERO_W, JOURNEY_REPLAY_MS, JOURNEY_SIZE, JOURNEY_WALK_MS, displayNameOf, journeyCampMarkup, journeyCampSlot, journeyCampWidth, journeyCurrentWorld, journeyFromLive, journeyGateArt, journeyGlyph, journeyHeroLeft, journeyHeroTargets, journeyMotionOn, journeyNodeMarkup, journeyNodeXs, journeyNodeY, journeySummitArt, journeyWhoWord, journeyWorldProgress } from "./03-card-retry-button.js";
import { journeyBossHudMarkup, journeyCheerAt, journeyHeroMarkup, journeyHeroStats, journeyHeroTone, journeyLogMarkup, journeyReplayPose, journeyReplayWalk, journeyStand, journeyStandTop, journeyWalkPose } from "./03b-journey-battle.js";
import { JOURNEY_CUT_MS, journeyCutClear, journeyCutKo, journeyCutShow, journeyTheaterBarMarkup, journeyTheaterButton, journeyTheaterFit, journeyTheaterOn } from "./03c-journey-theater.js";
import { journeyEdgesSync } from "./03d-journey-edges.js";
import { findMember } from "../squad/04b-empty-catalog.js";
import { skyBackdropMarkup, skyGroundColour } from "../squad/05-member-status.js";
import { ageWords } from "../squad/05b-away-recap-markup.js";
import { progressMarkup } from "../core/11-read-form.js";
import { render } from "../drawers/12-first-drawer-control.js";
/** The card the party list shows for a member: a running one, else one in review, else the newest by update. */
function journeyWhoCard(list, memberId) {
  var running = null;
  var review = null;
  var newest = null;
  for (var i = 0; i < list.length; i++) {
    var c = list[i];
    if (c.agentId !== memberId) continue;
    var at = c.updatedAt || 0;
    if (c.status === "running" && (!running || at > (running.updatedAt || 0))) running = c;
    if (c.status === "review" && (!review || at > (review.updatedAt || 0))) review = c;
    if (!newest || at > (newest.updatedAt || 0)) newest = c;
  }
  return running || review || newest;
}
/** One row per member: what it is on, and the node its row jumps to. */
function journeyWhoRows(journey) {
  var live = state.live && state.live.cards && state.live.cards.ok ? state.live.cards.data.list || [] : [];
  var ids = {};
  for (var w = 0; w < journey.worlds.length; w++) for (var n = 0; n < journey.worlds[w].nodes.length; n++) ids[journey.worlds[w].nodes[n].id] = true;
  var now = Date.now();
  var rows = [];
  for (var i = 0; i < journey.heroes.length; i++) {
    var memberId = journey.heroes[i].memberId;
    var card = journeyWhoCard(live, memberId);
    var text = "Nothing yet.";
    if (card) {
      var since = card.status === "running" ? card.startedAt || card.createdAt || card.updatedAt : card.status === "todo" || card.status === "backlog" || card.status === "ready" ? card.createdAt || card.updatedAt : card.updatedAt;
      var age = ageWords(since, now);
      text = journeyWhoWord(card.status) + (age ? " · " + age : "");
    }
    rows.push({
      memberId: memberId,
      name: displayNameOf(memberId),
      nodeId: card && ids[card.id] ? card.id : "",
      title: card && card.title ? card.title : "",
      text: text,
      tone: !card ? "idle" : card.status === "running" ? "run" : card.status === "review" ? "review" : card.status === "blocked" ? "stop" : card.status === "done" ? "done" : "next",
    });
  }
  return rows;
}
/** The party as list items: portrait and level, name, card and what the member does, with its weapon and ledger line when stats is set. */
export function journeyWhoItems(journey, withStats) {
  var rows = journeyWhoRows(journey);
  var items = "";
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var m = findMember(r.memberId) || { id: r.memberId };
    var stats = journeyHeroStats(r.memberId, journey);
    var inner = '<span class="jport" style="--hc:var(--' + journeyHeroTone(r.memberId) + ')"><span class="face avatar sm">' + faceMarkup(m) + '</span><span class="jlv">Lv ' + stats.level + '</span></span><span class="jrow-main"><span class="jrow-name">' + esc(r.name) + '</span>' + (r.title ? '<span class="jrow-card">' + esc(r.title) + "</span>" : "") + '<span class="jrow-do">' + esc(r.text) + "</span>" + (withStats ? '<span class="jrow-stats">' + journeyGlyph(stats.cls, "dim") + esc(stats.line) + "</span>" : "") + "</span>";
    items += '<li class="jr-' + r.tone + '">' + (r.nodeId ? '<button type="button" class="jrow" data-jfocus="' + esc(r.nodeId) + '">' + inner + "</button>" : '<div class="jrow">' + inner + "</div>") + "</li>";
  }
  return items;
}
function journeySideMarkup(journey) {
  return '<div class="jbelow"><section class="panel jside" aria-label="Who is doing what"><div class="phead"><h2>Who' + "'" + 's doing what</h2></div><ul class="jwho">' + journeyWhoItems(journey, true) + "</ul></section>" + journeyLogMarkup(journey) + "</div>";
}
/** The progress bar with its percent at the right, the Levels, Bosses and Enemies pills, then the replay and theater buttons; the theater heads it with the squad's name. */
function journeyHudMarkup(t) {
  return (
    '<div class="jhud">' + (journeyTheaterOn() ? '<span class="jth-title">' + esc(squadTitle(SNAPSHOT)) + "</span>" : "") + '<div class="jbar" role="progressbar" aria-label="Journey progress" aria-valuemin="0" aria-valuemax="' + t.total + '" aria-valuenow="' + t.cleared + '"><i style="width:' + t.percent + '%"></i></div>' +
    '<span class="jpct">' + t.percent + "%</span>" +
    '<div class="jpills"><span class="pill cyan">' + journeyGlyph("flag", "cyan") + "Levels " + t.levelsCleared + "/" + t.levelsTotal + "</span>" +
    '<span class="pill warn">' + journeyGlyph("castle", "orange") + "Bosses " + t.bossesDefeated + "/" + t.bossesTotal + "</span>" +
    '<span class="pill ' + (t.enemiesOpen ? "ko" : "dim") + '">' + journeyGlyph("bug", t.enemiesOpen ? "red" : "dim") + "Enemies " + t.enemiesOpen + "</span>" + guardChipMarkup() + "</div>" +
    (t.cleared && journeyMotionOn() ? '<button type="button" class="btn ghost sm jreplay" data-jreplay="1">Replay the run</button>' : "") + journeyTheaterButton() + "</div>"
  );
}
/** One tab per world: its number, name and cleared count; a tab scrolls the road to its world. */
function journeyTabsMarkup(journey) {
  var current = journeyCurrentWorld(journey);
  var out = "";
  for (var w = 0; w < journey.worlds.length; w++) {
    var world = journey.worlds[w];
    var prog = journeyWorldProgress(world);
    var on = world === current;
    out +=
      '<button type="button" class="jtab' + (on ? " on" : "") + (prog.cleared === prog.total ? " won" : "") + '" data-jworld="' + esc(world.id) + '"' + (on ? ' aria-current="true"' : "") + ">" +
      '<span class="jwnum">World ' + (w + 1) + '</span><span class="jwname">' + esc(world.name) + '</span><span class="jwprog">' + prog.text + "</span>" +
      '<span class="jtbar"><i style="width:' + (prog.total ? Math.round((prog.cleared / prog.total) * 100) : 0) + '%"></i></span></button>';
  }
  return '<div class="jtabs" role="group" aria-label="Worlds">' + out + "</div>";
}
function journeyGateMarkup(world, wi, current) {
  var prog = journeyWorldProgress(world);
  var cls = prog.cleared === prog.total ? "cleared" : world === current ? "active" : "ahead";
  return (
    '<div class="jgate ' + cls + '" data-stop="gate" data-world="' + esc(world.id) + '" data-walked="' + (world.nodes.length && world.nodes[0].state === "cleared" ? 1 : 0) + '" aria-hidden="true">' + journeyGateArt(wi + 1, cls !== "ahead") +
    '<span class="jgtext"><span class="jgname">' + esc(world.name) + '</span><span class="jgprog">' + prog.text + "</span></span></div>"
  );
}
function journeySummitMarkup(totals) {
  var won = totals.total > 0 && totals.cleared === totals.total;
  return (
    '<div class="jsummit' + (won ? " won" : "") + '" data-stop="summit" data-walked="' + (won ? 1 : 0) + '" aria-hidden="true">' + journeySummitArt(won) +
    '<span class="jgtext"><span class="jgname">Summit</span><span class="jgprog">' + (won ? "Reached" : totals.total - totals.cleared + " to go") + "</span></span></div>"
  );
}
/** The road: the boss bar over it, then scenery, camp, every stop in path order (a gate ahead of each world when there are several), the summit, the heroes and the effect layer. journeyPlace positions it. */
function journeyStageMarkup(journey, targets) {
  var current = journeyCurrentWorld(journey);
  var gates = journey.worlds.length > 1;
  var stops = "";
  for (var w = 0; w < journey.worlds.length; w++) {
    var world = journey.worlds[w];
    var prog = journeyWorldProgress(world);
    if (gates) stops += journeyGateMarkup(world, w, current);
    for (var j = 0; j < world.nodes.length; j++) {
      var node = world.nodes[j];
      var standing = false;
      for (var s = 0; s < targets.length; s++) if (targets[s].nodeId === node.id && targets[s].memberId === node.agentId) standing = true;
      stops += journeyNodeMarkup(node, node.state === "blocked" && !state.journeySeenBlocked[node.id], node.kind === "boss" && prog.cleared < prog.total, standing, world);
    }
  }
  var heroes = "";
  for (var h = 0; h < targets.length; h++) heroes += journeyHeroMarkup(targets[h]);
  // Tab to off-screen fights before walking the road. Focusing a node scrolls it into view
  // and removes its shortcut, so a shortcut after the road could disappear before its turn.
  return (
    '<div class="jarena">' + journeyBossHudMarkup(journey) + '<div class="jmarks" role="group" aria-label="Fights out of view"></div>' +
    '<div class="jstrip" data-strip="road" role="group" aria-label="The road"><div class="jtrack" style="height:' + JOURNEY_H + 'px">' +
    '<div class="jscene" aria-hidden="true"></div><svg class="jground" height="' + JOURNEY_H + '" aria-hidden="true" focusable="false"></svg>' +
    '<svg class="jroads" height="' + JOURNEY_H + '" aria-hidden="true" focusable="false"></svg>' + journeyCampMarkup() + stops + journeySummitMarkup(journey.totals) + heroes + '<div class="jfx" aria-hidden="true"></div></div></div></div>'
  );
}
export function renderJourney() {
  var cards = state.live && state.live.cards;
  if (!cards) return '<section class="panel">' + progressMarkup("live-journey", "Loading the journey", true) + "</section>";
  if (!cards.ok) return "";
  var journey = journeyFromLive(state.live);
  if (!journey.totals.total) {
    return '<section class="panel jempty"><p>No quests yet. Hand the squad its first task.</p><button type="button" class="btn" data-goto="/move=assign">ASSIGN TASK</button></section>';
  }
  var targets = journeyHeroTargets(journey);
  var theater = journeyTheaterOn();
  return (
    '<div class="jmap ' + (journeyMotionOn() ? "jmotion" : "jstill") + (theater ? " jtheater-on" : "") + '">' + journeyHudMarkup(journey.totals) +
    '<div class="jlayout"><div class="jstage">' + (theater ? "" : journeyTabsMarkup(journey)) + journeyStageMarkup(journey, targets) + "</div>" + (theater ? journeyTheaterBarMarkup(journey) : journeySideMarkup(journey)) + "</div></div>"
  );
}

/** A ridge of peaks across width, standing on base: the same shape for the same seed. */
function journeyRidge(width, base, low, high, step, seed) {
  var d = "M0 " + base;
  var x = 0;
  while (x < width + step) {
    seed = (seed * 16807) % 2147483647;
    d += " L" + x + " " + (base - low - (seed % (high - low)));
    seed = (seed * 16807) % 2147483647;
    x += Math.round(step * (0.6 + (seed % 80) / 100));
  }
  return d + " L" + x + " " + base + " Z";
}
/** A line of pines across width, standing on base. */
function journeyPines(width, base, seed) {
  var d = "";
  var x = 12;
  while (x < width) {
    seed = (seed * 16807) % 2147483647;
    var h = 26 + (seed % 38);
    var w = Math.round(h * 0.42);
    d += "M" + x + " " + base + " L" + (x + w / 2) + " " + (base - h) + " L" + (x + w) + " " + base + " Z ";
    seed = (seed * 16807) % 2147483647;
    x += w + 6 + (seed % 46);
  }
  return d;
}
/** Nine fireflies over the ground, at the same spots on every render. */
function journeyFlies() {
  var out = "";
  var seed = 5;
  for (var i = 0; i < 9; i++) {
    seed = (seed * 16807) % 2147483647;
    var x = (seed % 1000) / 10;
    seed = (seed * 16807) % 2147483647;
    out += '<i class="jfly" style="left:' + x.toFixed(1) + "%;top:" + (52 + (seed % 36)) + "%;animation-delay:" + (i * 0.7).toFixed(1) + 's"></i>';
  }
  return out;
}
// Scenery pinned to the strip: the camp's sky (skyBackdropMarkup), a moon, a far ridge and a pine line that drift by their depth as the road scrolls, and the ground band.
function journeyScene(width, uid, trackWidth) {
  var top = JOURNEY_H - JOURNEY_GROUND;
  var span = Math.max(0, (trackWidth || width) - width);
  var farW = Math.round(width + span * 0.15);
  var midW = Math.round(width + span * 0.4);
  return (
    skyBackdropMarkup(uid) + '<span class="jmoon"></span><i class="jshoot"></i>' +
    '<svg class="jlayer jl-far" data-depth="0.15" width="' + farW + '" height="' + JOURNEY_H + '" aria-hidden="true" focusable="false"><path d="' + journeyRidge(farW, top, 50, 140, 130, 11) + '"/></svg>' +
    '<svg class="jlayer jl-mid" data-depth="0.4" width="' + midW + '" height="' + JOURNEY_H + '" aria-hidden="true" focusable="false"><path d="' + journeyPines(midW, top, 29) + '"/></svg>' +
    '<svg class="jfloor" width="' + width + '" height="' + JOURNEY_H + '" aria-hidden="true" focusable="false"><rect x="0" y="' + top + '" width="' + width + '" height="' + JOURNEY_GROUND + '" style="fill:' + skyGroundColour() + '"/></svg>' +
    journeyFlies()
  );
}
/** Grass tufts along the ground for a track width. */
function journeyTufts(width) {
  var top = JOURNEY_H - JOURNEY_GROUND;
  var d = "";
  for (var x = 10; x < width; x += 26 + ((x * 7) % 13)) {
    d += "M" + x + " " + top + " v-5 h2 v5 z M" + (x + 4) + " " + top + " v-8 h2 v8 z M" + (x + 8) + " " + top + " v-4 h2 v4 z ";
  }
  return d;
}
function journeySegment(p, q) {
  var mid = Math.round((p.x + q.x) / 2);
  return "C" + mid + " " + p.y + " " + mid + " " + q.y + " " + q.x + " " + q.y;
}
/** One group per stretch of road into a stop; a stretch into a cleared stop is walked. */
function journeyRoadMarkup(start, pts) {
  var out = "";
  var prev = start;
  for (var i = 0; i < pts.length; i++) {
    var d = "M" + prev.x + " " + prev.y + " " + journeySegment(prev, pts[i]);
    out += '<g class="jseg' + (pts[i].state === "cleared" ? " walked" : "") + '" data-seg="' + i + '"><path class="jglow" d="' + d + '"/><path class="jedge" d="' + d + '"/><path class="jbody" d="' + d + '"/><path class="jdash" d="' + d + '"/></g>';
    prev = pts[i];
  }
  return out;
}
/** Points a hero walks through between two nodes of the road (-1 is the camp); each is the hero box's centre. */
function journeyWalkPoints(fromK, toK, anchors, end, camp) {
  var pts = [];
  if (fromK < 0) {
    if (!camp) return null;
    pts.push(camp);
  } else if (anchors[fromK]) pts.push({ x: anchors[fromK].x, y: anchors[fromK].heroTop + JOURNEY_HERO_H / 2 });
  else return null;
  var step = toK >= fromK ? 1 : -1;
  for (var k = fromK + step; k !== toK && k >= 0 && anchors[k]; k += step) pts.push({ x: anchors[k].x, y: anchors[k].heroTop + JOURNEY_HERO_H / 2 });
  pts.push(end);
  return pts;
}
function journeyWalkPath(pts) {
  var d = "M" + pts[0].x + " " + pts[0].y;
  for (var i = 1; i < pts.length; i++) d += " " + journeySegment(pts[i - 1], pts[i]);
  return d;
}
/** Moves el along the points once; its own left and top are where it rests after. */
export function journeyWalk(el, pts) {
  if (!el.animate || !pts || pts.length < 2) return;
  var pin = { left: "0px", top: "0px", offsetPath: 'path("' + journeyWalkPath(pts) + '")', offsetRotate: "0deg" };
  el.animate([Object.assign({ offsetDistance: "0%" }, pin), Object.assign({ offsetDistance: "100%" }, pin)], { duration: JOURNEY_WALK_MS, easing: "ease-in-out" });
}
/** Shifts each scenery layer by its depth as the road scrolls. */
export function journeyParallax(strip) {
  var layers = strip.querySelectorAll("[data-depth]");
  for (var i = 0; i < layers.length; i++) layers[i].style.transform = "translateX(" + -Math.round(strip.scrollLeft * Number(layers[i].getAttribute("data-depth"))) + "px)";
}
/** Read before the view is rebuilt: which node holds focus and how far the road is scrolled. */
export function journeyBeforeRender() {
  var active = document.activeElement;
  var node = active && active.closest ? active.closest(".jnode") : null;
  var strips = document.querySelectorAll("#view-journey .jstrip");
  for (var i = 0; i < strips.length; i++) {
    if (strips[i].clientWidth > 0) state.journeyScroll[strips[i].getAttribute("data-strip")] = strips[i].scrollLeft;
  }
  var theaterButton = active && active.closest && active.closest("#view-journey [data-jtheater]");
  return { focus: node ? node.getAttribute("data-card") : null, theaterButton: !!theaterButton };
}
export function journeyDrawerOpen() {
  return !!(state.node || state.add || state.move || state.cardView);
}
/** Applies the geometry to the road: track width, scenery, road, camp, stops, and each hero on the road beside its node, facing it (walking there when its node changed). */
export function journeyPlace(view, animate) {
  var motion = journeyMotionOn();
  var strip = view.querySelector(".jstrip");
  if (!strip) return;
  journeyTheaterFit(view);
  var width = strip.clientWidth;
  if (!width) return;
  var track = strip.querySelector(".jtrack");
  var stops = track.querySelectorAll("[data-stop]");
  var heroes = track.querySelectorAll(".jhero");
  var camp = track.querySelector(".jcamp");
  var campHeroes = 0;
  for (var c = 0; c < heroes.length; c++) if (heroes[c].getAttribute("data-node") === "camp") campHeroes++;
  var campW = journeyCampWidth(campHeroes);
  var cx = campW / 2;
  var start = { x: Math.round(cx + 30), y: JOURNEY_H - 34 };
  var lay = journeyNodeXs(width, stops.length, campW + 116);
  track.style.width = lay.trackWidth + "px";
  var scene = track.querySelector(".jscene");
  scene.style.width = width + "px";
  scene.innerHTML = journeyScene(width, "road", lay.trackWidth);
  var ground = track.querySelector(".jground");
  ground.setAttribute("width", lay.trackWidth);
  ground.innerHTML = '<path class="tufts" d="' + journeyTufts(lay.trackWidth) + '"/>';
  var pts = [];
  var anchors = [];
  for (var n = 0; n < stops.length; n++) {
    var stop = stops[n];
    var type = stop.getAttribute("data-stop");
    var x = lay.xs[n];
    var y = journeyNodeY(n, JOURNEY_H);
    stop.setAttribute("data-si", n);
    if (type === "node") {
      var size = JOURNEY_SIZE[stop.getAttribute("data-kind")];
      var topPx = y - size + 12;
      stop.style.left = x - size / 2 + "px";
      stop.style.top = topPx + "px";
      anchors.push({ x: x, y: y, size: size, si: n, heroTop: journeyStandTop(y) });
    } else {
      var box = JOURNEY_BOX[type];
      stop.style.left = x - box.w / 2 + "px";
      stop.style.top = y - box.h + box.sink + "px";
    }
    pts.push({ x: x, y: y, state: stop.getAttribute("data-walked") === "1" ? "cleared" : "ahead" });
  }
  for (var s = 0; s < anchors.length; s++) {
    var first = journeyStand(anchors[s], 0, pts, start);
    stops[anchors[s].si].setAttribute("data-stand", journeyHeroLeft(first.centre, lay.trackWidth) + "," + first.top);
  }
  var road = track.querySelector(".jroads");
  road.setAttribute("width", lay.trackWidth);
  road.setAttribute("viewBox", "0 0 " + lay.trackWidth + " " + JOURNEY_H);
  road.innerHTML = journeyRoadMarkup(start, pts);
  camp.style.width = campW + "px";
  camp.querySelector(".jtent").style.left = cx - 58 + "px";
  camp.querySelector(".jtent").style.top = JOURNEY_H - 98 + "px";
  camp.querySelector(".jfire").style.left = cx - 16 + "px";
  camp.querySelector(".jfire").style.top = JOURNEY_H - 60 + "px";
  var campAnchor = { x: journeyCampSlot(0, cx), y: JOURNEY_H - 12 - JOURNEY_HERO_H / 2 };
  for (var h = 0; h < heroes.length; h++) {
    var el = heroes[h];
    var k = Number(el.getAttribute("data-k"));
    var slot = Number(el.getAttribute("data-slot"));
    var centre;
    var top;
    var left;
    if (el.getAttribute("data-node") === "camp" || !anchors[k]) {
      centre = journeyCampSlot(slot, cx);
      top = JOURNEY_H - 12 - JOURNEY_HERO_H;
      left = centre > cx;
    } else {
      var at = journeyStand(anchors[k], slot, pts, start);
      centre = at.centre;
      top = at.top;
      left = at.left;
    }
    el.style.left = journeyHeroLeft(centre, lay.trackWidth) + "px";
    el.style.top = top + "px";
    el.classList.toggle("left", left);
    var from = el.getAttribute("data-from");
    if (animate && motion && from !== "" && from !== null) {
      journeyWalk(el, journeyWalkPoints(Number(from), k, anchors, { x: centre, y: top + JOURNEY_HERO_H / 2 }, campAnchor));
      journeyWalkPose(el, Number(from) > k, left);
    }
    el.setAttribute("data-from", "");
    state.journeyHeroPos[el.getAttribute("data-hero")] = { k: k, x: centre, y: top };
  }
  strip.onscroll = function () {
    journeyParallax(strip);
    journeyEdgesSync(view);
  };
  journeyParallax(strip);
}
/** Scrolls the road to a world's first stop; false when that world is not drawn. */
export function journeyShowWorld(worldId) {
  var stops = document.querySelectorAll("#view-journey [data-stop]");
  for (var i = 0; i < stops.length; i++) {
    if (stops[i].getAttribute("data-world") !== worldId) continue;
    var strip = stops[i].closest ? stops[i].closest(".jstrip") : null;
    if (!strip) return false;
    var left = Math.max(0, stops[i].offsetLeft - 96);
    if (strip.scrollTo && journeyMotionOn()) strip.scrollTo({ left: left, behavior: "smooth" });
    else strip.scrollLeft = left;
    return true;
  }
  return false;
}
/** Confetti pieces, fixed by index so a burst looks the same every time. */
function journeyConfetti(count) {
  var out = [];
  for (var i = 0; i < count; i++) {
    var angle = i * 2.399963;
    var r = 36 + ((i * 37) % 54);
    out.push({ dx: Math.round(Math.cos(angle) * r), dy: Math.round(Math.sin(angle) * r - 40), token: JOURNEY_CONFETTI_TOKENS[i % JOURNEY_CONFETTI_TOKENS.length], delay: (i * 23) % 120 });
  }
  return out;
}
/** The one-off effects a poll's events earn; none when motion is off. A cleared card bursts and sends a spark to the next open card; a cleared boss also flashes. */
export function journeyMoments(events, motion) {
  var out = [];
  if (!motion) return out;
  for (var i = 0; i < events.length; i++) {
    var t = events[i].type;
    if (t === "level-clear" || t === "enemy-defeated" || t === "boss-defeated") {
      out.push({ kind: "confetti", cardId: events[i].cardId });
      out.push({ kind: "spark", cardId: events[i].cardId });
    }
    if (t === "boss-defeated") out.push({ kind: "flash", cardId: events[i].cardId });
  }
  return out;
}
export function journeyTimedClass(el, cls, ms) {
  el.classList.add(cls);
  setTimeout(function () { el.classList.remove(cls); }, ms);
}
export function journeyTimedRemove(el, ms) {
  setTimeout(function () { el.remove(); }, ms);
}
/** A spark that runs the road from one node to another, then lights the one it reaches. */
function journeySpark(track, from, to) {
  var spark = document.createElement("i");
  spark.className = "jspark";
  spark.setAttribute("aria-hidden", "true");
  track.appendChild(spark);
  journeyWalk(spark, [
    { x: from.offsetLeft + from.offsetWidth / 2, y: from.offsetTop + from.offsetHeight - 12 },
    { x: to.offsetLeft + to.offsetWidth / 2, y: to.offsetTop + to.offsetHeight - 12 },
  ]);
  journeyTimedRemove(spark, JOURNEY_WALK_MS);
  setTimeout(function () { journeyTimedClass(to, "jlit", 700); }, JOURNEY_WALK_MS);
}
export function journeyPlayMoments(view, moments) {
  var nodes = view.querySelectorAll(".jnode");
  for (var m = 0; m < moments.length; m++) {
    var node = null;
    var at = -1;
    for (var i = 0; i < nodes.length; i++) if (nodes[i].getAttribute("data-card") === moments[m].cardId) { node = nodes[i]; at = i; }
    if (!node) continue;
    var track = node.parentNode;
    if (moments[m].kind === "flash") {
      journeyTimedClass(track.parentNode, "jflash", 800);
      continue;
    }
    if (moments[m].kind === "spark") {
      for (var j = at + 1; j < nodes.length; j++) {
        var st = nodes[j].getAttribute("data-state");
        if (st !== "active" && st !== "ahead") continue;
        journeySpark(track, node, nodes[j]);
        break;
      }
      continue;
    }
    var burst = document.createElement("div");
    burst.className = "jconf";
    burst.setAttribute("aria-hidden", "true");
    burst.style.left = node.offsetLeft + node.offsetWidth / 2 + "px";
    burst.style.top = node.offsetTop + node.offsetHeight / 3 + "px";
    var pieces = journeyConfetti(24);
    var html = "";
    for (var p = 0; p < pieces.length; p++) {
      html += '<i style="--dx:' + pieces[p].dx + "px;--dy:" + pieces[p].dy + "px;background:var(--" + pieces[p].token + ");animation-delay:" + pieces[p].delay + 'ms"></i>';
    }
    burst.innerHTML = html;
    track.appendChild(burst);
    journeyTimedRemove(burst, 1400);
    if (!state.journeyReplay) journeyCheerAt(view, moments[m].cardId);
  }
}
/** The order the road was won in: cleared nodes, oldest update first. */
function journeyReplayOrder(journey) {
  var out = [];
  for (var w = 0; w < journey.worlds.length; w++) {
    for (var n = 0; n < journey.worlds[w].nodes.length; n++) if (journey.worlds[w].nodes[n].state === "cleared") out.push(journey.worlds[w].nodes[n]);
  }
  out.sort(function (a, b) { return a.updatedAt - b.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0); });
  return out;
}
function journeyHudSet(view, cleared, total) {
  var pct = total ? Math.round((100 * cleared) / total) : 0;
  var progress = view.querySelector(".jbar");
  var bar = view.querySelector(".jbar i");
  var num = view.querySelector(".jpct");
  if (progress) progress.setAttribute("aria-valuenow", String(cleared));
  if (bar) bar.style.width = pct + "%";
  if (num) num.textContent = pct + "%";
}
/** Plays the run back: the road goes dark, then each cleared card lights in the order it was won while its hero walks to it; the view is rebuilt when it ends.
 * With since, only the cards cleared after it are played and the ones before stay lit. */
export function journeyReplayStart(since) {
  var view = document.getElementById("view-journey");
  var journey = state.journey;
  var map = view ? view.querySelector(".jmap") : null;
  if (!map || !journey || state.journeyReplay || !journeyMotionOn()) return;
  var won = journeyReplayOrder(journey);
  var order = [];
  var kept = [];
  for (var q = 0; q < won.length; q++) (since && won[q].updatedAt <= since ? kept : order).push(won[q]);
  if (!order.length) return;
  journeyCutClear(view);
  state.journeyReplay = map;
  journeyEdgesSync(view);
  var strip = view.querySelector(".jstrip");
  var camp = view.querySelector(".jcamp");
  var nodes = view.querySelectorAll(".jnode");
  var byId = {};
  for (var i = 0; i < nodes.length; i++) byId[nodes[i].getAttribute("data-card")] = nodes[i];
  for (var o = 0; o < order.length; o++) if (byId[order[o].id]) byId[order[o].id].classList.add("rp-wait");
  var segs = view.querySelectorAll(".jseg.walked");
  for (var s = 0; s < segs.length; s++) segs[s].classList.remove("walked");
  function light(stop) {
    for (var g = Number(stop.getAttribute("data-si")); g >= 0; g--) {
      var seg = view.querySelector('.jseg[data-seg="' + g + '"]');
      if (seg) seg.classList.add("walked");
      var before = view.querySelector('[data-si="' + (g - 1) + '"]');
      if (!before || before.getAttribute("data-stop") !== "gate") break;
    }
  }
  for (var k = 0; k < kept.length; k++) if (byId[kept[k].id]) light(byId[kept[k].id]);
  var heroes = view.querySelectorAll(".jhero");
  var party = {};
  for (var h = 0; h < heroes.length; h++) {
    heroes[h].classList.add("rp-off");
    journeyReplayPose(heroes[h]);
    party[heroes[h].getAttribute("data-hero")] = { el: heroes[h], left: heroes[h].style.left, top: heroes[h].style.top, at: null };
  }
  var button = view.querySelector("[data-jreplay]");
  if (button) {
    button.disabled = true;
    button.textContent = "Replaying";
  }
  journeyHudSet(view, kept.length, journey.totals.total);
  strip.scrollLeft = 0;
  var campAt = { x: camp.offsetWidth / 2, y: JOURNEY_H - 12 - JOURNEY_HERO_H / 2 };
  var done = 0;
  function finish() {
    if (state.journeyReplay !== map) return;
    state.journeyReplay = null;
    render();
  }
  function step() {
    if (state.journeyReplay !== map) return;
    if (state.view !== "#journey" || !map.parentNode || !journeyMotionOn()) {
      finish();
      return;
    }
    if (done >= order.length) {
      for (var id in party) {
        var back = party[id];
        back.el.classList.remove("rp-off");
        back.el.style.left = back.left;
        back.el.style.top = back.top;
        if (back.at) journeyReplayWalk(back.el, back.at, { x: parseFloat(back.left) + JOURNEY_HERO_W / 2, y: parseFloat(back.top) + JOURNEY_HERO_H / 2 }, true);
      }
      setTimeout(finish, JOURNEY_WALK_MS + 400);
      return;
    }
    var item = order[done++];
    var el = byId[item.id];
    var wait = JOURNEY_REPLAY_MS;
    if (el) {
      el.classList.remove("rp-wait");
      journeyTimedClass(el, "rp-pop", 600);
      light(el);
      journeyPlayMoments(view, [{ kind: "confetti", cardId: item.id }]);
      var mid = el.offsetLeft + el.offsetWidth / 2;
      if (strip.scrollTo) strip.scrollTo({ left: Math.max(0, mid - strip.clientWidth / 2), behavior: "smooth" });
      var who = item.agentId ? party[item.agentId] : null;
      if (who) {
        var stand = String(el.getAttribute("data-stand")).split(",");
        var to = { x: Number(stand[0]) + JOURNEY_HERO_W / 2, y: Number(stand[1]) + JOURNEY_HERO_H / 2 };
        who.el.classList.remove("rp-off");
        who.el.style.left = stand[0] + "px";
        who.el.style.top = stand[1] + "px";
        wait = Math.max(wait, journeyReplayWalk(who.el, who.at || campAt, to, false));
        who.at = to;
      }
    }
    journeyHudSet(view, kept.length + done, journey.totals.total);
    if (el && item.kind === "boss") {
      setTimeout(function () {
        if (state.journeyReplay === map) journeyCutShow(view, journeyCutKo(journey, item));
      }, wait);
      wait += JOURNEY_CUT_MS;
    }
    setTimeout(step, wait);
  }
  setTimeout(step, 400);
}
