// Pluggable workflow engine adapter interface and registry so squad workflows are not hard-coded
// to a single execution runtime (OpenClaw Workboard, Lobster, LangGraph, or third-party engines).
import type { SquadManifest, SquadWorkflow } from "../manifest/squad-manifest.js";
import type { PanelActionDeps } from "../actions/types.js";
import type { WorkboardPort } from "../host/host-port.js";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "../runners/gateway-rpc.js";
import type { SquadRegistry } from "../squad/squad-registry.js";

export const DEFAULT_WORKFLOW_ENGINE_ID = "lobster";

export type WorkflowEngineCompatibility = {
  compatible: boolean;
  reason?: string;
  warnings?: string[];
  fallbackEngine?: string;
};

export type WorkflowEngineCapabilities = {
  parallel: boolean;
  approvalGates: boolean;
  resume: boolean;
  exportFormat?: string;
};

export type WorkflowEngineExport = {
  engine: string;
  format: string;
  filename: string;
  content: string;
  waves: string[][];
  approvalSteps: string[];
  runnableSteps: string[];
};

export type WorkflowEngineValidation =
  | {
      ok: true;
      waves: string[][];
      approvalSteps: string[];
      runnableSteps: string[];
      warnings?: string[];
    }
  | {
      ok: false;
      errors: string[];
    };

export type WorkflowEngineRunContext = {
  manifest: SquadManifest;
  manifestPath?: string;
  squadRegistry?: Pick<SquadRegistry, "byMember">;
  workflow: SquadWorkflow;
  args?: Record<string, unknown>;
  panelDeps?: PanelActionDeps;
  run?: ClawCommandRunner;
  callGateway?: GatewayRpcCaller;
  board?: WorkboardPort;
  stateDir?: string;
  hostConfig?: unknown;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof globalThis.fetch;
  signal?: AbortSignal;
};

export type WorkflowEngineResumeContext = {
  manifest: SquadManifest;
  manifestPath?: string;
  squadRegistry?: Pick<SquadRegistry, "byMember">;
  workflow: SquadWorkflow;
  token?: string;
  approvalId?: string;
  threadId?: string;
  stepId?: string;
  approved: boolean;
  args?: Record<string, unknown>;
  panelDeps?: PanelActionDeps;
  run?: ClawCommandRunner;
  callGateway?: GatewayRpcCaller;
  board?: WorkboardPort;
  stateDir?: string;
  hostConfig?: unknown;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof globalThis.fetch;
  signal?: AbortSignal;
};

export type WorkflowEngineRunResult =
  | {
      ok: true;
      engine: string;
      status: "ok" | "needs_approval" | "needs_input" | "cancelled" | "exported";
      [key: string]: unknown;
    }
  | {
      ok: false;
      engine: string;
      errors: string[];
      discardConfirmationRequired?: true;
    };

export type WorkflowEngineDescriptor = {
  id: string;
  label: string;
  description: string;
  capabilities: WorkflowEngineCapabilities;
};

export type WorkflowEngineComparisonRow = {
  id: string;
  label: string;
  isDefault: boolean;
  compatible?: boolean;
  valid: boolean;
  errors: string[];
  waves: string[][];
  approvalSteps: string[];
  runnableSteps: string[];
  capabilities: WorkflowEngineCapabilities;
  warnings?: string[];
  exportFormat?: string;
  artifactBytes?: number;
};

export type WorkflowEngineComparison = {
  workflowId: string;
  defaultEngine: string;
  configuredEngine: string;
  engines: WorkflowEngineComparisonRow[];
};

export interface WorkflowEngineAdapter {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly capabilities: WorkflowEngineCapabilities;
  validate(manifest: SquadManifest, workflow: SquadWorkflow): WorkflowEngineValidation;
  compatibility?(manifest: SquadManifest, workflow: SquadWorkflow, hostConfig: unknown): WorkflowEngineCompatibility;
  exportSpec?(
    manifest: SquadManifest,
    workflow: SquadWorkflow,
    options?: { format?: string; hostConfig?: unknown },
  ): { ok: true; spec: WorkflowEngineExport } | { ok: false; errors: string[] };
  run(ctx: WorkflowEngineRunContext): Promise<WorkflowEngineRunResult>;
  resume?(ctx: WorkflowEngineResumeContext): Promise<WorkflowEngineRunResult>;
}

const ENGINE_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

export type WorkflowEngineRegistry = {
  register(adapter: WorkflowEngineAdapter): void;
  get(id: string): WorkflowEngineAdapter | undefined;
  has(id: string): boolean;
  list(): WorkflowEngineDescriptor[];
};

export function createWorkflowEngineRegistry(
  initial: readonly WorkflowEngineAdapter[] = [],
): WorkflowEngineRegistry {
  const adapters = new Map<string, WorkflowEngineAdapter>();

  const register = (adapter: WorkflowEngineAdapter): void => {
    const id = adapter.id.trim().toLowerCase();
    if (!ENGINE_ID_RE.test(id)) {
      throw new Error(`Invalid workflow engine adapter id: ${JSON.stringify(adapter.id)}`);
    }
    adapters.set(id, adapter);
  };

  for (const adapter of initial) {
    register(adapter);
  }

  return {
    register,
    get(id: string): WorkflowEngineAdapter | undefined {
      return adapters.get(id.trim().toLowerCase());
    },
    has(id: string): boolean {
      return adapters.has(id.trim().toLowerCase());
    },
    list(): WorkflowEngineDescriptor[] {
      return [...adapters.values()].map((adapter) => ({
        id: adapter.id,
        label: adapter.label,
        description: adapter.description,
        capabilities: { ...adapter.capabilities },
      }));
    },
  };
}
