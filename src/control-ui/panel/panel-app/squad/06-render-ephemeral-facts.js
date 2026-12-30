import { SNAPSHOT, coordinatorSessionKey, esc, faceMarkup, sessionKeyLine, squadQuery, state } from "../core/01-squad-query.js";
import { displayNameOf } from "../core/03-card-actions.js";
import { modelChoiceRows, optionsMarkup } from "./08b-team-check-model.js";
import { errorsMarkup } from "../forms/09-field-markup.js";
import { progressMarkup } from "../core/11-read-form.js";
import { render } from "../drawers/12-first-drawer-control.js";
// Bumped per ?scan=ephemerals&agent= fetch; a response carrying an older gen is dropped.
var HOST_SCAN_GEN = 0;
var fullDoctorRequest = null;
export function renderEphemeralFacts(e) {
  var rows = "";
  function row(label, value) {
    rows += "<span>" + esc(label) + "</span><span>" + value + "</span>";
  }
  var rawEph = null;
  var manifestEphs = SNAPSHOT && SNAPSHOT.manifest && SNAPSHOT.manifest.ephemerals ? SNAPSHOT.manifest.ephemerals : [];
  for (var i = 0; i < manifestEphs.length; i++) {
    if (manifestEphs[i].id === e.id) { rawEph = manifestEphs[i]; break; }
  }
  var effort = rawEph && rawEph.effort ? rawEph.effort : "";
  var persona = rawEph && rawEph.persona ? rawEph.persona : "";
  var scopedTools = rawEph && rawEph.tools && rawEph.tools.allow ? rawEph.tools.allow.length : 0;
  var live = state.live;
  var route = live && live.matrix && live.matrix.routes && live.matrix.routes[e.id];
  var promotion = live && live.promotions && live.promotions.find(function (p) { return p.id === e.id; });
  row("Model", esc([(e.applied && e.applied.model) || (route && route.model), route && route.source].filter(Boolean).join(" · ") || "Checking model"));
  var allowedModels = (e.allowedModels && e.allowedModels.length ? e.allowedModels : (rawEph && rawEph.allowedModels)) || [];
  if (allowedModels.length) row("Allowed models", esc(allowedModels.join(", ")));
  if (rawEph && rawEph.owner) row("Owner", esc(rawEph.owner));
  if (e.applied && e.applied.agentId) row("Workspace", esc(e.applied.agentId + (rawEph && rawEph.memory ? " · Private memory" : " · Dedicated")));
  if (promotion) {
    row("Review for " + promotion.target, esc(promotion.sessions + " completed workflow sessions over " + promotion.days + " days · " + promotion.workflows.join(", ")));
    row("Runners", esc(promotion.runners.join(", ")));
  }
  if (e.applied && e.applied.thinking) row("Thinking", esc(e.applied.thinking));
  if (effort) row("Effort", esc(effort));
  if (scopedTools) row("Scoped tools", esc(String(scopedTools)));
  if (e.applied && e.applied.runTimeoutSeconds != null) row("Run timeout", esc(String(e.applied.runTimeoutSeconds)) + " s");
  var pending = e.requiresProfileSupport || {};
  var pendingBits = [];
  if (pending.toolsAllow && pending.toolsAllow.length) pendingBits.push("tools allow");
  if (pending.toolsDeny && pending.toolsDeny.length) pendingBits.push("tools deny");
  if (pending.skills && pending.skills.length) pendingBits.push("skills");
  if (pending.sharedRoots && pending.sharedRoots.length) pendingBits.push("shared roots");
  if (pending.persona) pendingBits.push("persona");
  if (pendingBits.length) row("Unenforced", esc(pendingBits.join(", ")));
  var personaBlock = persona
    ? '<details class="prop-persona"><summary>Persona</summary><pre class="code-box" tabindex="0">' + esc(persona) + "</pre></details>"
    : "";
  return '<div class="kv">' + rows + "</div>" + personaBlock;
}

