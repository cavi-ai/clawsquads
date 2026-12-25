// ---------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------
// CATALOG: the ADD wizard's host agents/models/skills/roles/domains (?catalog=1), fetched once per page on first need
// and cached on state.catalog until REFRESH. A failed fetch resolves to an all-unavailable catalog, so consumers render
// their "not ok" branch instead of retrying on every poll.
var CATALOG_LOADING = false;
/** Bumped by enterSquad(); a fetchCatalog response whose generation no longer matches is dropped. */
var CATALOG_GEN = 0;
// Bumped per ?scan=ephemerals&agent= fetch; a response carrying an older gen is dropped.
var HOST_SCAN_GEN = 0;
// The squad whose ?doctor=1 (sync facts) fetch is in flight, "" when none.
var FULL_DOCTOR_FOR = "";
function emptyCatalog(reason) {
  var na = { ok: false, reason: reason, ms: 0 };
  return { roles: [], domains: [], models: na, agents: na, skills: na };
}
/** state.catalog, or a loading stub — for the callers (formForHostAgent, the hostAgent field) that
 * need a non-null catalog shape even before the first fetch resolves. */
function catalogOrLoading() {
  return state.catalog || emptyCatalog("loading the gateway's catalog…");
}
function needsCatalog() {
  // CREATE's Members checklist, SQUAD and MEMBERS need the host roster on landing: memberCard()'s fallback chain
  // reads the catalog before the first live poll resolves or when the gateway read fails.
  if (state.view === "#create" || state.view === "#fight" || state.view === "#select") return true;
  // Stock Templates and proposed squads ride the catalog; one read per page load covers every view.
  if (!state.proposalsLoaded) return true;
  if (state.add) return true;
  if (state.node && state.node !== "squad" && (findMember(state.node) || findEphemeral(state.node))) return true;
  // Teach form (a done card's drawer): the skill <select> reads the gateway's skill catalog.
  if (state.teachFor) return true;
  return false;
}
function fetchCatalog() {
  var gen = CATALOG_GEN;
  var squadId = SNAPSHOT && SNAPSHOT.configured !== false && SNAPSHOT.manifest ? SNAPSHOT.manifest.id : "";
  state.catalogSquadId = squadId;
  CATALOG_LOADING = true;
  fetch(location.pathname + "?catalog=1" + squadQuery() + "&token=" + encodeURIComponent(SNAPSHOT.readToken || ""), { credentials: "include" })
    .then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    })
    .then(function (data) {
      if (gen !== CATALOG_GEN) return;
      if (data.models && data.models.ok) state.cachedModels = data.models;
      else if (state.cachedModels) data.models = state.cachedModels;
      state.catalog = data;
      if (Array.isArray(data.stockTemplates)) state.stock = data.stockTemplates;
      if (Array.isArray(data.squadProposals)) state.proposals = data.squadProposals;
      state.proposalsLoaded = true;
      CATALOG_LOADING = false;
      render();
    })
    .catch(function (e) {
      if (gen !== CATALOG_GEN) return;
      // A refresh that fails keeps the catalog already loaded (its model list is the slow part).
      if (!state.catalog) {
        var fallback = emptyCatalog(String((e && e.message) || e));
        if (state.cachedModels) fallback.models = state.cachedModels;
        state.catalog = fallback;
      }
      CATALOG_LOADING = false;
      render();
    });
}
function ensureCatalog() {
  if (state.catalog || CATALOG_LOADING) return;
  if (!needsCatalog()) return;
  fetchCatalog();
}
function refreshCatalog() {
  if (CATALOG_LOADING) return;
  // A catalog with a model list stays on screen while the new one loads, so the pickers keep their
  // options; one without it is dropped so the views show "loading" again.
  if (!(state.catalog && state.catalog.models && state.catalog.models.ok)) state.catalog = null;
  fetchCatalog();
}
// ---------------------------------------------------------------------------------------------

/** True when live gateway data shows every first-class member (coordinator + specialists, not ephemerals) as unknown to the gateway,
 * e.g. a preset of ids the gateway never ran. Takes live explicitly rather than closing over state, so it runs standalone and
 * no-ops before the first poll. */
function isStrandedSquad(snapshot, live) {
  if (!snapshot || snapshot.configured === false) return false;
  var members = snapshot.members || [];
  if (members.length === 0) return false;
  if (!live || !live.gateway || !live.gateway.ok) return false;
  for (var i = 0; i < members.length; i++) {
    var g = live.gateway.data[members[i].id];
    if (g && g.known) return false;
  }
  return true;
}

/** Where a hash lands. Takes live as a required third argument (like stripFor) because gateway-known-ness lives only in the live poll.
 * Priority: (1) configured === false always wins, since render() then populates only #view-create; (2) an explicit hash naming a real view;
 * (3) a configured squad with no gateway-known first-class members lands on CREATE with a line naming it (renderCreate); (4) FIGHT. */
function landingView(snapshot, live, hashView) {
  if (snapshot.configured === false) return "#create";
  if (VIEWS.indexOf(hashView) !== -1) return hashView;
  if (isStrandedSquad(snapshot, live)) return "#create";
  return "#fight";
}

