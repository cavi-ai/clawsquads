import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { callGatewayFromCli } from "openclaw/plugin-sdk/gateway-runtime";
import { runWorkflowAudit } from "../../audit/workflow-auditor.js";
import { compareWorkflowGrades } from "../../audit/workflow-trends.js";
import { listWorkflows } from "../../manifest/squad-manifest.js";
import {
  ensureSquadPipelineFile,
  resumeSquadLobsterWorkflow,
  runSquadLobsterWorkflow,
} from "../../workflow/lobster/lobster-runner.js";
import { confinementDiagnostic } from "../../workboard/dispatch-confinement.js";
import { failureText } from "../../values.js";
import type { WorkflowCommandScope } from "../helpers.js";

/** Manual and scheduled starts share the Gateway's write lock, approval prompts and board refresh. */
export function workflowStartRequest(squadId: string, workflowId: string): Parameters<typeof callGatewayFromCli> {
  return [
    "clawsquads.workflow.start", { json: true, timeout: "120000" }, { squadId, workflowId },
    { progress: false, scopes: ["operator.write"] },
  ];
}

function registerRunCommand(scope: WorkflowCommandScope): void {
  const { api, writeJson, runClawCommand, ledger, workflowCommand, workflowFail, workflowSquad, unknownSquad } = scope;
  workflowCommand
    .command("run")
    .description("Run a squad workflow via the embedded Lobster runtime (default) or Workboard")
    .requiredOption("--squad <id>", "Squad id in the squads home")
    .requiredOption("--workflow <id>", "Workflow id to run")
    .option("--engine <engine>", "Execution engine: lobster or workboard", "lobster")
    .option("--gateway-url <url>", "Loopback OpenClaw gateway base URL for /tools/invoke")
    .option("--gateway-token <token>", "Bearer token for /tools/invoke")
    .option("--dry-run", "Validate and write .lobster pipeline without invoking gateway", false)
    .option("--json", "Print JSON", false)
    .action(async (opts: {
      squad?: string;
      workflow?: string;
      engine?: string;
      gatewayUrl?: string;
      gatewayToken?: string;
      dryRun?: boolean;
      json?: boolean;
    }) => {
      const squadId = (opts.squad as string).trim();
      const workflowId = (opts.workflow as string).trim();
      const engine = (opts.engine ?? "lobster").trim().toLowerCase();
      if (engine !== "lobster" && engine !== "workboard") {
        return workflowFail(opts, [`unknown engine ${JSON.stringify(engine)} (expected "lobster" or "workboard")`]);
      }
      if (engine === "workboard" && !opts.dryRun) {
        try {
          // A timeout can follow a committed start. Never retry it through a second writer.
          const result = await callGatewayFromCli(...workflowStartRequest(squadId, workflowId));
          if (result?.ok !== true) return workflowFail(opts, ["The Gateway did not confirm the workflow start. Check the board."]);
          if (opts.json) return writeJson(result);
          const issue = Array.isArray(result.startFailures) ? confinementDiagnostic(result.startFailures) : undefined;
          if (issue) api.logger.warn(`Workflow ${workflowId}: check the board before retrying. ${issue}`);
          if (Array.isArray(result.pendingApprovals) && result.pendingApprovals.length) {
            api.logger.info(`Workflow ${workflowId} has ${result.pendingApprovals.length} pending approval(s). Review in ClawSquads.`);
          } else if (!issue) api.logger.info(`started workflow ${workflowId} via workboard`);
        } catch (error) {
          workflowFail(opts, [formatErrorMessage(error)]);
        }
        return;
      }
      const manifest = workflowSquad(squadId);
      if (!manifest) return workflowFail(opts, [unknownSquad(squadId)]);
      const workflow = listWorkflows(manifest).find((wf) => wf.id === workflowId);
      if (!workflow) {
        return workflowFail(opts, [`no workflow ${JSON.stringify(workflowId)} in squad ${squadId}`]);
      }
      if (opts.dryRun) {
        const ensured = await ensureSquadPipelineFile(manifest, workflow);
        if (!ensured.ok) return workflowFail(opts, ensured.errors);
        const payload = {
          ok: true,
          dryRun: true,
          engine,
          squad: squadId,
          workflowId,
          pipelinePath: ensured.pipelinePath,
          waves: ensured.waves,
          approvalSteps: ensured.approvalSteps,
        };
        if (opts.json) writeJson(payload);
        else api.logger.info(`validated ${workflowId} -> ${ensured.pipelinePath} (${ensured.waves.length} wave(s), ${ensured.approvalSteps.length} approval gate(s))`);
        return;
      }
      const res = await runSquadLobsterWorkflow({
        manifest,
        workflow,
        gatewayUrl: opts.gatewayUrl,
        gatewayToken: opts.gatewayToken,
        hostConfig: api.config,
        approvals: { run: runClawCommand, ledger },
      });
      if (opts.json) writeJson(res);
      else if (!res.ok) api.logger.error(`lobster run failed: ${failureText(res)}`);
      else if (res.status === "needs_approval") {
        api.logger.info(`workflow ${workflowId} paused for approval: ${res.requiresApproval?.prompt ?? "Approve?"}`);
        if (res.requiresApproval?.approvalId) api.logger.info(`approvalId: ${res.requiresApproval.approvalId}`);
        if (res.requiresApproval?.resumeToken) api.logger.info(`resumeToken: ${res.requiresApproval.resumeToken}`);
      } else {
        api.logger.info(`workflow ${workflowId} finished with status: ${res.status}`);
      }
      if (!res.ok) process.exitCode = 1;
    });
}

