// Built-in WorkflowEngineAdapter for LangGraph: compiles squad workflows to a canonical StateGraph
// JSON spec + runnable Python StateGraph source, and dispatches/resumes runs against a LangGraph
// Server HTTP API with explicit approval interrupts and `Command(resume=...)`.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { createHash } from "node:crypto";
import { deletedWorkflowRunnerReason } from "../../host/host-sandbox.js";
import { squadWorkflowSessionKey } from "../../host/session-key.js";
import { listProjects, type SquadManifest, type SquadWorkflow, type SquadWorkflowStep } from "../../manifest/squad-manifest.js";
import { computeWaves, formatStepCardNotes } from "../../squad/squad-workflow.js";
import { compileDeclarativeGraphV1 } from "../declarative-graph.js";
import type {
  WorkflowEngineAdapter,
  WorkflowEngineCompatibility,
  WorkflowEngineExport,
  WorkflowEngineResumeContext,
  WorkflowEngineRunContext,
  WorkflowEngineRunResult,
  WorkflowEngineValidation,
} from "../engine-adapter.js";
import { asRecord, fail, type Failure } from "../../values.js";
import { withWorkflowRunLock } from "../workflow-run.js";
import { workflowStartConflict } from "../workflow-revision.js";
import { langGraphCheckpointPath, langGraphRevision, loadLangGraphCheckpoint, saveLangGraphCheckpoint } from "./langgraph-checkpoints.js";

export type LangGraphNodeSpec = {
  id: string;
  title: string;
  runner: string;
  kind: "standing" | "ephemeral";
  ephemeral?: string;
  ephemeralMode?: SquadWorkflowStep["ephemeralMode"];
  priority?: SquadWorkflowStep["priority"];
  notes?: string;
  check?: string;
  approval?: { prompt: string };
  openclawTool?: {
    tool: "squad_assign";
    action: "assign";
    sessionKey: string;
    args: Record<string, unknown>;
  };
};

export type LangGraphEdgeSpec = {
  from: string;
  to: string;
};

export type LangGraphSpec = {
  schemaVersion: "clawsquads.langgraph.v1";
  graphId: string;
  squadId: string;
  name: string;
  goal?: string;
  project?: { id: string; name?: string; path: string };
  stateSchema: {
    squad_id: "string";
    workflow_id: "string";
    inputs: "object";
    step_outputs: "object";
    approvals: "object";
    errors: "string[]";
  };
  nodes: LangGraphNodeSpec[];
  edges: LangGraphEdgeSpec[];
  waves: string[][];
  interruptBefore: string[];
  assistantConfig: {
    configurable: {
      squad_id: string;
      workflow_id: string;
      session_key: string;
    };
  };
};

function sanitizeEndpointUrl(raw: unknown): { ok: true; url?: string } | Failure {
  if (raw === undefined || raw === null || raw === "") return { ok: true };
  if (typeof raw !== "string") return fail("LangGraph endpointUrl must be a string");
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return fail("Invalid LANGGRAPH_API_URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return fail("LANGGRAPH_API_URL must use http or https");
  }
  if (parsed.username || parsed.password) {
    return fail("LangGraph endpoint URL must not include embedded credentials");
  }
  if (parsed.search || parsed.hash) return fail("LANGGRAPH_API_URL must not include a query or fragment");
  return { ok: true, url: parsed.toString().replace(/\/+$/, "") };
}

