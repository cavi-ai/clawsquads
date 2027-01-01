import { PANEL_VALUES } from "../../panel-values.js";
import { SNAPSHOT, ago, coordinatorSessionKey, esc, faceMarkup, fmtTokens, sessionKeyLine, state } from "../core/01-squad-query.js";
import { cardApproveButton, cardCancelButton, cardRevisionOf, cardStartButton } from "../forms/02b-preserved-work-task.js";
import { cardRetryButton, displayNameOf } from "../core/03-card-actions.js";
import { degradedNote, findMember } from "../squad/04b-empty-catalog.js";
import { needsYouModel } from "../squad/05-member-status.js";
import { ageWords, cardAgeSource, cardStatusWord } from "../squad/05b-away-recap-markup.js";
import { renderWorkflowsBlock } from "../workflows/08-render-workflow-card.js";
import { clearErrors, errorsMarkup, setErrors } from "../forms/09-field-markup.js";
import { kanbanLabel } from "../forms/09b-restyle-card-markup.js";
import { ledgerStampsFor, renderDashboardDesigner, renderDashboards, renderResultsTable, renderStampCompare, renderStampTimeline, resultsChartsMarkup, resultsFinishedMarkup, resultsHeroMarkup, resultsTotals, stampsWithRuns } from "./10-dash-task-rows.js";
import { postJob, progressMarkup } from "../core/11-read-form.js";
import { poll, render } from "../drawers/12-first-drawer-control.js";
function renderRoiStrip() {
  var ledger = state.live && state.live.ledger && state.live.ledger.ok ? state.live.ledger.data : null;
  var routing = ledger && ledger.summary && ledger.summary.routing ? ledger.summary.routing : null;
  var ephs = (SNAPSHOT.manifest && SNAPSHOT.manifest.ephemerals) || SNAPSHOT.ephemerals || [];
  var members = SNAPSHOT.members || [];
  var scopedCount = 0;
  var scopedTools = 0;
  var unionTools = new Set();
  var peakProfileTools = 0;
  for (var i = 0; i < ephs.length; i++) {
    var allow = ephs[i].tools && ephs[i].tools.allow ? ephs[i].tools.allow : null;
    if (allow && allow.length) {
      var tools = new Set(allow);
      scopedCount++;
      scopedTools += tools.size;
      peakProfileTools = Math.max(peakProfileTools, tools.size);
      for (var tool of tools) unionTools.add(tool);
    } else if (ephs[i].applied && ephs[i].applied.agentId) {
      scopedCount++;
    }
  }
  for (var mi = 0; mi < members.length; mi++) {
    var ml = members[mi].loadout;
    if (ml && ml.mode === "narrow" && ml.count > 0) scopedCount++;
  }
  var unionCount = unionTools.size;
  var estReductionPct = unionCount > 0 && peakProfileTools > 0 && peakProfileTools < unionCount
    ? Math.round((1 - peakProfileTools / unionCount) * 100)
    : 0;
  var tokensPerTool = PANEL_VALUES.TOKENS_PER_TOOL;
  var savedPerTurn = unionCount > peakProfileTools ? (unionCount - peakProfileTools) * tokensPerTool : 0;
  var hasRouting = routing && routing.localRuns > 0;
  var gradeMap = SNAPSHOT.workflowGrades || {};
  var latestGrade = null;
  for (var gk in gradeMap) {
    var cand = gradeMap[gk] && gradeMap[gk].latest;
    if (cand && (!latestGrade || (cand.scoredAt || 0) > (latestGrade.scoredAt || 0))) latestGrade = cand;
  }
  if (!hasRouting && !scopedCount && !latestGrade) return "";
  var items = "";
  if (hasRouting) {
    var rTone = routing.localSharePct >= 50 ? "roi-good" : "roi-neutral";
    items +=
      '<div class="roi-item"><div class="roi-top"><b class="roi-val ' + rTone + '">' + esc(String(routing.localSharePct)) + '%</b></div>' +
      '<span class="dim">local runs (' + routing.localRuns + " local / " + routing.cloudRuns + " cloud)</span></div>";
  }
  if (scopedCount) {
    items +=
      '<div class="roi-item"><div class="roi-top"><b class="roi-val roi-neutral">' + scopedCount + '</b></div>' +
      '<span class="dim">tool-scoped ' + (scopedCount === 1 ? "profile" : "profiles") + (scopedTools ? " · " + scopedTools + " tools isolated" : " keeping prompts lean") + "</span></div>";
  }
  if (estReductionPct > 0) {
    items +=
      '<div class="roi-item"><div class="roi-top"><b class="roi-val roi-good">-' + esc(String(estReductionPct)) + '%</b>' +
      '<span class="roi-badge good">' + esc(String(estReductionPct)) + '% fewer tool schema tokens</span></div>' +
      '<span class="dim">estimated tool tokens per turn, combined allowlists vs. largest ephemeral allowlist (~' + esc(fmtTokens(savedPerTurn)) + "/turn saved: " +
      esc(fmtTokens(unionCount * tokensPerTool)) + " → " + esc(fmtTokens(peakProfileTools * tokensPerTool)) + ")</span></div>";
  }
  var fanout = SNAPSHOT.fanoutEstimate;
  if (fanout && fanout.reductionPct > 0) {
    items +=
      '<div class="roi-item"><div class="roi-top"><b class="roi-val roi-good">-' + esc(fanout.reductionPct) + '%</b>' +
      '<span class="roi-badge good">' + esc(fanout.reductionPct) + '% fewer estimated turn tokens</span></div>' +
      '<span class="dim">Estimated tokens for ' + esc(fanout.fanoutAgents) + ' agents over ' + esc(fanout.turnsPerAgent) + ' turns each (' +
      esc(fmtTokens(fanout.withoutClawSquadsTokens)) + ' with the full tool list · ' + esc(fmtTokens(fanout.withClawSquadsTokens)) + ' with scoped tools)</span></div>';
  }
  if (latestGrade) {
    var gm = latestGrade.metrics || {};
    var fpPct = gm.completed > 0 ? Math.round(((gm.firstPass || 0) / gm.completed) * 100) : null;
    var gTone = latestGrade.overallScore >= 80 ? "roi-good" : latestGrade.overallScore >= 60 ? "roi-warn" : "roi-bad";
    items +=
      '<div class="roi-item"><div class="roi-top"><b class="roi-val ' + gTone + '">' + esc(String(latestGrade.overallScore)) + '/100</b></div>' +
      '<span class="dim">' + esc(latestGrade.workflow) + ' · run ' + esc(latestGrade.runNumber) + ' · ' + esc(latestGrade.auditorModel) +
      (latestGrade.userScore !== undefined ? " · You " + esc(String(latestGrade.userScore)) + "/100" : "") + "</span></div>";
    if (fpPct !== null) {
      var fpTone = fpPct >= 80 ? "roi-good" : fpPct >= 50 ? "roi-warn" : "roi-bad";
      items +=
        '<div class="roi-item"><div class="roi-top"><b class="roi-val ' + fpTone + '">' + esc(String(fpPct)) + '%</b></div>' +
        '<span class="dim">first-pass quality (' + esc(String(gm.firstPass || 0)) + "/" + esc(String(gm.completed)) + " completed)</span></div>";
    }
  }
  return '<section class="panel roi-strip"><h2>Local &amp; tool efficiency</h2><div class="roi-row">' + items + "</div></section>";
}
export function renderResults() {
  var note = degradedNote([[state.live && state.live.ledger, "Ledger"]]);
  var membersHtml = "";
  for (var i = 0; i < SNAPSHOT.members.length; i++) {
    var m = SNAPSHOT.members[i];
    var stamps = stampsWithRuns(ledgerStampsFor(m.id));
    if (stamps.length < 2) continue;
    membersHtml +=
      '<section class="panel"><h2>' + esc(displayNameOf(m.id)) + " · stamp timeline</h2>" +
      renderStampTimeline(stamps) + renderStampCompare(stamps) + "</section>";
  }
  return note + resultsHeroMarkup(resultsTotals()) + (typeof resultsChartsMarkup === "function" ? resultsChartsMarkup() : "") + resultsFinishedMarkup() + renderResultsTable() + renderRoiStrip() + membersHtml;
}
// ---------------------------------------------------------------------------------------------

