import { ID_PATTERN, splitList } from "../../../../tab-rules/edit-model.js";
import { SNAPSHOT, enterSquad, esc, replaceSnapshot, squadTitle, state, switchSquad } from "../core/01-squad-query.js";
import { announceSquadReady } from "../core/03-card-actions.js";
import { createArgs, reopenOnSquad } from "./04-create-draft.js";
import { findMember, isHostMember, readinessMarkup } from "../squad/04b-empty-catalog.js";
import { upCommand } from "../squad/05b-away-recap-markup.js";
import { clearErrors, setErrors } from "../forms/09-field-markup.js";
import { copyText, post, progressMarkup, toast, waitJob } from "../core/11-read-form.js";
import { confirmDanger } from "../core/11c-danger-confirm.js";
import { render } from "./12-first-drawer-control.js";
import { DEFAULT_PRESET, catalogProposals, knownToolNames, stockForRole, toolsWord, welcomeDraft } from "./12a-welcome-view.js";
import { isUpgradeProposal, proposalUpgradeDiffMarkup, renderProposalsMarkup, settlePlanReveal, syncProposalChip } from "./12c-squad-proposals.js";
import { go } from "../core/13b-on-browse-click.js";
export async function createStarter() {
  var w = welcomeDraft();
  var id = String(w.id || "").trim();
  if (!ID_PATTERN.test(id)) {
    setErrors(["the id may only use lowercase letters, numbers and dashes"], "welcome");
    render();
    return;
  }
  if (state.createBusy || !w.preset) return;
  var autoLocal = !w.localModel && typeof state !== "undefined" && state && state.catalog && state.catalog.models && state.catalog.models.ok
    ? (state.catalog.models.data.find(function (m) { return m && m.local === true && m.available === true; }) || {}).key || ""
    : "";
  var args = createArgs({ ...w, id: id, name: String(w.name || "").trim() || id, ...(autoLocal ? { localModel: autoLocal } : {}) });
  if (args.errors) {
    setErrors(args.errors, "welcome");
    render();
    return;
  }
  if (w.lead && args.preset !== DEFAULT_PRESET) args.coordinator = w.lead;
  state.createBusy = true;
  render();
  var parsed = await post(location.pathname + "/action", { nonce: SNAPSHOT.nonce, action: "create-squad", args: args }, "welcome");
  state.createBusy = false;
  if (!parsed || !parsed.ok) {
    render();
    return;
  }
  state.create = null;
  state.welcome = null;
  if (SNAPSHOT.configured === false) {
    reopenOnSquad(parsed.snapshot.squad.id, "#fight&up=1");
    return;
  }
  replaceSnapshot(parsed.snapshot);
  enterSquad();
  void openStartStep("");
}

