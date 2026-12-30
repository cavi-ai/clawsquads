import { WORKFLOW_RUNNER_FONT, fitRow, maxRowChars } from "../../../../tab-rules/graph-layout.js";
import { computeWaves, workboardDependencyErrors } from "../../../../tab-rules/workflow-waves.js";
import { SNAPSHOT, ago, esc, faceMarkup, state } from "../core/01-squad-query.js";
import { displayNameOf } from "../core/03-card-actions.js";
import { findMember } from "../squad/04b-empty-catalog.js";
import { workflowFindStep } from "./07b-render-workflow-proposal-review.js";
import { renderWorkflowLangGraphResult, renderWorkflowLobsterResult, workflowLangGraphEntry, workflowLobsterEntry } from "./08-render-workflow-card.js";
import { post, postJob, toast } from "../core/11-read-form.js";
import { poll, render } from "../drawers/12-first-drawer-control.js";
/** The SVG fragment for one workflow's graph is workflowGraphSvg below: arrows between steps (lit once the step
 * before is done) and one node per step with its title, its runner's face and name, and its state. */
export function workflowCardStatusMap(workflow) {
  var out = Object.create(null);
  var squadId = SNAPSHOT && SNAPSHOT.squad ? SNAPSHOT.squad.id : "";
  if (!squadId || !workflow) return out;
  var cards = state.live && state.live.cards;
  var statuses = cards && cards.ok && cards.data && cards.data.workflowStatuses;
  if (!statuses) return out;
  var prefix = "clawsquads:" + squadId + ":" + workflow.id + ":";
  for (var i = 0; i < workflow.steps.length; i++) {
    var id = workflow.steps[i].id;
    var key = prefix + id;
    if (Object.prototype.hasOwnProperty.call(statuses, key)) out[id] = statuses[key];
  }
  return out;
}
export function workflowCardIdMap(workflow) {
  var out = Object.create(null);
  var squadId = SNAPSHOT && SNAPSHOT.squad ? SNAPSHOT.squad.id : "";
  if (!squadId || !workflow) return out;
  var cards = state.live && state.live.cards;
  var ids = cards && cards.ok && cards.data && cards.data.workflowCardIds;
  if (!ids) return out;
  var prefix = "clawsquads:" + squadId + ":" + workflow.id + ":";
  for (var i = 0; i < workflow.steps.length; i++) {
    var id = workflow.steps[i].id;
    var key = prefix + id;
    if (Object.prototype.hasOwnProperty.call(ids, key)) out[id] = ids[key];
  }
  return out;
}
/** Only ready holds require action. A mirror belongs to its saved Direct checkpoint. */
export function needsGate(live, cardId, updatedAt) {
  if (!cardId || !live?.cards?.ok || live.cards.staleSince) return;
  return (live.directApprovals || []).find(function (gate) { return !gate.stale && gate.cardId === cardId; }) ||
    (live.cards.data.pendingApprovals || []).find(function (gate) {
      return gate.cardId === cardId && (updatedAt == null || gate.updatedAt === updatedAt);
    });
}
export function workflowGraphSvg(layout, stepStatuses, workflow, stepCardIds) {
  var statuses = stepStatuses || {};
  var cardIds = stepCardIds || {};
  var stepMap = {};
  if (workflow && workflow.steps) {
    for (var s = 0; s < workflow.steps.length; s++) stepMap[workflow.steps[s].id] = workflow.steps[s];
  }
  var edgesSvg =
    '<defs>' +
    '<marker id="wf-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path class="wf-arrow" d="M0 0L10 5L0 10z"></path></marker>' +
    '<marker id="wf-arrow-lit" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path class="wf-arrow wf-arrow-lit" d="M0 0L10 5L0 10z"></path></marker>' +
    '<marker id="wf-arrow-gate" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path class="wf-arrow wf-arrow-gate" d="M0 0L10 5L0 10z"></path></marker>' +
    '</defs>';
  for (var e = 0; e < layout.edges.length; e++) {
    var edge = layout.edges[e];
    var lit = Object.prototype.hasOwnProperty.call(statuses, edge.from) && statuses[edge.from] === "done";
    var toStep = Object.prototype.hasOwnProperty.call(stepMap, edge.to) ? stepMap[edge.to] : null;
    var toGate = !!(toStep && toStep.approval && toStep.approval.prompt);
    var edgeCls = lit ? "edge lit" : toGate ? "edge edge-gate" : "edge";
    var markerId = lit ? "wf-arrow-lit" : toGate ? "wf-arrow-gate" : "wf-arrow";
    edgesSvg += '<path class="' + edgeCls + '" marker-end="url(#' + markerId + ')" d="' + esc(edge.d) + '"></path>';
  }
  var nodesSvg = "";
  for (var n = 0; n < layout.nodes.length; n++) {
    var node = layout.nodes[n];
    var status = Object.prototype.hasOwnProperty.call(statuses, node.id) ? statuses[node.id] : "";
    var cardId = Object.prototype.hasOwnProperty.call(cardIds, node.id) ? cardIds[node.id] : "";
    var step = Object.prototype.hasOwnProperty.call(stepMap, node.id) ? stepMap[node.id] : null;
    var isGateStep = !!(step && step.approval && step.approval.prompt);
    var statusCls = "";
    var statusTag = "";
    var statusGlyph = "";
    if (status === "done") { statusCls = " wf-done"; statusTag = "done"; statusGlyph = "✓"; }
    else if (status === "running") { statusCls = " wf-running"; statusTag = "running"; statusGlyph = "●"; }
    else if (status === "review") { statusCls = " wf-review"; statusTag = "in review"; statusGlyph = "◎"; }
    else if (status === "blocked") { statusCls = " wf-blocked"; statusTag = "blocked"; statusGlyph = "!"; }
    else if (status === "awaiting-approval") { statusCls = " wf-gate"; statusTag = needsGate(state.live, cardId, null) ? "needs you" : "on hold"; statusGlyph = "🔒"; }
    else if (!status && isGateStep) { statusCls = " wf-gate"; statusTag = "approval"; statusGlyph = "🔒"; }
    var actionAttrs = "";
    var titleTip = "";
    if (cardId) {
      statusCls += " wf-click";
      actionAttrs = ' role="button" tabindex="0" data-card="' + esc(cardId) + '"';
      titleTip = "<title>Open the card for this step</title>";
    } else if (workflow && workflow.id) {
      statusCls += " wf-click";
      actionAttrs = ' role="button" tabindex="0" data-wf-edit-step="' + esc(workflow.id + ":" + node.id) + '"';
      titleTip = "<title>Edit this step</title>";
    }
    var titleSvg = "";
    for (var t = 0; t < node.titleLines.length; t++) {
      titleSvg += '<text x="' + (node.x + 14) + '" y="' + (node.y + 24 + t * 18) + '" class="nm" font-size="14">' + esc(node.titleLines[t]) + "</text>";
    }
    var rowY = layout.vertical ? node.y + node.h - 18 : node.y + 24 + (node.titleLines.length - 1) * 18 + 24;
    var runner = node.runner ? findMember(node.runner) || { id: node.runner } : null;
    var laneCls = isGateStep || status === "awaiting-approval"
      ? "wf-lane-gate"
      : (step && step.ephemeral) || (runner && runner.kind === "ephemeral")
        ? "wf-lane-eph"
        : runner && runner.tier === "coordinator"
          ? "wf-lane-coord"
          : "wf-lane-spec";
    var runnerName = node.runnerLabel;
    if (runner && !statusTag && runnerName.endsWith("…")) {
      runnerName = fitRow(displayNameOf(node.runner), maxRowChars(node.w - 24, WORKFLOW_RUNNER_FONT));
    }
    var xhtmlNs = "http:" + "//www.w3.org/1999/xhtml";
    nodesSvg +=
      '<g class="node' + statusCls + '"' + actionAttrs + ">" +
      titleTip +
      '<rect class="wf-box" x="' + node.x + '" y="' + node.y + '" width="' + node.w + '" height="' + node.h + '" rx="10"></rect>' +
      '<rect class="wf-accent ' + laneCls + '" x="' + node.x + '" y="' + (node.y + 6) + '" width="4" height="' + Math.max(12, node.h - 12) + '" rx="2" aria-hidden="true"></rect>' +
      titleSvg +
      (statusGlyph ? '<text x="' + (node.x + node.w - 10) + '" y="' + (node.y + 15) + '" class="wf-glyph" text-anchor="end" aria-hidden="true">' + statusGlyph + "</text>" : "") +
      (runner ? '<foreignObject x="' + (node.x + 12) + '" y="' + (rowY - 15) + '" width="20" height="20"><div xmlns="' + xhtmlNs + '" class="wf-face-wrap"><span class="wf-face">' + faceMarkup(runner) + "</span></div></foreignObject>" : "") +
      '<text x="' + (node.x + (runner ? 38 : 14)) + '" y="' + rowY + '" class="badge">' + esc(runnerName) + "</text>" +
      (statusTag ? '<text x="' + (node.x + node.w - 12) + '" y="' + rowY + '" class="badge wf-st" text-anchor="end">' + statusTag + "</text>" : "") +
      "</g>";
  }
  return edgesSvg + nodesSvg;
}
/** SNAPSHOT.doctor findings whose path names this workflow (workflows.<index> or beneath it), in the same "finding <severity>" markup
 * fieldFindings' callers use, so a workflow's own findings show on its card and not only in TEAM CHECK. */
