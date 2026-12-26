import { esc, faceMarkup, state } from "../core/01-squad-query.js";
import { JOURNEY_H, JOURNEY_KIND_WORD, displayNameOf, journeyArt, journeyHeroTargets, journeyMotionOn, playSfx } from "./03-card-retry-button.js";
import { journeyParallax, journeyTimedRemove, journeyWhoItems } from "./03a-journey-who-card.js";
import { JOURNEY_CLASS_WORD, journeyBattleState, journeyBossParts, journeyDuration, journeyHeroStats, journeyHeroTone, journeyLogItems, journeyLogRows, journeyMemberRun, journeyNodeEl, journeyStance } from "./03b-journey-battle.js";
import { journeyLeadLeft } from "./04-journey-after-render.js";
import { findMember } from "../squad/04b-empty-catalog.js";
import { render } from "../drawers/12-first-drawer-control.js";
// ---------------------------------------------------------------------------------------------
// JOURNEY theater and cut-ins: the theater puts the road alone on the whole tab between two bars while a camera frames
// the fight in play; a cut-in crosses the road when a member takes a card (VS) and when a boss falls (K.O.).
var JOURNEY_THEATER_LOG_ROWS = 3;
export var JOURNEY_CAM_DWELL_MS = 7000;
export var JOURNEY_CUT_MS = 2600;
var JOURNEY_CUT_MAX = 3;

export function journeyTheaterOn() {
  return !!state.journeyTheater && state.view === "#journey";
}
/** Fit the road inside the arena, including when the controls leave little vertical space. */
function journeyTheaterScale(height) {
  return Math.min(3, height / JOURNEY_H);
}
/** Sets the arena's zoom before the road is measured, so the road is laid out for the zoomed width. */
export function journeyTheaterFit(view) {
  var arena = view.querySelector(".jarena");
  if (arena && journeyTheaterOn() && arena.clientHeight) arena.style.setProperty("--jk", String(journeyTheaterScale(arena.clientHeight)));
}
export function journeyTheaterButton() {
  var on = journeyTheaterOn();
  return '<button type="button" class="btn ghost sm jtheaterbtn" data-jtheater="1" aria-pressed="' + on + '">' + (on ? "Exit theater" : "Theater") + "</button>";
}
/** The theater's lower bar: the party in one row and the newest lines of the battle log. */
export function journeyTheaterBarMarkup(journey) {
  var log = journeyLogItems(journeyLogRows(journey, state.live, Date.now()).slice(0, JOURNEY_THEATER_LOG_ROWS));
  return '<div class="jth"><ul class="jwho jth-party" aria-label="Who is doing what">' + journeyWhoItems(journey, false) + "</ul>" + (log ? '<ol class="jlog jth-log" aria-label="Battle log">' + log + "</ol>" : "") + "</div>";
}
/** The card the theater camera frames on a turn: the fights in road order, one a turn; with no fight a card in review, then a stopped one, then one a winner stands by. */
function journeyCameraPick(targets, turn) {
  var ranks = ["fight", "present", "stunned", "victor"];
  for (var r = 0; r < ranks.length; r++) {
    var at = [];
    for (var i = 0; i < targets.length; i++) {
      var t = targets[i];
      if (t.nodeId === "camp" || journeyStance(t.mode, t.status) !== ranks[r]) continue;
      var seen = false;
      for (var s = 0; s < at.length; s++) if (at[s].nodeId === t.nodeId) seen = true;
      if (!seen) at.push(t);
    }
    if (!at.length) continue;
    at.sort(function (a, b) { return a.k - b.k; });
    return at[turn % at.length].nodeId;
  }
  return "";
}
/** Centres the road on a card. */
export function journeyCameraLook(view, cardId, smooth) {
  var node = journeyNodeEl(view, cardId);
  var strip = view.querySelector(".jstrip");
  if (!node || !strip) return;
  var left = Math.max(0, Math.round(node.offsetLeft + node.offsetWidth / 2 - strip.clientWidth / 2));
  if (smooth && strip.scrollTo && journeyMotionOn()) strip.scrollTo({ left: left, behavior: "smooth" });
  else strip.scrollLeft = left;
}
/** The theater camera: it frames its pick when the theater opens and moves on after each dwell; settle puts a rebuilt road back on its card. A cut-in's hold keeps it there. */
export function journeyCameraStep(view, now, settle) {
  var b = journeyBattleState();
  if (!journeyTheaterOn()) {
    b.cam = null;
    return;
  }
  var active = document.activeElement;
  if (active && active.closest && active.closest("#view-journey .jnode")) return;
  var fresh = !b.cam;
  if (fresh) b.cam = { turn: 0, at: now, hold: 0, node: "" };
  else if (now >= b.cam.hold && now - b.cam.at >= JOURNEY_CAM_DWELL_MS) {
    b.cam.turn++;
    b.cam.at = now;
  } else if (!settle) return;
  if (now >= b.cam.hold) b.cam.node = journeyCameraPick(state.journey ? journeyHeroTargets(state.journey) : [], b.cam.turn) || b.cam.node;
  if (b.cam.node) journeyCameraLook(view, b.cam.node, !fresh && !settle);
}
export function journeyCameraHold(view, cardId, ms) {
  var cam = journeyBattleState().cam;
  if (!cam || !journeyNodeEl(view, cardId)) return;
  cam.node = cardId;
  cam.hold = Date.now() + ms;
  journeyCameraLook(view, cardId, true);
}
/** Opens or closes the theater and keeps focus on its button. Opening slides the bars in and plays the fight in play as a VS cut-in. */
export function journeyTheaterSet(on) {
  state.journeyTheater = on;
  state.journeyReplay = null;
  journeyCutClear();
  journeyBattleState().cam = null;
  render();
  var view = document.getElementById("view-journey");
  if (!view) return;
  var button = view.querySelector("[data-jtheater]");
  if (button) button.focus();
  var strip = view.querySelector(".jstrip");
  if (!on) {
    if (!strip) return;
    strip.scrollLeft = journeyLeadLeft(strip);
    state.journeyScroll[strip.getAttribute("data-strip")] = strip.scrollLeft;
    journeyParallax(strip);
    return;
  }
  if (!journeyMotionOn()) return;
  /** @type {any[][]} */
  var bars = [[view.querySelector(".jhud"), "-100%"], [view.querySelector(".jth"), "100%"]];
  for (var i = 0; i < bars.length; i++) {
    if (bars[i][0] && bars[i][0].animate) bars[i][0].animate([{ transform: "translateY(" + bars[i][1] + ")" }, { transform: "translateY(0)" }], { duration: 420, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
  }
  if (strip && strip.animate) strip.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 520, easing: "ease-out" });
  if (state.journey) journeyCutQueue(journeyCutIntro(state.journey));
}

