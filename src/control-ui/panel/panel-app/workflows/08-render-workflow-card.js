function renderWorkflowCard(workflow, index) {
  var waves = null;
  try {
    waves = computeWaves(workflow.steps);
  } catch (e) {
    waves = null;
  }
  var stepStatuses = workflowCardStatusMap(workflow);
  var stepCardIds = workflowCardIdMap(workflow);
  var graphHtml;
  if (waves) {
    var layout = workflowLayoutGraph(workflow, waves, displayNameOf);
    graphHtml =
      '<div class="wf-graph"><svg viewBox="0 0 ' + layout.width + " " + layout.height + '" width="' + layout.width + '" height="' + layout.height + '" role="group" aria-label="Steps, left to right">' +
      workflowGraphSvg(layout, stepStatuses, workflow, stepCardIds) + "</svg></div>";
  } else {
    graphHtml = '<p class="finding error">Graph unavailable — this workflow has a circular dependency.</p>';
  }
  var entry = workflowStartEntry(workflow.id);
  var lob = workflowLobsterEntry(workflow.id);
  var lobPaused = lob.result && lob.result.status === "needs_approval";
  var lg = typeof workflowLangGraphEntry === "function" ? workflowLangGraphEntry(workflow.id) : { busy: false, result: null, error: "" };
  var lgPaused = lg.result && lg.result.status === "needs_approval";
  var lgRecovering = lgPaused && !lg.result.approvals?.length;
  var project = workflowProjectOf(workflow);
  var execMode = (SNAPSHOT && SNAPSHOT.workflowExecution && SNAPSHOT.workflowExecution[workflow.id]) || null;
  var boardAdapter = SNAPSHOT && SNAPSHOT.workboard && SNAPSHOT.workboard.adapter;
  var directChip = (boardAdapter === "internal" ? ' <span class="chip lo">Internal board</span>' : "") +
    (execMode && execMode.effectiveEngine === "direct"
      ? ' <span class="chip lo">' + esc(execMode.reason === "openshell-confinement" ? "Direct · OpenShell" : "Direct") + "</span>"
      : "");
  var startTitle = execMode && execMode.effectiveEngine === "direct"
    ? "Runs steps directly through OpenClaw agents (no Workboard cards)"
    : execMode && execMode.effectiveEngine !== "workboard"
      ? "Runs the workflow via " + execMode.effectiveEngine
      : boardAdapter === "internal"
        ? "Creates cards on ClawSquads' internal board and runs them directly"
        : "Puts each step on the board as a card for its member";
  var deleting = state.wfDeleteFor === workflow.id;
  var saving = state.workflowSaveBusy ? " disabled" : "";
  var menu =
    '<details class="wf-more" data-keep="' + esc("wf-more:" + workflow.id) + '"><summary class="btn ghost" aria-label="More workflow actions">More</summary><div class="wf-menu">' +
    '<button type="button" data-wf-direct-run="' + esc(workflow.id) + '"' + (entry.busy ? " disabled" : "") + '><b>Run directly (no Workboard)</b><span>Runs steps through OpenClaw agent sessions — works on OpenShell without Workboard.</span></button>' +
    '<button type="button" data-workflow-lobster-run="' + esc(workflow.id) + '"' + (entry.busy || lob.busy || lobPaused ? " disabled" : "") + "><b>" +
    (lob.busy ? "Running Lobster…" : "Run via Lobster") + "</b><span>Runs as a Lobster pipeline (bypasses Workboard automatically on OpenShell).</span></button>" +
    (execMode && execMode.effectiveEngine === "direct"
      ? '<button type="button" data-wf-workboard-run="' + esc(workflow.id) + '"' + (entry.busy ? " disabled" : "") + "><b>Run via Workboard</b><span>Creates board cards (restricted cards require Docker or Podman).</span></button>"
      : "") +
    '<button type="button" data-wf-langgraph-run="' + esc(workflow.id) + '"' + (entry.busy || lg.busy || (lgPaused && !lgRecovering) ? " disabled" : "") + "><b>" +
    (lg.busy && !lgRecovering ? "Running LangGraph…" : lgRecovering ? "Check LangGraph approval" : "Run via LangGraph") + "</b><span>" +
    (lgRecovering ? "Reads the pending approval from the existing thread." : "Dispatches to LangGraph Server, or exports runnable JSON/Python offline.") + "</span></button>" +
    '<button type="button" data-wf-export-langgraph="' + esc(workflow.id) + '" data-format="json"><b>Export LangGraph JSON</b></button>' +
    '<button type="button" data-wf-export-langgraph="' + esc(workflow.id) + '" data-format="python"><b>Export LangGraph Python (.py)</b></button>' +
    (function () {
      var list = (SNAPSHOT && SNAPSHOT.workflowEngines) || [];
      var extra = "";
      var builtIn = { direct: 1, lobster: 1, workboard: 1, langgraph: 1 };
      for (var ei = 0; ei < list.length; ei++) {
        var eng = list[ei];
        if (!eng || builtIn[eng.id]) continue;
        extra += '<button type="button" data-wf-engine-run="' + esc(workflow.id) + '" data-engine="' + esc(eng.id) + '"' + (entry.busy ? " disabled" : "") + "><b>Run via " + esc(eng.label || eng.id) + "</b>" + (eng.description ? "<span>" + esc(eng.description) + "</span>" : "") + "</button>";
      }
      return extra;
    })() +
    '<button type="button" data-wf-engine-compare="' + esc(workflow.id) + '"><b>Compare engines</b></button>' +
    '<button type="button" class="danger" data-wf-delete="' + esc(workflow.id) + '"' + saving + "><b>" + (deleting && state.workflowSaveBusy ? "Deleting…" : "Delete workflow") + "</b></button>" +
    "</div></details>";
  var dagLegend = waves
    ? '<div class="wf-dag-legend" aria-hidden="true">' +
      '<span class="wf-leg-item"><i class="wf-leg-bar coord"></i>Coordinator</span>' +
      '<span class="wf-leg-item"><i class="wf-leg-bar spec"></i>Specialist</span>' +
      '<span class="wf-leg-item"><i class="wf-leg-bar eph"></i>Ephemeral</span>' +
      '<span class="wf-leg-item"><i class="wf-leg-bar gate"></i>Approval gate</span>' +
      '<span class="wf-leg-item">✓ Done</span>' +
      '<span class="wf-leg-item">● Running</span>' +
      '<span class="wf-leg-item">◎ Review</span>' +
      '<span class="wf-leg-item">! Blocked</span>' +
      '<span class="wf-leg-item">🔒 Needs you</span>' +
      "</div>"
    : "";
  var stepCount = (workflow.steps || []).length;
  var stepCountLabel = stepCount === 1 ? "1 step" : stepCount + " steps";
  return (
    '<div class="wf-head"><div class="wf-title"><h3>' + esc(workflow.name || workflow.id) + directChip + "</h3>" +
    (project ? '<p class="dim" data-workflow-project="' + esc(project.id) + '">' + esc(project.name || project.id) + " — " + esc(project.path) + "</p>" : "") +
    (workflow.goal ? '<p class="dim">' + esc(workflow.goal) + "</p>" : "") + "</div>" +
    '<div class="wf-actions">' +
    '<button type="button" class="btn" data-workflow-start="' + esc(workflow.id) + '" title="' + esc(startTitle) + '"' +
    (entry.busy || workflowEngineOccupied(workflow.id) ? " disabled" : "") + ">" +
    (entry.busy ? "Starting…" : "Start workflow") + "</button>" +
    '<button type="button" class="btn ghost" data-workflow-grade="' + esc(workflow.id) + '"' + (workflowGradeEntry(workflow.id).busy ? " disabled" : "") + ">" +
    (workflowGradeEntry(workflow.id).busy ? "Grading…" : "Grade now") + "</button>" +
    '<button type="button" class="btn ghost" data-wf-edit="' + esc(workflow.id) + '">Edit workflow</button>' + menu + "</div></div>" +
    progressMarkup("wfstart:" + workflow.id, "Starting the workflow", entry.busy) +
    (deleting && state.errorsAt === "workflow-delete"
      ? '<div class="finding error" role="alert">' + errorsMarkup("workflow-delete") + "</div>" : "") +
    (typeof renderWorkflowEngineCompareResult === "function" ? renderWorkflowEngineCompareResult(workflow.id) : "") +
    workflowFindingsMarkup(index) +
    graphHtml +
    dagLegend +
    renderWorkflowLobsterResult(workflow.id) +
    (typeof renderWorkflowLangGraphResult === "function" ? renderWorkflowLangGraphResult(workflow.id) : "") +
    renderWorkflowApprovalGates(workflow, entry, stepStatuses) +
    renderWorkflowStartResult(entry, true) +
    renderSavedDirectApprovals(workflow.id, entry) +
    renderInterruptedDirectRuns(workflow.id, entry) +
    renderWorkflowGradePanel(workflow.id) +
    '<details class="wf-steps" data-keep="' + esc("wf-steps:" + workflow.id) + '"><summary>Step details<span class="wf-sum-badge">' + esc(stepCountLabel) + "</span></summary>" + renderWorkflowStepsTable(workflow) + "</details>" +
    renderWorkflowInspect(workflow.id)
  );
}
function workflowGradeEntry(workflowId) {
  if (!state.workflowGradeUi) state.workflowGradeUi = Object.create(null);
  if (!Object.prototype.hasOwnProperty.call(state.workflowGradeUi, workflowId)) {
    state.workflowGradeUi[workflowId] = { busy: false, error: "", note: "", ratingBusy: false, suggestionBusy: "" };
  }
  return state.workflowGradeUi[workflowId];
}
async function runWorkflowGrade(workflowId) {
  var entry = workflowGradeEntry(workflowId);
  if (entry.busy) return;
  entry.busy = true;
  entry.error = "";
  entry.note = "";
  render();
  var body = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "workflow-grade", args: { workflowId: workflowId } }, "work");
  if (state.workflowGradeUi?.[workflowId] !== entry) return;
  entry.busy = false;
  if (!body || !body.ok) {
    entry.error = (body && body.errors && body.errors.join("; ")) || "Could not grade workflow.";
  } else {
    var g = body.grade;
    entry.note = g ? "Scored " + g.overallScore + "/100 (" + g.auditorModel + ")." : "Grade saved.";
  }
  render();
}
async function saveWorkflowGradeRating(button) {
  var form = button.closest("[data-grade-rate-form]");
  var workflowId = form.getAttribute("data-wf-id");
  var entry = workflowGradeEntry(workflowId);
  if (entry.ratingBusy) return;
  var scoreEl = form.querySelector("[data-grade-score]");
  var commentEl = form.querySelector("[data-grade-comment]");
  if (!scoreEl.reportValidity() || !commentEl.reportValidity()) return;
  var args = { gradeId: form.getAttribute("data-grade-rate-form") };
  if (scoreEl.value !== scoreEl.defaultValue) args.score = scoreEl.value === "" ? null : scoreEl.valueAsNumber;
  if (commentEl.value !== commentEl.defaultValue) args.comment = commentEl.value.trim() || null;
  if (args.score === undefined && args.comment === undefined) {
    return;
  }
  entry.ratingBusy = true;
  entry.error = "";
  entry.note = "";
  render();
  var body = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "workflow-rate", args: args }, "work");
  if (state.workflowGradeUi?.[workflowId] !== entry) return;
  entry.ratingBusy = false;
  if (!body || !body.ok) {
    entry.error = (body && body.errors && body.errors.join("; ")) || "Could not save rating.";
  } else {
    entry.note = "Rating saved.";
  }
  render();
}
async function decideGradeSuggestion(button) {
  var gradeId = button.getAttribute("data-grade-id");
  var suggestionId = button.getAttribute("data-grade-suggestion");
  var decision = button.getAttribute("data-grade-decision");
  var workflowId = button.getAttribute("data-wf-id");
  var entry = workflowGradeEntry(workflowId);
  if (entry.suggestionBusy) return;
  entry.suggestionBusy = suggestionId;
  entry.error = "";
  entry.note = "";
  render();
  var body = await post("/plugins/clawsquads/panel/action", {
    nonce: SNAPSHOT.nonce,
    action: "grade-suggestion",
    args: { gradeId: gradeId, suggestionId: suggestionId, decision: decision },
  }, "work");
  if (state.workflowGradeUi?.[workflowId] !== entry) return;
  entry.suggestionBusy = "";
  if (!body || !body.ok) {
    entry.error = (body && body.errors && body.errors.join("; ")) || "Could not update suggestion.";
  } else {
    if (body.kind === "workflow_patch") state.workshop = null;
    entry.note = decision === "dismiss" ? "Suggestion dismissed." : body.kind === "workflow_patch" ? "Ready for review." : "Skill updated.";
  }
  render();
}
function renderWorkflowGradePanel(workflowId) {
  var entry = workflowGradeEntry(workflowId);
  var summary = SNAPSHOT.workflowGrades && SNAPSHOT.workflowGrades[workflowId];
  var notice =
    (entry.error ? '<div class="finding error" role="alert" style="margin-top:8px">' + esc(entry.error) + "</div>" : "") +
    (entry.note ? '<p class="dim" role="status" style="margin-top:8px">' + esc(entry.note) + "</p>" : "");
  if (!summary || !summary.latest) return notice;
  var g = summary.latest;
  var m = g.metrics || {};
  var delta = summary.scoreDelta;
  var deltaText = delta === null || delta === undefined ? "" : (delta >= 0 ? "+" + delta : String(delta));
  var tone = g.overallScore >= 80 ? "ok" : g.overallScore >= 60 ? "warn" : "ko";
  var pills =
    '<div class="wfg-head">' +
    '<span class="wfg-score ' + tone + '">' + esc(String(g.overallScore)) + "/100</span>" +
    (g.userScore !== undefined ? '<span class="chip">You ' + esc(String(g.userScore)) + "/100</span>" : "") +
    (deltaText ? '<span class="chip">' + esc("Δ " + deltaText) + "</span>" : "") +
    '<span class="chip">' + esc(g.auditorModel) + "</span>" +
    '<span class="chip">' + esc(g.impartiality || "impartial") + "</span>" +
    '<span class="dim">Run #' + esc(String(g.runNumber)) + " · " + esc(String(summary.count)) + " graded</span>" +
    "</div>";
  var metricsBar =
    '<div class="wfg-metrics">' +
    '<span><b>' + esc(String(m.successRatePct !== undefined ? m.successRatePct : 0)) + '%</b> success</span>' +
    '<span><b>' + esc(fmtTokens(Math.round(m.tokens || 0))) + "</b> tokens</span>" +
    (typeof m.cost === "number" ? '<span><b>$' + m.cost.toFixed(2) + "</b> cost</span>" : "<span>Cost unknown</span>") +
    (typeof m.durationMs === "number" && m.durationMs > 0 ? '<span><b>' + esc(durationWords(m.durationMs)) + "</b></span>" : "") +
    (m.denials ? '<span class="bad"><b>' + esc(String(m.denials)) + "</b> denials</span>" : "") +
    "</div>";
  var comparisonHtml = "";
  if (summary.comparison) {
    var pair = summary.comparison;
    var before = pair.before;
    var priorSteps = new Map((before.steps || []).map(function (step) { return [step.id, step]; }));
    function comparisonRow(title, prior, current, total) {
      function diff(format) {
        var from = format(prior);
        var to = format(current);
        return "<td>" + esc(from) + (from === to ? "" : " → <b>" + esc(to) + "</b>") + "</td>";
      }
      return '<tr><th scope="row">' + esc(title) + "</th>" +
        diff(function (x) { return total ? x.firstPass + "/" + x.tasks : x.firstPass ? "Yes" : "No"; }) +
        diff(function (x) { return String(x.sentBack); }) +
        diff(function (x) { return Number(x.tokens).toLocaleString(); }) +
        diff(function (x) { return x.durationMs > 0 ? durationWords(x.durationMs) : "—"; }) +
        diff(function (x) { return typeof x.cost === "number" ? "$" + x.cost.toFixed(3) : "—"; }) + "</tr>";
    }
    var rows = comparisonRow("Workflow", before, m, true);
    (m.steps || []).forEach(function (step) {
      var prior = priorSteps.get(step.id);
      if (prior && prior.title === step.title) {
        var changed = prior.stampId && step.stampId && prior.stampId !== step.stampId;
        rows += comparisonRow(step.title + (changed ? " · skills changed" : ""), prior, step, false);
      }
    });
    comparisonHtml = '<details class="wfg-compare" data-keep="' + esc("compare:" + g.id) + '"' + (pair.change ? " open" : "") + '>' +
      '<summary>Run #' + esc(String(pair.fromRun)) + ' → #' + esc(String(g.runNumber)) +
      (pair.change ? ' · ' + esc(pair.change) : ' · Compare results') + '</summary>' +
      '<div><table><thead><tr><th>Step</th><th>First pass</th><th>Returns</th><th>Tokens</th><th>Time</th><th>Cost</th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table></div></details>';
  }
  var alert = summary.regressionAlert
    ? '<div class="finding warn" role="alert">' + esc(summary.regressionAlert) + "</div>"
    : "";
  var rubricKeys = [["quality", "Quality"], ["completeness", "Completeness"], ["efficiency", "Efficiency"], ["adherence", "Adherence"], ["reliability", "Reliability"]];
  var rubricHtml = "";
  if (g.rubric) {
    rubricHtml = '<div class="wfg-rubric">';
    for (var rk = 0; rk < rubricKeys.length; rk++) {
      var dimKey = rubricKeys[rk][0];
      var dimLabel = rubricKeys[rk][1];
      var dim = g.rubric[dimKey];
      if (!dim) continue;
      rubricHtml +=
        '<div class="wfg-dim" title="' + esc(dim.rationale || "") + '">' +
        '<span class="wfg-dim-lbl">' + esc(dimLabel) + "</span>" +
        '<span class="tbar"><i style="width:' + Math.max(0, Math.min(100, Math.round(dim.score || 0))) + '%"></i></span>' +
        '<b class="wfg-dim-val">' + esc(String(Math.round(dim.score || 0))) + "</b></div>";
    }
    rubricHtml += "</div>";
  }
  var findingsHtml = "";
  if (g.findings && g.findings.length) {
    var fRows = "";
    for (var fi = 0; fi < g.findings.length; fi++) {
      var f = g.findings[fi];
      fRows += '<li><span class="chip">' + esc(f.severity) + "</span> " +
        (f.stepId ? "<code>" + esc(f.stepId) + "</code> " : "") +
        "<b>" + esc(f.category) + "</b> · " + esc(f.detail) +
        (f.evidence ? ' <span class="dim">' + esc(f.evidence) + "</span>" : "") + "</li>";
    }
    findingsHtml = g.findings.length > 3
      ? '<details class="wfg-findings" data-keep="' + esc("wfg-findings:" + g.id) + '"><summary>Findings (' + g.findings.length + ')</summary><ul>' + fRows + "</ul></details>"
      : '<ul class="wfg-findings-list">' + fRows + "</ul>";
  }
  var suggestionsHtml = "";
  if (g.suggestions && g.suggestions.length) {
    var sRows = "";
    for (var si = 0; si < g.suggestions.length; si++) {
      var s = g.suggestions[si];
      var attrs = ' data-grade-id="' + esc(g.id) + '" data-grade-suggestion="' + esc(s.id) + '" data-wf-id="' + esc(workflowId) + '"' + (entry.suggestionBusy ? " disabled" : "");
      var verb = s.kind === "workflow_patch" ? "Draft change" : s.kind === "skill_patch" ? "Teach skill" : "";
      var route = s.kind === "policy_change" ? '<button type="button" class="btn ghost sm" data-move="guard">Review policy</button>' :
        s.kind === "model_change" && (SNAPSHOT.members || []).some(function (member) { return member.id === s.target; })
          ? '<button type="button" class="btn ghost sm" data-goto="' + esc("/node=" + encodeURIComponent(s.target)) + '">Review model</button>' : "";
      var pending = s.status === "proposed" && (SNAPSHOT.workflowProposals || []).find(function (p) {
        return p.audit && s.proposal && p.audit.proposal.id === s.proposal.id;
      });
      var actions = s.status === "pending"
        ? '<div class="wfg-sug-act">' +
          (verb ? '<button type="button" class="btn ghost sm" data-grade-decision="apply"' + attrs + ">" + verb + "</button>" : route) +
          '<button type="button" class="btn ghost sm" data-grade-decision="dismiss"' + attrs + ">Dismiss</button></div>"
        : pending && !pending.errors.length ? '<button type="button" class="btn sm" data-wfpending-review="' + esc(workflowId) + '">Review draft</button>'
        : '<span class="chip">' + esc(s.status) + "</span>";
      sRows +=
        '<div class="wfg-sug"><div class="wfg-sug-head"><span class="chip">' + esc(s.kind) + "</span> <code>" + esc(s.target) + "</code> <b>" + esc(s.summary) + "</b>" + actions + "</div>" +
        '<p class="dim">' + esc(s.rationale) + "</p></div>";
    }
    suggestionsHtml = '<div class="wfg-sugs">' + sRows + "</div>";
  }
  var rateHtml =
    '<div class="wfg-rate" data-grade-rate-form="' + esc(g.id) + '" data-wf-id="' + esc(workflowId) + '">' +
    '<input type="number" min="0" max="100" step="0.1" placeholder="0-100" aria-label="Optional score" data-grade-score value="' + esc(g.userScore !== undefined ? String(g.userScore) : "") + '">' +
    '<input type="text" placeholder="Optional comment for future audits" aria-label="Optional comment" data-grade-comment value="' + esc(g.userComment || "") + '">' +
    '<button type="button" class="btn ghost sm" data-grade-rate-save' + (entry.ratingBusy ? " disabled" : "") + ">" + (entry.ratingBusy ? "Saving…" : "Save rating") + "</button>" +
    "</div>";
  return (
    notice +
    '<div class="wfg-card" data-workflow-grade-card="' + esc(workflowId) + '">' +
    pills + alert + metricsBar + comparisonHtml +
    (g.summary ? '<p class="wfg-summary">' + esc(g.summary) + "</p>" : "") +
    rubricHtml + findingsHtml + suggestionsHtml + rateHtml +
    "</div>"
  );
}
function workflowLobsterEntry(workflowId) {
  if (!state.workflowLobster) state.workflowLobster = {};
  if (!Object.prototype.hasOwnProperty.call(state.workflowLobster, workflowId)) {
    state.workflowLobster[workflowId] = { busy: false, result: null, error: "" };
  }
  return state.workflowLobster[workflowId];
}
async function runWorkflowLobster(workflowId) {
  var entry = workflowLobsterEntry(workflowId);
  if (state.workflowStart?.[workflowId]?.busy || entry.busy || entry.result?.status === "needs_approval") return;
  entry.busy = true;
  entry.error = "";
  render();
  var body = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "workflow-lobster-run", args: { workflowId: workflowId } }, "work");
  if (entry !== workflowLobsterEntry(workflowId)) return;
  entry.busy = false;
  if (!body || !body.ok) {
    entry.result = null;
    entry.error = (body && body.errors && body.errors.join("; ")) || "Lobster run failed.";
  } else {
    entry.result = body;
    entry.error = "";
  }
  render();
  poll();
}
async function resumeWorkflowLobster(workflowId, mode) {
  var entry = workflowLobsterEntry(workflowId);
  if (entry.busy || entry.result?.status !== "needs_approval" || !entry.result.requiresApproval) return;
  if (mode !== "approve" && mode !== "reject" && mode !== "cancel") return;
  var req = entry.result.requiresApproval;
  var args = { workflowId: workflowId };
  if (req.resumeToken) args.token = req.resumeToken;
  if (req.approvalId) args.approvalId = req.approvalId;
  if (mode === "cancel") args.cancel = true;
  else args.approve = mode !== "reject";
  entry.busy = true;
  entry.error = "";
  render();
  var body = await post("/plugins/clawsquads/panel/action", { nonce: SNAPSHOT.nonce, action: "workflow-lobster-resume", args: args }, "work");
  if (entry !== workflowLobsterEntry(workflowId)) return;
  entry.busy = false;
  if (!body || !body.ok) {
    entry.error = (body && body.errors && body.errors.join("; ")) || "Could not resume Lobster checkpoint.";
  } else {
    entry.result = body;
    entry.error = "";
  }
  render();
  poll();
}
function renderWorkflowLobsterResult(workflowId) {
  var entry = workflowLobsterEntry(workflowId);
  var error = entry.error ? '<div class="finding error" role="alert" style="margin-top:8px">Lobster: ' + esc(entry.error) + "</div>" : "";
  var res = entry.result;
  if (!res) return error;
  if (res.status === "needs_approval" && res.requiresApproval) {
    var req = res.requiresApproval;
    var aid = req.approvalId ? ' <span class="chip">' + esc("id: " + req.approvalId) + "</span>" : "";
    return (
      error + '<div class="wf-gate-card wf-lobster-card" style="margin-top:8px">' +
      '<div class="wf-gate-head"><span class="chip">Lobster approval</span> <strong>Waiting for approval</strong>' + aid + "</div>" +
      '<p class="wf-gate-prompt">' + esc(req.prompt || "Approve to continue pipeline?") + "</p>" +
      '<div class="wf-gate-actions">' +
      '<button type="button" class="btn primary" data-workflow-lobster-resume="approve" data-wf-id="' + esc(workflowId) + '"' + (entry.busy ? " disabled" : "") + ">Approve &amp; resume</button>" +
      '<button type="button" class="btn ghost sm" data-workflow-lobster-resume="cancel" data-wf-id="' + esc(workflowId) + '"' + (entry.busy ? " disabled" : "") + ">Cancel</button>" +
      "</div></div>"
    );
  }
  var label = res.status === "ok" ? "Completed" : res.status === "cancelled" ? "Cancelled" : String(res.status || "Done");
  return '<p class="dim" role="status" style="margin-top:8px"><span class="chip' + (res.status === "ok" ? " lo" : "") + '">Lobster: ' + esc(label) + "</span></p>";
}
function workflowLangGraphEntry(workflowId) {
  if (!state.workflowLangGraph) state.workflowLangGraph = Object.create(null);
  if (!Object.prototype.hasOwnProperty.call(state.workflowLangGraph, workflowId)) {
    state.workflowLangGraph[workflowId] = { busy: false, result: null, error: "" };
  }
  var entry = state.workflowLangGraph[workflowId];
  var saved = state.live?.langGraphApprovals?.find(function (run) { return run.workflowId === workflowId; });
  if (!entry.result && saved) entry.result = Object.assign({ status: "needs_approval" }, saved);
  if (entry.result?.threadId === saved?.threadId && saved) {
    entry.result.stale = saved.stale;
    if (entry.result.status === "needs_approval" && !entry.result.approvals?.length && saved.approvals?.length) {
      entry.result.approvals = saved.approvals;
    }
  }
  return entry;
}
async function runWorkflowLangGraph(workflowId) {
  var entry = workflowLangGraphEntry(workflowId);
  var pending = entry.result?.status === "needs_approval";
  if (state.workflowStart?.[workflowId]?.busy || entry.busy || (pending && entry.result.approvals?.length)) return;
  entry.busy = true;
  entry.error = "";
  render();
  var body = await post("/plugins/clawsquads/panel/action", {
    nonce: SNAPSHOT.nonce,
    action: "workflow-engine-run",
    args: Object.assign({ workflowId: workflowId, engine: "langgraph" },
      pending && entry.result.assistantId ? { assistantId: entry.result.assistantId } : {}),
  }, "work");
  if (entry !== workflowLangGraphEntry(workflowId)) return;
  entry.busy = false;
  if (!body || !body.ok) {
    if (!pending) entry.result = null;
    entry.error = (body && body.errors && body.errors.join("; ")) || "LangGraph run failed.";
  } else {
    entry.result = body;
    entry.error = "";
  }
  render();
  poll();
}
async function resumeWorkflowLangGraph(workflowId, approvalIndex, mode) {
  var entry = workflowLangGraphEntry(workflowId);
  var result = entry.result;
  if (entry.busy || !result || result.status !== "needs_approval" || !result.threadId) return;
  var approval = result.approvals && result.approvals[approvalIndex];
  if (!approval || (mode !== "approve" && mode !== "reject")) return;
  entry.busy = true;
  entry.error = "";
  render();
  var body = await post("/plugins/clawsquads/panel/action", {
    nonce: SNAPSHOT.nonce,
    action: "workflow-engine-resume",
    args: {
      workflowId: workflowId,
      engine: "langgraph",
      threadId: result.threadId,
      assistantId: result.assistantId,
      stepId: approval.stepId,
      approvalId: approval.approvalId,
      approved: mode === "approve",
    },
  }, "work");
  if (entry !== workflowLangGraphEntry(workflowId)) return;
  entry.busy = false;
  if (!body || !body.ok) {
    entry.error = (body && body.errors && body.errors.join("; ")) || "Could not resume LangGraph thread.";
  } else {
    entry.result = body;
    entry.error = "";
  }
  render();
  poll();
}
function renderWorkflowLangGraphResult(workflowId) {
  var entry = workflowLangGraphEntry(workflowId);
  var error = entry.error ? '<div class="finding error" role="alert" style="margin-top:8px">LangGraph: ' + esc(entry.error) + "</div>" : "";
  var res = entry.result;
  if (!res) return error;
  if (res.status === "needs_approval") {
    var tid = res.threadId ? ' <span class="chip">' + esc("thread: " + res.threadId) + "</span>" : "";
    var approvals = res.threadId && Array.isArray(res.approvals) ? res.approvals : [];
    var controls = approvals.map(function (approval, index) {
      var attrs = ' data-wf-id="' + esc(workflowId) + '" data-wf-lg-approval="' + index + '"' + (entry.busy ? " disabled" : "");
      return '<p>' + esc(approval.prompt) + '</p><div class="wf-gate-actions">' +
        '<button type="button" class="btn primary" data-wf-langgraph-resume="approve"' + attrs + (res.stale && !entry.busy ? " disabled" : "") + '>Approve &amp; resume</button>' +
        '<button type="button" class="btn ghost sm" data-wf-langgraph-resume="reject"' + attrs + '>Reject</button></div>';
    }).join("");
    return (
      error + '<div class="wf-gate-card wf-langgraph-card" style="margin-top:8px">' +
      '<div class="wf-gate-head"><span class="chip">LangGraph interrupt</span> <strong>Waiting for approval</strong>' + tid + "</div>" +
      (controls || "<p>LangGraph did not identify a workflow step to approve.</p>") + "</div>"
    );
  }
  if (res.status === "exported" && res.spec) {
    var spec = res.spec;
    var nodeCount = Array.isArray(spec.nodes) ? spec.nodes.length : 0;
    var edgeCount = Array.isArray(spec.edges) ? spec.edges.length : 0;
    var waveCount = Array.isArray(spec.waves) ? spec.waves.length : 0;
    var gateCount = Array.isArray(spec.interruptBefore) ? spec.interruptBefore.length : 0;
    var jsonText = JSON.stringify(spec, null, 2);
    var copyPy = res.python ? '<button type="button" class="btn ghost sm" data-copy="' + esc(res.python) + '">Copy Python</button>' : "";
    return (
      error + '<div class="studio-card wf-langgraph-card" role="status" style="margin-top:8px">' +
      '<div class="wf-gate-head"><span class="chip lo">LangGraph exported</span> ' +
      '<span class="dim">' + esc(nodeCount + " nodes · " + edgeCount + " edges · " + waveCount + " waves · " + gateCount + " gates") + "</span></div>" +
      '<p class="dim" style="margin:0">' + esc(res.message || "Ready for LangGraph Server.") + "</p>" +
      '<div class="wf-gate-actions">' +
      '<button type="button" class="btn ghost sm" data-copy="' + esc(jsonText) + '">Copy JSON</button>' +
      copyPy +
      "</div></div>"
    );
  }
  var lgLabel = res.status === "ok" ? "Completed" : res.status === "cancelled" ? "Cancelled" : String(res.status || "Done");
  var threadChip = res.threadId ? ' <span class="chip">' + esc("thread: " + res.threadId) + "</span>" : "";
  return error + '<p class="dim" role="status" style="margin-top:8px"><span class="chip' + (res.status === "ok" ? " lo" : "") + '">LangGraph: ' + esc(lgLabel) + "</span>" + threadChip + "</p>";
}
function workflowEngineCompareEntry(workflowId) {
  if (!state.workflowEngineCompare) state.workflowEngineCompare = Object.create(null);
  if (!Object.prototype.hasOwnProperty.call(state.workflowEngineCompare, workflowId)) {
    state.workflowEngineCompare[workflowId] = { busy: false, report: null, error: "", sessionExpired: false };
  }
  return state.workflowEngineCompare[workflowId];
}
async function runWorkflowEngineCompareAction(workflowId) {
  var entry = workflowEngineCompareEntry(workflowId);
  if (entry.busy) return;
  entry.busy = true;
  entry.error = "";
  entry.sessionExpired = false;
  render();
  var body = await post("/plugins/clawsquads/panel/action", {
    nonce: SNAPSHOT.nonce,
    action: "workflow-engine-compare",
    args: { workflowId: workflowId },
  }, "wf-compare:" + workflowId);
  if (entry !== workflowEngineCompareEntry(workflowId)) return;
  entry.busy = false;
  if (!body || !body.ok) {
    entry.report = null;
    entry.sessionExpired = !!(body && body.code === "nonce");
    entry.error = (body && body.errors && body.errors.join("; ")) || "Could not compare engines.";
  } else {
    entry.report = body;
    entry.sessionExpired = false;
  }
  render();
}
function renderWorkflowEngineCompareResult(workflowId) {
  var entry = workflowEngineCompareEntry(workflowId);
  if (entry.busy) return '<div class="wf-compare-card" role="status"><p class="dim" style="margin:0">Comparing engines…</p></div>';
  if (entry.error) {
    return (
      '<div class="finding error wf-compare-err" role="alert" data-engine-compare-error="' + esc(workflowId) + '">' +
      '<span class="wf-compare-err-msg">' + esc(entry.error) + "</span>" +
      '<button type="button" class="btn ghost sm" data-wf-engine-compare="' + esc(workflowId) + '">Retry</button>' +
      (entry.sessionExpired ? '<button type="button" class="btn ghost sm" data-reload-session="1">Reload session</button>' : "") +
      "</div>"
    );
  }
  var report = entry.report;
  if (!report || !Array.isArray(report.engines)) return "";
  var rows = "";
  for (var i = 0; i < report.engines.length; i++) {
    var row = report.engines[i];
    var statusText = row.valid ? "Valid" : (row.errors || []).join("; ") || "Invalid";
    var exportText = row.exportFormat ? row.exportFormat + (row.artifactBytes ? " (" + row.artifactBytes + " B)" : "") : "—";
    rows +=
      "<tr><td><b>" + esc(row.label || row.id) + "</b>" + (row.isDefault ? ' <span class="chip lo">configured</span>' : "") + "</td>" +
      "<td>" + esc(statusText) + "</td>" +
      "<td>" + esc(String((row.waves || []).length)) + "</td>" +
      "<td>" + esc(String((row.approvalSteps || []).length)) + "</td>" +
      "<td>" + esc(exportText) + "</td></tr>";
  }
  return (
    '<div class="wf-compare-card" data-engine-compare="' + esc(workflowId) + '">' +
    '<h4>Engine comparison</h4>' +
    '<table class="hs"><thead><tr><th>Engine</th><th>Status</th><th>Waves</th><th>Gates</th><th>Export</th></tr></thead>' +
    "<tbody>" + rows + "</tbody></table></div>"
  );
}
/** The manifest project a workflow is scoped to, or null (squad-wide, or a project id not in manifest.projects; the doctor owns that finding). */
function workflowProjectOf(workflow) {
  if (!workflow.project) return null;
  var projects = SNAPSHOT.manifest.projects || [];
  for (var i = 0; i < projects.length; i++) if (projects[i].id === workflow.project) return projects[i];
  return null;
}
/** Index into workflows of the one the WORKFLOWS view shows: the workflow state.wf names, else the first. */
function workflowPickedIndex(workflows) {
  for (var i = 0; i < workflows.length; i++) if (workflows[i].id === state.wf) return i;
  return 0;
}
/** The BOARD's one workflow <select>: an <optgroup> per project that has workflows ("<name or id> —
 * <path>"), then "Squad-wide" for the rest. Every option's value is the workflow id. */