function workflowFindingsFor(index) {
  var findings = SNAPSHOT.doctor || [];
  var prefix = "workflows." + index;
  var out = [];
  for (var i = 0; i < findings.length; i++) {
    var p = findings[i].path || "";
    if (p === prefix || p.indexOf(prefix + ".") === 0) out.push(findings[i]);
  }
  return out;
}
export function workflowFindingsMarkup(index) {
  var findings = workflowFindingsFor(index);
  var html = "";
  for (var i = 0; i < findings.length; i++) {
    var f = findings[i];
    html += '<div class="finding ' + f.severity + '">' + esc(f.severity + " " + f.code + (f.path ? " " + f.path : "") + ": " + f.message) + "</div>";
  }
  return html;
}
/** state.workflowStart's entry for one workflow id, created on first read — { busy, result },
 * result null until a Start workflow click resolves. Ids are validated lower-kebab everywhere they
 * are authored, but this still guards with hasOwnProperty since the object is keyed by them. */
export function workflowStartEntry(workflowId) {
  if (!state.workflowStart) state.workflowStart = {};
  if (!Object.prototype.hasOwnProperty.call(state.workflowStart, workflowId)) {
    state.workflowStart[workflowId] = { busy: false, result: null };
  }
  return state.workflowStart[workflowId];
}
export function workflowEngineOccupied(workflowId, engine) {
  var selected = engine || SNAPSHOT.workflowExecution?.[workflowId]?.effectiveEngine;
  var entry = selected === "lobster" ? state.workflowLobster?.[workflowId]
    : selected === "langgraph" ? state.workflowLangGraph?.[workflowId] : null;
  return !!entry && (entry.busy || entry.result?.status === "needs_approval");
}
/** Start workflow: posts workflow-start for one workflow id and renders every part of the answer: created cards (with parents), reused steps
 * (card already existed), and guidance (an ephemeral-runner step this process cannot start), so a run that creates nothing still says why
 * (renderWorkflowStartResult). Busy-guarded like runDispatchAction/runSyncBoardAction; a successful start polls so BOARD shows the new cards. */
