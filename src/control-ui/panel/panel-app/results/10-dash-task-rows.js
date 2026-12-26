import { compareStamps } from "../../../../tab-rules/compare-stamps.js";
import { SNAPSHOT, ago, esc, faceMarkup, fmtTokens, state } from "../core/01-squad-query.js";
import { guardEvents } from "../forms/02b-preserved-work-task.js";
import { displayNameOf } from "../journey/03-card-retry-button.js";
import { findMember, memberLive } from "../squad/04b-empty-catalog.js";
import { roleLineOf } from "../squad/05-member-status.js";
import { firstClassIds } from "../squad/05b-away-recap-markup.js";
import { dashIsStatusSeries, dashStatusBar, dashStatusPill, dashTileWords } from "../forms/09b-restyle-card-markup.js";
import { agoSaid, statTileMarkup } from "./10a-render-roi-strip.js";
import { post, progressMarkup } from "../core/11-read-form.js";
import { poll, render } from "../drawers/12-first-drawer-control.js";
import { ensureRecords, recordsFor } from "../views/15-records.js";
/** Current tasks as the Right now rows: face, title, member, status pill and age, no buttons. */
function dashTaskRows(rows) {
  var html = '<div class="frows">';
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var owner = findMember(r.member) || { id: r.member };
    html +=
      '<div class="frow"><div class="frow-main"><span class="face avatar sm">' + faceMarkup(owner) + "</span>" +
      '<span class="ftitle">' + esc(r.title) + "</span>" +
      '<span class="fwho">· ' + esc(displayNameOf(r.member)) + "</span>" +
      '<span class="fgap"></span>' + dashStatusPill(r.status) +
      '<span class="age">' + esc(r.age) + "</span></div></div>";
  }
  return html + "</div>";
}
/** One resolved tile (not a number) from state.live.dashboards, rendered by its kind. Every string that
 * could carry manifest-, dashboard-, or agent-authored text goes through esc(). */
function renderTile(tile) {
  var noteHtml = tile.note ? '<p class="dim tnote">' + esc(tile.note) + "</p>" : "";
  var body = "";
  if (tile.kind === "table") {
    var rows = tile.rows || [];
    if (!rows.length) {
      body = '<p class="dim">No data</p>';
    } else if (rows[0].member !== undefined && rows[0].title !== undefined && rows[0].status !== undefined && rows[0].age !== undefined) {
      body = dashTaskRows(rows);
    } else {
      var cols = [];
      for (var k in rows[0]) cols.push(k);
      var head = "";
      for (var ci = 0; ci < cols.length; ci++) head += "<th>" + esc(cols[ci]) + "</th>";
      var bodyRows = "";
      for (var ri = 0; ri < rows.length; ri++) {
        var cells = "";
        for (var cj = 0; cj < cols.length; cj++) cells += "<td>" + esc(rows[ri][cols[cj]]) + "</td>";
        bodyRows += "<tr>" + cells + "</tr>";
      }
      body = '<table class="hs"><thead><tr>' + head + "</tr></thead><tbody>" + bodyRows + "</tbody></table>";
    }
  } else if (tile.kind === "spark") {
    var sSeries = tile.series || [];
    var sw = 120, sh = 28, smax = 1;
    for (var si = 0; si < sSeries.length; si++) if (sSeries[si].value > smax) smax = sSeries[si].value;
    var pts = "";
    for (var pi = 0; pi < sSeries.length; pi++) {
      var px = sSeries.length > 1 ? (pi / (sSeries.length - 1)) * sw : sw / 2;
      var py = sh - (sSeries[pi].value / smax) * sh;
      pts += (pts ? " " : "") + px.toFixed(1) + "," + py.toFixed(1);
    }
    body = sSeries.length
      ? '<svg viewBox="0 0 ' + sw + " " + sh + '" width="100%" height="' + sh + '"><polyline points="' +
        esc(pts) + '" fill="none" stroke="var(--gold)" stroke-width="2"></polyline></svg>'
      : '<p class="dim">No data</p>';
  } else {
    // bars
    var bSeries = tile.series || [];
    if (!bSeries.length) {
      body = '<p class="dim">No data</p>';
    } else if (dashIsStatusSeries(bSeries)) {
      body = dashStatusBar(bSeries);
    } else {
      var bmax = 1;
      for (var bi = 0; bi < bSeries.length; bi++) if (bSeries[bi].value > bmax) bmax = bSeries[bi].value;
      var barsHtml = "";
      for (var bj = 0; bj < bSeries.length; bj++) {
        var pct = Math.round((100 * bSeries[bj].value) / bmax);
        barsHtml +=
          '<div class="dbar-row"><span class="dbar-label">' + esc(bSeries[bj].label) + "</span>" +
          '<div class="dbar-track"><div class="dbar-fill" style="width:' + pct + '%"></div></div>' +
          '<span class="dbar-value">' + esc(bSeries[bj].value) + "</span></div>";
      }
      body = '<div class="dbars">' + barsHtml + "</div>";
    }
  }
  return '<div class="tile-d"><h3>' + esc(tile.title) + "</h3>" + body + noteHtml + "</div>";
}

