import { capitalize } from "../../../../tab-rules/edit-model.js";
import { SNAPSHOT, esc, faceMarkup, state } from "../core/01-squad-query.js";
import { memberCard } from "../forms/02-form-for-host-agent.js";
import { displayNameOf, journeyMotionOn } from "../journey/03-card-retry-button.js";
import { journeyTimedRemove } from "../journey/03a-journey-who-card.js";
import { JOURNEY_SLASH_ART, journeyBattleBeat, journeyEmote, journeyHash, journeyHeroFigure, journeySwing } from "../journey/03b-journey-battle.js";
import { findMember } from "./04b-empty-catalog.js";
import { ageWords, cardPill, currentWorkMember, firstClassIds, inFlightModel } from "./05b-away-recap-markup.js";
import { render } from "../drawers/12-first-drawer-control.js";
import { toolsWord } from "../drawers/12a-welcome-view.js";
/** Keep registration separate from the policy comparison. */
export function memberStatus(card) {
  if (card.gateway === "ko") return card.installed ? { cls: "warn", label: "Missing" } : { cls: "dim", label: "Not started" };
  if (card.readiness === "Review") return { cls: "warn", label: "Check setup" };
  if (card.readiness === "Pending") return { cls: "dim", label: "Setup pending" };
  if (card.kind === "ephemeral") return { cls: "dim", label: "On demand" };
  if (card.gateway !== "ok") return { cls: "dim", label: "Checking" };
  var run = card.runtime;
  var shell = run && run.backend === "openshell" && run.openshell;
  var docker = run && run.backend === "docker";
  if ((shell && (shell.enabled === false || shell.binds > 0 || ["unreachable", "outdated", "not-installed"].includes(shell.state))) ||
      (docker && (run.bindRefused || run.imagePresent === false))) return { cls: "warn", label: "Check setup" };
  // Matching configuration alone cannot confirm a working sandbox.
  var verified = run && (run.sandboxed === false || (run.sandboxed === true &&
    ((shell && shell.enabled === true && shell.binds === 0 && shell.state === "ready") || (docker && run.imagePresent === true))));
  return card.readiness === "Matches" && verified
    ? { cls: "ok", label: "Ready" } : { cls: "dim", label: "Registered" };
}
/** The one plain role line under a member's name: "Coordinator", "Builder · delivery". */
export function cardRoleLine(card) {
  if (card.kind === "ephemeral") {
    var label = "";
    if (card.role) label = capitalize(card.role);
    else if (card.purpose) {
      var raw = String(card.purpose).replace(/\s*Skill reference:.*$/i, "").trim();
      var colon = /^([^:.!?]{2,42}):\s/.exec(raw);
      label = colon ? capitalize(colon[1].trim()) : (raw.length > 44 ? raw.slice(0, 43).trim() + "…" : raw);
    }
    if (!label) label = card.hybrid ? "Private memory" : "On-demand specialist";
    var extras = [];
    if (card.domain && card.domain.toLowerCase() !== label.toLowerCase()) extras.push(card.domain);
    else if (card.owner) extras.push(card.owner);
    if (card.hybrid && label !== "Private memory") extras.push("Private memory");
    return extras.length ? label + " · " + extras.join(" · ") : label;
  }
  if (card.kind === "coordinator") return card.role ? capitalize(card.role) : "Coordinator";
  var role = card.role ? capitalize(card.role) : "Specialist";
  return card.domain ? role + " · " + card.domain : role;
}
/** The role line for a member id, as on the crew cards; "" for an id the squad does not know. */
export function roleLineOf(id) {
  var catalog = state.catalog && state.catalog.agents && state.catalog.agents.ok ? state.catalog.agents.data : [];
  var card = memberCard(SNAPSHOT, state.live, catalog, id);
  return card ? cardRoleLine(card) : "";
}
/** The loadout chip text: the narrowed tool count, owner inheritance, or every tool. */
export function loadoutChipText(loadout) {
  if (loadout && loadout.mode === "narrow") return toolsWord(loadout.count);
  if (loadout && loadout.mode === "inherited") {
    return loadout.deny && loadout.deny.length ? "Inherits owner · " + loadout.deny.length + " denied" : "Inherits owner";
  }
  return "All tools";
}
/** True when the member's declared voice data has a custom voiceId. */
export function cardHasVoice(card) {
  return !!(card.voice && card.voice.voiceId);
}
/** Inner content shared by a SQUAD card and a MEMBERS tile: avatar, display name, role line, model and
 * loadout chips, a voice line only when one exists, and the status pill. The id lives in the drawer. */
