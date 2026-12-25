/** The whole /add=scan drawer: a constant header over the confirm, proposal or checklist state. The proposal takes priority:
 * it is only reachable from the checklist, so a stale draft.confirming falls back safely. */
function renderScanSkills() {
  var coordinatorId = scanLead();
  var header = '<button type="button" class="x" data-close="1" aria-label="Close">✕</button><h2>Scan ' + esc(coordinatorId) + "'s workspace skills</h2>";
  if (state.scanAskResult) return header + renderScanProposal();
  if (scanDraft().confirming) return header + renderScanConfirm();
  return header + errorsMarkup("drawer") + renderScanChecklist();
}
/** Posts ephemerals (checked plain derivations or the approved proposal) as one manifest edit through the nonce-gated route: clone the manifest, append them, POST.
 * Only reached from a Confirm/Approve button; guards against double clicks; returns whether it succeeded so callers reset view state only then. */
async function postScanEphemerals(ephemerals) {
  if (state.scanAddBusy) return false;
  state.scanAddBusy = true;
  render();
  var manifest = JSON.parse(JSON.stringify(SNAPSHOT.manifest));
  manifest.ephemerals = manifest.ephemerals.concat(applyScanModels(ephemerals));
  var body = await post("/plugins/clawsquads/panel/manifest", { nonce: SNAPSHOT.nonce, manifest: manifest }, "drawer");
  state.scanAddBusy = false;
  if (!body || !body.ok) {
    render();
    return false;
  }
  state.discover = null;
  return true;
}
async function fetchDiscoverEphemerals() {
  if (state.discoverBusy) return;
  state.discoverBusy = true;
  state.discover = null;
  state.discoverUnscanned = [];
  render();
  try {
    var r = await fetch(location.pathname + "?scan=ephemerals&async=1" + squadQuery() + "&token=" + encodeURIComponent(SNAPSHOT.readToken || ""), { credentials: "include" });
    var body = await r.json();
    if (body && body.jobId) {
      var ref = body.jobId + ".scan-ephemerals";
      setJobRef(ref);
      var job = await waitJob(body.jobId, "discover");
      finishJobRef(ref, job);
      if (job.state === "done" && job.result && job.result.candidates) {
        state.discover = job.result.candidates;
        state.discoverUnscanned = job.result.unscanned || [];
        jobNotice("scan-ephemerals", { ok: true });
      } else {
        toast("Discover scan failed: " + ((job.errors && job.errors[0]) || "no answer"), "err");
      }
    } else if (body && body.candidates) {
      state.discover = body.candidates;
      state.discoverUnscanned = body.unscanned || [];
    } else {
      toast("Discover scan failed: " + ((body && body.errors && body.errors[0]) || "no answer"), "err");
    }
  } catch (e) {
    toast("Discover scan failed: " + String((e && e.message) || e), "err");
  }
  state.discoverBusy = false;
  render();
}
async function addDiscoverEphemeral(candidate) {
  if (state.scanAddBusy) return;
  state.scanAddBusy = true;
  render();
  var appended = appendEphemerals(SNAPSHOT.manifest, [candidate.proposedEphemeral]);
  if (appended.errors) {
    state.scanAddBusy = false;
    setErrors(appended.errors, state.add || state.node || state.move ? "drawer" : "discover");
    render();
    return;
  }
  var body = await post("/plugins/clawsquads/panel/manifest", { nonce: SNAPSHOT.nonce, manifest: appended.manifest }, state.add || state.node || state.move ? "drawer" : "discover");
  state.scanAddBusy = false;
  if (!body || !body.ok) {
    render();
    return;
  }
  if (state.discover) {
    state.discover = state.discover.filter(function (c) { return c.name !== candidate.name; });
  }
  go(state.view);
  poll();
}
function dismissDiscoverCandidate(name) {
  state.discoverDismissed.push(name);
  render();
}
/** "Add checked": opens the confirm step (renderScanConfirm) — never posts anything itself. */
function beginScanConfirm() {
  var ephemerals = buildScanEphemerals(scanCandidates(), scanDraft().checked);
  if (!ephemerals.length) return;
  scanDraft().confirming = true;
  render();
}
function cancelScanConfirm() {
  scanDraft().confirming = false;
  render();
}
/** The confirm step's own Confirm button: posts exactly what renderScanConfirm() just showed, then
 * drops the whole scan draft and returns to the squad view on success. */