/** One line per member the Discover scan could not reach, with the host's reason — "" when none. */
function unscannedMarkup(unscanned) {
  if (!unscanned || !unscanned.length) return "";
  var html = "";
  for (var i = 0; i < unscanned.length; i++) {
    html += '<p class="dim" data-unscanned="' + esc(unscanned[i].memberId) + '">Could not scan ' + esc(displayNameOf(unscanned[i].memberId)) + ": " + esc(unscanned[i].reason) + "</p>";
  }
  return html;
}
export function renderDiscoverEphemerals() {
  if (!SNAPSHOT || !SNAPSHOT.manifest) return "";
  var btn = '<button type="button" class="btn ghost" data-discover-scan="1"' + (state.discoverBusy ? " disabled" : "") + ">" + (state.discoverBusy ? "Scanning…" : "Discover ephemerals") + "</button>";
  if (!state.discover) return '<section class="discover"><h3 class="lo-title">Discover ephemerals</h3><p class="dim">Scan all workspaces for skills that could be ephemerals.</p>' + btn + progressMarkup("discover", "Scanning workspaces", state.discoverBusy) + "</section>";
  var visible = [];
  for (var i = 0; i < state.discover.length; i++) {
    var found = false;
    for (var d = 0; d < state.discoverDismissed.length; d++) {
      if (state.discoverDismissed[d] === state.discover[i].name) { found = true; break; }
    }
    if (!found) visible.push(state.discover[i]);
  }
  // A failed add from a Discover card lands in state.errors; with no drawer open this section is the
  // only place on the SQUAD view that can show it.
  var drawerOpen = !!(state.add || state.node || state.move);
  var unscannedHtml = (drawerOpen ? "" : errorsMarkup("discover")) + unscannedMarkup(state.discoverUnscanned);
  if (!visible.length) return '<section class="discover"><h3 class="lo-title">Discover ephemerals</h3><p class="dim">No new ephemeral candidates found.</p>' + unscannedHtml + btn + "</section>";
  var sharedHtml = "";
  var memberSections = {};
  for (var j = 0; j < visible.length; j++) {
    var c = visible[j];
    var card = renderDiscoverCard(c);
    if (c.source && c.source.shared) {
      sharedHtml += card;
    } else if (c.source && c.source.memberId) {
      if (!memberSections[c.source.memberId]) memberSections[c.source.memberId] = "";
      memberSections[c.source.memberId] += card;
    }
  }
  var html = "";
  if (sharedHtml) html += '<div><h3 class="dim">Shared workspace</h3><div class="grid cards">' + sharedHtml + "</div></div>";
  var memberIds = [];
  for (var mk in memberSections) {
    if (Object.prototype.hasOwnProperty.call(memberSections, mk)) memberIds.push(mk);
  }
  memberIds.sort();
  for (var mi = 0; mi < memberIds.length; mi++) {
    html += '<div><h3 class="dim">' + esc(displayNameOf(memberIds[mi])) + "</h3>" + '<div class="grid cards">' + memberSections[memberIds[mi]] + "</div></div>";
  }
  return '<section class="discover"><h3 class="lo-title">Discover ephemerals</h3>' + btn + unscannedHtml + html + "</section>";
}

function renderDiscoverCard(c) {
  var shapeBadge = c.shape === "agent" ? '<span class="badge ok">agent</span>' : c.shape === "tool" ? '<span class="badge warn">tool</span>' : '<span class="badge">unsure</span>';
  var nameHtml = (c.emoji ? esc(c.emoji) + " " : "") + "<strong>" + esc(c.name) + "</strong> " + shapeBadge;
  var descHtml = c.description ? '<div class="dim">' + esc(c.description) + "</div>" : "";
  var signalsHtml = c.signals && c.signals.length ? '<div class="dim" style="font-size:0.85em">' + esc(c.signals.join("; ")) + "</div>" : "";
  var addLabel = c.shape === "agent" ? "Add as ephemeral" : "Add anyway";
  var addStyle = c.shape === "agent" ? "" : ' style="opacity:0.8"';
  var addBtn = '<button type="button" class="btn" data-discover-add="' + esc(c.name) + '"' + addStyle + (state.scanAddBusy ? " disabled" : "") + ">" + esc(addLabel) + "</button>";
  var dismissBtn = '<button type="button" class="btn ghost" data-discover-dismiss="' + esc(c.name) + '">Dismiss</button>';
  return '<div class="card" style="padding:12px">' + nameHtml + descHtml + signalsHtml + '<div class="row" style="margin-top:8px;gap:8px">' + addBtn + dismissBtn + "</div></div>";
}

// ADD Existing-agent "Their ephemerals" (?scan=ephemerals&agent=<id>) -----------------------------

/** The checklist under the Existing-agent form's picker: that agent's workspace skills that could join as ephemerals in the same save.
 * Pure; nothing is pre-checked. Loading, other-agent, refused and empty scans each say so in words. */
export function hostScanMarkup(scan, agentId) {
  if (!agentId) return "";
  var head = '<div class="field" data-hostscan-box="1"><span class="lbl">Their ephemerals</span>';
  if (!scan || scan.agent !== agentId || scan.busy) {
    return head + progressMarkup("hostscan:" + agentId, "Looking through " + agentId + "'s workspace", true) + "</div>";
  }
  var body = unscannedMarkup(scan.unscanned);
  if (!scan.candidates.length) {
    return head + body + (scan.unscanned.length ? "" : '<p class="dim">No ephemerals found in ' + esc(agentId) + "'s workspace.</p>") + "</div>";
  }
  for (var i = 0; i < scan.candidates.length; i++) {
    var c = scan.candidates[i];
    var badge = c.shape === "agent" ? '<span class="badge ok">agent</span>' : c.shape === "tool" ? '<span class="badge warn">tool</span>' : '<span class="badge">unsure</span>';
    body +=
      '<label class="chk"><input type="checkbox" data-hostscan-check="' + esc(c.name) + '"' + (scan.checked[c.name] ? " checked" : "") + "> " +
      (c.emoji ? esc(c.emoji) + " " : "") + esc(c.name) + " " + badge +
      (c.description ? ' <span class="dim">' + esc(c.description) + "</span>" : "") +
      "</label>";
  }
  return head + body + "</div>";
}
/** The hostScan state after a response for fetch generation gen. A response from a stale fetch leaves current untouched;
 * a missing or malformed body becomes an unscanned line instead of an empty list. */
