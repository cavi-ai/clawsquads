import { SNAPSHOT, esc, state } from "../core/01-squad-query.js";
import { displayNameOf } from "../core/03-card-actions.js";
import { clearErrors, errorsMarkup } from "../forms/09-field-markup.js";
import { post, progressMarkup, toast } from "../core/11-read-form.js";
import { poll, render } from "../drawers/12-first-drawer-control.js";
import { go } from "../core/13b-on-browse-click.js";
// ---------------------------------------------------------------------------------------------
// MCP TOOL PROFILER (/add=mcp): discovers connected gateway MCP servers (plus oversized plugin
// toolsets), probes selected servers via the read-only "mcp-server-probe" action, or clusters
// pasted catalogs via "mcp-profile-preview", then appends checked profiles through the existing
// nonce-gated manifest route.
export function mcpDraft() {
  if (!state.mcpDraft) state.mcpDraft = { rawTools: "", maxPerProfile: "20", prefix: "" };
  return state.mcpDraft;
}
function buildSampleMcpCatalog350() {
  var domains = [
    ["audio", "track"],
    ["video", "clip"],
    ["image", "frame"],
    ["script", "scene"],
    ["captions", "cue"],
    ["assets", "asset"],
    ["library", "entry"],
    ["publish", "release"],
    ["qa", "check"],
    ["analytics", "metric"],
  ];
  var ops = [
    "list", "get", "create", "update", "delete", "inspect", "validate",
    "export", "import", "preview", "render", "compare", "tag", "search",
    "sync", "verify", "score", "clone", "archive", "restore", "lock",
    "unlock", "batch", "format", "normalize", "analyze", "filter", "sort",
    "trim", "split", "merge", "publish", "schedule", "audit", "report",
  ];
  var tools = [];
  for (var d = 0; d < domains.length; d++) {
    for (var o = 0; o < ops.length; o++) {
      tools.push(domains[d][0] + "__" + ops[o] + "_" + domains[d][1]);
    }
  }
  return tools.join("\n");
}
export function mcpUsedProfileIds() {
  var out = Object.create(null);
  var manifest = SNAPSHOT.manifest || {};
  var list = (manifest.specialists || []).concat(manifest.ephemerals || []);
  if (manifest.coordinator) out[manifest.coordinator.id] = true;
  for (var i = 0; i < list.length; i++) out[list[i].id] = true;
  return out;
}
export function clearMcpPreview() {
  state.mcpPlan = null;
  state.mcpPicked = {};
  state.mcpProbeResults = null;
  var results = document.querySelector("#drawer [data-mcp-results]");
  if (results) results.remove();
}
export function mcpSelectedServerNames() {
  var sel = state.mcpSelectedServers || {};
  var servers = state.mcpServers || [];
  var out = [];
  for (var i = 0; i < servers.length; i++) {
    if (servers[i].enabled && servers[i].canProbe && sel[servers[i].name]) out.push(servers[i].name);
  }
  return out;
}
function mcpPickAllProfiles(selectAll) {
  if (!state.mcpPlan || !state.mcpPlan.profiles) return;
  if (!state.mcpPicked) state.mcpPicked = {};
  var existing = mcpUsedProfileIds();
  var profiles = state.mcpPlan.profiles;
  var count = 0;
  for (var i = 0; i < profiles.length; i++) {
    var id = profiles[i].id;
    if (existing[id]) continue;
    state.mcpPicked[id] = !!selectAll;
    if (selectAll) count++;
  }
  var boxes = document.querySelectorAll("#drawer [data-mcp-pick]");
  for (var j = 0; j < boxes.length; j++) {
    if (!boxes[j].disabled) boxes[j].checked = !!selectAll;
  }
  var saveBtn = document.querySelector("#drawer [data-mcp-save]");
  if (saveBtn) {
    saveBtn.disabled = !count || !!state.mcpSaveBusy;
    saveBtn.textContent = state.mcpSaveBusy ? "Adding…" : "Add selected (" + count + ")";
  }
  var countEl = document.querySelector("#drawer [data-mcp-selected-count]");
  if (countEl) {
    var eligible = 0;
    for (var k = 0; k < profiles.length; k++) if (!existing[profiles[k].id]) eligible++;
    countEl.textContent = count + " of " + eligible + " selected";
  }
}
export async function fetchMcpServers() {
  if (state.mcpServersBusy) return;
  // enterSquad clears the request along with the cached catalog.
  var request = {};
  state.mcpServersBusy = request;
  state.mcpServersError = "";
  var stale = function () { return state.mcpServersBusy !== request; };
  var res = await post(
    "/plugins/clawsquads/panel/action",
    { nonce: SNAPSHOT.nonce, action: "mcp-servers-list", args: {} },
    "drawer",
    stale,
  );
  if (stale()) return;
  state.mcpServersBusy = false;
  if (res && res.ok) {
    var servers = Array.isArray(res.servers) ? res.servers : [];
    state.mcpServers = servers;
    state.mcpPluginGroups = Array.isArray(res.pluginGroups) ? res.pluginGroups : [];
    if (!state.mcpSelectedServers) {
      var picked = {};
      for (var i = 0; i < servers.length; i++) {
        var srv = servers[i];
        if (srv.enabled && srv.canProbe && srv.inSquadAgents && srv.inSquadAgents.length > 0) {
          picked[srv.name] = true;
        }
      }
      state.mcpSelectedServers = picked;
    }
  } else {
    state.mcpServers = [];
    state.mcpPluginGroups = [];
    state.mcpServersError = (res && res.errors && res.errors[0]) || "Could not load gateway MCP servers.";
  }
  render();
}
function renderMcpConnectedServersSection(servers, selectedServers, pluginGroups, serversBusy, locked, hasServers, labelForMember) {
  if (servers === null && !serversBusy && !state.mcpServersError) return "";
  var srvRows = "";
  if (serversBusy && !hasServers) {
    srvRows = '<p class="dim mcp-loading">Loading gateway MCP servers…</p>';
  } else if (state.mcpServersError) {
    srvRows = '<p class="mcp-err-line">' + esc(state.mcpServersError) + "</p>";
  } else if (!hasServers) {
    srvRows = '<p class="dim mcp-loading">No MCP servers configured in OpenClaw yet. Paste a tool catalog below.</p>';
  } else {
    for (var sIdx = 0; sIdx < servers.length; sIdx++) {
      var srv = servers[sIdx];
      var available = srv.enabled && srv.canProbe;
      var isChecked = available && !!selectedServers[srv.name];
      var inSquad = Array.isArray(srv.inSquadAgents) ? srv.inSquadAgents : [];
      var allAgents = Array.isArray(srv.agents) ? srv.agents : [];
      var agentSummary = "Available on gateway";
      if (inSquad.length > 0) {
        var others = allAgents.length - inSquad.length;
        agentSummary = "Assigned to " + labelForMember(inSquad[0]) +
          (inSquad.length > 1 ? " +" + (inSquad.length - 1) + " in squad" : "") +
          (others > 0 ? " (+" + others + " other" + (others === 1 ? "" : "s") + ")" : "");
      } else if (allAgents.length > 0) {
        agentSummary = "Assigned to " + labelForMember(allAgents[0]) +
          (allAgents.length > 1 ? " (+" + (allAgents.length - 1) + " more)" : "");
      }
      var toolBadge = "";
      if (typeof srv.cachedToolCount === "number") {
        toolBadge = '<span class="mcp-pill ok">' + esc(String(srv.cachedToolCount)) + (srv.cachedToolCount === 1 ? " tool" : " tools") + "</span>";
      } else if (srv.filterCount > 0) {
        toolBadge = '<span class="mcp-pill">' + esc(String(srv.filterCount)) + (srv.filterCount === 1 ? " tool" : " tools") + "</span>";
      } else if (srv.canProbe) {
        toolBadge = '<span class="mcp-pill">Live probe</span>';
      } else {
        toolBadge = '<span class="mcp-pill">No probe</span>';
      }
      srvRows +=
        '<div class="mcp-srv-card' + (isChecked ? " selected" : "") + (!available ? " disabled" : "") + '">' +
        '<label class="mcp-srv-main">' +
        '<input type="checkbox" data-mcp-server="' + esc(srv.name) + '"' + (isChecked ? " checked" : "") + (!available || locked ? " disabled" : "") + ">" +
        '<span class="mcp-srv-body">' +
        '<span class="mcp-srv-top"><strong>' + esc(srv.name) + '</strong><span class="mcp-srv-badges">' +
        (inSquad.length > 0 ? '<span class="mcp-pill squad">This squad</span>' : "") +
        '<span class="mcp-pill">' + esc(srv.transport || "unknown") + "</span>" +
        toolBadge +
        (!srv.enabled ? '<span class="mcp-pill err">Disabled</span>' : "") +
        "</span></span>" +
        '<span class="mcp-srv-sub">' + esc(agentSummary) + "</span>" +
        "</span></label>" +
        '<button type="button" class="btn ghost sm mcp-srv-btn" data-mcp-inspect="' + esc(srv.name) + '"' + (!available || locked ? " disabled" : "") + ">Inspect</button>" +
        "</div>";
    }
    srvRows = '<div class="mcp-srv-list">' + srvRows + "</div>";
  }
  var pluginsHtml = "";
  if (pluginGroups.length > 0) {
    var pluginBtns = "";
    for (var pg = 0; pg < pluginGroups.length; pg++) {
      var grp = pluginGroups[pg];
      pluginBtns +=
        '<button type="button" class="btn ghost sm mcp-plugin-btn" data-mcp-plugin-group="' + esc(grp.id) + '"' + (locked ? " disabled" : "") + ">" +
        "<strong>" + esc(grp.label || grp.id) + "</strong>" +
        '<span class="mcp-pill">' + esc(String(grp.toolCount)) + " tools</span></button>";
    }
    pluginsHtml =
      '<details class="mcp-plugins"><summary>Gateway plugin toolsets (' + esc(String(pluginGroups.length)) + ")</summary>" +
      '<div class="mcp-plugin-grid">' + pluginBtns + "</div></details>";
  }
  return (
    '<section class="mcp-section">' +
    '<div class="mcp-sec-head"><span class="mcp-sec-title">Connected MCP servers' +
    (hasServers ? ' <span class="mcp-count">' + esc(String(servers.length)) + "</span>" : "") +
    "</span>" +
    '<button type="button" class="btn ghost sm" data-mcp-refresh="1"' + (locked || serversBusy ? " disabled" : "") + ">" +
    (serversBusy ? "Loading…" : "Refresh") + "</button></div>" +
    srvRows + pluginsHtml + "</section>"
  );
}
function renderMcpClusterResultsSection(plan, picked, existing, probeResults, saveBusy) {
  if (!plan || !plan.summary) return "";
  var s = plan.summary;
  var rows = "";
  var profiles = plan.profiles || [];
  var selectedCount = 0;
  var eligibleCount = 0;
  for (var i = 0; i < profiles.length; i++) {
    var p = profiles[i];
    var exists = !!existing[p.id];
    if (!exists) eligibleCount++;
    var checked = !exists && !!picked[p.id];
    if (checked) selectedCount++;
    var toolItems = "";
    for (var t = 0; t < (p.tools || []).length; t++) toolItems += "<li><code>" + esc(p.tools[t]) + "</code></li>";
    rows +=
      '<div class="mcp-row">' +
      '<label class="chk"><input type="checkbox" data-mcp-pick="' + esc(p.id) + '"' + (checked ? " checked" : "") + (exists || saveBusy ? " disabled" : "") + ">" +
      "<strong>" + esc(p.id) + "</strong> " +
      '<span class="mcp-pill">' + esc(String(p.toolCount)) + (p.toolCount === 1 ? " tool" : " tools") + "</span>" +
      (exists ? ' <span class="mcp-pill squad">already in squad</span>' : "") +
      "</label>" +
      '<p class="dim mcp-purpose">' + esc(p.purpose || "") + "</p>" +
      '<details><summary>Tools (' + esc(String(p.toolCount)) + ')</summary><ul class="mcp-tools">' + toolItems + "</ul></details>" +
      "</div>";
  }
  var probeStripHtml = "";
  if (probeResults && probeResults.length > 0) {
    var pills = "";
    for (var pr = 0; pr < probeResults.length; pr++) {
      var entry = probeResults[pr];
      pills += entry.ok
        ? '<span class="mcp-pill ok">✓ ' + esc(entry.name) + " · " + esc(String(entry.toolCount)) + (entry.toolCount === 1 ? " tool" : " tools") + "</span>"
        : '<span class="mcp-pill err">✕ ' + esc(entry.name) + " · " + esc(entry.error || "failed") + "</span>";
    }
    probeStripHtml = '<div class="mcp-probe-strip">' + pills + "</div>";
  }
  var baseline = Number(s.baselineTokensPerTurn) || 0;
  var peak = Number(s.peakProfileTokensPerTurn) || 0;
  var saved = Number(s.estimatedTokensSavedPerTurn) || 0;
  var peakPct = baseline > 0 ? Math.max(2, Math.min(100, Math.round((peak / baseline) * 100))) : 0;
  return (
    '<div data-mcp-results class="mcp-results">' +
    probeStripHtml +
    '<div class="mcp-kpis">' +
    '<div class="mcp-kpi"><b>' + esc(String(s.totalTools)) + "</b><span>Total tools</span></div>" +
    '<div class="mcp-kpi"><b>' + esc(String(s.profileCount)) + "</b><span>Profiles</span></div>" +
    '<div class="mcp-kpi"><b>' + esc(String(s.maxToolsPerProfile)) + "</b><span>Peak tools/profile</span></div>" +
    '<div class="mcp-kpi good"><b>' + esc(String(s.reductionPct)) + "%</b><span>Token reduction</span></div>" +
    "</div>" +
    '<div class="mcp-savings-bar">' +
    '<div class="mcp-savings-track"><span class="mcp-savings-fill" style="width:' + esc(String(peakPct)) + '%"></span></div>' +
    '<p class="dim">Peak turn: ' + esc(String(baseline)) + " → " + esc(String(peak)) + " est. tool-schema tokens (~" + esc(String(saved)) + " saved/turn).</p>" +
    "</div>" +
    '<div class="mcp-bulk-row">' +
    '<span class="dim" data-mcp-selected-count="1">' + esc(String(selectedCount)) + " of " + esc(String(eligibleCount)) + " selected</span>" +
    '<div class="mcp-bulk-btns">' +
    '<button type="button" class="btn ghost sm" data-mcp-pick-all="1"' + (saveBusy || !eligibleCount ? " disabled" : "") + ">Select all</button>" +
    '<button type="button" class="btn ghost sm" data-mcp-pick-none="1"' + (saveBusy || !eligibleCount ? " disabled" : "") + ">Deselect all</button>" +
    "</div></div>" +
    '<div class="mcp-rows">' + rows + "</div>" +
    '<div class="mcp-save-row">' +
    '<button type="button" class="btn" data-mcp-save="1"' + (!selectedCount || saveBusy ? " disabled" : "") + ">" +
    (saveBusy ? "Adding…" : "Add selected (" + selectedCount + ")") + "</button></div></div>"
  );
}
export function renderMcpProfilerDrawer() {
  var draft = mcpDraft();
  var busy = !!state.mcpBusy;
  var saveBusy = !!state.mcpSaveBusy;
  var serversBusy = !!state.mcpServersBusy;
  var locked = busy || saveBusy;
  var plan = state.mcpPlan || null;
  var picked = state.mcpPicked || {};
  var existing = mcpUsedProfileIds();
  var servers = Array.isArray(state.mcpServers) ? state.mcpServers : null;
  var hasServers = servers !== null && servers.length > 0;
  var selectedServers = state.mcpSelectedServers || {};
  var pluginGroups = Array.isArray(state.mcpPluginGroups) ? state.mcpPluginGroups : [];
  var probeResults = Array.isArray(state.mcpProbeResults) ? state.mcpProbeResults : null;
  var labelForMember = function (id) {
    return typeof displayNameOf === "function" ? displayNameOf(id) : id;
  };
  var selectedServerCount = 0;
  if (hasServers) {
    for (var sc = 0; sc < servers.length; sc++) {
      if (servers[sc].enabled && servers[sc].canProbe && selectedServers[servers[sc].name]) selectedServerCount++;
    }
  }
  var serversSectionHtml = renderMcpConnectedServersSection(servers, selectedServers, pluginGroups, serversBusy, locked, hasServers, labelForMember);
  var manualOpen = hasServers
    ? (!!(draft.rawTools && draft.rawTools.trim()) && selectedServerCount === 0)
    : (servers !== null || !!(draft.rawTools && draft.rawTools.trim()));
  var controlsHtml =
    '<div class="mcp-controls">' +
    '<label><span>Max tools per profile</span><input type="number" min="1" max="100" step="1" data-mcp-max="1" value="' + esc(String(draft.maxPerProfile)) + '"' + (locked ? " disabled" : "") + "></label>" +
    '<label><span>Profile ID prefix (optional)</span><input type="text" placeholder="e.g. dev or media" data-mcp-prefix="1" value="' + esc(draft.prefix || "") + '"' + (locked ? " disabled" : "") + "></label>" +
    "</div>";
  var primaryRowHtml = hasServers
    ? '<div class="mcp-action-row">' +
      '<button type="button" class="btn" data-mcp-probe="1"' + (locked || !selectedServerCount ? " disabled" : "") + ">" +
      (busy ? "Inspecting…" : "Inspect &amp; split (" + selectedServerCount + ")") + "</button>" +
      '<button type="button" class="btn ghost" data-close="1">Cancel</button></div>'
    : "";
  var manualSectionHtml =
    '<details class="mcp-manual"' + (manualOpen ? " open" : "") + ">" +
    "<summary>Paste custom tool list (JSON or text)</summary>" +
    '<div class="mcp-manual-body">' +
    '<label class="lbl" for="mcp-input">MCP tool list (JSON tools/list, array, or one tool per line)</label>' +
    '<textarea id="mcp-input" data-mcp-input="1" rows="5" placeholder="Paste MCP tools/list JSON, array of tool names, or one tool per line…"' + (locked ? " disabled" : "") + ">" + esc(draft.rawTools || "") + "</textarea>" +
    '<div class="mcp-manual-actions">' +
    '<button type="button" class="btn sm" data-mcp-analyze="1"' + (locked ? " disabled" : "") + ">" + (busy ? "Analyzing…" : "Analyze pasted list") + "</button>" +
    '<button type="button" class="btn ghost sm" data-mcp-clear="1"' + (locked ? " disabled" : "") + ">Clear</button>" +
    '<button type="button" class="btn ghost sm" data-mcp-sample="1"' + (locked ? " disabled" : "") + ">Load 350-tool sample</button>" +
    (!hasServers ? '<button type="button" class="btn ghost sm" data-close="1">Cancel</button>' : "") +
    "</div></div></details>";
  var resultHtml = renderMcpClusterResultsSection(plan, picked, existing, probeResults, saveBusy);
  return (
    '<button type="button" class="x" data-close="1" aria-label="Close">✕</button>' +
    "<h2>Profile MCP tools</h2>" +
    '<p class="dim mcp-lede">Inspect connected MCP servers from this gateway and split large tool catalogs into focused on-demand profiles.</p>' +
    serversSectionHtml +
    controlsHtml +
    primaryRowHtml +
    manualSectionHtml +
    errorsMarkup("drawer") +
    progressMarkup("mcp-profile", busy ? (state.mcpBusyLabel || "Clustering MCP tools") : "Clustering MCP tools", busy) +
    resultHtml
  );
}
async function runMcpServerProbeAction(singleServerName) {
  if (state.mcpBusy || state.mcpSaveBusy) return;
  if (singleServerName && !(state.mcpServers || []).some(function (server) {
    return server.name === singleServerName && server.enabled && server.canProbe;
  })) return;
  var draft = mcpDraft();
  var maxEl = document.querySelector("#drawer [data-mcp-max]");
  var prefixEl = document.querySelector("#drawer [data-mcp-prefix]");
  if (maxEl) draft.maxPerProfile = maxEl.value;
  if (prefixEl) draft.prefix = prefixEl.value;
  var targets = singleServerName ? [singleServerName] : mcpSelectedServerNames();
  if (!targets.length) return;
  if (singleServerName) {
    if (!state.mcpSelectedServers) state.mcpSelectedServers = {};
    state.mcpSelectedServers[singleServerName] = true;
  }
  clearMcpPreview();
  state.mcpBusy = true;
  state.mcpBusyLabel = targets.length === 1 ? "Probing " + targets[0] : "Probing " + targets.length + " MCP servers";
  render();
  var body = await post(
    "/plugins/clawsquads/panel/action",
    {
      nonce: SNAPSHOT.nonce,
      action: "mcp-server-probe",
      args: {
        servers: targets,
        maxPerProfile: draft.maxPerProfile ? Number(draft.maxPerProfile) : 20,
        ...(draft.prefix && draft.prefix.trim() ? { prefix: draft.prefix.trim() } : {}),
      },
    },
    "drawer",
  );
  if (draft !== state.mcpDraft) return;
  state.mcpBusy = false;
  state.mcpBusyLabel = "";
  if (body && Array.isArray(body.servers)) {
    state.mcpProbeResults = body.servers;
    if (Array.isArray(state.mcpServers)) {
      var byName = {};
      for (var r = 0; r < body.servers.length; r++) byName[body.servers[r].name] = body.servers[r];
      for (var s = 0; s < state.mcpServers.length; s++) {
        var entry = byName[state.mcpServers[s].name];
        if (entry && entry.ok) state.mcpServers[s].cachedToolCount = entry.toolCount;
      }
    }
  }
  if (body && body.ok && body.plan) {
    if (typeof body.rawTools === "string") draft.rawTools = body.rawTools;
    state.mcpPlan = body.plan;
    var existing = mcpUsedProfileIds();
    var picked = {};
    var profiles = body.plan.profiles || [];
    for (var i = 0; i < profiles.length; i++) {
      if (!existing[profiles[i].id]) picked[profiles[i].id] = true;
    }
    state.mcpPicked = picked;
  }
  render();
  var probedResults = document.querySelector("#drawer [data-mcp-results]");
  if (probedResults && typeof probedResults.scrollIntoView === "function") {
    probedResults.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
}
async function runMcpProfilePreviewAction(selectedTools) {
  if (state.mcpBusy || state.mcpSaveBusy) return;
  var draft = mcpDraft();
  var rawEl = document.querySelector("#drawer [data-mcp-input]");
  var maxEl = document.querySelector("#drawer [data-mcp-max]");
  var prefixEl = document.querySelector("#drawer [data-mcp-prefix]");
  if (typeof selectedTools === "string") draft.rawTools = selectedTools;
  else if (rawEl) draft.rawTools = rawEl.value;
  if (maxEl) draft.maxPerProfile = maxEl.value;
  if (prefixEl) draft.prefix = prefixEl.value;
  clearMcpPreview();
  state.mcpBusy = true;
  state.mcpBusyLabel = "Clustering MCP tools";
  render();
  var body = await post(
    "/plugins/clawsquads/panel/action",
    {
      nonce: SNAPSHOT.nonce,
      action: "mcp-profile-preview",
      args: {
        rawTools: draft.rawTools,
        maxPerProfile: draft.maxPerProfile ? Number(draft.maxPerProfile) : 20,
        ...(draft.prefix && draft.prefix.trim() ? { prefix: draft.prefix.trim() } : {}),
      },
    },
    "drawer",
  );
  if (draft !== state.mcpDraft) return;
  state.mcpBusy = false;
  state.mcpBusyLabel = "";
  if (body && body.ok && body.plan) {
    state.mcpPlan = body.plan;
    var existing = mcpUsedProfileIds();
    var picked = {};
    var profiles = body.plan.profiles || [];
    for (var i = 0; i < profiles.length; i++) {
      if (!existing[profiles[i].id]) picked[profiles[i].id] = true;
    }
    state.mcpPicked = picked;
  }
  render();
  var previewResults = document.querySelector("#drawer [data-mcp-results]");
  if (previewResults && typeof previewResults.scrollIntoView === "function") {
    previewResults.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
}
async function saveMcpProfiles() {
  if (state.mcpBusy || state.mcpSaveBusy || !state.mcpPlan || !state.mcpPlan.profiles) return;
  var draft = mcpDraft();
  var picked = state.mcpPicked || {};
  var existing = mcpUsedProfileIds();
  var additions = [];
  var profiles = state.mcpPlan.profiles;
  for (var i = 0; i < profiles.length; i++) {
    var p = profiles[i];
    if (!picked[p.id] || existing[p.id]) continue;
    additions.push({
      id: p.id,
      purpose: p.purpose || ("Scoped MCP profile (" + p.toolCount + " tools)."),
      tools: { allow: (p.allowPatterns || p.tools || []).slice() },
    });
  }
  if (!additions.length) return;
  state.mcpSaveBusy = true;
  render();
  var manifest = JSON.parse(JSON.stringify(SNAPSHOT.manifest));
  manifest.ephemerals = (manifest.ephemerals || []).concat(additions);
  var body = await post("/plugins/clawsquads/panel/manifest", { nonce: SNAPSHOT.nonce, manifest: manifest }, "drawer");
  if (draft !== state.mcpDraft) return;
  state.mcpSaveBusy = false;
  if (!body || !body.ok) { render(); return; }
  state.mcpPlan = null;
  state.mcpPicked = {};
  toast("Added " + additions.length + " MCP " + (additions.length === 1 ? "profile" : "profiles") + ".", "ok");
  go("#select");
  void poll();
}

export function handleMcpProfilerClick(target) {
  if (target.closest("[data-mcp-refresh]")) {
    state.mcpServers = null;
    state.mcpServersError = "";
    void fetchMcpServers();
    return true;
  }
  if (target.closest("[data-mcp-probe]")) {
    void runMcpServerProbeAction();
    return true;
  }
  var inspect = target.closest("[data-mcp-inspect]");
  if (inspect) {
    void runMcpServerProbeAction(inspect.getAttribute("data-mcp-inspect"));
    return true;
  }
  var plugin = target.closest("[data-mcp-plugin-group]");
  if (plugin) {
    var pluginId = plugin.getAttribute("data-mcp-plugin-group");
    var group = (state.mcpPluginGroups || []).find(function (entry) { return entry.id === pluginId; });
    if (group && Array.isArray(group.tools)) void runMcpProfilePreviewAction(group.tools.join("\n"));
    return true;
  }
  if (target.closest("[data-mcp-pick-all]")) {
    mcpPickAllProfiles(true);
    return true;
  }
  if (target.closest("[data-mcp-pick-none]")) {
    mcpPickAllProfiles(false);
    return true;
  }
  if (target.closest("[data-mcp-sample]")) {
    mcpDraft().rawTools = buildSampleMcpCatalog350();
    clearMcpPreview();
    clearErrors();
    render();
    var manual = document.querySelector("#drawer details.mcp-manual");
    if (manual) manual.open = true;
    return true;
  }
  if (target.closest("[data-mcp-clear]")) {
    state.mcpDraft = { rawTools: "", maxPerProfile: "20", prefix: "" };
    clearMcpPreview();
    clearErrors();
    render();
    return true;
  }
  if (target.closest("[data-mcp-analyze]")) {
    void runMcpProfilePreviewAction();
    return true;
  }
  if (target.closest("[data-mcp-save]")) {
    void saveMcpProfiles();
    return true;
  }
  return false;
}