function parseHash() {
  // No synthetic "#fight" default: landingView must see an empty hash as "not a real view" to reach the stranded check on a hash-less landing.
  var h = location.hash || "";
  var jobMatch = /&job=([^&\/]*)/.exec(h);
  state.jobRef = jobMatch ? decodeURIComponent(jobMatch[1]) : state.jobRef || "";
  if (jobMatch) h = h.replace(jobMatch[0], "");
  if (h.indexOf("&up=1") !== -1) {
    h = h.replace("&up=1", "");
    state.openStartOnLoad = true;
  }
  var wfMatch = /&wf=([^&\/]*)/.exec(h);
  if (wfMatch) {
    state.wf = decodeURIComponent(wfMatch[1]);
    h = h.replace(wfMatch[0], "");
  }
  var parts = h.split("/");
  var view = parts[0];
  var rest = parts[1];
  state.view = landingView(SNAPSHOT, state.live, view);
  state.node = rest && rest.indexOf("node=") === 0 ? decodeURIComponent(rest.slice(5)) : null;
  state.add = rest && rest.indexOf("add=") === 0 ? decodeURIComponent(rest.slice(4)) : null;
  if (state.add !== "workflow" && state.workflowEditing) resetWorkflowDraft();
  state.move = rest && rest.indexOf("move=") === 0 ? decodeURIComponent(rest.slice(5)) : null;
}

function memberLive(id) {
  var g = state.live && state.live.gateway.ok ? state.live.gateway.data[id] : null;
  var c = state.live && state.live.cards.ok ? state.live.cards.data.byMember[id] : null;
  var u = state.live && state.live.usage.ok ? state.live.usage.data[id] : null;
  return { g: g, c: c, u: u };
}

function findMember(id) {
  for (var i = 0; i < SNAPSHOT.members.length; i++) {
    if (SNAPSHOT.members[i].id === id) return SNAPSHOT.members[i];
  }
  return null;
}
function findSharedMember(id) {
  var list = SNAPSHOT.manifest && SNAPSHOT.manifest.sharedMembers;
  if (!Array.isArray(list)) return null;
  for (var i = 0; i < list.length; i++) {
    if (list[i].id === id) return list[i];
  }
  return null;
}
function findEphemeral(id) {
  for (var i = 0; i < SNAPSHOT.ephemerals.length; i++) {
    if (SNAPSHOT.ephemerals[i].id === id) return SNAPSHOT.ephemerals[i];
  }
  return null;
}
function totalFacts() {
  var total = 0;
  for (var i = 0; i < SNAPSHOT.scopes.length; i++) total += SNAPSHOT.scopes[i].factCount;
  return total;
}
function gatewayKnownCount() {
  var total = SNAPSHOT.members.length;
  if (!state.live || !state.live.gateway.ok) return { known: null, total: total };
  var known = 0;
  for (var i = 0; i < total; i++) {
    var g = state.live.gateway.data[SNAPSHOT.members[i].id];
    if (g && g.known) known++;
  }
  return { known: known, total: total };
}

/** Gateway status for one id: null = live not loaded yet (unknown/dim), else true/false. */
function gwStatus(id) {
  if (!state.live || !state.live.gateway.ok) return null;
  var g = state.live.gateway.data[id];
  return g ? g.known : false;
}
/** True when the manifest's coordinator/specialist entry for id has source "host" (an agent the gateway already runs, attached rather than provisioned).
 * Reads SNAPSHOT.manifest because PanelMember carries no source. */
function isHostMember(id) {
  var manifest = SNAPSHOT.manifest;
  var m = manifest.coordinator.id === id ? manifest.coordinator : manifestSpecialist(manifest, id);
  return !!(m && m.source === "host");
}

/** A host member's own workspace path, read from the loaded catalog's agent list; null while the
 * catalog has not loaded, its agents source failed, or (should not happen) the id is not on it. */
function hostWorkspaceFor(id) {
  var agents = state.catalog && state.catalog.agents;
  if (!agents || !agents.ok) return null;
  for (var i = 0; i < agents.data.length; i++) {
    if (agents.data[i].id === id) return agents.data[i].workspace || null;
  }
  return null;
}

/** The plain sentence a degraded source shows when the host sent no errorSummary of its own. */
var SOURCE_SUMMARY = {
  Gateway: "The gateway can't be reached right now, so member status is hidden.",
  Workboard: "The Workboard can't be reached right now, so cards are hidden.",
  Usage: "Usage numbers aren't available from the host yet.",
  Ledger: "Run history isn't available yet.",
};
/** A live read whose Workboard or member list failed keeps the last good answer for up to five minutes, with the failure and that answer's time riding along for the note. */
function keepLastGood(prev, next, nowMs) {
  var names = ["cards", "gateway"];
  for (var i = 0; i < names.length; i++) {
    var was = prev ? prev[names[i]] : null;
    var now = next ? next[names[i]] : null;
    if (!was || !was.ok || !now || now.ok !== false) continue;
    var since = was.staleSince || prev.at || nowMs;
    if (nowMs - since > 300000) continue;
    next[names[i]] = { ok: true, data: was.data, staleSince: since, reason: now.reason, errorSummary: now.errorSummary };
  }
}
/** One note per view for every degraded source in it: the errorSummary sentences up front, the raw
 * host messages inside a closed Details. sources is a list of [src, label] pairs; "" when all are fine. */