// BOARD's kanban: Workboard's own status order. An empty column collapses to its header; done shows
// only its newest cards.
var KANBAN_STATUSES = ["triage", "backlog", "todo", "scheduled", "ready", "running", "review", "blocked", "done"];
var KANBAN_DONE_SHOWN = 10;
var KANBAN_ALWAYS_SHOWN = ["todo", "running", "done"];
export var KANBAN_LABELS = { triage: "Triage", backlog: "Backlog", todo: "To do", scheduled: "Scheduled", ready: "Ready", running: "Doing", review: "Review", blocked: "Blocked", done: "Done" };
export var KANBAN_DOTS = { running: "cyan", review: "gold", blocked: "hot", done: "lime" };
/** The board's live cards (newest first, as ?live=1 sends them) sorted into KANBAN_STATUSES columns;
 * a status Workboard adds later lands in its own column at the end rather than disappearing. Pure. */
function kanbanModel(list) {
  var byStatus = {};
  var order = KANBAN_STATUSES.slice();
  for (var i = 0; i < (list || []).length; i++) {
    var st = list[i].status;
    if (!byStatus[st]) byStatus[st] = [];
    byStatus[st].push(list[i]);
    if (order.indexOf(st) === -1) order.push(st);
  }
  var columns = [];
  for (var j = 0; j < order.length; j++) {
    var cards = byStatus[order[j]] || [];
    var shown = order[j] === "done" ? cards.slice(0, KANBAN_DONE_SHOWN) : cards;
    columns.push({ status: order[j], total: cards.length, cards: shown });
  }
  return columns;
}
/** One kanban card: a button opening its detail drawer, with its owner's face, the title and "Owner · age". */
function kanbanCardMarkup(card) {
  var owner = card.agentId ? findMember(card.agentId) || { id: card.agentId } : null;
  var age = ageWords(cardAgeSource(card), Date.now());
  return (
    '<button type="button" class="kcard' + (card.stranded ? " stranded" : "") + '" data-card="' + esc(card.id) + '">' +
    '<span class="kface">' + (owner ? faceMarkup(owner) : "") + "</span>" +
    '<span class="kbody"><span class="ktitle">' + esc(card.title || card.id) + "</span>" +
    '<span class="kmeta">' + esc(card.agentId ? displayNameOf(card.agentId) : "unassigned") + (age ? " · " + esc(age) : "") + (card.stranded ? " · ⚠ not claimed" : "") + "</span></span>" +
    "</button>"
  );
}
/** BOARD's Workboard panel: header with the card count, Give work, and the board path to copy (the
 * sandboxed frame cannot navigate the host to a board), then the columns. */
