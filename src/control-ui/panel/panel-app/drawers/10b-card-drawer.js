import { capitalize } from "../../../../tab-rules/edit-model.js";
import { SNAPSHOT, esc, faceMarkup, squadQuery, state } from "../core/01-squad-query.js";
import { bindRefusedText, bindSettingName, cardBeat, guardSectionMarkup, readinessOf } from "../forms/02b-preserved-work-task.js";
import { displayNameOf } from "../journey/03-card-retry-button.js";
import { journeyLiveCard } from "../journey/03b-journey-battle.js";
import { findMember } from "../squad/04b-empty-catalog.js";
import { approvalTime, needsGate, workflowApprovalButton, workflowStartEntry } from "../workflows/07c-workflow-width-for-chars.js";
import { errorsMarkup } from "../forms/09-field-markup.js";
import { kanbanLabel } from "../forms/09b-restyle-card-markup.js";
import { KANBAN_DOTS, agoSaid, cardDrawerButtons, cardEventWords, cardReturnMarkup, cardStory, renderTeachForm } from "../results/10a-render-roi-strip.js";
import { progressMarkup } from "../core/11-read-form.js";
import { render } from "./12-first-drawer-control.js";
import { renderMarkdown } from "../../../library/library-app/markdown.js";
/** A card's status in the board's own words, with its colour. */
function cardStatusPill(c) {
  var tone = c.awaitingApproval ? "gold" : KANBAN_DOTS[c.status] || "dim";
  return '<span class="cpill ' + tone + '"><i></i>' + esc(c.awaitingApproval ? "Waiting for approval" : kanbanLabel(c.status)) + "</span>";
}
/** The facts beside the status: a priority other than normal, and the try count past the first. */
function cardFactsMarkup(c) {
  var out = "";
  if (c.priority && c.priority !== "normal") out += '<span class="cchip">' + esc(capitalize(String(c.priority))) + " priority</span>";
  if (c.attempts > 1) out += '<span class="cchip">Try ' + esc(String(c.attempts)) + "</span>";
  return out;
}
/** Who has the card, with the one sentence on where it stands. */
function cardOwnerMarkup(c, story) {
  var owner = c.agentId ? findMember(c.agentId) || { id: c.agentId } : null;
  return (
    '<div class="cowner"><span class="cface">' + (owner ? faceMarkup(owner) : "") + "</span>" +
    '<span class="cwho"><b>' + esc(c.agentId ? displayNameOf(c.agentId) : "Unassigned") + "</b>" +
    (story ? '<span class="cstory">' + esc(story) + "</span>" : "") + "</span></div>"
  );
}
/** File paths as chips. */
function cardFilesMarkup(list) {
  var out = "";
  for (var i = 0; i < list.length; i++) out += '<code class="cfile">' + esc(list[i]) + "</code>";
  return out;
}
/** The card's brief: its words, then what the step spawns, reads, writes and checks, one row each. "" for a card with no notes. */
function cardBriefMarkup(c) {
  var b = c.brief;
  if (!b) return "";
  var rows = "";
  if (b.profile) {
    var ephs = SNAPSHOT.ephemerals || [];
    var purpose = "";
    for (var i = 0; i < ephs.length; i++) if (ephs[i].id === b.profile && ephs[i].purpose) purpose = ephs[i].purpose;
    rows += '<div><dt>' + (b.ephemeralMode === "context" ? "Private notes" : "Profile") + '</dt><dd><span class="cchip eph">' + esc(b.profile) + "</span><small>" + esc(purpose || "Spawned for this card") + "</small></dd></div>";
  }
  if (b.inputs && b.inputs.length) rows += "<div><dt>Reads</dt><dd>" + cardFilesMarkup(b.inputs) + "</dd></div>";
  if (b.outputs && b.outputs.length) rows += "<div><dt>Writes</dt><dd>" + cardFilesMarkup(b.outputs) + "</dd></div>";
  if (b.check) rows += '<div><dt>Check</dt><dd class="ccheck">' + esc(b.check) + "</dd></div>";
  if (!b.text && !rows) return "";
  return (
    '<section class="csec"><div class="lbl">Brief</div>' +
    (b.text ? '<div class="cprose">' + renderMarkdown(b.text) + "</div>" : "") +
    (rows ? '<dl class="cspec">' + rows + "</dl>" : "") + "</section>"
  );
}
/** The drawer's History: the plain-word events as a timeline, newest first. "" when the card has none. */
function cardHistoryMarkup(c) {
  var items = "";
  var now = Date.now();
  for (var i = 0; i < (c.events || []).length; i++) {
    var words = cardEventWords(c.events[i]);
    if (words) items += "<li><i></i><span>" + esc(words) + "</span><time>" + esc(agoSaid(c.events[i].at, now)) + "</time></li>";
  }
  if (!items) return "";
  return '<details class="chist"' + (state.cardHistoryOpen ? " open" : "") + '><summary data-card-history="1">History</summary><ol class="cevents">' + items + "</ol></details>";
}
function cardApprovalMarkup(c, now) {
  if (!c.awaitingApproval) return "";
  var gate = needsGate(state.live, c.id, c.updatedAt);
  var created = c.createdAt ? '<div class="dim">Task created <time datetime="' + esc(new Date(c.createdAt).toISOString()) +
    '" title="' + esc(new Date(c.createdAt).toLocaleString()) + '">' + esc(agoSaid(c.createdAt, now)) + "</time></div>" : "";
  if (!gate) {
    var current = state.live?.cards;
    var message = !current?.ok || current.staleSince ? "Waiting for the board to reconnect." :
      "Check the workflow for unfinished prerequisites or a changed step.";
    return created + '<p class="dim">' + message + "</p>";
  }
  var entry = workflowStartEntry(gate.workflowId);
  var revisionChanged = !gate.runId && SNAPSHOT.workflowRevisions?.[gate.workflowId] !== gate.revision;
  return '<section class="wf-gate-card"><p class="wf-gate-prompt">' + esc(gate.prompt) + "</p>" +
    approvalTime(gate) + created + '<div class="wf-gate-actions">' +
    (revisionChanged ? '<span class="warn">The workflow changed. Reload to review it.</span>' :
      workflowApprovalButton(gate, entry.busy, false)) +
    '</div>' + errorsMarkup("work") + "</section>";
}
/** The card drawer: status and facts, the title, who has it and where it stands, what the member
 * answered, the brief, the buttons for its status and the History. It opens from the board's own row
 * while the detail loads. */