function hostScanAfterResponse(current, gen, body) {
  if (!current || current.gen !== gen) return current;
  var ok = !!(body && body.candidates);
  return {
    agent: current.agent,
    gen: gen,
    busy: false,
    candidates: ok ? body.candidates : [],
    unscanned: ok ? body.unscanned || [] : [{ memberId: current.agent, reason: "the gateway did not answer the scan" }],
    checked: {},
  };
}
/** The proposedEphemeral of every checked candidate in scan, in list order. */
export function hostScanProposals(scan) {
  var out = [];
  if (!scan) return out;
  for (var i = 0; i < scan.candidates.length; i++) {
    if (scan.checked[scan.candidates[i].name]) out.push(scan.candidates[i].proposedEphemeral);
  }
  return out;
}
/** Fetch the deferred sync facts once per snapshot. Doctor paths are relative to that manifest. */
export function ensureFullDoctor() {
  if (!SNAPSHOT.syncPending || SNAPSHOT.configured === false) return;
  var request = { squad: SNAPSHOT.squad, manifest: SNAPSHOT.manifest };
  if (fullDoctorRequest?.squad === request.squad && fullDoctorRequest.manifest === request.manifest) return;
  fullDoctorRequest = request;
  void fetch(location.pathname + "?doctor=1" + squadQuery() + "&token=" + encodeURIComponent(SNAPSHOT.readToken || ""), { credentials: "include" })
    .then(function (r) { return r.ok ? r.json() : null; })
    .catch(function () { return null; })
    .then(function (body) {
      if (fullDoctorRequest !== request) return;
      fullDoctorRequest = null;
      if (SNAPSHOT.squad !== request.squad || SNAPSHOT.manifest !== request.manifest || !SNAPSHOT.syncPending) return;
      if (body && body.manifestDigest === SNAPSHOT.manifestDigest && Array.isArray(body.doctor)) SNAPSHOT.doctor = body.doctor;
      SNAPSHOT.syncPending = false;
      render();
    });
}
/** The agent the open Existing-agent form currently shows, "" when that form is not open. */
export function drawerHostAgent() {
  var sel = document.querySelector('#drawer select[data-f="hostAgent"]');
  return sel ? sel.value : "";
}
/** Starts a scan of agentId unless hostScan already holds (or is fetching) that agent. Never renders
 * synchronously — render() calls this — only once the response lands. */
export function ensureHostScan(agentId) {
  if (!agentId || (state.hostScan && state.hostScan.agent === agentId)) return;
  HOST_SCAN_GEN = HOST_SCAN_GEN + 1;
  var gen = HOST_SCAN_GEN;
  state.hostScan = { agent: agentId, gen: gen, busy: true, candidates: [], unscanned: [], checked: {} };
  var url = location.pathname + "?scan=ephemerals&agent=" + encodeURIComponent(agentId) + squadQuery() + "&token=" + encodeURIComponent(SNAPSHOT.readToken || "");
  void fetch(url, { credentials: "include" })
    .then(function (r) { return r.json(); })
    .catch(function () { return null; })
    .then(function (body) {
      var next = hostScanAfterResponse(state.hostScan, gen, body);
      if (next === state.hostScan) return;
      state.hostScan = next;
      render();
    });
}

export function findArchetype(key) {
  for (var i = 0; i < SNAPSHOT.archetypes.length; i++) {
    if (SNAPSHOT.archetypes[i].key === key) return SNAPSHOT.archetypes[i];
  }
  return null;
}

/** Whether the catalog reports at least one host agent this squad could still add; drives the Existing-agent tile's disabled state (addWhoMarkup)
 * and whether the drawer opens on the Existing-agent form (renderDrawer, currentForm). Loading and a failed agents source count as "no". */
export function hasUsableHostAgent(catalogState) {
  var agentsSource = catalogState && catalogState.agents;
  return !!(agentsSource && agentsSource.ok && agentsSource.data.some(function (a) { return !a.inSquad; }));
}

/** The ADD wizard's fallback Who step, reached only when no host agent is available (otherwise renderDrawer opens the Existing-agent form).
 * Pure over the catalogState it is given. The Existing-agent tile is disabled, with the reason under it, while the catalog is loading,
 * its agents source failed, or every host agent is already in a squad. */