function renderKanban() {
  var cards = state.live && state.live.cards;
  var adapterId = SNAPSHOT.workboard.adapter;
  var externalBoard = adapterId && adapterId !== "openclaw";
  var adapter = externalBoard && (SNAPSHOT.boardAdapters || []).find(function (item) { return item.id === adapterId; });
  var head =
    '<div class="khead"><h2 title="' + esc(SNAPSHOT.workboard.boardId) + '">Board' + (cards && cards.ok ? ' <span class="dim">' + cards.data.list.length + (cards.data.list.length === 1 ? " card" : " cards") + "</span>" : "") + "</h2>" +
    '<button type="button" class="btn ghost" data-goto="/move=assign">Give work</button>' +
    (externalBoard
      ? '<span class="chip lo">' + esc(adapterId === "internal" ? "Internal board" : adapter?.label || adapterId) + '</span>'
      : '<button type="button" class="quiet" data-copy="' + esc(SNAPSHOT.workboard.path) + '">Copy Workboard link</button>') +
    "</div>";
  if (!cards) return '<section class="panel kanban">' + head + progressMarkup("live-board", "Loading the board", true) + '</section>';
  if (!cards.ok) return '<section class="panel kanban">' + head + '<p class="dim">' + (externalBoard ? "Cards appear here once the board can be reached." : "Cards appear here once the Workboard can be reached.") + '</p></section>';
  if (!cards.data.list.length) return '<section class="panel kanban">' + head + '<p class="dim">No cards on this board yet. Give work to create one.</p></section>';
  var cols = kanbanModel(cards.data.list);
  var html = "";
  for (var i = 0; i < cols.length; i++) {
    var col = cols[i];
    if (!col.total && KANBAN_ALWAYS_SHOWN.indexOf(col.status) === -1) continue;
    var body = "";
    for (var k = 0; k < col.cards.length; k++) body += kanbanCardMarkup(col.cards[k]);
    if (col.total > col.cards.length) body += '<p class="dim">+ ' + (col.total - col.cards.length) + " older</p>";
    html +=
      '<div class="kcol' + (col.total ? "" : " empty") + '"><div class="kcolhead"><i class="kdot ' + (KANBAN_DOTS[col.status] || "dim") + '"></i><span class="kname">' + esc(kanbanLabel(col.status)) + '</span><span class="kcount"> · ' + col.total + "</span></div>" + body + "</div>";
  }
  return '<section class="panel kanban">' + head + '<div class="kcols">' + html + "</div></section>";
}
/** "6 min ago", or "just now" under a minute. */
export function agoSaid(ms, now) {
  if (!ms) return "a while ago";
  var words = ageWords(ms, now);
  return words === "now" ? "just now" : words + " ago";
}
/** The one sentence under a card's title: who has it, where it stands and since when. */
export function cardStory(card, nowMs) {
  var name = card.agentId ? displayNameOf(card.agentId) : "Nobody";
  var st = card.status;
  if (st === "running") return name + " is working on it. Started " + agoSaid(card.startedAt || card.updatedAt, nowMs) + ".";
  if (st === "review") return name + " finished " + agoSaid(card.updatedAt, nowMs) + ". It is waiting for your review.";
  if (st === "done") return "Done " + agoSaid(card.updatedAt, nowMs) + ".";
  if (card.awaitingApproval) return "Waiting for approval in the workflow.";
  if (st === "blocked") return name + "'s run stopped " + agoSaid(card.updatedAt, nowMs) + "." + (card.attempts > 1 ? " Tried " + card.attempts + " times." : "");
  if (st === "todo" || st === "ready" || st === "backlog") return "Waiting to start. Given " + agoSaid(card.createdAt || card.updatedAt, nowMs) + ".";
  return "";
}
/** A card event in plain words; "" for the kinds the History list leaves out. */
export function cardEventWords(e) {
  if (e.kind === "created") return "Given";
  if (e.kind !== "moved" || !e.toStatus) return "";
  var from = e.fromStatus;
  var to = e.toStatus;
  if (from === "running" && to === "blocked") return "Stopped";
  if (from === "blocked" && to === "todo") return "Put back in To do";
  if (from === "running" && to === "review") return "Finished";
  if (from === "review" && to === "done") return "Approved";
  if (to === "running") return "Started";
  return "Moved to " + cardStatusWord(to);
}
export function cardActionFlags(card, branch) {
  var st = card.status;
  var discarding = !!(branch && branch.state === "discarding");
  var queued = st === "todo" || st === "ready" || st === "backlog";
  var canDiscard = !!(branch && !card.awaitingApproval && st !== "running" && st !== "done");
  return {
    discarding: discarding,
    canStart: !card.awaitingApproval && !discarding && queued,
    canRetry: !card.awaitingApproval && !discarding && st === "blocked",
    canReview: !discarding && st === "review",
    canDiscard: canDiscard,
    canCancel: !canDiscard && st !== "done",
  };
}
export function cardBranchDiscardButton(card, branch, small) {
  if (!cardActionFlags(card, branch).canDiscard) return "";
  var busy = !!(state.discardBusy && state.discardBusy[card.id]);
  var rev = cardRevisionOf(card);
  var hasRevision = Number.isSafeInteger(rev);
  var revAttr = hasRevision ? ' data-card-revision="' + rev + '"' : "";
  var label = busy ? "Discarding…" : branch.state === "discarding" ? "Retry discard" : "Discard branch";
  return '<button type="button" class="btn danger' + (small ? " sm" : "") + '" data-review-discard="' + esc(card.id) + '"' + revAttr + (busy || !hasRevision ? " disabled" : "") + ">" + label + "</button>";
}
/** The drawer's one row of buttons for the card's status. */
export function cardDrawerButtons(c) {
  var st = c.status;
  var session = "";
  if (c.sessionKey && window.parent !== window) {
    session = '<button type="button" class="btn ghost" data-card-session="1">Open run session</button>';
  } else if (c.sessionPath) {
    session = '<a class="btn ghost" href="' + esc(c.sessionPath) + '">Open run session</a>';
  }
  var reviews = (state.live && state.live.reviews) || [];
  var branchItem = reviews.find(function (it) { return it && it.cardId === c.id; });
  var acts = cardActionFlags(c, branchItem);
  var rev = cardRevisionOf(c);
  var cancelOrDiscard = cardBranchDiscardButton(c, branchItem, false) || cardCancelButton(c.id, st, false, rev);
  if (st === "review") {
    var reviewActs = acts.canReview ? cardApproveButton(c.id) + '<button type="button" class="btn ghost" data-return-open="' + esc(c.id) + '">Send back</button>' : "";
    return (state.returnFor === c.id ? "" : reviewActs + cancelOrDiscard) + session;
  }
  if (st === "blocked") return (acts.canRetry ? cardRetryButton(c.id, false) : "") + cancelOrDiscard + session;
  if (st === "todo" || st === "ready" || st === "backlog") return (acts.canStart ? cardStartButton(c.id, st) : "") + cancelOrDiscard + session;
  if (st === "scheduled" || st === "triage") return cancelOrDiscard + session;
  if (st === "running") return session + cardCancelButton(c.id, st, false, rev);
  if (st === "done") return session;
  return session;
}
/** The Send back form under a review card: what should change, then the send. */
export function cardReturnMarkup(c, name) {
  var busy = state.returnBusy ? " disabled" : "";
  return (
    '<div class="creturn"><label class="lbl" for="creturn-note">What should ' + esc(name) + " change?</label>" +
    '<textarea id="creturn-note" data-return-note="' + esc(c.id) + '" rows="3" maxlength="' + PANEL_VALUES.REVIEW_NOTE_LIMIT + '"' + busy + ">" + esc(state.returnNote || "") + "</textarea>" +
    '<div class="row" style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="btn" data-return-send="' + esc(c.id) + '"' + busy + ">" + (state.returnBusy ? "Sending…" : "Send back") + "</button>" +
    '<button type="button" class="btn ghost" data-return-cancel="1"' + busy + ">Cancel</button></div>" +
    '<p class="dim">' + esc(name) + " gets your note on the card and starts it again.</p></div>"
  );
}
/** Format card usage into concise human-readable metrics without raw JSON dumps. */
function formatCardUsageSummary(usage) {
  if (usage == null || usage === false || usage === "") return "";
  if (typeof usage === "string") return usage.trim();
  if (typeof usage === "number" || typeof usage === "boolean") return String(usage);
  if (Array.isArray(usage)) {
    var items = [];
    for (var i = 0; i < usage.length; i++) {
      var item = formatCardUsageSummary(usage[i]);
      if (item) items.push(item);
    }
    return items.join(", ");
  }
  if (typeof usage !== "object") return "";
  var out = [];
  var hasTotal = typeof usage.totalTokens === "number" && isFinite(usage.totalTokens);
  var hasIn = typeof usage.inputTokens === "number" && isFinite(usage.inputTokens);
  var hasOut = typeof usage.outputTokens === "number" && isFinite(usage.outputTokens);
  if (hasTotal) {
    var tokStr = usage.totalTokens.toLocaleString("en-US") + " tokens";
    if (hasIn && hasOut) tokStr += " (" + usage.inputTokens.toLocaleString("en-US") + " in / " + usage.outputTokens.toLocaleString("en-US") + " out)";
    out.push(tokStr);
  } else if (hasIn && hasOut) {
    out.push(usage.inputTokens.toLocaleString("en-US") + " in / " + usage.outputTokens.toLocaleString("en-US") + " out tokens");
  } else if (hasIn) {
    out.push(usage.inputTokens.toLocaleString("en-US") + " in tokens");
  } else if (hasOut) {
    out.push(usage.outputTokens.toLocaleString("en-US") + " out tokens");
  }
  if (typeof usage.turns === "number" && isFinite(usage.turns)) {
    out.push(usage.turns + (usage.turns === 1 ? " turn" : " turns"));
  }
  if (typeof usage.toolCalls === "number" && isFinite(usage.toolCalls)) {
    out.push(usage.toolCalls + (usage.toolCalls === 1 ? " tool call" : " tool calls"));
  }
  if (typeof usage.model === "string" && usage.model.trim()) {
    out.push(usage.model.trim());
  }
  var costVal = typeof usage.costUsd === "number" && isFinite(usage.costUsd)
    ? usage.costUsd
    : (typeof usage.cost === "number" && isFinite(usage.cost) ? usage.cost : null);
  if (costVal !== null) {
    var costStr = costVal >= 0.01 || costVal === 0 ? costVal.toFixed(2) : costVal.toFixed(4).replace(/0+$/, "");
    out.push("$" + costStr);
  }
  if (out.length) return out.join(" · ");
  var keys = Object.keys(usage);
  for (var k = 0; k < keys.length; k++) {
    var val = usage[keys[k]];
    if (typeof val === "string" && val.trim()) out.push(keys[k] + ": " + val.trim());
    else if (typeof val === "number" && isFinite(val)) out.push(keys[k] + ": " + String(val));
    else if (typeof val === "boolean") out.push(keys[k] + ": " + String(val));
  }
  return out.join(" · ");
}
/** Evidence textarea prefill for the Teach form: the card's notes, the newest event line (d.card.events is newest-first),
 * and a usage line when the card detail carries one (guarded so it never renders "undefined"). */
