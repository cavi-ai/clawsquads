import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { callGatewayFromCli } from "openclaw/plugin-sdk/gateway-runtime";
import { runWorkflowAudit } from "../../audit/workflow-auditor.js";
import { compareWorkflowGrades } from "../../audit/workflow-trends.js";
import { deletedWorkflowRunnerReason } from "../../host/host-sandbox.js";
import { listWorkflows } from "../../manifest/squad-manifest.js";
import { defaultWorkflowEngineRegistry, resolveWorkflowEngine } from "../../workflow/adapters/index.js";
import { ensureSquadPipelineFile } from "../../workflow/lobster/lobster-runner.js";
import type { WorkflowEngineRunResult } from "../../workflow/engine-adapter.js";
import { workboardApprovalId, type ReviewGate } from "../../workflow/approval-prompt.js";
import type { PendingWorkflowApproval } from "../../workflow/workflow-run.js";
import { confinementDiagnostic, shouldBypassWorkboardForWorkflow } from "../../workboard/dispatch-confinement.js";
import { failureText } from "../../values.js";
import type { WorkflowCommandScope } from "../helpers.js";

/** Manual and scheduled starts share the Gateway's write lock, approval prompts and board refresh. */
export function workflowStartRequest(squadId: string, workflowId: string, engine?: string): Parameters<typeof callGatewayFromCli> {
  return [
    "clawsquads.workflow.start", { json: true, timeout: "120000" }, { squadId, workflowId, ...(engine ? { engine } : {}) },
    { progress: false, scopes: ["operator.write"] },
  ];
}

type WorkboardDecision = {
  workflow?: string;
  step?: string;
  approvalId?: string;
  approve?: boolean;
  cancel?: boolean;
  reject?: boolean;
  json?: boolean;
};

type WorkboardReview = Omit<PendingWorkflowApproval, "title" | "agentId"> & { approvalId: string };

export function workboardDecision(squadId: string, pending: ReviewGate[], opts: WorkboardDecision):
  { review: WorkboardReview; request?: never } | { request: Parameters<typeof callGatewayFromCli>; review?: never } {
  const workflow = opts.workflow?.trim();
  const step = opts.step?.trim();
  const gate = pending.find((entry) => !("runId" in entry) && entry.workflowId === workflow && entry.stepId === step);
  const approvalId = gate && !("runId" in gate) ? workboardApprovalId(squadId, gate) : undefined;
  if (workflow && step && (opts.cancel || opts.reject) && opts.approvalId && opts.approvalId !== approvalId && /^[a-f0-9]{24}$/.test(opts.approvalId)) {
    return { request: [
      "clawsquads.workflow.approve", { json: true, timeout: "120000" },
      { squadId, workflowId: workflow, stepId: step, engine: "workboard", approvalId: opts.approvalId, approved: false, ...(opts.cancel ? { cancel: true } : {}) },
      { progress: false, scopes: ["operator.write"] },
    ] };
  }
  if (!gate || "runId" in gate || !approvalId) throw new Error("No pending Workboard decision for this workflow and step. Check the board.");
  if ("approvalId" in gate && gate.approvalId) throw new Error("Resolve the active request in OpenClaw.");
  const { workflowId, stepId, cardId, run, revision, updatedAt, prompt } = gate;
  if (!opts.approvalId) {
    if (opts.approve || opts.cancel || opts.reject) throw new Error("Review the step without a decision first, then pass its --approval-id.");
    return { review: { workflowId, stepId, cardId, run, revision, updatedAt, prompt, approvalId } };
  }
  if (opts.approvalId !== approvalId) throw new Error("This Workboard decision is out of date. Review the current step.");
  const approved = !opts.cancel && !opts.reject;
  return { request: [
    "clawsquads.workflow.approve", { json: true, timeout: "120000" },
    { squadId, workflowId, stepId, cardId, run, revision, updatedAt, approved, ...(opts.cancel ? { cancel: true } : {}) },
    { progress: false, scopes: ["operator.write"] },
  ] };
}

