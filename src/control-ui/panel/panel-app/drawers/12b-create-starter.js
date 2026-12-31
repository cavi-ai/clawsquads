import { ID_PATTERN, splitList } from "../../../../tab-rules/edit-model.js";
import { SNAPSHOT, enterSquad, esc, replaceSnapshot, state, switchSquad } from "../core/01-squad-query.js";
import { announceSquadReady } from "../core/03-card-actions.js";
import { createArgs, modelRoutingFields, newSandboxField, reopenOnSquad } from "./04-create-draft.js";
import { findMember, isHostMember, readinessMarkup } from "../squad/04b-empty-catalog.js";
import { upCommand } from "../squad/05b-away-recap-markup.js";
import { clearErrors, errorsMarkup, setErrors } from "../forms/09-field-markup.js";
import { copyText, post, toast, waitJob } from "../core/11-read-form.js";
import { confirmDanger } from "../core/11c-danger-confirm.js";
import { render } from "./12-first-drawer-control.js";
import { DEFAULT_PRESET, catalogProposals, faceChip, knownToolNames, loadoutLabel, stockForRef, stockForRole, toolsWord, welcomeDraft } from "./12a-welcome-view.js";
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
    return { action: "squad-proposal-approve", args: args };
  }
  return { action: "squad-up", args: args };
}
function upErrorText(body, fallback) {
  return (body && body.errors && body.errors[0]) || fallback;
}
export async function openStartStep(proposalId) {
  var proposal = null;
  var list = catalogProposals();
  for (var i = 0; i < list.length; i++) if (list[i].id === proposalId) proposal = list[i];
  state.up = { proposalId: proposalId || "", squadId: proposal ? proposal.squad.id : "", phase: "loading", plan: null, ack: false, error: "", failedId: "", step: 0, of: 0 };
  var up = state.up;
  render();
  var req = upRequest(up, false);
  var parsed = await post(location.pathname + "/action", { nonce: SNAPSHOT.nonce, action: req.action, args: req.args }, "welcome");
  if (state.up !== up) return;
  clearErrors();
  if (!parsed || !parsed.ok || !parsed.plan) {
    up.phase = "planfail";
    up.error = upErrorText(parsed, "could not read the plan");
  } else {
    up.phase = "plan";
    up.plan = parsed.plan;
  }
  render();
  var step = document.querySelector(".view:not([hidden]) .panel.start");
  if (step && step.scrollIntoView) step.scrollIntoView({ block: "center" });
}
function upNeedsAck(up) {
  var risk = up && up.plan && up.plan.templateRisk;
  return !!(risk && risk.warnings && risk.warnings.length);
}
export function upCanStart(up) {
  if (!up || (up.phase !== "plan" && up.phase !== "failed")) return false;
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
  var html = '<section class="panel start" aria-labelledby="start-title"><h2 id="start-title">Start your squad</h2>';
  var close = '<button type="button" class="btn ghost" data-up-close="1">Not now</button>';
  if (up.phase === "loading") {
    return html + '<p class="dim" role="status">Checking what each member needs…</p><div class="row">' + close + "</div></section>";
  }
  if (up.phase === "planfail") {
    return html + '<p class="err" role="alert">' + esc(up.error) + '</p><div class="row">' + close + "</div></section>";
  }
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
  html += '<p class="dim">Each member is created on the gateway, one after another.</p><ol class="srows">' + rows + "</ol>";
  var busy = up.phase === "running" || up.phase === "done";
  if (up.plan && typeof up.plan.pickerDelta === "number") {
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
  if (up.phase === "running" && up.of > 0) html += '<p class="dim" role="status">Step ' + Math.min(up.step + 1, up.of) + " of " + up.of + "</p>";
  else if (up.phase === "running") html += '<p class="dim" role="status">Starting…</p>';
  if (up.phase === "failed") {
    html += '<p class="err" role="alert">' + (up.failedId ? "Could not start " + esc(up.failedId) + ": " : "") + esc(up.error) + "</p>";
  } else if (up.error) {
    html += '<p class="err" role="alert">' + esc(up.error) + "</p>";
  }
  html +=
    '<div class="row"><button type="button" class="btn w-big" data-up-start="1"' + (upCanStart(up) ? "" : " disabled") + ">" + (up.phase === "failed" ? "TRY AGAIN" : "START") + "</button>" +
    (busy ? "" : close) + "</div>";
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
  clearErrors();
  if (!body || !body.ok) {
    up.phase = "plan";
    up.error = upErrorText(body, "could not start the squad");
    render();
    return;
  }
  var job = body.jobId
    ? await waitJob(body.jobId, "", function (j) { up.step = j.step || 0; up.of = j.of || 0; render(); }, squadId, req.action, stale, resultSquadId)
    : { state: "done", result: body };
  if (!job || stale()) return;
  var result = job.result && typeof job.result === "object" ? job.result : {};
  if (result.nonce) SNAPSHOT.nonce = result.nonce;
  if (job.state !== "done") {
    up.phase = "failed";
    up.error = (result.errors && result.errors[0]) || (job.errors && job.errors[0]) || "the squad did not start";
    up.failedId = (result.failed && result.failed.id) || "";
    render();
    return;
  }
  up.phase = "done";
  await landOnReady(upSquadId(up, result));
}
/** Loads the squad's fresh snapshot, shows SQUAD and announces the squad is ready. */
async function landOnReady(squadId) {
  state.up = null;
  state.proposalOpen = false;
  if (SNAPSHOT.configured === false) {
    try { window.name = "clawsquads-ready:" + squadId; } catch (e) { /* frame forbids window.name */ }
    reopenOnSquad(squadId, "#fight");
    return;
  }
  await switchSquad(squadId);
  if (state.errors && state.errors.length) { toast(state.errors.join("; "), "err"); return; }
  go("#fight");
  announceSquadReady();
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
  return startStepMarkup(state.up, state.up && !state.up.proposalId ? upCommand() : "") + startSquadBlock() + (state.proposalOpen ? proposalsMarkup() : "");
}

// ---- Proposed squads ----------------------------------------------------------------------------
function proposalMemberLoadout(m) {
  var allow = m.tools && m.tools.allow ? m.tools.allow : [];
  if (allow.length) return { mode: "narrow", count: allow.length };
  var stock = stockForRef(m.template);
  if (stock && stock.tools && stock.tools.length) return { mode: "narrow", count: stock.tools.length };
  return { mode: "open", count: 0 };
}
function proposalProfileMarkup(profile) {
  var level = profile.thinking || profile.effort;
  return (level ? '<span class="wmeta">Thinking: ' + esc(level === "none" ? "off" : level) + '</span>' : "") +
    (profile.persona
      ? '<details class="prop-persona"><summary>Persona</summary><pre class="code-box" tabindex="0">' +
        esc(profile.persona) + '</pre></details>'
      : "");
}
function proposalHostModel(id) {
  var agents = state.catalog && state.catalog.agents;
  var agent = agents && agents.ok && agents.data.find(function (a) { return a.id === id; });
  if (!agent || !agent.model) return "Host model unverified";
  var fallback = agent.fallbacks ? agent.fallbacks.join(" → ") || "none" : "unverified";
  return "Host model · " + agent.model + " · Fallbacks · " + fallback;
}
function proposalTileMarkup(m) {
  var meta = [];
  if (m.domain) meta.push(esc(m.domain));
  if (m.delegates && m.delegates.length) meta.push("Delegates to " + esc(m.delegates.join(", ")));
  meta.push(esc(m.source === "host" ? proposalHostModel(m.id) : m.model || "host default"));
  return (
    '<li class="ptile">' + faceChip(m.emoji, m.name || m.id) +
    '<span class="wname">' + esc(m.name || m.id) + '</span><span class="wrole">' + esc(m.role) + "</span>" +
    '<span class="wmeta">' + meta.join(" · ") + "</span>" +
    (m.modelWhy ? '<span class="why-model">Model: ' + esc(m.modelWhy) + "</span>" : "") +
    (m.template ? '<span class="chip">' + esc(m.template) + "</span>" : "") +
    '<span class="chip lo">' + esc(loadoutLabel(proposalMemberLoadout(m))) + "</span>" +
    (m.skills && m.skills.length ? '<span class="why-model">Skills: ' + esc(m.skills.join(", ")) + "</span>" : "") +
    proposalProfileMarkup(m) +
    (m.why ? '<span class="why">' + esc(m.why) + "</span>" : "") + "</li>"
  );
}
function sandboxEnabled(sb) {
  return Boolean(sb && sb.enabled !== false && (sb.enabled === true || Boolean(sb.backend)));
}
function proposalExtrasMarkup(squad, policyOnly) {
  var html = "";
  var ephs = squad.ephemerals || [];
  var sb = squad.sandbox || {};
  var owners = [squad.coordinator].concat(squad.specialists || [], ephs).filter(Boolean);
  var grants = [];
  if (sandboxEnabled(sb) && (!sb.backend || sb.backend === "openshell")) {
    var describePolicy = function (owner, policy) {
      if (!policy) return;
      var access = (policy.presets || []).concat((policy.allowEndpoints || []).map(function (ep) { return ep.host; }));
      if (access.length) grants.push(owner + " · " + access.join(", "));
      if (policy.landlock === "hard_requirement") grants.push(owner + " · Landlock required");
    };
    describePolicy("Squad", sb.openshellPolicy);
    owners.forEach(function (member) { describePolicy(member.id, member.openshellPolicy); });
    if (grants.length) html += '<p class="dim">' + (sb.backend ? "OpenShell grants" : "Grants if the Gateway uses OpenShell") + ' · ' + esc(grants.join(" / ")) + "</p>";
  }
  if (owners.some(function (member) { return member.source === "host"; })) html += '<p class="dim">Adopted agents keep their host sandbox settings.</p>';
  if (policyOnly) return html;
  if (ephs.length) {
    var eRows = "";
    for (var i = 0; i < ephs.length; i++) {
      var e = ephs[i];
      var count = e.tools && e.tools.allow ? e.tools.allow.length : 0;
      eRows +=
        "<li><strong>" + esc(e.id) + "</strong> — " + esc(e.purpose) +
        (e.owner ? ' <span class="chip">' + esc(e.owner) + (e.memory ? " · Private memory" : "") + "</span>" : "") +
        (count ? ' <span class="chip lo">' + count + (count === 1 ? " tool" : " tools") + "</span>" : "") +
        (count ? ' <span class="why-model">Dedicated agent · ' + esc(e.tools.allow.join(", ")) + "</span>" : ' <span class="why-model">Uses the caller’s agent and permissions</span>') +
        (e.model ? ' <span class="chip">' + esc(e.model) + "</span>" : "") +
        (e.backingWhy ? '<span class="why-model">Persistent backing: ' + esc(e.backingWhy) + "</span>" : "") +
        (e.modelWhy ? '<span class="why-model">Model: ' + esc(e.modelWhy) + "</span>" : "") +
        (e.skills && e.skills.length ? '<span class="why-model">Skills: ' + esc(e.skills.join(", ")) + "</span>" : "") +
        proposalProfileMarkup(e) +
        (e.why ? '<span class="dim"> ' + esc(e.why) + "</span>" : "") + "</li>";
    }
    var allScoped = ephs.every(function (e) { return e.tools && e.tools.allow && e.tools.allow.length; });
    html += '<div class="pextra"><h4>' + (allScoped ? "Tool-scoped profiles" : "On-call profiles") + " (" + ephs.length + ")</h4><ul>" + eRows + "</ul></div>";
  }
  var wfs = squad.workflows || [];
  if (wfs.length) {
    var wRows = "";
    for (var j = 0; j < wfs.length; j++) {
      var wf = wfs[j];
      var steps = wf.steps || [];
      var hasGate = false;
      var chain = [];
      for (var k = 0; k < steps.length; k++) {
        chain.push(steps[k].id);
        if (steps[k].approval && steps[k].approval.prompt) hasGate = true;
      }
      wRows +=
        "<li><strong>" + esc(wf.name || wf.id) + "</strong>: " + esc(chain.join(" -> ")) +
        (hasGate ? ' <span class="chip">Approval gate</span>' : "") + "</li>";
    }
    html += '<div class="pextra"><h4>Proposed workflows (' + wfs.length + ")</h4><ul>" + wRows + "</ul></div>";
  }
  var projects = squad.projects || [];
  if (projects.length) {
    var projectRows = projects.map(function (project) {
      return "<li><strong>" + esc(project.name || project.id) + '</strong> <span class="why-model">' + esc(project.path) + "</span></li>";
    });
    html += '<div class="pextra"><h4>Project folders</h4><ul>' + projectRows.join("") + "</ul></div>";
  }
  return html;
}
function proposalEditorMarkup(p, draft, busy) {
  var hostAgents = state.catalog && state.catalog.agents && state.catalog.agents.ok ? state.catalog.agents.data : [];
  var models = state.catalog && state.catalog.models && state.catalog.models.ok ? state.catalog.models.data : [];
  var modelOpts = function (val) {
    var out = '<option value="">(host default)</option>';
    var found = !val;
    for (var i = 0; i < models.length; i++) {
      var m = models[i];
      if (m.key === val) found = true;
      var eligible = m.available === true && (draft.modelRouting !== "local-only" || m.local === true);
      out += '<option value="' + esc(m.key) + '"' + (m.key === val ? " selected" : "") + (eligible ? "" : " disabled") + ">" + esc(m.key + (m.local ? " (local)" : "") + (m.available == null ? " · unverified" : m.available ? "" : " · unavailable")) + "</option>";
    }
    if (!found && val) out += '<option value="' + esc(val) + '" selected>' + esc(val) + " (custom)</option>";
    return out;
  };
  var hostOpts = function (val) {
    var found = false;
    var out = '<option value="">Choose a host agent</option>';
    for (var i = 0; i < hostAgents.length; i++) {
      var a = hostAgents[i];
      if (a.id === val) found = true;
      out += '<option value="' + esc(a.id) + '"' + (a.id === val ? " selected" : "") + ">" + esc(a.id + (a.name && a.name !== a.id ? " (" + a.name + ")" : "")) + "</option>";
    }
    if (val && !found) out += '<option value="' + esc(val) + '" selected>' + esc(val) + ' (unavailable)</option>';
    return out;
  };
  var renderMemberRow = function (m, idx, isCoord) {
    var prefix = isCoord ? "coord" : "spec." + idx;
    var src = m.source || (m.template ? "template" : "agent");
    var idInput = src === "host" && hostAgents.length
      ? '<select data-pf="' + prefix + '.id">' + hostOpts(m.id) + "</select>"
      : '<input data-pf="' + prefix + '.id" value="' + esc(m.id || "") + '" placeholder="id">';
    return (
      '<div class="pedit-row" style="display:flex;gap:6px;flex-wrap:wrap;margin:6px 0;align-items:center">' +
      '<strong>' + (isCoord ? "Coordinator" : "Specialist " + (idx + 1)) + "</strong>" +
      '<select data-pf="' + prefix + '.source">' +
      '<option value="agent"' + (src === "agent" ? " selected" : "") + '>new agent</option>' +
      '<option value="template"' + (src === "template" ? " selected" : "") + '>template</option>' +
      '<option value="host"' + (src === "host" ? " selected" : "") + '>host agent</option></select>' +
      idInput +
      '<input data-pf="' + prefix + '.name" value="' + esc(m.name || "") + '" placeholder="Display name">' +
      '<input data-pf="' + prefix + '.role" value="' + esc(m.role || "") + '" placeholder="Role">' +
      (src !== "host" ? '<label>Identity rationale <input data-pf="' + prefix + '.why" maxlength="400" value="' + esc(m.why || "") + '"></label>' : "") +
      (!isCoord ? '<input data-pf="' + prefix + '.domain" value="' + esc(m.domain || "") + '" placeholder="Domain">' : "") +
      (src === "template" ? '<label>Template <input data-pf="' + prefix + '.template" value="' + esc(m.template || "") + '"></label>' : "") +
      (src === "host" ? '<span>' + esc(proposalHostModel(m.id)) + "</span>" :
        '<label>Model <select data-pf="' + prefix + '.model">' + modelOpts(m.model || "") + "</select></label>") +
      (m.model ? '<label>Model rationale <input data-pf="' + prefix + '.modelWhy" maxlength="600" value="' + esc(m.modelWhy || "") + '"></label>' : "") +
      (!isCoord ? '<button type="button" class="btn ghost sm" data-prop-rm="' + idx + '">Remove</button>' : "") +
      "</div>"
    );
  };
  var sb = draft.sandbox || {};
  var sbMode = sandboxEnabled(sb) ? (sb.backend || "gateway") : "off";
  var rows = renderMemberRow(draft.coordinator, -1, true);
  var specs = draft.specialists || [];
  for (var s = 0; s < specs.length; s++) rows += renderMemberRow(specs[s], s, false);
  var ephemerals = draft.ephemerals || [];
  for (var e = 0; e < ephemerals.length; e++) {
    var ephemeral = ephemerals[e];
    rows += '<label>Model for ' + esc(ephemeral.id) + '<select data-pf="eph.' + e + '.model">' + modelOpts(ephemeral.model || "") + "</select></label>";
    if (ephemeral.model) {
      rows += '<label>Model rationale for ' + esc(ephemeral.id) + '<input data-pf="eph.' + e + '.modelWhy" maxlength="600" value="' + esc(ephemeral.modelWhy || "") + '"></label>';
      if (ephemeral.tools && ephemeral.tools.allow && ephemeral.tools.allow.length) {
        rows += '<label>Persistent backing rationale for ' + esc(ephemeral.id) + '<input data-pf="eph.' + e + '.backingWhy" maxlength="600" value="' + esc(ephemeral.backingWhy || "") + '"></label>';
      }
    }
  }
  return (
    '<div class="pedit" style="margin:10px 0">' +
    '<div class="row" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px">' +
    '<label>Squad name <input data-pf="name" value="' + esc(draft.name || "") + '"></label>' +
    newSandboxField('data-pf="sandbox"', sbMode, false, true) +
    modelRoutingFields("data-pf", draft, false) +
    "</div>" + proposalExtrasMarkup(draft, true) + rows + errorsMarkup("proposal") +
    '<div class="row" style="margin-top:8px">' +
    '<button type="button" class="btn" data-prop-save="' + esc(p.id) + '"' + (busy ? " disabled" : "") + '>Save changes</button>' +
    '<button type="button" class="btn ghost" data-prop-cancel="1">Cancel</button>' +
    "</div></div>"
  );
}
function proposalCardMarkup(p, busy) {
  var errs = (p.doctor && p.doctor.errors) || [];
  var warns = (p.doctor && p.doctor.warnings) || [];
  var members = [p.squad.coordinator].concat(p.squad.specialists || []);
  var tiles = "";
  for (var i = 0; i < members.length; i++) tiles += proposalTileMarkup(members[i]);
  var findings = "";
  for (var e = 0; e < errs.length; e++) findings += '<li class="ko">' + esc(errs[e].code) + ": " + esc(errs[e].message) + "</li>";
  for (var w = 0; w < warns.length; w++) findings += '<li class="warn">' + esc(warns[w].code) + ": " + esc(warns[w].message) + "</li>";
  var titleId = "prop-" + esc(p.id);
  var sb = p.squad.sandbox || {};
  var backend = !sandboxEnabled(sb) ? "Sandbox off" : sb.backend === "docker" ? "Docker sandbox" : sb.backend === "openshell" ? "OpenShell sandbox" : "Gateway default sandbox";
  var sandboxBadge = members.every(function (m) { return m.source === "host"; }) ? "" : ' <span class="chip lo">' + backend + "</span>";
  var editing = typeof state !== "undefined" && state && state.propEdit && state.propEdit.id === p.id;
  var fresh = typeof state !== "undefined" && state && !(state.planSeen && state.planSeen[p.id]);
  var counts = [members.length + (members.length === 1 ? " member" : " members")];
  if (p.squad.modelRouting === "local-only") counts.push("Local only");
  if (p.squad.modelRouting === "prefer-local") counts.push("Prefer local · cloud allowed");
  var onCall = (p.squad.ephemerals || []).length;
  var flows = (p.squad.workflows || []).length;
  if (onCall) counts.push(onCall + (onCall === 1 ? " on-call profile" : " on-call profiles"));
  if (flows) counts.push(flows + (flows === 1 ? " workflow" : " workflows"));
  var summary = "";
  for (var s = 0; s < counts.length; s++) summary += '<span class="chip">' + esc(counts[s]) + "</span>";
  var reject = '<button type="button" class="btn danger" data-prop-reject="' + esc(p.id) + '"' + (busy ? " disabled" : "") + ">REJECT</button>";
  return (
    '<section class="panel prop" aria-labelledby="' + titleId + '"><h2>Proposed squad</h2>' +
    '<h3 class="w-title" id="' + titleId + '">' + esc(p.goal) + "</h3>" +
    '<p class="dim">' + esc(p.squad.name || p.squad.id) + (p.squad.theme ? " · " + esc(p.squad.theme) : "") + " · proposed by " + esc(p.proposedBy) + sandboxBadge + "</p>" +
    '<p class="plan-sum">' + summary + "</p>" +
    (editing ? proposalEditorMarkup(p, state.propEdit.squad, busy) : '<ul class="ptiles' + (fresh ? ' reveal" data-plan="' + esc(p.id) : "") + '" role="list">' + tiles + "</ul>" + proposalExtrasMarkup(p.squad)) +
    (findings ? '<ul class="pfind">' + findings + "</ul>" : "") +
    (editing ? "" : '<div class="row"><button type="button" class="btn w-big" data-prop-approve="' + esc(p.id) + '"' + (errs.length || busy ? " disabled" : "") + '>APPROVE</button><button type="button" class="btn ghost" data-prop-edit="' + esc(p.id) + '"' + (busy ? " disabled" : "") + ">Edit plan</button>" + reject + "</div>") +
    "</section>"
  );
}
/** After a render: a plan that has just been shown is seen, so its roster flips in once and stays put. */
export function planRevealSettle() {
  var lists = document.querySelectorAll(".ptiles.reveal[data-plan]");
  if (!lists.length) return;
  if (!state.planSeen) state.planSeen = {};
  for (var i = 0; i < lists.length; i++) state.planSeen[lists[i].getAttribute("data-plan")] = 1;
}
export function proposalsMarkup() {
  var list = catalogProposals();
  var html = "";
  for (var i = 0; i < list.length; i++) html += proposalCardMarkup(list[i], !!state.up);
  return html;
}
export function renderProposalChip() {
  var chip = document.getElementById("proposal-chip");
  if (!chip) return;
  var n = SNAPSHOT.configured === false ? 0 : catalogProposals().length;
  chip.hidden = n === 0;
  chip.textContent = n + " proposed " + (n === 1 ? "squad" : "squads");
}
export async function saveProposalEdit(id) {
  if (!state.propEdit || state.propEdit.id !== id) return;
  var parsed = await post(location.pathname + "/action", { nonce: SNAPSHOT.nonce, action: "squad-proposal-update", args: { id: id, squad: state.propEdit.squad } }, "proposal");
  if (!parsed || !parsed.ok || !parsed.proposal) return;
  state.proposals = catalogProposals().map(function (p) { return p.id === id ? parsed.proposal : p; });
  state.propEdit = null;
  toast("Proposal updated.", "ok");
  render();
}
export function updateProposalDraftField(path, value) {
  if (!state.propEdit) return;
  var sq = state.propEdit.squad;
  if (path === "name") { sq.name = value; return; }
  if (path === "modelRouting") { sq.modelRouting = value; render(); return; }
  if (path === "sandbox") {
    sq.sandbox = Object.assign({}, sq.sandbox, { enabled: value !== "off" });
    if (value === "docker" || value === "openshell") sq.sandbox.backend = value;
    else delete sq.sandbox.backend;
    render();
    return;
  }
  var parts = path.split(".");
  var target = parts[0] === "coord" ? sq.coordinator : (parts[0] === "eph" ? sq.ephemerals : sq.specialists)[Number(parts[1])];
  var key = parts[parts.length - 1];
  if (!target) return;
  if (key === "source") {
    target.source = value;
    if (value !== "template") delete target.template;
    if (value === "host") { delete target.model; delete target.modelWhy; }
    render();
    return;
  }
  if (key === "id" && target.source === "host") { delete target.model; delete target.modelWhy; }
  if (value) target[key] = value;
  else delete target[key];
  if (key === "id" && target.source === "host") render();
  if (key === "model") {
    delete target.modelWhy;
    render();
  }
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
/** What the danger dialog asks before a proposed squad is rejected. */
function rejectAsk(proposal) {
  return { title: "Reject this plan?", message: "The proposed squad " + (proposal.squad.name || proposal.squad.id) + " is dropped from the proposals.", confirmLabel: "Reject plan" };
}
/** Asks in the danger dialog before rejecting a proposal; only its red button rejects it. */
export function askRejectProposal(id) {
  var found = catalogProposals().filter(function (p) { return p.id === id; })[0];
  if (!found) return Promise.resolve();
  return confirmDanger(rejectAsk(found)).then(function (ok) {
    if (ok) return rejectProposal(id);
  });
}
async function rejectProposal(id) {
  var parsed = await post(location.pathname + "/action", { nonce: SNAPSHOT.nonce, action: "squad-proposal-reject", args: { id: id } }, "welcome");
  if (!parsed || !parsed.ok) return;
  state.proposals = catalogProposals().filter(function (p) { return p.id !== id; });
  if (!state.proposals.length) state.proposalOpen = false;
  toast("Proposal rejected.", "ok");
  render();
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
