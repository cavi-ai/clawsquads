import { SNAPSHOT, esc, faceMarkup, state } from "../core/01-squad-query.js";
import { JOURNEY_CONFETTI_TOKENS, JOURNEY_GLYPHS, JOURNEY_HERO_H, JOURNEY_HERO_STEP, JOURNEY_WALK_MS, displayNameOf, journeyCurrentWorld, journeyGlyph, journeyMotionOn, journeyStarPath, playSfx } from "./03-card-retry-button.js";
import { journeyTimedClass, journeyTimedRemove, journeyWalk } from "./03a-journey-who-card.js";
import { journeyCameraStep, journeyCutClear, journeyCutNews, journeyCutQueue } from "./03c-journey-theater.js";
import { journeyFightInView } from "./03d-journey-edges.js";
import { findMember } from "../squad/04b-empty-catalog.js";
import { ageWords } from "../squad/05b-away-recap-markup.js";
// ---------------------------------------------------------------------------------------------
// JOURNEY battle: each hero is a fighter beside the card it holds. Its stance is the card's status, it strikes while
// the card runs, and the boss bar, the party stats and the battle log read the same live data as the road.
var JOURNEY_ROLE_CLASS = { coordinator: "staff", builder: "hammer", reviewer: "blade", researcher: "bow" };
var JOURNEY_CLASSES = ["blade", "staff", "bow", "hammer"];
export var JOURNEY_CLASS_WORD = { blade: "Blade", staff: "Staff", bow: "Bow", hammer: "Hammer" };
var JOURNEY_LOG_ROWS = 8;
var JOURNEY_BEAT_MS = 300;
var JOURNEY_BOSS_SEGMENTS = 8;
var JOURNEY_CHEER_MS = 520;
export var JOURNEY_SLASH_ART = '<svg viewBox="0 0 64 64" aria-hidden="true" focusable="false"><path d="M8 52 C18 16 46 6 58 10 C40 14 24 28 20 56 Z"/></svg>';
JOURNEY_GLYPHS.blade = '<path class="a-main" d="M12.4 1.5 H14.5 V3.6 L7.2 10.9 L5.1 8.8 Z"/><path class="a-line" d="M3.4 7.6 L8.4 12.6 M2 14 L5 11"/>';
JOURNEY_GLYPHS.staff = '<rect class="a-main" x="7.2" y="5" width="1.6" height="10" rx="0.8"/><circle class="a-main" cx="8" cy="3.6" r="2.6"/>';
JOURNEY_GLYPHS.bow = '<path class="a-line" d="M4.5 1.8 Q13.5 8 4.5 14.2"/><path class="a-thin" d="M4.5 1.8 V14.2 M4.5 8 H12"/>';
JOURNEY_GLYPHS.hammer = '<rect class="a-main" x="7.2" y="5.5" width="1.6" height="9.5" rx="0.8"/><rect class="a-main" x="3.2" y="1.4" width="9.6" height="5.4" rx="1.4"/>';
JOURNEY_GLYPHS.chest = '<path class="a-main" d="M2 7 C2 4 4.4 3 8 3 C11.6 3 14 4 14 7 Z"/><rect class="a-main" x="2" y="8" width="12" height="5.6" rx="1"/><rect class="a-dark" x="7" y="6.4" width="2" height="3.6" rx="0.7"/>';
JOURNEY_GLYPHS.shield = '<path class="a-main" d="M8 1.4 L13.6 3.4 V8 C13.6 11.3 11 13.7 8 14.7 C5 13.7 2.4 11.3 2.4 8 V3.4 Z"/>';
JOURNEY_GLYPHS.star = '<path class="a-main" d="' + journeyStarPath(8, 8, 7) + '"/>';

/** A stable number for a text: the same member always draws the same weapon. */
export function journeyHash(text) {
  var s = String(text == null ? "" : text);
  var h = 0;
  for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}