export function memberCardInner(card, opensCard) {
  var st = memberStatus(card);
  var fullModel = String(card.model || "Unknown");
  var chips = '<span class="chip" title="' + esc([fullModel, card.modelSource].filter(Boolean).join(" · ")) + '">' + esc(fullModel.split("/").pop()) + "</span>";
  if (card.promotion) chips += '<span class="chip review">Review for ' + esc(card.promotion.target) + "</span>";
  var loTitle = card.loadout && card.loadout.mcpServers && card.loadout.mcpServers.length
    ? ' title="Scoped MCPs: ' + esc(card.loadout.mcpServers.join(", ")) + '"'
    : card.loadout && card.loadout.allow && card.loadout.allow.length
      ? ' title="' + esc(card.loadout.allow.slice(0, 8).join(", ") + (card.loadout.allow.length > 8 ? "…" : "")) + '"'
      : "";
  if (card.kind !== "ephemeral" || card.loadout) chips += '<span class="chip lo"' + loTitle + ">" + esc(loadoutChipText(card.loadout)) + "</span>";
  var voiceText = card.kind !== "ephemeral" && cardHasVoice(card)
    ? (card.voice.label || card.voice.voiceId) + (card.voice.provider ? " · " + card.voice.provider : "")
    : "";
  var voice = voiceText ? '<span class="meta voice">Voice ' + esc(voiceText) + "</span>" : "";
  return (
    '<span class="face avatar">' + card.face + "</span>" +
    (opensCard
      ? '<button type="button" class="name member-card-trigger" aria-haspopup="dialog">' + esc(card.name) + "</button>"
      : '<span class="name">' + esc(card.name) + "</span>") +
    '<span class="role">' + esc(cardRoleLine(card)) + "</span>" +
    '<span class="chips">' + chips + "</span>" +
    voice +
    '<span class="pill ' + st.cls + '"><i></i>' + esc(st.label) + "</span>"
  );
}
/** The first card in list owned by id with the given status, or null. */
function firstCardOf(list, id, status) {
  for (var i = 0; i < list.length; i++) {
    if (list[i].agentId === id && list[i].status === status) return list[i];
  }
  return null;
}
/** A card title cut to 40 characters: the first 39 plus an ellipsis. */
export function clipTitle(title) {
  var text = String(title == null ? "" : title);
  return text.length > 40 ? text.slice(0, 39) + "…" : text;
}
/** The one sentence under the squad name, built from the live cards. members is [{ id, name }],
 * coordinator first; at most two members at work and always the done count. What waits on the operator is the queue's to say. */
export function squadSentence(live, members) {
  var list = live && live.cards && live.cards.ok ? live.cards.data.list || [] : [];
  if (!list.length) return "Everyone is at camp. Give them something to do.";
  var counts = { running: 0, review: 0, blocked: 0, waiting: 0, done: 0 };
  for (var i = 0; i < list.length; i++) {
    var status = list[i].status;
    if (status === "running" || status === "review" || status === "blocked" || status === "done") counts[status]++;
    else if (status === "todo" || status === "ready" || status === "backlog") counts.waiting++;
  }
  var parts = [];
  for (var m = 0; m < members.length && parts.length < 2; m++) {
    var card = firstCardOf(list, members[m].id, "running");
    if (card) parts.push(members[m].name + " is on “" + clipTitle(card.title || card.id) + "”.");
  }
  var need = counts.review + counts.blocked;
  if (!counts.running && need > 0) parts.push("Nothing is running.");
  else if (!counts.running && counts.waiting > 0) parts.push(counts.waiting + " waiting to start.");
  if (need > 0) parts.push(need + (need === 1 ? " card waits" : " cards wait") + " on you.");
  parts.push(counts.done + " of " + list.length + " cards done.");
  return parts.join(" ");
}
/** What a member is doing now, from the live cards: { state: running|review|blocked|idle, title, cardId }. */
export function memberActivity(live, id) {
  var list = live && live.cards && live.cards.ok ? live.cards.data.list || [] : [];
  var order = ["running", "review", "blocked"];
  for (var k = 0; k < order.length; k++) {
    var card = firstCardOf(list, id, order[k]);
    if (card) return { state: order[k], title: card.title || card.id, cardId: card.id };
  }
  return { state: "idle", title: "", cardId: "" };
}
/** Which seats raise their bubble to the upper row: every second bubble among neighbours under 22% of the scene apart, so two never cover each other. */
function campBubbleRows(shown, slots) {
  var order = [];
  for (var i = 0; i < shown.length; i++) if (shown[i].activity.state !== "idle") order.push(i);
  order.sort(function (a, b) { return slots[a] - slots[b]; });
  var high = {};
  for (var k = 1; k < order.length; k++) {
    if (slots[order[k]] - slots[order[k - 1]] < 22 && !high[order[k - 1]]) high[order[k]] = true;
  }
  return high;
}
/** Where members stand, as percentages of the scene width, alternating right and left of the fire. */
function campSlots() {
  return [60, 40, 72, 28, 84, 16, 92, 8];
}
/** 48 fixed stars in the top 55% of the scene: the same positions on every render, every sixth twinkles. */
function campStars() {
  var seed = 7;
  var html = "";
  for (var i = 0; i < 48; i++) {
    seed = (seed * 16807) % 2147483647;
    var x = (seed % 1000) / 10;
    seed = (seed * 16807) % 2147483647;
    var y = ((seed % 550) / 10);
    seed = (seed * 16807) % 2147483647;
    var o = 0.35 + (seed % 56) / 100;
    html += '<span class="star' + (i % 6 === 5 ? " tw" : "") + '" style="left:' + x.toFixed(1) + "%;top:" + y.toFixed(1) + "%;opacity:" + o.toFixed(2) + '"></span>';
  }
  return html;
}
/** The camp's sky as one SVG (gradient, far and near hills) followed by its 48 stars, coloured from the
 * skin's --sky-* and --hill-* properties. The camp and the JOURNEY road draw it; uid keeps each gradient id unique. */