function degradedNote(sources) {
  var sums = [];
  var raws = [];
  for (var i = 0; i < sources.length; i++) {
    var src = sources[i][0];
    if (!src || (src.ok && !src.staleSince)) continue;
    var sum = src.staleSince
      ? (sources[i][1] === "Gateway" ? "The member list" : "The " + sources[i][1]) + " did not answer just now. Showing what it said " + agoSaid(src.staleSince, Date.now()) + "."
      : src.errorSummary || SOURCE_SUMMARY[sources[i][1]] || sources[i][1] + " isn't available right now.";
    if (sums.indexOf(sum) === -1) sums.push(sum);
    if (src.reason && raws.indexOf(String(src.reason)) === -1) raws.push(String(src.reason));
  }
  if (!sums.length) return "";
  return (
    '<div class="degraded" role="note"><p>' + esc(sums.join(" ")) + "</p>" +
    (raws.length ? '<details data-keep="degraded"><summary>Details</summary><pre class="mono">' + esc(raws.join("\n")) + "</pre></details>" : "") +
    "</div>"
  );
}
/** The heading every view opens with: the squad header, then a 24px title and one plain sentence. */
function viewHead(title, sub) {
  return squadHeadMarkup("", false) + '<header class="vhead"><h1>' + esc(title) + "</h1>" + (sub ? '<p class="dim">' + esc(sub) + "</p>" : "") + "</header>";
}

// Node-row text fitting: maxRowChars and fitRow come from src/tab-rules/graph-layout.ts. Row
// assembly (below) is runtime-only: it depends on live gateway/Workboard/memory data the
// server-side graph never carries.