/** The resolved dashboard matching id from the latest live poll, else null while still loading. */
function findResolvedDashboard(id) {
  var live = state.live && state.live.dashboards;
  if (!live) return null;
  for (var i = 0; i < live.length; i++) {
    if (live[i].id === id) return live[i];
  }
  return null;
}

export function renderDashboards(designerHtml, expanded) {
  // Only the manifest's enabled dashboards: those are the ones the live poll resolves tiles for.
  var defs = SNAPSHOT.dashboardsEnabled || [];
  var designer = designerHtml || "";
  if (!defs.length) return designer;
  var validTab = false;
  for (var i = 0; i < defs.length; i++) if (defs[i].id === state.dashboardTab) validTab = true;
  if (!validTab) state.dashboardTab = defs[0].id;
  var tabsHtml = "";
  for (var t = 0; t < defs.length; t++) {
    var d = defs[t];
    var cls = "tab" + (d.id === state.dashboardTab ? " on" : "");
    tabsHtml += '<span class="' + cls + '" data-dashtab="' + esc(d.id) + '">' + esc(d.label) + "</span>";
  }
  var resolved = findResolvedDashboard(state.dashboardTab);
  var tilesHtml;
  if (!resolved) {
    tilesHtml = progressMarkup("live-dash", "Loading the dashboard", true);
  } else {
    var stats = "";
    var notes = "";
    var rest = "";
    for (var ti = 0; ti < resolved.tiles.length; ti++) {
      var tile = resolved.tiles[ti];
      if (tile.kind !== "number") {
        rest += renderTile(tile);
        continue;
      }
      var words = dashTileWords(tile);
      stats += statTileMarkup(words.value, words.label);
      if (tile.note) notes += '<p class="dim tnote">' + esc(words.label + ": " + tile.note) + "</p>";
    }
    tilesHtml = (stats ? '<div class="bstats dstats">' + stats + "</div>" : "") + notes + (rest ? '<div class="dtiles">' + rest + "</div>" : "");
  }
  // On the dedicated Dashboards sub-tab, always show the panel expanded; otherwise keep single-dashboard disclosure behavior.
  if (defs.length === 1 && !expanded) {
    return (
      '<details class="panel dashboards" data-keep="dashboards"><summary><span class="dsum">Dashboards</span><span class="dim">' + esc(defs[0].label) + "</span></summary>" +
      tilesHtml + designer + "</details>"
    );
  }
  if (defs.length === 1) {
    return (
      '<section class="panel dashboards"><h2>Dashboards · <span class="dim">' + esc(defs[0].label) + "</span></h2>" +
      tilesHtml + designer + "</section>"
    );
  }
  return (
    '<section class="panel dashboards"><h2>Dashboards</h2>' +
    '<div class="dtabs">' + tabsHtml + "</div>" + tilesHtml + designer + "</section>"
  );
}
export function newDashboardDesigner() {
  return { prompt: "", busy: false, status: "", error: "" };
}
/** Compact prompt bar to ask the coordinator to design a new dashboard. */
export function renderDashboardDesigner(inputId) {
  var designer = state.dashboardDesigner;
  var msg = designer.error
    ? '<p class="dash-designer-status err" role="status" aria-live="polite">' + esc(designer.error) + "</p>"
    : designer.status
      ? '<p class="dash-designer-status ok" role="status" aria-live="polite">' + esc(designer.status) + "</p>"
      : "";
  return (
    '<section class="panel dash-designer">' +
    '<div class="dash-designer-head">' +
    '<label class="dash-designer-label" for="' + inputId + '">Want a different dashboard?</label>' +
    "</div>" +
    '<div class="dash-designer-row">' +
    '<input id="' + inputId + '" type="text" class="dash-designer-input" data-dashboard-prompt="1" ' +
    'placeholder="Unleash your creativity and design your ideal dashboard" ' +
    'value="' + esc(designer.prompt) + '"' + (designer.busy ? " disabled" : "") + ">" +
    '<button type="button" class="btn primary" data-dashboard-design="1"' + (designer.busy ? " disabled" : "") + ">Design dashboard</button>" +
    "</div>" + msg + "</section>"
  );
}
export async function submitDashboardDesign(control) {
  var designer = state.dashboardDesigner;
  if (designer.busy) return;
  var prompt = designer.prompt.trim();
  if (!prompt) {
    var input = control.closest(".dash-designer")?.querySelector("[data-dashboard-prompt]");
    if (input && input.focus) input.focus();
    return;
  }
  designer.busy = true;
  designer.error = "";
  designer.status = "Sending design brief to the coordinator…";
  render();
  var body = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "dashboard-design", args: { prompt: prompt } }, "dashboard");
  if (designer !== state.dashboardDesigner) return;
  designer.busy = false;
  if (!body || !body.ok) {
    designer.status = "";
    designer.error = (body && body.errors && body.errors.join("; ")) || "Could not dispatch dashboard design request.";
    render();
    return;
  }
  designer.prompt = "";
  designer.error = "";
  designer.status = body.started === false && body.startError
    ? "Design card saved. Could not start: " + body.startError
    : "Design card sent to " + (body.coordinatorId || "the coordinator") + ".";
  render();
  void poll();
}