function validateLangGraph(manifest: SquadManifest, workflow: SquadWorkflow): WorkflowEngineValidation {
  const errors: string[] = [];
  if (workflow.project && !listProjects(manifest).some((entry) => entry.id === workflow.project)) {
    errors.push(`workflow ${JSON.stringify(workflow.id)} names unknown project ${JSON.stringify(workflow.project)}`);
  }
  if (workflow.steps.length === 0) {
    errors.push(`workflow ${JSON.stringify(workflow.id)} has no steps`);
  }
  let waves: string[][];
  try {
    waves = computeWaves(workflow.steps);
  } catch (error) {
    return { ok: false, errors: [formatErrorMessage(error)] };
  }
  if (errors.length) return { ok: false, errors };

  const stepById = new Map(workflow.steps.map((step) => [step.id, step]));
  const runnableSteps = waves.flat();
  const approvalSteps = runnableSteps.filter((id) => Boolean(stepById.get(id)?.approval));
  return { ok: true, waves, approvalSteps, runnableSteps };
}

/** Compiles a squad workflow DAG into a canonical LangGraph StateGraph JSON specification. */
export function compileLangGraphSpec(
  manifest: SquadManifest,
  workflow: SquadWorkflow,
): { ok: true; spec: LangGraphSpec } | { ok: false; errors: string[] } {
  const valid = validateLangGraph(manifest, workflow);
  if (!valid.ok) return valid;

  const project = workflow.project ? listProjects(manifest).find((entry) => entry.id === workflow.project) : undefined;
  const ephemeralIds = new Set(manifest.ephemerals.map((entry) => entry.id));
  const sessionKey = squadWorkflowSessionKey(manifest.coordinator.id, manifest.id, workflow.id);

  const hasOutgoing = new Set<string>();
  const edges: LangGraphEdgeSpec[] = [];
  for (const step of workflow.steps) {
    const needs = step.needs ?? [];
    if (needs.length === 0) {
      edges.push({ from: "__start__", to: step.id });
    } else {
      for (const need of needs) {
        edges.push({ from: need, to: step.id });
        hasOutgoing.add(need);
      }
    }
  }
  for (const step of workflow.steps) {
    if (!hasOutgoing.has(step.id)) {
      edges.push({ from: step.id, to: "__end__" });
    }
  }

  const nodes: LangGraphNodeSpec[] = valid.waves.flat().map((stepId) => {
    const step = workflow.steps.find((entry) => entry.id === stepId)!;
    const cardNotes = formatStepCardNotes(step, manifest);
    return {
      id: step.id,
      title: step.title,
      runner: step.runner,
      kind: ephemeralIds.has(step.runner) ? "ephemeral" : "standing",
      ...(step.ephemeral ? { ephemeral: step.ephemeral } : {}),
      ...(step.ephemeralMode ? { ephemeralMode: step.ephemeralMode } : {}),
      ...(step.priority ? { priority: step.priority } : {}),
      ...(step.notes ? { notes: step.notes } : {}),
      ...(step.check ? { check: step.check } : {}),
      ...(step.approval ? { approval: { prompt: step.approval.prompt } } : {}),
      ...(!ephemeralIds.has(step.runner) ? { openclawTool: {
        tool: "squad_assign",
        action: "assign",
        sessionKey,
        args: {
          member: step.runner,
          task: step.title,
          workflow: workflow.id,
          step: step.id,
          ...(cardNotes ? { notes: cardNotes } : {}),
          ...(step.priority ? { priority: step.priority } : {}),
          ...(project ? { workspace: { kind: "dir", path: project.path } } : {}),
        },
      } } : {}),
    };
  });

  const spec: LangGraphSpec = {
    schemaVersion: "clawsquads.langgraph.v1",
    graphId: `${manifest.id}:${workflow.id}`,
    squadId: manifest.id,
    name: workflow.name ?? workflow.id,
    ...(workflow.goal ? { goal: workflow.goal } : {}),
    ...(project ? { project: { id: project.id, ...(project.name ? { name: project.name } : {}), path: project.path } } : {}),
    stateSchema: {
      squad_id: "string",
      workflow_id: "string",
      inputs: "object",
      step_outputs: "object",
      approvals: "object",
      errors: "string[]",
    },
    nodes,
    edges,
    waves: valid.waves,
    interruptBefore: valid.approvalSteps,
    assistantConfig: {
      configurable: {
        squad_id: manifest.id,
        workflow_id: workflow.id,
        session_key: sessionKey,
      },
    },
  };

  return { ok: true, spec };
}