var WIRE_PAD_X = 14;
/** Role line and status line of one wiring card, in sentence case. */
function wireCardLines(node) {
  if (node.kind === "ephemeral") {
    var eph = findEphemeral(node.id);
    var route = state.live && state.live.matrix && state.live.matrix.routes && state.live.matrix.routes[node.id];
    var model = (eph && eph.applied && eph.applied.model) || (route && (route.model || route.source)) || "unknown";
    var modelName = model.split("/").pop();
    var purpose = (eph && eph.purpose || "").replace(/\s*Skill reference:.*$/i, "").trim();
    var title = /^([^:.!?]{2,42}):\s/.exec(purpose);
    return {
      role: (eph && eph.role) || (title ? title[1].trim() : purpose) || "On-demand specialist",
      shortRole: eph && eph.memory === "private" ? "Private memory" : "",
      status: "Model " + modelName,
      shortStatus: modelName,
    };
  }
  if (node.kind === "shared") {
    var shared = findSharedMember(node.id);
    if (!shared) return { role: "Shared service", status: "" };
    var sc = memberLive(shared.id).c;
    var scounts = sc ? sc.counts : {};
    var stotal = 0;
    var sdone = 0;
    for (var sk in scounts) {
      stotal += scounts[sk];
      if (sk === "done") sdone = scounts[sk];
    }
    var sgw = gwStatus(shared.id);
    var badge = "Shared · from " + shared.homeSquad;
    return {
      role: badge,
      shortRole: badge,
      status: stotal + (stotal === 1 ? " card" : " cards") + (sgw === false ? " · not on the gateway" : " · " + sdone + " done"),
    };
  }
  var m = findMember(node.id);
  if (!m) return { role: "", status: "" };
  var role = node.kind === "coordinator" ? "Coordinator" : m.role ? capitalize(m.role) : "Specialist";
  var c = memberLive(m.id).c;
  var counts = c ? c.counts : {};
  var total = 0;
  var done = 0;
  for (var k in counts) {
    total += counts[k];
    if (k === "done") done = counts[k];
  }
  var gw = gwStatus(m.id);
  var tools = (isHostMember(m.id) ? "host · " : "") + loadoutChipText(m.loadout);
  return {
    role: role + " · " + tools,
    shortRole: tools,
    status: total + (total === 1 ? " card" : " cards") + (gw === false ? " · not on the gateway" : " · " + done + " done"),
  };
}
/** text cut to what fits boxW px at fontPx; em is the average character width (0.48 regular, 0.56 bold). */
function wireFit(text, boxW, fontPx, em) {
  return fitRow(text, Math.max(1, Math.floor((boxW - 2 * WIRE_PAD_X) / (fontPx * (em || 0.48)))));
}
/** Domain labels stop at the first connector. Each button also announces its delegated or scoped relationships. */
function graphMarkup(g) {
  var capsSvg = "";
  var caps = g.captions || [];
  for (var c = 0; c < caps.length; c++) {
    capsSvg += '<text x="' + caps[c].x + '" y="' + caps[c].y + '" class="wire-cap" text-anchor="' + esc(caps[c].anchor) + '">' + esc(caps[c].text) + "</text>";
  }
  var domainsSvg = "";
  var specialist = g.nodes.find(function (n) { return n.kind === "specialist" || n.kind === "shared"; });
  for (var d = 0; d < g.domains.length; d++) {
    var dom = g.domains[d];
    var labelWidth = (specialist ? specialist.w : dom.w) / 2 - 12;
    domainsSvg += '<text x="' + (dom.x + 2) + '" y="' + (dom.y + 14) + '" class="wire-domain">' + esc(fitRow(capitalize(dom.id), Math.max(1, Math.floor(labelWidth / 6.5)))) + "</text>";
  }
  var traysSvg = "";
  for (var t = 0; t < g.domains.length; t++) {
    traysSvg += '<rect class="wire-tray" x="' + (g.domains[t].x - 6) + '" y="' + (g.domains[t].y - 2) + '" width="' + (g.domains[t].w + 12) + '" height="' + (g.domains[t].h + 8) + '" rx="14"></rect>';
  }
  var edgesSvg = "";
  var links = Object.create(null);
  for (var e = 0; e < g.edges.length; e++) {
    var edge = g.edges[e];
    var label = "";
    if (edge.from && (edge.kind === "delegate" || edge.kind === "spawn" || edge.kind === "shared")) {
      var verb = edge.kind === "delegate" ? "delegates to" : edge.kind === "shared" ? "uses shared service" : "spawns";
      var relation = verb + " " + edge.to.map(displayNameOf).join(", ");
      label = "<title>" + esc(displayNameOf(edge.from) + " " + relation) + "</title>";
      links[edge.from] = (links[edge.from] || "") + ", " + relation;
      if (edge.kind === "spawn") {
        for (var p = 0; p < edge.to.length; p++) links[edge.to[p]] = ", owner " + displayNameOf(edge.from);
      }
    }
    edgesSvg += '<path class="wire-edge' + (edge.kind === "spawn" ? " spawn" : edge.kind === "shared" ? " shared" : "") + '"' +
      (edge.kind === "delegate" ? ' style="stroke:var(--dim)"' : edge.kind === "shared" ? ' style="stroke:var(--cyan,var(--dim));stroke-dasharray:5 4"' : "") +
      ' d="' + esc(edge.d) + '">' + label + "</path>";
  }
  var nodesSvg = "";
  for (var n = 0; n < g.nodes.length; n++) {
    var node = g.nodes[n];
    var eph = node.kind === "ephemeral";
    var isShared = node.kind === "shared";
    var name = displayNameOf(node.id);
    var text = wireCardLines(node);
    var labelName = name;
    var prefix = SNAPSHOT.squad && SNAPSHOT.squad.id + "-";
    if (eph && prefix && node.id.indexOf(prefix) === 0 && name === humanizeId(node.id)) labelName = humanizeId(node.id.slice(prefix.length));
    var role = wireFit(text.role, node.w, eph ? 12 : 13, 0.53);
    if (text.shortRole && (eph || role !== text.role)) role = wireFit(text.shortRole, node.w, eph ? 12 : 13, 0.53);
    var status = wireFit(text.status, node.w, 12, 0.5);
    if (text.shortStatus && status !== text.status) status = wireFit(text.shortStatus, node.w, 12, 0.5);
    var gw = eph ? null : gwStatus(node.id);
    var x = node.x + WIRE_PAD_X;
    nodesSvg +=
      '<g class="wnode' + (node.kind === "coordinator" ? " coordinator" : isShared ? " shared" : eph ? " eph" : "") + '" data-id="' + esc(node.id) + '" tabindex="0" role="button" aria-label="' + esc(name + (text.role ? ", " + text.role : "") + (links[node.id] || "")) + '">' +
      "<title>" + esc(name + (text.role ? "\n" + text.role : "") + (text.status ? "\n" + text.status : "")) + "</title>" +
      '<rect x="' + node.x + '" y="' + node.y + '" width="' + node.w + '" height="' + node.h + '" rx="12"' + (isShared ? ' stroke-dasharray="5 4"' : "") + '></rect>' +
      (eph ? "" : '<circle class="wdot' + (gw === null ? "" : gw ? " ok" : " off") + '" cx="' + (node.x + node.w - 18) + '" cy="' + (node.y + 23) + '" r="4"></circle>') +
      '<text x="' + x + '" y="' + (node.y + (eph ? 24 : 28)) + '" class="wire-name">' + esc(wireFit(labelName, node.w - (eph ? 0 : 16), eph ? 14 : 15, 0.56)) + "</text>" +
      '<text x="' + x + '" y="' + (node.y + (eph ? 41 : 49)) + '" class="wire-role">' + esc(role) + "</text>" +
      '<text x="' + x + '" y="' + (node.y + (eph ? 56 : 67)) + '" class="wire-status">' + esc(status) + "</text></g>";
  }
  return (
    '<svg class="wire' + (g === SNAPSHOT.graphCompact ? " compact" : g === SNAPSHOT.graphTablet ? " tablet" : " wide") + '" viewBox="0 0 ' + g.width + " " + g.height + '" width="' + g.width + '" height="' + g.height + '" role="group" aria-label="Squad structure">' +
    traysSvg + edgesSvg + capsSvg + domainsSvg + nodesSvg + "</svg>"
  );
}
function readinessMarkup(matrix) {
  var counts = {};
  var rows = matrix.rows.map(function (row) {
    counts[row.state] = (counts[row.state] || 0) + 1;
    return '<tr><th scope="row">' + esc(row.id) +
      '<span class="' + (row.state === "Review" ? "warn" : "dim") + '">' + esc(row.state) + '</span></th>' +
      row.cells.map(function (cell, i) {
        var value = esc(cell.planned);
        if (cell.details && cell.details.length) {
          value = '<details data-keep="cell-' + i + '-' + esc(row.id) + '"><summary>' + value + '</summary>' +
            cell.details.map(esc).join("<br>") + '</details>';
        }
        return '<td data-label="' + esc(matrix.columns[i + 1]) + '"><div>' + value +
          (cell.issue ? '<span class="warn">' + esc(cell.issue) + '</span>' : '') + '</div></td>';
      }).join("") + '</tr>';
  }).join("");
  var summary = [["Review", "to review"], ["Pending", "pending"], ["Unknown", "unknown"], ["Matches", "matched"], ["Caller", "caller-scoped"]]
    .filter(function (pair) { return counts[pair[0]]; })
    .map(function (pair) { return counts[pair[0]] + " " + pair[1]; }).join(" · ");
  return '<details class="readiness" data-keep="readiness"><summary>Readiness matrix <span class="' +
    (counts.Review ? "warn" : "dim") + '">' + esc(summary) + '</span></summary>' +
    '<table aria-label="Planned settings and Gateway differences"><thead><tr>' +
    matrix.columns.map(function (name) { return '<th scope="col">' + esc(name) + '</th>'; }).join("") +
    '</tr></thead><tbody>' + rows + '</tbody></table></details>';
}
function modelSuggestFor() {
  var ms = state.modelSuggest;
  if (!ms || !SNAPSHOT || !SNAPSHOT.squad || ms.squad !== SNAPSHOT.squad.id) return null;
  return ms;
}
function modelDisplayParts(model) {
  if (!model) return { name: "Default", provider: "" };
  var slash = String(model).indexOf("/");
  if (slash > 0) return { name: String(model).slice(slash + 1), provider: String(model).slice(0, slash) };
  return { name: String(model), provider: "" };
}
function modelCellHtml(model, fallbackLabel) {
  if (!model) return '<span class="dim">' + esc(fallbackLabel || "Default") + "</span>";
  var parts = modelDisplayParts(model);
  return '<span class="ms-model">' + esc(parts.name) + '</span>' +
    (parts.provider ? '<span class="ms-provider dim">' + esc(parts.provider) + "</span>" : "");
}
function tierLabel(tier) {
  if (tier === "coordinator") return "Coordinator";
  if (tier === "specialist") return "Specialist";
  return "On-demand";
}
function renderModelSuggestPanel() {
  var ms = modelSuggestFor();
  if (!ms) return "";
  if (ms.loading) {
    return '<div class="model-suggest ms-loading" role="status" aria-live="polite"><span class="dim">Checking configured models…</span></div>';
  }
  if (ms.error && !ms.data) {
    return '<div class="model-suggest ms-error" role="alert"><p class="warn">' + esc(ms.error) + '</p>' +
      '<div class="ms-foot"><button type="button" class="btn ghost sm" data-ms-dismiss="1">Dismiss</button></div></div>';
  }
  var data = ms.data || {};
  var suggestions = Array.isArray(data.suggestions) ? data.suggestions : [];
  var selected = ms.selected || {};
  var selectedCount = 0;
  for (var i = 0; i < suggestions.length; i++) if (selected[suggestions[i].id]) selectedCount++;
  var defParts = data.defaultModel ? modelDisplayParts(data.defaultModel) : null;
  var summary = data.homogeneousDefault
    ? '<p class="ms-summary warn">On-demand lanes share ' + (defParts ? "default model " + esc(defParts.name) : "the same default model") + ".</p>"
    : '<p class="ms-summary dim">' + suggestions.length + (suggestions.length === 1 ? " model suggestion" : " model suggestions") +
      " from your configured catalog.</p>";
  if (ms.appliedMsg) {
    return '<div class="model-suggest" role="status"><p class="ok">' + esc(ms.appliedMsg) + '</p>' +
      '<div class="ms-foot"><button type="button" class="btn ghost sm" data-ms-dismiss="1">Dismiss</button></div></div>';
  }
  if (!suggestions.length) {
    return '<div class="model-suggest" role="region" aria-label="Model suggestions">' +
      '<p class="ms-summary dim">No model changes were suggested from the configured catalog.</p>' +
      '<div class="ms-foot"><button type="button" class="btn ghost sm" data-ms-dismiss="1">Dismiss</button></div></div>';
  }
  var rows = suggestions.map(function (s) {
    var checked = !!selected[s.id];
    var name = s.label || displayNameOf(s.id);
    var conf = s.confidence === "high" ? "High" : s.confidence === "medium" ? "Medium" : "Low";
    var confCls = s.confidence === "high" ? "ok" : s.confidence === "medium" ? "cyan" : "dim";
    return '<tr>' +
      '<td class="ms-check" data-label="Select"><input type="checkbox" data-ms-toggle="' + esc(s.id) + '" aria-label="Select ' + esc(name) + '"' + (checked ? " checked" : "") + (ms.busy ? " disabled" : "") + "></td>" +
      '<th scope="row"><span class="ms-name">' + esc(name) + '</span><span class="chip ms-tier">' + esc(tierLabel(s.tier)) + "</span></th>" +
      '<td data-label="Current">' + modelCellHtml(s.currentModel, "Default") + "</td>" +
      '<td data-label="Suggested">' + modelCellHtml(s.suggestedModel, "—") + '<span class="chip ' + confCls + '">' + conf + "</span></td>" +
      '<td class="ms-why" data-label="Why">' + esc(s.rationale || "") + "</td>" +
      "</tr>";
  }).join("");
  var applyLabel = ms.busy ? "Applying…" : "Apply selected" + (selectedCount ? " (" + selectedCount + ")" : "");
  return '<div class="model-suggest" role="region" aria-label="Model suggestions">' +
    '<div class="ms-head">' + summary + "</div>" +
    (ms.error ? '<p class="warn" role="alert">' + esc(ms.error) + '</p>' : '') +
    '<div class="ms-wrap"><table aria-label="Model suggestions"><thead><tr>' +
    '<th scope="col" class="ms-check"><span class="sr-only">Select</span></th>' +
    '<th scope="col">Member</th><th scope="col">Current</th><th scope="col">Suggested</th><th scope="col">Why</th>' +
    "</tr></thead><tbody>" + rows + "</tbody></table></div>" +
    '<div class="ms-foot">' +
    '<button type="button" class="btn sm" data-ms-apply="1"' + (ms.busy || !selectedCount ? " disabled" : "") + ">" + esc(applyLabel) + "</button>" +
    '<button type="button" class="btn ghost sm" data-ms-dismiss="1"' + (ms.busy ? " disabled" : "") + ">Dismiss</button>" +
    "</div></div>";
}
function modelSuggestClick(ev) {
  if (ev.target.closest("[data-model-suggest]")) {
    var msSquad = SNAPSHOT && SNAPSHOT.squad && SNAPSHOT.squad.id;
    if (!msSquad || (state.modelSuggest && state.modelSuggest.squad === msSquad && (state.modelSuggest.loading || state.modelSuggest.busy))) return true;
    var request = { squad: msSquad, loading: true, busy: false, error: "", data: null, selected: {}, appliedMsg: "" };
    state.modelSuggest = request;
    render();
    post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "model-suggest", args: {} }, "select").then(function (res) {
      if (modelSuggestFor() !== request) return;
      if (!res || !res.ok) {
        state.modelSuggest = { squad: msSquad, loading: false, busy: false, error: (res && res.errors && res.errors.join(" ")) || "Could not load model suggestions.", data: null, selected: {}, appliedMsg: "" };
        render();
        return;
      }
      var sel = Object.create(null);
      var list = Array.isArray(res.suggestions) ? res.suggestions : [];
      for (var mi = 0; mi < list.length; mi++) sel[list[mi].id] = true;
      state.modelSuggest = { squad: msSquad, loading: false, busy: false, error: "", data: res, selected: sel, appliedMsg: "" };
      render();
    });
    return true;
  }
  var msToggle = ev.target.closest("[data-ms-toggle]");
  if (msToggle) {
    var tSquad = SNAPSHOT && SNAPSHOT.squad && SNAPSHOT.squad.id;
    if (state.modelSuggest && state.modelSuggest.squad === tSquad && state.modelSuggest.selected) {
      var selected = state.modelSuggest.selected;
      selected[msToggle.getAttribute("data-ms-toggle")] = !!msToggle.checked;
      var apply = document.querySelector("[data-ms-apply]");
      var count = Object.keys(selected).filter(function (key) { return selected[key]; }).length;
      if (apply) {
        apply.disabled = !count;
        apply.textContent = "Apply selected" + (count ? " (" + count + ")" : "");
      }
    }
    return true;
  }
  if (ev.target.closest("[data-ms-apply]")) {
    var aSquad = SNAPSHOT && SNAPSHOT.squad && SNAPSHOT.squad.id;
    var cur = state.modelSuggest;
    if (!cur || cur.squad !== aSquad || cur.busy || !cur.data) return true;
    var updates = [];
    var items = Array.isArray(cur.data.suggestions) ? cur.data.suggestions : [];
    for (var ai = 0; ai < items.length; ai++) {
      if (cur.selected && cur.selected[items[ai].id]) updates.push({ id: items[ai].id, model: items[ai].suggestedModel });
    }
    if (!updates.length) return true;
    cur.busy = true;
    cur.error = "";
    render();
    post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "model-suggest-apply", args: { updates: updates, baseDigest: cur.data.baseDigest } }, "select").then(function (res) {
      if (modelSuggestFor() !== cur) return;
      if (!res || !res.ok) {
        cur.busy = false;
        cur.error = (res && res.errors && res.errors.join(" ")) || "Could not apply selected model updates.";
        render();
        return;
      }
      var count = res.updatedCount || updates.length;
      state.modelSuggest = { squad: aSquad, loading: false, busy: false, error: "", data: null, selected: {}, appliedMsg: "Applied " + count + (count === 1 ? " model update." : " model updates.") };
      poll();
      render();
    });
    return true;
  }
  if (ev.target.closest("[data-ms-dismiss]")) {
    state.modelSuggest = null;
    render();
    return true;
  }
  return false;
}
function mmIsEmpty(value) {
  var s = String(value == null ? "" : value).trim();
  return !s || s === "—" || s === "-" || s === "None";
}
function mmToneClass(value, kind) {
  var v = String(value || "").toLowerCase();
  if (kind === "iso") {
    var tokens = v.split(" · ");
    var isolation = tokens[0];
    var probe = tokens[tokens.length - 1];
    if (isolation === "openshell" && probe === "gateway ready") return "teal";
    if (isolation === "caller sandbox") return "cyan";
    if (isolation === "dedicated agent") return "violet";
    if (probe === "outdated") return "warn";
    if (["disabled", "unreachable", "not-installed", "bind refused", "image missing", "missing agent", "off"].includes(probe)) return "ko";
    return "dim";
  }
  if (kind === "handoff") {
    if (v.indexOf("internal") >= 0 || v.indexOf("workboard") >= 0) return "cyan";
    if (v.indexOf("parent session") >= 0) return "violet";
    if (v.indexOf("host") >= 0) return "warn";
    return "dim";
  }
  if (kind === "card") {
    if (v === "approval") return "warn";
    if (v === "done" || v === "review" || v.indexOf("review for ") === 0) return "ok";
    if (v === "blocked" || v === "failed") return "ko";
    if (v === "running" || v === "in-progress" || v === "in_progress" || v === "in progress") return "cyan";
    return "dim";
  }
  return "dim";
}
function mmPillListMarkup(value) {
  if (mmIsEmpty(value)) return '<span class="mm-empty">—</span>';
  var parts = String(value).split(",").map(function (p) { return p.trim(); }).filter(Boolean);
  if (!parts.length) return '<span class="mm-empty">—</span>';
  var html = parts.map(function (p) { return '<span class="mm-chip">' + esc(p) + "</span>"; }).join("");
  return '<div class="mm-pills">' + html + "</div>";
}
function mmModelCellMarkup(value) {
  if (mmIsEmpty(value)) return '<span class="mm-empty">—</span>';
  var raw = String(value).trim();
  var parts = raw.split(" · ");
  var primary = parts[0] || raw;
  var source = parts.slice(1).join(" · ");
  var planned = "";
  if (primary.indexOf(" (planned)") >= 0) {
    primary = primary.replace(" (planned)", "");
    planned = "planned";
  }
  var slash = primary.indexOf("/");
  var provider = slash > 0 ? primary.slice(0, slash) : "";
  var slug = slash > 0 ? primary.slice(slash + 1) : primary;
  var sub = [provider, source, planned].filter(Boolean).join(" · ");
  return '<div class="mm-model"><code class="mm-model-chip" title="' + esc(raw) + '">' + esc(slug) + '</code>' + (sub ? '<span class="mm-sub">' + esc(sub) + "</span>" : "") + "</div>";
}
function mmMemberTier(id) {
  var members = (SNAPSHOT && SNAPSHOT.members) || [];
  for (var i = 0; i < members.length; i++) {
    if (members[i].id === id) return members[i].tier === "coordinator" ? "coordinator" : "specialist";
  }
  return "ephemeral";
}
function renderMemberMatrix() {
  var matrix = state.live && state.live.matrix;
  if (!matrix || !matrix.rows.length) return "";
  var ms = modelSuggestFor();
  var loading = !!(ms && ms.loading);
  var busy = !!(ms && (ms.loading || ms.busy));
  var standingCount = ((SNAPSHOT && SNAPSHOT.members) || []).length;
  var ephCount = Math.max(0, matrix.rows.length - standingCount);
  var sub = standingCount + " standing" + (ephCount ? " · " + ephCount + " on-demand" : "");
  return '<section class="panel mm-panel"><div class="mm-head"><div class="mm-head-title"><h2 id="member-matrix-title">Member matrix</h2><span class="mm-head-sub">' + esc(sub) + '</span></div>' +
    '<button type="button" class="btn ghost sm" data-model-suggest="1"' + (busy ? " disabled" : "") + ">" +
    (loading ? "Checking models…" : "Ask for model suggestions") + "</button></div>" +
    renderModelSuggestPanel() +
    (matrix.readiness ? readinessMarkup(matrix.readiness) : "") +
    '<div class="member-matrix" tabindex="0" role="region" aria-labelledby="member-matrix-title">' +
    '<table aria-label="Member matrix"><thead><tr>' + matrix.columns.map(function (label) {
      return '<th scope="col">' + esc(label) + '</th>';
    }).join("") + '</tr></thead><tbody>' + matrix.rows.map(function (row, i) {
      var evidence = matrix.evidence[i];
      var tier = mmMemberTier(evidence.member);
      var details = evidence.changes.map(function (change) {
        return '<a href="#workflows&wf=' + esc(encodeURIComponent(change.workflow)) + '">' + esc(change.text) + '</a>';
      }).concat(evidence.cards.map(function (card) {
        return '<button type="button" class="btn sm ghost" data-card="' + esc(card.id) + '">' + esc(card.title || card.id) + '</button>';
      })).join("<br>");
      var latestRaw = row[row.length - 1];
      var latestParts = String(latestRaw).split(" · ");
      var latestStatus = latestParts[0];
      var latestTitle = latestParts.slice(1).join(" · ");
      var latestCell = mmIsEmpty(latestRaw)
        ? '<span class="mm-empty">—</span>'
        : '<span class="mm-pill ' + mmToneClass(latestStatus, "card") + '"><i></i>' + esc(latestStatus) + '</span>' +
          (latestTitle ? '<span class="mm-sub">' + esc(latestTitle) + "</span>" : "");
      var memberParts = evidence.memberLabel || [evidence.member];
      var memberName = memberParts[0];
      var memberDetails = memberParts.slice(1);
      var midCols = row.slice(1, -1).map(function (value, ci) {
        var colIndex = ci + 1;
        if (colIndex === 1) {
          if (mmIsEmpty(value)) return '<td><span class="mm-empty">—</span></td>';
          var isoParts = String(value).split(" · ");
          var isoHead = isoParts[0] || value;
          var isoSub = isoParts.slice(1).join(" · ");
          return '<td><div class="mm-card-cell"><span class="mm-pill ' + mmToneClass(value, "iso") + '"><i></i>' + esc(isoHead) + "</span>" + (isoSub ? '<span class="mm-sub">' + esc(isoSub) + "</span>" : "") + "</div></td>";
        }
        if (colIndex === 2) {
          return "<td>" + mmPillListMarkup(value) + "</td>";
        }
        if (colIndex === 3) {
          return mmIsEmpty(value) ? '<td><span class="mm-empty">—</span></td>' : '<td><span class="mm-pill ' + mmToneClass(value, "handoff") + '">' + esc(value) + "</span></td>";
        }
        if (colIndex === 4 || colIndex === 5) {
          return "<td>" + mmModelCellMarkup(value) + "</td>";
        }
        if (colIndex === 6 || colIndex === 7) {
          return "<td>" + mmPillListMarkup(value) + "</td>";
        }
        return "<td>" + (mmIsEmpty(value) ? '<span class="mm-empty">—</span>' : esc(value)) + "</td>";
      }).join("");
      return '<tr class="mm-row-' + tier + '"><th scope="row">' +
        '<div class="mm-member-head">' +
          '<i class="mm-tier-dot ' + tier + '" aria-hidden="true"></i>' +
          '<button class="btn link mm-member-name" type="button" data-goto="/node=' + esc(encodeURIComponent(evidence.member)) + '">' + esc(memberName) + '</button>' +
          '<button class="mm-card-btn" type="button" data-id="' + esc(evidence.member) + '" data-agent-card="1" title="Open collector card" aria-label="Open trading card for ' + esc(memberName) + '">Card</button>' +
        '</div>' +
        (memberDetails.length ? '<div class="mm-member-meta">' + memberDetails.map(function (part) { return '<span>' + esc(part) + '</span>'; }).join("") + '</div>' : '') +
        '</th>' + midCols +
        '<td>' + (details ? '<details class="mm-evidence" data-keep="evidence-' + esc(evidence.member) + '"><summary>' + latestCell +
        (evidence.changes.length ? ' <span class="mm-review-tag">Review</span>' : '') + '</summary><div class="mm-evidence-body">' + details + '</div></details>' : '<div class="mm-card-cell">' + latestCell + '</div>') + '</td></tr>';
    }).join("") + '</tbody></table></div></section>';
}