function renderWorkflowPick(workflows, picked) {
  var projects = SNAPSHOT.manifest.projects || [];
  var groups = [];
  for (var p = 0; p < projects.length; p++) {
    groups.push({ label: (projects[p].name || projects[p].id) + " — " + projects[p].path, id: projects[p].id, items: [] });
  }
  var wide = { label: "Squad-wide", id: null, items: [] };
  for (var i = 0; i < workflows.length; i++) {
    var group = wide;
    for (var g = 0; g < groups.length; g++) if (groups[g].id === workflows[i].project) group = groups[g];
    group.items.push(i);
  }
  groups.push(wide);
  var html = "";
  for (var gi = 0; gi < groups.length; gi++) {
    if (!groups[gi].items.length) continue;
    html += '<optgroup label="' + esc(groups[gi].label) + '">';
    for (var k = 0; k < groups[gi].items.length; k++) {
      var w = workflows[groups[gi].items[k]];
      html += '<option value="' + esc(w.id) + '"' + (groups[gi].items[k] === picked ? " selected" : "") + ">" + esc(w.name || w.id) + "</option>";
    }
    html += "</optgroup>";
  }
  var current = workflows[picked];
  var metaHtml = "";
  if (current) {
    var cSteps = (current.steps || []).length;
    var cGates = (current.steps || []).filter(function (st) { return st && st.approval && st.approval.prompt; }).length;
    metaHtml += '<span class="chip">' + esc(cSteps + (cSteps === 1 ? " step" : " steps")) + "</span>";
    if (cGates) metaHtml += '<span class="chip wf-st-warn">' + esc("🔒 " + cGates + (cGates === 1 ? " gate" : " gates")) + "</span>";
    var statuses = typeof workflowCardStatusMap === "function" ? workflowCardStatusMap(current) : {};
    var runningN = 0, doneN = 0, blockedN = 0, waitN = 0;
    for (var sk in statuses) {
      if (statuses[sk] === "running") runningN++;
      else if (statuses[sk] === "done") doneN++;
      else if (statuses[sk] === "blocked") blockedN++;
      else if (statuses[sk] === "awaiting-approval") waitN++;
    }
    if (blockedN) metaHtml += '<span class="chip wf-st-bad">' + esc("! " + blockedN + " blocked") + "</span>";
    else if (waitN) metaHtml += '<span class="chip wf-st-warn">' + esc("🔒 " + waitN + " needs you") + "</span>";
    else if (runningN) metaHtml += '<span class="chip wf-st-run">' + esc("● " + runningN + " running") + "</span>";
    else if (cSteps > 0 && doneN >= cSteps) metaHtml += '<span class="chip wf-st-done">✓ all done</span>';
    else if (doneN > 0) metaHtml += '<span class="chip wf-st-done">' + esc("✓ " + doneN + "/" + cSteps + " done") + "</span>";
    var cName = String(current.name || current.id || "").toLowerCase();
    var dupCount = workflows.filter(function (w) { return String(w.name || w.id || "").toLowerCase() === cName; }).length;
    if (dupCount > 1) metaHtml += '<span class="chip wf-st-warn">duplicate name</span>';
    else if (/test\s+check/.test(cName)) metaHtml += '<span class="chip">test flow</span>';
  }
  return '<div class="wf-picker-bar"><select data-workflow-pick="1" aria-label="Workflow">' + html + '</select>' +
    (metaHtml ? '<div class="wf-picker-meta">' + metaHtml + "</div>" : "") + "</div>";
}
/** A pick: kept in state.wf and the hash, then a full render (the card below the select changes). */
function pickWorkflow(id) {
  if (state.wfDeleteFor && state.wfDeleteFor !== id) state.wfDeleteFor = "";
  state.wf = id;
  syncWfHash();
  render();
}
/** The BOARD view's Workflows section: absent entirely for a squad with no workflows — nothing here
 * ever writes manifest.workflows, so rendering never materialises the key on a manifest that never
 * had one. One <select> picks the workflow; only the picked one's card (graph, steps, Start) renders. */
