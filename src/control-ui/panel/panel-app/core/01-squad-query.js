import { creatureFace } from "./01b-creature-face.js";
import { clearSentTimers } from "../forms/02b-preserved-work-task.js";
import { resetCatalog } from "../squad/04b-empty-catalog.js";
import { POLL_TIMER, ageWords } from "../squad/05b-away-recap-markup.js";
import { resetWorkflowDraft } from "../workflows/07b-render-workflow-proposal-review.js";
import { staffingChecksModel, teamCheckModel } from "../squad/08b-team-check-model.js";
import { clearErrors, setErrors } from "../forms/09-field-markup.js";
import { newDashboardDesigner } from "../results/10-dash-task-rows.js";
import { applySkin } from "./11b-resume-job.js";
import { cancelDangerConfirm } from "./11c-danger-confirm.js";
import { poll, render } from "../drawers/12-first-drawer-control.js";
import { go } from "./13b-on-browse-click.js";
export var SNAPSHOT = JSON.parse(document.getElementById("snapshot").textContent);
export var PANEL_NAMING_THEMES = JSON.parse(document.getElementById("naming-themes")?.textContent || "[]");
export var VIEWS = ["#fight", "#journey", "#select", "#workflows", "#workshop", "#cabinet", "#results", "#records", "#library", "#create"];

/** "&squad=<id>" for every fetch and POST of a configured page; empty otherwise. */
export function squadQuery() {
  return SNAPSHOT.configured === false ? "" : "&squad=" + encodeURIComponent(SNAPSHOT.squad.id);
}
/** Swap the whole snapshot in place — every consumer holds the SNAPSHOT object, not a copy. */
export function replaceSnapshot(next) {
  for (var k in SNAPSHOT) if (Object.prototype.hasOwnProperty.call(SNAPSHOT, k)) delete SNAPSHOT[k];
  Object.assign(SNAPSHOT, next);
}
export function switcherOptions() {
  var html = "";
  var squads = SNAPSHOT.squads || [];
  for (var i = 0; i < squads.length; i++) {
    var s = squads[i];
    var current = SNAPSHOT.configured !== false && s.id === SNAPSHOT.squad.id;
    html += '<option value="' + esc(s.id) + '"' + (current ? " selected" : "") + (s.problem ? " disabled" : "") + ">" + esc(s.name || s.id) + (s.problem ? " (can't open)" : "") + "</option>";
  }
  html += '<option value="__new__">New squad…</option>';
  return html;
}
/** Fills the marquee's squad select and every view header's copy of it with the same options. */
export function renderSwitcher() {
  var html = switcherOptions();
  var marquee = document.getElementById("squad-switch");
  if (marquee) marquee.innerHTML = html;
  var heads = document.querySelectorAll(".hh-switch");
  for (var i = 0; i < heads.length; i++) heads[i].innerHTML = html;
}
/** What a 401 from a token-gated read means to the operator: the read token expired, so only a reload mints a new one. */
export var SESSION_EXPIRED = "session expired, reload the tab";
// STALE SESSION: a 401 on a token-bearing read reloads the page once, keeping the view hash; a second
// refusal shows STALE_NOTE and stops polling. window.name carries the one-reload marker (the frame has no storage).
var STALE_NOTE = "Sign in to the gateway again to keep using this tab.";
var STALE_MARK = "clawsquads-stale-reload";
function staleIsRead(input, init) {
  var method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
  var url = String(input && input.url ? input.url : input);
  return method === "GET" && url.indexOf("token=") >= 0;
}
function staleGuard(env) {
  var g = { stale: false, reloading: false, wasReload: String(env.getName() || "") === STALE_MARK };
  g.worked = function () {
    if (g.wasReload || g.reloading) {
      g.wasReload = false;
      env.setName("");
    }
  };
  g.on401 = function () {
    if (g.stale || g.reloading) return;
    if (g.wasReload) {
      g.stale = true;
      env.setName("");
      env.onStale();
      return;
    }
    g.reloading = true;
    env.setName(STALE_MARK);
    env.reload();
  };
  return g;
}
/** Wraps win.fetch: a token-bearing GET answering 401 trips the guard and rejects with the note once stale. */
function staleInstallFetch(win, guard) {
  var raw = win.fetch.bind(win);
  win.fetch = function (input, init) {
    return raw(input, init).then(function (r) {
      if (!staleIsRead(input, init)) return r;
      if (r.status === 401) {
        guard.on401();
        throw new Error(guard.stale ? STALE_NOTE : SESSION_EXPIRED);
      }
      if (r.ok) guard.worked();
      return r;
    });
  };
}
function staleShowNote() {
  state.stale = true;
  state.liveError = STALE_NOTE;
  if (typeof POLL_TIMER !== "undefined") clearTimeout(POLL_TIMER);
  var upd = document.getElementById("upd");
  if (upd) upd.textContent = STALE_NOTE;
  if (document.getElementById("stale-note")) return;
  var note = document.createElement("section");
  note.id = "stale-note";
  note.className = "panel stale";
  note.setAttribute("role", "alert");
  note.textContent = STALE_NOTE;
  var wrap = document.querySelector(".wrap");
  if (wrap) wrap.insertBefore(note, wrap.firstChild);
}
var STALE = null;
if (typeof window !== "undefined" && typeof window.fetch === "function") {
  STALE = staleGuard({
    getName: function () { return window.name; },
    setName: function (v) { try { window.name = v; } catch (e) { /* a frame that forbids it just loses the marker */ } },
    reload: function () { location.reload(); },
    onStale: staleShowNote,
  });
  staleInstallFetch(window, STALE);
}
// END STALE SESSION
export async function switchSquad(id) {
  var r;
  try {
    r = await fetch(location.pathname + "?snapshot=1&squad=" + encodeURIComponent(id) + "&token=" + encodeURIComponent(SNAPSHOT.readToken || ""), { credentials: "include" });
    if (r.status === 401) throw new Error(SESSION_EXPIRED);
    if (!r.ok) throw new Error("HTTP " + r.status);
  } catch (e) {
    setErrors(["could not load squad " + id + ": " + String((e && e.message) || e)], "work");
    render();
    return;
  }
  replaceSnapshot(await r.json());
  enterSquad();
}
/** The squad's display title: the team name the server rendered into the marquee (snapshot.team.name),
 * else the manifest id — pure so it is testable; refreshTitle() writes it into the marquee. */