// ---------------------------------------------------------------------------------------------
// RESULTS view. compareStamps comes from src/tab-rules/compare-stamps.ts, the same rule
// 'clawsquads ledger compare' runs, so the panel and the CLI never disagree.

/** The before/after panel for one member's stamps (oldest .. newest): "" below 2 stamps, else the
 * oldest vs. the newest rendered as deltas with the verdict word. */
export function renderStampCompare(stamps) {
  if (!stamps || stamps.length < 2) return "";
  var before = stamps[0];
  var after = stamps[stamps.length - 1];
  var cmp = compareStamps(before, after);
  var costText = cmp.costPerRun == null ? "" : (cmp.costPerRun >= 0 ? "+$" : "-$") + Math.abs(cmp.costPerRun).toFixed(4);
  var sign = function (n) { return n >= 0 ? "+" : ""; };
  return (
    '<div class="compare"><h3>Before / after · <span class="verdict-' + esc(cmp.verdict) + '">' + esc(cmp.verdict.toUpperCase()) + "</span></h3>" +
    '<div class="dbars">' +
    '<div class="dbar-row"><span class="dbar-label">Success rate</span><span class="dbar-value">' + sign(cmp.successRate) + cmp.successRate.toFixed(1) + " pts</span></div>" +
    '<div class="dbar-row"><span class="dbar-label">Tokens a card</span><span class="dbar-value">' + (cmp.tokensPerRun >= 0 ? "+" : "-") + esc(fmtTokens(Math.round(Math.abs(cmp.tokensPerRun)))) + "</span></div>" +
    (costText ? '<div class="dbar-row"><span class="dbar-label">Cost a card</span><span class="dbar-value">' + esc(costText) + "</span></div>" : "") +
    '<div class="dbar-row"><span class="dbar-label">Typical time</span><span class="dbar-value">' + (Math.abs(cmp.medianDurationMs) < 1000 ? "no change" : (cmp.medianDurationMs >= 0 ? "+" : "-") + esc(durationWords(Math.abs(cmp.medianDurationMs)))) + "</span></div>" +
    "</div></div>"
  );
}

/** This member's ledger summary row, or null while the ledger block is unavailable or has none
 * for this member yet. */