function renderWorkflowPatternsStrip(existing) {
  var all = (SNAPSHOT && SNAPSHOT.workflowPatterns) || [];
  var have = {};
  for (var i = 0; i < (existing || []).length; i++) have[existing[i].id] = true;
  var rows = "";
  for (var j = 0; j < all.length; j++) {
    var pat = all[j];
    if (have[pat.patternId]) continue;
    rows +=
      '<div class="wf-pat"><div class="wf-pat-main"><strong>' + esc(pat.name) + '</strong> ' +
      '<span class="chip lo">' + esc(String(pat.score)) + '% match</span>' +
      '<p class="dim">' + esc(pat.why) + '</p></div>' +
      '<button type="button" class="btn ghost sm" data-wf-use-pattern="' + esc(pat.patternId) + '">Add pattern</button></div>';
  }
  if (!rows) return "";
  return '<details class="wf-patterns"><summary>Recommended workflow patterns<span class="wf-sum-badge">Suggestions</span></summary>' + rows + "</details>";
}
function renderWorkflowsBlock() {
  var workflows = SNAPSHOT.manifest.workflows || [];
  var patternsHtml = renderWorkflowPatternsStrip(workflows);
  if (!workflows.length) {
    return patternsHtml ? '<section class="panel"><div class="panel-head"><h2>Workflows</h2><button type="button" class="btn ghost sm" data-wf-new="1">+ New workflow</button></div>' + patternsHtml + "</section>" : "";
  }
  var picked = workflowPickedIndex(workflows);
  return (
    '<section class="panel"><div class="panel-head"><h2>Workflows</h2><button type="button" class="btn ghost sm" data-wf-new="1">+ New workflow</button></div>' +
    '<div style="margin-bottom:10px">' + renderWorkflowPick(workflows, picked) + "</div>" +
    renderWorkflowCard(workflows[picked], picked) +
    patternsHtml +
    "</section>"
  );
}
// ---------------------------------------------------------------------------------------------

