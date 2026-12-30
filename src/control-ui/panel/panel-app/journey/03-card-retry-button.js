import { buildJourney } from "../../../../tab-rules/journey.js";
import { SNAPSHOT, esc, faceMarkup, squadTitle, state } from "../core/01-squad-query.js";
import { humanizeId } from "../core/01b-creature-face.js";
import { actionBody } from "../forms/02-form-for-host-agent.js";
import { clearSentTimers, guardBadgeMarkup, patchLiveCard, trackSentCard } from "../forms/02b-preserved-work-task.js";
import { journeyBossParts, journeyChestArt, journeyFoeBar, journeyGolemArt } from "./03b-journey-battle.js";
import { findMember } from "../squad/04b-empty-catalog.js";
import { commandRead } from "../squad/05-member-status.js";
import { currentWorkMember } from "../squad/05b-away-recap-markup.js";
import { runWorkflowStart } from "../workflows/07c-workflow-width-for-chars.js";
import { setErrors } from "../forms/09-field-markup.js";
import { openCard } from "../drawers/10b-card-drawer.js";
import { post, toast } from "../core/11-read-form.js";
import { poll, render } from "../drawers/12-first-drawer-control.js";
import { go } from "../core/13b-on-browse-click.js";
/** The Try again button for a blocked card; small in a Right now row. */
export function cardRetryButton(id, small) {
  var busy = !!(state.cardRetryBusy && state.cardRetryBusy[id]);
  return '<button type="button" class="' + (small ? "btn ghost sm" : "btn") + '" data-card-retry="' + esc(id) + '"' + (busy ? " disabled" : "") + ">" + (busy ? "Starting…" : "Try again") + "</button>";
}
/** Moves a card that waits for review to done; on success the drawer closes. */
export async function approveCard(id) {
  if (state.cardApproveBusy[id]) return;
  state.cardApproveBusy[id] = true;
  var at = state.cardView === id ? "drawer" : "work";
  render();
  var body = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "card-approve", args: { cardId: id } }, at);
  delete state.cardApproveBusy[id];
  if (body && body.ok) patchLiveCard(id, "done");
  if (body && body.ok && state.cardView === id) go(state.view);
  else render();
  void poll();
}
/** Sends a card that waits for review back to its member with the typed note; on success the drawer reloads the card. */
export async function returnCard(id) {
  if (state.returnBusy) return;
  var note = String(state.returnNote || "").trim();
  if (!note) {
    setErrors(["Say what should change before sending it back."], "drawer");
    render();
    return;
  }
  state.returnBusy = true;
  render();
  var body = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "card-return", args: { cardId: id, note: note } }, "drawer");
  state.returnBusy = false;
  if (body && body.ok) {
    state.returnFor = "";
    state.returnNote = "";
    if (body.started === false) setErrors(["It is back in To do but did not start: " + body.startError], "drawer");
    patchLiveCard(id, body.started === false ? "todo" : "running");
    toast("Sent back to " + (state.cardDetail && state.cardDetail.card && state.cardDetail.card.agentId ? displayNameOf(state.cardDetail.card.agentId) : "its member") + ".", "ok");
  }
  if (body && body.ok && state.cardView === id) openCard(id);
  else render();
  void poll();
}
/** Puts a stopped card back in To do and starts it; an open drawer reloads the card. */
export async function retryCard(id) {
  if (state.cardRetryBusy[id]) return;
  state.cardRetryBusy[id] = true;
  render();
  var at = state.cardView ? "drawer" : "work";
  var body = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "card-retry", args: { cardId: id } }, at);
  delete state.cardRetryBusy[id];
  if (body && body.ok && body.started === false) setErrors(["It is back in To do but did not start: " + body.startError], at);
  if (body && body.ok) patchLiveCard(id, body.started === false ? "todo" : "running");
  if (body && body.ok && state.cardView === id) openCard(id);
  else render();
  void poll();
}
export async function giveWork() {
  if (state.workBusy) return;
  var input = document.querySelector('[data-work="task"]');
  var cmd = commandRead(input ? input.value : "");
  if (cmd.kind !== "task" && !cmd.pick) {
    setErrors([cmd.kind === "member" ? "Choose a member for this task." : "Choose a workflow to run."], "work");
    render();
    return;
  }
  if (cmd.kind === "workflow") {
    if (cmd.task) {
      setErrors(["Use the workflow command without a task."], "work");
      render();
      return;
    }
    state.workJustSent = true;
    void runWorkflowStart(cmd.pick.id);
    return;
  }
  var named = cmd.kind === "member" ? cmd.pick.id : "";
  var task = cmd.task;
  if (!task) {
    if (named) {
      setErrors(["Enter a task for " + cmd.pick.name + "."], "work");
      render();
    }
    return;
  }
  if (named) state.workMember = named;
  var form = { fields: { assignMember: named || currentWorkMember(), task: task, priority: "normal", notes: "" } };
  var built = actionBody("assign", form);
  state.sentCard = null;
  clearSentTimers();
  state.workBusy = true;
  render();
  var body = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: built.action, args: built.args }, "work");
  state.workBusy = false;
  if (!body || !body.ok) { render(); return; }
  if (body.cardId) trackSentCard(body, form.fields.assignMember, task);
  // The captured element may be detached (a poll re-rendered the form mid-request): clear through the render's own preservation.
  state.workJustSent = true;
  render();
  void poll();
}
// ---------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------
// VICTORY: an optional banner plus 8-bit fanfare when a card reaches done. victoryMark() and victoryFired() are pure over
// the live poll data; poll() seeds state.victoryMark from the first ok read without firing, so a reload never fires.
export function victoryMark(live) {
  if (!live || !live.cards || !live.cards.ok) return null;
  var byMember = live.cards.data.byMember || {};
  var done = 0;
  for (var id in byMember) {
    done += (byMember[id].counts || {}).done || 0;
  }
  var finished = live.cards.data.finished || [];
  var latest = null;
  for (var i = 0; i < finished.length; i++) {
    var f = finished[i];
    if (f.status === "done" && typeof f.completedAt === "number" && (latest === null || f.completedAt > latest)) {
      latest = f.completedAt;
    }
  }
  return { done: done, latest: latest };
}
export function victoryFired(prev, next) {
  if (!prev || !next) return false;
  if (next.done > prev.done) return true;
  return prev.latest !== null && next.latest !== null && next.latest > prev.latest;
}
/** The newest finished card with status "done" (finished already arrives newest-updated first), as
 * the { member, cardId, title } the banner's subline names — title from the card or the board list, "" when unknown. */