function ledgerMemberSummary(id) {
  if (!state.live || !state.live.ledger || !state.live.ledger.ok) return null;
  var members = state.live.ledger.data.summary.members;
  for (var i = 0; i < members.length; i++) if (members[i].member === id) return members[i];
  return null;
}
/** This member's bounded stamp history (oldest .. newest), or []. */
export function ledgerStampsFor(id) {
  if (!state.live || !state.live.ledger || !state.live.ledger.ok) return [];
  return (state.live.ledger.data.stamps && state.live.ledger.data.stamps[id]) || [];
}

/** A duration in plain words: "under a second", "42 s", "14 min", "1 h 30 min". */
export function durationWords(ms) {
  var total = Math.floor((Number(ms) || 0) / 1000);
  if (total < 1) return "under a second";
  if (total < 60) return total + " s";
  var min = Math.floor(total / 60);
  if (min < 60) return min + " min";
  var rest = min % 60;
  return Math.floor(min / 60) + " h" + (rest ? " " + rest + " min" : "");
}
/** The squad's last-30-days totals over every ledger member: runs, finished runs and tokens. */
export function resultsTotals() {
  var out = { runs: 0, done: 0, tokens: 0 };
  var members = state.live && state.live.ledger && state.live.ledger.ok ? state.live.ledger.data.summary.members : [];
  for (var i = 0; i < members.length; i++) {
    var s = members[i];
    out.runs += s.runs || 0;
    out.done += s.completed || 0;
    out.tokens += typeof s.tokens === "number" ? s.tokens : (s.tokensPerRun || 0) * (s.runs || 0);
  }
  return out;
}
/** Sums 30-day session usage across all first-class members (includes direct chat, CLI, background, and card runs). */
function resultsSessionSummary() {
  var out = { tokens: 0, activeMembers: 0 };
  if (typeof firstClassIds !== "function" || typeof memberLive !== "function") return out;
  var ids = firstClassIds();
  for (var i = 0; i < ids.length; i++) {
    var u = memberLive(ids[i]).u;
    if (u && u.tokens30d > 0) {
      out.tokens += u.tokens30d;
      out.activeMembers++;
    }
  }
  return out;
}
/** Extracts a single `<figure class="viz" data-viz="<id>">...</figure>` block from server-rendered Records HTML. */
function extractRecordsVizFigure(html, vizId) {
  if (!html || typeof html !== "string") return "";
  var marker = '<figure class="viz" data-viz="' + vizId + '">';
  var start = html.indexOf(marker);
  if (start < 0) return "";
  var end = html.indexOf("</figure>", start);
  if (end < 0) return "";
  return html.slice(start, end + 9);
}
/** Client-side SVG chart mirroring token-charts.ts for all-session tokens by member (30d) using --viz-* tokens. */
function resultsSessionTokensChart() {
  if (typeof firstClassIds !== "function" || typeof memberLive !== "function") return "";
  var ids = firstClassIds();
  var rows = [];
  for (var i = 0; i < ids.length; i++) {
    var id = ids[i];
    var u = memberLive(id).u;
    if (!u || !(u.tokens30d > 0)) continue;
    var m = findMember(id) || { id: id };
    rows.push({ label: displayNameOf(id), tokens: u.tokens30d, tone: m.tier === "coordinator" ? "s1" : "s3" });
  }
  if (!rows.length) return "";
  rows.sort(function (a, b) { return b.tokens - a.tokens || (a.label < b.label ? -1 : 1); });
  var total = rows.reduce(function (sum, r) { return sum + r.tokens; }, 0);
  var max = rows[0].tokens || 1;
  var labelW = 150, valueW = 90, rowH = 28, barH = 16, chartW = 720;
  var plot = chartW - labelW - valueW;
  var marks = "";
  var tableRows = "";
  for (var ri = 0; ri < rows.length; ri++) {
    var row = rows[ri];
    var top = ri * rowH;
    var y = top + (rowH - barH) / 2;
    var mid = y + barH / 2;
    var w = Math.max(4, Math.round((row.tokens / max) * plot * 10) / 10);
    var tip = row.label + ": " + Math.round(row.tokens).toLocaleString("en-US") + " tokens";
    var shortLbl = row.label.length > 20 ? row.label.slice(0, 19) + "…" : row.label;
    marks +=
      '<rect class="viz-hit" x="0" y="' + top + '" width="' + chartW + '" height="' + rowH + '" data-tip="' + esc(tip) + '"/>' +
      '<text class="viz-label" x="' + (labelW - 8) + '" y="' + mid + '" text-anchor="end" dominant-baseline="central">' + esc(shortLbl) + "</text>" +
      '<rect class="viz-mark viz-' + row.tone + '" x="' + labelW + '" y="' + y + '" width="' + w + '" height="' + barH + '" rx="4" data-tip="' + esc(tip) + '"/>' +
      '<text class="viz-value" x="' + (labelW + w + 8) + '" y="' + mid + '" dominant-baseline="central">' + esc(fmtTokens(row.tokens)) + "</text>";
    tableRows += '<tr><th scope="row">' + esc(row.label) + '</th><td class="num">' + esc(Math.round(row.tokens).toLocaleString("en-US")) + "</td></tr>";
  }
  marks += '<line class="viz-axis" x1="' + labelW + '" y1="0" x2="' + labelW + '" y2="' + (rows.length * rowH) + '"/>';
  var title = rows.length === 1
    ? rows[0].label + " used " + fmtTokens(total) + " tokens (all sessions)"
    : rows[0].label + " used the most tokens: " + fmtTokens(rows[0].tokens) + " of " + fmtTokens(total);
  return (
    '<figure class="viz" data-viz="session-tokens-by-member"><figcaption><b class="viz-title">' + esc(title) + "</b>" +
    '<span class="viz-note">All sessions (direct chat, CLI, background, and board cards) in the last 30 days.</span></figcaption>' +
    '<div class="viz-legend"><span class="viz-key"><i class="viz-sw viz-s1"></i>Coordinator</span><span class="viz-key"><i class="viz-sw viz-s3"></i>Specialist</span></div>' +
    '<svg class="viz-svg" viewBox="0 0 ' + chartW + " " + (rows.length * rowH) + '" role="img" aria-label="' + esc(title) + '">' + marks + "</svg>" +
    '<details class="viz-data" data-keep="viz-session-tokens-by-member"><summary>Table</summary>' +
    '<table class="viz-table"><thead><tr><th scope="col">Member</th><th scope="col" class="num">Tokens</th></tr></thead><tbody>' + tableRows +
    '<tr><th scope="row">Total</th><td class="num">' + esc(Math.round(total).toLocaleString("en-US")) + "</td></tr></tbody></table></details></figure>"
  );
}
/** Client-side SVG segmented routing bar mirroring share-charts.ts's routingChart when Records has no card-run routing chart. */
function resultsRoutingFallbackChart() {
  var ledger = state.live && state.live.ledger && state.live.ledger.ok ? state.live.ledger.data : null;
  var routing = ledger && ledger.summary && ledger.summary.routing ? ledger.summary.routing : null;
  if (!routing) return "";
  var local = Math.max(0, Number(routing.localTokens) || 0);
  var cloud = Math.max(0, Number(routing.cloudTokens) || 0);
  var unknown = Math.max(0, Number(routing.unknownTokens) || 0);
  var whole = local + cloud + unknown;
  if (!(whole > 0)) return "";
  var localPct = Math.round((100 * local) / whole);
  var cloudPct = Math.round((100 * cloud) / whole);
  var unknownPct = Math.max(0, 100 - localPct - cloudPct);
  var parts = [
    { tone: "s3", label: "Local", value: local, pct: localPct },
    { tone: "s7", label: "Cloud", value: cloud, pct: cloudPct },
    { tone: "rest", label: "Model not recorded", value: unknown, pct: unknownPct },
  ].filter(function (p) { return p.value > 0; });
  var segs = parts.map(function (p) {
    return '<i class="viz-mark viz-' + p.tone + '" style="flex-grow:' + p.value + '" data-tip="' + esc(p.label + ": " + fmtTokens(p.value) + " tokens · " + p.pct + "%") + '"></i>';
  }).join("");
  var legend = parts.map(function (p) {
    return '<span class="viz-key"><i class="viz-sw viz-' + p.tone + '"></i>' + esc(p.label) + "<b>" + esc(fmtTokens(p.value) + " · " + p.pct + "%") + "</b></span>";
  }).join("");
  var tableRows = parts.map(function (p) {
    return '<tr><th scope="row">' + esc(p.label) + '</th><td class="num">' + esc(Math.round(p.value).toLocaleString("en-US")) + '</td><td class="num">' + p.pct + "%</td></tr>";
  }).join("");
  var title = localPct + "% of tokens ran on local models";
  return (
    '<figure class="viz" data-viz="routing"><figcaption><b class="viz-title">' + esc(title) + "</b>" +
    '<span class="viz-note">Tokens by where the model ran, in the last 30 days.</span></figcaption>' +
    '<div class="viz-legend">' + legend + "</div>" +
    '<div class="viz-seg" role="img" aria-label="' + esc(title) + '">' + segs + "</div>" +
    '<details class="viz-data" data-keep="viz-routing"><summary>Table</summary>' +
    '<table class="viz-table"><thead><tr><th scope="col">Model</th><th scope="col" class="num">Tokens</th><th scope="col" class="num">Share</th></tr></thead><tbody>' + tableRows + "</tbody></table></details></figure>"
  );
}
/** Embeds server-rendered SVG charts (`tokensByDayChart`, `tokensByMemberChart`, `routingChart` from `?records=1`) directly inside Results,
 * falling back to session-scoped `--viz-*` SVG charts when no board card runs exist yet. */
