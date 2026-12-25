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
    again.focus();
    restored = document.activeElement === again;
    if (restored && focusCaret && typeof again.setSelectionRange === "function") {
      try { again.setSelectionRange(focusCaret[0], focusCaret[1]); } catch (e) { /* a select or number input has no caret */ }
    }
  }
  if (!restored) {
    var fallback = firstDrawerControl();
    if (fallback && typeof fallback.focus === "function") fallback.focus();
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
  if (focused) {
    var scope = active.closest(".member-matrix") ? ".member-matrix " : "";
    if (active.matches(".member-matrix")) selector = ".member-matrix";
    else if (active.matches("summary") && active.parentElement.hasAttribute("data-keep")) {
      selector = 'details[data-keep="' + CSS.escape(active.parentElement.dataset.keep) + '"] > summary';
    } else {
      var attr = ["data-f", "data-w", "data-role-model", "data-card", "data-goto", "data-move", "data-gguf-family", "data-gguf-search", "data-create", "href"]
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
    if (view.graphObserver) view.graphObserver.disconnect();
    view.innerHTML = viewHead("Workflows", "Live swarm runs, outcome threads, worker roster, and screenshots.") + tier2 +
      '<section id="swarm-overview-root" class="panel sw-panel" aria-label="Swarm overview"></section>';
    return;
  }
  view.innerHTML = viewHead("Workflows", "The steps the squad runs, who does each one, and where you approve.") + tier2 + renderWorkflowsView();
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
function refreshSquadView() {
  var workEl = document.querySelector('[data-work="task"]');
  var workFocused = document.activeElement === workEl;
  var workTask = preservedWorkTask(workEl ? workEl.value : "", state.workJustSent === true);
  state.workJustSent = false;
  var workCaret = workFocused && typeof workEl.selectionStart === "number" ? [workEl.selectionStart, workEl.selectionEnd] : null;
  var skillKept = skillBlockKept();
  var diffCaret = reviewDraftCaret();
  document.getElementById("view-fight").innerHTML = renderSquad();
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
  batonSettle();
  campSettle();
  trophySettle();
}
function render(discardDrawerDraft) {
  // Only carry drawer field values across a re-render of the *same* target (an error retry, a
  // live poll tick while a form is open) — never across a navigation to a different node, where
  // field names can collide (two specialists both have "role") and stale text would leak in.
  var drawerKey = drawerKeyOf(state);
  var draft = drawerKey === state._drawerKey && discardDrawerDraft !== true ? readForm() : null;
  // A same-drawer rebuild must not fold Advanced (or any other <details>) the operator opened: a click
  // on "Change folder…" inside it re-renders, and the editor it just revealed would vanish.
  var openDetails = drawerKey === state._drawerKey ? drawerOpenDetails() : [];
  // Same-drawer re-renders (a poll tick, the catalog landing, an error retry) must not drop the
  // operator's keyboard position: remember which drawer control has focus, and its caret.
  var focusedEl = document.activeElement;
  var focusedSubtab = focusedEl?.matches?.(".sub-pill");
  // Read before the drawer is rebuilt: afterwards focusedEl is detached and closest() finds nothing.
  var focusInDrawer = !!(drawerKey === state._drawerKey && focusedEl && focusedEl.closest && focusedEl.closest("#drawer"));
  var focusKey = focusInDrawer ? drawerFocusKey(focusedEl) : null;
  var focusCaret = focusKey && typeof focusedEl.selectionStart === "number" ? [focusedEl.selectionStart, focusedEl.selectionEnd] : null;
  var squadKey = SNAPSHOT.configured === false ? "" : SNAPSHOT.squad.id;
  for (var vi = 0; vi < VIEWS.length; vi++) {
    var v = VIEWS[vi];
    var sec = document.getElementById("view-" + v.slice(1));
    if (!sec) continue;
    // Do not carry a draft, selection or cached view into another squad.
    if (state._renderedSquad !== squadKey) sec.textContent = "";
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
  if (state.view === "#cabinet") document.getElementById("view-cabinet").innerHTML =
    viewHead("Board", (state.boardSubtab === "dashboards" ? "Live metrics and custom dashboards for the squad." : "Every card the squad has, by status.")) +
    (typeof renderTier2Bar === "function" ? renderTier2Bar("board") : "") +
    degradedNote([[state.live && state.live.cards, SNAPSHOT && SNAPSHOT.workboard && SNAPSHOT.workboard.adapter === "internal" ? "Internal board" : "Workboard"], [state.live && state.live.usage, "Usage"]]) + renderCabinet();
  if (state.view === "#results") document.getElementById("view-results").innerHTML = viewHead("Results", "What the squad finished, and what it took.") + (typeof renderTier2Bar === "function" ? renderTier2Bar("results") : "") + renderResults();
  if (state.view === "#records") document.getElementById("view-records").innerHTML = viewHead("Records", "Every finished task: how it ended, its review, its time and its tokens.") + (typeof renderTier2Bar === "function" ? renderTier2Bar("results") : "") + recordsViewMarkup();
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
  document.getElementById("drawer").classList.toggle("wf-wide", state.add === "workflow" || state.add === "mcp");
  document.getElementById("drawer").innerHTML = renderDrawer();
  applyDraft();
  var skinPick = document.querySelector('#drawer select[data-f="skin"]');
  if (skinPick && skinPick.value === SKIN_CUSTOMIZE_SENTINEL) syncSkinEditor(true);
  syncRunsIn();
  reopenDrawerDetails(openDetails);
  ensureHostScan(drawerHostAgent());
  ensureFullDoctor();
  if (state.add && state.add.indexOf("scan:") === 0 && !state.discover && !state.discoverBusy) fetchDiscoverEphemerals();
  if (state.add === "mcp" && !state.mcpServers && !state.mcpServersBusy && !state.mcpServersError) fetchMcpServers();
  // A freshly opened form takes keyboard focus on its first field, so the tab is usable without a
  // mouse and a keyboard-driven operator lands where typing makes sense. The Who step and the shape
  // picker have tiles instead of fields — a disabled tile (the Existing-agent tile while the
  // catalog is unusable) is never focusable, so the query skips it and falls through the same as it
  // would to a plain [data-f].
  if (drawerKey && drawerKey !== state._drawerKey) {
    // The dispatch confirm strip has no [data-f] field (no typed input to land keyboard focus
    // on) — its Cancel button is the safe, non-confirming fallback.
    // A drawer with none of those (SCAN SKILLS, a proposal review) still takes focus on its first
    // enabled control: with focus left on <body> the drawer's own Escape/Enter keys never fire.
    var first = firstDrawerControl();
    if (first && typeof first.focus === "function") first.focus();
  } else if (drawerKey && focusInDrawer) {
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

async function poll() {
  // Nothing configured means there is no manifest for ?live=1 to report on.
  if (SNAPSHOT.configured === false || state.stale) return;
  var squad = SNAPSHOT.squad;
  var request = ++state.liveRequest;
  var live;
  var error = null;
  try {
    var r = await fetch(location.pathname + "?live=1" + squadQuery() + "&token=" + encodeURIComponent(SNAPSHOT.readToken || ""), { credentials: "include" });
    if (r.status === 401) throw new Error(SESSION_EXPIRED);
    if (!r.ok) throw new Error("HTTP " + r.status);
    live = await r.json();
  } catch (e) {
    error = String((e && e.message) || e);
  }
  if (request !== state.liveRequest || squad !== SNAPSHOT.squad || state.stale) return;
  state.liveError = error;
  if (error === null) {
    keepLastGood(state.live, live, Date.now());
    state.live = live;
    markCampSeen();
    state.staleReads = liveIsStale(live) ? (state.staleReads || 0) + 1 : 0;
    applyCardPatches();
    refreshOpenCard();
    if (state.live && state.live.voices && SNAPSHOT.configured !== false) SNAPSHOT.voices = state.live.voices;
    // Workflow proposals an agent submitted while the tab was open ride the live poll.
    if (state.live && Array.isArray(state.live.workflowProposals) && SNAPSHOT.configured !== false) {
      SNAPSHOT.workflowProposals = state.live.workflowProposals;
    }
    if (Array.isArray(live?.authorizedSharedMembers) && SNAPSHOT.configured !== false) {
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
  render();
}

// ---------------------------------------------------------------------------------------------
// WELCOME / START / PROPOSALS / LOADOUTS — the one-click path from an empty gateway to a running squad.
// Welcome replaces the bare CREATE form while nothing is configured; the start step lists what up will
// do for each member and runs it; a proposed squad an agent filed waits as a card until it is approved
// or rejected; every member shows the tools it may use as a loadout.
var STOCK_DOMAINS = { builder: "delivery", reviewer: "review", researcher: "research" };
var STARTER_ROLES = ["coordinator", "builder", "reviewer", "researcher"];
var DEFAULT_PRESET = __TAB_DEFAULT_PRESET__;
function catalogStock() {
  return state.stock || [];
}
function catalogProposals() {
  return state.proposals || [];
}
function toolsWord(n) {
  return n + (n === 1 ? " tool" : " tools");
}
/** "Loadout: N tools" for a narrow loadout, "Loadout: open" when the member may use every tool. */
function loadoutLabel(loadout) {
  return loadout && loadout.mode === "narrow" ? "Loadout: " + toolsWord(loadout.count) : "Loadout: open";
}
function stockFind(match) {
  var all = catalogStock();
  for (var i = 0; i < all.length; i++) if (match(all[i])) return all[i];
  return null;
}
/** Every tool name a stock Template carries, sorted: what the loadout fields complete to. */
function knownToolNames() {
  var seen = {};
  var out = [];
  var all = catalogStock();
  for (var i = 0; i < all.length; i++) {
    var tools = all[i].tools || [];
    for (var t = 0; t < tools.length; t++) {
      if (seen[tools[t]]) continue;
      seen[tools[t]] = 1;
      out.push(tools[t]);
    }
  }
  return out.sort();
}
function stockForRole(role) {
  return role ? stockFind(function (t) { return t.role === role; }) : null;
}
function stockForRef(ref) {
  return ref ? stockFind(function (t) { return t.ref === ref; }) : null;
}
/** The members a starter squad has, one stock Template per starter role, in that order. */
function starterTiles(stock) {
  var out = [];
  for (var r = 0; r < STARTER_ROLES.length; r++) {
    for (var i = 0; i < stock.length; i++) {
      if (stock[i].role === STARTER_ROLES[r]) { out.push(stock[i]); break; }
    }
  }
  return out.length ? out : stock.slice(0, 4);
}
function faceChip(emoji, name) {
  return '<span class="wface" aria-hidden="true">' + (emoji ? esc(emoji) : (typeof creatureFace === "function" ? creatureFace(name || "member") : esc(String(name || "?").charAt(0).toUpperCase()))) + "</span>";
}
function welcomeTileMarkup(t) {
  return (
    '<li class="wtile">' + faceChip(t.emoji, t.name) +
    '<span class="wname">' + esc(t.name) + '</span><span class="wrole">' + esc(t.role) + "</span>" +
    '<span class="chip">' + esc(toolsWord((t.tools || []).length)) + "</span></li>"
  );
}
function welcomeDraft() {
  if (!state.welcome) state.welcome = { id: "my-squad", name: "My Squad", preset: DEFAULT_PRESET };
  var presets = Array.isArray(SNAPSHOT.presets) ? SNAPSHOT.presets : [];
  if (!presets.some(function (preset) { return preset.name === state.welcome.preset; })) {
    var selected = presets.find(function (preset) { return preset.name === DEFAULT_PRESET; }) || presets[0];
    state.welcome.preset = selected ? selected.name : "";
    delete state.welcome.roleModels;
    delete state.welcome.specialistModel;
    delete state.welcome.lead;
  }
  var source = state.catalog && state.catalog.agents;
  if (state.welcome.lead && source && source.ok &&
      !source.data.some(function (agent) { return agent.id === state.welcome.lead && !agent.inSquad; })) {
    state.welcome.lead = "";
  }
  return state.welcome;
}
var ASK_SENTENCE = "Set up a ClawSquad to <your goal>";
/** The ask-your-agent path: pick a host agent, give it the planning tools if it lacks them, ask it in chat. */
function askAgentMarkup() {
  var source = state.catalog && state.catalog.agents;
  var agents = source && source.ok ? source.data : [];
  var agent = null;
  var fallback = agents[0] || null;
  for (var i = 0; i < agents.length; i++) {
    if (agents[i].id === state.askAgent) agent = agents[i];
    if (agents[i].isDefault) fallback = agents[i];
  }
  agent = agent || fallback;
  var pick = "";
  var access = "";
  var handoff = "";
  var chat = "";
  if (!state.catalog) {
    pick = '<p class="dim" role="status">Loading your agents…</p>';
  } else if (source && !source.ok) {
    pick = '<p class="dim">' + esc(source.reason) + "</p>";
  } else if (agent) {
    var options = "";
    for (var j = 0; j < agents.length; j++) {
      options += '<option value="' + esc(agents[j].id) + '"' + (agents[j].id === agent.id ? " selected" : "") + ">" + esc(agents[j].name) + "</option>";
    }
    pick = '<div class="w-fields"><label>Your agent<select data-ask-agent="1">' + options + "</select></label></div>";
    var proposer = agent.proposer;
    if (proposer && proposer.ready) {
      access = '<span class="chip">Ready to plan</span>';
    } else if (proposer && proposer.blockedByDeny) {
      access = '<p class="dim">' + esc("A deny rule blocks the squad planning tools for " + agent.name + ".") + "</p>";
    } else if (proposer && proposer.blockedByGlobal) {
      access = '<p class="dim">' + esc("The gateway's global tool list blocks the squad planning tools.") + "</p>";
    } else if (proposer) {
      access =
        '<p class="dim">' + esc(agent.name) + " cannot use the squad planning tools yet.</p>" +
        '<button type="button" class="btn" data-ask-grant="' + esc(agent.id) + '"' + (state.askGrantBusy ? " disabled" : "") + ">" +
        (state.askGrantBusy ? "Giving access…" : "Give access") + "</button>";
    }
    var system = null;
    for (var k = 0; k < agents.length; k++) {
      if (agents[k].systemAgent) system = agents[k];
    }
    if (system && system.systemAgent.ready) {
      handoff = '<span class="chip">' + esc(system.name + " applies a plan you approve in chat") + "</span>";
    } else if (system) {
      handoff =
        '<p class="dim">' + esc(system.name + " is this gateway's system agent. Set it up to apply a plan you approve in chat.") + "</p>" +
        '<button type="button" class="btn" data-system-setup="1"' + (state.systemSetupBusy ? " disabled" : "") + ">" +
        (state.systemSetupBusy ? "Setting up…" : "Set up " + esc(system.name)) + "</button>";
    }
    chat = '<button type="button" class="btn" data-chat-member="' + esc(agent.id) + '">Chat with ' + esc(agent.name) + "</button>";
  }
  var askThemes = typeof PANEL_NAMING_THEMES !== "undefined" ? PANEL_NAMING_THEMES : [];
  var activeAskTheme = state.askTheme || "";
  var askThemeObj = askThemes.find(function (t) { return t.id === activeAskTheme; });
  var askThemeOpts = '<option value=""' + (!activeAskTheme ? " selected" : "") + ">Any theme</option>";
  for (var ati = 0; ati < askThemes.length; ati++) {
    askThemeOpts += '<option value="' + esc(askThemes[ati].id) + '"' + (askThemes[ati].id === activeAskTheme ? " selected" : "") + ">" + esc(askThemes[ati].label) + "</option>";
  }
  var askThemePick = askThemes.length
    ? '<div class="w-fields"><label>Naming theme<select data-ask-theme="1">' + askThemeOpts + "</select></label></div>"
    : "";
  var askSentence = askThemeObj
    ? "Set up a ClawSquad to <your goal> using a " + askThemeObj.id + " naming theme (give each agent a personal name separate from its role)"
    : ASK_SENTENCE + " with themed personal names separate from roles";
  return (
    '<h4 id="ask-title">Give your agent a squad</h4>' + pick + askThemePick +
    '<p class="dim">Pick the agent you already work with. It plans a squad around itself with themed personal names separate from roles, and you approve the plan here.</p>' +
    access + handoff + errorsMarkup("ask") +
    "<code>" + esc(askSentence) + "</code>" +
    '<div class="row"><button type="button" class="btn ghost" data-copy="' + esc(askSentence) + '">Copy</button>' + chat + "</div>"
  );
}
async function grantAskAccess(agentId) {
  if (!agentId || state.askGrantBusy) return;
  state.askGrantBusy = true;
  clearErrors();
  render();
  var parsed = await post(location.pathname + "/action", { nonce: SNAPSHOT.nonce, action: "proposer-grant", args: { agentId: agentId } }, "ask");
  state.askGrantBusy = false;
  if (parsed && parsed.ok) refreshCatalog();
  render();
}
async function setupSystemAgent() {
  if (state.systemSetupBusy) return;
  state.systemSetupBusy = true;
  clearErrors();
  render();
  var parsed = await post(location.pathname + "/action", { nonce: SNAPSHOT.nonce, action: "system-agent-setup", args: {} }, "ask");
  state.systemSetupBusy = false;
  if (parsed && parsed.ok) refreshCatalog();
  render();
}
/** The Welcome view: proposals first, then the three ways to begin. */
function welcomeMarkup(stock, proposalsHtml, startHtml, draft, busy, errorsHtml, catalogReady) {
  var presets = Array.isArray(SNAPSHOT.presets) ? SNAPSHOT.presets : [];
  var activePreset = draft.preset;
  var presetObj = presets.find(function (preset) { return preset.name === activePreset; });
  var presetPicker = "";
  if (presets.length > 1) {
    var ordered = [];
    for (var oi = 0; oi < presets.length; oi++) {
      if (presets[oi].name === DEFAULT_PRESET) ordered.unshift(presets[oi]);
      else ordered.push(presets[oi]);
    }
    var opts = "";
    for (var op = 0; op < ordered.length; op++) {
      var po = ordered[op];
      opts += '<option value="' + esc(po.name) + '"' + (po.name === activePreset ? " selected" : "") + ">" + esc(po.displayName || po.name) + "</option>";
    }
    presetPicker = '<div class="w-fields"><label>Preset<select data-w="preset" aria-label="Preset">' + opts + "</select></label></div>";
  }
  var choiceTitle = "Starter squad";
  var choiceDesc = "Four ready-made members with their tools already chosen.";
  var tilesHtml = "";
  var ctaText = busy ? "Creating…" : "Create starter squad";
  if (activePreset !== DEFAULT_PRESET && presetObj) {
    var pLabel = presetObj.displayName || presetObj.name;
    choiceTitle = pLabel;
    choiceDesc = presetObj.description || "Ready-made squad preset.";
    var pMembers = (presetObj.coordinator ? [presetObj.coordinator] : []).concat(presetObj.specialists || []);
    var pTiles = "";
    for (var mi = 0; mi < pMembers.length; mi++) {
      var pm = pMembers[mi];
      pTiles +=
        '<li class="wtile">' + faceChip(pm.emoji, pm.id) +
        '<span class="wname">' + esc(pm.id) + '</span><span class="wrole">' + esc(pm.role || "member") + "</span>" +
        (pm.domain ? '<span class="chip">' + esc(pm.domain) + "</span>" : "") + "</li>";
    }
    var ephNote = presetObj.ephemerals && presetObj.ephemerals.length
      ? '<p class="dim">+ ' + presetObj.ephemerals.length + (presetObj.ephemerals.length === 1 ? " on-demand specialist" : " on-demand specialists") + "</p>"
      : "";
    var hostSource = state.catalog && state.catalog.agents;
    var hostAgents = hostSource && hostSource.ok ? hostSource.data : [];
    var leadOpts = "";
    for (var hi = 0; hi < hostAgents.length; hi++) {
      var ha = hostAgents[hi];
      if (ha.inSquad) continue;
      leadOpts += '<option value="' + esc(ha.id) + '"' + (draft && draft.lead === ha.id ? " selected" : "") + ">" + esc(ha.name || ha.id) + "</option>";
    }
    var leadPicker = presetObj.coordinator && leadOpts
      ? '<div class="w-fields"><label>Lead<select data-w="lead" aria-label="Lead"><option value="">A new ' + esc(presetObj.coordinator.role || "lead") + "</option>" + leadOpts + "</select></label></div>" +
        '<p class="dim">An agent you already have keeps its identity, workspace and tools and gets this squad\'s lanes and workflows.</p>'
      : "";
    tilesHtml = (pTiles ? '<ul class="wtiles" role="list">' + pTiles + "</ul>" : "") + ephNote + leadPicker;
    ctaText = busy ? "Creating…" : "Create " + pLabel;
  } else if (activePreset === DEFAULT_PRESET) {
    var tiles = "";
    var starter = starterTiles(stock);
    for (var i = 0; i < starter.length; i++) tiles += welcomeTileMarkup(starter[i]);
    tilesHtml = tiles
      ? '<ul class="wtiles" role="list">' + tiles + "</ul>"
      : '<p class="dim" role="status">' + (catalogReady ? "The ready-made members could not be loaded." : "Loading the ready-made members…") + "</p>";
  } else {
    choiceTitle = "Preset";
    choiceDesc = "No squad preset is available.";
    ctaText = "Create squad";
  }
  return (
    '<section class="panel welcome" aria-labelledby="w-title"><h2>Welcome</h2>' +
    '<h3 class="w-title" id="w-title">Build your squad</h3>' +
    '<p class="w-sub">A squad is a small team of agents that works together. Pick how you want to begin; you can change anything later.</p>' +
    startHtml + proposalsHtml +
    '<div class="w-choices">' +
    '<section class="w-choice" aria-labelledby="ask-title">' + askAgentMarkup() + "</section>" +
    '<section class="w-choice" aria-labelledby="w-c2"><h4 id="w-c2">' + esc(choiceTitle) + "</h4>" +
    '<p class="dim">' + esc(choiceDesc) + "</p>" + presetPicker + tilesHtml +
    '<div class="w-fields"><label>Squad name<input data-w="name" value="' + esc(draft.name) + '"></label>' +
    '<label>Id<input data-w="id" value="' + esc(draft.id) + '"></label>' + newSandboxField('data-w="backend"', draft.backend) +
    modelRoutingFields("data-w", draft, true) + "</div>" + explicitSetupModelFields(draft, presetObj, "data-w") + errorsHtml +
    '<button type="button" class="btn w-big" data-w-create="1"' + (busy || !activePreset ? " disabled" : "") + ">" + esc(ctaText) + "</button></section>" +
    '<section class="w-choice" aria-labelledby="w-c3"><h4 id="w-c3">Custom</h4>' +
    '<p class="dim">Choose the agents and folders yourself.</p>' +
    '<button type="button" class="btn ghost w-big" data-w-custom="1">Open the form</button></section>' +
    "</div></section>"
  );
}
function createViewMarkup() {
  if (SNAPSHOT.configured !== false) return renderCreate();
  if (state.welcomeMode === "custom") {
    return '<div class="row"><button type="button" class="btn ghost" data-w-back="1">Back to the choices</button></div>' + renderCreate();
  }
  return welcomeMarkup(
    catalogStock(), proposalsMarkup(), startStepMarkup(state.up, ""), welcomeDraft(), !!state.createBusy,
    errorsMarkup("welcome"), !!state.catalog,
  );
}