/** A member's weapon: the stock roles carry their own, any other role keeps one by its id. */
export function journeyHeroClass(member) {
  var role = member && member.role ? String(member.role) : "";
  if (JOURNEY_ROLE_CLASS[role]) return JOURNEY_ROLE_CLASS[role];
  return JOURNEY_CLASSES[journeyHash(member && member.id) % JOURNEY_CLASSES.length];
}
/** A member's colour token: its place in the roster. */
export function journeyHeroTone(memberId) {
  var members = SNAPSHOT.members || [];
  for (var i = 0; i < members.length; i++) if (members[i].id === memberId) return JOURNEY_CONFETTI_TOKENS[i % JOURNEY_CONFETTI_TOKENS.length];
  return JOURNEY_CONFETTI_TOKENS[2];
}
/** What a hero does at its node: fights a running card, presents one in review, is stunned by a blocked one, stands by a cleared one, rests at the camp. */
export function journeyStance(mode, status) {
  if (mode === "active") return status === "review" ? "present" : "fight";
  if (mode === "blocked") return "stunned";
  if (mode === "cleared") return "victor";
  return "rest";
}
/** Where a hero stands beside its node: left of it first, then right, each further pair a step out. */
function journeyFlank(slot, size) {
  return (slot % 2 === 0 ? -1 : 1) * (size / 2 + 38 + Math.floor(slot / 2) * JOURNEY_HERO_STEP);
}
/** Where the hero in a slot stands beside a node: its centre, its top with its feet on the road there, and whether it faces left. */
export function journeyStand(anchor, slot, pts, start) {
  var off = journeyFlank(slot, anchor.size);
  var centre = anchor.x + off;
  var left = off > 0;
  var here = pts[anchor.si];
  var roadY = left ? (pts[anchor.si + 1] ? journeyRoadY(here, pts[anchor.si + 1], centre) : anchor.y) : journeyRoadY(anchor.si > 0 ? pts[anchor.si - 1] : start, here, centre);
  return { centre: centre, top: journeyStandTop(roadY), left: left };
}
/** Top of a hero whose feet are on the road at height roadY. */
export function journeyStandTop(roadY) {
  return Math.max(2, roadY + 8 - JOURNEY_HERO_H);
}
/** The road's height at x between two stops; the stretch is the curve journeySegment draws. */
function journeyRoadY(p, q, x) {
  if (!p || !q || q.x === p.x) return q ? q.y : p ? p.y : 0;
  var want = Math.max(0, Math.min(1, (x - p.x) / (q.x - p.x)));
  var lo = 0;
  var hi = 1;
  for (var i = 0; i < 14; i++) {
    var t = (lo + hi) / 2;
    if (1.5 * t - 1.5 * t * t + t * t * t < want) lo = t;
    else hi = t;
  }
  var u = (lo + hi) / 2;
  return Math.round(p.y + (q.y - p.y) * (3 * u * u - 2 * u * u * u));
}
export function journeyCompact(n) {
  if (n >= 1000000) return Math.round(n / 100000) / 10 + "M";
  if (n >= 1000) return Math.round(n / 1000) + "k";
  return String(Math.round(n));
}
/** A length of time in the words ageWords uses. */
export function journeyDuration(ms) {
  var min = Math.max(1, Math.round(ms / 60000));
  return min < 60 ? min + " min" : Math.round(min / 6) / 10 + " h";
}
export function journeyLiveCard(cardId) {
  var list = state.live && state.live.cards && state.live.cards.ok ? state.live.cards.data.list || [] : [];
  for (var i = 0; i < list.length; i++) if (list[i].id === cardId) return list[i];
  return null;
}
/** The ledger's run numbers for a member, or null before the ledger has any. */
export function journeyMemberRun(memberId) {
  var ledger = state.live && state.live.ledger && state.live.ledger.ok ? state.live.ledger.data : null;
  var list = ledger && ledger.summary && ledger.summary.members ? ledger.summary.members : [];
  for (var i = 0; i < list.length; i++) if (list[i].member === memberId) return list[i];
  return null;
}
/** How much of a running card is left, judged by how long its member's runs usually take: the bar's percent and its words, or null when either time is unknown. */
function journeyFoeHealth(startedAt, usualMs, now) {
  if (!startedAt || !usualMs || usualMs <= 0) return null;
  var spent = Math.max(0, now - startedAt);
  var over = spent > usualMs;
  var age = ageWords(startedAt, now);
  return {
    pct: over ? 5 : Math.max(5, Math.round(100 - (spent / usualMs) * 100)),
    text: over ? age + ", past the usual " + journeyDuration(usualMs) : age === "now" ? "Just started, usually " + journeyDuration(usualMs) : age + " of about " + journeyDuration(usualMs),
  };
}
export function journeyFoeBar(node) {
  if (node.status !== "running" || node.kind === "boss" || !node.agentId) return "";
  var card = journeyLiveCard(node.id);
  var run = journeyMemberRun(node.agentId);
  var hp = journeyFoeHealth(card && card.startedAt, run && run.medianDurationMs, Date.now());
  if (!hp) return "";
  return '<span class="jhp jfoehp"><span class="jhp-bar"><i style="width:' + hp.pct + '%"></i></span>' + esc(hp.text) + "</span>";
}
/** A running level: a stone golem guarding its pennant. */
export function journeyGolemArt() {
  return (
    '<ellipse class="a-shade" cx="32" cy="58" rx="23" ry="5"/>' +
    '<rect class="a-post" x="44" y="5" width="3" height="30" rx="1.5"/><g class="jwave"><path class="a-ink" d="M47 6 L60 11.5 L47 17 Z"/></g>' +
    '<g class="jfoe"><rect class="a-deep" x="5" y="33" width="12" height="19" rx="6"/><rect class="a-deep" x="47" y="33" width="12" height="19" rx="6"/>' +
    '<path class="a-main" d="M13 58 C8 43 12 25 32 23 C52 25 56 43 51 58 Z"/>' +
    '<path class="a-deep" d="M16 58 C15 51 19 48 32 48 C45 48 49 51 48 58 Z"/>' +
    '<path class="a-dark" d="M18 34 L30 38 V40.5 L18 37.5 Z M46 34 L34 38 V40.5 L46 37.5 Z"/>' +
    '<circle class="a-ink" cx="25" cy="41.5" r="3.4"/><circle class="a-ink" cx="39" cy="41.5" r="3.4"/><circle class="a-dark" cx="25.9" cy="42" r="1.5"/><circle class="a-dark" cx="39.9" cy="42" r="1.5"/>' +
    '<path class="a-cut" d="M27 51 H37 M21 28 L25 32 L23 35 M44 29 L41 33"/></g>'
  );
}
/** A level waiting for review: a locked chest only the visitor can open. */
export function journeyChestArt() {
  return (
    '<ellipse class="a-shade" cx="32" cy="58" rx="24" ry="5"/>' +
    '<g class="jfoe"><path class="a-deep" d="M11 37 H53 V55 a3 3 0 0 1 -3 3 H14 a3 3 0 0 1 -3 -3 Z"/>' +
    '<path class="a-main" d="M11 37 C11 24 19 19 32 19 C45 19 53 24 53 37 Z"/>' +
    '<path class="a-deep" d="M17 37 C17 28 22 24 32 24 C42 24 47 28 47 37 Z"/>' +
    '<rect class="a-main" x="11" y="35" width="42" height="5"/>' +
    '<rect class="a-ink" x="26.5" y="32" width="11" height="13" rx="2.5"/><circle class="a-dark" cx="32" cy="37" r="2.1"/><rect class="a-dark" x="31.1" y="37" width="1.8" height="5" rx="0.9"/></g>' +
    '<path class="a-ray" d="M32 12 V4 M18 17 L13 10 M46 17 L51 10"/>'
  );
}
function journeyWeaponArt(cls) {
  if (cls === "hammer") return '<rect class="h-wood" x="42" y="47.5" width="21" height="3" rx="1.5"/><rect class="h-steel" x="59" y="40" width="10" height="18" rx="3"/>';
  if (cls === "staff") return '<rect class="h-wood" x="16" y="47.6" width="53" height="2.8" rx="1.4"/><circle class="h-orb" cx="70" cy="49" r="5"/>';
  if (cls === "bow") return '<path class="h-bow" d="M29 49 Q42 64 55 49"/><path class="h-string" d="M29 49 H55"/>';
  return '<rect class="h-steel" x="43" y="47.3" width="25" height="3.4" rx="1.2"/><rect class="h-gold" x="45" y="44" width="2.6" height="10" rx="1.2"/><circle class="h-gold" cx="40" cy="49" r="2"/>';
}
/** A hero's body under its face: boots, legs, tunic, the back arm and the arm that holds its weapon. A coordinator wears a cape. */
function journeyHeroBody(cls, lead) {
  return (
    '<svg class="jh-body" viewBox="0 0 64 78" aria-hidden="true" focusable="false">' +
    '<ellipse class="h-shadow" cx="32" cy="74" rx="15" ry="3"/>' +
    (lead ? '<path class="h-cape" d="M24 32 C14 44 12 58 16 71 L29 66 L30 34 Z"/>' : "") +
    '<rect class="h-arm2" x="17" y="34" width="6" height="15" rx="3"/>' +
    (cls === "blade" ? '<circle class="h-shield" cx="19" cy="46" r="9"/><circle class="h-boss" cx="19" cy="46" r="3.5"/>' : "") +
    '<g class="jh-leg jh-leg-a"><rect class="h-leg" x="24" y="54" width="7" height="16" rx="3"/><rect class="h-boot" x="23" y="66.5" width="10" height="5.5" rx="2.5"/></g>' +
    '<g class="jh-leg jh-leg-b"><rect class="h-leg" x="33" y="54" width="7" height="16" rx="3"/><rect class="h-boot" x="32" y="66.5" width="10" height="5.5" rx="2.5"/></g>' +
    '<rect class="h-tunic" x="21" y="30" width="22" height="28" rx="8"/><rect class="h-belt" x="21" y="49" width="22" height="4"/>' +
    '<g class="jh-arm">' + journeyWeaponArt(cls) + '<rect class="h-arm" x="39" y="34" width="6" height="17" rx="3"/></g></svg>'
  );
}
export function journeyEmote(stance) {
  if (stance === "stunned") return '<span class="jh-emote e-stars"><i>✦</i><i>✦</i><i>✦</i></span>';
  if (stance === "present") return '<span class="jh-emote e-bang">!</span>';
  if (stance === "rest") return '<span class="jh-emote e-zz"><i>z</i><i>z</i></span>';
  return "";
}
/** Whether a member leads the squad: a coordinator wears the cape. */
export function journeyHeroLead(member) {
  return !!member && (member.tier === "coordinator" || member.role === "coordinator");
}
/** The fighter itself: its body with the weapon arm, and its face for a head. */
export function journeyHeroFigure(face, cls, lead) {
  return '<span class="jh-flip"><span class="jh-rig">' + journeyHeroBody(cls, lead) + '<span class="jh-head face">' + face + "</span></span></span>";
}
export function journeyHeroMarkup(at) {
  var m = findMember(at.memberId) || { id: at.memberId };
  var prev = state.journeyHeroPos[at.memberId];
  var from = prev && typeof prev.k === "number" && prev.k !== at.k ? prev.k : "";
  var cls = journeyHeroClass(m);
  var stance = journeyStance(at.mode, at.status);
  var lead = journeyHeroLead(m);
  return (
    '<span class="jhero c-' + cls + " s-" + stance + (lead ? " lead" : "") + '" data-hero="' + esc(at.memberId) + '" data-node="' + esc(at.nodeId) + '" data-k="' + at.k +
    '" data-slot="' + at.slot + '" data-slots="' + at.slots + '" data-from="' + from + '" data-stance="' + stance + '" data-class="' + cls +
    '" style="--hc:var(--' + journeyHeroTone(at.memberId) + ')" aria-hidden="true">' +
    '<span class="jplate">' + esc(displayNameOf(at.memberId)) + "</span>" +
    journeyHeroFigure(faceMarkup(m), cls, lead) + journeyEmote(stance) + "</span>"
  );
}
/** The cards of a boss's world besides the boss: how many there are and how many are still open. */
export function journeyBossParts(node, world) {
  var parts = 0;
  var open = 0;
  for (var i = 0; i < world.nodes.length; i++) {
    if (world.nodes[i].id === node.id) continue;
    parts++;
    if (world.nodes[i].state !== "cleared") open++;
  }
  return { parts: parts, open: open };
}
/** The boss in play: one a member is fighting now, else the current world's standing boss. */
function journeyBossInPlay(journey) {
  var current = journeyCurrentWorld(journey);
  var waiting = null;
  for (var w = 0; w < journey.worlds.length; w++) {
    for (var n = 0; n < journey.worlds[w].nodes.length; n++) {
      var node = journey.worlds[w].nodes[n];
      if (node.kind !== "boss" || node.state === "cleared") continue;
      if (node.state === "active") return { node: node, world: journey.worlds[w] };
      if (journey.worlds[w] === current && !waiting) waiting = { node: node, world: journey.worlds[w] };
    }
  }
  return waiting;
}
/** A bounded segmented bar and the exact number of open parts. */
export function journeyBossHudMarkup(journey) {
  var play = journeyBossInPlay(journey);
  if (!play) return "";
  var boss = play.node;
  var p = journeyBossParts(boss, play.world);
  if (!p.parts) return "";
  var segments = Math.min(p.parts, JOURNEY_BOSS_SEGMENTS);
  var lit = Math.ceil(p.open * segments / p.parts);
  var segs = "";
  for (var s = 0; s < segments; s++) segs += "<i" + (s < lit ? ' class="on"' : "") + "></i>";
  return (
    '<div class="jbosshud" aria-hidden="true"><span class="jbh-tag">' + journeyGlyph("castle", "red") + 'Boss</span><span class="jbh-name">' + esc(boss.title) + '</span><span class="jbh-bar">' + segs +
    '</span><span class="jbh-left">' + (p.open ? p.open + " of " + p.parts + " parts left" : "Ready to finish") + "</span></div>"
  );
}
/** A member's standing in the party: its weapon, its level (one more than the cards it cleared) and the ledger's tools a run and tokens. */
export function journeyHeroStats(memberId, journey) {
  var cleared = 0;
  for (var w = 0; w < journey.worlds.length; w++) {
    for (var n = 0; n < journey.worlds[w].nodes.length; n++) {
      var node = journey.worlds[w].nodes[n];
      if (node.agentId === memberId && node.state === "cleared") cleared++;
    }
  }
  var cls = journeyHeroClass(findMember(memberId) || { id: memberId });
  var run = journeyMemberRun(memberId);
  var parts = [JOURNEY_CLASS_WORD[cls]];
  if (run && run.toolCallsPerRun) parts.push(Math.round(run.toolCallsPerRun) + " tools a run");
  if (run && run.tokens) parts.push(journeyCompact(run.tokens) + " tokens");
  return { cls: cls, level: cleared + 1, cleared: cleared, line: parts.join(" · ") };
}
function journeyProgram(binary) {
  var parts = String(binary || "").split("/");
  return parts[parts.length - 1] || "a program";
}
/** The battle log: what each card's member last did and every action the Guard stopped, newest first. */
export function journeyLogRows(journey, live, now) {
  /** @type {any[]} */
  var rows = [];
  var list = live && live.cards && live.cards.ok ? live.cards.data.list || [] : [];
  var byId = {};
  for (var i = 0; i < list.length; i++) byId[list[i].id] = list[i];
  for (var w = 0; w < journey.worlds.length; w++) {
    for (var n = 0; n < journey.worlds[w].nodes.length; n++) {
      var node = journey.worlds[w].nodes[n];
      var card = byId[node.id];
      if (!card) continue;
      var who = node.agentId ? displayNameOf(node.agentId) : "The squad";
      /** @type {any} */
      var row = null;
      if (card.status === "running") row = { at: card.startedAt || card.updatedAt, tone: "run", glyph: "blade", text: who + " took on " + node.title };
      else if (card.status === "review") row = { at: card.updatedAt, tone: "review", glyph: "chest", text: who + " finished " + node.title + " and waits for your review" };
      else if (card.status === "blocked") row = { at: card.updatedAt, tone: "stop", glyph: "star", text: node.title + " stopped " + who };
      else if (card.status === "done") {
        row = { at: card.updatedAt, tone: "done", glyph: node.kind === "boss" ? "castle" : node.kind === "enemy" ? "bug" : "flag", text: who + (node.kind === "boss" ? " beat the boss " : node.kind === "enemy" ? " squashed " : " cleared ") + node.title };
      }
      if (!row || !row.at) continue;
      row.cardId = node.id;
      rows.push(row);
    }
  }
  var events = live && live.guard && live.guard.ok ? live.guard.data.events || [] : [];
  for (var g = 0; g < events.length; g++) {
    var ev = events[g];
    if (!ev || !ev.at) continue;
    rows.push({ at: ev.at, tone: "guard", glyph: "shield", guard: true, text: "The Guard stopped " + displayNameOf(ev.member) + ": " + journeyProgram(ev.binary) + (ev.host ? " to " + ev.host + (ev.port ? ":" + ev.port : "") : "") });
  }
  rows.sort(function (a, b) { return b.at - a.at || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0); });
  rows = rows.slice(0, JOURNEY_LOG_ROWS);
  for (var r = 0; r < rows.length; r++) rows[r].age = ageWords(rows[r].at, now);
  return rows;
}
var JOURNEY_LOG_TONE = { run: "cyan", review: "gold", stop: "red", done: "lime", guard: "orange" };
export function journeyLogItems(rows) {
  var items = "";
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var inner = journeyGlyph(r.glyph, JOURNEY_LOG_TONE[r.tone]) + '<span class="jl-text">' + esc(r.text) + '</span><span class="jl-age">' + esc(r.age) + "</span>";
    var open = r.guard ? '<button type="button" class="jlrow" data-move="guard">' : r.cardId ? '<button type="button" class="jlrow" data-jfocus="' + esc(r.cardId) + '">' : "";
    items += '<li class="jl-' + r.tone + '">' + (open ? open + inner + "</button>" : '<div class="jlrow">' + inner + "</div>") + "</li>";
  }
  return items;
}
export function journeyLogMarkup(journey) {
  var rows = journeyLogRows(journey, state.live, Date.now());
  if (!rows.length) return "";
  return '<section class="panel jlogp" aria-label="Battle log"><div class="phead"><h2>Battle log</h2></div><ol class="jlog">' + journeyLogItems(rows) + "</ol></section>";
}

