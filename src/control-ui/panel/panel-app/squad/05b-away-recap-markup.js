import { capitalize, manifestSpecialist, nextStepsModel } from "../../../../tab-rules/edit-model.js";
import { SNAPSHOT, ago, esc, faceMarkup, fmtTokens, squadTitle, state, switcherOptions } from "../core/01-squad-query.js";
import { memberCard, selectedMemberModel, stripFor } from "../forms/02-form-for-host-agent.js";
import { bindRefusedText, bindSettingName, boardList, cardBeat, cardCancelButton, cardRevisionOf, cardStartButton, guardLineMarkup, openshellBlockText, readinessOf, runsInChip, sentCardNote } from "../forms/02b-preserved-work-task.js";
import { displayNameOf } from "../core/03-card-actions.js";
import { degradedNote, findMember, hostWorkspaceFor, isHostMember, memberLive } from "./04b-empty-catalog.js";
import { awayNote, awayRecap, campSceneMarkup, cardRoleLine, memberActivity, memberStatus, needsYouMarkup, needsYouModel, squadSentence } from "./05-member-status.js";
import { reviewQueueMarkup } from "./05c-review-queue.js";
import { finishWorkflowReview, resetWorkflowDraft, savedWorkflowRevision } from "../workflows/07b-render-workflow-proposal-review.js";
import { renderWorkflowStartResult, workflowEngineOccupied, workflowStartEntry } from "../workflows/07c-workflow-width-for-chars.js";
import { renderTeamCheck } from "./08b-team-check-model.js";
import { errorsMarkup } from "../forms/09-field-markup.js";
import { agoSaid, cardActionFlags, cardBranchDiscardButton } from "../results/10a-render-roi-strip.js";
import { post, progressMarkup } from "../core/11-read-form.js";
import { poll, render } from "../drawers/12-first-drawer-control.js";
import { squadTopMarkup } from "../drawers/12b-create-starter.js";
import { go } from "../core/13b-on-browse-click.js";
/** The recap above the camp after an absence: what moved while away. */
function awayRecapMarkup() {
  var away = awayNote();
  if (!away || away.closed) return "";
  var recap = awayRecap(state.live, away.since);
  if (!recap) return "";
  var names = [];
  for (var i = 0; i < recap.by.length && i < 3; i++) names.push((recap.by[i].id ? displayNameOf(recap.by[i].id) : "Unassigned") + " " + recap.by[i].count);
  var facts = "";
  if (recap.cleared) facts += '<li class="ok"><b>' + recap.cleared + "</b>" + (recap.cleared === 1 ? "card" : "cards") + ' cleared<span class="dim">' + esc(names.join(" · ")) + "</span></li>";
  if (recap.started) facts += '<li class="cyan"><b>' + recap.started + "</b>started</li>";
  if (recap.stopped) facts += '<li class="ko"><b>' + recap.stopped + "</b>stopped</li>";
  if (recap.waiting) facts += '<li class="gold"><b>' + recap.waiting + "</b>waiting on you</li>";
  return (
    '<section class="away" aria-label="While you were away">' +
    '<div class="away-head"><b>While you were away</b><span class="dim">' + esc(ageWords(away.since, away.back)) + "</span></div>" +
    '<ul class="away-facts">' + facts + "</ul>" +
    '<div class="away-act">' +
    '<button type="button" class="btn ghost sm" data-away-close="1">Got it</button></div></section>'
  );
}
/** The shelf in front of the fire: a cup per completed milestone, the newest six. seen holds the
 * ones the shelf has shown, so a new one lands once; null while nothing was shown yet. */
