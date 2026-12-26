import { SNAPSHOT, esc, state } from "../core/01-squad-query.js";
import { post } from "../core/11-read-form.js";
import { render } from "../drawers/12-first-drawer-control.js";
function workflowEngineCompareEntry(workflowId) {
  if (!state.workflowEngineCompare) state.workflowEngineCompare = Object.create(null);
  if (!Object.prototype.hasOwnProperty.call(state.workflowEngineCompare, workflowId)) {
    state.workflowEngineCompare[workflowId] = { busy: false, report: null, error: "", sessionExpired: false };
  }
  return state.workflowEngineCompare[workflowId];
}
export async function runWorkflowEngineCompareAction(workflowId) {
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
export function renderWorkflowEngineCompareResult(workflowId) {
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
