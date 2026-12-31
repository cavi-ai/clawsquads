import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import fs from "node:fs/promises";
import path from "node:path";
import { listWorkflows } from "../../manifest/squad-manifest.js";
import { shouldBypassWorkboardForWorkflow } from "../../workboard/dispatch-confinement.js";
import { validateSquadPipeline } from "../../workflow/lobster/lobster-pipeline.js";
import { loadLobsterRuntime } from "../../workflow/lobster/lobster-runner.js";
import { removeSquadWorkflow } from "../../workflow/workflow-apply.js";
import { boardPortFor } from "../../workboard/adapters/index.js";
import { validateWorkflowProposal, viewPendingProposals } from "../../workflow/workflow-proposals.js";
import { refuseCommand, unknownSquadText } from "../cli-output.js";
import { registerWorkflowEngineCommands } from "./cmd-workflow-engines.js";
import { registerWorkflowRunCommands } from "./cmd-workflow-runs.js";
import { registerWorkflowScheduleCommands } from "./cmd-workflow-schedule.js";
import { readProcessStdin, type CliCommand, type CliContext, type WorkflowCommandScope, type WorkflowProposeOptions } from "../helpers.js";

function extractPipelineCommands(yaml: string): string[] {
  const lines = yaml.split("\n");
  const cmds: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = /^(\s*)pipeline:\s*>\s*$/.exec(lines[i]!);
    if (!match) continue;
    const baseIndent = match[1]!.length;
    const parts: string[] = [];
    for (let j = i + 1; j < lines.length; j += 1) {
      const next = lines[j]!;
      if (!next.trim()) continue;
      const indent = /^(\s*)/.exec(next)![1]!.length;
      if (indent <= baseIndent) break;
      parts.push(next.trim());
    }
    if (parts.length > 0) cmds.push(parts.join(" "));
  }
  return cmds;
}

function registerListCommand(scope: WorkflowCommandScope): void {
  const { api, writeJson, workflowCommand, workflowFail, workflowSquad, unknownSquad } = scope;
  workflowCommand
    .command("list")
    .description("List a squad's saved workflows")
    .requiredOption("--squad <id>", "Squad id in the squads home")
    .option("--json", "Print JSON", false)
    .action((opts: { squad?: string; json?: boolean }) => {
      const squadId = (opts.squad as string).trim();
      const manifest = workflowSquad(squadId);
      if (!manifest) return workflowFail(opts, [unknownSquad(squadId)]);
      const workflows = listWorkflows(manifest).map((wf) => ({
        id: wf.id,
        ...(wf.name ? { name: wf.name } : {}),
        steps: wf.steps.length,
        approvals: wf.steps.filter((step) => step.approval).length,
        lanes: wf.steps.filter((step) => step.ephemeral && step.ephemeralMode !== "context").length,
      }));
      if (opts.json) {
        writeJson({ ok: true, squad: squadId, workflows });
        return;
      }
      if (!workflows.length) api.logger.info(`squad ${squadId} has no workflows`);
      for (const wf of workflows) {
        api.logger.info(`${wf.id}${wf.name ? ` (${wf.name})` : ""}: ${wf.steps} step(s), ${wf.lanes} lane step(s), ${wf.approvals} approval(s)`);
      }
    });
}

function registerRemoveCommand(scope: WorkflowCommandScope, readHostConfig: () => unknown): void {
  const { api, writeJson, registry, workflowCommand, workflowFail, workflowSquad, unknownSquad } = scope;
  workflowCommand
    .command("remove")
    .description("Delete a saved workflow from a squad; the squad's history keeps the version before it")
    .requiredOption("--squad <id>", "Squad id in the squads home")
    .requiredOption("--workflow <id>", "Workflow id to delete")
    .option("--yes", "Confirm the delete", false)
    .option("--json", "Print JSON", false)
    .action(async (opts: { squad?: string; workflow?: string; yes?: boolean; json?: boolean }) => {
      const squadId = (opts.squad as string).trim();
      const workflowId = (opts.workflow as string).trim();
      if (!workflowSquad(squadId)) return workflowFail(opts, [unknownSquad(squadId)]);
      if (!opts.yes) return workflowFail(opts, [`workflow remove deletes ${workflowId} from squad ${squadId}; pass --yes to confirm`]);
      const removed = await removeSquadWorkflow({
        registry,
        run: scope.runClawCommand,
        workboardFor: (manifest) => boardPortFor(manifest, { run: scope.runClawCommand, hostConfig: readHostConfig(), readOnly: true }),
      }, squadId, workflowId);
      if (!removed.ok) return workflowFail(opts, removed.errors);
      if (opts.json) {
        writeJson({ ok: true, squad: squadId, workflowId, removed: true, remaining: removed.remaining });
      } else {
        api.logger.info(`removed workflow ${workflowId} from squad ${squadId}; ${removed.remaining.length} left${removed.remaining.length ? `: ${removed.remaining.join(", ")}` : ""}`);
      }
    });
}