// ---- Start step ---------------------------------------------------------------------------------
function upRequest(up, confirm) {
  var args = { confirm: confirm };
  if (up.ack) args.acknowledgeTemplateRisk = true;
  if (confirm && up.backingAck) {
    args.approvedBackings = (up.plan.newBackings || []).map(function (entry) { return entry.id; });
    args.backingReview = up.plan.backingReview;
  }
  if (up.proposalId) {
    args.id = up.proposalId;
    if (confirm) args.proposalReview = up.proposalReview;
    return { action: "squad-proposal-approve", args: args };
  }
  return { action: "squad-up", args: args };
}
function upErrorText(body, fallback) {
  return body?.errors?.[0] || state.errors?.[0] || fallback;
}
function revealStartStep() {
  var step = /** @type {HTMLElement | null} */ (document.querySelector(".view:not([hidden]) .start"));
  if (!step) return;
  step.focus?.({ preventScroll: true });
  step.scrollIntoView?.({ block: step.offsetHeight > window.innerHeight ? "start" : "nearest" });
}
export function closeStartStep() {
  var up = state.up;
  if (!up || up.phase === "running" || up.phase === "done") return;
  progressMarkup("squad-review", "", false);
  state.up = null;
  render();
  if (!up.proposalId) return;
  var controls = document.querySelectorAll(".view:not([hidden]) [data-prop-approve]");
  for (var control of controls) {
    if (control.getAttribute("data-prop-approve") === up.proposalId) control.focus();
  }
}
export async function openStartStep(proposalId) {
  var proposal = null;
  var list = catalogProposals();
  for (var i = 0; i < list.length; i++) if (list[i].id === proposalId) proposal = list[i];
  state.up = { proposalId: proposalId || "", squadId: proposal ? proposal.squad.id : "", phase: "loading", plan: null, ack: false, error: "", failedId: "", step: 0, of: 0 };
  var up = state.up;
  up.proposal = proposal;
  up.upgrade = isUpgradeProposal(proposal);
  up.squadName = proposal?.squad.name || up.squadId;
  render();
  if (proposalId) revealStartStep();
  var req = upRequest(up, false);
  var parsed = await post(location.pathname + "/action", { nonce: SNAPSHOT.nonce, action: req.action, args: req.args }, "welcome", function () { return state.up !== up; });
  if (state.up !== up) return;
  progressMarkup("squad-review", "", false);
  if (!parsed || !parsed.ok || !parsed.plan) {
    up.phase = "planfail";
    up.error = upErrorText(parsed, "could not read the plan");
  } else {
    up.phase = "plan";
    up.plan = parsed.plan;
    up.proposalReview = parsed.proposalReview;
    up.upgradeDiff = parsed.upgradeDiff;
    up.upgrade = parsed.mode === "upgrade";
  }
  clearErrors();
  render();
  revealStartStep();
}
function upNeedsAck(up) {
  var risk = up && up.plan && up.plan.templateRisk;
  return !!(risk && risk.warnings && risk.warnings.length);
}
export function upCanStart(up) {
  if (!up || (up.phase !== "plan" && up.phase !== "failed")) return false;
  if (up.phase === "failed" && up.reviewRequired) return true;
  return (!upNeedsAck(up) || up.ack) && (!(up.plan && up.plan.newBackings && up.plan.newBackings.length) || up.backingAck);
}
function upMemberState(up, index, member) {
  if (up.phase === "done") return { cls: "ok", text: "ready" };
  if (up.phase === "failed" && up.failedId === member.id) return { cls: "ko", text: "failed" };
  if (up.phase === "running") {
    if (up.of > 0) {
      if (index < up.step) return { cls: "ok", text: "created" };
      return index === up.step ? { cls: "warn", text: "creating…" } : { cls: "dim", text: "waiting" };
    }
    return { cls: "warn", text: "working…" };
  }
  return { cls: "dim", text: member.state || "" };
}
/** The start step card. command is the terminal equivalent, shown as secondary text ("" hides it). */
export function startStepMarkup(up, command) {
  if (!up) return "";
  var title = up.upgrade ? "Confirm upgrade" : up.proposalId ? "Confirm squad setup" : "Start your squad";
  if (up.upgrade && up.phase === "running") title = "Upgrade in progress";
  if (up.upgrade && up.phase === "planfail") title = "Could not review upgrade";
  if (up.squadName) title += " · " + esc(up.squadName);
  var html = '<section class="' + (up.proposalId ? "prop-review" : "panel") + ' start" tabindex="-1" aria-labelledby="start-title"><h2 id="start-title">' + title + '</h2>';
  var close = '<button type="button" class="btn ghost" data-up-close="1">' + (up.proposalId ? "Back to plan" : "Not now") + '</button>';
  if (up.phase === "loading") {
    return html + '<div role="status">' + progressMarkup("squad-review", up.upgrade ? "Checking upgrade…" : "Checking what each member needs…", true) + '</div><div class="row">' + close + "</div></section>";
  }
  if (up.phase === "planfail") {
    return html + '<p class="err" role="alert">' + esc(up.error) + '</p><div class="row">' + close + "</div></section>";
  }
  if (up.upgradeDiff) html += proposalUpgradeDiffMarkup(up.upgradeDiff);
  var members = (up.plan && up.plan.members) || [];
  var changes = [];
  if (up.plan && up.plan.creationImage) changes.push("use the pinned NVIDIA OpenClaw image");
  if (up.plan && up.plan.creationPolicy) changes.push("start with network access blocked");
  if (changes.length) html += '<p class="os-defaults">New OpenShell sandboxes on this Gateway will ' + changes.join(" and ") + ".</p>";
  var rows = "";
  for (var i = 0; i < members.length; i++) {
    var st = upMemberState(up, i, members[i]);
    rows +=
      '<li class="srow"><span class="sname">' + esc(members[i].name || members[i].id) + ' <span class="dim">' + esc(members[i].tier || "") + "</span></span>" +
      '<span class="show">' + esc(members[i].how || "") + "</span>" +
      '<span class="sstate ' + st.cls + '">' + esc(st.text) + "</span></li>";
  }
  if (rows) html += (up.upgrade ? "" : '<p class="dim">Each member is created on the gateway, one after another.</p>') + '<ol class="srows">' + rows + "</ol>";
  var busy = up.phase === "running" || up.phase === "done";
  if (up.plan && typeof up.plan.pickerDelta === "number" && (!up.upgrade || up.plan.pickerDelta > 0)) {
    html += '<p class="dim">Agent picker: +' + esc(String(up.plan.pickerDelta)) + ' persistent identities. Attachments and prompt-only lanes add none.</p>';
  }
  var backings = (up.plan && up.plan.newBackings) || [];
  if (backings.length) {
    var list = backings.map(function (entry) {
      return "<li>" + esc(entry.id) + " · " + esc(entry.workspace) + (entry.privateMemory ? " · retains private notes" : "") + "</li>";
    }).join("");
    html += '<div class="risk" role="group" aria-label="Persistent backing agents"><p class="warn">These profiles create persistent agents and workspaces.</p><ul>' + list + "</ul>" +
      '<label class="chk"><input type="checkbox" data-up-backing-ack="1"' + (up.backingAck ? " checked" : "") + (busy ? " disabled" : "") + "> I approve creating these backing agents</label></div>";
  }
  if (!busy && up.plan && up.plan.readiness) html += readinessMarkup(up.plan.readiness);
  if (upNeedsAck(up)) {
    var warns = "";
    var ws = up.plan.templateRisk.warnings;
    for (var w = 0; w < ws.length; w++) warns += "<li>" + esc(ws[w]) + "</li>";
    html +=
      '<div class="risk" role="group" aria-label="Template warnings"><p class="warn">These Templates need your review before they run.</p><ul>' + warns + "</ul>" +
      '<label class="chk"><input type="checkbox" data-up-ack="1"' + (up.ack ? " checked" : "") + (busy ? " disabled" : "") + "> I reviewed these Templates</label></div>";
  }
  if (busy) {
    var status = up.phase === "done" ? "Refreshing squad…" : up.upgrade ? "Applying upgrade…" : "Starting…";
    if (up.phase === "running" && up.of > 0) status += " Step " + Math.min(up.step + 1, up.of) + " of " + up.of;
    return html + '<div role="status">' + progressMarkup("squad-apply", status, true) + "</div></section>";
  }
  if (up.phase === "failed") {
    html += '<p class="err" role="alert">' + (up.failedId ? "Could not start " + esc(up.failedId) + ": " : "") + esc(up.error) + "</p>";
  } else if (up.error) {
    html += '<p class="err" role="alert">' + esc(up.error) + "</p>";
  }
  var label = up.upgrade ? "Approve upgrade" : "START";
  html += '<div class="row"><button type="button" class="btn w-big" data-up-start="1"' + (upCanStart(up) ? "" : " disabled") + ">" +
    (up.reviewRequired ? "Review again" : up.phase === "failed" ? (up.upgrade ? "Retry upgrade" : "TRY AGAIN") : label) + "</button>" + close + "</div>";
  if (command) {
    html += '<p class="dim">Prefer a terminal? <code>' + esc(command) + '</code><button type="button" class="btn ghost" data-copy="' + esc(command) + '">Copy</button></p>';
  }
  return html + "</section>";
}
function upSquadId(up, result) {
  var fromResult = result && (result.squadId || (result.squad && (result.squad.id || result.squad)));
  if (typeof fromResult === "string" && fromResult) return fromResult;
  return up.squadId || (SNAPSHOT.configured === false ? "" : SNAPSHOT.squad.id);
}
export async function startUp() {
  var up = state.up;
  if (!upCanStart(up)) return;
  if (up.reviewRequired) return openStartStep(up.proposalId);
  var squadId = SNAPSHOT.squad?.id;
  var resultSquadId = up.proposalId ? up.squadId : squadId;
  function stale() { return state.up !== up; }
  up.phase = "running";
  up.error = "";
  up.failedId = "";
  up.step = 0;
  up.of = 0;
  render();
  var req = upRequest(up, true);
  var body = await post(location.pathname + "/action", { nonce: SNAPSHOT.nonce, action: req.action, args: req.args, async: true }, "welcome", stale);
  if (stale()) return;
  if (!body || !body.ok) {
    progressMarkup("squad-apply", "", false);
    up.reviewRequired = body?.reviewRequired === true;
    up.phase = up.reviewRequired ? "failed" : "plan";
    up.error = upErrorText(body, up.upgrade ? "Could not apply the upgrade" : "could not start the squad");
    clearErrors();
    render();
    return;
  }
  clearErrors();
  var job = body.jobId
    ? await waitJob(body.jobId, "", function (j) { up.step = j.step || 0; up.of = j.of || 0; render(); }, squadId, req.action, stale, resultSquadId)
    : { state: "done", result: body };
  if (!job || stale()) return;
  progressMarkup("squad-apply", "", false);
  var result = job.result && typeof job.result === "object" ? job.result : {};
  if (result.nonce) SNAPSHOT.nonce = result.nonce;
  if (job.state !== "done") {
    up.phase = "failed";
    up.reviewRequired = result.reviewRequired === true;
    up.error = result.errors?.[0] || job.errors?.[0] || (up.upgrade ? "Could not apply the upgrade" : "the squad did not start");
    up.failedId = (result.failed && result.failed.id) || "";
    render();
    return;
  }
  up.phase = "done";
  if (up.proposalId) {
    state.proposals = catalogProposals().filter(function (p) { return p.id !== up.proposalId; });
  }
  render();
  await landOnReady(upSquadId(up, result), up.upgrade);
}
/** Loads the squad's fresh snapshot, shows SQUAD and announces the squad is ready. */
async function landOnReady(squadId, upgrade) {
  var up = state.up;
  state.proposalOpen = false;
  if (SNAPSHOT.configured === false) {
    state.up = null;
    try { window.name = "clawsquads-ready:" + squadId; } catch (e) { /* frame forbids window.name */ }
    reopenOnSquad(squadId, "#fight");
    return;
  }
  await switchSquad(squadId);
  progressMarkup("squad-apply", "", false);
  if (up && state.up === up) {
    state.up = null;
    render();
  }
  if (state.errors && state.errors.length) {
    toast((upgrade ? "Upgrade applied. Refresh failed. " : "") + state.errors.join(" "), "err");
    return;
  }
  go("#fight");
  if (upgrade) toast(squadTitle(SNAPSHOT) + " upgraded", "ok");
  else announceSquadReady();
}
function unprovisionedCount() {
  var n = 0;
  var members = SNAPSHOT.members || [];
  for (var i = 0; i < members.length; i++) if (members[i].provisioned === false && !isHostMember(members[i].id)) n++;
  return n;
}
/** SQUAD view slim banner while any member is not created on the gateway yet. */
function startSquadBlock() {
  if (state.up || SNAPSHOT.configured === false) return "";
  var n = unprovisionedCount();
  if (!n) return "";
  var cmd = upCommand();
  return (
    '<section class="start-cta slim" aria-label="Start the squad">' +
    '<span class="sc-text">' + n + (n === 1 ? " member" : " members") + " not on the gateway yet.</span>" +
    '<button type="button" class="btn" data-up-open="1">Start squad</button>' +
    '<details class="sc-term"><summary>Use a terminal instead</summary><code>' + esc(cmd) + '</code><button type="button" class="btn ghost sm" data-copy="' + esc(cmd) + '">Copy</button></details></section>'
  );
}
export function squadTopMarkup() {
  return (state.up && !state.up.proposalId ? startStepMarkup(state.up, upCommand()) : "") + startSquadBlock() + proposalsMarkup("fight");
}

