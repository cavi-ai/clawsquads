import { SNAPSHOT, esc, squadQuery, state } from "../core/01-squad-query.js";
import { memberCard } from "../forms/02-form-for-host-agent.js";
import { cardHasVoice, cardRoleLine, loadoutChipText, memberStatus } from "../squad/05-member-status.js";
import { openAgentChat } from "./12b-create-starter.js";
import { loadAvatars } from "../core/11b-resume-job.js";
import { go } from "../core/13b-on-browse-click.js";
// Futuristic baseball/trading card modal for inspecting any squad member or on-demand profile.
// Native <dialog closedby="any"> via showModal(): browser handles top layer, focus containment,
// inert background, and Escape dismissal. Hidden reverse face is marked `inert` while flipped.
var AGENT_CARD_STATS_TTL_MS = 30000;
var AGENT_CARD_DIALOG = null;

function agentCardRosterIds() {
  var ids = [];
  var members = (SNAPSHOT && SNAPSHOT.members) || [];
  var ephs = (SNAPSHOT && SNAPSHOT.ephemerals) || [];
  for (var i = 0; i < members.length; i++) ids.push(members[i].id);
  for (var j = 0; j < ephs.length; j++) ids.push(ephs[j].id);
  return ids;
}

function agentCardNumber(id) {
  var ids = agentCardRosterIds();
  var idx = ids.indexOf(id);
  if (idx === -1) return "";
  var pad = function (n) { return n < 10 ? "0" + n : String(n); };
  return pad(idx + 1) + " / " + pad(ids.length);
}

function agentCardFmtPct(val) {
  return typeof val === "number" && isFinite(val) ? (Math.round(val * 10) / 10) + "%" : "—";
}

function agentCardFmtTokens(n) {
  if (typeof n !== "number" || !isFinite(n)) return "—";
  if (n >= 1000000) return (n / 1000000).toFixed(1) + "M";
  if (n >= 1000) return (n / 1000).toFixed(1) + "k";
  return String(Math.round(n));
}

function agentCardFmtDuration(ms) {
  if (typeof ms !== "number" || !isFinite(ms) || ms <= 0) return "—";
  if (ms < 1000) return Math.round(ms) + "ms";
  var sec = ms / 1000;
  if (sec < 60) return (Math.round(sec * 10) / 10) + "s";
  var min = Math.floor(sec / 60);
  var rem = Math.round(sec % 60);
  return min + "m " + rem + "s";
}