function teachEvidenceDraft(c) {
  var parts = [];
  if (c.notes) parts.push(c.notes);
  if (c.events && c.events.length) {
    var e = c.events[0];
    parts.push((e.kind || "event") + (e.fromStatus || e.toStatus ? " " + (e.fromStatus || "?") + " -> " + (e.toStatus || "?") : "") + " · " + ago(e.at));
  }
  var usageSummary = formatCardUsageSummary(c.usage);
  if (usageSummary) parts.push("usage: " + usageSummary);
  return parts.join("\n\n");
}
/** The declared manifest project whose folder matches this card's workspacePath, or null. */
export function teachProjectFor(c) {
  if (!c || !c.workspacePath) return null;
  var projects = (SNAPSHOT && SNAPSHOT.manifest && SNAPSHOT.manifest.projects) || [];
  for (var i = 0; i < projects.length; i++) {
    if (projects[i] && projects[i].path === c.workspacePath) return projects[i];
  }
  return null;
}
/** The "Save as skill" form: a skill picked from those Workshop generated (source "openclaw-workshop", the only kind it can edit), or "New skill…"
 * opening name + description fields (toggled client-side by the [data-teach="skill"] change handler with no render(), so typing keeps focus).
 * The pick and new-skill fields live in state.teach* because poll() rebuilds this <select> on every cycle and would drop a DOM-only choice.
 * Goal/evidence are read from the DOM at submit, like renderWorkForm's task field. */