function registerResumeCommand(scope: WorkflowCommandScope): void {
  const { api, writeJson, runClawCommand, ledger, workflowCommand, workflowFail, workflowSquad, unknownSquad } = scope;
  workflowCommand
    .command("resume")
    .description("Resume or cancel a paused Lobster workflow checkpoint")
    .requiredOption("--squad <id>", "Squad that owns the checkpoint")
    .option("--token <token>", "Lobster resume token")
    .option("--approval-id <id>", "Short Lobster approval id")
    .option("--approve", "Approve the checkpoint (default)", false)
    .option("--reject", "Reject the checkpoint", false)
    .option("--cancel", "Cancel the checkpoint", false)
    .option("--gateway-url <url>", "Loopback OpenClaw gateway base URL for /tools/invoke")
    .option("--gateway-token <token>", "Bearer token for /tools/invoke")
    .option("--json", "Print JSON", false)
    .action(async (opts: {
      squad?: string;
      token?: string;
      approvalId?: string;
      approve?: boolean;
      reject?: boolean;
      cancel?: boolean;
      gatewayUrl?: string;
      gatewayToken?: string;
      json?: boolean;
    }) => {
      if (!opts.token?.trim() && !opts.approvalId?.trim()) {
        return workflowFail(opts, ["workflow resume requires --token or --approval-id"]);
      }
      const squadId = opts.squad?.trim() ?? "";
      const manifest = workflowSquad(squadId);
      if (!manifest) return workflowFail(opts, [unknownSquad(squadId)]);
      const approve = opts.reject ? false : true;
      const res = await resumeSquadLobsterWorkflow({
        manifest,
        token: opts.token,
        approvalId: opts.approvalId,
        approve,
        cancel: opts.cancel === true,
        gatewayUrl: opts.gatewayUrl,
        gatewayToken: opts.gatewayToken,
        hostConfig: api.config,
        approvals: { run: runClawCommand, ledger },
      });
      if (opts.json) writeJson(res);
      else if (!res.ok) api.logger.error(`lobster resume failed: ${failureText(res)}`);
      else if (res.status === "needs_approval") {
        api.logger.info(`workflow paused for next approval: ${res.requiresApproval?.prompt ?? "Approve?"}`);
        if (res.requiresApproval?.approvalId) api.logger.info(`approvalId: ${res.requiresApproval.approvalId}`);
      } else {
        api.logger.info(`workflow resumed with status: ${res.status}`);
      }
      if (!res.ok) process.exitCode = 1;
    });
}

function registerGradeCommand(scope: WorkflowCommandScope): void {
  const { api, writeJson, runClawCommand, ledger, workflowCommand, workflowFail, workflowSquad, unknownSquad } = scope;
  workflowCommand
    .command("grade")
    .description("Run an isolated impartial elite-model audit of a workflow run and store the grade")
    .requiredOption("--squad <id>", "Squad id in the squads home")
    .requiredOption("--workflow <id>", "Workflow id to grade")
    .option("--run <number>", "Specific run number (default: latest)")
    .option("--auditor-model <model>", "Override auditor model (defaults to best elite cross-provider model)")
    .option("--json", "Print JSON", false)
    .action(async (opts: { squad?: string; workflow?: string; run?: string; auditorModel?: string; json?: boolean }) => {
      const squadId = (opts.squad as string).trim();
      const workflowId = (opts.workflow as string).trim();
      const manifest = workflowSquad(squadId);
      if (!manifest) return workflowFail(opts, [unknownSquad(squadId)]);
      const workflow = listWorkflows(manifest).find((wf) => wf.id === workflowId);
      if (!workflow) return workflowFail(opts, [`no workflow ${JSON.stringify(workflowId)} in squad ${squadId}`]);
      const runNumber = opts.run === undefined ? undefined : Number(opts.run);
      if (runNumber !== undefined && (!Number.isSafeInteger(runNumber) || runNumber < 1)) {
        return workflowFail(opts, ["--run must be a positive integer"]);
      }
      const res = await runWorkflowAudit(
        { run: runClawCommand, ledger, hostConfig: api.config },
        {
          manifest,
          workflow,
          runNumber,
          explicitModel: opts.auditorModel?.trim() || undefined,
          trigger: "on-demand",
        },
      );
      if (!res.ok) return workflowFail(opts, res.errors);
      if (opts.json) {
        writeJson(res);
        return;
      }
      api.logger.info(
        `graded ${workflowId} r${res.grade.runNumber}: ${res.grade.overallScore}/100 (${res.selection.model}, ${res.selection.impartiality})`,
      );
      api.logger.info(res.grade.summary);
      if (res.grade.suggestions.length) {
        api.logger.info(`suggestions: ${res.grade.suggestions.length} (${res.grade.suggestions.map((s) => `${s.kind}:${s.target}`).join(", ")})`);
      }
      if (res.trend?.regressionAlert) {
        api.logger.warn(`regression: ${res.trend.regressionAlert}`);
      }
    });
}