// Field keys rendered under the "declared, not enforced" caption: the host has no per-spawn
// surface for these yet, so they are stored but not applied.
var DECLARED_NOT_ENFORCED = { toolsAllow: 1, toolsDeny: 1, skills: 1, sharedRoots: 1 };
// Field keys renderFormFields() gives no fieldMarkup widget: "source" is a fixed marker ("agent" or "host") the Who step already decided.
var HIDDEN_FIELDS = { source: 1 };
// model/role/domain: field key -> which catalog source feeds its <select>, and how to read that
// source's entries. "model" entries are CatalogModel objects (key/name/isDefault); "list" entries
// are plain strings (Catalog.roles, Catalog.domains) — both normalize to { value, label } for
// choiceMarkup so it never has to know which catalog shape it came from.
var CHOICES = {
  model: { source: "models", mode: "model" },
  role: { source: "roles", mode: "list" },
  domain: { source: "domains", mode: "list" },
};
var FIELD_LABELS = {
  role: "Role", model: "Model", domain: "Domain", extraSharedRoots: "Extra shared roots (comma-separated)",
  purpose: "Purpose", thinking: "Thinking", toolsAllow: "Tools allow (comma-separated)",
  toolsDeny: "Tools deny (comma-separated)", skills: "Skills",
  sharedRoots: "Shared roots (comma-separated)", runTimeoutSeconds: "Run timeout (seconds)",
  budgetTokens: "Token budget (empty for none)", budgetPeriod: "Budget counts",
  squadBudgetTokens: "Squad token budget (empty for none)", squadBudgetPeriod: "Squad budget counts", squadBudgetWarnAt: "Warn at percent used (empty for no warning)",
  name: "Name", runsIn: "Where work runs", sandboxImage: "Docker image", sandboxNetwork: "Docker network",
  memoryAdapter: "Memory adapter", memoryVaultPath: "Obsidian vault path",
  boardAdapter: "Board adapter", workflowEngine: "Default workflow engine",
  skin: "Look", namingTheme: "Naming theme", dashboards: "Dashboards", victory: "Victory",
  assignMember: "Member", task: "Task", priority: "Priority", notes: "Notes",
  emoji: "Emoji", avatar: "Avatar (data URI or URL)", hostAgent: "Existing agent",
  template: "Template (role:<name>, package path, or @publisher/slug)",
};