export function renderTeachForm(c) {
  var resultHtml = state.teachResult ? '<p class="dim">' + esc(state.teachResult) + "</p>" : "";
  var cancelBtn = '<button type="button" class="btn ghost" data-teach-cancel="1"' + (state.teachBusy ? " disabled" : "") + ">Cancel</button>";
  if (state.teachResult) {
    return resultHtml + '<div class="row" style="display:flex;gap:8px;flex-wrap:wrap">' + cancelBtn + "</div>";
  }
  var project = teachProjectFor(c);
  var memberName = c.agentId ? displayNameOf(c.agentId) : "this member";
  var heading = project ? "Save project skill" : "Save reusable skill for " + esc(memberName);
  var sub = project
    ? "Writes a new SKILL.md into " + esc(project.name || project.id) + "/.agents/skills/ from this completed card."
    : "Asks " + esc(memberName) + " to create or update a Skill Workshop skill from what worked on this card.";
  var skillsSource = state.catalog && state.catalog.skills;
  var skillOptions = "";
  if (skillsSource && skillsSource.ok) {
    var list = skillsSource.data.list;
    for (var i = 0; i < list.length; i++) {
      if (list[i].source !== "openclaw-workshop") continue;
      var skillSelected = state.teachSkill === list[i].name ? " selected" : "";
      skillOptions += '<option value="' + esc(list[i].name) + '"' + skillSelected + ">" + esc(list[i].name) + "</option>";
    }
  }
  skillOptions += '<option value="__new__"' + (state.teachSkill === "__new__" ? " selected" : "") + ">New skill…</option>";
  var skillsLoading = !skillsSource || !skillsSource.ok ? '<p class="dim">' + esc(skillsSource ? skillsSource.reason : "loading the gateway's skills…") + "</p>" : "";
  return (
    '<div class="lbl">' + heading + "</div>" +
    '<p class="dim cskill-note">' + sub + "</p>" +
    '<div class="form">' +
    '<div class="field"><span class="lbl">Target skill</span><select data-teach="skill">' + skillOptions + "</select></div>" +
    skillsLoading +
    '<div class="field" data-teach-new' + (state.teachSkill === "__new__" ? "" : " hidden") + '>' +
    '<span class="lbl">Skill name</span><input data-teach="newSkillName" placeholder="lowercase-with-hyphens" value="' + esc(state.teachNewSkillName) + '">' +
    '<span class="lbl">Short description</span><input data-teach="newSkillDescription" placeholder="When the agent should use this skill" value="' + esc(state.teachNewSkillDescription) + '">' +
    "</div>" +
    '<div class="field"><span class="lbl">What to capture</span><input data-teach="goal" value="' + esc(state.teachGoal != null ? state.teachGoal : (c.title || c.id)) + '"></div>' +
    '<div class="field"><span class="lbl">Evidence from this card</span><textarea data-teach="evidence">' + esc(state.teachEvidence != null ? state.teachEvidence : teachEvidenceDraft(c)) + "</textarea></div>" +
    "</div>" +
    errorsMarkup("drawer") +
    resultHtml +
    '<div class="row" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">' +
    '<button type="button" class="btn" data-teach-submit="1"' + (state.teachBusy ? " disabled" : "") + ">" + (state.teachBusy ? "Saving skill…" : "Save skill") + "</button>" +
    cancelBtn +
    "</div>" + progressMarkup("teach", project ? "Writing project skill" : "Saving skill via Skill Workshop", state.teachBusy) +
    (state.teachBusy && c.agentId ? sessionKeyLine(coordinatorSessionKey(c.agentId, "teach")) : "")
  );
}
/** Opens the Teach form for a done card (card-scoped so a stale form never targets the wrong card); the catalog loads through
 * render()→ensureCatalog() (needsCatalog() covers state.teachFor). Resets the pick to "New skill…", the one always-valid choice. */