function campTrophiesMarkup(trophies, seen) {
  var list = trophies || [];
  if (!list.length) return "";
  var from = Math.max(0, list.length - 6);
  var cups = "";
  for (var i = from; i < list.length; i++) {
    var t = list[i];
    cups +=
      '<span class="trophy' + (seen && !seen[t.id] ? " new" : "") + '" data-trophy="' + esc(t.id) + '" title="' +
      esc(t.title + (t.agentId ? " · " + displayNameOf(t.agentId) : "") + (t.at ? " · " + agoSaid(t.at, Date.now()) : "")) + '">' +
      '<svg viewBox="0 0 18 20" width="18" height="20" aria-hidden="true" focusable="false"><path class="t-arm" d="M4 3H1.5v2a3 3 0 0 0 3 3M14 3h2.5v2a3 3 0 0 1-3 3"/>' +
      '<path class="t-cup" d="M4 1h10v5a5 5 0 0 1-10 0Z"/><rect class="t-cup" x="8" y="11" width="2" height="4"/><rect class="t-cup" x="5" y="15" width="8" height="3" rx="1"/></svg></span>';
  }
  return (
    '<span class="camp-trophies" role="img" aria-label="' + list.length + (list.length === 1 ? " milestone" : " milestones") + '">' +
    (from > 0 ? '<span class="trophy-more">+' + from + "</span>" : "") + cups + '<span class="trophy-label">' + list.length + (list.length === 1 ? " milestone" : " milestones") + "</span></span>"
  );
}
/** The trophies this squad's shelf has shown; null before its first live read. */
function trophiesSeen() {
  return state.trophySeen && SNAPSHOT.squad && state.trophySeen.squad === SNAPSHOT.squad.id ? state.trophySeen.ids : null;
}
/** After a render: remembers which trophies the shelf has shown. */
export function trophySettle() {
  var list = state.live && state.live.trophies;
  if (!list || !SNAPSHOT.squad) return;
  var ids = {};
  for (var i = 0; i < list.length; i++) ids[list[i].id] = true;
  state.trophySeen = { squad: SNAPSHOT.squad.id, ids: ids };
}
var POLL_FAST_MS = 5000;
var POLL_IDLE_MS = 30000;
var POLL_STALE_MS = 2000;
var LIVE_STALE_MS = 20000;
var POLL_STALE_READS = 8;
/** True when the gateway answered with board data it is refreshing behind that answer. */
export function liveIsStale(live) {
  return !!(live && (live.refreshAfterMs === 0 || (live.servedAt && live.at && live.servedAt - live.at > LIVE_STALE_MS)));
}
/** Only Right now and an open running card show activity that advances between board snapshots. */
function pollDelay(live, hidden, staleReads) {
  if (hidden) return POLL_IDLE_MS;
  if (liveIsStale(live) && (staleReads || 0) <= POLL_STALE_READS) return POLL_STALE_MS;
  var board = live && live.cards && live.cards.ok && live.cards.data;
  if (!board) return POLL_IDLE_MS;
  var rows = board.list || [];
  var running = board.summary && board.summary.cardsRunning;
  for (var i = 0; i < rows.length; i++) if (rows[i].status === "running") {
    if (state.view === "#fight" || (state.cardView === rows[i].id && !rows[i].awaitingApproval)) return POLL_FAST_MS;
    running = true;
  }
  return running ? Math.max(POLL_FAST_MS, live.refreshAfterMs || 0) : POLL_IDLE_MS;
}
/** @type {ReturnType<typeof setTimeout> | 0} */
export var POLL_TIMER = 0;
var POLL_IN_FLIGHT = false;
/** Cancels the pending live refresh, if any. */
export function stopPollTimer() {
  clearTimeout(POLL_TIMER);
  POLL_TIMER = 0;
}
/** Bootstrap live data once, then refresh only outside the Library and while visible. */
export async function pollTick() {
  if (POLL_IN_FLIGHT) return;
  clearTimeout(POLL_TIMER);
  POLL_TIMER = 0;
  if ((state.view === "#library" && state.liveRequest > 0) || (typeof document !== "undefined" && document.hidden)) return;
  POLL_IN_FLIGHT = true;
  try {
    await poll();
  } finally {
    POLL_IN_FLIGHT = false;
  }
  if (state.stale || state.squadUnavailable || state.view === "#library" || (typeof document !== "undefined" && document.hidden)) return;
  POLL_TIMER = setTimeout(pollTick, pollDelay(state.live, false, state.staleReads));
}
/** Navigation to the Library pauses the live timer. Other views resume the normal cadence. */
export function syncLibraryLivePoll() {
  if (state.view === "#library") {
    clearTimeout(POLL_TIMER);
    POLL_TIMER = 0;
  } else if (!POLL_TIMER && !POLL_IN_FLIGHT && !state.stale && !state.squadUnavailable && !document.hidden) {
    POLL_TIMER = setTimeout(pollTick, pollDelay(state.live, false, state.staleReads));
  }
}
/** After a render: the freshness line shows a pulse while the board is read every few seconds. */
export function pulseSync() {
  var el = document.getElementById("upd");
  if (!el || !el.setAttribute) return;
  if (state.view !== "#library" && pollDelay(state.live, false, state.staleReads) === POLL_FAST_MS) el.setAttribute("data-live", "1");
  else el.removeAttribute("data-live");
}
/** One entry per first-class member for the scene and the header sentence: name, role line, face,
 * whether it leads the squad, whether it is on the gateway yet, and what it is doing. */