async function resumeWorkboard(scope: WorkflowCommandScope, squadId: string, opts: WorkboardDecision) {
  const { api, workflowFail, writeJson } = scope;
  if (!opts.workflow?.trim() || !opts.step?.trim()) return workflowFail(opts, ["Workboard requires --workflow and --step"]);
  try {
    const status = await callGatewayFromCli("clawsquads.squad.status", { json: true }, { squadId },
      { progress: false, scopes: ["operator.read"] });
    const squad = status?.squad as { pendingApprovals?: ReviewGate[]; approvalError?: string } | undefined;
    if (squad?.approvalError) return workflowFail(opts, [squad.approvalError]);
    const { review, request } = workboardDecision(squadId, squad?.pendingApprovals ?? [], opts);
    if (review) {
      if (opts.json) return writeJson({ ok: true, status: "needs_approval", ...review });
      api.logger.info(`${review.prompt} · run ${review.run} · card ${review.cardId} · --approval-id ${review.approvalId}`);
      return;
    }
    const result = await callGatewayFromCli(...request);
    if (result?.ok !== true) return workflowFail(opts, ["The Gateway did not confirm the decision. Check the board."]);
    if (opts.json) return writeJson(result);
    api.logger.info(`Workboard workflow ${opts.workflow}: ${result.status}`);
  } catch (error) {
    workflowFail(opts, [formatErrorMessage(error)]);
  }
}

export function langGraphApprovalLines(result: Extract<WorkflowEngineRunResult, { ok: true }>, workflowId?: string): string[] {
  const lines = [`LangGraph paused for approval${workflowId ? " · --workflow " + workflowId : ""} · --thread-id ${result.threadId}`];
  for (const gate of Array.isArray(result.approvals) ? result.approvals : []) {
    lines.push(`${gate.prompt} · --step ${gate.stepId}${gate.approvalId ? " · --approval-id " + gate.approvalId : ""}`);
  }
  if (lines.length === 1) lines.push("No interrupt details available. Check the LangGraph thread before resuming.");
  return lines;
}

function logApproval(scope: WorkflowCommandScope, squadId: string, result: Extract<WorkflowEngineRunResult, { ok: true }>, workflowId?: string) {
  if (result.engine === "langgraph") {
    for (const line of langGraphApprovalLines(result, workflowId)) scope.api.logger.info(line);
    return;
  }
  const req = result.requiresApproval as { prompt?: string; approvalId?: string; resumeToken?: string } | undefined;
  const pending = Array.isArray(result.pendingApprovals) ? result.pendingApprovals[0] : undefined;
  const { logger } = scope.api;
  const label = workflowId ? `workflow ${workflowId} paused for approval` : "workflow paused for next approval";
  logger.info(`${label}: ${req?.prompt ?? pending?.prompt ?? "Approve?"}`);
  if (typeof result.runId === "string" && pending?.stepId) {
    logger.info(`resume: openclaw clawsquads workflow resume --squad ${squadId} --engine ${result.engine} --run-id ${result.runId} --step ${pending.stepId} --approve`);
  }
  if (req?.approvalId) logger.info(`approvalId: ${req.approvalId}`);
  if (req?.resumeToken && (workflowId || !req.approvalId)) logger.info(`resumeToken: ${req.resumeToken}`);
}