export function beginTeach(cardId) {
  state.teachFor = cardId;
  state.teachResult = null;
  state.teachSkill = "__new__";
  state.teachNewSkillName = "";
  state.teachNewSkillDescription = "";
  state.teachGoal = null;
  state.teachEvidence = null;
  clearErrors();
  render();
}
export function cancelTeach() {
  state.teachFor = null;
  state.teachResult = null;
  state.teachGoal = null;
  state.teachEvidence = null;
  render();
}
/** Posts workshop-teach and, on ok, shows the skill change in place of the form, then polls so the SKILL CHANGES strip picks up the new row.
 * The skill pick and new-skill fields come from state.teach*, not the DOM, because a poll's render() rebuilds the <select>;
 * goal/evidence are read from the DOM (giveWork()'s shape). */
export async function submitTeach() {
  if (state.teachBusy) return;
  var cardId = state.teachFor;
  var d = state.cardDetail;
  if (!cardId || !d || !d.card || d.card.id !== cardId) return;
  var c = d.card;
  var goalEl = document.querySelector('[data-teach="goal"]');
  var evidenceEl = document.querySelector('[data-teach="evidence"]');
  var skill = state.teachSkill;
  var goal = (goalEl ? goalEl.value : (state.teachGoal != null ? state.teachGoal : (c.title || c.id))).trim();
  var evidence = (evidenceEl ? evidenceEl.value : (state.teachEvidence != null ? state.teachEvidence : teachEvidenceDraft(c))).trim();
  if (!goal || !evidence) {
    setErrors(["Enter what to capture and supporting evidence."], "drawer");
    render();
    return;
  }
  var args = { cardId: cardId, member: c.agentId || "", goal: goal, evidence: evidence };
  if (skill === "__new__") {
    var newSkillName = (state.teachNewSkillName || "").trim();
    var newSkillDescription = (state.teachNewSkillDescription || "").trim();
    if (!newSkillName || !newSkillDescription) {
      setErrors(["New skill needs a name and description"], "drawer");
      render();
      return;
    }
    args.newSkillName = newSkillName;
    args.newSkillDescription = newSkillDescription;
  } else {
    args.skill = skill;
  }
  state.teachBusy = true;
  clearErrors();
  render();
  var body = await postJob("workshop-teach", args, "teach", "drawer");
  state.teachBusy = false;
  if (!body || !body.ok) {
    render();
    return;
  }
  state.teachResult = body.projectSkill
    ? "Project skill written to " + body.projectSkill.path + " (Workshop not used)"
    : "Skill " + body.skill + " updated: " + ((body.changes && body.changes[0] && body.changes[0].summary) || "see Skill changes");
  render();
  void poll();
}