export function newestDoneCardDetail(live) {
  if (!live || !live.cards || !live.cards.ok) return null;
  var finished = live.cards.data.finished || [];
  for (var i = 0; i < finished.length; i++) {
    if (finished[i].status === "done") {
      var title = finished[i].title || "";
      var list = live.cards.data.list || [];
      for (var j = 0; !title && j < list.length; j++) {
        if (list[j].id === finished[i].id) title = list[j].title || "";
      }
      return { member: finished[i].agentId, cardId: finished[i].id, title: title };
    }
  }
  return null;
}

/** An 8-bit victory fanfare: an ascending square-wave arpeggio into a final flourish over a triangle bass.
 * Every freq/at/dur is a literal, easy to audit against the contract's bounds. */
function fanfareScore() {
  return [
    { freq: 523.25, at: 0.0, dur: 0.14, wave: "square" },
    { freq: 659.25, at: 0.14, dur: 0.14, wave: "square" },
    { freq: 783.99, at: 0.28, dur: 0.14, wave: "square" },
    { freq: 1046.5, at: 0.42, dur: 0.14, wave: "square" },
    { freq: 1318.51, at: 0.56, dur: 0.14, wave: "square" },
    { freq: 1567.98, at: 0.7, dur: 0.3, wave: "square" },
    { freq: 130.81, at: 1.0, dur: 0.9, wave: "triangle" },
    { freq: 2093.0, at: 1.05, dur: 0.35, wave: "square" },
  ];
}

// The frame is an opaque origin: autoplay policy allows sound only once a gesture happened inside
// it, so this AudioContext is created lazily and resumed from a capturing keydown/click listener
// below rather than at boot.
var AUDIO_CTX = null;
export function audioCtx() {
  if (!AUDIO_CTX) {
    var Ctor = window.AudioContext || window.webkitAudioContext;
    AUDIO_CTX = new Ctor();
  }
  return AUDIO_CTX;
}
/** Schedules one oscillator per note of score on ctx, each with a short attack/release gain
 * envelope peaking at 0.12 so eight overlapping-free notes never clip. A note may set a quieter
 * peak (gain) and slide to a second pitch by its end (to). */
