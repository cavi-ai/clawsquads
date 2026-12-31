import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import fs from "node:fs/promises";
import path from "node:path";
import { listWorkflows } from "../../manifest/squad-manifest.js";
import { validateWorkflowProposal } from "../../workflow/workflow-proposals.js";
import {
  compareWorkflowEngines,
  DEFAULT_WORKFLOW_ENGINE_ID,
  defaultWorkflowEngineRegistry,
  importDeclarativeGraphToSquadWorkflow,
} from "../../workflow/adapters/index.js";
import type { WorkflowCommandScope } from "../helpers.js";

function registerEnginesCommand(scope: WorkflowCommandScope): void {
  const { api, writeJson, workflowCommand } = scope;
  workflowCommand
    .command("engines")
    .description("List registered workflow engine adapters and their capabilities")
    .option("--json", "Print JSON", false)
    .action((opts: { json?: boolean }) => {
      const engines = defaultWorkflowEngineRegistry.list();
      if (opts.json) {
        writeJson({ ok: true, engines });
        return;
      }
      for (const engine of engines) {
        const caps = [
          engine.capabilities.parallel ? "parallel" : "",
          engine.capabilities.approvalGates ? "approvals" : "",
          engine.capabilities.resume ? "resume" : "",
          engine.capabilities.exportFormat ? `export:${engine.capabilities.exportFormat}` : "",
        ].filter(Boolean).join(", ");
        api.logger.info(`${engine.id} (${engine.label}) — ${caps}`);
      }
    });
}

function registerExportCommand(scope: WorkflowCommandScope, readHostConfig: () => unknown): void {
  const { api, writeJson, workflowCommand, workflowFail, workflowSquad, unknownSquad } = scope;
  workflowCommand
    .command("export")
    .description("Export a squad workflow for a registered engine (langgraph, lobster, or swarm)")
    .requiredOption("--squad <id>", "Squad id in the squads home")
    .requiredOption("--workflow <id>", "Workflow id to export")
    .option("--engine <engine>", "Target engine adapter: langgraph, lobster, or swarm", "langgraph")
    .option("--format <format>", "Export format (for langgraph: json, python, or graph-v1)", "json")
    .option("--out <path>", "Write output to file instead of stdout")
    .option("--json", "Wrap export metadata as JSON", false)
    .action(async (opts: { squad?: string; workflow?: string; engine?: string; format?: string; out?: string; json?: boolean }) => {
      const squadId = (opts.squad as string).trim();
      const workflowId = (opts.workflow as string).trim();
      const engineId = (opts.engine ?? "langgraph").trim().toLowerCase();
      const manifest = workflowSquad(squadId);
      if (!manifest) return workflowFail(opts, [unknownSquad(squadId)]);
      const workflow = listWorkflows(manifest).find((wf) => wf.id === workflowId);
      if (!workflow) return workflowFail(opts, [`no workflow ${JSON.stringify(workflowId)} in squad ${squadId}`]);
      const adapter = defaultWorkflowEngineRegistry.get(engineId);
      if (!adapter || !adapter.exportSpec) {
        return workflowFail(opts, [`workflow engine ${JSON.stringify(engineId)} does not support export`]);
      }
      const exported = adapter.exportSpec(manifest, workflow, { format: opts.format, hostConfig: readHostConfig() });
      if (!exported.ok) return workflowFail(opts, exported.errors);
      if (opts.out?.trim()) {
        const target = path.resolve(opts.out.trim());
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, exported.spec.content, "utf8");
        if (opts.json) writeJson({ ok: true, out: target, ...exported.spec });
        else api.logger.info(`wrote ${target} (${exported.spec.engine}/${exported.spec.format})`);
        return;
      }
      if (opts.json) writeJson({ ok: true, ...exported.spec });
      else process.stdout.write(exported.spec.content);
    });
}