function campEntries() {
  var catalog = state.catalog && state.catalog.agents && state.catalog.agents.ok ? state.catalog.agents.data : [];
  var ids = firstClassIds();
  var out = [];
  for (var i = 0; i < ids.length; i++) {
    var card = memberCard(SNAPSHOT, state.live, catalog, ids[i]);
    if (!card) continue;
    var member = findMember(ids[i]) || { id: ids[i] };
    var lead = !!(member && (member.tier === "coordinator" || member.role === "coordinator"));
    out.push({ id: ids[i], name: card.name, role: cardRoleLine(card), face: card.face, lead: lead, notStarted: memberStatus(card).label === "Not started", activity: memberActivity(state.live, ids[i]) });
  }
  return out;
}
/** The coordinator's id, then every specialist's, in the snapshot's order. */
export function firstClassIds() {
  var coordinatorId = SNAPSHOT.manifest.coordinator.id;
  var ids = [coordinatorId];
  for (var i = 0; i < SNAPSHOT.members.length; i++) if (SNAPSHOT.members[i].id !== coordinatorId) ids.push(SNAPSHOT.members[i].id);
  return ids;
}
/** The header every view opens with: the squad name on the left (the page h1 on SQUAD), an optional
 * status line under it, and the compact squad switcher on the right. */
export function squadHeadMarkup(line, asTitle) {
  var tag = asTitle ? "h1" : "p";
  return (
    '<header class="home-head"><div class="hh-text"><' + tag + ' class="hh-name">' + esc(squadTitle(SNAPSHOT)) + "</" + tag + ">" +
    (line ? '<p class="hh-line">' + esc(line) + "</p>" : "") + "</div>" +
    '<select class="hh-switch" aria-label="Squad">' + switcherOptions() + "</select></header>"
  );
}
/** The squad name, the one-sentence status and the squad switcher that open the SQUAD view. */
function homeHeaderMarkup(entries) {
  var members = [];
  for (var i = 0; i < entries.length; i++) members.push({ id: entries[i].id, name: entries[i].name });
  return squadHeadMarkup(squadSentence(state.live, members), true);
}
/** SQUAD view, top to bottom: header, start prompts, the camp scene, the command bar, the review that
 * waits on the operator, what is in flight right now, proposals, the crew, and the quiet actions. */
/** Lightweight Squad Home link to Workshop when skill changes exist, keeping Squad Home uncluttered. */
function renderSkillChangesHomeLink() {
  var changes = (SNAPSHOT && SNAPSHOT.skillChanges) || [];
  if (!changes.length) return "";
  var seen = Object.create(null);
  var count = 0;
  for (var i = 0; i < changes.length; i++) {
    var key = changes[i].member + "/" + changes[i].skillName;
    if (!seen[key]) { seen[key] = 1; count++; }
  }
  var label = count === 1 ? "1 skill changed" : count + " skills changed";
  return '<div class="sc-home-bar"><a class="sc-home-link" href="#workshop">' + esc(label) + " · Review in Workshop →</a></div>";
}
export function renderSquad() {
  var entries = campEntries();
  return (
    homeHeaderMarkup(entries) + degradedNote([[state.live && state.live.gateway, "Gateway"], [state.live && state.live.cards, SNAPSHOT && SNAPSHOT.workboard && SNAPSHOT.workboard.adapter === "internal" ? "Internal board" : "Workboard"]]) + squadBudgetMarkup() +
    squadTopMarkup() + awayRecapMarkup() + campSceneMarkup(entries, state.baton, campTrophiesMarkup(state.live && state.live.trophies, trophiesSeen())) +
    renderWorkForm() + needsYouMarkup() + reviewQueueMarkup() + renderNextSteps() + renderInFlight() +
    renderWorkflowProposalsStrip() + renderSkillChangesHomeLink() + renderOnCall() + '<div class="quiet-row">' + renderSquadStrip() + renderTeamCheck() + "</div>"
  );
}
/** WORKFLOW PROPOSALS strip: one row per SNAPSHOT.workflowProposals entry, a workflow an agent submitted that waits for the operator.
 * Review opens the editable approval form (renderWorkflowProposalReview); an entry that no longer validates shows its errors and no Review button; Reject still removes it. */