async function confirmScanAdd() {
  var draft = scanDraft();
  var ephemerals = buildScanEphemerals(scanCandidates(), draft.checked);
  if (!ephemerals.length) return;
  var ok = await postScanEphemerals(ephemerals);
  if (!ok) return;
  state.scan = null;
  go(state.view);
  poll();
}
/** "Ask <coordinator> to set these up": posts scan-propose for the checked candidates, busy-guarded, and lands the reply in state.scanAskResult for renderScanProposal.
 * A failed or non-JSON reply leaves it null (post() sets state.errors), so the checklist stays and shows the error. */
async function runScanAsk() {
  if (state.scanAskBusy) return;
  var draft = scanDraft();
  var candidates = scanCandidates();
  var asked = [];
  for (var i = 0; i < candidates.length; i++) {
    if (draft.checked[candidates[i].name]) asked.push(candidates[i]);
  }
  if (!asked.length) return;
  var names = [];
  for (var j = 0; j < asked.length; j++) names.push(asked[j].name);
  state.scanAskBusy = true;
  state.scanAskResult = null;
  render();
  var askArgs = { skills: names };
  if (scanLead() !== SNAPSHOT.manifest.coordinator.id) askArgs.lead = scanLead();
  var body = await postJob("scan-propose", askArgs, "scan-ask", "drawer");
  state.scanAskBusy = false;
  if (!body || !body.ok) {
    render();
    return;
  }
  state.scanAskResult = { candidates: asked, proposal: body.proposal || [], sessionKey: body.sessionKey || "" };
  render();
}
function discardScanProposal() {
  state.scanAskResult = null;
  render();
}
/** The proposal review's Approve button: re-pairs via pairScanProposal() as displayed, falls back to each row's plain derivation
 * for uncovered candidates, then posts through postScanEphemerals(). */