export function skyBackdropMarkup(uid) {
  var stretch = "preserve" + "Asp" + "ectRatio";
  var stops = [0, 0.38, 0.58, 0.7, 0.74];
  var stopsSvg = "";
  for (var i = 0; i < stops.length; i++) stopsSvg += '<stop offset="' + stops[i] + '" style="stop-color:var(--sky-' + i + ')"/>';
  return (
    '<svg class="sky-bg" viewBox="0 0 1000 100" ' + stretch + '="none" aria-hidden="true" focusable="false">' +
    '<defs><linearGradient id="sky-' + uid + '" x1="0" y1="0" x2="0" y2="1">' + stopsSvg + "</linearGradient></defs>" +
    '<rect width="1000" height="100" fill="url(#sky-' + uid + ')"/>' +
    '<path d="M0,100 L0,64 C120,58 220,60 330,64 C440,68 520,66 620,62 C720,58 800,60 880,64 C940,67 970,66 1000,63 L1000,100 Z" style="fill:var(--hill-far)"/>' +
    '<path d="M0,100 L0,74 C140,70 260,72 380,76 C500,78 580,77 700,73 C800,70 900,72 1000,76 L1000,100 Z" style="fill:var(--hill-near)"/>' +
    "</svg>" + campStars()
  );
}
/** The ground colour under the camp and under every JOURNEY strip. */
export function skyGroundColour() {
  return "var(--sky-ground)";
}
/** A teardrop flame path of height h standing on (cx, by). */
function flamePath(cx, by, h) {
  var w = h * 0.6;
  function n(v) { return Math.round(v * 10) / 10; }
  var top = n(cx) + "," + n(by - h);
  var base = n(cx) + "," + n(by);
  return (
    "M" + top +
    " C" + n(cx + w * 0.15) + "," + n(by - h * 0.7) + " " + n(cx + w * 0.5) + "," + n(by - h * 0.45) + " " + n(cx + w * 0.5) + "," + n(by - h * 0.25) +
    " C" + n(cx + w * 0.5) + "," + n(by - h * 0.08) + " " + n(cx + w * 0.28) + "," + n(by) + " " + base +
    " C" + n(cx - w * 0.28) + "," + n(by) + " " + n(cx - w * 0.5) + "," + n(by - h * 0.08) + " " + n(cx - w * 0.5) + "," + n(by - h * 0.25) +
    " C" + n(cx - w * 0.5) + "," + n(by - h * 0.45) + " " + n(cx - w * 0.15) + "," + n(by - h * 0.7) + " " + top + " Z"
  );
}
/** The campfire: two crossed 74x12 logs and three flames of height 70, 52 and 32. */
function campFireMarkup() {
  return (
    '<svg class="camp-fire" viewBox="0 0 144 112" width="144" height="112" aria-hidden="true" focusable="false">' +
    '<rect x="35" y="93" width="74" height="12" rx="3" fill="#6b3f2a" transform="rotate(18 72 99)"/>' +
    '<rect x="35" y="93" width="74" height="12" rx="3" fill="#6b3f2a" transform="rotate(-18 72 99)"/>' +
    '<path class="fl fl-a" d="' + flamePath(72, 96, 70) + '"/>' +
    '<path class="fl fl-b" d="' + flamePath(72, 96, 52) + '"/>' +
    '<path class="fl fl-c" d="' + flamePath(72, 96, 32) + '"/>' +
    "</svg>"
  );
}
/** Seven pines along the near ridge: three stacked triangles and a 2px trunk each, left as a percentage of the width. */
function campTreesMarkup() {
  var spots = [[6, 34], [14, 44], [23, 28], [71, 40], [79, 46], [88, 30], [95, 38]];
  function r1(v) { return Math.round(v * 10) / 10; }
  var html = "";
  for (var i = 0; i < spots.length; i++) {
    var h = spots[i][1];
    var w = Math.round(h * 0.3) * 2;
    var mid = w / 2;
    var tiers = [[0, 0.42, 0.28], [0.22, 0.64, 0.4], [0.42, 0, 0.5]];
    var shapes = "";
    for (var t = 0; t < tiers.length; t++) {
      var top = r1(h * tiers[t][0]);
      var base = tiers[t][1] ? r1(h * tiers[t][1]) : h - 4;
      var half = r1(w * tiers[t][2]);
      shapes += '<polygon style="fill:var(--sky-pine)" points="' + mid + "," + top + " " + r1(mid + half) + "," + base + " " + r1(mid - half) + "," + base + '"/>';
    }
    html +=
      '<svg class="camp-tree" style="left:' + spots[i][0] + '%" viewBox="0 0 ' + w + " " + h + '" width="' + w + '" height="' + h + '" aria-hidden="true" focusable="false">' +
      shapes + '<rect style="fill:var(--sky-pine)" x="' + (mid - 1) + '" y="' + (h - 4) + '" width="2" height="4"/></svg>';
  }
  return html;
}
/** Two small tents on the ground behind the crew, at 12% and 88% of the width. */
function campTentsMarkup() {
  var html = "";
  var lefts = [12, 88];
  for (var i = 0; i < lefts.length; i++) {
    html +=
      '<svg class="camp-tent" style="left:' + lefts[i] + '%" viewBox="0 0 54 36" width="54" height="36" aria-hidden="true" focusable="false">' +
      '<polygon style="fill:var(--sky-tent)" points="27,0 54,36 0,36"/><polygon style="fill:var(--sky-ground)" points="27,14 35,36 19,36"/></svg>';
  }
  return html;
}
/** Six embers over the fire, 0.4s apart, each drifting a little sideways as it rises. */
function campEmbersMarkup() {
  var shifts = [-18, -8, 4, 14, -3, 22];
  var drifts = [-10, 8, -6, 12, 5, -12];
  var html = "";
  for (var i = 0; i < shifts.length; i++) {
    html += '<span class="camp-ember" style="margin-left:' + shifts[i] + "px;--dx:" + drifts[i] + "px;animation-delay:" + (i * 0.4).toFixed(1) + 's"></span>';
  }
  return html;
}
/** The stance a member takes at camp for what it is doing: it fights while its card runs, presents one in review, is stunned by a blocked one and rests with none. */
function campStance(activity) {
  return activity === "running" ? "fight" : activity === "review" ? "present" : activity === "blocked" ? "stunned" : "rest";
}
/** One member at camp as the fighter it is on the Journey, facing the fire: state bubble (only with an active card), fighter, name tag. */
function campmateMarkup(entry, left, high) {
  var act = entry.activity;
  var stance = campStance(act.state);
  var fighter =
    '<span class="jhero cm-hero c-' + entry.weapon + " s-" + stance + (entry.lead ? " lead" : "") + (left > 50 ? " left" : "") + '" data-camper="' + esc(entry.id) + '" data-stance="' + stance + '" data-class="' + entry.weapon +
    '" style="--hc:var(--' + entry.tone + ')" aria-hidden="true">' + journeyHeroFigure(entry.face, entry.weapon, entry.lead) + (stance === "rest" ? journeyEmote(stance) : "") + "</span>";
  var bubble = "";
  var doing = "at camp";
  if (act.state !== "idle") {
    var word = act.state === "running" ? "On: " : act.state === "review" ? "Needs review: " : "Stuck: ";
    bubble = '<span class="cm-bubble ' + act.state + (high ? " hi" : "") + '"><span class="t">' + esc(word + act.title) + "</span></span>";
    doing = (act.state === "running" ? "working on" : act.state === "review" ? "reviewing" : "stuck on") + " “" + act.title + "”";
  }
  var tag = entry.name + (entry.notStarted ? " · not started" : "");
  return (
    '<button type="button" class="campmate' + (act.state === "running" ? " on" : "") + (act.state === "review" ? " ask" : "") + (entry.notStarted ? " away" : "") + '" style="left:' + left + '%" data-goto="' +
    esc("/node=" + encodeURIComponent(entry.id)) + '" aria-label="' + esc(entry.name + ", " + entry.role + ", " + doing) + '">' +
    '<span class="cm-shadow"></span><span class="cm-lift">' + bubble + fighter + "</span>" +
    '<span class="cm-tag">' + esc(tag) + "</span></button>"
  );
}
/** The camp scene: sky, stars, moon, hills, pines, ground, tents, firelight, fire, embers and every first-class member standing in it. */
export function campSceneMarkup(entries, prevBaton, trophies) {
  var slots = campSlots();
  var shown = entries.slice(0, slots.length);
  var high = campBubbleRows(shown, slots);
  var mates = "";
  var holder = batonHolder(shown);
  var holderLeft = -1;
  for (var i = 0; i < shown.length; i++) {
    mates += campmateMarkup(shown[i], slots[i], high[i]);
    if (shown[i].id === holder) holderLeft = slots[i];
  }
  mates += campBatonMarkup(holder, holderLeft, prevBaton);
  var more = entries.length - shown.length;
  return (
    '<section class="camp' + (journeyMotionOn() ? " jmotion" : "") + '" aria-label="The squad at camp">' + skyBackdropMarkup("camp") +
    '<span class="camp-moon"></span>' + campTreesMarkup() + '<span class="camp-ground" style="background:' + skyGroundColour() + '"></span>' + campTentsMarkup() +
    '<span class="camp-glow"></span>' + campFireMarkup() + campEmbersMarkup() + (trophies || "") +
    mates + (more > 0 ? '<span class="camp-more">+' + more + "</span>" : "") +
    "</section>"
  );
}
/** Who holds the baton: the member working a card, else the one whose card waits for review. "" while the camp is idle. */
function batonHolder(entries) {
  var order = ["running", "review"];
  for (var s = 0; s < order.length; s++) {
    for (var i = 0; i < entries.length; i++) if (entries[i].activity.state === order[s]) return entries[i].id;
  }
  return "";
}
/** The baton: an ember at its holder's back, away from the fire. It starts where it last rested (prev) so batonSettle() can fly it across. */
function campBatonMarkup(holder, left, prev) {
  if (!holder || left < 0) return "";
  var from = prev && prev.id && prev.id !== holder && prev.left >= 0 ? prev.left : left;
  return (
    '<span class="camp-baton' + (from !== left ? " pass" : "") + '" data-baton="' + esc(holder) + '" data-left="' + left + '" style="left:' + from + '%"' + (left < 50 ? ' data-side="west"' : "") + ' aria-hidden="true"><i></i></span>'
  );
}
/** After a render: flies a passed baton to its holder and remembers where it rests. */
export function batonSettle() {
  var el = document.querySelector(".camp-baton");
  if (!el) { state.baton = null; return; }
  var left = Number(el.getAttribute("data-left"));
  state.baton = { id: el.getAttribute("data-baton"), left: left };
  if (!el.classList.contains("pass")) return;
  requestAnimationFrame(function () {
    requestAnimationFrame(function () { el.style.left = left + "%"; el.classList.add("fly"); });
  });
}
var CAMP_BEAT_MS = 300;
/** A camper's practice blow: its weapon's swing, then a slash, an orb's ring or an arrow leaving it. */
function campSwing(hero, heavy) {
  var rig = hero.querySelector(".jh-rig");
  var arm = hero.querySelector(".jh-arm");
  var flip = hero.querySelector(".jh-flip");
  if (!rig || !arm || !flip || !rig.animate) return;
  var cls = hero.getAttribute("data-class");
  setTimeout(function () {
    if (!hero.isConnected) return;
    var fx = document.createElement("span");
    fx.className = "cm-fx " + (cls === "staff" ? "jring" : cls === "bow" ? "jbolt arrow" : "jslash") + (heavy ? " big" : "");
    if (cls !== "staff" && cls !== "bow") fx.innerHTML = JOURNEY_SLASH_ART;
    flip.appendChild(fx);
    if (cls === "bow" && fx.animate) fx.animate([{ transform: "translateX(0)", opacity: 1 }, { transform: "translateX(110px)", opacity: 0 }], { duration: 300, easing: "ease-out", fill: "forwards" });
    journeyTimedRemove(fx, 520);
  }, journeySwing(rig, arm, cls, heavy));
}
/** The camp's beat: every member with a running card swings on the fight's rhythm while the Squad view shows and motion is on. */
function campTick() {
  var camp = document.querySelector("#view-fight .camp");
  if (!camp || state.view !== "#fight" || !journeyMotionOn()) {
    clearInterval(state.campTimer);
    state.campTimer = null;
    return;
  }
  if (document.hidden) return;
  if (!state.campBeat) state.campBeat = { next: {}, count: {} };
  var b = state.campBeat;
  var now = Date.now();
  var heroes = camp.querySelectorAll('.cm-hero[data-stance="fight"]');
  for (var i = 0; i < heroes.length; i++) {
    var id = heroes[i].getAttribute("data-camper");
    if (b.next[id] === undefined) {
      b.next[id] = now + 500 + (journeyHash(id) % 1500);
      continue;
    }
    if (now < b.next[id]) continue;
    var n = (b.count[id] = (b.count[id] || 0) + 1);
    var beat = journeyBattleBeat("fight", n, journeyHash(id + ":" + n));
    b.next[id] = now + beat.wait;
    campSwing(heroes[i], beat.move === "heavy");
  }
}
/** After a render: keeps the camp's beat running. */
export function campSettle() {
  if (!state.campTimer && state.view === "#fight" && journeyMotionOn()) state.campTimer = setInterval(campTick, CAMP_BEAT_MS);
}
/** A name as the command bar matches it: lower case, every other run of characters a dash. */
function commandKey(text) {
  return String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}