function renderWorkflowProposalsStrip() {
  var pending = SNAPSHOT.workflowProposals || [];
  if (!pending.length) return "";
  var rows = "";
  for (var i = 0; i < pending.length; i++) {
    var p = pending[i];
    var wf = p.workflow;
    var broken = p.errors && p.errors.length;
    rows +=
      '<div class="prow wfpending" data-wfpending="' + esc(wf.id) + '" style="margin:6px 0">' +
      '<div style="display:flex;gap:10px;align-items:baseline;flex-wrap:wrap">' +
      "<b>" + esc(wf.name || wf.id) + '</b><span class="dim">' + esc(wf.id) + " · " + wf.steps.length + " steps</span>" +
      '<span class="dim">submitted by ' + esc(p.submittedBy || "an agent") + " " + ago(Date.parse(p.submittedAt)) + "</span>" +
      '<span style="display:flex;gap:6px">' +
      (broken ? "" : '<button type="button" class="btn" data-wfpending-review="' + esc(wf.id) + '">Review</button>') +
      '<button type="button" class="btn ghost" data-wfpending-reject="' + esc(wf.id) + '" data-proposal-id="' + esc(p.proposalId) + '">Reject</button>' +
      "</span></div>" +
      (broken ? '<ul class="dim wfpending-errors" style="margin:4px 0 0 18px">' + p.errors.map(function (e) { return "<li>" + esc(e) + "</li>"; }).join("") + "</ul>" : "") +
      "</div>";
  }
  return '<section class="panel wfproposals"><h2>Workflow proposals</h2>' + rows + errorsMarkup("proposals") + "</section>";
}
export function pendingWorkflowById(id) {
  var pending = SNAPSHOT.workflowProposals || [];
  for (var i = 0; i < pending.length; i++) if (pending[i].workflow.id === id) return pending[i];
  return null;
}
/** Review: the pending workflow becomes the editable draft of the approval form. */
export function reviewPendingWorkflow(id) {
  var entry = pendingWorkflowById(id);
  if (!entry) return;
  resetWorkflowDraft();
  state.workflowProposal = JSON.parse(JSON.stringify(entry.workflow));
  state.workflowSourceRevision = savedWorkflowRevision(id);
  state.workflowPendingId = id;
  state.workflowPendingRevision = entry.proposalId;
  go(state.view + "/add=workflow");
}
/** Reject: the pending entry leaves the server's store; the manifest is not touched. */
export async function rejectPendingWorkflow(id, rowRevision) {
  if (state.workflowSaveBusy) return;
  var reviewing = !rowRevision && state.workflowPendingId === id;
  var revision = reviewing ? state.workflowPendingRevision : rowRevision || pendingWorkflowById(id)?.proposalId;
  if (!revision) return;
  var args = { workflowId: id, proposalId: revision };
  state.workflowSaveBusy = args;
  render();
  var body = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "workflow-reject", args: args }, reviewing ? "drawer" : "proposals");
  if (state.workflowSaveBusy !== args) return;
  state.workflowSaveBusy = false;
  if (!body || !body.ok) { render(); return; }
  if (state.workflowPendingId === id && state.workflowPendingRevision === revision) {
    finishWorkflowReview();
    return;
  }
  render();
}
/** NEXT STEPS: nextStepsModel's ordered rows, one line each. A "goto" row reuses the shared [data-goto] handler; an enabled "action" row (Sync the board)
 * posts through [data-next-action] into runSyncBoardAction, which disables the button while in flight. A disabled row shows its one-line reason.
 * Renders nothing when nextStepsModel returns null (the squad has a specialist or ephemeral). */
function renderNextSteps() {
  var steps = nextStepsModel(SNAPSHOT.manifest, state.catalog);
  if (!steps) return "";
  var rows = "";
  for (var i = 0; i < steps.length; i++) {
    var step = steps[i];
    var busy = step.target === "upsert-board" && state.syncBoardBusy;
    var attr = step.kind === "goto" ? 'data-goto="' + esc(step.target) + '"' : 'data-next-action="' + esc(step.target) + '"';
    var label = busy ? "Syncing…" : step.label;
    rows +=
      '<div style="display:flex;gap:8px;align-items:baseline;flex-wrap:wrap;margin:6px 0">' +
      '<button type="button" class="btn ghost" ' + attr + (step.disabled || busy ? " disabled" : "") + ">" + esc(label) + "</button>" +
      '<span class="dim">' + esc(step.disabled ? step.reason : step.hint) + "</span>" +
      "</div>";
  }
  var resultHtml = state.syncBoardResult ? '<p class="dim">' + esc(state.syncBoardResult) + "</p>" : "";
  return '<section class="panel next-steps"><h2>Next steps</h2>' + rows + resultHtml + "</section>";
}
/** Profiles run on demand. Standing specialists already appear in the squad. */
function renderOnCall() {
  var ephs = SNAPSHOT.ephemerals || [];
  if (!ephs.length) return "";
  var faces = "";
  for (var j = 0; j < ephs.length && j < 8; j++) faces += '<span class="oc-face">' + faceMarkup(ephs[j]) + "</span>";
  return (
    '<div class="oncall"><span class="oc-faces">' + faces + '</span><span class="oc-text">' + ephs.length + (ephs.length === 1 ? " on-demand profile" : " on-demand profiles") + "</span>" +
    '<a class="quiet" href="#select">See them</a></div>'
  );
}
/** The value a re-rendered WORK member select keeps: the earlier pick when still offered, else the coordinator
 * (a pick from another squad would leave no option selected and giveWork() would post ""). */