function templateTile() {
  return (
    '<button type="button" class="tile" data-goto="/add=template">' +
    '<div class="name">From a Template</div>' +
    '<div class="role">an OpenClaw role, a Template package, or a ClawHub Template</div>' +
    "</button>"
  );
}

export function addWhoMarkup(catalogState) {
  var loading = !catalogState;
  var usable = hasUsableHostAgent(catalogState);
  var agentsSource = catalogState && catalogState.agents;
  var hostDisabled = loading || !usable;
  var hostReason = loading
    ? "loading the gateway's agents…"
    : !agentsSource || !agentsSource.ok
      ? "the gateway's agent list is unavailable: " + (agentsSource ? agentsSource.reason : "")
      : !usable
        ? "every agent this gateway runs is already in a squad"
        : "";
  var hostReasonHtml = hostReason ? '<div class="role dim">' + esc(hostReason) + "</div>" : "";
  return (
    '<button type="button" class="x" data-close="1" aria-label="Close">✕</button>' +
    "<h2>Add to the squad</h2>" +
    '<div class="grid arche-grid">' +
    '<button type="button" class="tile"' + (hostDisabled ? " disabled" : "") + ' data-goto="/add=host">' +
    '<div class="name">Existing agent</div>' +
    '<div class="role">an agent this gateway already runs</div>' +
    hostReasonHtml +
    "</button>" +
    '<button type="button" class="tile" data-goto="/add=shape:specialist">' +
    '<div class="name">New member</div>' +
    '<div class="role">a standing agent with its own workspace</div>' +
    "</button>" +
    templateTile() +
    '<button type="button" class="tile" data-goto="/add=shape:ephemeral">' +
    '<div class="name">Ephemeral</div>' +
    '<div class="role">runs on demand, with optional private memory for one owner</div>' +
    "</button>" +
    '<button type="button" class="tile" data-goto="/add=scan">' +
    '<div class="name">Scan workspace skills</div>' +
    '<div class="role">check the coordinator&#39;s workspace for named subagents to add</div>' +
    "</button>" +
    '<button type="button" class="tile" data-goto="/add=mcp">' +
    '<div class="name">Split MCP tool catalog</div>' +
    '<div class="role">cluster large MCP tool lists (e.g. 350 tools) into scoped ephemerals</div>' +
    "</button>" +
    "</div>" +
    '<div class="row" style="margin-top:12px">' +
    '<button type="button" class="btn ghost" data-refresh-catalog="1">Refresh</button></div>'
  );
}

/** The escape hatch from the Existing-agent form ("Advanced: create a new agent instead", /add=new): the New member / Ephemeral tiles
 * without the Existing-agent tile. */
export function addNewMarkup() {
  return (
    '<button type="button" class="x" data-close="1" aria-label="Close">✕</button>' +
    "<h2>Add to the squad</h2>" +
    '<div class="grid arche-grid">' +
    '<button type="button" class="tile" data-goto="/add=shape:specialist">' +
    '<div class="name">New member</div>' +
    '<div class="role">a standing agent with its own workspace</div>' +
    "</button>" +
    templateTile() +
    '<button type="button" class="tile" data-goto="/add=shape:ephemeral">' +
    '<div class="name">Ephemeral</div>' +
    '<div class="role">runs on demand, with optional private memory for one owner</div>' +
    "</button>" +
    '<button type="button" class="tile" data-goto="/add=scan">' +
    '<div class="name">Scan workspace skills</div>' +
    '<div class="role">check the coordinator&#39;s workspace for named subagents to add</div>' +
    "</button>" +
    '<button type="button" class="tile" data-goto="/add=mcp">' +
    '<div class="name">Split MCP tool catalog</div>' +
    '<div class="role">cluster large MCP tool lists (e.g. 350 tools) into scoped ephemerals</div>' +
    "</button>" +
    "</div>"
  );
}

/** The ADD wizard's second step for New member / Ephemeral: the archetype grid (every preset's shape, custom last), filtered to the tier the Who step picked. */
export function renderShapePicker(tier) {
  var archetypes = [];
  for (var i = 0; i < SNAPSHOT.archetypes.length; i++) {
    if (SNAPSHOT.archetypes[i].tier === tier) archetypes.push(SNAPSHOT.archetypes[i]);
  }
  var isEph = tier === "ephemeral";
  var tiles = "";
  for (var j = 0; j < archetypes.length; j++) {
    var a = archetypes[j];
    var sub = isEph ? a.purpose || "Custom ephemeral" : (a.role || "Custom member") + (a.domain ? " · " + a.domain : "");
    var face = faceMarkup({ id: isEph ? "ephemeral-" + (a.key || "") : a.role || a.key || "member" });
    tiles +=
      '<button type="button" class="tile arche" data-goto="/add=' + esc(encodeURIComponent(a.key)) + '">' +
      '<div class="face">' + face + "</div>" +
      '<div class="name">' + (isEph ? "Ephemeral" : "Member") + "</div>" +
      '<div class="role">' + esc(sub) + "</div>" +
      '<div class="role dim">' + esc(a.source) + "</div></button>";
  }
  return (
    '<button type="button" class="x" data-close="1" aria-label="Close">✕</button>' +
    "<h2>" + (isEph ? "Add ephemeral" : "Add member") + "</h2>" +
    '<p class="dim" style="margin:0 0 10px">Pick a shape</p>' +
    '<div class="grid arche-grid">' + tiles + "</div>"
  );
}