export async function runWorkflowStart(workflowId, extraArgs) {
  var entry = workflowStartEntry(workflowId);
  if (entry.busy || workflowEngineOccupied(workflowId, extraArgs?.engine)) return;
  entry.busy = true;
  entry.result = null;
  render();
  var payload = Object.assign({ workflowId: workflowId }, extraArgs || {});
  var body = await postJob("workflow-start", payload, "wfstart:" + workflowId, "work");
  if (state.workflowStart?.[workflowId] !== entry) return;
  entry.busy = false;
  if (!body || !body.ok) { render(); return; }
  entry.result = workflowStartResult(workflowId, body);
  render();
  void poll();
}
export async function resumeDirectWorkflowAction(button) {
  var workflowId = button.getAttribute("data-wf-id");
  var mode = button.getAttribute("data-wf-direct-resume");
  if (mode !== "approve" && mode !== "cancel") return;
  var target = {
    workflowId: workflowId,
    runId: button.getAttribute("data-wf-run-id"),
    stepId: button.getAttribute("data-wf-step"),
    cancel: mode === "cancel",
  };
  await submitWorkflowReview(target);
}
/** Approve one gated step: the server records the approval, then starts the workflow. */
export async function approveWorkflowGate(button) {
  var workflowId = button.getAttribute("data-wf-id");
  var cardId = button.getAttribute("data-wf-card") || null;
  var target = {
    workflowId: workflowId,
    stepId: button.getAttribute("data-wf-step"),
    run: Number(button.getAttribute("data-wf-run")),
    revision: button.getAttribute("data-wf-revision"),
    cardId: cardId,
    updatedAt: cardId ? Number(button.getAttribute("data-wf-updated")) : undefined,
  };
  await submitWorkflowReview(target);
}
async function submitWorkflowReview(target) {
  var workflowId = target.workflowId;
  var entry = workflowStartEntry(workflowId);
  if (entry.busy) return;
  entry.busy = true;
  if (!target.runId) entry.result = null;
  render();
  try {
    var body = await postJob("workflow-approve", target, "wfstart:" + workflowId, "work");
    if (state.workflowStart?.[workflowId] !== entry || !body?.ok) return;
    entry.result = body.decisionSent ? null : workflowStartResult(workflowId, body);
    if (body.decisionSent) toast("Decision sent");
    await poll();
  } finally {
    if (state.workflowStart?.[workflowId] === entry) {
      entry.busy = false;
      render();
    }
  }
}
/** A decision in OpenClaw can advance a run while its start result is still on screen. */
export function reconcileWorkflowResults(live) {
  var board = live.cards?.ok && !live.cards.staleSince && live.cards.data;
  for (var id of Object.keys(state.workflowStart || {})) {
    var entry = state.workflowStart[id];
    var result = entry.result;
    if (entry.busy || !result?.pendingApprovals?.length) continue;
    if (result.engine === "direct") {
      if (Array.isArray(live.directApprovals) && !live.directApprovals.some(function (gate) {
        return gate.workflowId === id && gate.runId === result.runId && gate.stepId === result.pendingApprovals[0].stepId;
      })) entry.result = null;
    } else if (!result.engine && board) {
      result.pendingApprovals = result.pendingApprovals.filter(function (gate) {
        var key = "clawsquads:" + SNAPSHOT.squad.id + ":" + id + ":" + gate.stepId;
        var currentGate = board.workflowGates?.[key];
        if (currentGate?.state === "needs-approval" && currentGate.run > result.run) return false;
        if (board.workflowRuns?.[id] !== result.run) return true;
        var status = board.workflowStatuses?.[key];
        return !status || status === "awaiting-approval";
      });
    }
  }
}
export function workflowStartResult(workflowId, body) {
  // Start workflow and the engine menu must share one resumable checkpoint.
  if (body.engine === "lobster" || body.engine === "langgraph") {
    var engineEntry = body.engine === "lobster" ? workflowLobsterEntry(workflowId) : workflowLangGraphEntry(workflowId);
    engineEntry.error = "";
    engineEntry.result = {
      status: body.status, requiresApproval: body.requiresApproval,
      threadId: body.threadId, assistantId: body.assistantId, approvals: body.approvals,
      spec: body.spec, python: body.python, message: body.message,
    };
    return { workflowId: workflowId, engine: body.engine };
  }
  if (body.engine === "direct") {
    return {
      workflowId: workflowId,
      engine: "direct",
      status: body.status || "ok",
      runId: body.runId || "",
      run: body.run || 0,
      steps: body.steps || {},
      completedSteps: body.completedSteps || [],
      guidance: body.guidance || [],
      pendingApprovals: body.pendingApprovals || [],
    };
  }
  if (typeof body.engine === "string" && body.engine !== "workboard" && typeof body.status === "string") {
    return {
      workflowId: workflowId,
      engine: body.engine,
      status: body.status,
      message: typeof body.message === "string" ? body.message : "",
      approvalPrompt: typeof body.requiresApproval?.prompt === "string" ? body.requiresApproval.prompt : "",
    };
  }
  return {
    workflowId: workflowId,
    run: body.run || 0,
    created: body.created || [],
    reused: body.reused || [],
    guidance: body.guidance || [],
    started: body.started || [],
    startFailures: body.startFailures || [],
    pendingApprovals: body.pendingApprovals || [],
  };
}
/** Renders created/reused/guidance each on its own; the last branch says explicitly when a run created nothing. */
/** A workflow step's title from the manifest, falling back to the step id. */
function workflowStepTitle(workflowId, stepId) {
  var workflows = (SNAPSHOT.manifest && SNAPSHOT.manifest.workflows) || [];
  for (var i = 0; i < workflows.length; i++) {
    if (workflows[i].id !== workflowId) continue;
    for (var j = 0; j < workflows[i].steps.length; j++) if (workflows[i].steps[j].id === stepId) return workflows[i].steps[j].title || stepId;
  }
  return stepId;
}
export function approvalTime(gate) {
  var at = gate.requestedAt || gate.readyAt;
  if (!at) return "";
  var date = new Date(at);
  var age = ago(at);
  return '<div class="dim"><time datetime="' + esc(date.toISOString()) + '">' +
    (gate.requestedAt ? "Requested " : "Ready for review ") + esc(age === "now" ? "just now" : age + " ago") +
    " · " + esc(date.toLocaleString()) + "</time></div>";
}
export function workflowApprovalButton(gate, disabled, compact) {
  var label = compact ? "Approve and continue" : "Approve &amp; continue";
  var key = "clawsquads:" + SNAPSHOT.squad?.id + ":" + gate.workflowId + ":" + gate.stepId;
  var unavailable = !gate.runId && state.live?.cards?.data?.workflowGates?.[key]?.state === "unavailable";
  var target = gate.runId
    ? 'data-wf-direct-resume="approve" data-wf-id="' + esc(gate.workflowId) + '" data-wf-run-id="' + esc(gate.runId) + '" data-wf-step="' + esc(gate.stepId) + '"'
    : 'data-workflow-approve="1" data-wf-id="' + esc(gate.workflowId) + '" data-wf-step="' + esc(gate.stepId) + '"' +
      ' data-wf-run="' + esc(gate.run) + '" data-wf-revision="' + esc(gate.revision || "") + '"' +
      (gate.cardId ? ' data-wf-card="' + esc(gate.cardId) + '" data-wf-updated="' + esc(gate.updatedAt) + '"' : "");
  return '<button type="button" class="btn ' + (compact ? 'sm" data-needs-act="1"' : gate.runId ? 'primary"' : 'wf-gate-btn"') +
    " " + target + (disabled || gate.stale || unavailable ? " disabled" : "") + ">" + label + "</button>";
}
export function renderDirectApproval(workflowId, runId, gate, busy, showRun) {
  var runChip = showRun ? ' <span class="chip">' + esc(runId) + '</span>' : "";
  return '<div class="wf-gate-card" style="margin-top:8px"><div class="wf-gate-head"><span class="chip">Approval gate</span> <strong>' + esc(gate.title || gate.stepId) + '</strong>' + runChip + '</div><p class="wf-gate-prompt">' + esc(gate.prompt) + '</p>' +
    approvalTime(gate) + (gate.stale ? '<p class="warn">The workflow changed. Cancel this run to start the updated workflow.</p>' : "") + '<div class="wf-gate-actions">' +
    workflowApprovalButton({ ...gate, workflowId: workflowId, runId: runId }, busy, false) +
    '<button type="button" class="btn ghost sm" data-wf-direct-resume="cancel" data-wf-id="' + esc(workflowId) + '" data-wf-run-id="' + esc(runId) + '" data-wf-step="' + esc(gate.stepId) + '"' + (busy ? " disabled" : "") + ">Cancel</button></div></div>";
}
export function renderSavedDirectApprovals(workflowId, entry) {
  var shownRunId = entry.result && entry.result.engine === "direct" ? entry.result.runId : "";
  return ((state.live && state.live.directApprovals) || []).filter(function (gate) {
    return gate.workflowId === workflowId && gate.runId !== shownRunId;
  }).map(function (gate) { return renderDirectApproval(workflowId, gate.runId, gate, entry.busy, true); }).join("");
}
export function renderInterruptedDirectRuns(workflowId, entry) {
  var runs = (state.live && state.live.interruptedDirectRuns) || [];
  return runs.filter(function (run) {
    return run.workflowId === workflowId &&
      !(entry.result && entry.result.runId === run.runId && entry.result.status === "cancelled");
  }).map(function (run) {
    return '<div class="wf-gate-card"><div class="wf-gate-head"><strong>Interrupted run</strong> <span class="chip">' + esc("Run " + run.run) + '</span></div>' +
      '<p>Review the agent sessions before starting again.</p><div class="wf-gate-actions"><button type="button" class="btn ghost sm" data-wf-direct-resume="cancel" data-wf-id="' +
      esc(workflowId) + '" data-wf-run-id="' + esc(run.runId) + '"' + (entry.busy ? " disabled" : "") + '>Cancel run</button></div></div>';
  }).join("");
}
export function renderWorkflowStartResult(entry, inCard) {
  var r = entry.result;
  if (!r) return "";
  // The workflow card already renders both adapter panels separately.
  if (r.engine === "lobster") return inCard ? "" : renderWorkflowLobsterResult(r.workflowId);
  if (r.engine === "langgraph") return inCard ? "" : renderWorkflowLangGraphResult(r.workflowId);
  if (r.engine === "direct") {
    var dHtml = '<p class="dim" role="status" style="margin:8px 0 2px"><span class="chip lo">' + esc("Direct: " + (r.status === "ok" ? "Completed" : r.status === "needs_approval" ? "Waiting for approval" : r.status)) + "</span>" + (r.runId ? " " + esc(r.runId) : "") + "</p>";
    var stepKeys = Object.keys(r.steps || {});
    if (stepKeys.length) {
      dHtml += '<ul style="margin:4px 0 6px">';
      for (var ds = 0; ds < stepKeys.length; ds++) {
        var st = r.steps[stepKeys[ds]];
        var preview = st && st.text ? " — " + esc(String(st.text).slice(0, 140)) : st && st.error ? " — " + esc(st.error) : "";
        dHtml += "<li><strong>" + esc(stepKeys[ds]) + "</strong> (" + esc(st.status) + ")" + preview + "</li>";
      }
      dHtml += "</ul>";
    }
    if (r.status === "needs_approval" && r.pendingApprovals && r.pendingApprovals.length) {
      var gate = (state.live?.directApprovals || []).find(function (saved) {
        return saved.workflowId === r.workflowId && saved.runId === r.runId && saved.stepId === r.pendingApprovals[0].stepId;
      }) || r.pendingApprovals[0];
      dHtml += renderDirectApproval(r.workflowId, r.runId, gate, entry.busy, false);
    }
    return dHtml;
  }
  if (r.engine) {
    var engine = (SNAPSHOT.workflowEngines || []).find(function (item) { return item.id === r.engine; });
    var statuses = { ok: "Completed", needs_approval: "Waiting for approval", needs_input: "Waiting for input", cancelled: "Cancelled", exported: "Exported" };
    return '<p class="dim" role="status">' + esc((engine?.label || r.engine) + " · " + (statuses[r.status] || r.status)) + '</p>' +
      (r.message ? '<p>' + esc(r.message) + '</p>' : "") +
      (r.approvalPrompt ? '<p class="wf-gate-prompt">' + esc(r.approvalPrompt) + '</p>' : "");
  }
  var html = "";
  if (r.created.length) {
    html += '<p class="ok" style="margin:8px 0 2px">Created</p><ul style="margin:0 0 6px">';
    for (var i = 0; i < r.created.length; i++) {
      html += "<li>" + esc(r.created[i].stepId) + " → " + esc(r.created[i].cardId) + " (" + esc(displayNameOf(r.created[i].runner)) + ")</li>";
    }
    html += "</ul>";
  }
  if (r.reused.length) {
    html += '<p class="dim" style="margin:8px 0 2px">Already on the board: ' + esc(r.reused.join(", ")) + "</p>";
  }
  if (r.guidance.length) {
    html += '<p class="finding warn" style="margin:8px 0 2px">Needs you</p><ul style="margin:0 0 6px">';
    for (var g = 0; g < r.guidance.length; g++) {
      html += "<li>" + esc(r.guidance[g].stepId) + ": " + esc(r.guidance[g].reason) + "</li>";
    }
    html += "</ul>";
  }
  if (r.started) {
    html += '<p class="dim" style="margin:8px 0 2px">Started: ' + r.started.length + "</p>";
    for (var f = 0; f < (r.startFailures || []).length; f++) {
      html += '<p class="warn" style="margin:2px 0">' + esc(workflowStepTitle(r.workflowId, r.startFailures[f].stepId)) + ": " + esc(r.startFailures[f].error) + "</p>";
    }
  }
  if (r.pendingApprovals && r.pendingApprovals.length) {
    html += '<p class="finding warn" style="margin:8px 0 2px">Paused at approval gate</p><ul style="margin:0 0 6px">';
    for (var p = 0; p < r.pendingApprovals.length; p++) {
      html += "<li>" + esc(r.pendingApprovals[p].stepId) + ": " + esc(r.pendingApprovals[p].prompt) + "</li>";
    }
    html += "</ul>";
  }
  if (!r.created.length && !r.reused.length && !r.guidance.length && !(r.pendingApprovals && r.pendingApprovals.length)) {
    html += '<p class="dim">Nothing to start — this workflow has no member steps.</p>';
  }
  return html;
}
export function renderWorkflowApprovalGates(workflow, entry, stepStatuses) {
  var waves;
  try {
    waves = computeWaves(workflow.steps || []);
  } catch (e) {
    return "";
  }
  var squadId = SNAPSHOT && SNAPSHOT.squad ? SNAPSHOT.squad.id : "";
  var live = state.live && state.live.cards;
  var liveData = live && live.ok && live.data;
  var approvals = (squadId && liveData && liveData.workflowApprovals) || {};
  var runs = (liveData && liveData.workflowRuns) || {};
  var liveRun = Object.prototype.hasOwnProperty.call(runs, workflow.id) ? runs[workflow.id] : 0;
  var gatePrefix = "clawsquads:" + squadId + ":" + workflow.id + ":";
  var serverGates = liveData && liveData.workflowGates;
  var liveGateRun = 0;
  for (var step of workflow.steps || []) {
    var currentGate = serverGates?.[gatePrefix + step.id];
    if (currentGate?.state === "needs-approval") liveGateRun = Math.max(liveGateRun, currentGate.run);
  }
  var pending = ((liveData && liveData.pendingApprovals) || []).filter(function (gate) {
    return gate.workflowId === workflow.id && gate.run === liveRun;
  });
  var boardApprovalReady = pending.length || (liveGateRun > 0 && liveGateRun === liveRun);
  var selected = SNAPSHOT.workflowExecution?.[workflow.id]?.effectiveEngine;
  var boardResult = entry.result && !entry.result.engine;
  if (selected && selected !== "workboard" && !boardResult && !boardApprovalReady) return "";
  var statuses = stepStatuses || {};
  var shownRun = liveRun || liveGateRun;
  // A new start can precede its cards, but cannot supersede a newer live gate.
  var freshStart = entry.result && entry.result.run > liveRun && entry.result.run >= liveGateRun &&
    (entry.result.engine !== "direct" || !boardApprovalReady);
  if (freshStart) {
    statuses = {};
    approvals = {};
    shownRun = entry.result.run;
  }
  var runError = !freshStart && liveData && liveData.workflowRunErrors?.[workflow.id];
  var stepMap = Object.create(null);
  for (var s = 0; s < (workflow.steps || []).length; s++) stepMap[workflow.steps[s].id] = workflow.steps[s];
  var ephemeralIds = new Set((SNAPSHOT.ephemerals || []).map(function (e) { return e.id; }));
  var invalidDependency = workboardDependencyErrors(workflow.steps || [], ephemeralIds)[0];
  var held = new Set();
  var gates = [];
  for (var w = 0; w < waves.length; w++) {
    for (var k = 0; k < waves[w].length; k++) {
      var id = waves[w][k];
      var step = stepMap[id];
      if (!step) continue;
      var needs = step.needs || [];
      var blocked = false;
      for (var n = 0; n < needs.length; n++) if (held.has(needs[n])) blocked = true;
      if (blocked) { held.add(id); continue; }
      var hasCard = Object.prototype.hasOwnProperty.call(statuses, id) && statuses[id] !== "awaiting-approval";
      if (step.approval && step.approval.prompt) {
        if (!hasCard) held.add(id);
        gates.push(step);
      }
    }
  }
  if (!gates.length) return "";
  var savedDirect = (state.live && state.live.directApprovals) || [];
  var cardsHtml = "";
  for (var g = 0; g < gates.length; g++) {
    var gate = gates[g];
    var gateRun = shownRun;
    if (savedDirect.some(function (saved) { return saved.workflowId === workflow.id && saved.stepId === gate.id && (!shownRun || saved.run === shownRun); }) ||
        (entry.result && entry.result.engine === "direct" && entry.result.run >= shownRun && entry.result.status === "needs_approval" && !boardApprovalReady)) continue;
    var gNeeds = gate.needs || [];
    var ready = true;
    var anyStarted = gNeeds.length === 0;
    var chips = "";
    for (var j = 0; j < gNeeds.length; j++) {
      var needId = gNeeds[j];
      if (stepMap[needId] && ephemeralIds.has(stepMap[needId].runner)) {
        chips += ' <span class="chip">' + esc(needId + ": manual") + "</span>";
        continue;
      }
      var needStatus = Object.prototype.hasOwnProperty.call(statuses, needId) ? statuses[needId] : "";
      if (needStatus) anyStarted = true;
      if (needStatus !== "done") ready = false;
      var needTitle = (stepMap[needId] && stepMap[needId].title) || needId;
      var depGlyph = needStatus === "done" ? "✓ " : needStatus === "running" ? "● " : needStatus === "review" ? "◎ " : needStatus === "blocked" ? "! " : "○ ";
      var depLabel = needStatus === "done" ? "done" : needStatus === "running" ? "running" : needStatus === "review" ? "in review" : needStatus === "blocked" ? "blocked" : "not started";
      var depCls = needStatus === "done" ? "wf-dep-done lo" : needStatus === "running" ? "wf-dep-run" : needStatus === "blocked" ? "wf-dep-bad" : "wf-dep-todo";
      chips += ' <span class="chip ' + depCls + '">' + esc(depGlyph + needTitle + " · " + depLabel) + "</span>";
    }
    var manualGate = ephemeralIds.has(gate.runner);
    var hint = invalidDependency || (manualGate ? "Workboard cannot run this ephemeral step." :
      ready ? "" : (!anyStarted ? "Start workflow first." : "Waiting for prerequisites to finish."));
    var key = gatePrefix + gate.id;
    var record = Object.prototype.hasOwnProperty.call(approvals, key) ? approvals[key] : null;
    var when = record ? ' <span class="dim">' + esc(ago(record.at) + (record.requestedBy ? " · asked by " + displayNameOf(record.requestedBy) : "")) + "</span>" : "";
    var approvedChip = record && record.decision === "approved"
      ? '<span class="chip lo">' + esc(record.via === "lobster" ? "Approved in Lobster" : record.via === "tab" ? "Approved in the tab" : "Approved at the prompt") + "</span>" + when
      : "";
    var deniedChip = record && record.decision === "denied" ? ' <span class="chip">Denied at the prompt</span>' + when : "";
    var actions;
    if (Object.prototype.hasOwnProperty.call(statuses, gate.id) && statuses[gate.id] !== "awaiting-approval") {
      var cardStatus = statuses[gate.id];
      actions = approvedChip + deniedChip + ' <span class="chip' + (cardStatus === "done" ? " lo" : "") + '">' + esc(cardStatus) + "</span>";
    } else if (approvedChip && statuses[gate.id] !== "awaiting-approval") {
      actions = approvedChip;
    } else {
      var revision = (SNAPSHOT.workflowRevisions || {})[workflow.id];
      var cardId = liveData && liveRun === shownRun && (liveData.workflowCardIds || {})[key];
      var heldGate = cardId && (liveData.pendingApprovals || []).find(function (row) {
        return row.cardId === cardId && row.revision === revision && row.run === shownRun;
      });
      var needsCard = !!cardId || statuses[gate.id] === "awaiting-approval";
      var serverGate = serverGates?.[key];
      var gateTarget = heldGate || { workflowId: workflow.id, stepId: gate.id, run: shownRun || 1, revision: revision };
      var gateDisabled = !!(entry.busy || invalidDependency || manualGate || !liveData || live?.staleSince || !revision);
      if (serverGate?.state === "needs-approval") {
        gateRun = serverGate.run;
        gateTarget = { workflowId: workflow.id, stepId: gate.id, run: gateRun, revision: revision, cardId: serverGate.cardId, updatedAt: serverGate.updatedAt };
        var revisionChanged = revision !== serverGate.revision;
        gateDisabled = gateDisabled || revisionChanged || (serverGate.cardId ? heldGate?.cardId !== serverGate.cardId : needsCard);
        if (revisionChanged) hint = "The workflow changed. Reload to review it.";
      } else if (serverGates) {
        gateDisabled = true;
        if (serverGate?.error) hint = serverGate.error;
      } else {
        gateDisabled = gateDisabled || !ready || (needsCard && !heldGate) || !!runError;
        if (runError) hint = runError;
      }
      if (live?.staleSince) hint = "Waiting for the board to reconnect.";
      else if (!hint && needsCard && !heldGate) hint = "Check the held card against the current workflow before continuing.";
      actions = (heldGate ? approvalTime(heldGate) : "") + workflowApprovalButton(gateTarget, gateDisabled, false) +
        deniedChip +
        (hint ? ' <span class="wf-gate-hint">' + esc(hint) + "</span>" : "");
    }
    var runChip = gateRun ? ' <span class="chip">' + esc("Run " + gateRun) + "</span>" : "";
    var lockIcon = '<span class="wf-gate-lock" aria-hidden="true"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="10" height="7" rx="1.5"></rect><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"></path></svg></span>';
    cardsHtml +=
      '<div class="wf-gate-card" data-wf-gate="' + esc(gate.id) + '">' +
      '<div class="wf-gate-head">' + lockIcon + '<span class="chip wf-gate-pill">Approval gate</span> <strong>' + esc(gate.title || gate.id) + '</strong> <span class="dim">(' + esc(displayNameOf(gate.runner)) + ")</span>" + runChip + "</div>" +
      '<p class="wf-gate-prompt">' + esc(gate.approval.prompt) + "</p>" +
      (chips ? '<div class="wf-gate-deps">' + chips + "</div>" : "") +
      '<div class="wf-gate-actions">' + actions + "</div></div>";
  }
  return cardsHtml ? '<div class="wf-gates">' + cardsHtml + "</div>" : "";
}
export async function addWorkflowPattern(patternId) {
  var pats = (SNAPSHOT && SNAPSHOT.workflowPatterns) || [];
  var chosen = null;
  for (var i = 0; i < pats.length; i++) if (pats[i].patternId === patternId) chosen = pats[i];
  if (!chosen || !SNAPSHOT.manifest) return;
  var next = JSON.parse(JSON.stringify(SNAPSHOT.manifest));
  next.workflows = (next.workflows || []).concat([chosen.workflow]);
  var body = await post("/plugins/clawsquads/panel/manifest", { nonce: SNAPSHOT.nonce, manifest: next }, "work");
  if (!body || !body.ok) return;
  state.wf = chosen.workflow.id;
  toast("Added workflow pattern: " + (chosen.name || chosen.patternId), "ok");
  render();
}
export function workflowStepDetailsMarkup(step, options) {
  var skipEditable = !!(options && options.skipEditable);
  var rows = [];
  if (!skipEditable && step.ephemeral) {
    rows.push("<div><dt>" + (step.ephemeralMode === "context" ? "Private notes" : "Profile") + '</dt><dd><span class="cchip eph">' + esc(step.ephemeral) + "</span></dd></div>");
  }
  if (step.inputs && step.inputs.length) {
    rows.push("<div><dt>Inputs</dt><dd>" + step.inputs.map(function (p) { return '<code class="cfile">' + esc(p) + "</code>"; }).join("") + "</dd></div>");
  }
  if (step.outputs && step.outputs.length) {
    rows.push("<div><dt>Outputs</dt><dd>" + step.outputs.map(function (p) { return '<code class="cfile">' + esc(p) + "</code>"; }).join("") + "</dd></div>");
  }
  if (!skipEditable && step.check) {
    rows.push('<div><dt>Verify</dt><dd class="wf-step-io-text">' + esc(step.check) + "</dd></div>");
  }
  return rows.length ? '<dl class="wf-step-io">' + rows.join("") + "</dl>" : "";
}
export function renderWorkflowStepsTable(workflow) {
  var rows = "";
  for (var i = 0; i < workflow.steps.length; i++) {
    var step = workflow.steps[i];
    var gate = step.approval && step.approval.prompt ? ' <span class="chip">Approval gate</span>' : "";
    var needs = [];
    for (var n = 0; n < (step.needs || []).length; n++) {
      var before = workflowFindStep(workflow.steps, step.needs[n]);
      needs.push(before ? before.title : step.needs[n]);
    }
    rows +=
      "<tr><td>" + (i + 1) + '</td><td class="title">' + esc(step.title) + gate + workflowStepDetailsMarkup(step) + "</td><td>" + esc(displayNameOf(step.runner)) + "</td><td>" +
      esc(needs.join(", ")) + "</td></tr>";
  }
  return '<table class="hs"><thead><tr><th>#</th><th>Step</th><th>Member</th><th>After</th></tr></thead><tbody>' + rows + "</tbody></table>";
}
export function workflowsFolderBarMarkup() {
  var root = (SNAPSHOT && SNAPSHOT.squad && SNAPSHOT.squad.workflowsDir) || (SNAPSHOT && SNAPSHOT.squad && SNAPSHOT.squad.sharedDir ? SNAPSHOT.squad.sharedDir + "/workflows" : "");
  if (!root) return "";
  var custom = !!(SNAPSHOT && SNAPSHOT.squad && SNAPSHOT.squad.workflowsDirCustom);
  return (
    '<div class="wf-folder-bar" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:10px">' +
    '<span class="dim">Workflows folder: <code class="cfile">' + esc(root) + '</code> ' +
    '<span class="chip lo">' + (custom ? "Custom folder" : "Default") + '</span> ' +
    '<span class="dim">(&lt;id&gt;/briefs, inputs, runs)</span></span>' +
    '<button type="button" class="btn ghost sm" data-goto="/node=squad">Link folder…</button>' +
    '</div>'
  );
}
export function workflowFolderMarkup(workflow) {
  var info = (SNAPSHOT && SNAPSHOT.workflowDirs && SNAPSHOT.workflowDirs[workflow.id]) || null;
  var root = (SNAPSHOT && SNAPSHOT.squad && SNAPSHOT.squad.workflowsDir) || (SNAPSHOT && SNAPSHOT.squad && SNAPSHOT.squad.sharedDir ? SNAPSHOT.squad.sharedDir + "/workflows" : "");
  var dir = (info && info.dir) || workflow.dir || (root ? root + "/" + workflow.id : "");
  if (!dir) return "";
  var custom = info ? !!info.custom : !!workflow.dir;
  return (
    '<p class="dim wf-folder-line" data-workflow-folder="' + esc(workflow.id) + '">' +
    'Folder: <code class="cfile">' + esc(dir) + '</code> ' +
    (custom ? '<span class="chip lo">Custom folder</span> ' : "") +
    '<span>briefs/ · inputs/ · runs/</span></p>'
  );
}
export function renderWorkflowInspect(workflowId) {
  var pipes = (SNAPSHOT && SNAPSHOT.workflowPipelines) || {};
  var p = Object.prototype.hasOwnProperty.call(pipes, workflowId) ? pipes[workflowId] : null;
  if (!p) return "";
  return (
    '<details class="wf-inspect"><summary>Lobster YAML &amp; Mermaid graph<span class="wf-sum-badge">YAML · Mermaid</span></summary>' +
    '<div class="row"><strong>Mermaid</strong><button type="button" class="btn ghost sm" data-copy="' + esc(p.mermaid) + '">Copy Mermaid</button></div>' +
    '<pre class="code-box"><code>' + esc(p.mermaid) + "</code></pre>" +
    '<div class="row"><strong>Lobster pipeline</strong><button type="button" class="btn ghost sm" data-copy="' + esc(p.lobster) + '">Copy YAML</button></div>' +
    '<pre class="code-box"><code>' + esc(p.lobster) + "</code></pre></details>"
  );
}