function workMemberToRestore(previous, options, coordinatorId) {
  if (previous && options.indexOf(previous) !== -1) return previous;
  return coordinatorId;
}
/** The member the command bar sends to: the stored pick while that member is still first-class, else the coordinator. */
export function currentWorkMember() {
  return workMemberToRestore(state.workMember, firstClassIds(), SNAPSHOT.manifest.coordinator.id);
}
/** The command bar: one task field, the member picker as face chips (coordinator preselected) and Send,
 * submitted by giveWork(). Under it: the note, progress, a failed post() and one Run chip per workflow. */
function renderWorkForm() {
  var coordinatorId = SNAPSHOT.manifest.coordinator.id;
  var pick = currentWorkMember();
  var ids = firstClassIds();
  var chips = "";
  for (var i = 0; i < ids.length; i++) {
    var name = displayNameOf(ids[i]);
    var member = findMember(ids[i]) || { id: ids[i] };
    chips +=
      '<button type="button" class="pick" data-work-pick="' + esc(ids[i]) + '" aria-pressed="' + (ids[i] === pick ? "true" : "false") + '" title="' + esc(name) + '" aria-label="' + esc(name) + '"' +
      (state.workBusy ? " disabled" : "") + '><span class="pick-face">' + faceMarkup(member) + "</span></button>";
  }
  var hint = pick === coordinatorId
    ? "Goes to " + displayNameOf(coordinatorId) + ", who plans and hands out the work."
    : "Goes straight to " + displayNameOf(pick) + ".";
  var sent = state.sentCard || null;
  var sentNote = sentCardNote(sent, boardList(state.live), sent ? readinessOf(state.live, sent.member) : null, Date.now());
  var pickReady = readinessOf(state.live, pick);
  var blockedHint = openshellBlockText(pickReady) || bindRefusedText(pickReady) || (pickReady && pickReady.imagePresent === false
    ? "Work cannot start on this gateway yet. It runs squad work in the Docker image " + pickReady.image + ", and Docker does not have it. Build or pull that image, then press Send. docs.openclaw.ai/sandbox"
    : "");
  var runsInHtml = blockedHint ? "" : runsInChip(pickReady);
  var noteText = sentNote.text || blockedHint || hint;
  var noteBad = sentNote.text ? sentNote.tone === "bad" : !!blockedHint;
  var workflows = (SNAPSHOT.manifest && SNAPSHOT.manifest.workflows) || [];
  var runs = "";
  var results = "";
  for (var w = 0; w < workflows.length; w++) {
    var entry = workflowStartEntry(workflows[w].id);
    runs +=
      '<button type="button" class="chip run" data-workflow-start="' + esc(workflows[w].id) + '"' + (entry.busy || workflowEngineOccupied(workflows[w].id) ? " disabled" : "") + ">" +
      (entry.busy ? "Starting…" : "Run: " + esc(workflows[w].name || workflows[w].id)) + "</button>";
    results += (entry.busy ? progressMarkup("wfstart:" + workflows[w].id, "Starting the workflow", true) : "") + renderWorkflowStartResult(entry);
  }
  var chipRow = runsInHtml + guardLineMarkup() + runs;
  var noteActs = "";
  if (!sentNote.text && blockedHint) {
    var docsAt = blockedHint.indexOf("docs.openclaw.ai/");
    if (blockedHint.indexOf("Docker image") !== -1 && pickReady && pickReady.image) noteActs += '<button type="button" class="btn ghost sm" data-copy="' + esc(pickReady.image) + '">Copy image name</button>';
    if (pickReady && pickReady.bindRefused && pickReady.backend === "docker") noteActs += '<button type="button" class="btn ghost sm" data-copy="' + esc(bindSettingName(pick)) + '">Copy setting name</button>';
    if (docsAt !== -1) noteActs += '<button type="button" class="btn ghost sm" data-copy="' + esc(blockedHint.slice(docsAt).split(" ")[0]) + '">Copy docs link</button>';
  }
  return (
    '<section class="cmd" aria-label="Give work"><div class="cmd-row">' +
    '<input data-work="task" placeholder="What should the squad do?  Try @name or /workflow" aria-label="What should the squad do?" autocomplete="off"' + (state.workBusy ? " readonly" : "") + ">" +
    '<div class="picks" role="group" aria-label="Give it to">' + chips + "</div>" +
    '<button type="button" class="btn" data-give-work="1"' + (state.workBusy ? " disabled" : "") + ">" + (state.workBusy ? "Sending…" : "Send") + "</button>" +
    '</div><div class="cmd-suggest" data-cmd-suggest="1" hidden></div></section>' +
    '<div class="cmd-under"><p class="cmd-note' + (noteBad ? " bad" : "") + '" role="status">' + esc(noteText) + "</p>" + (noteActs ? '<div class="cmd-acts">' + noteActs + "</div>" : "") + (chipRow ? '<div class="hint-chips">' + chipRow + "</div>" : "") +
    progressMarkup("work", "Giving work", state.workBusy) + errorsMarkup("work") + (results ? '<div class="cmd-results">' + results + "</div>" : "") + "</div>"
  );
}
/** The squad's open cards (everything not done), newest first, from live.cards alone; [] while the
 * Workboard is unavailable. Pure over live. */