// ---------------------------------------------------------------------------------------------
// SCAN SKILLS (/add=scan): scan the coordinator's workspace for named subagents and add them in one click. Candidates come from the
// catalog's scanWorkspaceSkills source (shape "agent"). Reached from the ADD wizard tiles and the SQUAD view's NEXT STEPS card.
// Three states in one drawer, nothing written without a click:
//   1. the checklist (renderScanChecklist): nothing pre-checked; tool/unsure candidates sit collapsed under Advanced with a reason.
//   2. "Add checked" (scanDraft().confirming): the plain proposedEphemeral per checked candidate, shown before writing; Confirm posts, Cancel returns to 1.
//   3. "Ask <coordinator>" (state.scanAskResult): the coordinator's scan-propose reply paired against the plain derivation; Approve posts the
//      coordinator's version (plain for uncovered candidates), Discard returns to 1. A failed or non-JSON reply never reaches this state: post() sets state.errors.
//      The server narrows a reply to id/purpose/skills/model/thinking and pairScanProposal re-derives that safe set (safeScanProposalEphemeral),
//      so a proposal changes a specialist's purpose, never privileges (sharedRoots, tools). Coordinator entries that matched no candidate
//      show collapsed under their own Advanced disclosure.
/** Lazily creates state.scan like createDraft() does for state.create: checkbox selections only, never derived from the manifest;
 * committed only by a Confirm/Approve click via postScanEphemerals(). */
export function scanDraft() {
  if (!state.scan) state.scan = { checked: {}, confirming: false };
  return state.scan;
}
/** The catalog's scanWorkspaceSkills source, resolved against state.catalog leniently: a null catalog and an ok:false source both read as "not ready". */
function scanSource() {
  var lead = scanLead();
  if (lead === SNAPSHOT.manifest.coordinator.id) return state.catalog && state.catalog.scanWorkspaceSkills;
  return leadScanSource(lead, state.discover, state.discoverUnscanned);
}
/** Whose workspace /add=scan is showing: /add=scan:<id> names a lead, bare /add=scan the coordinator. */
export function scanLead() {
  var add = state.add || "";
  return add.indexOf("scan:") === 0 && add.length > 5 ? add.slice(5) : SNAPSHOT.manifest.coordinator.id;
}
/** A non-coordinator lead's SCAN SKILLS source, read from the Discover scan (which already walks
 * every member's workspace) in the catalog source's { ok, data | reason } shape. null while Discover
 * has not answered yet. */
function leadScanSource(lead, discover, unscanned) {
  if (!discover) return null;
  for (var i = 0; i < (unscanned || []).length; i++) {
    if (unscanned[i].memberId === lead) return { ok: false, reason: "Could not scan " + lead + ": " + unscanned[i].reason };
  }
  var data = [];
  for (var j = 0; j < discover.length; j++) {
    if (discover[j].source && discover[j].source.memberId === lead) data.push(discover[j]);
  }
  return { ok: true, data: data };
}
/** scanSource().data when ok, else []: the single read point for the candidate list. */
export function scanCandidates() {
  var src = scanSource();
  return src && src.ok ? src.data : [];
}
/** Splits candidates by shape: "agent" goes in the main checklist; "tool" and "unsure" go under the collapsed "not offered" disclosure
 * (scanExcludedReason says why) and can still be checked. */
function scanSkillGroups(candidates) {
  var agent = [];
  var excluded = [];
  for (var i = 0; i < candidates.length; i++) {
    if (candidates[i].shape === "agent") agent.push(candidates[i]);
    else excluded.push(candidates[i]);
  }
  return { agent: agent, excluded: excluded };
}
/** Why scanSkillGroups() put a non-"agent" candidate under Advanced instead of the main checklist:
 * the classifier's own first signal when it has one, else a generic line for the shape alone. */
function scanExcludedReason(candidate) {
  var specialist = candidate.shape === "tool" ? "looks like a tool, not an agent" : "the classifier could not tell what this is";
  var signals = candidate.signals || [];
  return signals.length ? specialist + " — " + signals[0] : specialist;
}
/** The evidence a candidate's checkbox row offers "on demand rather than shouting" — a <details>
 * disclosure of classifySkillShape's own signals, collapsed by default; "" when there are none. */