/** The command bar's grammar. "@name task" hands the task to that member, "/name" runs that workflow,
 * anything else is a task for the picked member. Pure: { kind, token, task, matches, pick, settled }. */
function commandParse(text, members, workflows) {
  var raw = String(text || "");
  var m = /^\s*([@\/])(\S*)(\s*)([\s\S]*)$/.exec(raw);
  if (!m) return { kind: "task", token: "", task: raw.trim(), matches: [], pick: null, settled: false };
  var kind = m[1] === "@" ? "member" : "workflow";
  var pool = kind === "member" ? members : workflows;
  var token = m[2].toLowerCase();
  var key = commandKey(token);
  var matches = [];
  var exactId = null;
  var exactNames = [];
  for (var i = 0; i < pool.length; i++) {
    var byName = commandKey(pool[i].name);
    var byId = commandKey(pool[i].id);
    if (pool[i].id === token) exactId = pool[i];
    if (key && byName === key) exactNames.push(pool[i]);
    if (!key || byName.indexOf(key) === 0 || byId.indexOf(key) === 0 || byId.indexOf("-" + key) !== -1) matches.push(pool[i]);
  }
  var exact = exactId || (exactNames.length === 1 ? exactNames[0] : null);
  var pick = exact || (key && matches.length === 1 ? matches[0] : null);
  return { kind: kind, token: m[2], task: m[4].trim(), matches: matches, pick: pick, settled: !!pick && (m[3].length > 0 || (kind === "workflow" && !!exact)) };
}
function commandMembers() {
  var ids = firstClassIds();
  var out = [];
  for (var i = 0; i < ids.length; i++) out.push({ id: ids[i], name: displayNameOf(ids[i]) });
  return out;
}
function commandWorkflows() {
  var list = (SNAPSHOT.manifest && SNAPSHOT.manifest.workflows) || [];
  var out = [];
  for (var i = 0; i < list.length; i++) out.push({ id: list[i].id, name: list[i].name || list[i].id });
  return out;
}
/** What the command bar holds right now, parsed against this squad's members and workflows. */
export function commandRead(text) {
  return commandParse(text, commandMembers(), commandWorkflows());
}
/** The suggestions under the command bar while a "@" or "/" token is still being typed. Pure. */
function commandSuggestMarkup(cmd) {
  if (cmd.kind === "task" || cmd.settled) return "";
  var sign = cmd.kind === "member" ? "@" : "/";
  if (!cmd.matches.length) return '<span class="sg-none">' + (cmd.kind === "member" ? "No member by that name." : "No workflow by that name.") + "</span>";
  var html = "";
  for (var i = 0; i < cmd.matches.length && i < 6; i++) {
    var item = cmd.matches[i];
    var word = sign + item.id;
    html +=
      '<button type="button" class="sg" data-cmd-fill="' + esc(word + " ") + '"><b>' + esc(word) + "</b><span>" +
      esc(cmd.kind === "member" ? "Hand it to " + item.name : "Run " + item.name) + "</span></button>";
  }
  return html;
}
/** Shows what the typed command will do: the suggestions, the member chip it lands on and the note. */
export function commandSync(el) {
  var box = document.querySelector("[data-cmd-suggest]");
  if (!el || !box) return;
  var cmd = commandRead(el.value);
  var html = commandSuggestMarkup(cmd);
  box.innerHTML = html;
  box.hidden = !html;
  var to = cmd.kind === "member" && cmd.settled ? cmd.pick.id : currentWorkMember();
  var picks = document.querySelectorAll("[data-work-pick]");
  for (var i = 0; i < picks.length; i++) picks[i].setAttribute("aria-pressed", picks[i].getAttribute("data-work-pick") === to ? "true" : "false");
  var note = document.querySelector(".cmd-note");
  if (!note || note.classList.contains("bad")) return;
  if (!note.hasAttribute("data-base")) note.setAttribute("data-base", note.textContent);
  if (cmd.kind === "task") note.textContent = note.getAttribute("data-base");
  else if (cmd.kind === "workflow") note.textContent = cmd.pick ? "Send runs " + cmd.pick.name + "." : "Pick the workflow to run.";
  else note.textContent = cmd.settled ? "Goes straight to " + cmd.pick.name + "." : "Pick who gets it.";
}
/** Completes the typed "@" or "/" token with a suggestion, keeping the task typed after it. */
export function commandFill(word) {
  var el = document.querySelector('[data-work="task"]');
  if (!el) return;
  var cmd = commandRead(el.value);
  el.value = word + cmd.task;
  el.focus();
  try { el.setSelectionRange(el.value.length, el.value.length); } catch (e) { /* no caret on this input type */ }
  commandSync(el);
}
/** Use the same ready holds as the native approval queue. */
function needsGate(cards, cardId) {
  return (cards.pendingApprovals || []).find(function (gate) { return gate.cardId === cardId; });
}
/** Everything that waits on the operator: approval gates whose earlier steps are done, then cards in review, then stopped
 * cards; the longest wait first within each, parked ones last. Pure over live. */