function registerProposeCommand(scope: WorkflowCommandScope, readHostConfig: () => unknown): void {
  const { api, deps, registry, writeJson, workflowProposals, workflowCommand, workflowFail, workflowSquad, unknownSquad } = scope;
  workflowCommand
    .command("propose")
    .description("Submit a workflow (JSON) for the operator to approve in the tab; reads --file or stdin, writes no manifest")
    .requiredOption("--squad <id>", "Squad id in the squads home")
    .option("--file <path>", "Workflow JSON file (default: JSON on stdin)")
    .option("--by <agent-id>", "The agent submitting the proposal")
    .option("--json", "Print JSON", false)
    .action(async (opts: WorkflowProposeOptions) => {
      const squadId = (opts.squad as string).trim();
      const manifest = workflowSquad(squadId);
      if (!manifest) return workflowFail(opts, [unknownSquad(squadId)]);
      let text: string;
      try {
        text = opts.file?.trim() ? await fs.readFile(path.resolve(opts.file.trim()), "utf8") : await (deps.readStdin ?? readProcessStdin)();
      } catch (error) {
        return workflowFail(opts, [`could not read the proposal: ${formatErrorMessage(error)}`]);
      }
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch (error) {
        return workflowFail(opts, [`the proposal is not valid JSON: ${formatErrorMessage(error)}`]);
      }
      const checked = validateWorkflowProposal(manifest, raw, readHostConfig(), registry);
      if (!checked.ok) return workflowFail(opts, checked.errors);
      const stored = await workflowProposals.put(squadId, checked.workflow, opts.by?.trim() || undefined);
      if (!stored.ok) return workflowFail(opts, stored.errors);
      if (opts.json) {
        writeJson({ ok: true, squad: squadId, workflowId: checked.workflow.id, pending: true });
      } else {
        api.logger.info(`workflow ${checked.workflow.id} is pending for squad ${squadId}: the operator approves it in the ClawSquads tab`);
      }
    });
}

function registerPendingCommand(scope: WorkflowCommandScope, readHostConfig: () => unknown): void {
  const { api, registry, writeJson, workflowProposals, workflowCommand, workflowFail, workflowSquad, unknownSquad } = scope;
  workflowCommand
    .command("pending")
    .description("List the workflow proposals waiting for the operator's approval")
    .requiredOption("--squad <id>", "Squad id in the squads home")
    .option("--json", "Print JSON", false)
    .action(async (opts: { squad?: string; json?: boolean }) => {
      const squadId = (opts.squad as string).trim();
      const manifest = workflowSquad(squadId);
      if (!manifest) return workflowFail(opts, [unknownSquad(squadId)]);
      const pending = viewPendingProposals(manifest, await workflowProposals.list(squadId), readHostConfig(), registry).map((entry) => ({
        workflowId: entry.workflow.id,
        ...(entry.workflow.name ? { name: entry.workflow.name } : {}),
        steps: entry.workflow.steps.length,
        ...(entry.submittedBy ? { submittedBy: entry.submittedBy } : {}),
        submittedAt: entry.submittedAt,
        errors: entry.errors,
      }));
      if (opts.json) {
        writeJson({ ok: true, squad: squadId, pending });
        return;
      }
      if (!pending.length) {
        api.logger.info(`squad ${squadId}: no pending workflow proposals`);
        return;
      }
      for (const entry of pending) {
        api.logger.info(
          `${entry.workflowId}: ${entry.steps} steps, submitted ${entry.submittedAt}${entry.submittedBy ? ` by ${entry.submittedBy}` : ""}${
            entry.errors.length ? ` — cannot be approved: ${entry.errors.join("; ")}` : ""
          }`,
        );
      }
    });
}

function registerWithdrawCommand(scope: WorkflowCommandScope): void {
  const { api, writeJson, workflowProposals, workflowCommand, workflowFail, workflowSquad, unknownSquad } = scope;
  workflowCommand
    .command("withdraw")
    .description("Remove one pending workflow proposal")
    .requiredOption("--squad <id>", "Squad id in the squads home")
    .requiredOption("--workflow <id>", "Workflow id of the pending proposal")
    .option("--json", "Print JSON", false)
    .action(async (opts: { squad?: string; workflow?: string; json?: boolean }) => {
      const squadId = (opts.squad as string).trim();
      const workflowId = (opts.workflow as string).trim();
      if (!workflowSquad(squadId)) return workflowFail(opts, [unknownSquad(squadId)]);
      if (!(await workflowProposals.remove(squadId, workflowId))) {
        return workflowFail(opts, [`no pending workflow proposal ${JSON.stringify(workflowId)} in squad ${squadId}`]);
      }
      if (opts.json) {
        writeJson({ ok: true, squad: squadId, workflowId, withdrawn: true });
      } else {
        api.logger.info(`withdrew pending workflow ${workflowId} from squad ${squadId}`);
      }
    });
}