function pyStr(value: string): string {
  return JSON.stringify(value);
}

/** Renders a runnable Python `langgraph.graph.StateGraph` module for a compiled squad workflow. */
export function renderLangGraphPython(
  manifest: SquadManifest,
  workflow: SquadWorkflow,
): { ok: true; python: string; spec: LangGraphSpec } | { ok: false; errors: string[] } {
  const compiled = compileLangGraphSpec(manifest, workflow);
  if (!compiled.ok) return compiled;
  const { spec } = compiled;

  const lines: string[] = [
    `"""Generated by ClawSquads from squad ${spec.squadId} workflow ${workflow.id}.`,
    "Compatible with LangGraph StateGraph + MemorySaver checkpointer.",
    '"""',
    "from __future__ import annotations",
    "",
    "import json",
    "import os",
    "from typing import Annotated, Any, Callable, TypedDict",
    "from langgraph.checkpoint.memory import MemorySaver",
    "from langgraph.graph import END, START, StateGraph",
    "from langgraph.types import interrupt",
    "",
    "SPEC: dict[str, Any] = json.loads(" + pyStr(JSON.stringify(spec)) + ")",
    "",
    "",
    "def _merge_outputs(left: dict, right: dict) -> dict:",
    "    return {**left, **right}",
    "",
    "",
    "class SquadWorkflowState(TypedDict, total=False):",
    "    squad_id: str",
    "    workflow_id: str",
    "    inputs: dict[str, Any]",
    "    step_outputs: Annotated[dict[str, Any], _merge_outputs]",
    "    approvals: dict[str, Any]",
    "    errors: list[str]",
    "",
    "",
    "def _make_step_node(node: dict[str, Any], parents: list[str], execute_step: Callable[[dict[str, Any], SquadWorkflowState], Any]):",
    "    def _run(state: SquadWorkflowState) -> dict[str, Any]:",
    '        step_id = node["id"]',
    '        outputs = state.get("step_outputs") or {}',
    '        if any(outputs[parent]["status"] != "completed" for parent in parents):',
    '            return {"step_outputs": {step_id: {"status": "skipped"}}}',
    '        if "approval" in node:',
    '            decision = interrupt({"stepId": step_id, "prompt": node["approval"]["prompt"]})',
    '            if not isinstance(decision, dict) or decision.get("stepId") != step_id or decision.get("approved") is not True:',
    '                return {"step_outputs": {step_id: {"status": "declined"}}}',
    '        return {"step_outputs": {step_id: {"status": "completed", "output": execute_step(node, state)}}}',
    "",
    '    _run.__name__ = f"step_{node[\'id\'].replace(\'-\', \'_\')}"',
    "    return _run",
    "",
    "",
    "def build_graph(execute_step: Callable[[dict[str, Any], SquadWorkflowState], Any]):",
    '    """Build the graph with an executor that returns only after the standing or ephemeral step completes."""',
    "    graph = StateGraph(SquadWorkflowState)",
    '    for node in SPEC["nodes"]:',
    '        step_id = node["id"]',
    '        parents = [edge["from"] for edge in SPEC["edges"] if edge["to"] == step_id and edge["from"] != "__start__"]',
    '        graph.add_node(step_id, _make_step_node(node, parents, execute_step))',
    "        graph.add_edge(parents if parents else START, step_id)",
    '    for edge in SPEC["edges"]:',
    '        if edge["to"] == "__end__":',
    '            graph.add_edge(edge["from"], END)',
    "    checkpointer = MemorySaver()",
    "    return graph.compile(checkpointer=checkpointer)",
    "",
    "",
    "def default_openclaw_url() -> str:",
    '    return os.environ.get("OPENCLAW_URL", "http://127.0.0.1:18789")',
    "",
    `GRAPH_ID = ${pyStr(spec.graphId)}`,
    "",
  ];
  return { ok: true, python: lines.join("\n"), spec };
}