function registerRunCommand(scope: WorkflowCommandScope, readHostConfig: () => unknown): void {
  const { api, registry, writeJson, runClawCommand, ledger, workflowCommand, workflowFail, workflowSquad, unknownSquad } = scope;
  workflowCommand
    .command("run")
    .description("Run a squad workflow through any registered engine adapter (default: lobster)")
    .requiredOption("--squad <id>", "Squad id in the squads home")
    .requiredOption("--workflow <id>", "Workflow id to run")
    .option("--engine <engine>", "Execution engine adapter id (e.g. lobster, direct, workboard, langgraph, swarm)")
    .option("--gateway-url <url>", "Loopback OpenClaw gateway base URL for /tools/invoke")
    .option("--gateway-token <token>", "Bearer token for /tools/invoke")
    .option("--dry-run", "Validate and render workflow spec without executing", false)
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
      const requestedEngine = opts.engine?.trim().toLowerCase();
      const runWorkboard = async () => {
        try {
          // A timeout can follow a committed start. Never retry it through a second writer.
          const result = await callGatewayFromCli(...workflowStartRequest(squadId, workflowId, "workboard"));
          if (result?.ok !== true) return workflowFail(opts, ["The Gateway did not confirm the workflow start. Check the board."]);
          const failures = Array.isArray(result.startFailures) ? result.startFailures : [];
          const issue = confinementDiagnostic(failures);
          if (issue) {
            api.logger.warn(`Workflow ${workflowId}: check the board before retrying. ${issue} Run without Workboard using: openclaw clawsquads workflow run --squad ${squadId} --workflow ${workflowId} --engine direct`);
          }
          if (failures.length) {
            const errors = failures.map((failure: { stepId: string; error: string }) => `${failure.stepId}: ${failure.error}`);
            process.exitCode = 1;
            if (opts.json) return writeJson({ ...result, ok: false, errors });
            return workflowFail(opts, errors);
          }
          if (opts.json) return writeJson(result);
          if (Array.isArray(result.pendingApprovals) && result.pendingApprovals.length) {
            api.logger.info(`Workflow ${workflowId} has ${result.pendingApprovals.length} pending approval(s). Review in ClawSquads.`);
          } else api.logger.info(`started workflow ${workflowId} via workboard`);
        } catch (error) {
          workflowFail(opts, [formatErrorMessage(error)]);
        }
      };
      const hostConfig = readHostConfig();
      const manifest = workflowSquad(squadId);
      if (requestedEngine === "workboard" && !opts.dryRun) {
        const wf = manifest ? listWorkflows(manifest).find((entry) => entry.id === workflowId) : undefined;
        if (manifest && !wf) return workflowFail(opts, [`no workflow ${JSON.stringify(workflowId)} in squad ${squadId}`]);
        const missingRunner = wf && deletedWorkflowRunnerReason(hostConfig, wf.steps, manifest!.ephemerals);
        if (missingRunner) return workflowFail(opts, [missingRunner]);
        return runWorkboard();
      }
      if (!manifest) return workflowFail(opts, [unknownSquad(squadId)]);
      const workflow = listWorkflows(manifest).find((wf) => wf.id === workflowId);
      if (!workflow) return workflowFail(opts, [`no workflow ${JSON.stringify(workflowId)} in squad ${squadId}`]);
      const missingRunner = deletedWorkflowRunnerReason(hostConfig, workflow.steps, manifest.ephemerals);
      if (missingRunner) return workflowFail(opts, [missingRunner]);
      const resolved = resolveWorkflowEngine(manifest, workflow, hostConfig, {
        registry: defaultWorkflowEngineRegistry,
        explicitEngine: requestedEngine,
      });
      if (!resolved.ok) return workflowFail(opts, resolved.errors);
      const { effectiveEngine: engine, adapter } = resolved;
      if (engine === "workboard" && !opts.dryRun) return runWorkboard();
      if (opts.dryRun) {
        if (engine === "direct") {
          const checked = adapter.validate(manifest, workflow);
          if (!checked.ok) return workflowFail(opts, checked.errors);
        }
        if (engine === "lobster" || engine === "direct") {
          const direct = engine === "direct" || shouldBypassWorkboardForWorkflow(manifest, workflow, hostConfig).bypass;
          const ensured = await ensureSquadPipelineFile(manifest, workflow, { direct });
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
        const checked = adapter.validate(manifest, workflow);
        if (!checked.ok) return workflowFail(opts, checked.errors);
        const exported = adapter.exportSpec ? adapter.exportSpec(manifest, workflow) : undefined;
        const payload = {
          ok: true,
          dryRun: true,
          engine,
          squad: squadId,
          workflowId,
          waves: checked.waves,
          approvalSteps: checked.approvalSteps,
          ...(exported?.ok ? { format: exported.spec.format, filename: exported.spec.filename } : {}),
        };
        if (opts.json) writeJson(payload);
        else api.logger.info(`validated ${workflowId} via ${engine} (${checked.waves.length} wave(s), ${checked.approvalSteps.length} approval gate(s))`);
        return;
      }
      const res = await adapter.run({
        manifest,
        manifestPath: registry.get(squadId)?.path,
        squadRegistry: registry,
        workflow,
        args: {
          gatewayUrl: opts.gatewayUrl,
          gatewayToken: opts.gatewayToken,
          ledger,
        },
        run: runClawCommand,
        hostConfig,
      });
      if (opts.json) writeJson(res);
      else if (!res.ok) api.logger.error(`${engine} run failed: ${failureText(res)}`);
      else if (res.status === "needs_approval") {
        logApproval(scope, squadId, res, workflowId);
      } else {
        api.logger.info(`workflow ${workflowId} finished with status: ${res.status}`);
      }
      if (!res.ok) process.exitCode = 1;
    });
}