export function inFlightModel(live) {
  if (!live || !live.cards || !live.cards.ok) return [];
  var list = live.cards.data.list || [];
  var out = [];
  for (var i = 0; i < list.length; i++) if (list[i].status !== "done") out.push(list[i]);
  return out;
}
/** A card status in the words the rows use. */
export function cardStatusWord(status) {
  var words = { todo: "To do", backlog: "Backlog", ready: "Ready", running: "Running", review: "Review", blocked: "Blocked" };
  return Object.prototype.hasOwnProperty.call(words, status) ? words[status] : capitalize(String(status || "open"));
}
/** A card status as a dot and a word: label and colour class. */
export function cardPill(status) {
  var cls = status === "blocked" ? "ko" : status === "running" ? "cyan" : status === "review" ? "gold" : status === "ready" ? "ok" : "dim";
  return '<span class="pill ' + cls + '"><i></i>' + esc(cardStatusWord(status)) + "</span>";
}
/** How long ago a card started, as "now", "6 min", "2 h" or "3 d". */
export function ageWords(ms, now) {
  if (!ms) return "";
  var s = Math.max(0, Math.floor((now - ms) / 1000));
  if (s < 60) return "now";
  if (s < 3600) return Math.floor(s / 60) + " min";
  if (s < 86400) return Math.floor(s / 3600) + " h";
  return Math.floor(s / 86400) + " d";
}
/** The moment a card's age counts from: a running card from startedAt, a review or blocked one from
 * its last update, a waiting one from its creation. */
export function cardAgeSource(card) {
  if (card.status === "running") return card.startedAt || card.patchedAt || card.createdAt || card.updatedAt;
  if (card.status === "review" || card.status === "blocked") return card.patchedAt || card.updatedAt;
  return card.createdAt || card.patchedAt || card.updatedAt;
}
/** Right now: the open cards the queue does not hold, as one-line rows (face, title, who, status, age, a small Start on
 * waiting cards), six at most until Show all; nothing while no such card is open. */
function renderInFlight() {
  var held = {};
  var asks = needsYouModel(state.live, {});
  for (var a = 0; a < asks.length; a++) held[asks[a].id] = true;
  var open = inFlightModel(state.live);
  var rows = [];
  for (var o = 0; o < open.length; o++) if (!held[open[o].id]) rows.push(open[o]);
  if (!rows.length) return "";
  var shown = state.showAllFlight ? rows : rows.slice(0, 6);
  var branchCards = Object.create(null);
  var reviews = (state.live && state.live.reviews) || [];
  for (var rv = 0; rv < reviews.length; rv++) if (reviews[rv] && reviews[rv].cardId) branchCards[reviews[rv].cardId] = reviews[rv];
  var now = Date.now();
  var body = '<div class="frows">';
  for (var i = 0; i < shown.length; i++) {
    var r = shown[i];
    var owner = r.agentId ? findMember(r.agentId) || { id: r.agentId } : null;
    var acts = cardActionFlags(r, branchCards[r.id]);
    var canCancel = r.status === "todo" || r.status === "ready" || r.status === "backlog" || r.status === "scheduled" || r.status === "triage";
    var cancelOrDiscard = canCancel ? cardBranchDiscardButton(r, branchCards[r.id], true) || cardCancelButton(r.id, r.status, true, cardRevisionOf(r)) : "";
    body +=
      '<div class="frow"><button type="button" class="frow-main" data-card="' + esc(r.id) + '">' +
      '<span class="face avatar sm">' + (owner ? faceMarkup(owner) : "") + "</span>" +
      '<span class="ftitle">' + esc(r.title || r.id) + "</span>" +
      '<span class="fwho">· ' + esc(r.agentId ? displayNameOf(r.agentId) : "Unassigned") + "</span>" +
      (cardBeat(r, now) ? '<span class="fbeat"><i></i>' + esc(cardBeat(r, now)) + "</span>" : "") +
      '<span class="fgap"></span>' + (r.awaitingApproval ? '<span class="chip">Waiting for approval</span>' : cardPill(r.status)) +
      '<span class="age">' + esc(ageWords(cardAgeSource(r), now)) + "</span></button>" +
      (acts.canStart ? cardStartButton(r.id, r.status, true) : "") +
      cancelOrDiscard + "</div>";
  }
  body += "</div>";
  var toggle = rows.length > 6
    ? '<button type="button" class="quiet flight-toggle" data-toggle-flight="1">' + (state.showAllFlight ? "Show fewer" : "Show all " + rows.length) + "</button>"
    : "";
  return (
    '<section class="rn" aria-label="Right now"><div class="sec-head"><h2>Right now</h2><a class="link" href="#cabinet">See the board</a></div>' +
    body + toggle + "</section>"
  );
}
/** SQUAD's quiet actions: Add a member, Settings and Design a workflow as text buttons (stripFor's
 * targets; Dispatch board stays on BOARD). */