function authHeaders(env: NodeJS.ProcessEnv | undefined): Record<string, string> {
  const apiKey = env?.LANGGRAPH_API_KEY?.trim();
  return {
    "content-type": "application/json",
    ...(apiKey ? { "x-api-key": apiKey } : {}),
  };
}

function requestOptions(ctx: WorkflowEngineRunContext | WorkflowEngineResumeContext, env: NodeJS.ProcessEnv): RequestInit {
  const timeout = AbortSignal.timeout(60_000);
  return { headers: authHeaders(env), redirect: "error", signal: ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout };
}

function langGraphInterrupts(payload: unknown, workflow: SquadWorkflow) {
  const record = asRecord(payload);
  const tasks: unknown[] = Array.isArray(record?.tasks) ? record.tasks : [];
  const taskInterrupts = tasks.flatMap((task) => {
    const interrupts = asRecord(task)?.interrupts;
    return Array.isArray(interrupts) ? interrupts : [];
  });
  const interrupts: unknown[] = [record?.__interrupt__, asRecord(record?.values)?.__interrupt__, record?.interrupts, taskInterrupts]
    .find((entries): entries is unknown[] => Array.isArray(entries) && entries.length > 0) ?? [];
  const approvals = interrupts.flatMap((item) => {
    const interrupt = item as { id?: unknown; value?: { stepId?: unknown } } | null;
    const step = workflow.steps.find((candidate) => candidate.id === interrupt?.value?.stepId);
    if (!step?.approval) return [];
    const approvalId = typeof interrupt?.id === "string" ? interrupt.id : "";
    if (!approvalId && interrupts.length > 1) return [];
    return [{ stepId: step.id, ...(approvalId ? { approvalId } : {}), prompt: step.approval.prompt }];
  });
  const interrupted = interrupts.length > 0 || record?.status === "interrupted" || record?.status === "needs_approval";
  return { interrupted, approvals };
}

class LangGraphHttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function readLangGraphInterrupts(
  fetchFn: typeof fetch, threadUrl: string, options: RequestInit, workflow: SquadWorkflow,
) {
  const response = await fetchFn(`${threadUrl}/state`, options);
  if (!response.ok) throw new LangGraphHttpError(response.status, `LangGraph thread state lookup failed (${response.status})`);
  const output: unknown = await response.json();
  return { ...langGraphInterrupts(output, workflow), output };
}

async function resolveLangGraphInterrupts(
  output: unknown, fetchFn: typeof fetch, threadUrl: string, options: RequestInit, workflow: SquadWorkflow,
) {
  const result = langGraphInterrupts(output, workflow);
  if (!result.interrupted || result.approvals.length) return result;
  // Save the thread even if its state is temporarily unavailable. A later check can read it again.
  const state = await readLangGraphInterrupts(fetchFn, threadUrl, options, workflow).catch(() => undefined);
  return { interrupted: true, approvals: state?.approvals ?? [] };
}

const endpointIdentity = (url: string) => createHash("sha256").update(url).digest("hex");

const localOnlyRefusal = (): WorkflowEngineRunResult => ({
  ok: false, engine: "langgraph", errors: ["Local-only squads can export a LangGraph spec. Use Workboard or Lobster to run it in OpenClaw."],
});