function playFanfare(ctx, score) {
  var now = ctx.currentTime;
  for (var i = 0; i < score.length; i++) {
    var note = score[i];
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();
    osc.type = note.wave;
    osc.frequency.value = note.freq;
    var startAt = now + note.at;
    var endAt = startAt + note.dur;
    if (typeof note.to === "number") {
      osc.frequency.setValueAtTime(note.freq, startAt);
      osc.frequency.exponentialRampToValueAtTime(note.to, endAt);
    }
    gain.gain.setValueAtTime(0, startAt);
    gain.gain.linearRampToValueAtTime(typeof note.gain === "number" ? note.gain : 0.12, startAt + Math.min(0.02, note.dur / 4));
    gain.gain.linearRampToValueAtTime(0, endAt);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(startAt);
    osc.stop(endAt + 0.02);
  }
}
/** The squad's victory setting: banner, chiptune or silent (the default, so no unasked-for banner covers the view). */
export function victoryMode() {
  return (SNAPSHOT.manifest && SNAPSHOT.manifest.ui && SNAPSHOT.manifest.ui.victory) || "silent";
}
/** Announces a squad that just came up: the SQUAD READY banner when the squad opted into victory effects, else a toast. */
export function announceSquadReady() {
  if (victoryMode() === "silent") toast("Squad ready: " + squadTitle(SNAPSHOT), "ok");
  else victory("banner", null, { title: "SQUAD READY", sub: squadTitle(SNAPSHOT), quiet: false });
}
/** The fight's sounds, each an original figure under half a second and quieter than the fanfare: a blade or hammer blow, a heavy
 * one, an arrow, a staff's orb, a Guard stop, and the stings of the VS and K.O. cut-ins. */
function sfxScore(kind) {
  if (kind === "strike") return [{ freq: 196, to: 98, at: 0, dur: 0.07, wave: "square", gain: 0.05 }, { freq: 82.41, at: 0, dur: 0.09, wave: "triangle", gain: 0.08 }];
  if (kind === "heavy") return [{ freq: 164.81, to: 55, at: 0, dur: 0.16, wave: "square", gain: 0.07 }, { freq: 55, at: 0, dur: 0.22, wave: "triangle", gain: 0.1 }];
  if (kind === "arrow") return [{ freq: 1174.66, to: 587.33, at: 0, dur: 0.05, wave: "square", gain: 0.04 }, { freq: 146.83, at: 0.04, dur: 0.05, wave: "triangle", gain: 0.06 }];
  if (kind === "orb") return [{ freq: 440, to: 880, at: 0, dur: 0.09, wave: "triangle", gain: 0.07 }, { freq: 1318.51, at: 0.08, dur: 0.06, wave: "square", gain: 0.03 }];
  if (kind === "guard") return [{ freq: 987.77, at: 0, dur: 0.05, wave: "square", gain: 0.05 }, { freq: 739.99, at: 0.06, dur: 0.09, wave: "square", gain: 0.05 }];
  if (kind === "vs") return [{ freq: 392, at: 0, dur: 0.07, wave: "square", gain: 0.06 }, { freq: 523.25, at: 0.08, dur: 0.07, wave: "square", gain: 0.06 }, { freq: 783.99, at: 0.16, dur: 0.16, wave: "square", gain: 0.06 }, { freq: 98, at: 0.16, dur: 0.2, wave: "triangle", gain: 0.09 }];
  if (kind === "ko") return [{ freq: 220, to: 55, at: 0, dur: 0.32, wave: "square", gain: 0.07 }, { freq: 65.41, at: 0, dur: 0.42, wave: "triangle", gain: 0.11 }];
  return [];
}
var SFX_GAP_MS = 70;
var SFX_AT = 0;
/** Plays a fight sound in chiptune mode once a gesture has started the audio and while the tab shows. Blows closer together
 * than SFX_GAP_MS are dropped; a cut-in's sting always plays. True when it played. */
export function playSfx(kind) {
  if (victoryMode() !== "chiptune" || document.hidden || state.view !== "#journey" || !journeyMotionOn()) return false;
  var score = sfxScore(kind);
  if (!score.length) return false;
  var ctx = null;
  try {
    ctx = audioCtx();
  } catch (e) {
    return false;
  }
  if (ctx.state !== "running") return false;
  var sting = kind === "vs" || kind === "ko";
  var now = Date.now();
  if (!sting && now - SFX_AT < SFX_GAP_MS) return false;
  SFX_AT = now;
  playFanfare(ctx, score);
  return true;
}

/** Shows (unless silent) the #victory banner: VICTORY plus a subline naming the newest done card, or GOAL COMPLETE when none is known.
 * A journey event passes banner ({ title, sub, quiet }) to replace both texts; quiet skips the fanfare, cut plays only the fanfare.
 * A second call within 2.5s replaces the banner and restarts its timer. In chiptune mode before the AudioContext runs, no sound plays and the subline says so. */
