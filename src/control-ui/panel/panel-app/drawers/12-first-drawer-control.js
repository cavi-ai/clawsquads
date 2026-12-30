import { workflowLayoutGraph } from "../../../../tab-rules/graph-layout.js";
import { diffJourney } from "../../../../tab-rules/journey.js";
import { computeWaves } from "../../../../tab-rules/workflow-waves.js";
import { SESSION_EXPIRED, SNAPSHOT, VIEWS, focusActiveSubtab, primaryNavView, renderSwitcher, renderTier2Bar, sharedServicesCount, squadQuery, squadTitle, state, updatedLine } from "../core/01-squad-query.js";
import { SKIN_CUSTOMIZE_SENTINEL } from "../core/01b-creature-face.js";
import { applyCardPatches, preservedWorkTask } from "../forms/02b-preserved-work-task.js";
import { displayNameOf, journeyFromLive, newestDoneCardDetail, victory, victoryFired, victoryMark, victoryMode } from "../journey/03-card-retry-button.js";
import { journeyBeforeRender, journeyReplayStart, renderJourney } from "../journey/03a-journey-who-card.js";
import { journeyCutClear, journeyCutTakes } from "../journey/03c-journey-theater.js";
import { journeyAfterRender, journeyBanner } from "../journey/04-journey-after-render.js";
import { degradedNote, ensureCatalog, keepLastGood, parseHash, renderSharedServicesView, viewHead } from "../squad/04b-empty-catalog.js";
import { batonSettle, campSettle, commandSync, needsBadgeSync } from "../squad/05-member-status.js";
import { liveIsStale, pulseSync, renderSquad, syncLibraryLivePoll, trophySettle } from "../squad/05b-away-recap-markup.js";
import { reviewDraftCaret, reviewDraftRestore } from "../squad/05d-review-diff.js";
import { drawerHostAgent, ensureFullDoctor, ensureHostScan } from "../squad/06-render-ephemeral-facts.js";
import { fetchDiscoverEphemerals } from "../workflows/07-render-scan-skills.js";
import { reconcileWorkflowResults, workflowCardIdMap, workflowCardStatusMap, workflowGraphSvg } from "../workflows/07c-workflow-width-for-chars.js";
import { fetchMcpServers } from "../workflows/07d-mcp-profiler.js";
import { workflowPickedIndex } from "../workflows/08-render-workflow-card.js";
import { renderStaffingHealthView } from "../squad/08c-health-fixes.js";
import { errorsMarkup } from "../forms/09-field-markup.js";
import { renderDrawer, renderSelect } from "../forms/09b-restyle-card-markup.js";
import { renderCabinet, renderResults, renderWorkflowsView } from "../results/10a-render-roi-strip.js";
import { refreshOpenCard } from "./10b-card-drawer.js";
import { applyDraft, readForm } from "../core/11-read-form.js";
import { DRAWER_FOCUS_ATTRS, loadAvatars } from "../core/11b-resume-job.js";
import { createViewMarkup } from "./12a-welcome-view.js";
import { planRevealSettle, renderProposalChip } from "./12b-create-starter.js";
import { syncRunsIn, syncSkinEditor } from "../core/13b-on-browse-click.js";
import { recordsViewMarkup } from "../views/15-records.js";
import { renderWorkshopInto } from "../views/16-workshop.js";
import { restoreSkillBlock, skillBlockKept } from "../views/18-skill-changes.js";
import { mountSwarmOverview, refreshSwarmOnPoll } from "../views/19-swarm-overview.js";
import { libraryAfterRender, renderLibraryInto } from "../../../library/library-app/reader-and-render.js";
import { inferenceAfterRender } from "../../../inference/inference-app/inference.js";
/** The key naming which drawer control el is, or null when it carries none of the attributes.
 * Pure: el only needs getAttribute (and value/type for a checkbox or radio). */
/** Where keyboard focus lands in a drawer: its first enabled tile, else its first field, else its
 * Cancel, else its first enabled control of any kind (SCAN SKILLS, a proposal review). */
