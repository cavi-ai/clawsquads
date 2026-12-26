import { esc, faceMarkup, state } from "../core/01-squad-query.js";
import { displayNameOf, journeyHeroTargets } from "./03-card-retry-button.js";
import { journeyHeroTone, journeyNodeEl, journeyStance } from "./03b-journey-battle.js";
import { JOURNEY_CAM_DWELL_MS, journeyCameraHold, journeyCameraLook, journeyNodeAt, journeyTheaterOn } from "./03c-journey-theater.js";
import { findMember } from "../squad/04b-empty-catalog.js";
import { loadAvatars } from "../core/11b-resume-job.js";
// ---------------------------------------------------------------------------------------------
// JOURNEY edge markers: a fight the road has scrolled out of view keeps a chip at that edge of the arena, and the chip
// brings the road to it.
var JOURNEY_EDGE_MAX = 3;
export var JOURNEY_FOCUS_QUIET = false;

/** Which way a point on the road lies from the part of it in view: -1 left of it, 1 right of it, 0 in view. */
function journeyEdgeSide(scrollLeft, width, centre) {
  if (centre < scrollLeft) return -1;
  if (centre > scrollLeft + width) return 1;
  return 0;
}
export function journeyFightInView(track, element) {
  var strip = track.parentNode;
  return !!strip && strip.clientWidth > 0 &&
    journeyEdgeSide(strip.scrollLeft, strip.clientWidth, element.offsetLeft + element.offsetWidth / 2) === 0;
}
/** The fights on the road: one per card a member is fighting, in road order, with the first member fighting it. */
function journeyEdgeFights(targets) {
  var out = [];
  for (var i = 0; i < targets.length; i++) {
    var t = targets[i];
    if (t.nodeId === "camp" || journeyStance(t.mode, t.status) !== "fight") continue;
    var seen = false;
    for (var s = 0; s < out.length; s++) if (out[s].cardId === t.nodeId) seen = true;
    if (!seen) out.push({ cardId: t.nodeId, memberId: t.memberId, k: t.k });
  }
  out.sort(function (a, b) { return a.k - b.k; });
  return out;
}
/** The fights out of view on each side, the nearest first, at most JOURNEY_EDGE_MAX a side. sides maps a card to its journeyEdgeSide. */
function journeyEdgeMarks(fights, sides) {
  var left = [];
  var right = [];
  for (var i = 0; i < fights.length; i++) {
    if (sides[fights[i].cardId] === -1) left.unshift(fights[i]);
    else if (sides[fights[i].cardId] === 1) right.push(fights[i]);
  }
  return { left: left.slice(0, JOURNEY_EDGE_MAX), right: right.slice(0, JOURNEY_EDGE_MAX) };
}
/** One chip: an arrow toward the fight, the fighter's face and name, and the card it fights. */
function journeyEdgeChip(mark, side, journey) {
  var at = journeyNodeAt(journey, mark.cardId);
  var m = findMember(mark.memberId) || { id: mark.memberId };
  var name = displayNameOf(mark.memberId);
  var title = at ? at.node.title : mark.cardId;
  var arrow = '<span class="jmark-arrow" aria-hidden="true">' + (side < 0 ? "‹" : "›") + "</span>";
  return (
    '<button type="button" class="jmark" data-jmark="' + esc(mark.cardId) + '" style="--hc:var(--' + journeyHeroTone(mark.memberId) + ')" aria-label="' + esc("Show " + name + " fighting " + title) + '">' +
    (side < 0 ? arrow : "") + '<span class="jmark-face face" aria-hidden="true">' + faceMarkup(m) + '</span><span class="jmark-txt"><span class="jmark-name">' + esc(name) +
    '</span><span class="jmark-what">' + esc(title) + "</span></span>" + (side > 0 ? arrow : "") + "</button>"
  );
}
function journeyEdgesMarkup(marks, journey) {
  var html = "";
  var cols = [["e-l", marks.left, -1], ["e-r", marks.right, 1]];
  for (var c = 0; c < cols.length; c++) {
    if (!cols[c][1].length) continue;
    html += '<div class="jmarks-col ' + cols[c][0] + '">';
    for (var i = 0; i < cols[c][1].length; i++) html += journeyEdgeChip(cols[c][1][i], cols[c][2], journey);
    html += "</div>";
  }
  return html;
}
/** Redraws the chips when the fights out of view change: after a render, as the road scrolls and when the window resizes. A replay shows none. */
export function journeyEdgesSync(view) {
  var strip = view.querySelector(".jstrip");
  var box = view.querySelector(".jmarks");
  if (!strip || !box) return;
  var marks = { left: [], right: [] };
  if (state.journey && !state.journeyReplay && strip.clientWidth > 0) {
    var fights = journeyEdgeFights(journeyHeroTargets(state.journey));
    var sides = {};
    for (var i = 0; i < fights.length; i++) {
      var node = journeyNodeEl(view, fights[i].cardId);
      sides[fights[i].cardId] = node ? journeyEdgeSide(strip.scrollLeft, strip.clientWidth, node.offsetLeft + node.offsetWidth / 2) : 0;
    }
    marks = journeyEdgeMarks(fights, sides);
  }
  var key = JSON.stringify(marks);
  if (box.getAttribute("data-key") === key) return;
  box.setAttribute("data-key", key);
  box.innerHTML = journeyEdgesMarkup(marks, state.journey);
  loadAvatars(box);
}
/** A chip's click brings the road to its fight: the theater camera stays on it for a dwell; outside the theater the card takes focus. */
export function journeyEdgeGo(view, cardId) {
  if (journeyTheaterOn()) {
    journeyCameraHold(view, cardId, JOURNEY_CAM_DWELL_MS);
    var button = view.querySelector("[data-jtheater]");
    if (button) button.focus({ preventScroll: true });
    return;
  }
  var node = journeyNodeEl(view, cardId);
  if (!node) return;
  JOURNEY_FOCUS_QUIET = true;
  node.focus({ preventScroll: true });
  JOURNEY_FOCUS_QUIET = false;
  journeyCameraLook(view, cardId, true);
}