export function journeyNodeAt(journey, cardId) {
  for (var w = 0; w < journey.worlds.length; w++) {
    for (var n = 0; n < journey.worlds[w].nodes.length; n++) if (journey.worlds[w].nodes[n].id === cardId) return { node: journey.worlds[w].nodes[n], world: journey.worlds[w] };
  }
  return null;
}
function journeyKindSeq(node) {
  return JOURNEY_KIND_WORD[node.kind] + " " + node.seq + " of " + node.ofKind;
}
/** The VS a member earns by taking a card: the card, its place among its kind and how long the member's runs usually take. */
function journeyCutVs(node) {
  var run = journeyMemberRun(node.agentId);
  return { kind: "vs", cardId: node.id, memberId: node.agentId, title: node.title, foe: node.kind, sub: journeyKindSeq(node) + (run && run.medianDurationMs > 0 ? " · usually " + journeyDuration(run.medianDurationMs) : "") };
}
/** The K.O. a fallen boss earns: who it belonged to and how many of its parts were cleared. */
export function journeyCutKo(journey, node) {
  var at = journeyNodeAt(journey, node.id);
  var p = at ? journeyBossParts(node, at.world) : { parts: 0, open: 0 };
  return { kind: "ko", cardId: node.id, memberId: node.agentId || "", title: node.title, foe: "boss", sub: journeyKindSeq(node) + (p.parts ? " · " + (p.parts - p.open) + " of " + p.parts + (p.parts === 1 ? " part" : " parts") + " cleared" : "") };
}
/** The cut-ins a read earns, three at most: a K.O. for each boss that fell, then a VS for each card a member took since the read before. */
export function journeyCutNews(marks, journey, events) {
  var out = [];
  var taken = [];
  var running = Object.create(null);
  for (var w = 0; w < journey.worlds.length; w++) {
    for (var n = 0; n < journey.worlds[w].nodes.length; n++) {
      var node = journey.worlds[w].nodes[n];
      if (node.status !== "running" || !node.agentId) continue;
      running[node.id] = node.agentId;
      if (marks.running && marks.running[node.id] !== node.agentId) taken.push(node);
    }
  }
  marks.running = running;
  for (var e = 0; e < events.length; e++) {
    var fell = events[e].type === "boss-defeated" ? journeyNodeAt(journey, events[e].cardId) : null;
    if (fell) out.push(journeyCutKo(journey, fell.node));
  }
  for (var t = 0; t < taken.length; t++) out.push(journeyCutVs(taken[t]));
  return out.slice(0, JOURNEY_CUT_MAX);
}
/** The cut-in the theater opens on: the fight its camera frames first. */
function journeyCutIntro(journey) {
  var at = journeyNodeAt(journey, journeyCameraPick(journeyHeroTargets(journey), 0));
  return at && at.node.status === "running" && at.node.agentId ? [journeyCutVs(at.node)] : [];
}
/** Whether the Journey plays a read's boss fall as its K.O. cut-in, which then stands in for the banner. */
export function journeyCutTakes(events) {
  if (state.view !== "#journey" || state.journeyReplay || !journeyMotionOn()) return false;
  for (var i = 0; i < events.length; i++) if (events[i].type === "boss-defeated") return true;
  return false;
}
function journeyCutMarkup(cut, journey) {
  var m = cut.memberId ? findMember(cut.memberId) || { id: cut.memberId } : null;
  var stats = m ? journeyHeroStats(cut.memberId, journey) : null;
  var did = cut.kind === "ko" ? "Beat the boss" : stats ? JOURNEY_CLASS_WORD[stats.cls] + " · Lv " + stats.level : "";
  var who = '<span class="jcut-txt"><b class="jcut-name">' + esc(m ? displayNameOf(cut.memberId) : "The squad") + '</b><span class="jcut-sub">' + esc(did) + "</span></span>" + (m ? '<span class="jcut-face face">' + faceMarkup(m) + "</span>" : "");
  return (
    '<div class="jcut k-' + cut.kind + " f-" + cut.foe + '" data-cut="' + esc(cut.cardId) + '" aria-live="polite" style="--hc:var(--' + (m ? journeyHeroTone(cut.memberId) : "gold") + ')">' +
    '<div class="jcut-band"><div class="jcut-side jcut-l">' + who + '</div><div class="jcut-mid">' + (cut.kind === "ko" ? "K.O." : "VS") + "</div>" +
    '<div class="jcut-side jcut-r"><span class="jcut-art">' + journeyArt(cut.foe, cut.kind === "ko" ? "cleared" : "active", cut.kind === "ko" ? "done" : "running") + '</span><span class="jcut-txt"><b class="jcut-name">' + esc(cut.title) +
    '</b><span class="jcut-sub">' + esc(cut.sub) + "</span></span></div></div></div>"
  );
}
/** Plays one cut-in across the road with its sting and returns how long it stays; none while motion is off. In the theater the camera goes to its card. */
export function journeyCutShow(view, cut) {
  var arena = view.querySelector(".jarena");
  if (!arena || !cut || !state.journey || !journeyMotionOn()) return 0;
  var old = arena.querySelector(".jcut");
  if (old) old.remove();
  var host = document.createElement("div");
  host.innerHTML = journeyCutMarkup(cut, state.journey);
  var el = host.firstChild;
  arena.appendChild(el);
  journeyTimedRemove(el, JOURNEY_CUT_MS);
  playSfx(cut.kind === "ko" ? "ko" : "vs");
  journeyCameraHold(view, cut.cardId, JOURNEY_CUT_MS);
  return JOURNEY_CUT_MS;
}
/** Plays the queued cut-ins one after another, each once a banner on screen has left; leaving the Journey, a replay or motion going off drops them. */
function journeyCutNext() {
  var b = journeyBattleState();
  b.cutTimer = null;
  var view = document.getElementById("view-journey");
  if (!b.cuts.length || !view || state.view !== "#journey" || state.journeyReplay || !journeyMotionOn()) {
    b.cuts = [];
    return;
  }
  if (document.getElementById("victory")) {
    b.cutTimer = setTimeout(journeyCutNext, 500);
    return;
  }
  b.cutTimer = setTimeout(journeyCutNext, journeyCutShow(view, b.cuts.shift()) + 240);
}
export function journeyCutQueue(cuts) {
  var b = journeyBattleState();
  b.cuts = b.cuts.concat(cuts);
  if (b.cuts.length && b.cutTimer === null) journeyCutNext();
}
export function journeyCutClear(view) {
  var b = journeyBattleState();
  if (b.cutTimer !== null) clearTimeout(b.cutTimer);
  b.cutTimer = null;
  b.cuts = [];
  var cut = view && view.querySelector(".jcut");
  if (cut) cut.remove();
}