export function needsYouModel(live, parked) {
  var rows = inFlightModel(live);
  var skip = parked || {};
  var rank = { gate: 0, review: 1, blocked: 2 };
  var out = [];
  for (var i = 0; i < rows.length; i++) {
    var c = rows[i];
    var gate = c.awaitingApproval ? needsGate(live.cards.data, c.id) : null;
    var kind = c.awaitingApproval ? (gate ? "gate" : "") : c.status === "review" ? "review" : c.status === "blocked" ? "blocked" : "";
    if (!kind) continue;
    out.push({ id: c.id, kind: kind, title: c.title || c.id, agentId: c.agentId || "", since: c.updatedAt || 0, gate: gate });
  }
  out.sort(function (a, b) {
    return (skip[a.id] ? 1 : 0) - (skip[b.id] ? 1 : 0) || rank[a.kind] - rank[b.kind] || a.since - b.since || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
  return out;
}
/** The button that settles an item: approve a gate or a review, restart a stopped card. */
function needsActMarkup(item) {
  if (item.kind === "gate") {
    return '<button type="button" class="btn sm" data-needs-act="1" data-workflow-approve="1" data-wf-id="' + esc(item.gate.workflowId) + '" data-wf-step="' + esc(item.gate.stepId) + '" data-wf-run="' + esc(item.gate.run) + '" data-wf-revision="' + esc(item.gate.revision) + '" data-wf-card="' + esc(item.id) + '" data-wf-updated="' + esc(item.gate.updatedAt) + '">Approve and continue</button>';
  }
  if (item.kind === "review") {
    return '<button type="button" class="btn sm" data-needs-act="1" data-card-approve="' + esc(item.id) + '"' + (state.cardApproveBusy && state.cardApproveBusy[item.id] ? " disabled" : "") + ">Approve</button>";
  }
  return '<button type="button" class="btn sm" data-needs-act="1" data-card-retry="' + esc(item.id) + '"' + (state.cardRetryBusy && state.cardRetryBusy[item.id] ? " disabled" : "") + ">Try again</button>";
}
/** The queue under the command bar: the next thing that waits on the operator with its action, the rest as rows that open their card. */
export function needsYouMarkup() {
  var items = needsYouModel(state.live, state.needsSkip);
  if (!items.length) return "";
  var top = items[0];
  var owner = top.agentId ? findMember(top.agentId) || { id: top.agentId } : null;
  var now = Date.now();
  var shown = Math.min(items.length, 5);
  var rest = "";
  for (var i = 1; i < shown; i++) {
    var it = items[i];
    rest +=
      '<li><button type="button" class="needs-row" data-card="' + esc(it.id) + '">' +
      (it.kind === "gate" ? '<span class="pill gold"><i></i>Approval</span>' : cardPill(it.kind)) +
      '<span class="needs-title">' + esc(clipTitle(it.title)) + "</span>" +
      '<span class="dim">' + esc((it.agentId ? displayNameOf(it.agentId) + " · " : "") + ageWords(it.since, now)) + "</span></button></li>";
  }
  var asks = top.kind === "gate" ? "needs your approval" : top.kind === "review" ? "wants a review" : "is stuck";
  return (
    '<section class="needs" aria-label="Waiting on you">' +
    '<div class="needs-head"><b>Waiting on you</b><span class="needs-n">' + items.length + "</span>" +
    '<span class="needs-keys" aria-hidden="true"><kbd>A</kbd>' + (top.kind === "blocked" ? "retry" : "approve") + "<kbd>O</kbd>open" + (items.length > 1 ? "<kbd>S</kbd>skip" : "") + "</span></div>" +
    '<div class="needs-top" data-needs-top="' + esc(top.id) + '">' +
    '<span class="face avatar sm">' + (owner ? faceMarkup(owner) : "") + "</span>" +
    '<span class="ask-text"><b>' + esc(top.agentId ? displayNameOf(top.agentId) : "The squad") + "</b> " + asks + ": " + esc(clipTitle(top.title)) +
    ' <span class="dim">' + esc(ageWords(top.since, now)) + "</span></span>" +
    needsActMarkup(top) +
    '<button type="button" class="btn ghost sm" data-needs-open="1" data-card="' + esc(top.id) + '">Open</button>' +
    (items.length > 1 ? '<button type="button" class="btn ghost sm" data-needs-skip="' + esc(top.id) + '">Skip</button>' : "") +
    "</div>" +
    (rest ? '<ol class="needs-rest">' + rest + "</ol>" : "") +
    (items.length > shown ? '<p class="needs-more dim">+' + (items.length - shown) + " more on the Board</p>" : "") +
    "</section>"
  );
}
/** Parks the head of the queue behind the others; once every item is parked the queue starts over. */
export function needsSkip(id) {
  if (!state.needsSkip) state.needsSkip = Object.create(null);
  state.needsSkip[id] = true;
  var items = needsYouModel(state.live, {});
  var left = 0;
  for (var i = 0; i < items.length; i++) if (!state.needsSkip[items[i].id]) left++;
  if (!left) state.needsSkip = Object.create(null);
  render();
}
/** After a render: the Squad tab carries how many things wait on the operator. */
export function needsBadgeSync() {
  var link = document.querySelector('.views a[href="#fight"]');
  if (!link) return;
  var n = needsYouModel(state.live, {}).length;
  if (n) {
    link.setAttribute("data-needs", String(n));
    link.setAttribute("aria-label", "Squad, " + n + " waiting on you");
  } else {
    link.removeAttribute("data-needs");
    link.removeAttribute("aria-label");
  }
}
/** A, O and S act on the head of the queue while the Squad page has the keyboard: not while typing, not under a drawer. */
export function onNeedsKeydown(ev) {
  if (ev.defaultPrevented || ev.repeat || ev.isComposing || ev.ctrlKey || ev.metaKey || ev.altKey || state.view !== "#fight") return;
  var t = ev.target;
  if (t && t.closest && t.closest("input, textarea, select, [contenteditable], #drawer")) return;
  var drawer = document.getElementById("drawer");
  if (drawer && drawer.firstElementChild) return;
  var key = String(ev.key || "").toLowerCase();
  var pick = key === "a" ? "[data-needs-act]" : key === "o" ? "[data-needs-open]" : key === "s" ? "[data-needs-skip]" : "";
  var el = pick ? document.querySelector(".needs-top " + pick) : null;
  if (!el || el.disabled) return;
  ev.preventDefault();
  el.click();
}
var AWAY_MIN_MS = 1800000;
/** The absence the recap covers for the squad on screen, noted once when the squad is first shown: from when its tab was
 * last in view until now. null for one under half an hour. */
export function awayNote() {
  var squad = SNAPSHOT.squad ? SNAPSHOT.squad.id : "";
  if (!squad) return null;
  if (!state.away || state.away.squad !== squad) {
    var now = Date.now();
    var since = SNAPSHOT.seenAt || 0;
    state.away = { squad: squad, since: since && now - since >= AWAY_MIN_MS ? since : 0, back: now, closed: false };
  }
  return state.away.since ? state.away : null;
}
/** The tab came back into view after leaving it at gone: half an hour or more starts a new recap from then. */
export function awayReturn(gone, now) {
  if (!gone || now - gone < AWAY_MIN_MS || !SNAPSHOT.squad) return;
  state.away = { squad: SNAPSHOT.squad.id, since: gone, back: now, closed: false };
}
/** What moved on the board since the operator left: cards cleared and by whom, cards started, cards stopped, and how many
 * things wait. null when nothing moved. Pure over live. */
export function awayRecap(live, since) {
  if (!since || !live || !live.cards || !live.cards.ok) return null;
  var list = live.cards.data.list || [];
  var cleared = 0;
  var started = 0;
  var stopped = 0;
  var tally = {};
  var who = [];
  for (var i = 0; i < list.length; i++) {
    var c = list[i];
    if (c.status === "done" && c.updatedAt > since) {
      cleared++;
      var id = c.agentId || "";
      if (!Object.prototype.hasOwnProperty.call(tally, id)) {
        tally[id] = 0;
        who.push(id);
      }
      tally[id]++;
    } else if (c.status === "running" && (c.startedAt || 0) > since) started++;
    else if (c.status === "blocked" && !c.awaitingApproval && c.updatedAt > since) stopped++;
  }
  if (!cleared && !started && !stopped) return null;
  who.sort(function (a, b) { return tally[b] - tally[a] || (a < b ? -1 : a > b ? 1 : 0); });
  var by = [];
  for (var w = 0; w < who.length; w++) by.push({ id: who[w], count: tally[who[w]] });
  return { since: since, cleared: cleared, by: by, started: started, stopped: stopped, waiting: needsYouModel(live, {}).length };
}