function agentCardFmtDate(ms) {
  if (typeof ms !== "number" || !isFinite(ms) || ms <= 0) return "—";
  try {
    return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  } catch (e) {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

function agentCardTierLabel(card) {
  if (card.kind === "coordinator") return "★ Coordinator";
  if (card.kind === "ephemeral") return card.hybrid ? "◈ Private lane" : "⚡ On-demand";
  return "◆ Specialist";
}

function agentCardRawProfile(card) {
  var manifest = (SNAPSHOT && SNAPSHOT.manifest) || {};
  if (card.kind === "ephemeral") {
    var ephs = manifest.ephemerals || [];
    for (var i = 0; i < ephs.length; i++) if (ephs[i].id === card.id) return ephs[i];
  } else if (card.kind === "coordinator" && manifest.coordinator && manifest.coordinator.id === card.id) {
    return manifest.coordinator;
  } else {
    var specs = manifest.specialists || [];
    for (var j = 0; j < specs.length; j++) if (specs[j].id === card.id) return specs[j];
  }
  return null;
}

function agentCardOvrEmblem(statsState) {
  var life = statsState && statsState.stats && statsState.stats.lifetime;
  if (!life) return "";
  if (!life.runs) {
    return '<div class="tc-ovr tc-ovr-rookie"><b>NEW</b><span>Rookie</span></div>';
  }
  var score = typeof life.successRatePct === "number" && isFinite(life.successRatePct) ? Math.round(life.successRatePct) : 0;
  var cls = score >= 85 ? "tc-ovr-elite" : score >= 65 ? "tc-ovr-good" : "tc-ovr-warn";
  return '<div class="tc-ovr ' + cls + '"><b>' + score + '</b><span>WIN %</span></div>';
}

function agentCardMeter(val) {
  if (typeof val !== "number" || !isFinite(val)) return "";
  var pct = Math.max(0, Math.min(100, Math.round(val)));
  var tone = pct >= 85 ? "good" : pct >= 60 ? "warn" : "bad";
  return '<div class="tc-meter tc-meter-' + tone + '"><i style="width:' + pct + '%"></i></div>';
}

function agentCardRuntimeBadge(card) {
  if (card.kind === "ephemeral") {
    return card.isolation === "backing" ? "Backing agent" : "Runtime lane";
  }
  if (card.runtime && card.runtime.sandboxed) return card.runtime.backend || "Sandboxed";
  if (card.source === "host") return "Host agent";
  return "Managed";
}

function agentCardToolSectionMarkup(card) {
  var loadout = card.loadout;
  var raw = agentCardRawProfile(card);
  var label = loadoutChipText(loadout);
  var servers = (loadout && loadout.mcpServers) || [];
  var allow = (loadout && loadout.allow) || card.toolsAllow || [];
  var deny = (loadout && loadout.deny) || card.toolsDeny || [];
  var rules = (raw && raw.tools && Array.isArray(raw.tools.rules)) ? raw.tools.rules : [];
  var skills = (raw && Array.isArray(raw.skills) && raw.skills.length) ? raw.skills : (card.skills || []);
  var timeoutSec = raw && typeof raw.runTimeoutSeconds === "number" && raw.runTimeoutSeconds > 0 ? raw.runTimeoutSeconds : 0;
  var serverChips = "";
  for (var i = 0; i < servers.length; i++) {
    serverChips += '<span class="tc-chip tc-chip-mcp">' + esc(servers[i]) + "</span>";
  }
  if (rules.length) serverChips += '<span class="tc-chip tc-chip-rule">Rules: ' + rules.length + "</span>";
  if (skills.length) serverChips += '<span class="tc-chip tc-chip-skill">Skills: ' + skills.length + "</span>";
  if (timeoutSec) serverChips += '<span class="tc-chip tc-chip-time">' + timeoutSec + "s cap</span>";
  var detail = "";
  if (allow.length || deny.length) {
    var allowItems = allow.map(function (t) { return "<li><code>" + esc(t) + "</code></li>"; }).join("");
    var denyItems = deny.map(function (t) { return '<li class="tc-deny"><code>' + esc(t) + "</code></li>"; }).join("");
    detail =
      '<details class="tc-tools-details"><summary>' +
      (loadout && loadout.mode === "inherited" ? "Inspect denied tools (" + deny.length + ")" :
        "Inspect exact tool list (" + allow.length + " allow" + (deny.length ? ", " + deny.length + " deny" : "") + ")") +
      "</summary>" +
      '<div class="tc-tools-scroll">' +
      (allowItems ? '<ul class="tc-tool-list">' + allowItems + "</ul>" : "") +
      (denyItems ? '<div class="tc-deny-head">Denied</div><ul class="tc-tool-list">' + denyItems + "</ul>" : "") +
      "</div></details>";
  } else if (loadout && loadout.mode === "inherited") {
    detail = '<p class="tc-dim">Inherits its owner’s tool permissions at runtime.</p>';
  } else {
    detail = '<p class="tc-dim">No allowlist restriction — host default tool access applies.</p>';
  }
  return (
    '<section class="tc-section" aria-label="Tool profile">' +
    '<div class="tc-section-head"><span class="tc-label">Tool Profile</span><span class="tc-chip tc-chip-lo">' + esc(label) + "</span></div>" +
    (serverChips ? '<div class="tc-chip-row">' + serverChips + "</div>" : "") +
    detail +
    "</section>"
  );
}

function agentCardCurrentSeasonStrip(statsState) {
  var stats = statsState && statsState.stats;
  var message = !statsState || statsState.loading ? "Loading current season…"
    : statsState.error || statsState.ledgerUnavailable || !stats ? "Current season stats unavailable."
    : "";
  var cur = !message && (stats.seasons || []).find(function (season) { return season.id === stats.currentSeasonId; });
  if (!cur) {
    return (
      '<section class="tc-section tc-season-front" data-card-stats="current-season" aria-label="Current season">' +
        '<div class="tc-section-head"><span class="tc-label">Current Season</span></div>' +
        '<p class="tc-dim">' + (message || "No recorded activity this season.") + "</p>" +
      "</section>"
    );
  }
  var reviews = (cur.reviewAccepted + cur.reviewSentBack) > 0
    ? cur.reviewAccepted + "/" + (cur.reviewAccepted + cur.reviewSentBack)
    : "—";
  return (
    '<section class="tc-section tc-season-front" data-card-stats="current-season" aria-label="Current season">' +
      '<div class="tc-section-head"><span class="tc-label">Current Season · ' + esc(cur.label) + '</span><span class="tc-now">NOW</span></div>' +
      '<div class="tc-season-row">' +
        '<div><b>' + cur.runs + '</b><span>Runs</span></div>' +
        '<div><b>' + cur.completed + '</b><span>Done</span></div>' +
        '<div><b>' + agentCardFmtPct(cur.successRatePct) + '</b><span>Win %</span></div>' +
        '<div><b>' + reviews + '</b><span>Reviews</span></div>' +
        '<div><b>' + agentCardFmtDuration(cur.medianDurationMs) + '</b><span>Median</span></div>' +
      "</div>" +
    "</section>"
  );
}

function agentCardQuickStripMarkup(statsState) {
  var life = statsState && statsState.stats && statsState.stats.lifetime;
  var loading = statsState && statsState.loading;
  var val = function (v) { return loading ? "…" : v; };
  return (
    '<div class="tc-quick-stats" data-card-stats="career-summary" aria-label="Career summary">' +
    '<div><b>' + val(life ? String(life.runs) : "—") + "</b><span>Runs</span></div>" +
    '<div><b>' + val(life ? agentCardFmtPct(life.successRatePct) : "—") + "</b><span>Win %</span>" + (life && life.runs ? agentCardMeter(life.successRatePct) : "") + "</div>" +
    '<div><b>' + val(life ? agentCardFmtTokens(life.totalTokens) : "—") + "</b><span>Tokens</span></div>" +
    '<div><b>' + val(life ? agentCardFmtPct(life.approvalRatePct) : "—") + "</b><span>Approved</span>" + (life && !loading ? agentCardMeter(life.approvalRatePct) : "") + "</div>" +
    '</div>'
  );
}

function agentCardSeasonsMarkup(statsState) {
  if (!statsState || statsState.loading) {
    return '<p class="tc-dim">Loading career &amp; monthly season stats…</p>';
  }
  if (statsState.error) {
    return '<p class="tc-dim">Could not load stats: ' + esc(statsState.error) + "</p>";
  }
  var stats = statsState.stats;
  if (!stats) return '<p class="tc-dim">No stats available yet.</p>';
  var seasons = stats.seasons || [];
  if (!seasons.length) {
    return '<p class="tc-dim">Rookie season — no recorded runs yet.</p>';
  }
  var rows = "";
  for (var i = 0; i < seasons.length; i++) {
    var s = seasons[i];
    var isCurrent = s.id === stats.currentSeasonId;
    var reviews = (s.reviewAccepted + s.reviewSentBack) > 0
      ? s.reviewAccepted + "/" + (s.reviewAccepted + s.reviewSentBack)
      : "—";
    rows +=
      '<tr' + (isCurrent ? ' class="tc-current-season"' : "") + ">" +
      "<td>" + esc(s.label) + (isCurrent ? ' <span class="tc-now">NOW</span>' : "") + "</td>" +
      "<td>" + s.runs + "</td>" +
      "<td>" + s.completed + "</td>" +
      "<td>" + agentCardFmtPct(s.successRatePct) + "</td>" +
      "<td>" + reviews + "</td>" +
      "<td>" + agentCardFmtTokens(s.tokens) + "</td>" +
      "<td>" + agentCardFmtDuration(s.medianDurationMs) + "</td>" +
      "</tr>";
  }
  return (
    '<div class="tc-table-wrap"><table class="tc-seasons">' +
    "<thead><tr><th>Season</th><th>Runs</th><th>Done</th><th>Win %</th><th>Reviews</th><th>Tokens</th><th>Med.</th></tr></thead>" +
    "<tbody>" + rows + "</tbody></table></div>"
  );
}

function agentCardModalMarkup(card, statsState, flipped) {
  var st = memberStatus(card);
  var fullModel = String(card.model || "Unknown");
  var idLabel = card.kind === "ephemeral" ? "eph:" + card.id : "#" + card.id;
  var roleLine = cardRoleLine(card);
  var num = agentCardNumber(card.id);
  var life = statsState && statsState.stats && statsState.stats.lifetime;
  var skills = card.skills || [];
  var skillChips = "";
  for (var si = 0; si < skills.length; si++) skillChips += '<span class="tc-chip">' + esc(skills[si]) + "</span>";
  var topModels = (life && life.topModels) || [];
  var modelRows = topModels.map(function (m) {
    return '<span class="tc-chip">' + esc(String(m.model).split("/").pop()) + " · " + m.runs + "</span>";
  }).join("");
  var voiceText = card.kind !== "ephemeral" && cardHasVoice(card)
    ? (card.voice.label || card.voice.voiceId) + (card.voice.provider ? " · " + card.voice.provider : "")
    : "";
  var ledgerNote = statsState && statsState.ledgerUnavailable
    ? '<p class="tc-dim">Ledger unavailable: ' + esc(statsState.ledgerUnavailable) + "</p>"
    : "";

  var raw = agentCardRawProfile(card);
  var rules = (raw && raw.tools && Array.isArray(raw.tools.rules)) ? raw.tools.rules : [];
  var ruleChips = "";
  for (var ri = 0; ri < rules.length; ri++) {
    ruleChips += '<span class="tc-chip tc-chip-rule">Rule: ' + esc(rules[ri].tool) + "</span>";
  }
  var front =
    '<div class="tc-face tc-front"' + (flipped ? " inert" : "") + ">" +
    '<div class="tc-holo" aria-hidden="true"></div>' +
    '<div class="tc-chrome">' +
      '<span class="tc-tier tc-tier-' + esc(card.kind) + '">' + esc(agentCardTierLabel(card)) + "</span>" +
      '<span class="tc-id-badge" title="Immutable agent ID">' + esc(idLabel) + "</span>" +
      (num ? '<span class="tc-num">NO. ' + esc(num) + "</span>" : "") +
      '<button type="button" class="tc-x" data-card-close="1" aria-label="Close card">✕</button>' +
    "</div>" +
    '<div class="tc-hero">' +
      '<div class="tc-portrait">' + card.face + "</div>" +
      '<div class="tc-title-block">' +
        '<h1 id="agent-card-title" class="tc-name">' + esc(card.name) + "</h1>" +
        '<p class="tc-role">' + esc(roleLine) + "</p>" +
        '<div class="tc-badges">' +
          '<span class="pill ' + st.cls + '"><i></i>' + esc(st.label) + "</span>" +
          '<span class="tc-chip" title="' + esc(fullModel) + '">' + esc(fullModel.split("/").pop()) + "</span>" +
          '<span class="tc-chip">' + esc(agentCardRuntimeBadge(card)) + "</span>" +
        "</div>" +
      "</div>" +
      '<div data-card-stats="ovr">' + agentCardOvrEmblem(statsState) + "</div>" +
    "</div>" +
    agentCardToolSectionMarkup(card) +
    agentCardQuickStripMarkup(statsState) +
    agentCardCurrentSeasonStrip(statsState) +
    '<div class="tc-actions">' +
      '<button type="button" class="btn tc-flip-btn" data-card-flip="1" autofocus>Flip for Stats ↻</button>' +
      '<button type="button" class="btn ghost" data-card-edit="' + esc(card.id) + '">Edit</button>' +
      (card.kind !== "ephemeral" ? '<button type="button" class="btn ghost" data-chat-member="' + esc(card.id) + '">Chat</button>' : "") +
      '<button type="button" class="btn ghost" data-card-close="1">Close</button>' +
    "</div>" +
    "</div>";

  var back =
    '<div class="tc-face tc-back"' + (flipped ? "" : " inert") + ">" +
    '<div class="tc-holo" aria-hidden="true"></div>' +
    '<div class="tc-chrome">' +
      '<span class="tc-tier tc-tier-' + esc(card.kind) + '" data-card-stats="tier">' + esc(life ? life.tierLabel : "Career record") + "</span>" +
      '<span class="tc-id-badge">' + esc(idLabel) + "</span>" +
      '<button type="button" class="tc-x" data-card-close="1" aria-label="Close card">✕</button>' +
    "</div>" +
    '<div class="tc-back-head">' +
      '<div><div id="agent-card-back-title" class="tc-back-name">' + esc(card.name) + '</div><div class="tc-role">' + esc(roleLine) + "</div></div>" +
      '<div class="tc-back-dates" data-card-stats="dates">' +
        '<span>First: ' + esc(life ? agentCardFmtDate(life.firstActiveAt) : "—") + "</span>" +
        '<span>Last: ' + esc(life ? agentCardFmtDate(life.lastActiveAt) : "—") + "</span>" +
      "</div>" +
    "</div>" +
    '<section class="tc-section" data-card-stats="lifetime" aria-label="Lifetime stats">' +
      '<div class="tc-section-head"><span class="tc-label">Lifetime Career</span>' +
      (life ? '<span class="tc-chip tc-chip-lo">' + esc(life.tierLabel) + "</span>" : "") + "</div>" +
      '<div class="tc-life-grid">' +
        '<div><b>' + (life ? life.runs : "—") + "</b><span>Total runs</span></div>" +
        '<div><b>' + (life ? agentCardFmtPct(life.successRatePct) : "—") + "</b><span>Completion</span>" + (life && life.runs ? agentCardMeter(life.successRatePct) : "") + "</div>" +
        '<div><b>' + (life ? agentCardFmtPct(life.approvalRatePct) : "—") + "</b><span>Review pass</span>" + (life ? agentCardMeter(life.approvalRatePct) : "") + "</div>" +
        '<div><b>' + (life ? agentCardFmtTokens(life.totalTokens) : "—") + "</b><span>Tokens</span></div>" +
        '<div><b>' + (life ? agentCardFmtDuration(life.medianDurationMs) : "—") + "</b><span>Median time</span></div>" +
        '<div><b>' + (life && life.totalToolCalls != null ? life.totalToolCalls : "—") + "</b><span>Tool calls</span></div>" +
        '<div><b>' + (life ? life.guardDenials : "—") + "</b><span>Guard blocks</span></div>" +
        '<div><b>' + (life ? life.reviewAccepted + "/" + (life.reviewAccepted + life.reviewSentBack) : "—") + "</b><span>Accepted</span></div>" +
      "</div>" +
      ledgerNote +
    "</section>" +
    '<section class="tc-section" data-card-stats="seasons" aria-label="Monthly seasons">' +
      '<div class="tc-section-head"><span class="tc-label">Monthly Seasons</span></div>' +
      agentCardSeasonsMarkup(statsState) +
    "</section>" +
    '<section class="tc-section tc-scout" aria-label="Scouting report">' +
      '<div class="tc-section-head"><span class="tc-label">Scouting Report</span></div>' +
      (skillChips ? '<div class="tc-chip-row">' + skillChips + "</div>" : "") +
      (ruleChips ? '<div class="tc-chip-row">' + ruleChips + "</div>" : "") +
      '<div data-card-stats="models">' +
        (modelRows ? '<div class="tc-chip-row"><span class="tc-dim">Models:</span>' + modelRows + "</div>" : "") + "</div>" +
      (voiceText ? '<div class="tc-dim">Voice: ' + esc(voiceText) + "</div>" : "") +
      (card.persona ? '<details class="tc-tools-details"><summary>Persona</summary><pre class="tc-persona">' + esc(card.persona) + "</pre></details>" : "") +
    "</section>" +
    '<div class="tc-actions">' +
      '<button type="button" class="btn tc-flip-btn" data-card-flip="1">Flip to Front ↺</button>' +
      '<button type="button" class="btn ghost" data-card-edit="' + esc(card.id) + '">Edit</button>' +
      '<button type="button" class="btn ghost" data-card-close="1">Close</button>' +
    "</div>" +
    "</div>";

  return '<div class="tc-scene"><div class="tc-card' + (flipped ? " is-flipped" : "") + '">' + front + back + "</div></div>";
}

function renderAgentCardDialog() {
  if (!AGENT_CARD_DIALOG || !state.agentCardId) return;
  var catalog = state.catalog && state.catalog.agents && state.catalog.agents.ok ? state.catalog.agents.data : [];
  var card = memberCard(SNAPSHOT, state.live, catalog, state.agentCardId);
  if (!card) {
    closeAgentCardModal();
    return;
  }
  var cacheKey = (SNAPSHOT.squad ? SNAPSHOT.squad.id : "") + ":" + card.id;
  var statsState = state.memberStatsCache && state.memberStatsCache[cacheKey];
  var markup = agentCardModalMarkup(card, statsState, !!state.agentCardFlipped);
  if (AGENT_CARD_DIALOG.firstElementChild) {
    var update = document.createElement("template");
    update.innerHTML = markup;
    update.content.querySelectorAll("[data-card-stats]").forEach(function (region) {
      var current = AGENT_CARD_DIALOG.querySelector('[data-card-stats="' + region.dataset.cardStats + '"]');
      if (current) current.replaceWith(region);
    });
  } else {
    AGENT_CARD_DIALOG.innerHTML = markup;
  }
  AGENT_CARD_DIALOG.setAttribute("data-tier", card.kind);
  loadAvatars(AGENT_CARD_DIALOG);
}

function flipAgentCard(dialog) {
  var card = dialog.querySelector(".tc-card");
  if (!card) return;
  var front = card.querySelector(".tc-front");
  var back = card.querySelector(".tc-back");
  var flipped = !state.agentCardFlipped;
  state.agentCardFlipped = flipped;
  card.classList.toggle("is-flipped", flipped);
  front.inert = flipped;
  back.inert = !flipped;
  dialog.setAttribute("aria-labelledby", flipped ? "agent-card-back-title" : "agent-card-title");
  (flipped ? back : front).querySelector("[data-card-flip]").focus();
}

function fetchMemberCardStats(memberId) {
  if (!SNAPSHOT || !SNAPSHOT.squad) return;
  var squadId = SNAPSHOT.squad.id;
  var cacheKey = squadId + ":" + memberId;
  if (!state.memberStatsCache) state.memberStatsCache = {};
  var cached = state.memberStatsCache[cacheKey];
  var now = Date.now();
  if (cached && (cached.loading || (!cached.error && cached.at && now - cached.at < AGENT_CARD_STATS_TTL_MS))) return;
  state.memberStatsCache[cacheKey] = { loading: true, at: now, stats: cached ? cached.stats : null };
  var url = location.pathname + "?member-stats=" + encodeURIComponent(memberId) + squadQuery() + "&token=" + encodeURIComponent(SNAPSHOT.readToken || "");
  fetch(url, { credentials: "include" })
    .then(function (r) { return r.json(); })
    .then(function (body) {
      if (!SNAPSHOT || !SNAPSHOT.squad || SNAPSHOT.squad.id !== squadId) return;
      if (!body || !body.ok) {
        state.memberStatsCache[cacheKey] = { loading: false, at: Date.now(), error: (body && body.errors && body.errors[0]) || "unavailable", stats: null };
      } else {
        state.memberStatsCache[cacheKey] = { loading: false, at: Date.now(), stats: body.ledgerUnavailable ? null : body.stats, ledgerUnavailable: body.ledgerUnavailable || "" };
      }
      if (state.agentCardId === memberId) renderAgentCardDialog();
    })
    .catch(function (err) {
      if (!SNAPSHOT || !SNAPSHOT.squad || SNAPSHOT.squad.id !== squadId) return;
      state.memberStatsCache[cacheKey] = { loading: false, at: Date.now(), error: String((err && err.message) || err), stats: null };
      if (state.agentCardId === memberId) renderAgentCardDialog();
    });
}

function closeAgentCardModal() {
  state.agentCardId = "";
  state.agentCardFlipped = false;
  var dialog = AGENT_CARD_DIALOG;
  AGENT_CARD_DIALOG = null;
  if (dialog) {
    if (dialog.open) dialog.close();
    dialog.remove();
  }
}

export function openAgentCardModal(memberId) {
  if (!memberId) return;
  closeAgentCardModal();
  state.agentCardId = memberId;
  state.agentCardFlipped = false;
  var dialog = document.createElement("dialog");
  dialog.className = "agent-card-modal";
  dialog.setAttribute("closedby", "any");
  dialog.setAttribute("aria-labelledby", "agent-card-title");
  AGENT_CARD_DIALOG = dialog;

  var backdropPressed = false;
  if (!("closedBy" in HTMLDialogElement.prototype)) {
    var outside = function (e) {
      var r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    dialog.addEventListener("pointerdown", function (ev) { backdropPressed = outside(ev); });
    dialog.addEventListener("pointerup", function (ev) { if (backdropPressed && outside(ev)) closeAgentCardModal(); backdropPressed = false; });
  }
  dialog.addEventListener("click", function (ev) {
    ev.stopPropagation();
    if (ev.target.closest("[data-card-close]")) { closeAgentCardModal(); return; }
    if (ev.target.closest("[data-card-flip]")) {
      flipAgentCard(dialog);
      return;
    }
    var editBtn = ev.target.closest("[data-card-edit]");
    if (editBtn) {
      var editId = editBtn.getAttribute("data-card-edit");
      closeAgentCardModal();
      state.openMemberEdit = editId;
      go(state.view + "/node=" + encodeURIComponent(editId));
      return;
    }
    var chatBtn = ev.target.closest("[data-chat-member]");
    if (chatBtn) {
      var chatId = chatBtn.getAttribute("data-chat-member");
      closeAgentCardModal();
      openAgentChat(chatId);
      return;
    }
  });
  dialog.addEventListener("keydown", function (ev) {
    if (ev.key === "Escape") return;
    ev.stopPropagation();
    var target = ev.target;
    if (target && target.closest && target.closest("input, textarea, select, [contenteditable]")) return;
    if (!ev.metaKey && !ev.ctrlKey && !ev.altKey && String(ev.key || "").toLowerCase() === "f") {
      ev.preventDefault();
      flipAgentCard(dialog);
    }
  });
  dialog.addEventListener("close", function () {
    if (AGENT_CARD_DIALOG === dialog) {
      state.agentCardId = "";
      state.agentCardFlipped = false;
      AGENT_CARD_DIALOG = null;
      dialog.remove();
    }
  });

  document.body.appendChild(dialog);
  var reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)");
  dialog.addEventListener("pointermove", function (ev) {
    if ((reducedMotion && reducedMotion.matches) || state.agentCardFlipped) return;
    var scene = dialog.querySelector(".tc-scene");
    if (!scene) return;
    var r = scene.getBoundingClientRect();
    if (!r.width || !r.height) return;
    var px = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width));
    var py = Math.max(0, Math.min(1, (ev.clientY - r.top) / r.height));
    scene.style.setProperty("--mx", Math.round(px * 100) + "%");
    scene.style.setProperty("--my", Math.round(py * 100) + "%");
    scene.style.setProperty("--rx", ((0.5 - py) * 7).toFixed(2) + "deg");
    scene.style.setProperty("--ry", ((px - 0.5) * 9).toFixed(2) + "deg");
  });
  dialog.addEventListener("pointerleave", function () {
    var scene = dialog.querySelector(".tc-scene");
    if (!scene) return;
    scene.style.removeProperty("--mx");
    scene.style.removeProperty("--my");
    scene.style.removeProperty("--rx");
    scene.style.removeProperty("--ry");
  });
  fetchMemberCardStats(memberId);
  renderAgentCardDialog();
  try {
    dialog.showModal();
  } catch (e) {
    closeAgentCardModal();
  }
}