function registerValidateCommand(scope: WorkflowCommandScope, readHostConfig: () => unknown): void {
  const { api, writeJson, workflowCommand, workflowFail, workflowSquad, unknownSquad } = scope;
  workflowCommand
    .command("validate")
    .description("Validate one or all workflows in a squad compile to runnable .lobster pipeline YAML")
    .requiredOption("--squad <id>", "Squad id in the squads home")
    .option("--workflow <id>", "Validate only this workflow id")
    .option("--json", "Print JSON", false)
    .action(async (opts: { squad?: string; workflow?: string; json?: boolean }) => {
      const squadId = (opts.squad as string).trim();
      const manifest = workflowSquad(squadId);
      if (!manifest) return workflowFail(opts, [unknownSquad(squadId)]);
      const declared = listWorkflows(manifest);
      const filterId = opts.workflow?.trim();
      const targets = filterId ? declared.filter((wf) => wf.id === filterId) : declared;
      if (filterId && targets.length === 0) {
        return workflowFail(opts, [`no workflow ${JSON.stringify(filterId)} in squad ${squadId}`]);
      }
      let lobsterParse: ((input: string) => unknown) | undefined;
      try {
        const runtime = await loadLobsterRuntime();
        if (typeof runtime.parsePipeline === "function") lobsterParse = runtime.parsePipeline;
      } catch {
        // No Lobster runtime on this host: the pipeline is checked without its parser.
        lobsterParse = undefined;
      }
      const results = targets.map((wf) => {
        const { bypass: direct } = shouldBypassWorkboardForWorkflow(manifest, wf, readHostConfig());
        const checked = validateSquadPipeline(manifest, wf, { direct });
        if (!checked.ok) return { workflowId: wf.id, ok: false as const, errors: checked.errors };
        if (lobsterParse) {
          const parseErrors: string[] = [];
          for (const cmd of extractPipelineCommands(checked.yaml)) {
            try {
              lobsterParse(cmd);
            } catch (error) {
              parseErrors.push(`pipeline parse failed: ${formatErrorMessage(error)}`);
            }
          }
          if (parseErrors.length > 0) return { workflowId: wf.id, ok: false as const, errors: parseErrors };
        }
        return {
          workflowId: wf.id,
          ok: true as const,
          waves: checked.waves,
          approvalSteps: checked.approvalSteps,
          runnableSteps: checked.runnableSteps,
        };
      });
      const allOk = results.every((r) => r.ok);
      if (opts.json) {
        writeJson({ ok: allOk, squad: squadId, lobsterParserChecked: Boolean(lobsterParse), workflows: results });
      } else {
        for (const r of results) {
          if (r.ok) {
            api.logger.info(`ok: ${r.workflowId} (${r.runnableSteps.length} step(s), ${r.waves.length} wave(s), ${r.approvalSteps.length} approval gate(s))`);
          } else {
            api.logger.error(`invalid: ${r.workflowId}: ${r.errors.join("; ")}`);
          }
        }
      }
      if (!allOk) process.exitCode = 1;
    });
}

export function registerWorkflowCommands(command: CliCommand, ctx: CliContext): void {
  const { api, deps, writeJson, registry, workflowProposals, runClawCommand, ledger, readHostConfig } = ctx;
  // Agents PROPOSE workflows here; the operator approves them in the ClawSquads tab. Only `remove`,
  // the operator's own delete, writes squad.json (control-ui/panel-actions.ts's header: never a direct manifest write from an agent).
  const workflowCommand = command
    .command("workflow")
    .description("List, remove, propose, validate, export, run, resume, grade, and schedule squad workflows: list, remove, propose, pending, withdraw, validate, engines, compare, export, import-graph, run, resume, grade, grades, rate, schedule, unschedule");

  const workflowFail = (opts: { json?: boolean }, errors: string[]): void => refuseCommand(ctx, opts, errors);
  const workflowSquad = (squadId: string) => registry.get(squadId)?.manifest ?? null;
  const unknownSquad = (squadId: string) => unknownSquadText(registry, squadId);

  const scope: WorkflowCommandScope = { api, deps, writeJson, registry, workflowProposals, runClawCommand, ledger, workflowCommand, workflowFail, workflowSquad, unknownSquad };
  registerListCommand(scope);
  registerRemoveCommand(scope, readHostConfig);
  registerProposeCommand(scope, readHostConfig);
  registerPendingCommand(scope, readHostConfig);
  registerWithdrawCommand(scope);
  registerValidateCommand(scope, readHostConfig);
  registerWorkflowRunCommands(scope, readHostConfig);
  registerWorkflowEngineCommands(scope, readHostConfig);
  registerWorkflowScheduleCommands(workflowCommand, ctx, {
    fail: workflowFail,
    squad: (id) => {
      registry.invalidate();
      return workflowSquad(id);
    },
    unknownSquad,
  });
}
