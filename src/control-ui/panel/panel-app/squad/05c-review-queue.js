import { SNAPSHOT, esc, state } from "../core/01-squad-query.js";
import { displayNameOf } from "../core/03-card-actions.js";
import { clipTitle } from "./05-member-status.js";
import { inFlightModel } from "./05b-away-recap-markup.js";
import { reviewDiffMarkup } from "./05d-review-diff.js";
import { post, postJob, toast } from "../core/11-read-form.js";
import { confirmDanger } from "../core/11c-danger-confirm.js";
import { go } from "../core/13b-on-browse-click.js";
import { cardRevisionOf, removeLiveCard } from "../forms/02b-preserved-work-task.js";
import { poll, render } from "../drawers/12-first-drawer-control.js";
/** The branch reviews that wait on a person: the ones whose card sits in review, in the order the server ranked them. */
function reviewQueueModel(live) {
  var reviews = (live && live.reviews) || [];
  var cards = inFlightModel(live);
  var status = {};
  for (var i = 0; i < cards.length; i++) status[cards[i].id] = cards[i].status;
  var out = [];
  for (var r = 0; r < reviews.length; r++) if (status[reviews[r].cardId] === "review" || reviews[r].state === "discarding") out.push(reviews[r]);
  return out;
}
/** Who made the change, where, how big it is and where its review stands. */
function reviewMetaWords(item) {
  var stands = item.state === "discarding" ? "discard pending" : item.state === "passed" ? "review passed" : item.state === "changes" ? "review asked for changes" : "not reviewed yet";
  return displayNameOf(item.member) + " · " + item.project + " · " + item.files + (item.files === 1 ? " file" : " files") + " · " + stands;
}
function reviewPillMarkup(priority) {
  var tone = priority === "P0" ? "ko" : priority === "P1" ? "warn" : priority === "P2" ? "gold" : "dim";
  return '<span class="pill ' + tone + '"><i></i>' + esc(priority || "New") + "</span>";
}
/** The queue under Waiting on you: each change in one or two sentences with its priority, then Merge, Send back, Review now, its diff or Discard. */
export function reviewQueueMarkup() {
  var items = reviewQueueModel(state.live);
  if (!items.length) return "";
  var cards = inFlightModel(state.live);
  var cardsById = Object.create(null);
  for (var k = 0; k < cards.length; k++) if (cards[k] && cards[k].id) cardsById[cards[k].id] = cards[k];
  var rows = "";
  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    var merging = !!(state.cardApproveBusy && state.cardApproveBusy[it.cardId]);
    var reviewing = !!(state.reviewBusy && state.reviewBusy[it.cardId]);
    var discarding = !!(state.discardBusy && state.discardBusy[it.cardId]);
    var diffOpen = !!(state.diffView && state.diffView.cardId === it.cardId);
    var card = cardsById[it.cardId];
    var rev = cardRevisionOf(card);
    var hasRevision = Number.isSafeInteger(rev);
    var revAttr = hasRevision ? ' data-card-revision="' + rev + '"' : "";
    var canDiscard = hasRevision || (!card && it.state === "discarding");
    var acts = discarding ? '<button type="button" class="btn danger sm" data-review-discard="' + esc(it.cardId) + '"' + revAttr + ' disabled>Discarding…</button>'
      : it.state === "discarding" ? '<button type="button" class="btn danger sm" data-review-discard="' + esc(it.cardId) + '"' + revAttr + (canDiscard ? "" : " disabled") + '>Retry discard</button>'
      : (it.state === "open" ? '<button type="button" class="btn sm" data-review-run="' + esc(it.cardId) + '"' + (reviewing ? " disabled" : "") + ">" + (reviewing ? "Reviewing…" : "Review now") + "</button>" : "") +
        '<button type="button" class="btn' + (it.state === "passed" ? "" : " ghost") + ' sm" data-card-approve="' + esc(it.cardId) + '"' + (merging ? " disabled" : "") + ">" + (merging ? "Merging…" : "Merge") + "</button>" +
        '<button type="button" class="btn ghost sm" data-card="' + esc(it.cardId) + '">Send back</button>' +
        '<button type="button" class="btn ghost sm" data-review-diff="' + esc(it.cardId) + '" aria-expanded="' + diffOpen + '">' + (diffOpen ? "Hide diff" : "Diff") + "</button>" +
        '<button type="button" class="btn danger sm" data-review-discard="' + esc(it.cardId) + '"' + revAttr + (canDiscard ? "" : " disabled") + '>Discard</button>';
    var notes = "";
    for (var c = 0; c < it.comments.length; c++) {
      var cm = it.comments[c];
      notes += "<li>" + esc((cm.file ? cm.file + (cm.line ? ":" + cm.line : "") + ": " : "") + cm.body) + "</li>";
    }
    rows +=
      '<li class="review-item" data-review-item="' + esc(it.cardId) + '">' +
      reviewPillMarkup(it.priority) +
      '<div class="review-text"><b>' + esc(clipTitle(it.title)) + "</b>" +
      "<p>" + esc(it.summary || "Waiting for its review.") + "</p>" +
      '<span class="dim">' + esc(reviewMetaWords(it)) + "</span>" +
      (it.error ? '<p class="review-err">' + esc(it.error) + "</p>" : "") +
      (notes ? "<details><summary>" + it.comments.length + (it.comments.length === 1 ? " comment" : " comments") + "</summary><ul>" + notes + "</ul></details>" : "") +
      "</div>" +
      '<span class="review-acts">' + acts + "</span>" + reviewDiffMarkup(it) + "</li>";
  }
  return (
    '<section class="needs reviews" aria-label="Review queue">' +
    '<div class="needs-head"><b>Review queue</b><span class="needs-n">' + items.length + "</span></div>" +
    '<ul class="review-list">' + rows + "</ul></section>"
  );
}
/** Asks for the isolated review of one card's branch, then reloads the queue. */
export async function runReview(cardId) {
  if (state.reviewBusy[cardId]) return;
  var request = Symbol();
  state.reviewBusy[cardId] = request;
  function stale() { return state.reviewBusy[cardId] !== request; }
  render();
  await postJob("review-run", { cardId: cardId }, "review:" + cardId, "work", stale);
  if (stale()) return;
  delete state.reviewBusy[cardId];
  render();
  void poll();
}
/** What the danger dialog asks before a card's branch is thrown away. */
function discardAsk(branch) {
  return { title: "Discard " + branch + "?", message: "Its worktree and its commits are deleted.", confirmLabel: "Discard branch" };
}
/** Asks in the danger dialog before discarding a card's branch; only its red button discards it. */
export function askDiscardReview(cardId, expectedUpdatedAt) {
  var item = ((state.live && state.live.reviews) || []).filter(function (it) { return it && it.cardId === cardId; })[0];
  if (!item || state.discardBusy[cardId]) return Promise.resolve();
  return confirmDanger(discardAsk(item.branch)).then(function (ok) {
    if (ok) return discardReview(cardId, expectedUpdatedAt);
  });
}
/** Throws away one card's branch once the operator said yes, then reloads the queue. */
async function discardReview(cardId, expectedUpdatedAt) {
  if (state.discardBusy[cardId]) return;
  var request = Symbol();
  state.discardBusy[cardId] = request;
  function stale() { return state.discardBusy[cardId] !== request; }
  var at = state.cardView === cardId ? "drawer" : "work";
  render();
  var args = { cardId: cardId, confirm: true, ...(Number.isSafeInteger(expectedUpdatedAt) ? { expectedUpdatedAt: expectedUpdatedAt } : {}) };
  var body = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "review-discard", args: args }, at, stale);
  if (stale()) return;
  delete state.discardBusy[cardId];
  if (body && body.ok) {
    removeLiveCard(cardId);
    toast("Branch discarded.", "ok");
  }
  if (body && body.ok && state.cardView === cardId) go(state.view);
  else render();
  void poll();
}