function registerCompareCommand(scope: WorkflowCommandScope, readHostConfig: () => unknown): void {
  const { api, writeJson, workflowCommand, workflowFail, workflowSquad, unknownSquad } = scope;
  workflowCommand
    .command("compare")
    .description("Validate and compare one workflow side by side across Lobster (default), LangGraph, and Workboard")
    .requiredOption("--squad <id>", "Squad id in the squads home")
    .requiredOption("--workflow <id>", "Workflow id to compare")
    .option("--json", "Print JSON", false)
    .action((opts: { squad?: string; workflow?: string; json?: boolean }) => {
      const squadId = (opts.squad as string).trim();
      const workflowId = (opts.workflow as string).trim();
      const manifest = workflowSquad(squadId);
      if (!manifest) return workflowFail(opts, [unknownSquad(squadId)]);
      const workflow = listWorkflows(manifest).find((wf) => wf.id === workflowId);
      if (!workflow) return workflowFail(opts, [`no workflow ${JSON.stringify(workflowId)} in squad ${squadId}`]);
      const report = compareWorkflowEngines(manifest, workflow, defaultWorkflowEngineRegistry, readHostConfig());
      if (opts.json) {
        writeJson({ ok: true, ...report });
        return;
      }
      api.logger.info(`workflow ${workflowId} (default: ${DEFAULT_WORKFLOW_ENGINE_ID}, configured: ${report.configuredEngine})`);
      for (const row of report.engines) {
        const mark = row.isDefault ? " [default]" : "";
        const status = row.valid ? `ok (${row.waves.length} wave(s), ${row.approvalSteps.length} gate(s))` : `invalid: ${row.errors.join("; ")}`;
        const artifact = row.exportFormat ? `, ${row.exportFormat} ${row.artifactBytes ?? 0}B` : "";
        const warn = row.warnings?.length ? ` — ${row.warnings.join("; ")}` : "";
        api.logger.info(`  ${row.id}${mark}: ${status}${artifact}${warn}`);
      }
    });
}

function registerImportGraphCommand(scope: WorkflowCommandScope, readHostConfig: () => unknown): void {
  const { api, writeJson, registry, workflowProposals, workflowCommand, workflowFail, workflowSquad, unknownSquad } = scope;
  workflowCommand
    .command("import-graph")
    .description("Import a declarative Graph v1 JSON file as a pending workflow proposal (writes no manifest)")
    .requiredOption("--squad <id>", "Squad id in the squads home")
    .requiredOption("--file <path>", "Path to declarative Graph v1 JSON file")
    .option("--runner <id>", "Default standing runner member id (defaults to coordinator)")
    .option("--project <id>", "Optional manifest project id to scope the workflow to")
    .option("--by <agent-id>", "Agent submitting the proposal")
    .option("--json", "Print JSON", false)
    .action(async (opts: { squad?: string; file?: string; runner?: string; project?: string; by?: string; json?: boolean }) => {
      const squadId = (opts.squad as string).trim();
      const manifest = workflowSquad(squadId);
      if (!manifest) return workflowFail(opts, [unknownSquad(squadId)]);
      let rawText: string;
      try {
        rawText = await fs.readFile(path.resolve((opts.file as string).trim()), "utf8");
      } catch (error) {
        return workflowFail(opts, [`could not read graph file: ${formatErrorMessage(error)}`]);
      }
      let rawGraph: unknown;
      try {
        rawGraph = JSON.parse(rawText);
      } catch (error) {
        return workflowFail(opts, [`graph file is not valid JSON: ${formatErrorMessage(error)}`]);
      }
      const imported = importDeclarativeGraphToSquadWorkflow(rawGraph, {
        defaultRunner: opts.runner?.trim() || manifest.coordinator.id,
        ...(opts.project?.trim() ? { project: opts.project.trim() } : {}),
      });
      if (!imported.ok) return workflowFail(opts, imported.errors);
      const checked = validateWorkflowProposal(manifest, imported.workflow, readHostConfig(), registry);
      if (!checked.ok) return workflowFail(opts, checked.errors);
      const stored = await workflowProposals.put(squadId, checked.workflow, opts.by?.trim() || undefined);
      if (!stored.ok) return workflowFail(opts, stored.errors);
      if (opts.json) {
        writeJson({ ok: true, squad: squadId, graphId: imported.graph.id, workflowId: checked.workflow.id, pending: true });
        return;
      }
      api.logger.info(`imported graph ${imported.graph.id} as pending workflow ${checked.workflow.id} for squad ${squadId}`);
    });
}

export function registerWorkflowEngineCommands(scope: WorkflowCommandScope, readHostConfig: () => unknown = () => scope.api.config): void {
  registerEnginesCommand(scope);
  registerExportCommand(scope, readHostConfig);
  registerCompareCommand(scope, readHostConfig);
  registerImportGraphCommand(scope, readHostConfig);
}