export function resultsChartsMarkup() {
  if (typeof ensureRecords === "function" && typeof state !== "undefined" && state.view === "#results") {
    var live = state.live;
    var ledger = live?.ledger?.ok ? live.ledger.data.summary : null;
    var finished = live?.cards?.ok ? live.cards.data.finished : null;
    ensureRecords(false, JSON.stringify([ledger, finished]));
  }
  var rec = typeof recordsFor === "function" ? recordsFor() : null;
  var recHtml = rec && !rec.loading && !rec.error && rec.html ? rec.html : "";
  var byDay = extractRecordsVizFigure(recHtml, "tokens-by-day");
  var byMember = extractRecordsVizFigure(recHtml, "tokens-by-member");
  var routing = extractRecordsVizFigure(recHtml, "routing") || resultsRoutingFallbackChart();
  var sessionChart = resultsSessionTokensChart();
  var memberChart = byMember || sessionChart;
  var parts = [];
  if (routing) parts.push(routing);
  if (memberChart) parts.push(memberChart);
  if (byDay) parts.push(byDay);
  if (!parts.length) return "";
  return '<div class="res-charts" aria-label="Usage charts">' + parts.join("") + "</div>";
}
/** The RESULTS hero: separates All Sessions (30d) from Board Card Runs (30d) so active direct/chat sessions are never mislabeled as zero activity. */
export function resultsHeroMarkup(t) {
  var session = typeof resultsSessionSummary === "function" ? resultsSessionSummary() : { tokens: 0, activeMembers: 0 };
  if (!t.runs) {
    if (session.tokens > 0) {
      return (
        '<section class="res-dual" aria-label="30-day activity scope">' +
        '<div class="res-scope"><span class="res-scope-label">All Sessions (30d)</span>' +
        '<b class="res-scope-val">' + esc(fmtTokens(Math.round(session.tokens))) + ' tokens</b>' +
        '<p class="res-scope-note">Across ' + session.activeMembers + (session.activeMembers === 1 ? " active member" : " active members") + " — includes direct chat, CLI, background, and card runs.</p></div>" +
        '<div class="res-scope"><span class="res-scope-label">Board Card Runs (30d)</span>' +
        '<b class="res-scope-val muted">0 card runs</b>' +
        '<p class="res-scope-note">Direct and chat sessions aren\'t counted as board card runs. Start a workflow or give a card to track per-card metrics.</p></div>' +
        "</section>"
      );
    }
    return '<section class="res-hero"><p class="res-line dim">No finished runs in the last 30 days. Results appear here when a member finishes a card.</p></section>';
  }
  var stopped = t.runs - t.done;
  var blockedN = guardEvents().length;
  var bar =
    '<div class="res-bar" role="img" aria-label="' + esc(t.done + " of " + t.runs + " finished") + '">' +
    (t.done ? '<i class="lime" style="flex-grow:' + t.done + '"></i>' : "") +
    (stopped ? '<i class="hot" style="flex-grow:' + stopped + '"></i>' : "") + "</div>";
  var facts =
    '<div class="res-facts"><span><b>' + esc(fmtTokens(Math.round(t.tokens))) + "</b> tokens</span>" +
    (stopped ? "<span><b>" + stopped + "</b> stopped</span>" : "") +
    (blockedN ? "<span><b>" + blockedN + "</b> blocked by OpenShell</span>" : "") + "</div>";
  var extraScope = session.tokens > t.tokens
    ? '<p class="res-cap">All sessions (including direct chat &amp; background turns): <b>' + esc(fmtTokens(Math.round(session.tokens))) + "</b> tokens across " + session.activeMembers + (session.activeMembers === 1 ? " member" : " members") + ".</p>"
    : "";
  return (
    '<section class="res-hero"><p class="res-line"><b>' + t.done + " of " + t.runs + "</b> runs finished in the last 30 days.</p>" + bar + facts +
    '<p class="res-cap">A run is one card a member worked. It finishes when the member hands the card in, before your review.</p>' + extraScope + "</section>"
  );
}
/** The cards the squad finished, newest first: who did it, how long it ran and when it landed; each opens its card.
 * Six until Show all; nothing while no card is done. */