// ---- Proposed squads (delegated to 12c-squad-proposals.js) ------------------------------------
export function planRevealSettle() {
  settlePlanReveal();
}
export function proposalsMarkup(surface) {
  return renderProposalsMarkup(surface, state.up && state.up.proposalId ? startStepMarkup(state.up, "") : "");
}
export function renderProposalChip() {
  syncProposalChip();
}
/** What the danger dialog asks before the open squad is disbanded. */
function disbandAsk(squadId) {
  return { title: "Disband " + squadId + "?", message: "Its agents stay on the gateway with their workspaces. The squad, its workflows and its history are removed.", confirmLabel: "Disband squad" };
}
/** Asks in the danger dialog before disbanding the open squad; only its red button disbands it, and only the squad it asked about. */
export function askDisband() {
  var squadId = SNAPSHOT.squad.id;
  return confirmDanger(disbandAsk(squadId)).then(function (ok) {
    if (ok && SNAPSHOT.squad.id === squadId) return removeCurrentSquad();
  });
}
async function removeCurrentSquad() {
  var parsed = await post(location.pathname + "/action", { nonce: SNAPSHOT.nonce, action: "remove-squad", args: { confirm: true } }, "drawer");
  if (!parsed || !parsed.ok || !parsed.snapshot) return;
  if (parsed.snapshot.configured === false) { if (state.libraryRainRaf) cancelAnimationFrame(state.libraryRainRaf); location.replace(location.pathname); return; }
  replaceSnapshot(parsed.snapshot);
  enterSquad();
  var keptAgents = (parsed.agents || []).length;
  toast("Squad disbanded." + (keptAgents ? " " + keptAgents + (keptAgents === 1 ? " agent stays" : " agents stay") + " on the gateway." : ""), "ok");
}
export function openAgentChat(memberId) {
  if (!memberId) return;
  var key = "agent:" + memberId + ":main";
  if (window.parent && window.parent !== window) {
    window.parent.postMessage({ type: "openclaw-plugin-session-open", sessionKey: key, agentId: memberId }, "*");
    return;
  }
  copyText(key);
  toast("Session key copied: " + key, "ok");
}