/** One BOARD stat tile: a large number over its label. */
export function statTileMarkup(value, label) {
  return '<div class="btile"><b>' + esc(value) + "</b><small>" + esc(label) + "</small></div>";
}
/** Counts the same cards as the kanban, including unassigned cards, and the actions in the queue. */
function boardStats() {
  var out = { done: 0, running: 0, todo: 0, needsYou: needsYouModel(state.live, {}).length, lastEventAt: 0 };
  var list = state.live && state.live.cards && state.live.cards.ok ? state.live.cards.data.list || [] : [];
  for (var i = 0; i < list.length; i++) {
    var c = list[i];
    if (c.updatedAt > out.lastEventAt) out.lastEventAt = c.updatedAt;
    if (c.status === "done") out.done++;
    else if (c.status === "running") out.running++;
    else if (c.status === "todo" || c.status === "ready" || c.status === "backlog") out.todo++;
  }
  return out;
}
export function renderCabinet() {
  var boardTab = state.boardSubtab || "kanban";
  if (boardTab === "dashboards") {
    return '<div class="cab">' + renderDashboards(renderDashboardDesigner("board-dashboard-prompt"), true) + "</div>";
  }
  var st = boardStats();
  var tiles =
    statTileMarkup(st.done, "Done") + statTileMarkup(st.running, "Running") + statTileMarkup(st.needsYou, "Waiting on you") + statTileMarkup(st.todo, "To do") +
    statTileMarkup(st.lastEventAt ? ageWords(st.lastEventAt, Date.now()) : "—", "Last activity");
  return (
    '<div class="cab"><section class="bstats" aria-label="Board numbers">' + tiles + "</section>" +
    renderKanban() + "</div>"
  );
}
/** The WORKFLOWS view: the workflow picker, card and patterns, or the way to start the first one. */
export function renderWorkflowsView() {
  var block = renderWorkflowsBlock();
  if (block) return '<div class="wfv">' + block + "</div>";
  return '<section class="panel wf-none"><p>No workflow yet. A workflow gives the squad its steps, its hand-offs and the points where you approve.</p><button type="button" class="btn" data-wf-new="1">New workflow</button></section>';
}