export function squadTitle(snapshot) {
  if (snapshot.team && snapshot.team.name) return snapshot.team.name;
  return snapshot.manifest && snapshot.manifest.id ? snapshot.manifest.id : "No squad";
}
function refreshTitle() {
  var big = document.querySelector(".marquee .big");
  if (big) big.textContent = squadTitle(SNAPSHOT);
}
/** Resets live data and drawer state after SNAPSHOT is swapped for another squad, renames the marquee, lands on SQUAD and polls.
 * Shared by switchSquad and submitCreate. */
export function enterSquad() {
  if (typeof cancelDangerConfirm === "function") cancelDangerConfirm();
  state.dashboardDesigner = newDashboardDesigner();
  state.boardSubtab = "kanban";
  state.workflowsSubtab = "dag";
  state.membersSubtab = "roster";
  state.openshellPresetsDraft = null;
  state.openshellResult = "";
  state.live = null;
  state.staleReads = 0;
  state.cardPatches = Object.create(null);
  state.liveError = null;
  state.needsSkip = Object.create(null);
  clearErrors();
  state.moveResult = null;
  state.syncBoardResult = null;
  state.reconcileResult = null;
  state.up = null;
  state.workMember = "";
  state.library = null;
  state.records = null;
  state.workshop = null;
  state.libraryError = null;
  state.libraryStale = false;
  state.libraryRead = null;
  state.librarySel = null;
  state.libraryNode = null;
  state.libraryDoc = null;
  state.libraryScope = "all";
  state.libraryTag = "";
  state.libSetup = null;
  state.libClip = null;
  state.mcpDraft = null;
  state.mcpPlan = null;
  state.mcpPicked = {};
  state.mcpBusy = false;
  state.mcpBusyLabel = "";
  state.mcpSaveBusy = false;
  state.mcpServers = null;
  state.mcpServersBusy = false;
  state.mcpServersError = "";
  state.mcpPluginGroups = null;
  state.mcpSelectedServers = null;
  state.mcpProbeResults = null;
  resetWorkflowDraft();
  state.workflowSaveBusy = false;
  state.workflowShowAll = false;
  state.jobRef = "";
  state.studioBrief = null;
  state.restyleBusy = false;
  state.restyleVibe = "";
  state.restyleStatus = "";
  state.artStyleBusy = false;
  state.artStyleId = "";
  state.artStyleCustom = "";
  state.artStyleStatus = "";
  state.workflowStart = null;
  state.workflowLobster = null;
  state.workflowLangGraph = null;
  state.workflowEngineCompare = null;
  state.workflowGradeUi = null;
  state.wfDeleteFor = "";
  state.discover = null;
  state.discoverBusy = false;
  state.discoverGen = (state.discoverGen || 0) + 1;
  state.discoverDismissed = [];
  state.discoverUnscanned = [];
  state.scan = null;
  state.scanAskBusy = false;
  state.scanAskGen = (state.scanAskGen || 0) + 1;
  state.scanAskResult = null;
  state.victoryMark = null;
  clearSentTimers();
  state.sentCard = null;
  state.exportResult = null;
  state.skillOpen = null;
  state.skillDetail = null;
  state.libClipOpen = false;
  state.libraryConnectionsOpen = false;
  // The catalog is per-squad; clear it on a switch so the tab does not offer another coordinator's skills.
  // CATALOG_GEN drops a fetch still in flight for the squad switched away from.
  resetCatalog();
  applySkin(SNAPSHOT.skin);
  refreshTitle();
  state.wf = null;
  go("#fight");
  void poll();
}
export var state = {
  showAllScopes: false,
  view: "#fight", boardSubtab: "kanban", workflowsSubtab: "dag", membersSubtab: "roster", node: null, add: null, move: null, live: null, liveError: null, liveRequest: 0, errors: null, errorsAt: "",
  draft: null, dashboardTab: null, moveResult: null,
  dashboardDesigner: newDashboardDesigner(),
  openshellPresetsDraft: null,
  // The ADD wizard's host catalog (?catalog=1), fetched once per page by ensureCatalog();
  // the id CHANGE FACE is open for (that drawer has no member picker; the node it was opened from decides).
  catalog: null, faceFor: null,
  // WORK: workBusy while the assign action runs (the form is disabled); workJustSent empties the task field
  // on the render after a success.
  workBusy: false, workJustSent: false,
  // sentCard: the card GIVE WORK just created ({ id, member, at, started, startError }); sentTimers: its pending follow-up polls;
  // cardStartBusy, cardApproveBusy, cardRetryBusy: card ids whose Start, Approve or Try again is in flight.
  sentCard: null, sentTimers: [], cardStartBusy: {}, cardApproveBusy: {}, cardRetryBusy: {}, reviewBusy: {}, discardBusy: {}, diffView: null, diffNotes: {}, diffDraft: null, diffSendBusy: false, cardPatches: Object.create(null), cardHistoryOpen: false,
  // returnFor: the review card whose Send back note is open; returnNote: what the operator typed; returnBusy: the send is in flight.
  returnFor: "", returnNote: "", returnBusy: false,
  // SQUAD: workMember is the member the command bar sends to ("" = the coordinator); showAllFlight lifts the six-row
  // cap on Right now; showAllFinished the one on Results.
  workMember: "", showAllFlight: false, showAllFinished: false,
  // NEXT STEPS: syncBoardBusy while the upsert-board action runs (disables that row's button),
  // syncBoardResult the one-line message shown under the rows once it resolves.
  syncBoardBusy: false, syncBoardResult: null,
  // TEAM CHECK's SYNC block: reconcileBusy while the reconcile action runs (disables its button),
  // reconcileResult the one-line message — what it created — shown under the button once it resolves.
  reconcileBusy: false, reconcileResult: null,
  healthFixBusy: false,
  // SCAN SKILLS (/add=scan): scan holds the checklist state, created lazily by scanDraft() and never rebuilt from the manifest;
  // scanAskBusy/scanAskResult track the Ask round trip (a proposal only, see renderScanProposal);
  // scanAddBusy guards the confirm/approve POST against a double click.
  scan: null, scanAskBusy: false, scanAskResult: null, scanAddBusy: false,
  // DISCOVER EPHEMERALS: discover holds the fetched EphemeralCandidate[] from ?scan=ephemerals,
  // discoverBusy while the fetch runs, discoverDismissed names dismissed this session (not persisted),
  // discoverUnscanned the members the scan could not reach ({ memberId, reason }).
  discover: null, discoverBusy: false, discoverDismissed: [], discoverUnscanned: [],
  // ADD Existing-agent "Their ephemerals": hostScan is { agent, gen, busy, candidates, unscanned,
  // checked } for the host agent the form currently shows (?scan=ephemerals&agent=), null before one.
  hostScan: null,
  // DESIGN WORKFLOW (/add=workflow): workflowAskBusy while the coordinator's workflow-propose turn runs (tens of seconds);
  // workflowProposal is the editable draft of its reply, mutated in place by the step editor's handlers and posted only on
  // Approve (approveWorkflowProposal). workflowSaveBusy guards that POST. workflowStart is a plain object keyed by
  // workflow id (read through hasOwnProperty) holding { busy, result } for each BOARD "Start workflow" button.
  workflowAskBusy: false, workflowProposal: null, workflowSessionKey: "", workflowSaveBusy: /** @type {false | object} */ (false), workflowStart: null, workflowLobster: null, workflowLangGraph: null,
  // workflowPendingId: the id of the agent-submitted pending proposal (SNAPSHOT.workflowProposals)
  // that state.workflowProposal is the draft of, or null when the draft is the coordinator's reply to
  // "Ask". Approve then tells the server which pending entry the manifest write retires.
  workflowPendingId: null, workflowPendingRevision: null,
  // WORKFLOWS' dropdown: wf is the picked workflow id, mirrored into the hash as &wf=<id> so it survives re-renders and reloads
  // (null = the first workflow). projectRows/projectUid: the squad drawer's Projects editor rows (null = the manifest's own);
  // each row's inputs carry a stable uid in their data-f key, so removing one never shifts another row's draft.
  wf: null, projectRows: null, projectUid: 0,
  // VICTORY: the mark from the last poll with an ok cards read, null until the first; poll() seeds it without firing,
  // so a reload never fires. victoryTimer is the pending #victory removal.
  victoryMark: null, victoryTimer: null,
  // JOURNEY: journey is the last build (diffed against the next poll's, per journeySquad); journeyScroll is
  // each strip's scrollLeft by world id; journeyHeroPos each hero's last drawn spot, so a move walks there;
  // journeySeenBlocked the blocked nodes already shown (a new one shakes once); journeyReturn the node to
  // refocus when the card drawer it opened closes.
  // needsSkip the queue items parked behind the others; away the absence the recap covers; hiddenAt when the tab
  // last left view; trophySeen the trophies the shelf has shown; replaySince a replay the Journey starts once shown.
  needsSkip: Object.create(null), away: null, hiddenAt: 0, trophySeen: null, replaySince: 0,
  journey: null, journeySquad: "", journeyScroll: {}, journeyHeroPos: {}, journeySeenBlocked: {}, journeyReturn: null, journeyPending: [], stale: false, sessionExpired: false,
  // TEACH (drawer, a done card): teachFor is the card the form is open for; teachBusy guards the workshop-teach POST;
  // teachResult is the success line. teachSkill/teachNewSkillName/teachNewSkillDescription live in state because every
  // poll re-render rebuilds the <select> and would drop a DOM-only choice. teachSkill defaults to "__new__":
  // Workshop only edits a skill it generated.
  teachFor: null, teachBusy: false, teachResult: null,
  teachSkill: "__new__", teachNewSkillName: "", teachNewSkillDescription: "", teachGoal: null, teachEvidence: null,
  libraryNode: null,
  // SKILL CHANGES (SQUAD/WORKSHOP view): skillOpen is the open row's "member/skill" key and
  // skillDetail holds the read-only change log from OpenClaw Skill Workshop.
  skillOpen: null, skillDetail: null,
  // WELCOME / START / PROPOSALS: welcome is the starter form's draft ({ id, name }), welcomeMode "custom" shows the
  // CREATE form instead; up is the start step ({ phase, plan, ack, ... }, null when closed); stock and proposals
  // are kept from the last catalog read (a navigation drops the catalog, not these); proposalOpen shows the
  // proposal cards on SQUAD.
  welcome: null, welcomeMode: "", askAgent: "", askGrantBusy: false, up: null, stock: null, proposals: null, proposalsLoaded: false, proposalOpen: false,
  catalogSquadId: "", cachedModels: null, propEdit: null, hostTheme: null, skinImport: null,
};