export function victory(mode, detail, banner, cut) {
  if (mode === "silent") return;
  if (banner && banner.quiet) mode = mode === "chiptune" ? "banner" : mode;
  var muted = mode === "chiptune" && audioCtx().state !== "running";
  if (cut) {
    if (mode === "chiptune" && !muted) playFanfare(audioCtx(), fanfareScore());
    return;
  }
  var existing = document.getElementById("victory");
  if (existing) existing.remove();
  if (state.victoryTimer) clearTimeout(state.victoryTimer);
  var subline = muted ? "press any key for sound" : banner ? esc(banner.sub) : detail ? esc(displayNameOf(detail.member)) + (detail.title ? " finished “" + esc(detail.title) + "”" : " finished a card") : "GOAL COMPLETE";
  var div = document.createElement("div");
  div.id = "victory";
  if (banner && banner.quiet) div.className = "quiet";
  div.setAttribute("aria-live", "polite");
  // What the sound path saw, for anyone inspecting the DOM: the AudioContext state in chiptune
  // mode ("running" means the fanfare played), "off" otherwise.
  div.setAttribute("data-audio", mode === "chiptune" ? audioCtx().state : "off");
  div.innerHTML = '<div class="v-title">' + (banner ? esc(banner.title) : "VICTORY") + '</div><div class="v-sub">' + subline + "</div>";
  document.body.appendChild(div);
  if (mode === "chiptune" && !muted) playFanfare(audioCtx(), fanfareScore());
  state.victoryTimer = setTimeout(function () {
    var el = document.getElementById("victory");
    if (el) el.remove();
  }, 2500);
}
// ---------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------
// JOURNEY view: the Workboard as one road (camp, a gate per world, a landmark per card, a hero per member, the summit).
// The model is src/tab-rules/journey.ts; geometry is pure and journeyPlace applies it after every render and resize.
export var JOURNEY_H = 440;
// Room a node's label stack needs below its road point: two-line title, status, boss bar, member chip and gaps.
var JOURNEY_LABEL_STACK = 124;
export var JOURNEY_GROUND = 48;
var JOURNEY_MIN_GAP = 180;
var JOURNEY_LABEL_CHARS = 21;
export var JOURNEY_HERO_W = 64;
export var JOURNEY_HERO_H = 96;
export var JOURNEY_HERO_STEP = 62;
export var JOURNEY_WALK_MS = 900;
export var JOURNEY_REPLAY_MS = 800;
export var JOURNEY_SIZE = { level: 64, enemy: 64, boss: 96 };
// Gate and summit boxes; sink is how far the box reaches below its road point.
export var JOURNEY_BOX = { gate: { w: 84, h: 96, sink: 8 }, summit: { w: 96, h: 112, sink: 30 } };
export var JOURNEY_KIND_WORD = { level: "Level", boss: "Boss", enemy: "Enemy" };
export var JOURNEY_BANNER_RANK = ["boss-defeated", "level-clear", "enemy-defeated", "enemy-appeared"];
export var JOURNEY_CONFETTI_TOKENS = ["gold", "hot", "cyan", "lime", "orange"];
export var JOURNEY_GLYPHS = {
  flag: '<rect class="a-post" x="3" y="1" width="2" height="14" rx="1"/><path class="a-main" d="M5 2 L14 5.5 L5 9 Z"/>',
  castle: '<path class="a-main" d="M2 15 V4 h3 v2 h2 V4 h2 v2 h2 V4 h3 v11 Z"/><path class="a-dark" d="M7 15 v-4 a1 1 0 0 1 2 0 v4 Z"/>',
  bug: '<path class="a-line" d="M4 7 L1.5 5.5 M4 10.5 H1.5 M12 7 L14.5 5.5 M12 10.5 H14.5"/><ellipse class="a-main" cx="8" cy="9.5" rx="4.5" ry="5"/><circle class="a-main" cx="8" cy="4" r="2.5"/>',
};

