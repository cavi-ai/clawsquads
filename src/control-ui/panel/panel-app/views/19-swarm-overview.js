import { SNAPSHOT, esc, squadQuery, state } from "../core/01-squad-query.js";
import { displayNameOf } from "../core/03-card-actions.js";
import { workflowPickedIndex } from "../workflows/08-render-workflow-card.js";
import { post, toast } from "../core/11-read-form.js";
// SWARM OVERVIEW: native Swarm run view (outcome threads, worker roster, board feed, and
// screenshot timeline with accessible preview modal). Mounts cleanly inside #view-workflows
// without altering workflow card rendering.
function swarmStateFor() {
  if (!state.swarm || SNAPSHOT.configured === false || state.swarm.squad !== SNAPSHOT.squad.id) return null;
  return state.swarm;
}
function swarmUrl(query) {
  return location.pathname + query + squadQuery() + "&token=" + encodeURIComponent(SNAPSHOT.readToken || "");
}
function swarmShotSrc(rawUrl) {
  if (!rawUrl || String(rawUrl).indexOf("?swarmShot=") !== 0) return "";
  return location.pathname + String(rawUrl) + squadQuery() + "&token=" + encodeURIComponent(SNAPSHOT.readToken || "");
}
function swarmEngineLabel(engine) {
  var value = String(engine || "").toLowerCase();
  if (!value || value === "acp-swarm") return "ACP Lead · Swarm";
  if (value === "lobster") return "Lobster · Swarm";
  if (value === "langgraph") return "LangGraph · Swarm";
  return String(engine);
}
function swarmStatusMeta(status) {
  var key = String(status || "waiting").toLowerCase();
  if (key === "done") return { key: "done", label: "Done", glyph: "\u2713" };
  if (key === "blocked") return { key: "blocked", label: "Blocked", glyph: "!" };
  if (key === "working") return { key: "working", label: "Working", glyph: "\u25CF" };
  return { key: "waiting", label: "Waiting", glyph: "\u25CB" };
}
function swarmStatusPill(status) {
  var meta = swarmStatusMeta(status);
  return (
    '<span class="sw-st is-' + meta.key + '" data-chip-kind="status">' +
    '<span class="sw-st-glyph" aria-hidden="true">' + meta.glyph + "</span>" +
    esc(meta.label) + "</span>"
  );
}
function swarmShortTime(isoOrText) {
  if (!isoOrText) return "";
  var parsed = Date.parse(isoOrText);
  if (!parsed || isNaN(parsed)) return "";
  var diffSec = Math.max(0, Math.round((Date.now() - parsed) / 1000));
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return Math.round(diffSec / 60) + "m ago";
  if (diffSec < 86400) return Math.round(diffSec / 3600) + "h ago";
  var d = new Date(parsed);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
function swarmWorkerDisplayName(name) {
  if (!name) return "Worker";
  if (typeof displayNameOf === "function" && SNAPSHOT && SNAPSHOT.members) {
    var members = SNAPSHOT.members;
    for (var i = 0; i < members.length; i++) {
      if (members[i].id === name) return displayNameOf(name);
    }
  }
  return String(name);
}
function swarmActiveRun() {
  var s = swarmStateFor();
  return s && s.data && s.data.active ? s.data.active : null;
}
function swarmRenderRunPicker(runs, activeId, busy) {
  if (!runs || !runs.length || (runs.length === 1 && activeId)) return "";
  var opts = activeId ? "" : '<option value="" selected disabled>Select run</option>';
  for (var i = 0; i < runs.length; i++) {
    var r = runs[i];
    opts += '<option value="' + esc(r.runId) + '"' + (r.runId === activeId ? " selected" : "") + ">" + esc(r.goal + " · " + r.runId) + "</option>";
  }
  return '<select class="sw-run-pick" data-swarm-run="1" aria-label="Swarm run"' + (busy ? " disabled" : "") + ">" + opts + "</select>";
}
function swarmRenderHeader(active, runs, s) {
  var busy = !!(s && (s.busy || s.loading));
  var exportLabel = s && s.busy === "export" ? "Exporting\u2026" : "Export as Swarm";
  var syncLabel = s && s.busy === "sync" ? "Syncing\u2026" : "Sync Swarm";
  var leadText = active && active.lead ? swarmWorkerDisplayName(active.lead) : "";
  var syncText = active && active.syncedAt ? "Synced " + swarmShortTime(active.syncedAt) : "Not synced yet";
  var metaParts = [];
  if (leadText) metaParts.push("Lead: " + leadText);
  if (active) metaParts.push(active.syncIssue || syncText);
  return (
    '<div class="sw-head">' +
      '<div class="sw-head-main">' +
        '<div class="sw-eyebrow">' +
          '<span class="sw-badge" data-chip-kind="engine"><span class="sw-badge-dot" aria-hidden="true"></span>' + esc(swarmEngineLabel(active ? active.engine : "acp-swarm")) + "</span>" +
          (active && active.summary && active.summary.threadsBlocked > 0 ? swarmStatusPill("blocked") : "") +
        "</div>" +
        '<h2 class="sw-goal">' + esc(active ? active.goal : "Swarm overview") + "</h2>" +
        (metaParts.length ? '<p class="sw-meta">' + esc(metaParts.join(" \u00B7 ")) + "</p>" : "") +
      "</div>" +
      '<div class="sw-actions">' +
        swarmRenderRunPicker(runs, active ? active.runId : "", busy) +
        '<button type="button" class="btn" data-swarm-export="1"' + (busy ? " disabled" : "") + ">" + esc(exportLabel) + "</button>" +
        '<button type="button" class="btn ghost" data-swarm-sync="1"' + (busy || !active || !active.canSync ? " disabled" : "") + ">" + esc(syncLabel) + "</button>" +
      "</div>" +
    "</div>"
  );
}
function swarmRenderKpis(active) {
  var sum = active.summary || {};
  var threadsDone = sum.threadsDone || 0;
  var threadsTotal = sum.threadsTotal || 0;
  var working = sum.workersWorking || 0;
  var doneWorkers = sum.workersDone || 0;
  var events = sum.eventCount || 0;
  var shots = sum.shotCount || 0;
  var workerSub = working > 0 ? "Workers active" : (doneWorkers > 0 ? "Workers done" : "Workers queued");
  var workerVal = working > 0 ? working : doneWorkers;
  return (
    '<div class="sw-kpis" role="region" aria-label="Swarm summary">' +
      '<div class="sw-kpi"><strong>' + esc(threadsDone + " / " + threadsTotal) + "</strong><span>Outcome threads</span></div>" +
      '<div class="sw-kpi"><strong>' + esc(workerVal + " / " + (active.workers ? active.workers.length : 0)) + "</strong><span>" + esc(workerSub) + "</span></div>" +
      '<div class="sw-kpi"><strong>' + esc(String(events)) + "</strong><span>Board updates</span></div>" +
      '<div class="sw-kpi"><strong>' + esc(String(shots)) + "</strong><span>Screenshots</span></div>" +
    "</div>"
  );
}
function swarmRenderThreads(threads) {
  if (!threads || !threads.length) return "";
  var cards = "";
  for (var i = 0; i < threads.length; i++) {
    var th = threads[i];
    var st = swarmStatusMeta(th.status);
    var pct = Math.max(0, Math.min(100, Number(th.progress) || 0));
    var ratio = th.totalTasks > 0 ? th.doneTasks + "/" + th.totalTasks + " tasks \u00B7 " + pct + "%" : pct + "%";
    var chips = "";
    var tasks = th.tasks || [];
    for (var j = 0; j < tasks.length; j++) {
      var tk = tasks[j];
      var tkKey = swarmStatusMeta(tk.status).key;
      chips += '<li class="sw-task-chip" data-chip-kind="task"><span class="sw-dot is-' + tkKey + '" aria-hidden="true"></span><b>' + esc(tk.title) + "</b></li>";
    }
    cards += (
      '<article class="sw-thread">' +
        '<div class="sw-thread-top">' +
          '<h3 class="sw-thread-title">' + esc(th.title) + "</h3>" +
          swarmStatusPill(th.status) +
        "</div>" +
        (th.summary ? '<p class="sw-thread-sum">' + esc(th.summary) + "</p>" : "") +
        '<div class="sw-prog-row">' +
          '<div class="sw-prog is-' + st.key + '" role="progressbar" aria-valuenow="' + pct + '" aria-valuemin="0" aria-valuemax="100" aria-label="' + esc(th.title + " progress") + '"><i style="width:' + pct + '%"></i></div>' +
          '<span class="sw-prog-num">' + esc(ratio) + "</span>" +
        "</div>" +
        (chips ? '<ul class="sw-task-list" role="list">' + chips + "</ul>" : "") +
      "</article>"
    );
  }
  return (
    '<div class="sw-sec-head"><h3 class="sw-sec-title">Outcome threads</h3><span class="sw-sec-count">' + esc(threads.length + (threads.length === 1 ? " thread" : " threads")) + "</span></div>" +
    '<div class="sw-threads">' + cards + "</div>"
  );
}
function swarmRenderRoster(workers) {
  if (!workers || !workers.length) return "";
  var pills = "";
  for (var i = 0; i < workers.length; i++) {
    var w = workers[i];
    var st = swarmStatusMeta(w.status);
    pills += (
      '<li class="sw-worker">' +
        '<span class="sw-dot is-' + st.key + '" aria-hidden="true"></span>' +
        '<span class="sw-worker-name">' + esc(swarmWorkerDisplayName(w.name)) + "</span>" +
        '<span class="sw-worker-meta" data-chip-kind="status">' + esc(st.label) + "</span>" +
        (w.model ? '<span class="sw-worker-meta" data-chip-kind="model">' + esc(w.model) + "</span>" : "") +
        '<span class="sw-worker-meta" data-chip-kind="workspace">' + esc(w.workspace || "inherit") + "</span>" +
      "</li>"
    );
  }
  return (
    '<div class="sw-sec-head"><h3 class="sw-sec-title">Worker roster</h3><span class="sw-sec-count">' + esc(workers.length + (workers.length === 1 ? " worker" : " workers")) + "</span></div>" +
    '<ul class="sw-roster" role="list">' + pills + "</ul>"
  );
}
function swarmRenderFeed(events, total) {
  if (!events || !events.length) {
    return '<section class="sw-section"><div class="sw-sec-head"><h3 class="sw-sec-title">Board feed</h3><span class="sw-sec-count">0 posts</span></div><p class="dim">No board updates recorded yet.</p></section>';
  }
  var items = "";
  for (var i = events.length - 1; i >= 0; i--) {
    var ev = events[i];
    var mentions = "";
    var mList = ev.mentions || [];
    for (var m = 0; m < mList.length; m++) {
      mentions += '<span class="sw-mention" data-chip-kind="mention">@' + esc(mList[m]) + "</span>";
    }
    var shotChips = "";
    var sList = ev.shots || [];
    for (var si = 0; si < sList.length; si++) {
      var sr = sList[si];
      shotChips += '<button type="button" class="sw-shot-link" data-swarm-shot-open="' + esc(sr.id) + '">View: ' + esc(sr.caption) + "</button>";
    }
    var cleanBody = ev.text;
    var statusChip = ev.statusTag ? swarmStatusPill(ev.statusTag) : "";
    var when = swarmShortTime(ev.time);
    items += (
      '<li class="sw-msg">' +
        '<div class="sw-msg-top">' +
          '<span class="sw-seq">#' + esc(String(ev.seq)) + "</span>" +
          '<span class="sw-author">' + esc(swarmWorkerDisplayName(ev.agent)) + "</span>" +
          statusChip +
          (when ? '<span class="sw-time">' + esc(when) + "</span>" : "") +
        "</div>" +
        (cleanBody ? '<p class="sw-msg-body">' + esc(cleanBody) + "</p>" : "") +
        (mentions || shotChips ? '<div class="sw-msg-chips">' + mentions + shotChips + "</div>" : "") +
      "</li>"
    );
  }
  return (
    '<section class="sw-section">' +
      '<div class="sw-sec-head"><h3 class="sw-sec-title">Board feed</h3><span class="sw-sec-count">' + esc((total > events.length ? "Latest " + events.length + " of " + total : events.length) + (events.length === 1 ? " post" : " posts")) + "</span></div>" +
      '<ul class="sw-feed" role="list">' + items + "</ul>" +
    "</section>"
  );
}
function swarmRenderTimeline(shots) {
  if (!shots || !shots.length) {
    return '<section class="sw-section"><div class="sw-sec-head"><h3 class="sw-sec-title">Screenshot timeline</h3><span class="sw-sec-count">0 captures</span></div><p class="dim">Attach lines formatted as Screenshot: file.png | Short caption to populate this timeline.</p></section>';
  }
  var cards = "";
  for (var i = 0; i < shots.length; i++) {
    var sh = shots[i];
    var src = sh.available ? swarmShotSrc(sh.url) : "";
    var when = swarmShortTime(sh.time);
    var meta = "#" + sh.seq + " \u00B7 " + swarmWorkerDisplayName(sh.agent) + (when ? " \u00B7 " + when : "");
    var frame = src
      ? '<img src="' + esc(src) + '" alt="' + esc(sh.caption) + '" loading="lazy">'
      : '<span class="sw-shot-miss">Preview unavailable</span>';
    cards += (
      '<button type="button" class="sw-shot-card" data-swarm-shot-open="' + esc(sh.id) + '" aria-label="' + esc("Inspect screenshot: " + sh.caption) + '">' +
        '<span class="sw-shot-frame">' + frame + "</span>" +
        '<span class="sw-shot-cap">' +
          '<span class="sw-shot-title">' + esc(sh.caption) + "</span>" +
          '<span class="sw-shot-meta">' + esc(meta) + "</span>" +
        "</span>" +
      "</button>"
    );
  }
  return (
    '<section class="sw-section">' +
      '<div class="sw-sec-head"><h3 class="sw-sec-title">Screenshot timeline</h3><span class="sw-sec-count">' + esc(shots.length + (shots.length === 1 ? " capture" : " captures")) + "</span></div>" +
      '<div class="sw-timeline">' + cards + "</div>" +
    "</section>"
  );
}
function renderSwarmOverviewMarkup() {
  if (SNAPSHOT.configured === false) return "";
  var s = swarmStateFor();
  var data = s && s.data ? s.data : null;
  var runs = data && data.runs ? data.runs : [];
  var active = data && data.active ? data.active : null;
  var errorHtml = s && s.error ? '<p class="sw-err" role="alert">' + esc(s.error) + "</p>" : "";
  var body = "";
  if (!s || s.loading) {
    body = '<p class="dim" style="margin:12px 0 0">Reading synced swarm state\u2026</p>';
  } else if (!active && !s.error) {
    body = (
      '<div class="sw-empty" style="margin-top:12px">' +
        "<p>No Swarm runs yet. Export a run to get started.</p>" +
      "</div>"
    );
  } else if (active) {
    body = (
      swarmRenderKpis(active) +
      swarmRenderThreads(active.threads) +
      swarmRenderRoster(active.workers) +
      swarmRenderTimeline(active.screenshots) +
      swarmRenderFeed(active.events, active.summary.eventCount)
    );
  }
  return swarmRenderHeader(active, runs, s) + errorHtml + body;
}
var SWARM_REQ_GEN = 0;
var SWARM_HTML = new WeakMap();
function swarmUpdateBadge() {
  if (typeof document === "undefined" || state.view !== "#workflows") return;
  var pill = document.querySelector('#view-workflows .sub-pill[data-subtab="workflows:swarm"]');
  if (!pill) return;
  var s = swarmStateFor();
  var count = s && s.data && Array.isArray(s.data.runs) ? s.data.runs.length : 0;
  var badge = pill.querySelector(".sub-count");
  if (count > 0) {
    if (!badge) {
      badge = document.createElement("span");
      badge.className = "sub-count accent";
      pill.appendChild(badge);
    }
    badge.textContent = String(count);
  } else if (badge && badge.parentNode) {
    badge.parentNode.removeChild(badge);
  }
}
export function mountSwarmOverview() {
  if (SNAPSHOT.configured === false || state.view !== "#workflows") {
    swarmCloseModal();
    return;
  }
  var view = document.getElementById("view-workflows");
  if (!view) return;
  var current = swarmStateFor();
  if ((state.workflowsSubtab || "dag") !== "swarm") {
    swarmCloseModal();
    var staleRoot = document.getElementById("swarm-overview-root");
    if (staleRoot && staleRoot.parentNode) staleRoot.parentNode.removeChild(staleRoot);
    if (!current || (current.digest !== SNAPSHOT.manifestDigest && !current.loading)) {
      ensureSwarm(true, current && current.data && current.data.active && current.data.active.runId);
    }
    swarmUpdateBadge();
    return;
  }
  if (!current || (current.digest !== SNAPSHOT.manifestDigest && !current.loading)) {
    ensureSwarm(true, current && current.data && current.data.active && current.data.active.runId);
    return;
  }
  var root = document.getElementById("swarm-overview-root");
  if (!root) {
    root = document.createElement("section");
    root.id = "swarm-overview-root";
    root.className = "panel sw-panel";
    root.setAttribute("aria-label", "Swarm overview");
    view.appendChild(root);
  }
  var html = renderSwarmOverviewMarkup();
  if (SWARM_HTML.get(root) !== html || !root.firstElementChild) {
    var focusSel = "";
    var active = typeof document !== "undefined" ? document.activeElement : null;
    if (active && root.contains && root.contains(active) && active.getAttribute) {
      var attrs = ["data-swarm-run", "data-swarm-export", "data-swarm-sync", "data-swarm-shot-open"];
      for (var ai = 0; ai < attrs.length; ai++) {
        var val = active.getAttribute(attrs[ai]);
        if (val !== null) {
          var escVal = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(val) : String(val).replace(/["\\]/g, "\\$&");
          focusSel = "[" + attrs[ai] + '="' + escVal + '"]';
          break;
        }
      }
    }
    var prevScroll = root.scrollTop || 0;
    SWARM_HTML.set(root, html);
    root.innerHTML = html;
    if (prevScroll) root.scrollTop = prevScroll;
    if (focusSel && root.querySelector) {
      var nextFocus = root.querySelector(focusSel);
      if (nextFocus && !nextFocus.disabled && typeof nextFocus.focus === "function") {
        nextFocus.focus({ preventScroll: true });
      }
    }
  }
  swarmUpdateBadge();
  swarmSyncModal();
}
export function refreshSwarmOnPoll() {
  if (SNAPSHOT.configured === false || state.view !== "#workflows") return;
  var current = swarmStateFor();
  if (!current || current.loading || current.busy) return;
  var gen = ++SWARM_REQ_GEN;
  var runId = current.data && current.data.active && current.data.active.runId;
  var query = "?swarm=1" + (runId ? "&run=" + encodeURIComponent(runId) : "");
  fetch(swarmUrl(query), { credentials: "include" })
    .then(function (r) { return r.json(); })
    .then(function (body) {
      if (gen !== SWARM_REQ_GEN || state.swarm !== current) return;
      if (body && body.ok) {
        current.data = body;
        current.error = body.issue || "";
      } else {
        current.error = (body && body.errors && body.errors[0]) || "Could not read swarm state.";
      }
      if ((state.workflowsSubtab || "dag") === "swarm") mountSwarmOverview();
      else swarmUpdateBadge();
    })
    .catch(function (e) {
      if (gen !== SWARM_REQ_GEN || state.swarm !== current) return;
      current.error = "Could not read swarm state: " + String((e && e.message) || e);
      if ((state.workflowsSubtab || "dag") === "swarm") mountSwarmOverview();
      else swarmUpdateBadge();
    });
}
function ensureSwarm(force, runId) {
  if (SNAPSHOT.configured === false) return;
  var prev = swarmStateFor();
  if (!force && prev && !runId) return;
  var gen = ++SWARM_REQ_GEN;
  var squad = SNAPSHOT.squad.id;
  var query = "?swarm=1" + (runId ? "&run=" + encodeURIComponent(runId) : "");
  // A failed switch must never leave the previous run eligible for Sync.
  var pending = prev && prev.data ? { runs: prev.data.runs, active: null } : null;
  var next = { squad: squad, digest: SNAPSHOT.manifestDigest, loading: true, busy: "", error: "", data: pending, modalShotId: "" };
  state.swarm = next;
  if ((state.workflowsSubtab || "dag") === "swarm") mountSwarmOverview();
  fetch(swarmUrl(query), { credentials: "include" })
    .then(function (r) { return r.json(); })
    .then(function (body) {
      if (gen !== SWARM_REQ_GEN || state.swarm !== next) return;
      next.loading = false;
      if (body && body.ok) {
        next.data = body;
        next.error = body.issue || "";
      } else next.error = (body && body.errors && body.errors[0]) || "Could not read swarm state.";
      if ((state.workflowsSubtab || "dag") === "swarm") mountSwarmOverview();
      else swarmUpdateBadge();
    })
    .catch(function (e) {
      if (gen !== SWARM_REQ_GEN || state.swarm !== next) return;
      next.loading = false;
      next.error = "Could not read swarm state: " + String((e && e.message) || e);
      if ((state.workflowsSubtab || "dag") === "swarm") mountSwarmOverview();
      else swarmUpdateBadge();
    });
}
function runSwarmAction(kind) {
  var s = swarmStateFor();
  if (s && (s.busy || s.loading)) return;
  var active = swarmActiveRun();
  if (kind === "sync" && (!active || !active.canSync)) return;
  var squad = SNAPSHOT.squad.id;
  if (!s) {
    s = { squad: squad, digest: SNAPSHOT.manifestDigest, loading: false, busy: "", error: "", data: null, modalShotId: "" };
    state.swarm = s;
  }
  s.busy = kind;
  s.error = "";
  mountSwarmOverview();
  var workflows = (SNAPSHOT.manifest && SNAPSHOT.manifest.workflows) || [];
  var selected = workflows[workflowPickedIndex(workflows)];
  var args = kind === "export"
    ? (selected ? { workflowId: selected.id } : {})
    : { runId: active.runId };
  post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: kind === "export" ? "swarm-export" : "swarm-sync", args: args }, "work")
    .then(function (reply) {
      if (state.swarm !== s || SNAPSHOT.squad.id !== squad) return;
      s.busy = "";
      if (!reply || !reply.ok) {
        s.error = (reply && reply.errors && reply.errors.join("; ")) || "Swarm action failed.";
      } else {
        if (reply.swarm) {
          s.data = reply.swarm;
          s.error = reply.swarm.issue || "";
        }
        if (typeof toast === "function") toast(kind === "export" ? "Exported Swarm run " + reply.runId + "." : "Synced Swarm run " + active.runId + ".", "ok");
      }
      mountSwarmOverview();
    })
    .catch(function (e) {
      if (state.swarm !== s || SNAPSHOT.squad.id !== squad) return;
      s.busy = "";
      s.error = "Swarm action failed: " + String((e && e.message) || e);
      mountSwarmOverview();
    });
}
function swarmOpenModal(shotId, triggerEl) {
  var s = swarmStateFor();
  var active = swarmActiveRun();
  if (!s || !active || !active.screenshots) return;
  var found = null;
  for (var i = 0; i < active.screenshots.length; i++) {
    if (active.screenshots[i].id === shotId) { found = active.screenshots[i]; break; }
  }
  if (!found) return;
  s.modalShotId = shotId;
  s.modalReturn = triggerEl || document.activeElement;
  swarmSyncModal();
  var closeBtn = document.querySelector("#swarm-shot-modal [data-swarm-shot-close]");
  if (closeBtn) closeBtn.focus();
}
function swarmCloseModal() {
  var s = swarmStateFor();
  var modal = document.getElementById("swarm-shot-modal");
  if (modal && modal.open) modal.close();
  if (!s) return;
  var hadShot = !!s.modalShotId;
  var back = s.modalReturn;
  var triggerId = back && typeof back.getAttribute === "function" ? back.getAttribute("data-swarm-shot-open") : null;
  s.modalShotId = "";
  s.modalReturn = null;
  if (!hadShot || state.view !== "#workflows" || state.workflowsSubtab !== "swarm" || !triggerId) return;
  var escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function"
    ? CSS.escape(triggerId)
    : String(triggerId).replace(/["\\]/g, "\\$&");
  if (!back || !document.body.contains(back)) back = document.querySelector('[data-swarm-shot-open="' + escaped + '"]');
  if (back) back.focus();
}
function swarmStepModal(delta) {
  var s = swarmStateFor();
  var active = swarmActiveRun();
  if (!s || !s.modalShotId || !active || !active.screenshots || active.screenshots.length < 2) return;
  var list = active.screenshots;
  var idx = -1;
  for (var i = 0; i < list.length; i++) if (list[i].id === s.modalShotId) { idx = i; break; }
  if (idx < 0) return;
  var next = list[(idx + delta + list.length) % list.length];
  s.modalShotId = next.id;
  swarmSyncModal();
  var control = document.querySelector(delta < 0 ? "#swarm-shot-modal [data-swarm-shot-prev]" : "#swarm-shot-modal [data-swarm-shot-next]");
  if (control) control.focus();
}
function swarmSyncModal() {
  var s = swarmStateFor();
  var active = swarmActiveRun();
  var existing = document.getElementById("swarm-shot-modal");
  if (!s || !s.modalShotId || !active || !active.screenshots) {
    if (existing && existing.open) existing.close();
    return;
  }
  var list = active.screenshots;
  var idx = -1;
  for (var i = 0; i < list.length; i++) if (list[i].id === s.modalShotId) { idx = i; break; }
  if (idx < 0) {
    swarmCloseModal();
    return;
  }
  var shot = list[idx];
  if (!existing) {
    existing = document.createElement("dialog");
    existing.id = "swarm-shot-modal";
    existing.setAttribute("role", "dialog");
    existing.setAttribute("aria-modal", "true");
    existing.setAttribute("aria-labelledby", "swarm-shot-modal-title");
    existing.addEventListener("cancel", function (ev) { ev.preventDefault(); swarmCloseModal(); });
    document.body.appendChild(existing);
  }
  var src = shot.available ? swarmShotSrc(shot.url) : "";
  var contentKey = [s.squad, active.runId, shot.id, src, shot.caption].join("\u0000");
  if (existing.open && existing.dataset.shotKey === contentKey) return;
  existing.dataset.shotKey = contentKey;
  var when = swarmShortTime(shot.time);
  var meta = "#" + shot.seq + " \u00B7 " + swarmWorkerDisplayName(shot.agent) + (when ? " \u00B7 " + when : "") + " \u00B7 " + (idx + 1) + " of " + list.length;
  var media = src ? '<img src="' + esc(src) + '" alt="' + esc(shot.caption) + '">' : '<p class="dim">Screenshot preview is unavailable.</p>';
  existing.innerHTML = (
    '<div class="sw-modal-box">' +
      '<div class="sw-modal-head">' +
        '<div><h3 class="sw-modal-title" id="swarm-shot-modal-title">' + esc(shot.caption) + '</h3><p class="sw-modal-meta">' + esc(meta) + "</p></div>" +
        '<button type="button" class="btn ghost sm" data-swarm-shot-close="1" aria-label="Close preview">Close</button>' +
      "</div>" +
      '<div class="sw-modal-img-wrap">' + media + "</div>" +
      '<div class="sw-modal-foot">' +
        '<span class="dim">' + esc(list.length > 1 ? "Use arrow keys to step through captures, or Esc to close." : "Press Esc to close.") + "</span>" +
        (list.length > 1
          ? '<div class="sw-actions"><button type="button" class="btn ghost sm" data-swarm-shot-prev="1">Previous</button><button type="button" class="btn ghost sm" data-swarm-shot-next="1">Next</button></div>'
          : "") +
      "</div>" +
    "</div>"
  );
  if (!existing.open) existing.showModal();
}
document.addEventListener("click", function (ev) {
  var t = ev.target && ev.target.closest ? ev.target : null;
  if (!t) return;
  if (t.closest("[data-swarm-export]")) { runSwarmAction("export"); return; }
  if (t.closest("[data-swarm-sync]")) { runSwarmAction("sync"); return; }
  var open = t.closest("[data-swarm-shot-open]");
  if (open) { swarmOpenModal(open.getAttribute("data-swarm-shot-open"), open); return; }
  if (t.closest("[data-swarm-shot-close]")) { swarmCloseModal(); return; }
  if (t.closest("[data-swarm-shot-prev]")) { swarmStepModal(-1); return; }
  if (t.closest("[data-swarm-shot-next]")) { swarmStepModal(1); return; }
  if (ev.target.id === "swarm-shot-modal") { swarmCloseModal(); return; }
});
document.addEventListener("change", function (ev) {
  if (ev.target && ev.target.matches && ev.target.matches("[data-swarm-run]")) {
    ensureSwarm(true, ev.target.value);
  }
});
document.addEventListener("keydown", function (ev) {
  var s = swarmStateFor();
  if (!s || !s.modalShotId) return;
  if (ev.key === "Escape") { ev.preventDefault(); swarmCloseModal(); }
  else if (ev.key === "ArrowLeft") { ev.preventDefault(); swarmStepModal(-1); }
  else if (ev.key === "ArrowRight") { ev.preventDefault(); swarmStepModal(1); }
});