function renderSquadStrip() {
  var strip = stripFor(SNAPSHOT, state.live);
  var labels = { add: "Add a member", squad: "Settings", workflow: "Design a workflow" };
  var coordId = SNAPSHOT.manifest.coordinator.id;
  var html = '<button type="button" class="btn ghost sm" data-chat-member="' + esc(coordId) + '">Chat with ' + esc(displayNameOf(coordId)) + "</button>";
  for (var i = 0; i < strip.length; i++) {
    var item = strip[i];
    if (item.key === "dispatch") continue;
    var attrHtml = item.attr === "goto" ? 'data-goto="' + esc(item.target) + '"' : 'data-move="' + esc(item.target) + '"';
    html += '<button type="button" class="quiet" ' + attrHtml + ">" + esc(labels[item.key] || item.label) + "</button>";
  }
  html += '<button type="button" class="quiet" data-open-studio="1">Style &amp; Avatars</button>';
  return html;
}


export function upCommand() {
  return "openclaw clawsquads up --squad " + SNAPSHOT.squad.id;
}

/** The Template a template member was added from, read from the manifest. */
function memberTemplateRef(id) {
  var manifest = SNAPSHOT.manifest;
  var entry = manifest.coordinator.id === id ? manifest.coordinator : manifestSpecialist(manifest, id);
  return (entry && entry.template) || "";
}

/** Shows the warning and assignment pause for a squad near or at its token limit. */
function squadBudgetMarkup() {
  var b = state.live && state.live.squadBudget;
  if (!b || (!b.warning && !b.paused)) return "";
  var words = b.period === "month" ? "30 days" : b.period === "week" ? "7 days" : "24 hours";
  var head = b.paused ? "Squad budget reached. Agent assignments are paused." : "Squad budget: " + Math.floor((b.used * 100) / b.tokens) + "% used.";
  return '<p class="budget-note ' + (b.paused ? "ko" : "warn") + '" role="status"><b>' + head + "</b> " +
    Number(b.used).toLocaleString("en-US") + " of " + Number(b.tokens).toLocaleString("en-US") + " tokens in the last " + words + ".</p>";
}
/** A member's token budget in words; a spent one says new cards are paused. */
function budgetLine(budget) {
  var text = Number(budget.used).toLocaleString("en-US") + " of " + Number(budget.tokens).toLocaleString("en-US") + " tokens in the last " + (budget.period === "week" ? "7 days" : "24 hours");
  return budget.paused ? "Paused, over budget: " + text : text;
}