export function resultsFinishedMarkup() {
  var list = state.live && state.live.cards && state.live.cards.ok ? state.live.cards.data.list || [] : [];
  var done = [];
  for (var i = 0; i < list.length; i++) if (list[i].status === "done") done.push(list[i]);
  if (!done.length) return "";
  done.sort(function (a, b) { return (b.completedAt || b.updatedAt) - (a.completedAt || a.updatedAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0); });
  var shown = state.showAllFinished ? done : done.slice(0, 6);
  var now = Date.now();
  var rows = "";
  for (var k = 0; k < shown.length; k++) {
    var c = shown[k];
    var owner = c.agentId ? findMember(c.agentId) || { id: c.agentId } : null;
    var took = c.startedAt && c.completedAt >= c.startedAt ? "took " + durationWords(c.completedAt - c.startedAt) : "";
    rows +=
      '<button type="button" class="fin-row" data-card="' + esc(c.id) + '">' +
      '<span class="face avatar sm">' + (owner ? faceMarkup(owner) : "") + "</span>" +
      '<span class="fin-title">' + esc(c.title || c.id) + "</span>" +
      '<span class="fin-who">' + esc(c.agentId ? displayNameOf(c.agentId) : "Unassigned") + "</span>" +
      '<span class="fin-took">' + esc(took) + "</span>" +
      '<span class="fin-when">' + esc(agoSaid(c.completedAt || c.updatedAt, now)) + "</span></button>";
  }
  var toggle = done.length > 6
    ? '<button type="button" class="quiet" data-toggle-finished="1">' + (state.showAllFinished ? "Show fewer" : "Show all " + done.length) + "</button>"
    : "";
  return (
    '<section class="panel fin" aria-label="Done cards"><h2>Done cards <span class="count">' + done.length + "</span></h2>" +
    '<div class="fin-rows">' + rows + "</div>" + toggle + "</section>"
  );
}
/** One row per member: the runs it finished and stopped, what a run takes it in tokens, time and tool calls, and its
 * 30-day usage as a bar against the busiest member. A cost column and line appear only when the host reports cost;
 * nothing while no member has a run or usage. */