// ---- Loadouts ---------------------------------------------------------------------------------
export function csvAdd(csv, name) {
  var list = splitList(csv);
  var n = String(name || "").trim();
  if (n && list.indexOf(n) === -1) list.push(n);
  return list.join(", ");
}
export function csvRemove(csv, name) {
  return splitList(csv).filter(function (t) { return t !== name; }).join(", ");
}
export function csvPop(csv) {
  var list = splitList(csv);
  list.pop();
  return list.join(", ");
}
var LOADOUT_TEXT = {
  toolsAllow: { label: "Tools it can use", hint: "Leave empty and it can use every tool the host offers." },
  toolsDeny: { label: "Tools it can never use", hint: "These stay off even when the list above allows them." },
};
/** A tool id split at its first separator: "workboard_claim" is family "workboard", short "claim"; an MCP id
 * ("mcp__server__tool") takes its server as the family. An id with no separator has no family. */
function toolFamily(name) {
  var s = String(name);
  if (s.indexOf("mcp__") === 0) {
    var rest = s.slice(5);
    var cut = rest.indexOf("__");
    return cut > 0 ? { family: rest.slice(0, cut), short: rest.slice(cut + 2) } : { family: "", short: s };
  }
  var seps = ["__", ":", ".", "_", "-"];
  var at = -1;
  var len = 0;
  for (var i = 0; i < seps.length; i++) {
    var hit = s.indexOf(seps[i]);
    if (hit > 0 && (at === -1 || hit < at)) { at = hit; len = seps[i].length; }
  }
  return at > 0 && at + len < s.length ? { family: s.slice(0, at), short: s.slice(at + len) } : { family: "", short: s };
}
/** Tool ids grouped by family, families in name order; a family of one and ids with none go to one group with
 * family "" that leads the list, each keeping its whole id as the short name. */