function firstDrawerControl() {
  return (
    document.querySelector("#drawer [data-first]:not([disabled])") ||
    document.querySelector("#drawer button.tile:not([disabled])") ||
    document.querySelector("#drawer [data-f]:not([disabled])") ||
    document.querySelector("#drawer [data-voice-field]:not([disabled])") ||
    document.querySelector("#drawer button[data-close]") ||
    document.querySelector("#drawer button:not([disabled]), #drawer input:not([disabled]), #drawer select:not([disabled]), #drawer textarea:not([disabled])")
  );
}
/** Puts focus back on the drawer control it was on before a same-drawer rebuild. A control that is now
 * disabled (an Ask button while its request runs) cannot hold focus, so that case falls through to the
 * drawer's first usable control like a control that is gone: focus on the page body would stop the
 * drawer's own Escape and Enter keys. */
function restoreDrawerFocus(focusKey, focusCaret) {
  var again = focusKey ? document.querySelector(drawerFocusSelector(focusKey)) : null;
  var restored = false;
  if (again && typeof again.focus === "function") {
    again.focus({ preventScroll: true });
    restored = document.activeElement === again;
    if (restored && focusCaret && typeof again.setSelectionRange === "function") {
      try { again.setSelectionRange(focusCaret[0], focusCaret[1]); } catch (e) { /* a select or number input has no caret */ }
    }
  }
  if (!restored) {
    var fallback = firstDrawerControl();
    if (fallback && typeof fallback.focus === "function") fallback.focus({ preventScroll: true });
  }
}
/** The positions of the drawer's <details> blocks that are open now (read before the drawer is rebuilt). */
function drawerOpenDetails() {
  var all = document.querySelectorAll("#drawer details");
  var open = [];
  for (var i = 0; i < all.length; i++) if (all[i].open) open.push(i);
  return open;
}
/** Opens the same positions again in the rebuilt drawer of the same target. */
function reopenDrawerDetails(open) {
  if (!open.length) return;
  var all = document.querySelectorAll("#drawer details");
  for (var i = 0; i < open.length; i++) if (all[open[i]]) all[open[i]].open = true;
}
function drawerFocusKey(el) {
  if (!el || typeof el.getAttribute !== "function") return null;
  for (var i = 0; i < DRAWER_FOCUS_ATTRS.length; i++) {
    var v = el.getAttribute(DRAWER_FOCUS_ATTRS[i]);
    if (v === null || v === undefined) continue;
    var key = DRAWER_FOCUS_ATTRS[i] + "=" + v;
    if ((el.type === "checkbox" || el.type === "radio") && typeof el.value === "string") key += "&value=" + el.value;
    return key;
  }
  return null;
}
/** The selector that finds the control drawerFocusKey() named, after the drawer was rebuilt. */
function drawerFocusSelector(key) {
  if (!key) return null;
  var parts = key.split("&value=");
  var eq = parts[0].indexOf("=");
  var attr = parts[0].slice(0, eq);
  var value = parts[0].slice(eq + 1);
  var sel = '#drawer [' + attr + '="' + value.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"]';
  if (parts.length > 1) sel += '[value="' + parts[1].replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"]';
  return sel;
}

/** The open state of every view-level details (Team check, a degraded note's Details, the library's)
 * survives the innerHTML rebuild each poll does. */