function registerResumeCommand(scope: WorkflowCommandScope, readHostConfig: () => unknown): void {
  const { api, registry, writeJson, runClawCommand, ledger, workflowCommand, workflowFail, workflowSquad, unknownSquad } = scope;
  workflowCommand
    .command("resume")
    .description("Resume or cancel a paused workflow checkpoint through its engine adapter")
    .requiredOption("--squad <id>", "Squad that owns the checkpoint")
    .option("--engine <engine>", "Execution engine adapter id (e.g. lobster, direct, langgraph)")
    .option("--run-id <id>", "Direct workflow run id")
    .option("--thread-id <id>", "Remote engine thread id (e.g. langgraph)")
    .option("--workflow <id>", "Workflow id")
    .option("--step <id>", "Step id awaiting approval")
    .option("--token <token>", "Lobster resume token")
    .option("--approval-id <id>", "Short approval id")
    .option("--approve", "Approve the checkpoint (default)", false)
    .option("--reject", "Reject the checkpoint", false)
    .option("--cancel", "Cancel the checkpoint", false)
    .option("--gateway-url <url>", "Loopback OpenClaw gateway base URL for /tools/invoke")
    .option("--gateway-token <token>", "Bearer token for /tools/invoke")
    .option("--json", "Print JSON", false)
    .action(async (opts: WorkboardDecision & {
      squad?: string;
      engine?: string;
      runId?: string;
      threadId?: string;
      token?: string;
      gatewayUrl?: string;
      gatewayToken?: string;
    }) => {
      const engine = (opts.engine ?? (opts.runId ? "direct" : opts.threadId ? "langgraph" : "lobster")).trim().toLowerCase();
      const squadId = opts.squad?.trim() ?? "";
      if (engine === "workboard") {
        if (opts.runId || opts.threadId || opts.token) {
          return workflowFail(opts, ["Use only the reviewed Workboard card fields for a Workboard decision."]);
        }
        return resumeWorkboard(scope, squadId, opts);
      }
      if (engine === "direct" && !opts.runId?.trim()) return workflowFail(opts, ["direct workflow resume requires --run-id"]);
      if (engine === "lobster" && !opts.token?.trim() && !opts.approvalId?.trim()) {
        return workflowFail(opts, ["workflow resume requires --token or --approval-id"]);
      }
      const manifest = workflowSquad(squadId);
      if (!manifest) return workflowFail(opts, [unknownSquad(squadId)]);
      const adapter = defaultWorkflowEngineRegistry.get(engine);
      if (!adapter) {
        const known = defaultWorkflowEngineRegistry.list().map((entry) => entry.id).join(", ");
        return workflowFail(opts, [`unknown workflow engine ${JSON.stringify(engine)} (known: ${known || "none"})`]);
      }
      if (!adapter.resume) {
        return workflowFail(opts, [`workflow engine ${JSON.stringify(engine)} does not support resume`]);
      }
      const wfId = opts.workflow?.trim() ?? (opts.runId?.trim() ? opts.runId.trim().replace(/-r\d+$/, "") : undefined);
      const workflow = wfId
        ? listWorkflows(manifest).find((wf) => wf.id === wfId)
        : listWorkflows(manifest)[0] ?? { id: "resume", steps: [] };
      if (!workflow) return workflowFail(opts, [`no workflow ${JSON.stringify(wfId ?? "")} in squad ${squadId}`]);
      const hostConfig = readHostConfig();
      const approved = opts.cancel !== true && !opts.reject;
      const missingRunner = approved && wfId
        ? deletedWorkflowRunnerReason(hostConfig, workflow.steps, manifest.ephemerals)
        : undefined;
      if (missingRunner) return workflowFail(opts, [missingRunner]);
      const res = await adapter.resume({
        manifest,
        manifestPath: registry.get(squadId)?.path,
        squadRegistry: registry,
        workflow,
        token: opts.token?.trim() || undefined,
        approvalId: opts.approvalId?.trim() || undefined,
        threadId: opts.threadId?.trim() || undefined,
        stepId: opts.step?.trim() || undefined,
        approved,
        args: {
          ...(wfId ? { workflowId: wfId } : {}),
          runId: opts.runId?.trim() || undefined,
          cancel: opts.cancel === true,
          gatewayUrl: opts.gatewayUrl,
          gatewayToken: opts.gatewayToken,
          ledger,
        },
        run: runClawCommand,
        hostConfig,
      });
      if (!res.ok) {
        if (opts.json) return workflowFail(opts, res.errors);
        api.logger.error(`${engine} resume failed: ${failureText(res)}`);
        process.exitCode = 1;
        return;
      }
      if (opts.json) writeJson(res);
      else if (res.status === "needs_approval") {
        logApproval(scope, squadId, res, engine === "langgraph" ? workflow.id : undefined);
      } else {
        api.logger.info(`workflow resumed with status: ${res.status}`);
      }
    });
}

function registerGradeCommand(scope: WorkflowCommandScope, readHostConfig: () => unknown): void {
  const { api, writeJson, runClawCommand, ledger, registry, workflowCommand, workflowFail, workflowSquad, unknownSquad } = scope;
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
        { run: runClawCommand, ledger, registry, hostConfig: readHostConfig() },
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
      if (opts.score !== undefined && opts.score.trim() === "") {
        return workflowFail(opts, ["score must be a number from 0 to 100"]);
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

export function registerWorkflowRunCommands(scope: WorkflowCommandScope, readHostConfig: () => unknown): void {
  registerRunCommand(scope, readHostConfig);
  registerResumeCommand(scope, readHostConfig);
  registerGradeCommand(scope, readHostConfig);
  registerGradesCommand(scope);
  registerRateCommand(scope);
}