export function renderCardDrawer() {
  var d = state.cardDetail;
  var head = '<button type="button" class="x" data-close="1" aria-label="Close">✕</button>';
  var loaded = d && d.card ? d.card : null;
  var c = loaded || (d ? journeyLiveCard(d.id) : null);
  var failed = d && d.error ? '<p class="warn">Could not load the card: ' + esc(d.error) + "</p>" : "";
  if (!c) return head + "<h2>Card</h2>" + (failed || progressMarkup("card", "Loading the card", true));
  var now = Date.now();
  var name = c.agentId ? displayNameOf(c.agentId) : "Nobody";
  var teachHtml = "";
  if (loaded && c.status === "done") {
    teachHtml =
      state.teachFor === c.id
        ? '<div class="teach">' + renderTeachForm(c) + "</div>"
        : '<div class="cact"><button type="button" class="btn" data-teach-open="1">Teach ' + esc(c.agentId ? displayNameOf(c.agentId) : "unassigned") + "</button></div>";
  }
  var buttons = cardDrawerButtons(c);
  var story = cardStory(c, now);
  var beat = cardBeat(c, now);
  var refused = c.status === "blocked" && c.agentId ? bindRefusedText(readinessOf(state.live, c.agentId)) : "";
  var guard = guardSectionMarkup(c);
  return (
    head +
    '<div class="cdraw"><div class="ctop">' + cardStatusPill(c) + cardFactsMarkup(c) + "</div>" +
    "<h2>" + esc(c.title || c.id) + "</h2>" +
    cardOwnerMarkup(c, story) +
    cardApprovalMarkup(c, now) +
    (beat ? '<p class="cbeat"><i></i>' + esc(beat) + "</p>" : "") +
    (refused ? '<p class="warn">' + esc(refused) + '</p><div class="row"><button type="button" class="btn ghost sm" data-copy="' + esc(bindSettingName(c.agentId)) + '">Copy setting name</button></div>' : "") +
    (c.answer ? '<section class="csec"><div class="lbl">What ' + esc(name) + ' said</div><div class="canswer cprose">' + renderMarkdown(c.answer) + "</div></section>" : "") +
    (c.summary && c.summary !== c.answer ? '<section class="csec"><div class="lbl">Workboard result</div><div class="canswer cprose">' + renderMarkdown(c.summary) + "</div></section>" : "") +
    (guard ? '<section class="csec">' + guard + "</section>" : "") +
    (loaded ? cardBriefMarkup(c) : failed || progressMarkup("card", "Loading the rest", true)) +
    (buttons ? '<div class="cact">' + buttons + "</div>" : "") +
    (c.status === "review" && state.returnFor === c.id ? cardReturnMarkup(c, name) : "") +
    (state.teachFor === c.id ? "" : errorsMarkup("drawer")) +
    teachHtml +
    (loaded ? cardHistoryMarkup(c) : "") +
    "</div>"
  );
}
/** Card details already read, scoped to the squad and card. */
var CARD_DETAILS = new Map();
var CARD_DETAIL_LOADING = new Set();
/** What marks a card as changed: its status and its last update. */
function cardDetailKey(card) {
  return card ? String(card.status || "") + "|" + String(card.updatedAt || 0) + "|" + !!card.awaitingApproval : "";
}
/** Reads one card's detail and keeps it. The drawer takes it when that card is still open. */
function loadCardDetail(id) {
  var squad = squadQuery();
  var snapshot = state.live?.at;
  var key = JSON.stringify([squad, id]);
  if (CARD_DETAIL_LOADING.has(key)) return;
  CARD_DETAIL_LOADING.add(key);
  void fetch(location.pathname + "?card=" + encodeURIComponent(id) + squad + "&token=" + encodeURIComponent(SNAPSHOT.readToken || ""), { credentials: "include" })
    .then(function (r) { return r.json().catch(function () { return { ok: false, errors: ["HTTP " + r.status] }; }); })
    .catch(function (e) { return { ok: false, errors: [String((e && e.message) || e)] }; })
    .then(function (body) {
      CARD_DETAIL_LOADING.delete(key);
      var card = body?.ok && body.card?.id === id ? body.card : null;
      if (card && !card.answerUnavailable) {
        CARD_DETAILS.delete(key);
        CARD_DETAILS.set(key, card);
        if (CARD_DETAILS.size > 200) CARD_DETAILS.delete(CARD_DETAILS.keys().next().value);
      }
      if (state.cardView !== id || squad !== squadQuery()) return;
      if (card) state.cardDetail = { id: id, card: card, ...(card.answerUnavailable && snapshot ? { retryAt: snapshot } : {}) };
      else if (!state.cardDetail || !state.cardDetail.card) state.cardDetail = { id: id, error: (body && body.errors && body.errors[0]) || "no answer" };
      render();
    });
}
/** Opens a card's drawer: at once from the detail already read when the board shows the card
 * unchanged, else from the board's own row while the detail loads. */
export function openCard(id) {
  state.cardView = id;
  if (state.returnFor !== id) { state.returnFor = ""; state.returnNote = ""; }
  state.cardHistoryOpen = true;
  state.teachFor = null;
  state.teachResult = null;
  var kept = CARD_DETAILS.get(JSON.stringify([squadQuery(), id]));
  var known = journeyLiveCard(id);
  var current = !!(kept && known && cardDetailKey(kept) === cardDetailKey(known));
  state.cardDetail = current ? { id: id, card: kept } : { id: id, loading: true };
  render();
  if (!current) loadCardDetail(id);
}
/** After a board read: reloads the open card when the board shows it changed since its detail was read. */
export function refreshOpenCard() {
  var d = state.cardDetail;
  if (!state.cardView || !d || !d.card) return;
  var known = journeyLiveCard(state.cardView);
  if (!known || state.live?.cards?.staleSince) return;
  var changed = cardDetailKey(known) !== cardDetailKey(d.card);
  if (!changed && !d.card.answerUnavailable) return;
  var snapshot = state.live?.at;
  if (!changed && snapshot && d.retryAt === snapshot) return;
  d.retryAt = snapshot;
  loadCardDetail(state.cardView);
}