/** Maps secondary routes onto their parent primary nav href for active-tab highlighting. */
export function primaryNavView(view) {
  if (view === "#workshop") return "#workflows";
  if (view === "#records") return "#results";
  if (view === "#journey") return "#cabinet";
  if (view === "#create") return "#create";
  return view;
}
/** Counts shared services (inbound sharedMembers + outbound sharedWith home members). */
export function sharedServicesCount() {
  var manifest = SNAPSHOT && SNAPSHOT.manifest;
  if (!manifest) return 0;
  var inbound = Array.isArray(manifest.sharedMembers) ? manifest.sharedMembers.length : 0;
  var outbound = 0;
  var home = [manifest.coordinator].concat(manifest.specialists || []);
  for (var i = 0; i < home.length; i++) {
    if (home[i] && Array.isArray(home[i].sharedWith) && home[i].sharedWith.length > 0) outbound++;
  }
  return inbound + outbound;
}
/** Badge counts for Tier-2 sub-tab pills. */
function tier2BadgeCount(group, id) {
  if (!SNAPSHOT || SNAPSHOT.configured === false) return { count: 0, tone: "" };
  if (group === "workflows" && id === "swarm") {
    var swarmRuns = state.swarm && state.swarm.squad === SNAPSHOT.squad.id && state.swarm.data && Array.isArray(state.swarm.data.runs)
      ? state.swarm.data.runs.length
      : 0;
    return { count: swarmRuns, tone: swarmRuns > 0 ? "accent" : "" };
  }
  if (group === "workflows" && id === "workshop") {
    var ws = state.workshop && state.workshop.squad === SNAPSHOT.squad.id && !state.workshop.error &&
      (!state.workshop.loading || state.workshop.html)
      ? state.workshop
      : null;
    var wsCount = ws
      ? (String(ws.html || "").match(/<section class="panel ws-item" data-ws-item="/g) || []).length
      : (SNAPSHOT.workflowProposals || []).length;
    return { count: wsCount, tone: wsCount > 0 ? "warn" : "" };
  }
  if (group === "members" && id === "shared") {
    var sharedN = sharedServicesCount();
    return { count: sharedN, tone: sharedN > 0 ? "shared" : "" };
  }
  if (group === "members" && id === "staffing") {
    var doc = typeof teamCheckModel === "function" ? teamCheckModel(SNAPSHOT.doctor) : { errors: [], warns: [] };
    var warns = 0;
    for (var wi = 0; wi < doc.warns.length; wi++) {
      var code = doc.warns[wi].code;
      if (code !== "board-sync" && code !== "memory-sync") warns++;
    }
    var staffingN = typeof staffingChecksModel === "function" ? staffingChecksModel(SNAPSHOT, state.live && state.live.idleMembers).length : 0;
    var total = doc.errors.length + warns + staffingN;
    return { count: total, tone: doc.errors.length > 0 ? "accent" : total > 0 ? "warn" : "" };
  }
  return { count: 0, tone: "" };
}
export function focusActiveSubtab() {
  var tab = document.querySelector('.view:not([hidden]) .sub-pill[aria-selected="true"]');
  if (tab) tab.focus({ preventScroll: true });
}
export function activateSubtab(key) {
  var parts = key.split(":");
  var group = parts[0];
  var tab = parts[1];
  var view;
  if (group === "workflows") {
    view = tab === "workshop" ? "#workshop" : "#workflows";
    if (view === "#workflows") state.workflowsSubtab = tab;
  } else if (group === "results") {
    view = tab === "records" ? "#records" : "#results";
  } else if (group === "board") {
    view = tab === "journey" ? "#journey" : "#cabinet";
    if (view === "#cabinet") state.boardSubtab = tab;
  } else if (group === "members") {
    view = "#select";
    state.membersSubtab = tab;
  }
  if (!view) return;
  if (view === state.view) render();
  else go(view);
  focusActiveSubtab();
}
/** Builds the Tier-2 sub-tab bar HTML for workflows, results, board, or members. */
export function renderTier2Bar(group) {
  var labelMap = { workflows: "Workflows", results: "Results", board: "Board", members: "Members" };
  var defs = {
    workflows: [
      { id: "dag", label: "Workflow DAG", active: state.view === "#workflows" && (state.workflowsSubtab || "dag") !== "swarm" },
      { id: "swarm", label: "Swarm Runs", active: state.view === "#workflows" && state.workflowsSubtab === "swarm" },
      { id: "workshop", label: "Workshop", active: state.view === "#workshop" },
    ],
    results: [
      { id: "overview", label: "Overview", active: state.view === "#results" },
      { id: "records", label: "Run Records", active: state.view === "#records" },
    ],
    board: [
      { id: "kanban", label: "Kanban", active: state.view === "#cabinet" && (state.boardSubtab || "kanban") !== "dashboards" },
      { id: "dashboards", label: "Dashboards", active: state.view === "#cabinet" && state.boardSubtab === "dashboards" },
      { id: "journey", label: "Journey", active: state.view === "#journey" },
    ],
    members: [
      { id: "roster", label: "Roster", active: (state.membersSubtab || "roster") === "roster" },
      { id: "shared", label: "Shared Services", active: state.membersSubtab === "shared" },
      { id: "staffing", label: "Staffing & Health", active: state.membersSubtab === "staffing" },
    ],
  }[group];
  if (!defs) return "";
  var pills = "";
  for (var i = 0; i < defs.length; i++) {
    var d = defs[i];
    var badge = tier2BadgeCount(group, d.id);
    var badgeHtml = badge.count > 0
      ? '<span class="sub-count' + (badge.tone ? " " + badge.tone : "") + '">' + badge.count + "</span>"
      : "";
    pills +=
      '<button type="button" role="tab" aria-selected="' + (d.active ? "true" : "false") + '" class="sub-pill' + (d.active ? " on" : "") + '" data-subtab="' + esc(group + ":" + d.id) + '" tabindex="' + (d.active ? "0" : "-1") + '">' +
      esc(d.label) + badgeHtml + "</button>";
  }
  var ownedCount = SNAPSHOT && Array.isArray(SNAPSHOT.members) ? SNAPSHOT.members.length : 0;
  var inboundCount = SNAPSHOT && SNAPSHOT.manifest && Array.isArray(SNAPSHOT.manifest.sharedMembers) ? SNAPSHOT.manifest.sharedMembers.length : 0;
  var metaParts = [];
  if (SNAPSHOT && SNAPSHOT.configured !== false) {
    metaParts.push(squadTitle(SNAPSHOT));
    metaParts.push(ownedCount + " owned");
    if (inboundCount > 0) metaParts.push(inboundCount + " shared");
  }
  var metaHtml = metaParts.length ? '<span class="tier2-meta">' + esc(metaParts.join(" · ")) + "</span>" : "";
  return '<div class="tier2-bar"><div class="pill-subtabs" role="tablist" aria-label="' + esc(labelMap[group] || group) + ' sections">' + pills + "</div>" + metaHtml + "</div>";
}

export function esc(v) {
  return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
  });
}
/** An age in the home view's words ("now", "6 min", "2 h", "3 d"); "—" without a time. */
export function ago(ms) {
  if (!ms) return "—";
  return ageWords(ms, Date.now());
}
/** The MEMBERS footer's freshness: "Updated now" or "Updated 6 min ago". */
export function updatedFooter(at) {
  var words = at ? ageWords(at, Date.now()) : "";
  return !words ? "Updated —" : words === "now" ? "Updated now" : "Updated " + words + " ago";
}
/** The top bar's freshness line in sentence case: "Updated 18 s ago". */
export function updatedLine(at) {
  if (!at) return "Updated —";
  var s = Math.max(0, Math.round((Date.now() - at) / 1000));
  var span = s < 60 ? s + " s" : s < 3600 ? Math.round(s / 60) + " min" : s < 86400 ? Math.round(s / 3600) + " h" : Math.round(s / 86400) + " d";
  return "Updated " + span + " ago";
}
export function fmtTokens(n) {
  return n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? Math.round(n / 1e3) + "K" : String(n || 0);
}