export function journeyBattleState() {
  if (!state.journeyBattle) state.journeyBattle = { timer: null, squad: "", next: {}, count: {}, guardSeen: null, tokens: null, running: null, cuts: [], cutTimer: null, cam: null };
  return state.journeyBattle;
}
/** The move a hero makes on its nth beat in a stance and the wait before its next; every fourth strike of a fight lands heavy. */
export function journeyBattleBeat(stance, n, seed) {
  var jitter = seed % 1200;
  if (stance === "fight") return { move: n % 4 === 0 ? "heavy" : "strike", wait: 2100 + jitter };
  if (stance === "stunned") return { move: "taunt", wait: 3600 + jitter };
  if (stance === "victor") return { move: "cheer", wait: 6400 + jitter * 3 };
  return { move: "", wait: 4000 };
}
/** Guard events absent from the previous successful read and each member's token gain. */
function journeyBattleNews(marks, live) {
  var out = { guard: [], tokens: [] };
  if (live && live.guard && live.guard.ok) {
    var events = live.guard.data.events || [];
    var seen = new Set();
    for (var i = 0; i < events.length; i++) {
      var event = events[i];
      if (!event || !event.at) continue;
      var key = JSON.stringify([event.at, event.member, event.sandbox, event.binary, event.host, event.port, event.method, event.path]);
      if (!seen.has(key) && marks.guardSeen && !marks.guardSeen.has(key)) out.guard.push(event);
      seen.add(key);
    }
    marks.guardSeen = seen;
  }
  if (live && live.usage && live.usage.ok) {
    var now = {};
    for (var id in live.usage.data) {
      var t = live.usage.data[id] ? live.usage.data[id].tokens30d : null;
      if (typeof t !== "number") continue;
      now[id] = t;
      if (marks.tokens && typeof marks.tokens[id] === "number" && t > marks.tokens[id]) out.tokens.push({ memberId: id, gain: t - marks.tokens[id] });
    }
    marks.tokens = now;
  }
  return out;
}
export function journeyNodeEl(view, cardId) {
  var nodes = view.querySelectorAll(".jnode");
  for (var i = 0; i < nodes.length; i++) if (nodes[i].getAttribute("data-card") === cardId) return nodes[i];
  return null;
}
function journeyHeroEl(view, memberId) {
  var heroes = view.querySelectorAll(".jhero");
  for (var i = 0; i < heroes.length; i++) if (heroes[i].getAttribute("data-hero") === memberId) return heroes[i];
  return null;
}
function journeyCentre(el) {
  return { x: el.offsetLeft + el.offsetWidth / 2, y: el.offsetTop + el.offsetHeight / 2 };
}
/** One short-lived effect on the road's effect layer. */
function journeyFx(track, cls, x, y, ms, html) {
  var layer = track.querySelector(".jfx");
  if (!layer) return null;
  var el = document.createElement("span");
  el.className = cls;
  el.style.left = Math.round(x) + "px";
  el.style.top = Math.round(y) + "px";
  if (html) el.innerHTML = html;
  layer.appendChild(el);
  journeyTimedRemove(el, ms);
  return el;
}
function journeyFloat(track, x, y, text, tone, wait) {
  var el = journeyFx(track, "jfloat t-" + tone, x, y, 1500 + wait, "");
  if (!el) return;
  el.textContent = text;
  el.style.animationDelay = wait + "ms";
}
/** A word rising over a hero's head; several for one hero in the same read stack upward, one after the other. */
function journeyHeroFloat(track, hero, stacked, text, tone) {
  var id = hero.getAttribute("data-hero");
  var nth = stacked[id] || 0;
  stacked[id] = nth + 1;
  journeyFloat(track, hero.offsetLeft + hero.offsetWidth / 2, hero.offsetTop - 26 - nth * 26, text, tone, nth * 220);
}
/** The blow lands: the foe recoils and flashes, a slash or a ring marks the spot, sparks fly on, and a heavy one shakes the road. A blow on a foe in view is heard (sound). */
function journeyImpact(track, node, dir, tone, heavy, kind, sound) {
  if (!node.isConnected) return;
  if (sound && journeyFightInView(track, node)) playSfx(sound);
  var pad = node.querySelector(".jpad");
  var at = journeyCentre(node);
  if (pad && pad.animate) {
    pad.animate(
      [{ transform: "translateX(0) scale(1)", filter: "brightness(1)" }, { transform: "translateX(" + dir * (heavy ? 9 : 5) + "px) scale(0.92, 1.06)", filter: "brightness(2.3)", offset: 0.3 }, { transform: "translateX(0) scale(1)", filter: "brightness(1)" }],
      { duration: heavy ? 420 : 280, easing: "ease-out" },
    );
  }
  var mark = journeyFx(track, (kind === "slash" ? "jslash" : "jring") + (heavy ? " big" : ""), at.x, at.y, 520, kind === "slash" ? JOURNEY_SLASH_ART : "");
  if (mark) {
    mark.style.setProperty("--hc", tone);
    mark.style.setProperty("--sx", String(dir));
  }
  var count = heavy ? 9 : 5;
  for (var i = 0; i < count; i++) {
    var theta = 0.2 + i * (heavy ? 0.2 : 0.34);
    var reach = 24 + ((i * 17) % 22) + (heavy ? 12 : 0);
    var spark = journeyFx(track, "jspk", at.x, at.y, 620, "");
    if (!spark) continue;
    spark.style.setProperty("--dx", Math.round(dir * Math.cos(theta) * reach) + "px");
    spark.style.setProperty("--dy", Math.round(-Math.sin(theta) * reach) + "px");
    spark.style.setProperty("--hc", i % 2 ? tone : "var(--ink)");
  }
  if (heavy && track.parentNode) journeyTimedClass(track.parentNode, "jquake", 320);
}
/** An arrow or an orb from the hero's hand to its foe. */
function journeyBolt(track, hero, node, cls, dir, tone, heavy) {
  if (!hero.parentNode || !node.parentNode) return;
  var from = { x: hero.offsetLeft + hero.offsetWidth / 2 + dir * 24, y: hero.offsetTop + 56 };
  var to = journeyCentre(node);
  var bolt = journeyFx(track, "jbolt" + (cls === "bow" ? " arrow" : ""), 0, 0, 330, "");
  if (!bolt || !bolt.animate) return;
  bolt.style.setProperty("--hc", tone);
  var flip = dir < 0 ? " scaleX(-1)" : "";
  var lift = cls === "staff" ? -28 : -8;
  bolt.animate(
    [
      { transform: "translate(" + from.x + "px," + from.y + "px)" + flip },
      { transform: "translate(" + Math.round((from.x + to.x) / 2) + "px," + Math.round((from.y + to.y) / 2 + lift) + "px)" + flip, offset: 0.5 },
      { transform: "translate(" + to.x + "px," + to.y + "px)" + flip },
    ],
    { duration: 300, easing: "linear", fill: "forwards" },
  );
  setTimeout(function () { journeyImpact(track, node, dir, tone, heavy, cls === "staff" ? "ring" : "slash", cls === "staff" ? "orb" : "arrow"); }, 280);
}
/** The weapon arm's move for a blow: blade and hammer lunge and swing, bow and staff draw and loose. Returns the wait until the blow leaves the weapon. */
export function journeySwing(rig, arm, cls, heavy) {
  var ms = heavy ? 640 : 480;
  if (cls === "bow" || cls === "staff") {
    arm.animate(
      cls === "bow"
        ? [{ transform: "rotate(-88deg)", easing: "ease-out" }, { transform: "rotate(-100deg)", offset: 0.45 }, { transform: "rotate(-82deg)", offset: 0.55, easing: "ease-out" }, { transform: "rotate(-88deg)" }]
        : [{ transform: "rotate(-82deg)", easing: "ease-out" }, { transform: "rotate(-124deg)", offset: 0.36, easing: "ease-in" }, { transform: "rotate(-36deg)", offset: 0.5, easing: "ease-out" }, { transform: "rotate(-82deg)" }],
      { duration: ms },
    );
    rig.animate([{ transform: "translateX(0)", easing: "ease-out" }, { transform: "translateX(-6px)", offset: 0.45 }, { transform: "translateX(3px)", offset: 0.56, easing: "ease-out" }, { transform: "translateX(0)" }], { duration: ms });
    return ms * 0.5;
  }
  var reach = heavy ? 32 : 24;
  rig.animate(
    [
      { transform: "translateX(0) rotate(0deg)", easing: "ease-out" },
      { transform: "translateX(-9px) rotate(-8deg)", offset: 0.3, easing: "cubic-bezier(0.6, 0, 0.9, 0.5)" },
      { transform: "translateX(" + reach + "px) rotate(10deg)", offset: 0.5, easing: "ease-out" },
      { transform: "translateX(" + (reach - 5) + "px) rotate(7deg)", offset: 0.66, easing: "ease-in-out" },
      { transform: "translateX(0) rotate(0deg)" },
    ],
    { duration: ms },
  );
  arm.animate(
    [
      { transform: "rotate(-58deg)", easing: "ease-out" },
      { transform: "rotate(-140deg)", offset: 0.3, easing: "cubic-bezier(0.6, 0, 0.9, 0.5)" },
      { transform: "rotate(44deg)", offset: 0.5, easing: "ease-out" },
      { transform: "rotate(36deg)", offset: 0.66, easing: "ease-in-out" },
      { transform: "rotate(-58deg)" },
    ],
    { duration: ms },
  );
  return ms * 0.5;
}
/** A fighting hero's move: its weapon's swing, then the blow on its foe; a bow and a staff send a bolt there first. */
function journeyStrike(view, hero, heavy) {
  var track = view.querySelector(".jtrack");
  var node = journeyNodeEl(view, hero.getAttribute("data-node"));
  var rig = hero.querySelector(".jh-rig");
  var arm = hero.querySelector(".jh-arm");
  if (!track || !node || !rig || !arm || !rig.animate) return;
  var cls = hero.getAttribute("data-class");
  var dir = hero.classList.contains("left") ? -1 : 1;
  var tone = hero.style.getPropertyValue("--hc");
  var wait = journeySwing(rig, arm, cls, heavy);
  if (cls === "bow" || cls === "staff") setTimeout(function () { journeyBolt(track, hero, node, cls, dir, tone, heavy); }, wait);
  else setTimeout(function () { journeyImpact(track, node, dir, tone, heavy, "slash", heavy ? "heavy" : "strike"); }, wait);
}
/** The foe that stunned a hero lunges at it and the hero reels. */
function journeyTaunt(view, hero) {
  var node = journeyNodeEl(view, hero.getAttribute("data-node"));
  var rig = hero.querySelector(".jh-rig");
  if (!node || !rig || !rig.animate) return;
  var pad = node.querySelector(".jpad");
  var dir = hero.classList.contains("left") ? -1 : 1;
  if (pad && pad.animate) pad.animate([{ transform: "translateX(0) rotate(0deg)" }, { transform: "translateX(" + -dir * 18 + "px) rotate(" + -dir * 10 + "deg)", offset: 0.4 }, { transform: "translateX(0) rotate(0deg)" }], { duration: 420, easing: "ease-in-out" });
  setTimeout(function () {
    if (rig.parentNode) rig.animate([{ transform: "rotate(-14deg) translateX(0)" }, { transform: "rotate(-26deg) translateX(-8px)", offset: 0.35 }, { transform: "rotate(-14deg) translateX(0)" }], { duration: 360, easing: "ease-out" });
  }, 160);
}
function journeyCheer(hero) {
  var rig = hero.querySelector(".jh-rig");
  var arm = hero.querySelector(".jh-arm");
  if (!rig || !rig.animate) return;
  rig.animate([{ transform: "translateY(0)" }, { transform: "translateY(-14px)", offset: 0.4 }, { transform: "translateY(0)" }], { duration: JOURNEY_CHEER_MS, easing: "cubic-bezier(0.3, 1.4, 0.6, 1)" });
  if (arm && arm.animate && hero.getAttribute("data-class") !== "staff") arm.animate([{ transform: "rotate(-24deg)" }, { transform: "rotate(-150deg)", offset: 0.4 }, { transform: "rotate(-24deg)" }], { duration: JOURNEY_CHEER_MS, easing: "ease-in-out" });
}
/** Every hero standing on a card that was just cleared jumps for it. */
export function journeyCheerAt(view, cardId) {
  var heroes = view.querySelectorAll(".jhero");
  for (var i = 0; i < heroes.length; i++) if (heroes[i].getAttribute("data-node") === cardId) journeyCheer(heroes[i]);
}
/** A walking hero swings its legs and faces the way it goes, then turns back to its foe. */
export function journeyWalkPose(el, back, restLeft) {
  el.classList.add("walking");
  el.classList.toggle("left", back);
  setTimeout(function () {
    el.classList.remove("walking");
    el.classList.toggle("left", restLeft);
  }, JOURNEY_WALK_MS);
}
/** A replayed hero stands plain: no stance of the present, no emote; how it faced is kept for its way home. */
export function journeyReplayPose(hero) {
  hero.setAttribute("data-face", hero.classList.contains("left") ? "left" : "");
  hero.classList.remove("s-fight", "s-present", "s-stunned", "s-rest", "left");
  hero.classList.add("s-victor");
  var emote = hero.querySelector(".jh-emote");
  if (emote) emote.parentNode.removeChild(emote);
}
/** A replayed hero walks with its legs moving, facing the way it goes: to a card it won, where it jumps for it, or home, where it turns back to how it stood. */
export function journeyReplayWalk(hero, from, to, home) {
  journeyWalk(hero, [from, to]);
  journeyWalkPose(hero, from.x > to.x, home ? hero.getAttribute("data-face") === "left" : false);
  if (home) return JOURNEY_WALK_MS;
  var replay = state.journeyReplay;
  setTimeout(function () {
    if (state.journeyReplay === replay && hero.isConnected && journeyMotionOn()) journeyCheer(hero);
  }, JOURNEY_WALK_MS);
  return JOURNEY_WALK_MS + JOURNEY_CHEER_MS;
}
function journeyBattleTick() {
  var b = journeyBattleState();
  var view = document.getElementById("view-journey");
  if (!view || state.view !== "#journey" || !journeyMotionOn()) {
    clearInterval(b.timer);
    b.timer = null;
    return;
  }
  if (state.journeyReplay || document.hidden) return;
  var now = Date.now();
  journeyCameraStep(view, now, false);
  var heroes = view.querySelectorAll(".jhero");
  for (var i = 0; i < heroes.length; i++) {
    var hero = heroes[i];
    var id = hero.getAttribute("data-hero");
    if (b.next[id] === undefined) {
      b.next[id] = now + 500 + (journeyHash(id) % 1500);
      continue;
    }
    if (now < b.next[id] || hero.classList.contains("walking")) continue;
    var n = (b.count[id] = (b.count[id] || 0) + 1);
    var beat = journeyBattleBeat(hero.getAttribute("data-stance"), n, journeyHash(id + ":" + n));
    b.next[id] = now + beat.wait;
    if (beat.move === "strike" || beat.move === "heavy") journeyStrike(view, hero, beat.move === "heavy");
    else if (beat.move === "taunt") journeyTaunt(view, hero);
    else if (beat.move === "cheer") journeyCheer(hero);
  }
}
/** After every render: show what the read brought (a Guard block flares on its hero, a token gain floats off it, a taken card or a fallen boss plays its cut-in), put the theater camera back on its card and keep the fight's beat running while motion is on. */
export function journeyBattleAfterRender(view, events) {
  var b = journeyBattleState();
  var squad = SNAPSHOT.squad ? SNAPSHOT.squad.id : "";
  if (b.squad !== squad) {
    b.squad = squad;
    b.next = {};
    b.count = {};
    b.guardSeen = null;
    b.tokens = null;
    b.running = null;
    journeyCutClear(view);
    b.cam = null;
  }
  var news = journeyBattleNews(b, state.live);
  var cuts = state.journey ? journeyCutNews(b, state.journey, events) : [];
  journeyCameraStep(view, Date.now(), true);
  if (!journeyMotionOn()) return;
  journeyCutQueue(cuts);
  var track = view.querySelector(".jtrack");
  if (track) {
    var stacked = {};
    for (var g = 0; g < news.guard.length; g++) {
      var held = journeyHeroEl(view, news.guard[g].member);
      if (!held) continue;
      var ward = journeyFx(track, "jward", held.offsetLeft + held.offsetWidth / 2, held.offsetTop + 58, 900, "");
      if (ward) {
        ward.style.setProperty("--hc", "var(--gold)");
        if (journeyFightInView(track, held)) playSfx("guard");
      }
      journeyHeroFloat(track, held, stacked, "Guard stopped " + journeyProgram(news.guard[g].binary), "gold");
    }
    for (var t = 0; t < news.tokens.length; t++) {
      var gained = journeyHeroEl(view, news.tokens[t].memberId);
      if (gained) journeyHeroFloat(track, gained, stacked, "+" + journeyCompact(news.tokens[t].gain) + " tokens", "cyan");
    }
  }
  if (!b.timer) b.timer = setInterval(journeyBattleTick, JOURNEY_BEAT_MS);
}