/** A 16px HUD icon in one tone. */
export function journeyGlyph(name, tone) {
  return '<svg class="jico t-' + tone + '" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">' + JOURNEY_GLYPHS[name] + "</svg>";
}
/** A five-point star path of radius r centred on (cx, cy). */
export function journeyStarPath(cx, cy, r) {
  var d = "";
  for (var i = 0; i < 10; i++) {
    var a = -Math.PI / 2 + (i * Math.PI) / 5;
    var rr = i % 2 === 0 ? r : r * 0.45;
    d += (i ? "L" : "M") + Math.round((cx + Math.cos(a) * rr) * 10) / 10 + " " + Math.round((cy + Math.sin(a) * rr) * 10) / 10 + " ";
  }
  return d + "Z";
}
/** A level: a pennant on a mound. */
function journeyFlagArt() {
  return (
    '<ellipse class="a-shade" cx="32" cy="58" rx="22" ry="5"/>' +
    '<path class="a-mound" d="M11 58 C15 48 25 45 32 45 C40 45 49 48 53 58 Z"/>' +
    '<rect class="a-post" x="21" y="8" width="4" height="44" rx="2"/><circle class="a-ink" cx="23" cy="7" r="3.5"/>' +
    '<g class="jwave"><path class="a-main" d="M25 11 C33 7 41 15 53 12 L47 21 L53 30 C41 33 33 25 25 29 Z"/>' +
    '<path class="a-deep" d="M25 24 C33 20 41 28 50 25.5 L53 30 C41 33 33 25 25 29 Z"/></g>'
  );
}
/** An enemy: eyes in a bush while it waits, a bug once it is met, flat once it is beaten. */
function journeyBugArt(state) {
  if (state === "cleared") {
    return (
      '<ellipse class="a-shade" cx="32" cy="58" rx="24" ry="4"/>' +
      '<path class="a-line" d="M14 52 L5 47 M13 56 L4 58 M50 52 L59 47 M51 56 L60 58"/>' +
      '<ellipse class="a-main" cx="32" cy="53" rx="20" ry="7"/>' +
      '<path class="a-cut" d="M23 50 l5 5 m0 -5 l-5 5 M36 50 l5 5 m0 -5 l-5 5"/>'
    );
  }
  if (state === "ahead") {
    return (
      '<ellipse class="a-shade" cx="32" cy="58" rx="26" ry="5"/>' +
      '<path class="a-line" d="M27 26 C25 19 22 16 18 15 M37 26 C39 19 42 16 46 15"/>' +
      '<circle class="a-bush" cx="19" cy="45" r="13"/><circle class="a-bush" cx="45" cy="44" r="14"/><circle class="a-bush2" cx="32" cy="39" r="15"/>' +
      '<circle class="a-eye" cx="27" cy="38" r="2.6"/><circle class="a-eye" cx="37" cy="38" r="2.6"/>'
    );
  }
  return (
    '<ellipse class="a-shade" cx="32" cy="58" rx="20" ry="4"/>' +
    '<path class="a-line" d="M19 40 L8 34 M17 46 L6 48 M19 52 L10 59 M45 40 L56 34 M47 46 L58 48 M45 52 L54 59"/>' +
    '<path class="a-line" d="M27 20 C25 13 21 10 17 9 M37 20 C39 13 43 10 47 9"/>' +
    '<ellipse class="a-main" cx="32" cy="43" rx="15" ry="14"/>' +
    '<path class="a-cut" d="M32 31 V57"/><circle class="a-deep" cx="25" cy="42" r="3"/><circle class="a-deep" cx="39" cy="47" r="3"/>' +
    '<circle class="a-deep" cx="32" cy="25" r="9"/>' +
    '<circle class="a-ink" cx="28" cy="24" r="3"/><circle class="a-ink" cx="36" cy="24" r="3"/><circle class="a-dark" cx="28.6" cy="24.6" r="1.4"/><circle class="a-dark" cx="36.6" cy="24.6" r="1.4"/>'
  );
}
/** A boss: a keep with lit windows, and a flag on top once it falls. */
function journeyKeepArt(state) {
  var won = state === "cleared";
  return (
    '<ellipse class="a-shade" cx="48" cy="89" rx="42" ry="6"/>' +
    (won ? "" : '<path class="a-deep" d="M25 30 C22 17 14 11 5 12 C12 16 15 22 16 31 Z M71 30 C74 17 82 11 91 12 C84 16 81 22 80 31 Z"/>') +
    '<path class="a-deep" d="M10 88 V42 h5 v5 h4 v-5 h5 v5 h4 v41 Z M68 88 V47 h4 v-5 h5 v5 h4 v-5 h5 v46 Z"/>' +
    '<path class="a-main" d="M24 88 V28 h8 v7 h6 v-7 h8 v7 h4 v-7 h8 v7 h6 v-7 h8 v60 Z"/>' +
    '<path class="a-dark" d="M40 88 V72 a8 8 0 0 1 16 0 V88 Z"/>' +
    '<path class="' + (won ? "a-dark" : "a-glow") + '" d="M32 47 l10 4 v7 h-10 Z M64 47 l-10 4 v7 h10 Z"/>' +
    (won ? '<rect class="a-post" x="47" y="5" width="3" height="25" rx="1.5"/><path class="a-ink" d="M50 6 L67 12 L50 18 Z"/>' : "")
  );
}
/** A node's landmark as inline SVG; its colour comes from the node's state class. A level in play is a golem while it runs and a locked chest while it waits for review. */
export function journeyArt(kind, state, status) {
  var size = JOURNEY_SIZE[kind];
  var body = kind === "boss" ? journeyKeepArt(state) : kind === "enemy" ? journeyBugArt(state) : state !== "active" ? journeyFlagArt() : status === "review" ? journeyChestArt() : journeyGolemArt();
  return '<svg class="jart" viewBox="0 0 ' + size + " " + size + '" aria-hidden="true" focusable="false">' + body + "</svg>";
}
/** A world's gate: two posts, a banner with the world number, lanterns lit once the squad reaches it. */
export function journeyGateArt(n, lit) {
  var lamp = lit ? "a-glow" : "a-post";
  return (
    '<svg class="jart" viewBox="0 0 84 96" aria-hidden="true" focusable="false">' +
    '<ellipse class="a-shade" cx="42" cy="91" rx="38" ry="5"/>' +
    '<rect class="a-post" x="9" y="16" width="7" height="76" rx="3"/><rect class="a-post" x="68" y="16" width="7" height="76" rx="3"/>' +
    '<rect class="a-post" x="3" y="12" width="78" height="8" rx="4"/>' +
    '<path class="a-main" d="M22 20 H62 V46 L42 38 L22 46 Z"/><path class="a-deep" d="M22 20 H62 V25 H22 Z"/>' +
    '<text class="a-num" x="42" y="36" text-anchor="middle">' + n + "</text>" +
    '<circle class="' + lamp + '" cx="12.5" cy="9" r="4.5"/><circle class="' + lamp + '" cx="71.5" cy="9" r="4.5"/></svg>'
  );
}
/** The summit: a brazier on a hill, lit once every card is cleared. */
export function journeySummitArt(won) {
  return (
    '<svg class="jart" viewBox="0 0 96 112" aria-hidden="true" focusable="false">' +
    (won ? '<path class="a-ray" d="M48 20 V-8 M48 20 H78 M48 20 H18 M48 20 L69 -1 M48 20 L27 -1"/>' : "") +
    '<path class="a-mound" d="M0 112 C12 84 30 70 48 70 C66 70 84 84 96 112 Z"/>' +
    '<rect class="a-post" x="44" y="42" width="8" height="32" rx="2"/>' +
    '<path class="a-main" d="M30 32 H66 L60 46 H36 Z"/>' +
    (won ? '<path class="a-flame jflame" d="M48 4 C52 12 60 18 60 25 C60 31 55 34 48 34 C41 34 36 31 36 25 C36 18 44 12 48 4 Z"/><path class="a-flame2 jflame" d="M48 16 C50 21 54 23 54 27 C54 31 51 33 48 33 C45 33 42 31 42 27 C42 23 46 21 48 16 Z"/>' : "") +
    "</svg>"
  );
}
/** The start of the road: a tent and a fire. */
export function journeyCampMarkup() {
  return (
    '<div class="jcamp" aria-hidden="true"><span class="jtent"><svg viewBox="0 0 68 56" width="68" height="56" focusable="false">' +
    '<path class="c-tent" d="M2 56 L34 6 L66 56 Z"/><path class="c-tent2" d="M34 6 L66 56 H46 Z"/><path class="a-dark" d="M34 28 L26 56 H42 Z"/><rect class="a-post" x="33" y="1" width="2" height="8"/></svg></span>' +
    '<span class="jfire"><svg viewBox="0 0 32 36" width="32" height="36" focusable="false">' +
    '<rect class="c-log" x="3" y="29" width="26" height="5" rx="2.5" transform="rotate(12 16 31)"/><rect class="c-log" x="3" y="29" width="26" height="5" rx="2.5" transform="rotate(-12 16 31)"/>' +
    '<path class="a-flame jflame" d="M16 2 C19 9 26 13 26 20 C26 26 22 30 16 30 C10 30 6 26 6 20 C6 13 13 9 16 2 Z"/>' +
    '<path class="a-flame2 jflame" d="M16 13 C18 17 21 19 21 23 C21 27 19 29 16 29 C13 29 11 27 11 23 C11 19 14 17 16 13 Z"/></svg></span></div>'
  );
}
/** Stop x positions for a strip width: spread evenly from 8% to 92% (never closer than 90px to an
 * edge, so a label fits), at least JOURNEY_MIN_GAP apart; when they do not fit the track grows
 * and the strip scrolls. floor keeps the first stop clear of the camp. */