async function approveScanProposal() {
  var askResult = state.scanAskResult;
  if (!askResult) return;
  var rows = pairScanProposal(askResult.candidates, askResult.proposal).rows;
  var ephemerals = [];
  for (var i = 0; i < rows.length; i++) ephemerals.push(rows[i].proposed || rows[i].plain);
  if (!ephemerals.length) return;
  var ok = await postScanEphemerals(ephemerals);
  if (!ok) return;
  state.scan = null;
  state.scanAskResult = null;
  go(state.view);
  poll();
}
// ---------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------
// MCP TOOL PROFILER (/add=mcp): discovers connected gateway MCP servers (plus oversized plugin
// toolsets), probes selected servers via the read-only "mcp-server-probe" action, or clusters
// pasted catalogs via "mcp-profile-preview", then appends checked profiles through the existing
// nonce-gated manifest route.
function mcpDraft() {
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
function mcpUsedProfileIds() {
  var out = Object.create(null);
  var manifest = SNAPSHOT.manifest || {};
  var list = (manifest.specialists || []).concat(manifest.ephemerals || []);
  if (manifest.coordinator) out[manifest.coordinator.id] = true;
  for (var i = 0; i < list.length; i++) out[list[i].id] = true;
  return out;
}
function clearMcpPreview() {
  state.mcpPlan = null;
  state.mcpPicked = {};
  state.mcpProbeResults = null;
  var results = document.querySelector("#drawer [data-mcp-results]");
  if (results) results.remove();
}
function mcpSelectedServerNames() {
  var sel = state.mcpSelectedServers || {};
  var servers = state.mcpServers || [];
  var out = [];
  for (var i = 0; i < servers.length; i++) {
    if (servers[i].canProbe && sel[servers[i].name]) out.push(servers[i].name);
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
async function fetchMcpServers() {
  if (state.mcpServersBusy) return;
  state.mcpServersBusy = true;
  state.mcpServersError = "";
  var res = await post(
    "/plugins/clawsquads/panel/action",
    { nonce: SNAPSHOT.nonce, action: "mcp-servers-list", args: {} },
    "drawer",
  );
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
function renderMcpProfilerDrawer() {
  var draft = mcpDraft();
  var busy = !!state.mcpBusy;
  var saveBusy = !!state.mcpSaveBusy;
  var serversBusy = !!state.mcpServersBusy;
  var locked = busy || saveBusy;
  var plan = state.mcpPlan || null;
  var picked = state.mcpPicked || {};
  var existing = mcpUsedProfileIds();
  var servers = Array.isArray(state.mcpServers) ? state.mcpServers : null;
  var hasServersState = servers !== null || serversBusy || !!state.mcpServersError;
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
      if (servers[sc].canProbe && selectedServers[servers[sc].name]) selectedServerCount++;
    }
  }
  var serversSectionHtml = "";
  if (hasServersState) {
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
        var isChecked = srv.canProbe && !!selectedServers[srv.name];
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
          '<div class="mcp-srv-card' + (isChecked ? " selected" : "") + (!srv.canProbe || !srv.enabled ? " disabled" : "") + '">' +
          '<label class="mcp-srv-main">' +
          '<input type="checkbox" data-mcp-server="' + esc(srv.name) + '"' + (isChecked ? " checked" : "") + (!srv.canProbe || locked ? " disabled" : "") + ">" +
          '<span class="mcp-srv-body">' +
          '<span class="mcp-srv-top"><strong>' + esc(srv.name) + '</strong><span class="mcp-srv-badges">' +
          (inSquad.length > 0 ? '<span class="mcp-pill squad">This squad</span>' : "") +
          '<span class="mcp-pill">' + esc(srv.transport || "unknown") + "</span>" +
          toolBadge +
          (!srv.enabled ? '<span class="mcp-pill err">Disabled</span>' : "") +
          "</span></span>" +
          '<span class="mcp-srv-sub">' + esc(agentSummary) + "</span>" +
          "</span></label>" +
          '<button type="button" class="btn ghost sm mcp-srv-btn" data-mcp-inspect="' + esc(srv.name) + '"' + (!srv.canProbe || locked ? " disabled" : "") + ">Inspect</button>" +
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
    serversSectionHtml =
      '<section class="mcp-section">' +
      '<div class="mcp-sec-head"><span class="mcp-sec-title">Connected MCP servers' +
      (hasServers ? ' <span class="mcp-count">' + esc(String(servers.length)) + "</span>" : "") +
      "</span>" +
      '<button type="button" class="btn ghost sm" data-mcp-refresh="1"' + (locked || serversBusy ? " disabled" : "") + ">" +
      (serversBusy ? "Loading…" : "Refresh") + "</button></div>" +
      srvRows + pluginsHtml + "</section>";
  }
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
  var resultHtml = "";
  if (plan && plan.summary) {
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
    resultHtml =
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
      (saveBusy ? "Adding…" : "Add selected (" + selectedCount + ")") + "</button></div></div>";
  }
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
async function runMcpProfilePreviewAction() {
  if (state.mcpBusy || state.mcpSaveBusy) return;
  var draft = mcpDraft();
  var rawEl = document.querySelector("#drawer [data-mcp-input]");
  var maxEl = document.querySelector("#drawer [data-mcp-max]");
  var prefixEl = document.querySelector("#drawer [data-mcp-prefix]");
  if (rawEl) draft.rawTools = rawEl.value;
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
  poll();
}
// ---------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------
// DESIGN A WORKFLOW (/add=workflow, the DESIGN WORKFLOW strip button, NEXT STEPS' design-workflow row): the operator types a GOAL,
// workflow-propose runs a real agent turn as the coordinator (tens of seconds), and the reply is a proposal only. Nothing is written until
// the operator edits the step list and clicks Approve, which posts through the nonce-gated manifest route. A step's runner is a <select> of
// the squad's member/ephemeral ids and its needs are checkboxes limited to earlier steps, so a cycle or unknown runner cannot be authored by
// hand; the server (squad-manifest.ts/squad-method.ts) owns final validation. Fields use the drawer's [data-f] convention, so a mid-edit poll
// preserves them through readForm()/applyDraft().
/** The squad's member and ephemeral ids, coordinator first: the only values a step's runner <select> offers
 * (renderWorkflowStepRow appends an unknown proposed runner marked "(unknown)" so the value is never swapped mid-edit). */
function workflowRunnerOptions() {
  var ids = [];
  for (var i = 0; i < SNAPSHOT.members.length; i++) ids.push(SNAPSHOT.members[i].id);
  if (SNAPSHOT.authorizedSharedMembers) ids = ids.concat(SNAPSHOT.authorizedSharedMembers);
  for (var j = 0; j < SNAPSHOT.ephemerals.length; j++) ids.push(SNAPSHOT.ephemerals[j].id);
  return ids;
}
var WORKFLOW_PRIORITIES = ["", "low", "normal", "high", "urgent"];
function workflowPriorityLabel(value) {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : "Default";
}
/** One editable step row: title (text), runner (<select> of workflowRunnerOptions()), needs (a checkbox per earlier step, so a cycle cannot be authored;
 * a dependency already present may name a later row), priority (<select>), notes (text). Each data-f key is index-suffixed (wfTitle0, wfRunner0, wfNeeds0, ...)
 * so readForm()/applyDraft() carry edits through re-renders; workflowProposalFromForm() reads them back. */
function renderWorkflowStepRow(step, index, steps, lockedIds) {
  var runnerIds = workflowRunnerOptions();
  var runnerKnown = false;
  var runnerOptions = "";
  for (var r = 0; r < runnerIds.length; r++) {
    if (runnerIds[r] === step.runner) runnerKnown = true;
    runnerOptions += '<option value="' + esc(runnerIds[r]) + '"' + (runnerIds[r] === step.runner ? " selected" : "") + ">" + esc(displayNameOf(runnerIds[r])) + "</option>";
  }
  if (!runnerKnown && step.runner) {
    runnerOptions += '<option value="' + esc(step.runner) + '" selected>' + esc(step.runner) + " (unknown)</option>";
  }
  var ephList = (SNAPSHOT && SNAPSHOT.ephemerals) || [];
  var ephVal = step.ephemeral ? (step.ephemeralMode === "context" ? "context:" : "") + step.ephemeral : "";
  var ephKnown = !ephVal;
  var ephOptions = '<option value=""' + (!ephVal ? " selected" : "") + ">None</option>";
  for (var ep = 0; ep < ephList.length; ep++) {
    var eid = ephList[ep].id;
    if (eid === ephVal) ephKnown = true;
    var privateNotes = ephList[ep].memory === "private";
    ephOptions += '<option value="' + esc(eid) + '"' + (eid === ephVal ? " selected" : "") + ">" + esc(eid) + (privateNotes ? " · Execute" : "") + "</option>";
    if (privateNotes) {
      var contextId = "context:" + eid;
      if (contextId === ephVal) ephKnown = true;
      ephOptions += '<option value="' + esc(contextId) + '"' + (contextId === ephVal ? " selected" : "") + ">" + esc(eid) + " · Notes only</option>";
    }
  }
  if (!ephKnown && ephVal) {
    ephOptions += '<option value="' + esc(ephVal) + '" selected>' + esc(ephVal) + " (unknown)</option>";
  }
  var needsHtml = "";
  for (var e = 0; e < steps.length; e++) {
    var earlier = steps[e];
    var checked = (step.needs || []).indexOf(earlier.id) !== -1;
    if (e === index || (e > index && !checked)) continue;
    needsHtml +=
      '<label class="chk"><input type="checkbox" data-f="wfNeeds' + index + '" value="' + esc(earlier.id) + '"' +
      (checked ? " checked" : "") + ">" + esc(earlier.title || earlier.id) + "</label>";
  }
  if (!needsHtml) needsHtml = '<span class="dim">first step — nothing earlier to depend on</span>';
  var priorityOptions = "";
  for (var p = 0; p < WORKFLOW_PRIORITIES.length; p++) {
    var pv = WORKFLOW_PRIORITIES[p];
    priorityOptions += '<option value="' + pv + '"' + ((step.priority || "") === pv ? " selected" : "") + ">" + workflowPriorityLabel(pv) + "</option>";
  }
  var hasFocus = !!(state && state.workflowFocusStep);
  var focusId = hasFocus ? state.workflowFocusStep : "";
  var isFocused = hasFocus && focusId === step.id;
  var showAll = !hasFocus || !!(state && state.workflowShowAll);
  var isOpen = isFocused || showAll;
  var moveBtns = steps.length > 1
    ? '<button type="button" class="btn ghost sm" data-wf-step-move="' + index + ':-1" aria-label="Move step up"' + (index === 0 ? " disabled" : "") + '>↑</button>' +
      '<button type="button" class="btn ghost sm" data-wf-step-move="' + index + ':1" aria-label="Move step down"' + (index === steps.length - 1 ? " disabled" : "") + '>↓</button>'
    : "";
  var removeBtn = steps.length > 1
    ? '<button type="button" class="btn ghost sm danger" data-wf-step-remove="' + index + '">Remove</button>'
    : "";
  var headerActions = moveBtns || removeBtn
    ? '<div class="row" style="gap:4px;margin:0">' + moveBtns + removeBtn + "</div>"
    : "";
  var hasAdv = !!(step.approval && step.approval.prompt) || !!step.check || !!step.notes || !(lockedIds && lockedIds.has(step.id));
  var advOpen = !!(step.approval && step.approval.prompt) || !!step.check || !!step.notes;
  var runnerLabel = step.runner ? displayNameOf(step.runner) : "Unassigned";
  var gateBadge = step.approval && step.approval.prompt ? '<span class="chip">Approval gate</span>' : "";
  var needsBadge = step.needs && step.needs.length ? '<span class="dim">after ' + esc(step.needs.join(", ")) + "</span>" : "";
  var coordinatorId = (SNAPSHOT && SNAPSHOT.manifest && SNAPSHOT.manifest.coordinator && SNAPSHOT.manifest.coordinator.id) || (SNAPSHOT && SNAPSHOT.members && SNAPSHOT.members[0] && SNAPSHOT.members[0].id) || "coordinator";
  var refineBusy = !!(state && state.workflowRefineBusy);
  var fieldsMarkup =
    '<div class="wf-phase-fields"' + (isOpen ? "" : " hidden") + ">" +
    '<label>Phase title<input data-f="wfTitle' + index + '" value="' + esc(step.title) + '"></label>' +
    '<div class="wf-phase-grid">' +
    '<label>Runner<select data-f="wfRunner' + index + '">' + runnerOptions + "</select></label>" +
    '<label>Priority<select data-f="wfPriority' + index + '">' + priorityOptions + "</select></label>" +
    '<label>Ephemeral<select data-f="wfEphemeral' + index + '">' + ephOptions + "</select></label>" +
    "</div>" +
    '<div><span class="lbl">Depends on</span><div class="wf-needs-pills">' + needsHtml + "</div></div>" +
    '<details class="wf-step-adv"' + (advOpen && hasAdv ? " open" : "") + "><summary>Step ID, approval gate &amp; notes</summary>" +
    '<div class="wf-step-adv-body">' +
    '<label>Step ID<input data-f="wfStepId' + index + '" value="' + esc(step.id) + '" maxlength="48"' + (lockedIds && lockedIds.has(step.id) ? " readonly" : "") + "></label>" +
    '<label>Approval gate prompt (optional)<input data-f="wfApproval' + index + '" value="' + esc((step.approval && step.approval.prompt) || "") + '" placeholder="Ask operator before running this phase"></label>' +
    '<label>Verification check (optional)<input data-f="wfCheck' + index + '" value="' + esc(step.check || "") + '" placeholder="Command or check proving this phase succeeded"></label>' +
    '<label>Notes (optional)<input data-f="wfNotes' + index + '" value="' + esc(step.notes || "") + '" placeholder="Instructions for this phase"></label>' +
    "</div></details>" +
    workflowStepDetailsMarkup(step) +
    '<div class="wf-refine-bar">' +
    '<input type="text" data-wf-refine-input="' + esc(step.id) + '" aria-label="Phase refinement instructions" placeholder="Ask ' + esc(coordinatorId) + ' to adjust this phase…" value="' + esc((state.workflowRefineDrafts && state.workflowRefineDrafts[step.id]) || "") + '"' + (refineBusy || state.workflowSaveBusy ? " disabled" : "") + ">" +
    '<button type="button" class="btn ghost sm" data-wf-refine-step="' + esc(step.id) + '"' + (refineBusy || state.workflowSaveBusy ? " disabled" : "") + ">" + (refineBusy ? "Refining…" : "Ask agent") + "</button>" +
    "</div>" +
    "</div>";

  if (!isOpen) {
    return (
      '<div class="wf-phase-collapsed">' +
      '<button type="button" class="wf-phase-summary" data-wf-phase-select="' + esc(step.id) + '">' +
      '<span class="wf-phase-summary-main"><b>Phase ' + (index + 1) + "</b><span>" + esc(step.title || step.id) + '</span><span class="chip">' + esc(runnerLabel) + "</span>" + gateBadge + needsBadge + "</span>" +
      '<span class="dim">Edit</span></button>' +
      fieldsMarkup +
      "</div>"
    );
  }
  return (
    '<div class="field wf-phase-card' + (isFocused ? " wf-step-focus" : "") + '">' +
    '<div class="wf-phase-head">' +
    '<div class="wf-phase-title-meta"><span class="lbl">Phase ' + (index + 1) + " of " + steps.length + " · " + esc(step.id) + "</span>" + gateBadge + "</div>" +
    headerActions +
    "</div>" +
    fieldsMarkup +
    "</div>"
  );
}