export function renderResultsTable() {
  var ids = firstClassIds();
  var maxTokens = 1;
  var showCost = false;
  for (var t = 0; t < ids.length; t++) {
    var u0 = memberLive(ids[t]).u;
    if (u0 && u0.tokens30d > maxTokens) maxTokens = u0.tokens30d;
    var s0 = ledgerMemberSummary(ids[t]);
    if (s0 && s0.runs && typeof s0.costPerRun === "number") showCost = true;
  }
  var rows = "";
  var totalCost = 0;
  var costKnown = ids.length > 0;
  var any = false;
  var anyCardRuns = false;
  var anySessionTokens = false;
  for (var i = 0; i < ids.length; i++) {
    var id = ids[i];
    var m = findMember(id) || { id: id };
    var s = ledgerMemberSummary(id);
    var has = !!(s && s.runs);
    if (has) anyCardRuns = true;
    var u = memberLive(id).u;
    if (u && u.tokens30d > 0) anySessionTokens = true;
    if (has || u) any = true;
    var pct = u ? Math.round((100 * u.tokens30d) / maxTokens) : 0;
    var sub = roleLineOf(id);
    if (!u || u.cost30d == null) costKnown = false;
    else totalCost += u.cost30d;
    rows +=
      '<tr><th scope="row"><span class="face avatar sm">' + faceMarkup(m) + '</span><span class="rt-who"><span class="rt-name">' + esc(displayNameOf(id)) + "</span>" +
      (sub ? '<span class="rt-role">' + esc(sub) + "</span>" : "") + "</span></th>" +
      '<td class="num">' + (has ? s.completed : "—") + "</td>" +
      '<td class="num' + (has && s.failed > 0 ? " bad" : "") + '">' + (has ? s.failed : "—") + "</td>" +
      '<td class="num">' + (has ? esc(fmtTokens(Math.round(s.tokensPerRun))) : "—") + "</td>" +
      '<td class="num">' + (has ? esc(durationWords(s.medianDurationMs)) : "—") + "</td>" +
      '<td class="num">' + (has ? Math.round(s.toolCallsPerRun) : "—") + "</td>" +
      (showCost ? '<td class="num">' + (has && typeof s.costPerRun === "number" ? "$" + s.costPerRun.toFixed(2) : "—") + "</td>" : "") +
      '<td class="use"><span class="tbar"><i class="' + (m.tier === "coordinator" ? "gold" : "cyan") + '" style="width:' + pct + '%"></i></span><b>' + esc(u ? fmtTokens(u.tokens30d) : "—") + "</b></td></tr>";
  }
  if (!any) return "";
  var scopeCap = !anyCardRuns && anySessionTokens
    ? '<p class="rt-cap">Columns Finished–Tool calls a run count Workboard card runs only. Tokens, 30 days includes all sessions (direct chat, CLI, background, and cards).</p>'
    : "";
  return (
    '<section class="panel rt" aria-label="Members"><h2>By member</h2><div class="rt-fit"><table class="rt-table"><thead><tr>' +
    '<th scope="col">Member</th><th scope="col" class="num">Finished</th><th scope="col" class="num">Stopped</th><th scope="col" class="num">Tokens a run</th>' +
    '<th scope="col" class="num">Typical time</th><th scope="col" class="num">Tool calls a run</th>' + (showCost ? '<th scope="col" class="num">Cost a run</th>' : "") +
    '<th scope="col">Tokens, 30 days</th></tr></thead><tbody>' + rows + "</tbody></table></div>" +
    scopeCap +
    (costKnown ? '<p class="rt-cap">Cost, 30 days: $' + totalCost.toFixed(2) + "</p>" : "") + "</section>"
  );
}

/** One member's stamp timeline, oldest first: runs, success rate, tokens/run. */
export function renderStampTimeline(stamps) {
  if (!stamps || !stamps.length) return '<p class="dim">No data</p>';
  var rows = "";
  for (var i = 0; i < stamps.length; i++) {
    var st = stamps[i];
    rows +=
      "<tr><td>" + esc(ago(st.at)) + "</td><td>" + st.runs + "</td>" +
      "<td>" + st.successRate.toFixed(0) + "%</td><td>" + esc(fmtTokens(Math.round(st.tokensPerRun))) + "</td></tr>";
  }
  return (
    '<table class="hs"><thead><tr><th>When</th><th>Runs</th><th>Success</th><th>Tokens a card</th></tr></thead>' +
    "<tbody>" + rows + "</tbody></table>"
  );
}

/** The stamps with at least one run; a member shows a timeline and a before/after only with two of them. */
export function stampsWithRuns(stamps) {
  var out = [];
  for (var i = 0; i < (stamps || []).length; i++) if (stamps[i].runs >= 1) out.push(stamps[i]);
  return out;
}