export function journeyNodeXs(width, count, floor) {
  var edge = Math.max(Math.round(width * 0.08), 90);
  var first = Math.max(edge, floor || 0);
  var last = Math.max(first, width - edge);
  var xs = [];
  if (count === 1) xs.push(Math.round((first + last) / 2));
  else if (count > 1) {
    var gap = Math.max(JOURNEY_MIN_GAP, (last - first) / (count - 1));
    for (var i = 0; i < count; i++) xs.push(Math.round(first + i * gap));
  }
  var track = count ? Math.max(width, xs[xs.length - 1] + edge) : width;
  return { xs: xs, trackWidth: track, overflow: track > width };
}
/** Left edge of a hero standing at centre, kept 20px inside the track so the nameplate is never clipped. */
export function journeyHeroLeft(centre, trackWidth) {
  return Math.max(20, Math.min(trackWidth - JOURNEY_HERO_W - 20, centre - JOURNEY_HERO_W / 2));
}
/** Road height at stop k: a sine between 45% and 70% of the strip height, never so low that the label stack under the stop leaves the strip. */
export function journeyNodeY(k, height) {
  return Math.min(Math.round(height * (0.575 + 0.125 * Math.sin(k * 1.3))), height - JOURNEY_LABEL_STACK);
}
export function journeyCampWidth(count) {
  if (!count) return 110;
  return 2 * (52 + JOURNEY_HERO_STEP * (Math.ceil(count / 2) - 1) + JOURNEY_HERO_W / 2) + 8;
}
/** Camp heroes sit left and right of the fire, alternating outward. */
export function journeyCampSlot(slot, centre) {
  return centre + (slot % 2 === 0 ? -1 : 1) * (52 + JOURNEY_HERO_STEP * Math.floor(slot / 2));
}
/** A title cut into at most two lines of whole words; a third line becomes an ellipsis on the second. */
function journeyWrapLabel(title) {
  var words = String(title || "").split(/\s+/);
  var lines = [];
  var line = "";
  for (var i = 0; i < words.length; i++) {
    if (!words[i]) continue;
    var next = line ? line + " " + words[i] : words[i];
    if (line && next.length > JOURNEY_LABEL_CHARS) {
      lines.push(line);
      line = words[i];
    } else line = next;
  }
  if (line) lines.push(line);
  if (lines.length > 2) {
    var tail = lines[1];
    while (tail.indexOf(" ") > 0 && tail.length + 1 > JOURNEY_LABEL_CHARS) tail = tail.slice(0, tail.lastIndexOf(" "));
    lines = [lines[0], tail + "…"];
  }
  return lines;
}
/** The status pill a node shows: the SQUAD view's pill component with a plain-word label. */
function journeyPillFor(node) {
  if (node.state === "cleared") return { cls: "ok", label: "Done" };
  if (node.state === "blocked") return { cls: "ko", label: "Blocked" };
  if (node.state === "active") return node.status === "review" ? { cls: "warn", label: "In review" } : { cls: "cyan", label: "Running" };
  return { cls: "dim", label: "Up next" };
}
function journeyPill(node) {
  var p = journeyPillFor(node);
  return '<span class="pill ' + p.cls + '"><i></i>' + p.label + "</span>";
}
export function journeyWorldProgress(world) {
  var cleared = 0;
  for (var i = 0; i < world.nodes.length; i++) if (world.nodes[i].state === "cleared") cleared++;
  return { cleared: cleared, total: world.nodes.length, text: cleared + " of " + world.nodes.length + " cleared" };
}
/** Motion is on unless the visitor prefers reduced motion or the skin turns its animation off. */
export function journeyMotionOn() {
  if (typeof window !== "undefined" && window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
  if (typeof getComputedStyle === "function" && document.documentElement) return getComputedStyle(document.documentElement).getPropertyValue("--anim-pulse").trim() !== "none";
  return true;
}
/** Who a waiting or open card belongs to, when that member's hero is not standing on it. */
function journeyOwnerChip(node, standing) {
  if (node.state === "cleared" || !node.agentId || standing) return "";
  var m = findMember(node.agentId) || { id: node.agentId };
  return '<span class="jwhochip"><span class="face avatar">' + faceMarkup(m) + '</span><span class="jwhoname">' + esc(displayNameOf(node.agentId)) + "</span></span>";
}
/** A boss's strength as a bar: the other cards of its world still open. */
function journeyBossBar(node, world) {
  if (node.kind !== "boss" || node.state === "cleared" || !world) return "";
  var p = journeyBossParts(node, world);
  if (!p.parts) return "";
  return '<span class="jhp"><span class="jhp-bar"><i style="width:' + Math.round((p.open / p.parts) * 100) + '%"></i></span>' + (p.open ? p.open + " of " + p.parts + " parts left" : "Ready to finish") + "</span>";
}
export function journeyNodeMarkup(node, fresh, aura, standing, world) {
  var size = JOURNEY_SIZE[node.kind];
  var lines = journeyWrapLabel(node.title);
  var text = "";
  for (var i = 0; i < lines.length; i++) text += '<span class="jl">' + esc(lines[i]) + "</span>";
  return (
    '<button type="button" class="jnode ' + node.kind + " " + node.state + (node.status === "review" ? " review" : "") + (aura ? " aura" : "") + (fresh ? " fresh" : "") + '" data-card="' + esc(node.id) + '" data-stop="node" data-world="' + esc(world ? world.id : "") +
    '" data-jnode="' + node.index + '" data-kind="' + node.kind + '" data-state="' + node.state + '" data-walked="' + (node.state === "cleared" ? 1 : 0) +
    '" style="width:' + size + "px;height:" + size + 'px" title="' + esc(node.title) + '" aria-label="' + esc(journeyNodeLabel(node)) + '">' +
    (aura ? '<span class="jaura"></span>' : "") +
    '<span class="jpad">' + journeyArt(node.kind, node.state, node.status) + "</span>" + guardBadgeMarkup(node.id) +
    (node.state === "cleared" ? '<span class="jmedal"><svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false"><path class="a-glow" d="' + journeyStarPath(12, 12, 11) + '"/></svg></span>' : "") +
    (node.state === "active" ? '<span class="jarrow"><svg viewBox="0 0 22 16" width="22" height="16" aria-hidden="true" focusable="false"><path class="a-glow" d="M2 2 L11 14 L20 2 L11 7 Z"/></svg></span>' : "") +
    '<span class="jtext" aria-hidden="true"><span class="jlabel">' + text + "</span>" + journeyPill(node) + journeyBossBar(node, world) + journeyFoeBar(node) + journeyOwnerChip(node, standing) + "</span></button>"
  );
}
/** Ephemerals use their configured name. Standing members prefer the gateway name, then their
 * snapshot name. Humanise the id when there is no display name. */
export function displayNameOf(id) {
  var ephs = (SNAPSHOT && SNAPSHOT.ephemerals) || [];
  for (var i = 0; i < ephs.length; i++) {
    var eph = ephs[i];
    if (eph.id === id) return (eph.identity && eph.identity.name) || humanizeId(id);
  }
  var g = state.live && state.live.gateway && state.live.gateway.ok ? state.live.gateway.data[id] : null;
  var m = SNAPSHOT.members ? findMember(id) : null;
  var name =
    (g && g.identity && g.identity.name) ||
    (m && (m.displayName || (m.identity && m.identity.name))) ||
    "";
  return name && name !== id ? name : humanizeId(id);
}
export function journeyFromLive(live) {
  if (!live || !live.cards || !live.cards.ok) return null;
  return buildJourney({ cards: live.cards.data.list || [], members: SNAPSHOT.members });
}
/** "Level 3 of 7: Title, running, assigned to Name" — what a node's button announces. */
function journeyNodeLabel(node) {
  return JOURNEY_KIND_WORD[node.kind] + " " + node.seq + " of " + node.ofKind + ": " + node.title + ", " + node.status + ", " +
    (node.agentId ? "assigned to " + displayNameOf(node.agentId) : "unassigned");
}
/** The world the tabs mark: the first with a running node, else the first not yet cleared, else the last. */
export function journeyCurrentWorld(journey) {
  var worlds = journey.worlds;
  var open = -1;
  for (var w = 0; w < worlds.length; w++) {
    for (var n = 0; n < worlds[w].nodes.length; n++) {
      if (worlds[w].nodes[n].state === "active") return worlds[w];
      if (open === -1 && worlds[w].nodes[n].state !== "cleared") open = w;
    }
  }
  return worlds[open === -1 ? worlds.length - 1 : open];
}
/** Where each hero stands: its node's place along the whole road (-1 at camp), that card's status, and its slot among the heroes on that node. */
export function journeyHeroTargets(journey) {
  var where = {};
  var statusOf = {};
  var k = 0;
  for (var w = 0; w < journey.worlds.length; w++) {
    for (var n = 0; n < journey.worlds[w].nodes.length; n++) {
      statusOf[journey.worlds[w].nodes[n].id] = journey.worlds[w].nodes[n].status;
      where[journey.worlds[w].nodes[n].id] = k++;
    }
  }
  var counts = {};
  var out = [];
  for (var i = 0; i < journey.heroes.length; i++) {
    var hero = journey.heroes[i];
    var key = hero.nodeId && where[hero.nodeId] !== undefined ? hero.nodeId : "camp";
    var at = { memberId: hero.memberId, nodeId: key, mode: hero.mode, status: key === "camp" ? "" : statusOf[key], slot: counts[key] || 0, slots: 0, k: key === "camp" ? -1 : where[key] };
    counts[key] = at.slot + 1;
    out.push(at);
  }
  for (var j = 0; j < out.length; j++) out[j].slots = counts[out[j].nodeId];
  return out;
}
/** The word a card's status gets in the party list. */
export function journeyWhoWord(status) {
  if (status === "running") return "On it";
  if (status === "review") return "Waiting for your review";
  if (status === "blocked") return "Stopped";
  if (status === "done") return "Finished";
  return "Up next";
}
