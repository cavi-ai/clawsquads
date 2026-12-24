// Default workflow engine registry (`lobster` first/default, plus `direct`, `langgraph`, `workboard` and `swarm`).
// External plugins and OSS consumers can register additional adapters via `registerWorkflowEngineAdapter`.
import type { SquadManifest, SquadWorkflow } from "../../manifest/squad-manifest.js";
import {
  createWorkflowEngineRegistry,
  DEFAULT_WORKFLOW_ENGINE_ID,
  type WorkflowEngineAdapter,
  type WorkflowEngineComparison,
  type WorkflowEngineComparisonRow,
  type WorkflowEngineCompatibility,
  type WorkflowEngineDescriptor,
  type WorkflowEngineRegistry,
} from "../engine-adapter.js";
import { directEngineAdapter } from "./direct-adapter.js";
import { langGraphEngineAdapter } from "./langgraph-adapter.js";
import { lobsterEngineAdapter } from "./lobster-adapter.js";
import { swarmEngineAdapter } from "./swarm-adapter.js";
import { workboardEngineAdapter } from "./workboard-adapter.js";

export { DEFAULT_WORKFLOW_ENGINE_ID };
export { directEngineAdapter } from "./direct-adapter.js";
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
  directEngineAdapter,
  langGraphEngineAdapter,
  workboardEngineAdapter,
  swarmEngineAdapter,
]);

/** Built-in adapters that enforce squad local-only routing themselves. */
export const BUILTIN_VERIFIED_ENGINES: ReadonlySet<WorkflowEngineAdapter> = new Set([
  lobsterEngineAdapter,
  directEngineAdapter,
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

export type ResolvedWorkflowEngine =
  | {
      ok: true;
      configuredEngine: string;
      effectiveEngine: string;
      adapter: WorkflowEngineAdapter;
      fallbackApplied: boolean;
      compatibility: WorkflowEngineCompatibility;
      bypassesWorkboard: boolean;
    }
  | { ok: false; errors: string[] };

/**
 * Resolves the concrete `WorkflowEngineAdapter` for a workflow, consulting `adapter.compatibility`
 * to automatically fall back only when no engine was explicitly pinned.
 */
export function resolveWorkflowEngine(
  manifest: SquadManifest,
  workflow: SquadWorkflow,
  hostConfig: unknown,
  options?: {
    registry?: WorkflowEngineRegistry;
    explicitEngine?: string;
    defaultEngine?: string;
  },
): ResolvedWorkflowEngine {
  const registry = options?.registry ?? defaultWorkflowEngineRegistry;
  const pinned = options?.explicitEngine?.trim() || workflow.engine?.trim() || manifest.workflowEngine?.trim();
  const configuredEngine = (pinned || options?.defaultEngine || DEFAULT_WORKFLOW_ENGINE_ID).toLowerCase();
  const requested = registry.get(configuredEngine);
  if (!requested) {
    const known = registry.list().map((entry) => entry.id).join(", ");
    return { ok: false, errors: [`unknown workflow engine ${JSON.stringify(configuredEngine)} (known: ${known || "none"})`] };
  }
  const compatibility = requested.compatibility?.(manifest, workflow, hostConfig) ?? { compatible: true };
  if (!pinned && !compatibility.compatible && compatibility.fallbackEngine) {
    const fallback = registry.get(compatibility.fallbackEngine);
    if (fallback) {
      return {
        ok: true,
        configuredEngine,
        effectiveEngine: fallback.id,
        adapter: fallback,
        fallbackApplied: true,
        compatibility,
        bypassesWorkboard: fallback.id !== "workboard",
      };
    }
  }
  return {
    ok: true,
    configuredEngine,
    effectiveEngine: requested.id,
    adapter: requested,
    fallbackApplied: false,
    compatibility,
    bypassesWorkboard: requested.id !== "workboard",
  };
}

/** Validates and compares one workflow across every registered engine (Lobster, Direct, LangGraph, Workboard, Swarm, custom). */
export function compareWorkflowEngines(
  manifest: SquadManifest,
  workflow: SquadWorkflow,
  registry: WorkflowEngineRegistry = defaultWorkflowEngineRegistry,
  hostConfig?: unknown,
): WorkflowEngineComparison {
  const configuredEngine = resolveWorkflowEngineId(manifest, workflow);
  const rows: WorkflowEngineComparisonRow[] = registry.list().map((desc) => {
    const adapter = registry.get(desc.id)!;
    const check = adapter.validate(manifest, workflow);
    const compat = adapter.compatibility?.(manifest, workflow, hostConfig) ?? { compatible: true };
    const exported = check.ok && adapter.exportSpec ? adapter.exportSpec(manifest, workflow) : undefined;
    const warnings = [
      ...(check.ok && check.warnings ? check.warnings : []),
      ...(compat.warnings ?? []),
    ];
    return {
      id: desc.id,
      label: desc.label,
      isDefault: desc.id === configuredEngine,
      compatible: compat.compatible,
      valid: check.ok,
      errors: check.ok ? [] : check.errors,
      waves: check.ok ? check.waves : [],
      approvalSteps: check.ok ? check.approvalSteps : [],
      runnableSteps: check.ok ? check.runnableSteps : [],
      capabilities: { ...desc.capabilities },
      ...(warnings.length ? { warnings } : {}),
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