export function renderMemberFacts(m) {
  var live = memberLive(m.id);
  var g = live.g;
  var c = live.c;
  var u = live.u;
  var gwCls;
  if (!state.live || !state.live.gateway.ok) {
    gwCls = "dim";
  } else if (g && g.known) {
    gwCls = "ok";
  } else {
    gwCls = "ko";
  }
  var tokensText = u ? esc(fmtTokens(u.tokens30d)) : "—";
  var costText = "—";
  var costCls = "dim";
  if (u) {
    if (u.cost30d == null) {
      costText = "n/a · " + u.missingCostEntries + " missing";
      costCls = "dim";
    } else {
      costText = "$" + u.cost30d.toFixed(2);
      costCls = "";
    }
  }
  var cardsNum = "—";
  var cardsLabel = "Cards";
  var cardsCls = "dim";
  if (c) {
    var total = 0;
    for (var k in c.counts) total += c.counts[k];
    cardsNum = String(total);
    cardsLabel = (total === 1 ? "Card" : "Cards") + (c.stranded ? " · " + c.stranded + " stranded" : "");
    cardsCls = c.stranded ? "warn" : "";
  }
  function word(text) {
    var s = String(text || "");
    return s.charAt(0).toUpperCase() + s.slice(1);
  }
  var rows = "";
  function row(label, value, cls) {
    rows += "<span>" + esc(label) + "</span><span" + (cls ? ' class="' + cls + '"' : "") + ">" + value + "</span>";
  }
  row("Tier", esc(word(m.tier)));
  var selected = selectedMemberModel(m);
  row("Model", esc(selected || "Unknown"));
  if (m.model && selected !== m.model) row("Manifest model", esc(m.model));
  if (m.effort) row("Effort", esc(m.effort));
  if (m.skills && m.skills.length) row("Skills", esc(String(m.skills.length) + " (" + m.skills.join(", ") + ")"));
  row("Source", esc(word(m.source)));
  var origin = m.source === "template" ? memberTemplateRef(m.id) : "";
  if (origin) row("Template", esc(origin));
  if (u && u.budget) row("Budget", esc(budgetLine(u.budget)), u.budget.paused ? "warn" : "");
  row("Workspace", esc(word(m.workspaceState)), m.workspaceState === "present" ? "ok" : "warn");
  row("Cost, 30 days", costText, costCls);

  var lede = [];
  if (m.role || m.tier) lede.push(word(m.role || m.tier));
  if (m.domain) lede.push(m.domain);
  var stats =
    '<p class="mlede">' + esc(lede.join(" · ")) + "</p>" +
    '<div class="mstats">' +
    '<span class="mstat ' + gwCls + '"><b>' + (gwCls === "ok" ? "Ready" : gwCls === "ko" ? "Not started" : "Unknown") + "</b><small>On the gateway</small></span>" +
    '<span class="mstat"><b>' + tokensText + "</b><small>Tokens, 30 days</small></span>" +
    '<span class="mstat' + (cardsCls ? " " + cardsCls : "") + '"><b>' + cardsNum + "</b><small>" + esc(cardsLabel) + "</small></span></div>";

  var currentTask = "";
  if (c && c.current) {
    var st = c.current.status;
    var nowLabel = st === "running" ? "Working on" : st === "review" ? "Waiting for your review" : st === "blocked" ? "Stuck on" : "Up next";
    currentTask =
      '<button type="button" class="mnow' + (st === "running" ? "" : st === "review" || st === "blocked" ? " ask" : " idle") + '" data-card="' + esc(c.current.id) + '"><small>' + nowLabel + (c.current.stranded ? " · stranded" : "") + "</small><span>" + esc(c.current.title) + "</span></button>";
  }
  var lastDone = null;
  var allCards = state.live && state.live.cards && state.live.cards.ok ? state.live.cards.data.list || [] : [];
  for (var lc = 0; lc < allCards.length; lc++) {
    var finished = allCards[lc];
    if (finished.agentId === m.id && finished.status === "done" && (!lastDone || (finished.completedAt || finished.updatedAt) > (lastDone.completedAt || lastDone.updatedAt))) lastDone = finished;
  }
  var lastTask = lastDone
    ? '<button type="button" class="mnow done" data-card="' + esc(lastDone.id) + '"><small>Last finished · ' + esc(agoSaid(lastDone.completedAt || lastDone.updatedAt, Date.now())) + "</small><span>" + esc(lastDone.title || lastDone.id) + "</span></button>"
    : "";

  var drift = "";
  if (!m.provisioned && !isHostMember(m.id)) {
    var cmd = upCommand();
    drift =
      '<p class="warn" style="margin-top:12px;font-size:12px">Declared, not provisioned.</p>' +
      '<div><button type="button" class="btn" data-up-open="1">START SQUAD</button></div>' +
      '<p class="dim" style="margin:10px 0 4px">Or in a terminal:</p>' +
      "<code>" + esc(cmd) + "</code>" +
      '<div><button type="button" class="btn ghost" data-copy="' + esc(cmd) + '">Copy command</button></div>';
  }

  var hostLine = isHostMember(m.id)
    ? '<p class="dim" style="margin:10px 0 4px">Attached host agent · workspace ' + esc(hostWorkspaceFor(m.id) || "unknown") + "</p>"
    : "";

  var personaBlock = m.persona
    ? '<details class="prop-persona"><summary>Persona</summary><pre class="code-box" tabindex="0">' + esc(m.persona) + "</pre></details>"
    : "";

  return (
    stats +
    currentTask +
    lastTask +
    drift +
    '<details class="mmore"><summary>Details</summary><div class="kv">' + rows + "</div>" + hostLine +
    '<div class="row">' +
    (SNAPSHOT.workboard && SNAPSHOT.workboard.adapter && SNAPSHOT.workboard.adapter !== "openclaw"
      ? '<span class="chip lo">' + esc(SNAPSHOT.workboard.adapter === "internal" ? "Internal board" : SNAPSHOT.workboard.adapter) + "</span>"
      : '<button type="button" class="btn ghost sm" data-copy="' + esc(SNAPSHOT.workboard.path) + '">Copy Workboard link</button>') +
    "</div></details>" +
    personaBlock
  );
}