function renderSharedServicesView() {
  var manifest = SNAPSHOT && SNAPSHOT.manifest;
  var inbound = (manifest && Array.isArray(manifest.sharedMembers) && manifest.sharedMembers) || [];
  var home = manifest ? [manifest.coordinator].concat(manifest.specialists || []) : [];
  var outbound = [];
  for (var oi = 0; oi < home.length; oi++) {
    if (home[oi] && Array.isArray(home[oi].sharedWith) && home[oi].sharedWith.length > 0) outbound.push(home[oi]);
  }
  if (!inbound.length && !outbound.length) {
    return (
      '<section class="panel shared-services-panel"><h2>Shared Services</h2>' +
      '<p class="dim">No cross-squad services are attached or shared from this squad yet. Add <code>sharedMembers</code> in <code>squad.json</code> to consume another squad\'s specialist, or set <code>sharedWith</code> on a member to share it with other squads.</p>' +
      "</section>"
    );
  }
  var parts = [];
  if (inbound.length) {
    var authorized = SNAPSHOT.authorizedSharedMembers || [];
    var inCards = "";
    for (var i = 0; i < inbound.length; i++) {
      var ref = inbound[i];
      var liveInfo = memberLive(ref.id);
      var gw = gwStatus(ref.id);
      var count = 0;
      if (liveInfo.c && liveInfo.c.counts) {
        for (var ck in liveInfo.c.counts) count += liveInfo.c.counts[ck];
      }
      var gwWord = gw === null ? "Status unknown" : gw ? "On gateway" : "Not on gateway";
      var meta = '<span class="shared-chip">Shared · from ' + esc(ref.homeSquad) + "</span>";
      meta += '<span class="chip">' + (authorized.includes(ref.id) ? "Authorized" : "Authorization required") + "</span>";
      if (ref.role) meta += '<span class="chip">' + esc(ref.role) + "</span>";
      if (ref.domain) meta += '<span class="chip">' + esc(ref.domain) + "</span>";
      inCards +=
        '<article class="shared-card">' +
        '<div class="shared-card-head"><b>' + esc(displayNameOf(ref.id)) + '</b><span class="pill ' + (gw === true ? "ok" : gw === false ? "ko" : "dim") + '"><i></i>' + esc(gwWord) + "</span></div>" +
        '<div class="shared-card-meta">' + meta + "</div>" +
        '<div class="shared-card-foot"><span>ID: ' + esc(ref.id) + "</span><span>" + esc(count + (count === 1 ? " card" : " cards")) + "</span></div>" +
        '<div class="shared-card-meta"><button type="button" class="btn ghost sm" data-id="' + esc(ref.id) + '">Inspect</button></div>' +
        "</article>";
    }
    parts.push('<section class="panel shared-services-panel"><h2>Attached from other squads <span class="count">' + inbound.length + '</span></h2><div class="shared-grid">' + inCards + "</div></section>");
  }
  if (outbound.length) {
    var outCards = "";
    for (var j = 0; j < outbound.length; j++) {
      var m = outbound[j];
      var targets = m.sharedWith.map(function (t) { return t === "*" ? "All squads (*)" : t; });
      var tChips = targets.map(function (t) { return '<span class="shared-chip out">' + esc(t) + "</span>"; }).join("");
      outCards +=
        '<article class="shared-card outbound">' +
        '<div class="shared-card-head"><b>' + esc(displayNameOf(m.id)) + '</b><span class="chip">' + esc(m.id === manifest.coordinator.id ? "Coordinator" : m.role || "Specialist") + "</span></div>" +
        '<div class="shared-card-meta"><span class="dim">Shared with:</span>' + tChips + "</div>" +
        '<div class="shared-card-foot"><span>Home-owned</span><button type="button" class="btn ghost sm" data-id="' + esc(m.id) + '">Open member</button></div>' +
        "</article>";
    }
    parts.push('<section class="panel shared-services-panel"><h2>Shared with other squads <span class="count">' + outbound.length + '</span></h2><p class="dim">Members this squad owns and exposes via <code>sharedWith</code>.</p><div class="shared-grid">' + outCards + "</div></section>");
  }
  return parts.join("");
}

function renderWiring() {
  return (
    renderMemberMatrix() + '<section class="panel wiring"><h2>How the squad is wired</h2><div class="wirewrap">' +
    graphMarkup(SNAPSHOT.graph) + (SNAPSHOT.graphTablet ? graphMarkup(SNAPSHOT.graphTablet) : "") +
    (SNAPSHOT.graphCompact ? graphMarkup(SNAPSHOT.graphCompact) : "") + "</div></section>"
  );
}