export const langGraphEngineAdapter: WorkflowEngineAdapter = {
  id: "langgraph",
  label: "LangGraph",
  description: "Compiles workflows to LangGraph StateGraph JSON/Python specs and dispatches or resumes against a LangGraph Server API.",
  capabilities: {
    parallel: true,
    approvalGates: true,
    resume: true,
    exportFormat: "langgraph-json",
  },
  validate: validateLangGraph,
  compatibility(): WorkflowEngineCompatibility {
    return { compatible: true };
  },
  exportSpec(
    manifest: SquadManifest,
    workflow: SquadWorkflow,
    options?: { format?: string },
  ): { ok: true; spec: WorkflowEngineExport } | { ok: false; errors: string[] } {
    const format = (options?.format ?? "json").trim().toLowerCase();
    if (format === "graph-v1" || format === "graph") {
      const compiledGraph = compileDeclarativeGraphV1(manifest, workflow);
      if (!compiledGraph.ok) return compiledGraph;
      const waves = computeWaves(workflow.steps);
      return {
        ok: true,
        spec: {
          engine: "langgraph",
          format: "graph-v1",
          filename: `${workflow.id}.graph.json`,
          content: `${JSON.stringify(compiledGraph.graph, null, 2)}\n`,
          waves,
          approvalSteps: workflow.steps.filter((s) => Boolean(s.approval)).map((s) => s.id),
          runnableSteps: workflow.steps.map((s) => s.id),
        },
      };
    }
    if (format === "python" || format === "py") {
      const rendered = renderLangGraphPython(manifest, workflow);
      if (!rendered.ok) return rendered;
      return {
        ok: true,
        spec: {
          engine: "langgraph",
          format: "python",
          filename: `${workflow.id}.langgraph.py`,
          content: rendered.python,
          waves: rendered.spec.waves,
          approvalSteps: rendered.spec.interruptBefore,
          runnableSteps: rendered.spec.nodes.map((n) => n.id),
        },
      };
    }
    const compiled = compileLangGraphSpec(manifest, workflow);
    if (!compiled.ok) return compiled;
    return {
      ok: true,
      spec: {
        engine: "langgraph",
        format: "json",
        filename: `${workflow.id}.langgraph.json`,
        content: `${JSON.stringify(compiled.spec, null, 2)}\n`,
        waves: compiled.spec.waves,
        approvalSteps: compiled.spec.interruptBefore,
        runnableSteps: compiled.spec.nodes.map((n) => n.id),
      },
    };
  },
  async run(ctx: WorkflowEngineRunContext): Promise<WorkflowEngineRunResult> {
    const rendered = renderLangGraphPython(ctx.manifest, ctx.workflow);
    if (!rendered.ok) return { ok: false, engine: "langgraph", errors: rendered.errors };
    const { spec, python } = rendered;

    const env = ctx.env ?? process.env;
    if (ctx.args?.endpointUrl !== undefined) return { ok: false, engine: "langgraph", errors: ["Configure the LangGraph destination with LANGGRAPH_API_URL"] };
    const endpoint = sanitizeEndpointUrl(env.LANGGRAPH_API_URL);
    if (!endpoint.ok) return { ok: false, engine: "langgraph", errors: endpoint.errors };

    if (ctx.args?.dryRun === true || !endpoint.url) {
      return {
        ok: true,
        engine: "langgraph",
        status: "exported",
        spec,
        python,
        message: "No LANGGRAPH_API_URL configured; exported runnable LangGraph spec.",
      };
    }

    if (ctx.manifest.modelRouting === "local-only") return localOnlyRefusal();
    const fetchFn = ctx.fetch ?? globalThis.fetch;
    const assistantId = typeof ctx.args?.assistantId === "string" && ctx.args.assistantId.trim()
      ? ctx.args.assistantId.trim()
      : ctx.workflow.id;

    try {
      const file = langGraphCheckpointPath(ctx.manifest.id, ctx.workflow.id, ctx.stateDir);
      return await withWorkflowRunLock(ctx.manifest.id, ctx.workflow.id, async (): Promise<WorkflowEngineRunResult> => {
        const conflict = await workflowStartConflict(ctx.manifest, ctx.manifestPath ?? ctx.panelDeps?.manifestPath);
        if (conflict) return { ok: false, engine: "langgraph", errors: [conflict] };
        const existing = await loadLangGraphCheckpoint(file);
        const options = requestOptions(ctx, env);
        const endpointKey = endpointIdentity(endpoint.url!);
        const revision = langGraphRevision(ctx.manifest, ctx.workflow);
        if (existing && !existing.closed) {
          if (existing.approvals.length || existing.endpoint !== endpointKey || existing.assistantId !== assistantId ||
              !/^[a-zA-Z0-9_-]+$/.test(existing.threadId)) {
            return { ok: false, engine: "langgraph", errors: ["This workflow already has a LangGraph run waiting for approval."] };
          }
          const threadUrl = `${endpoint.url}/threads/${encodeURIComponent(existing.threadId)}`;
          let recovered: Awaited<ReturnType<typeof readLangGraphInterrupts>>;
          try {
            recovered = await readLangGraphInterrupts(fetchFn, threadUrl, options, ctx.workflow);
          } catch (error) {
            if (error instanceof LangGraphHttpError && error.status === 404) {
              await saveLangGraphCheckpoint(file, { ...existing, closed: true });
              recovered = undefined as never;
            } else {
              throw error;
            }
          }
          if (recovered) {
            const next = asRecord(recovered.output)?.next;
            const closed = !recovered.interrupted && Array.isArray(next) && next.length === 0;
            await saveLangGraphCheckpoint(file, { ...existing, approvals: recovered.approvals, ...(closed ? { closed: true } : {}) });
            return {
              ok: true, engine: "langgraph", status: closed ? "ok" : "needs_approval",
              threadId: existing.threadId, assistantId, output: recovered.output, spec,
              approvals: recovered.approvals, stale: existing.revision !== revision,
            };
          }
        }
        const hostConfig = ctx.hostConfig ?? ctx.panelDeps?.readHostConfig?.();
        const missingRunner = deletedWorkflowRunnerReason(hostConfig, ctx.workflow.steps, ctx.manifest.ephemerals);
        if (missingRunner) return { ok: false, engine: "langgraph", errors: [missingRunner] };
        const threadRes = await fetchFn(`${endpoint.url}/threads`, {
          ...options,
          method: "POST",
          body: JSON.stringify({ metadata: {
            squad_id: ctx.manifest.id, workflow_id: ctx.workflow.id, assistant_id: assistantId,
            workflow_revision: revision,
          } }),
        });
        if (!threadRes.ok) {
          return { ok: false, engine: "langgraph", errors: [`LangGraph POST /threads failed (${threadRes.status})`] };
        }
        const threadJson = (await threadRes.json()) as { thread_id?: string };
        const threadId = typeof threadJson.thread_id === "string" ? threadJson.thread_id.trim() : "";
        if (!/^[a-zA-Z0-9_-]+$/.test(threadId)) {
          return { ok: false, engine: "langgraph", errors: ["LangGraph /threads response has an invalid thread_id"] };
        }

        const threadUrl = `${endpoint.url}/threads/${encodeURIComponent(threadId)}`;
        const runRes = await fetchFn(`${threadUrl}/runs/wait`, {
          ...options,
          method: "POST",
          body: JSON.stringify({
            assistant_id: assistantId,
            input: {
              squad_id: ctx.manifest.id,
              workflow_id: ctx.workflow.id,
              inputs: ctx.args?.inputs ?? {},
            },
            config: spec.assistantConfig,
          }),
        });
        if (!runRes.ok) {
          return { ok: false, engine: "langgraph", errors: [`LangGraph POST /runs/wait failed (${runRes.status})`] };
        }
        const output = await runRes.json();
        const { interrupted, approvals } = await resolveLangGraphInterrupts(output, fetchFn, threadUrl, options, ctx.workflow);
        if (interrupted) {
          await saveLangGraphCheckpoint(file, { threadId, assistantId, revision, endpoint: endpointKey, approvals });
        }
        return {
          ok: true,
          engine: "langgraph",
          status: interrupted ? "needs_approval" : "ok",
          threadId,
          assistantId,
          output,
          spec,
          ...(interrupted ? { approvals } : {}),
        };
      });
    } catch (error) {
      return {
        ok: false,
        engine: "langgraph",
        errors: [formatErrorMessage(error)],
      };
    }
  },
  async resume(ctx: WorkflowEngineResumeContext): Promise<WorkflowEngineRunResult> {
    if (ctx.manifest.modelRouting === "local-only") return localOnlyRefusal();
    const threadId = ctx.threadId?.trim();
    if (!threadId || !/^[a-zA-Z0-9_-]+$/.test(threadId)) {
      return { ok: false, engine: "langgraph", errors: ["LangGraph resume requires a valid threadId"] };
    }
    if (!ctx.stepId) {
      return { ok: false, engine: "langgraph", errors: ["LangGraph resume requires the id of a gated step"] };
    }
    const env = ctx.env ?? process.env;
    if (ctx.args?.endpointUrl !== undefined) return { ok: false, engine: "langgraph", errors: ["Configure the LangGraph destination with LANGGRAPH_API_URL"] };
    const endpoint = sanitizeEndpointUrl(env.LANGGRAPH_API_URL);
    if (!endpoint.ok) return { ok: false, engine: "langgraph", errors: endpoint.errors };
    if (!endpoint.url) {
      return { ok: false, engine: "langgraph", errors: ["LangGraph resume requires LANGGRAPH_API_URL"] };
    }

    const fetchFn = ctx.fetch ?? globalThis.fetch;
    const assistantId = typeof ctx.args?.assistantId === "string" && ctx.args.assistantId.trim()
      ? ctx.args.assistantId.trim()
      : ctx.workflow.id;

    try {
      const file = langGraphCheckpointPath(ctx.manifest.id, ctx.workflow.id, ctx.stateDir);
      return await withWorkflowRunLock(ctx.manifest.id, ctx.workflow.id, async (): Promise<WorkflowEngineRunResult> => {
        const conflict = await workflowStartConflict(ctx.manifest, ctx.manifestPath ?? ctx.panelDeps?.manifestPath);
        if (conflict) return { ok: false, engine: "langgraph", errors: [conflict] };
        const saved = await loadLangGraphCheckpoint(file);
        const revision = langGraphRevision(ctx.manifest, ctx.workflow);
        if (saved?.closed && saved.threadId === threadId) {
          return { ok: false, engine: "langgraph", errors: ["This LangGraph approval has already been resolved."] };
        }
        if (saved && !saved.closed) {
          const matchesApproval = !saved.approvals.length ||
            saved.approvals.some((approval) => approval.stepId === ctx.stepId && approval.approvalId === ctx.approvalId);
          if (saved.threadId !== threadId || saved.assistantId !== assistantId) {
            return { ok: false, engine: "langgraph", errors: ["This approval does not match the saved LangGraph checkpoint."] };
          }
          if (saved.endpoint !== endpointIdentity(endpoint.url!)) {
            if (!ctx.approved && matchesApproval) {
              await saveLangGraphCheckpoint(file, { ...saved, closed: true });
              return { ok: true, engine: "langgraph", status: "cancelled", threadId, message: "Closed local checkpoint (LangGraph endpoint changed)." };
            }
            return { ok: false, engine: "langgraph", errors: ["This approval does not match the saved LangGraph checkpoint."] };
          }
          if (!matchesApproval || (ctx.approved && !saved.approvals.length)) {
            return { ok: false, engine: "langgraph", errors: ["This approval does not match the saved LangGraph checkpoint."] };
          }
          if (ctx.approved && saved.revision !== revision) {
            return { ok: false, engine: "langgraph", errors: ["The workflow changed. Reject the saved approval or restore its workflow revision."] };
          }
        } else if (!ctx.workflow.steps.some((step) => step.id === ctx.stepId && step.approval)) {
          return { ok: false, engine: "langgraph", errors: ["LangGraph resume requires the id of a gated step"] };
        }
        const hostConfig = ctx.hostConfig ?? ctx.panelDeps?.readHostConfig?.();
        const missingRunner = ctx.approved && deletedWorkflowRunnerReason(hostConfig, ctx.workflow.steps, ctx.manifest.ephemerals);
        if (missingRunner) return { ok: false, engine: "langgraph", errors: [missingRunner] };
        const options = requestOptions(ctx, env);
        const threadUrl = `${endpoint.url}/threads/${encodeURIComponent(threadId)}`;
        const thread = await fetchFn(threadUrl, options);
        if (!thread.ok) {
          if (!ctx.approved && thread.status === 404 && saved && !saved.closed && saved.threadId === threadId) {
            await saveLangGraphCheckpoint(file, { ...saved, closed: true });
            return { ok: true, engine: "langgraph", status: "cancelled", threadId, message: "Closed local checkpoint (remote LangGraph thread no longer exists)." };
          }
          return { ok: false, engine: "langgraph", errors: [`LangGraph thread lookup failed (${thread.status})`] };
        }
        const { metadata } = (await thread.json()) as { metadata?: Record<string, unknown> };
        if (metadata?.squad_id !== ctx.manifest.id || metadata.workflow_id !== ctx.workflow.id || metadata.assistant_id !== assistantId) {
          return { ok: false, engine: "langgraph", errors: ["The LangGraph thread belongs to a different squad, workflow, or assistant"] };
        }
        // A rejection can itself return another gate. Never stamp that gate with the
        // current workflow if the original thread predates it.
        const originalRevision = saved && !saved.closed ? saved.revision
          : typeof metadata.workflow_revision === "string" ? metadata.workflow_revision : "";
        const unresolvedCheckpoint = saved && !saved.closed && !saved.approvals.length;
        if (unresolvedCheckpoint || (ctx.approved && (!saved || saved.closed))) {
          if (ctx.approved && originalRevision !== revision) {
            return { ok: false, engine: "langgraph", errors: ["Cannot verify the original LangGraph workflow revision."] };
          }
          const pending = await readLangGraphInterrupts(fetchFn, threadUrl, options, ctx.workflow);
          if (!pending.approvals.some(gate => gate.stepId === ctx.stepId && gate.approvalId === ctx.approvalId)) {
            return { ok: false, engine: "langgraph", errors: ["This approval does not match a pending LangGraph interrupt."] };
          }
        }
        const decision = { approved: ctx.approved, stepId: ctx.stepId };
        const runRes = await fetchFn(`${threadUrl}/runs/wait`, {
          ...options,
          method: "POST",
          body: JSON.stringify({
            assistant_id: assistantId,
            command: {
              resume: ctx.approvalId ? { [ctx.approvalId]: decision } : decision,
            },
          }),
        });
        if (!runRes.ok) {
          return { ok: false, engine: "langgraph", errors: [`LangGraph resume /runs/wait failed (${runRes.status})`] };
        }
        const output = await runRes.json();
        const { interrupted, approvals } = await resolveLangGraphInterrupts(output, fetchFn, threadUrl, options, ctx.workflow);
        await saveLangGraphCheckpoint(file, {
          threadId, assistantId, revision: originalRevision,
          endpoint: endpointIdentity(endpoint.url!), approvals,
          ...(!interrupted ? { closed: true as const } : {}),
        });
        return {
          ok: true,
          engine: "langgraph",
          status: interrupted ? "needs_approval" : ctx.approved ? "ok" : "cancelled",
          threadId,
          assistantId,
          output,
          ...(interrupted ? { approvals } : {}),
        };
      });
    } catch (error) {
      return {
        ok: false,
        engine: "langgraph",
        errors: [formatErrorMessage(error)],
      };
    }
  },
};
