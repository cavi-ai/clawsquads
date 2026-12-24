// Default workflow engine registry (`lobster` first/default, plus `langgraph`, `workboard` and `swarm`).
// External plugins and OSS consumers can register additional adapters via `registerWorkflowEngineAdapter`.
import type { SquadManifest, SquadWorkflow } from "../../manifest/squad-manifest.js";
import {
  createWorkflowEngineRegistry,
  DEFAULT_WORKFLOW_ENGINE_ID,
  type WorkflowEngineAdapter,
  type WorkflowEngineComparison,
  type WorkflowEngineComparisonRow,
  type WorkflowEngineDescriptor,
  type WorkflowEngineRegistry,
} from "../engine-adapter.js";
import { langGraphEngineAdapter } from "./langgraph-adapter.js";
import { lobsterEngineAdapter } from "./lobster-adapter.js";
import { swarmEngineAdapter } from "./swarm-adapter.js";
import { workboardEngineAdapter } from "./workboard-adapter.js";

export { DEFAULT_WORKFLOW_ENGINE_ID };
export {
  compileLangGraphSpec,
  langGraphEngineAdapter,
  renderLangGraphPython,
  type LangGraphEdgeSpec,
  type LangGraphNodeSpec,
  type LangGraphSpec,
} from "./langgraph-adapter.js";
export {
  compileDeclarativeGraphV1,
  declarativeGraphNodeSchema,
  declarativeGraphV1Schema,
  importDeclarativeGraphToSquadWorkflow,
  type DeclarativeGraphV1,
  type ImportDeclarativeGraphOptions,
} from "../declarative-graph.js";
export { lobsterEngineAdapter } from "./lobster-adapter.js";
export { swarmEngineAdapter } from "./swarm-adapter.js";
export { workboardEngineAdapter } from "./workboard-adapter.js";

export const defaultWorkflowEngineRegistry: WorkflowEngineRegistry = createWorkflowEngineRegistry([
  lobsterEngineAdapter,
  langGraphEngineAdapter,
  workboardEngineAdapter,
  swarmEngineAdapter,
]);

export function registerWorkflowEngineAdapter(adapter: WorkflowEngineAdapter): void {
  defaultWorkflowEngineRegistry.register(adapter);
}

export function listWorkflowEngines(): WorkflowEngineDescriptor[] {
  return defaultWorkflowEngineRegistry.list();
}

export function resolveWorkflowEngineId(
  manifest: Pick<SquadManifest, "workflowEngine">,
  workflow: Pick<SquadWorkflow, "engine">,
  explicit?: string,
): string {
  return (explicit?.trim() || workflow.engine?.trim() || manifest.workflowEngine?.trim() || DEFAULT_WORKFLOW_ENGINE_ID).toLowerCase();
}

/** Validates and compares one workflow across every registered engine (Lobster, LangGraph, Workboard, Swarm, custom). */
export function compareWorkflowEngines(
  manifest: SquadManifest,
  workflow: SquadWorkflow,
  registry: WorkflowEngineRegistry = defaultWorkflowEngineRegistry,
): WorkflowEngineComparison {
  const configuredEngine = resolveWorkflowEngineId(manifest, workflow);
  const rows: WorkflowEngineComparisonRow[] = registry.list().map((desc) => {
    const adapter = registry.get(desc.id)!;
    const check = adapter.validate(manifest, workflow);
    const exported = check.ok && adapter.exportSpec ? adapter.exportSpec(manifest, workflow) : undefined;
    return {
      id: desc.id,
      label: desc.label,
      isDefault: desc.id === configuredEngine,
      valid: check.ok,
      errors: check.ok ? [] : check.errors,
      waves: check.ok ? check.waves : [],
      approvalSteps: check.ok ? check.approvalSteps : [],
      runnableSteps: check.ok ? check.runnableSteps : [],
      capabilities: { ...desc.capabilities },
      ...(exported?.ok ? { exportFormat: exported.spec.format, artifactBytes: Buffer.byteLength(exported.spec.content, "utf8") } : {}),
    };
  });
  return {
    workflowId: workflow.id,
    defaultEngine: DEFAULT_WORKFLOW_ENGINE_ID,
    configuredEngine,
    engines: rows,
  };
}