function registerGradesCommand(scope: WorkflowCommandScope): void {
  const { api, writeJson, ledger, workflowCommand, workflowFail } = scope;
  workflowCommand
    .command("grades")
    .description("List stored impartial workflow grades and trends")
    .requiredOption("--squad <id>", "Squad id in the squads home")
    .option("--workflow <id>", "Filter to one workflow id")
    .option("--limit <n>", "Maximum grades to return", "20")
    .option("--json", "Print JSON", false)
    .action((opts: { squad?: string; workflow?: string; limit?: string; json?: boolean }) => {
      const squadId = (opts.squad as string).trim();
      const workflowId = opts.workflow?.trim() || undefined;
      const limit = Number(opts.limit ?? 20);
      if (ledger.unavailable) {
        return workflowFail(opts, [`workflow grade store unavailable: ${ledger.unavailable}`]);
      }
      const grades = ledger.listWorkflowGrades({
        squad: squadId,
        workflow: workflowId,
        limit: Number.isInteger(limit) && limit > 0 ? limit : 20,
      });
      const trend = workflowId ? compareWorkflowGrades(grades) : null;
      if (opts.json) {
        writeJson({ ok: true, squad: squadId, grades, ...(trend ? { trend } : {}) });
        return;
      }
      if (!grades.length) {
        api.logger.info(`No workflow grades recorded for ${squadId}${workflowId ? `/${workflowId}` : ""}.`);
        return;
      }
      for (const g of grades) {
        const user = g.userScore !== undefined ? ` | user=${g.userScore}/100` : "";
        api.logger.info(`${g.id}  ${g.workflow} r${g.runNumber}  audit=${g.overallScore}/100 (${g.auditorModel})${user}`);
        if (g.userComment) api.logger.info(`  note: ${g.userComment}`);
      }
      if (trend?.regressionAlert) api.logger.warn(`regression: ${trend.regressionAlert}`);
    });
}

function registerRateCommand(scope: WorkflowCommandScope): void {
  const { api, writeJson, ledger, workflowCommand, workflowFail } = scope;
  workflowCommand
    .command("rate")
    .description("Add an optional operator score (0-100) and/or comment to a workflow grade")
    .requiredOption("--grade <id>", "Workflow grade id")
    .option("--score <0-100>", "Optional operator score from 0 to 100")
    .option("--comment <text>", "Optional operator comment to guide future audits and recommendations")
    .option("--json", "Print JSON", false)
    .action((opts: { grade?: string; score?: string; comment?: string; json?: boolean }) => {
      const gradeId = (opts.grade as string).trim();
      if (opts.score === undefined && opts.comment === undefined) {
        return workflowFail(opts, ["pass --score <0-100> and/or --comment <text>"]);
      }
      if (ledger.unavailable) {
        return workflowFail(opts, [`workflow grade store unavailable: ${ledger.unavailable}`]);
      }
      const score = opts.score !== undefined ? Number(opts.score) : undefined;
      try {
        const updated = ledger.rateWorkflowGrade(gradeId, {
          score,
          comment: opts.comment,
          at: Date.now(),
        });
        if (!updated) return workflowFail(opts, [`no workflow grade ${JSON.stringify(gradeId)}`]);
        if (opts.json) {
          writeJson({ ok: true, grade: updated });
          return;
        }
        api.logger.info(
          `rated ${updated.id}: audit=${updated.overallScore}/100${updated.userScore !== undefined ? `, user=${updated.userScore}/100` : ""}${updated.userComment ? ` — ${updated.userComment}` : ""}`,
        );
      } catch (error) {
        return workflowFail(opts, [formatErrorMessage(error)]);
      }
    });
}

export function registerWorkflowRunCommands(scope: WorkflowCommandScope): void {
  registerRunCommand(scope);
  registerResumeCommand(scope);
  registerGradeCommand(scope);
  registerGradesCommand(scope);
  registerRateCommand(scope);
}