function detailsKey(el) {
  var v = el.closest(".view");
  return (v ? v.id : "") + ":" + el.getAttribute("data-keep");
}
function keptDetailsOpen() {
  var out = [];
  var els = document.querySelectorAll(".view:not([hidden]) details[data-keep]");
  for (var i = 0; i < els.length; i++) if (els[i].open) out.push(detailsKey(els[i]));
  return out;
}
function restoreDetailsOpen(keys, root) {
  var els = (root || document).querySelectorAll(".view:not([hidden]) details[data-keep]");
  for (var i = 0; i < els.length; i++) if (keys.indexOf(detailsKey(els[i])) !== -1) els[i].open = true;
}
// Keep the operator on the same member or setup field through a live refresh. A link to
// the same member can occur twice, so resolve matrix controls within the matrix.
function refreshRosterView(view, html, keptOpen) {
  var active = document.activeElement;
  var focused = !view.hidden && active && view.contains(active);
  var selector = "";
  var healthScope = "";
  if (focused) {
    var group = active.closest("[data-health-code]");
    if (group) healthScope = '[data-health-code="' + escCss(group.dataset.healthCode) + '"]';
    var scope = healthScope ? healthScope + " " : active.closest(".member-matrix") ? ".member-matrix " : "";
    if (active.matches(".member-matrix")) selector = ".member-matrix";
    else if (active.matches("summary") && active.parentElement.hasAttribute("data-keep")) {
      selector = 'details[data-keep="' + CSS.escape(active.parentElement.dataset.keep) + '"] > summary';
    } else {
      var attr = ["data-f", "data-w", "data-member-name", "data-role-model", "data-card", "data-goto", "data-move", "data-gguf-family", "data-gguf-search", "data-create", "data-subtab", "data-wf-edit", "data-health-fix", "data-health-remove-eph", "data-health-suggest-models", "href"]
        .find(function (name) { return active.hasAttribute(name); });
      if (attr) {
        selector = scope + active.localName + "[" + attr + '="' + CSS.escape(active.getAttribute(attr)) + '"]';
        if (active.type === "radio" || active.type === "checkbox") selector += '[value="' + CSS.escape(active.value) + '"]';
      }
    }
  }
  var caret = selector && typeof active.selectionStart === "number" ? [active.selectionStart, active.selectionEnd] : null;
  var matrix = view.querySelector(".member-matrix");
  var scrollLeft = matrix && matrix.scrollLeft;
  var scrollTop = matrix && matrix.scrollTop;
  view.innerHTML = html;
  matrix = view.querySelector(".member-matrix");
  if (matrix) {
    if (keptOpen) restoreDetailsOpen(keptOpen, matrix);
    if (scrollLeft) matrix.scrollLeft = scrollLeft;
    if (scrollTop) matrix.scrollTop = scrollTop;
  }
  if (!selector) return;
  var next = view.querySelector(selector);
  if (healthScope && (!next || next.disabled)) {
    next = view.querySelector(healthScope + ' button:not([disabled])') ||
      view.querySelector('.sub-pill[data-subtab="members:staffing"]');
  }
  if (!next || next.disabled) return;
  var details = next.closest("details");
  if (details && !next.matches("summary")) details.open = true;
  next.focus({ preventScroll: true });
  if (caret && typeof next.selectionStart === "number") next.setSelectionRange(caret[0], caret[1]);
}
function renderWorkflowsInto(view) {
  var previous = view.querySelector("[data-grade-rate-form]");
  var focused = document.activeElement;
  var tier2 = typeof renderTier2Bar === "function" ? renderTier2Bar("workflows") : "";
  var wfTab = (state && state.workflowsSubtab) || "dag";
  if (wfTab === "swarm") {
    view.workflowMarkup = null;
    if (view.graphObserver) view.graphObserver.disconnect();
    setViewHtmlIfChanged(view, viewHead("Workflows", "Live swarm runs, outcome threads, worker roster, and screenshots.") + tier2 +
      '<section id="swarm-overview-root" class="panel sw-panel" aria-label="Swarm overview"></section>');
    return;
  }
  var markup = viewHead("Workflows", "The steps the squad runs, who does each one, and where you approve.") + tier2 + renderWorkflowsView();
  // Leave the measured SVG, its observer, focus and open menus in place across identical reads.
  if (view.workflowMarkup === markup && view.firstElementChild) return;
  view.workflowMarkup = markup;
  delete VIEW_HTML[view.id];
  view.innerHTML = markup;
  if (view.graphObserver) view.graphObserver.disconnect();
  var graph = view.querySelector(".wf-graph");
  if (graph && typeof ResizeObserver === "function") {
    var workflows = SNAPSHOT.manifest.workflows;
    var workflow = workflows[workflowPickedIndex(workflows)];
    var waves = computeWaves(workflow.steps);
    var lastWidth = 0;
    view.graphObserver = new ResizeObserver(function () {
      if (!graph.clientWidth || lastWidth === graph.clientWidth) return;
      lastWidth = graph.clientWidth;
      var svg = graph.firstElementChild;
      var layout = workflowLayoutGraph(workflow, waves, displayNameOf, lastWidth);
      var active = Array.prototype.indexOf.call(svg.querySelectorAll(".node"), document.activeElement);
      svg.setAttribute("viewBox", "0 0 " + layout.width + " " + layout.height);
      svg.setAttribute("width", layout.width);
      svg.setAttribute("height", layout.height);
      svg.setAttribute("aria-label", layout.vertical ? "Steps, top to bottom" : "Steps, left to right");
      svg.innerHTML = workflowGraphSvg(layout, workflowCardStatusMap(workflow), workflow, workflowCardIdMap(workflow));
      if (typeof loadAvatars === "function") loadAvatars(svg);
      if (active >= 0) svg.querySelectorAll(".node")[active].focus({ preventScroll: true });
    });
    view.graphObserver.observe(graph);
  }
  var current = view.querySelector("[data-grade-rate-form]");
  if (!previous || !current || previous.getAttribute("data-grade-rate-form") !== current.getAttribute("data-grade-rate-form")) return;
  for (var field of ["[data-grade-score]", "[data-grade-comment]"]) {
    var before = previous.querySelector(field);
    var after = current.querySelector(field);
    if (before.defaultValue === after.defaultValue) after.value = before.value;
    if (before === focused) {
      after.focus();
      if (before.selectionStart !== null) after.setSelectionRange(before.selectionStart, before.selectionEnd);
    }
  }
}
/** Names the open drawer, or "" when none is open (a first load with an empty hash opens nothing). */
function drawerKeyOf(s) {
  if (!(s.node || s.add || s.move || s.cardView)) return "";
  return (s.node || "") + "|" + (s.add || "") + "|" + (s.move || "") + "|" + (s.cardView || "");
}
var VIEW_FOCUS_ATTRS = ["data-dashboard-prompt", "data-dashboard-tab", "data-work", "data-pf", "data-f", "data-w", "data-card", "data-card-start", "data-card-approve", "data-card-retry", "data-goto", "data-move", "data-subtab", "data-open-staffing", "data-up-open", "data-up-start", "data-up-close", "data-copy", "data-show-all", "href"];
function escCss(val) {
  return typeof CSS !== "undefined" && CSS.escape ? CSS.escape(val) : String(val).replace(/["\\]/g, "\\$&");
}
function captureViewFocus(el) {
  if (!el) return null;
  var saved = { scrollTop: el.scrollTop || 0, selector: "", caret: null, kScrollLeft: 0, kScrollTop: 0 };
  var kcols = el.querySelector && el.querySelector(".kcols");
  if (kcols) { saved.kScrollLeft = kcols.scrollLeft || 0; saved.kScrollTop = kcols.scrollTop || 0; }
  var active = typeof document !== "undefined" ? document.activeElement : null;
  if (!active || !el.contains || !el.contains(active)) return saved;
  if (active.matches && active.matches("summary") && active.parentElement && active.parentElement.hasAttribute("data-keep")) {
    saved.selector = 'details[data-keep="' + escCss(active.parentElement.getAttribute("data-keep")) + '"] > summary';
    return saved;
  }
  for (var i = 0; i < VIEW_FOCUS_ATTRS.length; i++) {
    var attr = VIEW_FOCUS_ATTRS[i];
    if (!active.hasAttribute || !active.hasAttribute(attr)) continue;
    saved.selector = (active.localName || "*") + "[" + attr + '="' + escCss(active.getAttribute(attr)) + '"]';
    if (typeof active.selectionStart === "number") saved.caret = [active.selectionStart, active.selectionEnd];
    break;
  }
  return saved;
}
function restoreViewFocus(el, saved) {
  if (!el || !saved) return;
  if (saved.scrollTop) el.scrollTop = saved.scrollTop;
  var kcols = el.querySelector && el.querySelector(".kcols");
  if (kcols) {
    if (saved.kScrollLeft) kcols.scrollLeft = saved.kScrollLeft;
    if (saved.kScrollTop) kcols.scrollTop = saved.kScrollTop;
  }
  if (!saved.selector) return;
  var next = el.querySelector && el.querySelector(saved.selector);
  if (!next || next.disabled) return;
  var details = next.closest && next.closest("details");
  if (details && !(next.matches && next.matches("summary"))) details.open = true;
  if (typeof next.focus === "function") next.focus({ preventScroll: true });
  if (saved.caret && typeof next.setSelectionRange === "function") {
    try { next.setSelectionRange(saved.caret[0], saved.caret[1]); } catch (e) { /* no caret on this input type */ }
  }
}
function refreshSquadView() {
  var view = document.getElementById("view-fight");
  var saved = captureViewFocus(view);
  var active = document.activeElement;
  var workEl = document.querySelector('[data-work="task"]');
  var workFocused = active === workEl;
  var workTask = preservedWorkTask(workEl ? workEl.value : "", state.workJustSent === true);
  state.workJustSent = false;
  var workCaret = workFocused && typeof workEl.selectionStart === "number" ? [workEl.selectionStart, workEl.selectionEnd] : null;
  var pfKey = active && active.matches && active.matches("[data-pf]") ? active.getAttribute("data-pf") : null;
  var pfCaret = pfKey && typeof active.selectionStart === "number" ? [active.selectionStart, active.selectionEnd] : null;
  var skillKept = skillBlockKept();
  var diffCaret = reviewDraftCaret();
  view.innerHTML = renderSquad();
  restoreSkillBlock(skillKept);
  reviewDraftRestore(diffCaret);
  var newWorkEl = document.querySelector('[data-work="task"]');
  if (newWorkEl) {
    newWorkEl.value = workTask;
    if (workFocused) {
      newWorkEl.focus();
      if (workCaret) { try { newWorkEl.setSelectionRange(workCaret[0], workCaret[1]); } catch (e) { /* no caret on this input type */ } }
    }
    commandSync(newWorkEl);
  }
  if (pfKey) {
    var nextPf = document.querySelector('#view-fight [data-pf="' + CSS.escape(pfKey) + '"]');
    if (nextPf && !nextPf.disabled) {
      nextPf.focus({ preventScroll: true });
      if (pfCaret && typeof nextPf.setSelectionRange === "function") {
        try { nextPf.setSelectionRange(pfCaret[0], pfCaret[1]); } catch (e) { /* no caret on select */ }
      }
    }
  } else if (!workFocused) {
    restoreViewFocus(view, saved);
  } else if (saved && saved.scrollTop) {
    view.scrollTop = saved.scrollTop;
  }
  batonSettle();
  campSettle();
  trophySettle();
}
var VIEW_HTML = Object.create(null);
function setViewHtmlIfChanged(el, html) {
  if (!el) return;
  if (VIEW_HTML[el.id] === html && el.firstElementChild) return;
  var saved = captureViewFocus(el);
  VIEW_HTML[el.id] = html;
  el.innerHTML = html;
  restoreViewFocus(el, saved);
}
export function render(discardDrawerDraft, keepOpenDrawer) {
  // Only carry drawer field values across a re-render of the *same* target (an error retry, a
  // live poll tick while a form is open) — never across a navigation to a different node, where
  // field names can collide (two specialists both have "role") and stale text would leak in.
  var drawerKey = drawerKeyOf(state);
  var drawer = document.getElementById("drawer");
  var drawerScrollTop = drawerKey === state._drawerKey && drawer ? drawer.scrollTop : 0;
  var preserveOpenDrawer = !!(keepOpenDrawer && drawerKey && drawerKey === state._drawerKey && !state.cardView && drawer && drawer.firstElementChild && discardDrawerDraft !== true);
  var draft = !preserveOpenDrawer && drawerKey === state._drawerKey && discardDrawerDraft !== true ? readForm() : null;
  // A same-drawer rebuild must not fold Advanced (or any other <details>) the operator opened: a click
  // on "Change folder…" inside it re-renders, and the editor it just revealed would vanish.
  var openDetails = !preserveOpenDrawer && drawerKey === state._drawerKey ? drawerOpenDetails() : [];
  // Same-drawer re-renders (a poll tick, the catalog landing, an error retry) must not drop the
  // operator's keyboard position: remember which drawer control has focus, and its caret.
  var focusedEl = document.activeElement;
  var focusedSubtab = focusedEl?.matches?.(".sub-pill");
  // Read before the drawer is rebuilt: afterwards focusedEl is detached and closest() finds nothing.
  var focusInDrawer = !!(!preserveOpenDrawer && drawerKey === state._drawerKey && focusedEl && focusedEl.closest && focusedEl.closest("#drawer"));
  var focusKey = focusInDrawer ? drawerFocusKey(focusedEl) : null;
  var focusCaret = focusKey && typeof focusedEl.selectionStart === "number" ? [focusedEl.selectionStart, focusedEl.selectionEnd] : null;
  var squadKey = SNAPSHOT.configured === false ? "" : SNAPSHOT.squad.id;
  for (var vi = 0; vi < VIEWS.length; vi++) {
    var v = VIEWS[vi];
    var sec = document.getElementById("view-" + v.slice(1));
    if (!sec) continue;
    // Do not carry a draft, selection or cached view into another squad.
    if (state._renderedSquad !== squadKey) { sec.textContent = ""; delete VIEW_HTML[sec.id]; }
    sec.hidden = v !== state.view;
  }
  state._renderedSquad = squadKey;
  document.documentElement.classList.toggle("home", state.view === "#fight");
  var activeNav = typeof primaryNavView === "function" ? primaryNavView(state.view) : state.view;
  var links = document.querySelectorAll(".views a");
  for (var li = 0; li < links.length; li++) {
    var isOn = links[li].getAttribute("href") === activeNav;
    links[li].classList.toggle("on", isOn);
    if (isOn) links[li].setAttribute("aria-current", "page");
    else links[li].removeAttribute("aria-current");
  }
  var keptOpen = keptDetailsOpen();
  if (state.view === "#create" || SNAPSHOT.configured === false) {
    refreshRosterView(document.getElementById("view-create"), createViewMarkup());
  }
  if (SNAPSHOT.configured === false) {
    restoreDetailsOpen(keptOpen);
    // Nothing is configured yet: FIGHT/SELECT/CABINET/RESULTS all read fields (SNAPSHOT.members,
    // SNAPSHOT.squad, ...) this snapshot variant does not carry, so only CREATE and the drawer's
    // error list (a failed create-squad's refusal) render. The Members checklist above still needs
    // the host roster though (?catalog=1 answers with no manifest at all, register.ts:415), so
    // ensureCatalog() runs here too — landingView() always lands an unconfigured snapshot on
    // "#create", and needsCatalog() now treats that view as catalog-needing on its own.
    ensureCatalog();
    document.getElementById("drawer").innerHTML = state.welcomeMode === "custom" ? errorsMarkup("welcome") : "";
    renderSwitcher();
    renderProposalChip();
    planRevealSettle();
    return;
  }
  // Navigation renders the chosen view against the latest live state. Polls
  // can leave other views and their unsaved inputs alone.
  if (state.view === "#fight") refreshSquadView();
  needsBadgeSync();
  pulseSync();
  planRevealSettle();
  if (state.view === "#select") {
    var mTab = state.membersSubtab || "roster";
    var mTier2 = typeof renderTier2Bar === "function" ? renderTier2Bar("members") : "";
    var mBody = mTab === "shared"
      ? (typeof renderSharedServicesView === "function" ? renderSharedServicesView() : renderSelect())
      : mTab === "staffing"
        ? (typeof renderStaffingHealthView === "function" ? renderStaffingHealthView() : renderSelect())
        : ((typeof sharedServicesCount === "function" && sharedServicesCount() > 0
            ? '<div class="members-shared-note"><span>This squad uses or exposes ' + sharedServicesCount() + (sharedServicesCount() === 1 ? " shared service." : " shared services.") + '</span><button type="button" class="btn ghost sm" data-subtab="members:shared">Open Shared Services</button></div>'
            : "") + renderSelect());
    refreshRosterView(document.getElementById("view-select"), viewHead("Members", "Who is on the squad, shared services, and roster health.") + mTier2 + mBody, keptOpen);
  }
  if (state.view === "#workflows") renderWorkflowsInto(document.getElementById("view-workflows"));
  mountSwarmOverview();
  if (state.view === "#workshop") renderWorkshopInto(document.getElementById("view-workshop"));
  if (state.view === "#cabinet") setViewHtmlIfChanged(document.getElementById("view-cabinet"),
    viewHead("Board", (state.boardSubtab === "dashboards" ? "Live metrics and custom dashboards for the squad." : "Every card the squad has, by status.")) +
    (typeof renderTier2Bar === "function" ? renderTier2Bar("board") : "") +
    degradedNote([[state.live && state.live.cards, SNAPSHOT && SNAPSHOT.workboard && SNAPSHOT.workboard.adapter === "internal" ? "Internal board" : "Workboard"], [state.live && state.live.usage, "Usage"]]) + renderCabinet());
  if (state.view === "#results") setViewHtmlIfChanged(document.getElementById("view-results"), viewHead("Results", "What the squad finished, and what it took.") + (typeof renderTier2Bar === "function" ? renderTier2Bar("results") : "") + renderResults());
  if (state.view === "#records") setViewHtmlIfChanged(document.getElementById("view-records"), viewHead("Records", "Every finished task: how it ended, its review, its time and its tokens.") + (typeof renderTier2Bar === "function" ? renderTier2Bar("results") : "") + recordsViewMarkup());
  if (state.view !== "#journey") {
    state.journeyReplay = null;
    if (state.journeyBattle) journeyCutClear();
  } else if (!state.journeyReplay) {
    var journeyCtx = journeyBeforeRender();
    document.getElementById("view-journey").innerHTML = viewHead("Journey", "Every card as a step on the road.") + (typeof renderTier2Bar === "function" ? renderTier2Bar("board") : "") + degradedNote([[state.live && state.live.cards, SNAPSHOT && SNAPSHOT.workboard && SNAPSHOT.workboard.adapter === "internal" ? "Internal board" : "Workboard"]]) + renderJourney();
    journeyAfterRender(journeyCtx);
    if (state.replaySince && state.view === "#journey") {
      var replayFrom = state.replaySince;
      state.replaySince = 0;
      journeyReplayStart(replayFrom);
    }
  }
  var lib = document.getElementById("view-library");
  if (lib && state.view === "#library") renderLibraryInto(lib);
  restoreDetailsOpen(keptOpen);
  state.draft = draft;
  ensureCatalog();
  drawer.classList.toggle("wf-wide", state.add === "workflow" || state.add === "mcp");
  var sameCard = false;
  if (!preserveOpenDrawer) {
    if (state.cardView) {
      var markup = renderDrawer();
      sameCard = drawerKey === state._drawerKey && state._cardMarkup === markup &&
        state._cardSquad === squadKey && discardDrawerDraft !== true && !!drawer.firstElementChild;
      if (!sameCard) drawer.innerHTML = markup;
      state._cardMarkup = markup;
    } else {
      document.getElementById("drawer").innerHTML = renderDrawer();
      state._cardMarkup = null;
    }
    state._cardSquad = squadKey;
    applyDraft();
    var skinPick = document.querySelector('#drawer select[data-f="skin"]');
    if (skinPick && skinPick.value === SKIN_CUSTOMIZE_SENTINEL) syncSkinEditor(true);
    syncRunsIn();
    reopenDrawerDetails(openDetails);
    if (drawerKey === state._drawerKey && drawer && !sameCard) drawer.scrollTop = drawerScrollTop;
  }
  ensureHostScan(drawerHostAgent());
  ensureFullDoctor();
  if (state.add && state.add.indexOf("scan:") === 0 && !state.discover && !state.discoverBusy) void fetchDiscoverEphemerals();
  if (state.add === "mcp" && !state.mcpServers && !state.mcpServersBusy && !state.mcpServersError) void fetchMcpServers();
  // A freshly opened form takes keyboard focus on its first field, so the tab is usable without a
  // mouse and a keyboard-driven operator lands where typing makes sense. The Who step and the shape
  // picker have tiles instead of fields — a disabled tile (the Existing-agent tile while the
  // catalog is unusable) is never focusable, so the query skips it and falls through the same as it
  // would to a plain [data-f].
  if (!preserveOpenDrawer && drawerKey && drawerKey !== state._drawerKey) {
    // The dispatch confirm strip has no [data-f] field (no typed input to land keyboard focus
    // on) — its Cancel button is the safe, non-confirming fallback.
    // A drawer with none of those (SCAN SKILLS, a proposal review) still takes focus on its first
    // enabled control: with focus left on <body> the drawer's own Escape/Enter keys never fire.
    var first = firstDrawerControl();
    if (first && typeof first.focus === "function") first.focus();
  } else if (!preserveOpenDrawer && drawerKey && focusInDrawer && !sameCard) {
    // Same drawer rebuilt under the operator (a scan answering, a catalog landing): put focus back on
    // the control it was on, or — when that control is gone — on the drawer's first control, never
    // on <body>, where the drawer's Escape/Enter keys stop working.
    restoreDrawerFocus(focusKey, focusCaret);
  }
  state._drawerKey = drawerKey;
  document.getElementById("upd").textContent = state.live
    ? updatedLine(state.live.at)
    : state.liveError
      ? "Live data: " + String(state.liveError).slice(0, 80)
      : "Loading live data…";
  renderSwitcher();
  renderProposalChip();
  loadAvatars();
  syncLibraryLivePoll();
  libraryAfterRender();
  inferenceAfterRender();
  if (focusedSubtab && document.activeElement === document.body) focusActiveSubtab();
  try {
    if (typeof window !== "undefined" && window.name === "clawsquads-ready:" + SNAPSHOT.squad.id) {
      window.name = "";
      victory("banner", null, { title: "SQUAD READY", sub: squadTitle(SNAPSHOT), quiet: false });
    }
  } catch (e) { /* frame forbids window.name */ }
}

/** Tells the gateway this squad's tab is open and whether it is in view, at most once a minute and at once when it
 * comes into view: the gateway saves newly beaten bosses and, for a tab in view, the visit. */
function markCampSeen() {
  if (!SNAPSHOT || SNAPSHOT.configured === false || SNAPSHOT.readOnly || !SNAPSHOT.nonce) return;
  var now = Date.now();
  var inView = !(typeof document !== "undefined" && document.hidden);
  var last = state.campSeen;
  if (last && last.squad === SNAPSHOT.squad.id && now - last.at < 60000 && (last.inView || !inView)) return;
  state.campSeen = { squad: SNAPSHOT.squad.id, at: now, inView: inView };
  fetch("/plugins/clawsquads/panel/action", {
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: JSON.stringify({ nonce: SNAPSHOT.nonce, squad: SNAPSHOT.squad.id, action: "camp-seen", args: { inView: inView } }),
  }).catch(function () {});
}

export async function poll() {
  // Nothing configured means there is no manifest for ?live=1 to report on.
  if (SNAPSHOT.configured === false || state.stale) return;
  var squad = SNAPSHOT.squad;
  var request = ++state.liveRequest;
  var live;
  var error = null;
  var drawerAuthorizationChanged = false;
  try {
    // First paint can use stale data. Later reads share the gateway's refresh when the cache expires.
    var refresh = state.live ? "&refresh=1" : "";
    var r = await fetch(location.pathname + "?live=1" + squadQuery() + refresh + "&token=" + encodeURIComponent(SNAPSHOT.readToken || ""), { credentials: "include" });
    if (r.status === 401) throw new Error(SESSION_EXPIRED);
    if (!r.ok) throw new Error("HTTP " + r.status);
    live = await r.json();
  } catch (e) {
    error = String((e && e.message) || e);
  }
  if (request !== state.liveRequest || squad !== SNAPSHOT.squad || state.stale) return;
  state.liveError = error;
  // A failed refresh also consumes a quick retry while the old snapshot is on screen.
  state.staleReads = liveIsStale(error === null ? live : state.live) ? (state.staleReads || 0) + 1 : 0;
  if (error === null) {
    keepLastGood(state.live, live, Date.now());
    state.live = live;
    markCampSeen();
    applyCardPatches();
    reconcileWorkflowResults(live);
    refreshOpenCard();
    refreshSwarmOnPoll();
    if (state.live && state.live.voices && SNAPSHOT.configured !== false) SNAPSHOT.voices = state.live.voices;
    // Workflow proposals an agent submitted while the tab was open ride the live poll.
    if (state.live && Array.isArray(state.live.workflowProposals) && SNAPSHOT.configured !== false) {
      SNAPSHOT.workflowProposals = state.live.workflowProposals;
    }
    if (Array.isArray(live?.authorizedSharedMembers) && SNAPSHOT.configured !== false) {
      var node = state.node;
      drawerAuthorizationChanged = !!node &&
        (SNAPSHOT.authorizedSharedMembers || []).includes(node) !== live.authorizedSharedMembers.includes(node);
      SNAPSHOT.authorizedSharedMembers = live.authorizedSharedMembers;
    }
  }
  // D10's stranded check only resolves once live gateway data exists, which never happens before
  // the very first poll() — re-deriving the landing view here is the one moment that transition
  // can fire. parseHash() is idempotent on an unchanged location.hash (same view/node/add/move out
  // for the same input), and an explicit hash still wins over the stranded redirect either way, so
  // this is a no-op on every poll after the first live fetch, except the one transition that matters.
  parseHash();
  var journey = journeyFromLive(state.live);
  var journeyEvents = [];
  if (journey) {
    if (state.journeySquad === SNAPSHOT.squad.id) journeyEvents = diffJourney(state.journey, journey);
    state.journey = journey;
    state.journeySquad = SNAPSHOT.squad.id;
  }
  state.journeyPending = journeyEvents;
  var banner = journeyBanner(journeyEvents);
  var mark = victoryMark(state.live);
  var markFired = !!(mark && state.victoryMark && victoryFired(state.victoryMark, mark));
  if (mark) state.victoryMark = mark;
  var mode = victoryMode();
  if (banner && !banner.quiet) victory(mode, null, banner, journeyCutTakes(journeyEvents));
  else if (markFired) victory(mode, newestDoneCardDetail(state.live));
  else if (banner) victory(mode, null, banner);
  render(false, !drawerAuthorizationChanged);
}