function scanEvidenceMarkup(signals) {
  if (!signals || !signals.length) return "";
  var items = "";
  for (var i = 0; i < signals.length; i++) items += "<li>" + esc(signals[i]) + "</li>";
  return "<details><summary>Evidence</summary><ul>" + items + "</ul></details>";
}
function scanCandidateRowMarkup(candidate, checked, disabled) {
  var face = candidate.emoji ? esc(candidate.emoji) + " " : "";
  return (
    '<div class="field">' +
    '<label class="chk"><input type="checkbox" data-scan-check="' + esc(candidate.name) + '"' +
    (checked ? " checked" : "") + (disabled ? " disabled" : "") + ">" + face + esc(candidate.name) + "</label>" +
    (candidate.description ? '<span class="lbl">' + esc(candidate.description) + "</span>" : "") +
    scanEvidenceMarkup(candidate.signals) +
    "</div>"
  );
}
function scanExcludedRowMarkup(candidate, checked, disabled) {
  var face = candidate.emoji ? esc(candidate.emoji) + " " : "";
  return (
    '<div class="field">' +
    '<label class="chk"><input type="checkbox" data-scan-check="' + esc(candidate.name) + '"' +
    (checked ? " checked" : "") + (disabled ? " disabled" : "") + ">" + face + esc(candidate.name) + "</label>" +
    '<span class="lbl">' + esc(scanExcludedReason(candidate)) + "</span>" +
    scanEvidenceMarkup(candidate.signals) +
    "</div>"
  );
}
/** One ephemeral per checked candidate, from its own proposedEphemeral; pure, so "Add checked"'s preview and confirmed POST use the same list. */
export function buildScanEphemerals(candidates, checked) {
  var out = [];
  for (var i = 0; i < candidates.length; i++) {
    if (checked[candidates[i].name]) out.push(candidates[i].proposedEphemeral);
  }
  return out;
}
/** One ephemeral's read-only preview (id/purpose/skills, plus model/thinking when the coordinator's proposal carries them), shared by the confirm step
 * and the proposal comparison. Shows every field a scan-propose reply may carry into the manifest; keep SCAN_PROPOSAL_SAFE_FIELDS in lockstep. */
function scanEphemeralPreviewMarkup(ephemeral, editable) {
  var skills = ephemeral.skills || [];
  var chips = "";
  for (var i = 0; i < skills.length; i++) chips += '<span class="tag">' + esc(skills[i]) + "</span>";
  if (ephemeral.model && !editable) chips += '<span class="tag">' + esc(ephemeral.model) + "</span>";
  if (ephemeral.thinking) chips += '<span class="tag">' + esc(ephemeral.thinking) + "</span>";
  return (
    '<div class="field"><span class="lbl">' + esc(ephemeral.id) + "</span>" +
    '<p class="dim" style="margin:0">' + esc(ephemeral.purpose) + "</p>" +
    (chips ? "<div>" + chips + "</div>" : "") +
    (editable ? scanModelSelectMarkup(ephemeral) : "") +
    "</div>"
  );
}
/** The model picker on an ephemeral about to be added: <select data-f-eph-model=id> of Inherit, the catalog's model rows, and the current value when unlisted.
 * The choice lives in scanDraft().models and is folded into the manifest POST by postScanEphemerals. */
function scanModelSelectMarkup(ephemeral) {
  var picked = state.scan && state.scan.models;
  var value = picked && Object.prototype.hasOwnProperty.call(picked, ephemeral.id) ? picked[ephemeral.id] : ephemeral.model || "";
  var source = state.catalog && state.catalog.models;
  var rows = source && source.ok ? modelChoiceRows(source.data, SNAPSHOT.manifest && SNAPSHOT.manifest.modelRouting) : [];
  var known = false;
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].value === value) { known = true; break; }
  }
  var options = '<option value=""' + (value === "" ? " selected" : "") + ">Inherit</option>" + optionsMarkup(rows, value);
  if (value !== "" && !known) options += '<option value="' + esc(value) + '" selected>' + esc(value) + "</option>";
  return '<select data-f-eph-model="' + esc(ephemeral.id) + '" aria-label="Model for ' + esc(ephemeral.id) + '">' + options + "</select>";
}
/** The operator's picked models applied onto ephemerals about to be posted: a picked id gets that
 * model ("" = Inherit drops the field); an id nobody touched is posted as it came. Copies, never
 * mutates. */