function toolGroups(list) {
  var by = Object.create(null);
  var split = [];
  for (var i = 0; i < list.length; i++) {
    var f = toolFamily(list[i]);
    split.push(f);
    if (f.family) by[f.family] = (by[f.family] || 0) + 1;
  }
  var loose = { family: "", tools: [] };
  var groups = Object.create(null);
  var names = [];
  for (var j = 0; j < list.length; j++) {
    var fam = split[j].family;
    if (!fam || by[fam] < 2) { loose.tools.push({ id: list[j], short: list[j] }); continue; }
    if (!groups[fam]) { groups[fam] = { family: fam, tools: [] }; names.push(fam); }
    groups[fam].tools.push({ id: list[j], short: split[j].short });
  }
  names.sort();
  var out = loose.tools.length ? [loose] : [];
  for (var n = 0; n < names.length; n++) out.push(groups[names[n]]);
  return out;
}
/** The member drawer's token list for one of toolsAllow / toolsDeny, grouped by tool family. The hidden data-f
 * input holds the comma list the save reads; the typed input and the buttons only edit it. The allow list's count
 * adds the tools the squad grants the open member, so it matches the member's card. */
export function loadoutFieldMarkup(key, value, role) {
  var isAllow = key === "toolsAllow";
  var list = splitList(value);
  var stock = isAllow ? stockForRole(role) : null;
  var groups = toolGroups(list);
  var toks = "";
  for (var g = 0; g < groups.length; g++) {
    var chips = "";
    for (var i = 0; i < groups[g].tools.length; i++) {
      var tool = groups[g].tools[i];
      chips +=
        '<span class="tok"><span class="tok-n" title="' + esc(tool.id) + '">' + esc(tool.short) + "</span>" +
        '<button type="button" class="tok-x" data-tok-remove="' + key + '" data-tok="' + esc(tool.id) + '" aria-label="Remove ' + esc(tool.id) + '">✕</button></span>';
    }
    toks += '<div class="tokg">' + (groups.length > 1 ? '<span class="tokg-n">' + esc(groups[g].family || "general") + "</span>" : "") + '<div class="tokg-t">' + chips + "</div></div>";
  }
  var open = isAllow && state.node ? findMember(state.node) : null;
  var granted = open && open.loadout && open.loadout.mode === "narrow" ? Math.max(0, open.loadout.count - open.loadout.allow.length) : 0;
  var sugg = "";
  var shown = 0;
  var offered = stock && stock.tools ? stock.tools : [];
  for (var j = 0; j < offered.length && shown < 12; j++) {
    if (list.indexOf(offered[j]) !== -1) continue;
    sugg += '<button type="button" class="chip chip-btn" data-tok-add="' + key + '" data-tok="' + esc(offered[j]) + '">+ ' + esc(offered[j]) + "</button>";
    shown++;
  }
  var text = LOADOUT_TEXT[key];
  var known = knownToolNames();
  var options = "";
  for (var n = 0; n < known.length; n++) if (list.indexOf(known[n]) === -1) options += '<option value="' + esc(known[n]) + '"></option>';
  return (
    '<div class="field loadout" data-loadout="' + key + '">' +
    (isAllow ? '<h3 class="lo-title">Loadout <span class="chip lo">' + esc(list.length ? "Loadout: " + toolsWord(list.length + granted) : "Loadout: open") + "</span></h3>" +
      (list.length && granted ? '<p class="dim">' + list.length + " you allow, " + granted + " the squad adds for its own work.</p>" : "") : "") +
    '<span class="lbl">' + esc(text.label) + "</span>" +
    '<div class="toks">' + toks + "</div>" +
    '<input type="text" class="tok-in" data-tok-input="' + key + '" aria-label="' + esc("Add to: " + text.label) + '" placeholder="Add a tool, press Enter" autocomplete="off" list="tok-known-' + key + '">' +
    '<datalist id="tok-known-' + key + '">' + options + "</datalist>" +
    '<input type="hidden" data-f="' + key + '" value="' + esc(value) + '">' +
    '<p class="dim">' + esc(text.hint) + "</p>" +
    (sugg ? '<div class="suggest">' + sugg + "</div>" : "") +
    (stock ? '<div class="row"><button type="button" class="btn ghost" data-loadout-fill="1">Use ' + esc(role) + " loadout</button></div>" : "") +
    "</div>"
  );
}
export function loadoutHidden(key) {
  return document.querySelector('#drawer input[data-f="' + key + '"]');
}