/** The host session a coordinator turn runs in; the same key session-key.ts's scopedSquadSessionKey builds. */
export function coordinatorSessionKey(agentId, purpose) {
  return "agent:" + agentId + ":clawsquads:" + SNAPSHOT.manifest.id + ":" + purpose;
}
/** Read-only line naming the host session a coordinator turn is running in or ran in. */
export function sessionKeyLine(key) {
  return key ? '<p class="dim" style="margin:6px 0 0">Session: <code data-session-key="1">' + esc(key) + "</code></p>" : "";
}

/** Shared face markup for member cards, tiles, JOURNEY heroes, pickers and the drawer header: an
 * emoji (text) beats an avatar placeholder beats a generated creature seeded by the member's id
 * (never a letter). entity carries whichever of these it has — identity.emoji, hasAvatar + id. */
export function faceMarkup(entity) {
  if (entity.identity && entity.identity.emoji) return esc(entity.identity.emoji);
  if (entity.hasAvatar) return '<img data-avatar="' + esc(entity.id) + '" alt="">';
  return creatureFace(entity.id || entity.displayName || entity.initial || "member");
}

/** The 7x7 mirrored creature for an id as [{ x, y, c }] cells: columns 0-3 come from the bits of a
 * 32-bit hash of the id (column 3 is the centre), rows 1-5 are the body, two eyes sit at row 2
 * columns 2 and 4 in a second colour, and the centre columns fill in until at least 12 cells show. */