export function applyScanModels(ephemerals) {
  var picked = (state.scan && state.scan.models) || {};
  var out = [];
  for (var i = 0; i < ephemerals.length; i++) {
    var copy = {};
    for (var k in ephemerals[i]) {
      if (Object.prototype.hasOwnProperty.call(ephemerals[i], k)) copy[k] = ephemerals[i][k];
    }
    if (Object.prototype.hasOwnProperty.call(picked, copy.id)) {
      if (picked[copy.id]) copy.model = picked[copy.id];
      else delete copy.model;
    }
    out.push(copy);
  }
  return out;
}
/** Client-side defense in depth: the server (SCAN_PROPOSAL_FIELD_MASK in panel-actions.ts) already narrows a scan-propose reply to these fields, and
 * pairScanProposal re-derives a plain object from this list so fields the preview never shows (sharedRoots, tools.allow) cannot reach
 * approveScanProposal()'s POST. Keep identical to what scanEphemeralPreviewMarkup renders. */
var SCAN_PROPOSAL_SAFE_FIELDS = ["id", "purpose", "skills", "model", "thinking"];
function safeScanProposalEphemeral(ephemeral) {
  var out = {};
  for (var i = 0; i < SCAN_PROPOSAL_SAFE_FIELDS.length; i++) {
    var key = SCAN_PROPOSAL_SAFE_FIELDS[i];
    if (Object.prototype.hasOwnProperty.call(ephemeral, key)) out[key] = ephemeral[key];
  }
  return out;
}
/** Pairs the coordinator's scan-propose reply against each asked candidate's plain derivation, in asked order. An entry is claimed by the first
 * unclaimed candidate whose name appears in its skills array; an uncovered candidate pairs with proposed: null and approveScanProposal() falls back
 * to the plain derivation. A claimed entry's proposed goes through safeScanProposalEphemeral(). Entries no candidate claims are returned under
 * "discarded" with the reason, so renderScanProposal can show them. */
export function pairScanProposal(candidates, proposal) {
  var claimed = {};
  var rows = [];
  for (var i = 0; i < candidates.length; i++) {
    var c = candidates[i];
    var proposed = null;
    for (var j = 0; j < proposal.length; j++) {
      if (claimed[j]) continue;
      var skills = proposal[j].skills || [];
      var hit = false;
      for (var s = 0; s < skills.length; s++) {
        if (skills[s] === c.name) { hit = true; break; }
      }
      if (hit) { proposed = safeScanProposalEphemeral(proposal[j]); claimed[j] = true; break; }
    }
    rows.push({ name: c.name, plain: c.proposedEphemeral, proposed: proposed });
  }
  var discarded = [];
  for (var k = 0; k < proposal.length; k++) {
    if (claimed[k]) continue;
    discarded.push({
      entry: safeScanProposalEphemeral(proposal[k]),
      reason: "none of the asked candidates' skills name this entry — it was never added",
    });
  }
  return { rows: rows, discarded: discarded };
}
/** The default state: a checkbox per candidate (split by shape, nothing pre-checked) plus "Add checked" (opens the confirm step) and
 * "Ask <coordinator> to set these up" (posts scan-propose). Both disable while an ask is in flight so they cannot race the manifest read the reply compares against. */