export function creatureCells(id) {
  var palette = ["#ffc857", "#ff8a3d", "#ff5d8f", "#7bd88f", "#5ad1c8", "#b69cff", "#7fb4ff"];
  var text = String(id == null ? "" : id);
  var h = 2166136261;
  for (var i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  h = h >>> 0;
  var bodyIdx = (h >>> 20) % 7;
  var eyeIdx = (bodyIdx + 1 + ((h >>> 24) % 6)) % 7;
  var grid = [];
  for (var y = 0; y < 7; y++) grid.push([0, 0, 0, 0, 0, 0, 0]);
  for (var r = 1; r <= 5; r++) {
    for (var c = 0; c <= 3; c++) {
      if ((h >>> ((r - 1) * 4 + c)) & 1) {
        grid[r][c] = 1;
        grid[r][6 - c] = 1;
      }
    }
  }
  grid[2][2] = 2;
  grid[2][4] = 2;
  var order = [3, 2, 1, 0];
  for (var k = 0; k < order.length; k++) {
    var filled = 0;
    for (var fy = 0; fy < 7; fy++) for (var fx = 0; fx < 7; fx++) if (grid[fy][fx]) filled++;
    if (filled >= 12) break;
    for (var rr = 1; rr <= 5; rr++) {
      if (!grid[rr][order[k]]) grid[rr][order[k]] = 1;
      if (!grid[rr][6 - order[k]]) grid[rr][6 - order[k]] = 1;
    }
  }
  var cells = [];
  for (var cy = 0; cy < 7; cy++) {
    for (var cx = 0; cx < 7; cx++) {
      if (grid[cy][cx]) cells.push({ x: cx, y: cy, c: grid[cy][cx] === 2 ? palette[eyeIdx] : palette[bodyIdx] });
    }
  }
  return cells;
}