export function renderScanChecklist() {
  var draft = scanDraft();
  var coordinatorId = scanLead();
  var src = scanSource();
  if (!src || !src.ok) {
    var forCoordinator = coordinatorId === SNAPSHOT.manifest.coordinator.id;
    var reason = src && !src.ok ? src.reason : forCoordinator ? "loading the gateway's catalog…" : "looking through " + coordinatorId + "'s workspace…";
    var refreshAttr = forCoordinator ? 'data-refresh-catalog="1"' : 'data-discover-scan="1"';
    return (
      '<p class="dim">' + esc(reason) + "</p>" +
      '<div class="row" style="margin-top:8px"><button type="button" class="btn ghost" ' + refreshAttr + ">Refresh</button></div>"
    );
  }
  if (!src.data.length) {
    return '<p class="dim">No named subagents found in ' + esc(coordinatorId) + "'s workspace.</p>";
  }
  var groups = scanSkillGroups(src.data);
  var busy = state.scanAskBusy;
  var mainHtml = "";
  for (var i = 0; i < groups.agent.length; i++) {
    mainHtml += scanCandidateRowMarkup(groups.agent[i], !!draft.checked[groups.agent[i].name], busy);
  }
  if (!groups.agent.length) {
    mainHtml = '<p class="dim">Nothing here classified as an agent — ' + groups.excluded.length + " excluded candidate" + (groups.excluded.length === 1 ? "" : "s") + " below.</p>";
  }
  var excludedHtml = "";
  for (var j = 0; j < groups.excluded.length; j++) {
    excludedHtml += scanExcludedRowMarkup(groups.excluded[j], !!draft.checked[groups.excluded[j].name], busy);
  }
  var excludedBlock = groups.excluded.length
    ? "<details><summary>Advanced — " + groups.excluded.length + " not offered</summary>" +
      '<p class="dim" style="margin:6px 0">Not classified as an agent, but the classifier can be wrong — check one to add it anyway.</p>' +
      excludedHtml + "</details>"
    : "";
  var anyChecked = false;
  for (var k = 0; k < src.data.length; k++) {
    if (draft.checked[src.data[k].name]) { anyChecked = true; break; }
  }
  var askLabel = busy ? "Asking " + esc(coordinatorId) + "…" : "Ask " + esc(coordinatorId) + " to set these up";
  var askHint = progressMarkup("scan-ask", "Asking " + coordinatorId, busy) + (busy ? sessionKeyLine(coordinatorSessionKey(coordinatorId, "scan")) : "");
  return (
    '<div class="form">' + mainHtml + "</div>" +
    excludedBlock +
    '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">' +
    '<button type="button" class="btn" data-scan-add="1"' + (anyChecked && !busy ? "" : " disabled") + ">Add checked</button>" +
    '<button type="button" class="btn ghost" data-scan-ask="1"' + (anyChecked && !busy ? "" : " disabled") + ">" + askLabel + "</button>" +
    "</div>" +
    askHint
  );
}
/** "Add checked"'s confirm step: exactly what buildScanEphemerals() would post, shown before sending; Cancel returns to the checklist with the checkboxes kept. */
export function renderScanConfirm() {
  var draft = scanDraft();
  var ephemerals = buildScanEphemerals(scanCandidates(), draft.checked);
  var rows = "";
  for (var i = 0; i < ephemerals.length; i++) rows += scanEphemeralPreviewMarkup(ephemerals[i], true);
  return (
    '<p class="dim" style="margin:0 0 10px">' + ephemerals.length + (ephemerals.length === 1 ? " ephemeral" : " ephemerals") + " will be added to the manifest once you confirm.</p>" +
    '<div class="form">' + rows + "</div>" +
    errorsMarkup("drawer") +
    '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">' +
    '<button type="button" class="btn" data-scan-confirm-add="1"' + (state.scanAddBusy ? " disabled" : "") + ">" + (state.scanAddBusy ? "Adding…" : "Confirm add") + "</button>" +
    '<button type="button" class="btn ghost" data-scan-cancel-add="1"' + (state.scanAddBusy ? " disabled" : "") + ">Cancel</button>" +
    "</div>"
  );
}
/** The "Ask <coordinator>" review: pairScanProposal()'s rows, the plain derivation beside the coordinator's profile for the same skill
 * (or a note that none came back, so Approve uses the plain one), plus a collapsed Advanced disclosure for coordinator entries that matched no candidate.
 * Never applied on its own: Approve calls approveScanProposal(), Discard drops state.scanAskResult. */
export function renderScanProposal() {
  var askResult = state.scanAskResult;
  if (!askResult) return "";
  var coordinatorId = scanLead();
  var paired = pairScanProposal(askResult.candidates, askResult.proposal);
  var rows = paired.rows;
  var html = "";
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    html +=
      '<p class="dim" style="margin:10px 0 4px">' + esc(r.name) + "</p>" +
      '<div style="display:flex;gap:12px;flex-wrap:wrap">' +
      '<div style="flex:1;min-width:160px"><p class="dim" style="margin:0 0 4px">Plain</p>' + scanEphemeralPreviewMarkup(r.plain, !r.proposed) + "</div>" +
      '<div style="flex:1;min-width:160px"><p class="dim" style="margin:0 0 4px">' + esc(coordinatorId) + "'s proposal</p>" +
      (r.proposed ? scanEphemeralPreviewMarkup(r.proposed, true) : '<p class="dim">no profile returned — the plain version will be added instead</p>') +
      "</div></div>";
  }
  var discardedHtml = "";
  for (var d = 0; d < paired.discarded.length; d++) {
    discardedHtml +=
      '<div class="field">' +
      scanEphemeralPreviewMarkup(paired.discarded[d].entry) +
      '<span class="lbl">' + esc(paired.discarded[d].reason) + "</span>" +
      "</div>";
  }
  var discardedBlock = paired.discarded.length
    ? "<details><summary>Advanced — " + paired.discarded.length +
      (paired.discarded.length === 1 ? " entry" : " entries") + " from " + esc(coordinatorId) + " not used</summary>" +
      discardedHtml + "</details>"
    : "";
  return (
    html +
    discardedBlock +
    sessionKeyLine(askResult.sessionKey) +
    errorsMarkup("drawer") +
    '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">' +
    '<button type="button" class="btn" data-scan-approve="1"' + (state.scanAddBusy ? " disabled" : "") + ">" + (state.scanAddBusy ? "Adding…" : "Approve and add") + "</button>" +
    '<button type="button" class="btn ghost" data-scan-discard="1"' + (state.scanAddBusy ? " disabled" : "") + ">Discard</button>" +
    "</div>"
  );
}
