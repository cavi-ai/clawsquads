import { deletedWorkflowRunnerReason } from "../host/host-sandbox.js";
import { listProjects, listWorkflows, type SquadManifest, type SquadWorkflow } from "../manifest/squad-manifest.js";
import { removedApprovalSteps } from "../workflow/workflow-apply.js";
import { validateWorkflowProposal } from "../workflow/workflow-proposals.js";
import { workflowRevision } from "../workflow/workflow-run.js";
import type { WorkflowEngineAdapter } from "../workflow/engine-adapter.js";
import {
  BUILTIN_VERIFIED_ENGINES,
  compareWorkflowEngines,
  defaultWorkflowEngineRegistry,
  importDeclarativeGraphToSquadWorkflow,
  resolveWorkflowEngine,
  resolveWorkflowEngineId,
} from "../workflow/adapters/index.js";
import {
  DEFAULT_BOARD_ADAPTER_ID,
  defaultBoardAdapterRegistry,
  resolveBoardAdapterId,
} from "../workboard/adapters/index.js";
import { DEFAULT_MEMORY_ADAPTER_ID, defaultMemoryAdapterRegistry, resolveMemoryAdapterId } from "../memory/adapters/index.js";
import { WORKFLOW_PROJECT_ID_MAX } from "../workflow/workboard-workflow.js";
import { str } from "./helpers.js";
import type { PanelActionDeps, PanelActionResult } from "./types.js";
import {
  askWorkflowDesignJson,
  designRouteFailure,
  existingWorkflowsPrompt,
  finishWorkflowPathRepair,
  type WorkflowDesignDeps,
  validateDesignReply,
  workflowRosterPrompt,
} from "./workflow-repair-actions.js";

export { designRouteFailure, validateDesignReply, workflowRosterPrompt };

export async function runWorkflowPropose(deps: WorkflowDesignDeps, manifest: SquadManifest, args: Record<string, unknown>, model?: string): Promise<PanelActionResult> {
  const goal = str(args.goal)?.trim();
  if (!goal) {
    return { ok: false, errors: ["workflow-propose needs goal"] };
  }
  const projectId = str(args.project)?.trim();
  const project = projectId ? listProjects(manifest).find((entry) => entry.id === projectId) : undefined;
  if (projectId && (projectId.length > WORKFLOW_PROJECT_ID_MAX || !project)) {
    return { ok: false, errors: [`workflow-propose: project ${JSON.stringify(projectId.slice(0, WORKFLOW_PROJECT_ID_MAX))} is not in this squad's projects`] };
  }
  const targetWorkflowId = str(args.targetWorkflowId)?.trim() || undefined;
  const targetedExisting = targetWorkflowId && targetWorkflowId !== "__new__"
    ? listWorkflows(manifest).find((workflow) => workflow.id === targetWorkflowId)
    : undefined;
  if (targetWorkflowId && targetWorkflowId !== "__new__" && !targetedExisting) {
    return { ok: false, errors: [`workflow-propose: unknown target workflow ${JSON.stringify(targetWorkflowId)}`] };
  }
  const effectiveProject = project ?? (targetedExisting?.project
    ? listProjects(manifest).find((entry) => entry.id === targetedExisting.project)
    : undefined);
  const prompt =
    `Design a workflow — a graph of steps with dependencies — for squad ${JSON.stringify(manifest.id)} ` +
    `to accomplish this goal:\n\n${goal}\n\n` +
    (effectiveProject ? `The workflow is scoped to the project ${JSON.stringify(effectiveProject.name ?? effectiveProject.id)} at ${JSON.stringify(effectiveProject.path)}; plan its steps for work in that folder.\n\n` : "") +
    existingWorkflowsPrompt(manifest, targetWorkflowId) +
    workflowRosterPrompt(manifest, deps.registry) +
    `Return JSON. Use lower-kebab IDs up to 48 characters and titles up to 120. Replace example runners with qualified roster IDs:\n` +
    `{"id":"sales-report","goal":"Reconcile sales by region","steps":[` +
    `{"id":"plan","title":"Define the reporting period and regional breakdown","runner":"planner","outputs":["scope.md"],"check":"Dates and regions match the brief."},` +
    `{"id":"report","title":"Reconcile regional totals","runner":"analyst","needs":["plan"],"inputs":["scope.md"],"outputs":["report.md"],"check":"Regional totals sum to the source total for the specified period."}]}`;
  const ask = await askWorkflowDesignJson(deps, manifest, prompt, model);
  if (!ask.ok) return ask.result;
  // Project scope comes from the operator. A new workflow uses the squad's engine.
  const { project: _project, engine: _engine, ...proposal } = ask.data;
  const explicitEngine = str(args.engine)?.trim() || undefined;
  const explicitDir = str(args.dir)?.trim() || undefined;
  const savedMatch = listWorkflows(manifest).find((workflow) => workflow.id === proposal.id);
  if (targetWorkflowId === "__new__" && savedMatch) {
    return { ok: false, errors: [`The coordinator returned the existing workflow ${JSON.stringify(savedMatch.id)}. Ask for a distinct workflow ID.`], ...ask.session };
  }
  const matchedExisting = targetedExisting ?? savedMatch;
  const draft: SquadWorkflow = matchedExisting
    ? {
        ...proposal,
        id: matchedExisting.id,
        ...((projectId ?? matchedExisting.project) ? { project: projectId ?? matchedExisting.project } : {}),
        ...((explicitEngine ?? matchedExisting.engine) ? { engine: explicitEngine ?? matchedExisting.engine } : {}),
        ...((explicitDir ?? proposal.dir ?? matchedExisting.dir) ? { dir: explicitDir ?? proposal.dir ?? matchedExisting.dir } : {}),
      }
    : { ...proposal, ...(projectId ? { project: projectId } : {}) };
  const checked = validateDesignReply(deps, manifest, draft, projectId ?? matchedExisting?.project);
  if (!checked.ok) return { ...checked, ...ask.session };

  const removed = matchedExisting ? removedApprovalSteps(matchedExisting, checked.workflow) : [];
  const evolutionFields = matchedExisting
    ? {
        replacesExisting: true as const,
        sourceRevision: workflowRevision(matchedExisting),
        ...(removed.length ? { removedApprovals: removed } : {}),
      }
    : targetWorkflowId === "__new__"
      ? { replacesExisting: false as const }
      : {};
  return { ok: true, proposal: checked.workflow, ...evolutionFields, ...ask.session };
}

/** Reject: the operator turned a pending (agent-submitted) workflow proposal down; it leaves the
 * pending store. Never touches the manifest. */
export async function runWorkflowReject(deps: PanelActionDeps, manifest: SquadManifest, args: Record<string, unknown>): Promise<PanelActionResult> {
  const workflowId = str(args.workflowId)?.trim();
  if (!workflowId) {
    return { ok: false, errors: ["workflow-reject needs workflowId"] };
  }
  if (!deps.workflowProposals) {
    return { ok: false, errors: ["workflow-reject: pending proposals are not available"] };
  }
  const proposalId = str(args.proposalId)?.trim();
  if (!proposalId) return { ok: false, errors: ["Review the current proposal before rejecting it."] };
  const removed = await deps.workflowProposals.remove(manifest.id, workflowId, { proposalId });
  return removed ? { ok: true, workflowId } : { ok: false, errors: [`no pending workflow proposal ${JSON.stringify(workflowId)} matches this submission. Refresh and review the current version.`] };
}

/** Runs a squad workflow through the registered `lobster` engine adapter. */
export async function runWorkflowLobsterRun(
  deps: PanelActionDeps,
  manifest: SquadManifest,
  args: Record<string, unknown>,
): Promise<PanelActionResult> {
  if (!str(args.workflowId)?.trim()) return { ok: false, errors: ["workflow-lobster-run needs workflowId"] };
  return runWorkflowEngineRun(deps, manifest, { ...args, engine: "lobster" });
}

/** Resumes or cancels a paused Lobster workflow approval checkpoint via the registered `lobster` adapter. */
export async function runWorkflowLobsterResume(
  deps: PanelActionDeps,
  manifest: SquadManifest,
  args: Record<string, unknown>,
): Promise<PanelActionResult> {
  const token = str(args.token)?.trim() || undefined;
  const approvalId = str(args.approvalId)?.trim() || undefined;
  if (!token && !approvalId) return { ok: false, errors: ["workflow-lobster-resume needs token or approvalId"] };
  const registry = deps.workflowEngines ?? defaultWorkflowEngineRegistry;
  const adapter = registry.get("lobster");
  if (!adapter?.resume) return { ok: false, errors: ["lobster workflow engine adapter is unavailable"] };
  if (unverifiedEngine(manifest, adapter)) return { ok: false, errors: ["Local only requires a verified OpenClaw workflow engine."] };
  const workflowId = str(args.workflowId)?.trim();
  const matchedWorkflow = workflowId ? listWorkflows(manifest).find((wf) => wf.id === workflowId) : undefined;
  const workflow = matchedWorkflow ?? listWorkflows(manifest)[0] ?? { id: workflowId ?? "lobster", steps: [] };
  const approved = args.cancel !== true && args.approve !== false && args.approved !== false;
  const hostConfig = deps.readHostConfig?.();
  const missingRunner = approved && matchedWorkflow && deletedWorkflowRunnerReason(hostConfig, matchedWorkflow.steps, manifest.ephemerals);
  if (missingRunner) return { ok: false, errors: [missingRunner] };
  const res = await adapter.resume({
    manifest,
    workflow,
    token,
    approvalId,
    approved,
    args,
    panelDeps: deps,
    run: deps.run,
    callGateway: deps.callGateway,
    board: deps.workboard,
    hostConfig,
    fetch: deps.engineFetch,
  });
  if (!res.ok) return { ok: false, errors: res.errors };
  return { ...res };
}

const MAX_REFINE_INSTRUCTION_CHARS = 1500;

/** Asks the squad coordinator to refine one workflow (or one target step/phase) and returns a
 * validated proposal only — never writes the manifest directly. */
export async function runWorkflowRefine(
  deps: WorkflowDesignDeps,
  manifest: SquadManifest,
  args: Record<string, unknown>,
  model?: string,
): Promise<PanelActionResult> {
  const instruction = str(args.instruction)?.trim() ?? "";
  if (!instruction) {
    return { ok: false, errors: ["workflow-refine needs instruction"] };
  }
  if (instruction.length > MAX_REFINE_INSTRUCTION_CHARS) {
    return { ok: false, errors: [`instruction must be at most ${MAX_REFINE_INSTRUCTION_CHARS} characters`] };
  }
  const repairingPaths = args.repairPaths === true;
  const parsedCurrent = validateWorkflowProposal(manifest, args.workflow, deps.readHostConfig?.(), deps.registry, { repairingPaths });
  if (!parsedCurrent.ok) return parsedCurrent;
  const current = parsedCurrent.workflow;
  const stepId = str(args.stepId)?.trim() || undefined;
  if (stepId && !current.steps.some((step) => step.id === stepId)) {
    return { ok: false, errors: [`workflow-refine: step ${JSON.stringify(stepId)} not found in workflow ${JSON.stringify(current.id)}`] };
  }
  const scopeLine = stepId
    ? `Focus your edit on step ${JSON.stringify(stepId)}. Keep its ID and leave all other steps intact.`
    : "Update the workflow as requested while keeping existing step IDs intact where possible.";
  const prompt =
    `Revise this existing workflow for squad ${JSON.stringify(manifest.id)}.\n\n` +
    `Instruction: ${instruction}\n\n` +
    `${scopeLine}\n\n` +
    `Current workflow JSON:\n${JSON.stringify(current)}\n\n` +
    workflowRosterPrompt(manifest, deps.registry) +
    `Reply with one JSON object representing the FULL updated workflow, double-quoted, preserving "id": ${JSON.stringify(current.id)}.`;
  const ask = await askWorkflowDesignJson(deps, manifest, prompt, model);
  if (!ask.ok) return ask.result;
  if (repairingPaths) {
    const repaired = finishWorkflowPathRepair(deps, manifest, current, ask.data);
    return repaired.ok ? { ok: true, proposal: repaired.workflow, ...ask.session } : { ...repaired, ...ask.session };
  }
  // The coordinator edits the draft without changing where or how it runs.
  const { project: _project, engine: _engine, ...edits } = ask.data;
  let proposal = { ...current, ...edits, id: current.id };
  if (stepId) {
    const revised = edits.steps.find((step) => step.id === stepId);
    if (!revised) return { ok: false, errors: [`The refinement did not return step ${JSON.stringify(stepId)}`], ...ask.session };
    proposal = { ...current, steps: current.steps.map((step) => step.id === stepId ? revised : step) };
  }
  const checked = validateDesignReply(deps, manifest, proposal);
  return checked.ok ? { ok: true, proposal: checked.workflow, ...(stepId ? { stepId } : {}), ...ask.session } : { ...checked, ...ask.session };
}

/** Lists every registered workflow engine adapter and its capabilities. */
export function runWorkflowEngineList(deps: PanelActionDeps): PanelActionResult {
  const registry = deps.workflowEngines ?? defaultWorkflowEngineRegistry;
  return { ok: true, engines: registry.list() };
}

/** Exports a workflow specification via a registered adapter (e.g. `langgraph` JSON/Python or `lobster` YAML). */
export function runWorkflowEngineExport(
  deps: PanelActionDeps,
  manifest: SquadManifest,
  args: Record<string, unknown>,
): PanelActionResult {
  const registry = deps.workflowEngines ?? defaultWorkflowEngineRegistry;
  const engineId = str(args.engine)?.trim().toLowerCase() || "langgraph";
  const workflowId = str(args.workflowId)?.trim();
  if (!workflowId) return { ok: false, errors: ["workflow-engine-export needs workflowId"] };
  const workflow = listWorkflows(manifest).find((wf) => wf.id === workflowId);
  if (!workflow) return { ok: false, errors: [`no workflow ${JSON.stringify(workflowId)} in squad ${manifest.id}`] };
  const adapter = registry.get(engineId);
  if (!adapter) {
    const known = registry.list().map((entry) => entry.id).join(", ");
    return { ok: false, errors: [`unknown workflow engine ${JSON.stringify(engineId)} (known: ${known || "none"})`] };
  }
  if (!adapter.exportSpec) {
    return { ok: false, errors: [`workflow engine ${JSON.stringify(engineId)} does not support export`] };
  }
  const format = str(args.format)?.trim() || undefined;
  const exported = adapter.exportSpec(manifest, workflow, { format, hostConfig: deps.readHostConfig?.() });
  if (!exported.ok) return { ok: false, errors: exported.errors };
  return { ok: true, workflowId, ...exported.spec };
}

/** Registered adapters can replace an id. Only the built-ins enforce local routing themselves. */
function unverifiedEngine(manifest: SquadManifest, adapter: WorkflowEngineAdapter): boolean {
  return manifest.modelRouting === "local-only" && !BUILTIN_VERIFIED_ENGINES.has(adapter);
}

function deletedRunnerForExternalEngine(
  adapter: WorkflowEngineAdapter,
  hostConfig: unknown,
  workflow: SquadWorkflow,
  manualProfiles: SquadManifest["ephemerals"] = [],
): string | undefined {
  if (BUILTIN_VERIFIED_ENGINES.has(adapter) && adapter.id !== "swarm") return undefined;
  return deletedWorkflowRunnerReason(hostConfig, workflow.steps, manualProfiles);
}

/** Starts a workflow through the resolved `WorkflowEngineAdapter` (defaulting to `workboard` with automatic compatibility fallback). */
export async function runWorkflowStartAction(
  deps: PanelActionDeps,
  manifest: SquadManifest,
  args: Record<string, unknown>,
): Promise<PanelActionResult> {
  const workflowId = str(args.workflowId)?.trim();
  const workflows = listWorkflows(manifest);
  if (!workflowId) return { ok: false, errors: ["workflow-start needs workflowId"] };
  const workflow = workflows.find((wf) => wf.id === workflowId);
  if (!workflow) {
    const known = workflows.map((wf) => wf.id);
    return {
      ok: false,
      errors: [
        `no workflow ${JSON.stringify(workflowId)} in squad ${manifest.id}` +
          (known.length ? ` (known: ${known.join(", ")})` : " (this squad declares none)"),
      ],
    };
  }
  const explicitEngine = str(args.engine)?.trim()
    || (args.forceDirect === true ? "direct" : args.forceWorkboard === true ? "workboard" : undefined);
  const registry = deps.workflowEngines ?? defaultWorkflowEngineRegistry;
  const hostConfig = deps.readHostConfig?.();
  const resolved = resolveWorkflowEngine(manifest, workflow, hostConfig, {
    registry,
    explicitEngine,
    defaultEngine: "workboard",
  });
  if (!resolved.ok) return { ok: false, errors: resolved.errors };
  if (unverifiedEngine(manifest, resolved.adapter)) {
    return { ok: false, errors: ["Local only requires a verified OpenClaw workflow engine."] };
  }
  const origin = await deps.authorizeAssignment?.();
  if (deps.authorizeAssignment && !origin) {
    return { ok: false, errors: ["OpenClaw could not verify this conversation. Reopen it and try again."] };
  }
  const missingRunner = deletedRunnerForExternalEngine(resolved.adapter, hostConfig, workflow, manifest.ephemerals);
  if (missingRunner) return { ok: false, errors: [missingRunner] };
  const res = await resolved.adapter.run({
    manifest,
    workflow,
    args,
    panelDeps: origin ? { ...deps, authorizeAssignment: async () => origin } : deps,
    run: deps.run,
    callGateway: deps.callGateway,
    board: deps.workboard,
    hostConfig,
    fetch: deps.engineFetch,
  });
  if (!res.ok) return { ok: false, errors: res.errors };
  return { ...res, workflowId };
}

/** Approves or cancels a paused workflow step through the resolved `WorkflowEngineAdapter`. */
export async function runWorkflowApproveAction(
  deps: PanelActionDeps,
  manifest: SquadManifest,
  args: Record<string, unknown>,
): Promise<PanelActionResult> {
  const workflowId = str(args.workflowId)?.trim();
  const workflow = listWorkflows(manifest).find((wf) => wf.id === workflowId);
  if (!workflow) {
    return { ok: false, errors: [`no workflow ${JSON.stringify(workflowId ?? "")} in squad ${manifest.id}`] };
  }
  const requested = str(args.engine)?.trim();
  const cardApproval = Number.isSafeInteger(args.run) && Boolean(str(args.revision)?.trim());
  const explicitEngine =
    requested ||
    (str(args.runId)?.trim() ? "direct" :
      str(args.threadId)?.trim() ? "langgraph" :
      (str(args.token)?.trim() || str(args.approvalId)?.trim()) ? "lobster" :
      cardApproval ? "workboard" : undefined);
  const registry = deps.workflowEngines ?? defaultWorkflowEngineRegistry;
  const hostConfig = deps.readHostConfig?.();
  const resolved = resolveWorkflowEngine(manifest, workflow, hostConfig, {
    registry,
    explicitEngine,
    defaultEngine: "workboard",
  });
  if (!resolved.ok) return { ok: false, errors: resolved.errors };
  if (!resolved.adapter.resume) {
    return { ok: false, errors: [`workflow engine ${JSON.stringify(resolved.effectiveEngine)} does not support resume`] };
  }
  if (unverifiedEngine(manifest, resolved.adapter)) {
    return { ok: false, errors: ["Local only requires a verified OpenClaw workflow engine."] };
  }
  const approved = args.cancel !== true && args.approve !== false && args.approved !== false;
  const missingRunner = approved && deletedRunnerForExternalEngine(resolved.adapter, hostConfig, workflow, manifest.ephemerals);
  if (missingRunner) return { ok: false, errors: [missingRunner] };
  const res = await resolved.adapter.resume({
    manifest,
    workflow,
    token: str(args.token)?.trim() || undefined,
    approvalId: str(args.approvalId)?.trim() || undefined,
    threadId: str(args.threadId)?.trim() || undefined,
    stepId: str(args.stepId)?.trim() || undefined,
    approved,
    args,
    panelDeps: deps,
    run: deps.run,
    callGateway: deps.callGateway,
    board: deps.workboard,
    hostConfig,
    fetch: deps.engineFetch,
  });
  if (!res.ok) return {
    ok: false, errors: res.errors,
    ...(res.discardConfirmationRequired ? { discardConfirmationRequired: true } : {}),
  };
  return { ...res, workflowId };
}

/** Runs a workflow through any registered WorkflowEngineAdapter (workboard, lobster, direct, langgraph, custom). */
export async function runWorkflowEngineRun(
  deps: PanelActionDeps,
  manifest: SquadManifest,
  args: Record<string, unknown>,
): Promise<PanelActionResult> {
  const registry = deps.workflowEngines ?? defaultWorkflowEngineRegistry;
  const workflowId = str(args.workflowId)?.trim();
  if (!workflowId) return { ok: false, errors: ["workflow-engine-run needs workflowId"] };
  const workflow = listWorkflows(manifest).find((wf) => wf.id === workflowId);
  if (!workflow) return { ok: false, errors: [`no workflow ${JSON.stringify(workflowId)} in squad ${manifest.id}`] };
  const engineId = resolveWorkflowEngineId(manifest, workflow, str(args.engine));
  const adapter = registry.get(engineId);
  if (!adapter) {
    const known = registry.list().map((entry) => entry.id).join(", ");
    return { ok: false, errors: [`unknown workflow engine ${JSON.stringify(engineId)} (known: ${known || "none"})`] };
  }
  if (unverifiedEngine(manifest, adapter)) return { ok: false, errors: ["Local only requires a verified OpenClaw workflow engine."] };
  const hostConfig = deps.readHostConfig?.();
  const missingRunner = deletedWorkflowRunnerReason(hostConfig, workflow.steps, manifest.ephemerals);
  if (missingRunner) return { ok: false, errors: [missingRunner] };
  const res = await adapter.run({
    manifest,
    workflow,
    args,
    panelDeps: deps,
    run: deps.run,
    callGateway: deps.callGateway,
    board: deps.workboard,
    hostConfig,
    fetch: deps.engineFetch,
  });
  if (!res.ok) return { ok: false, errors: res.errors };
  return { ...res, workflowId };
}

/** Resumes a paused workflow through a registered WorkflowEngineAdapter. */
export async function runWorkflowEngineResume(
  deps: PanelActionDeps,
  manifest: SquadManifest,
  args: Record<string, unknown>,
): Promise<PanelActionResult> {
  const registry = deps.workflowEngines ?? defaultWorkflowEngineRegistry;
  const workflowId = str(args.workflowId)?.trim();
  if (!workflowId) return { ok: false, errors: ["workflow-engine-resume needs workflowId"] };
  const workflow = listWorkflows(manifest).find((wf) => wf.id === workflowId);
  if (!workflow) return { ok: false, errors: [`no workflow ${JSON.stringify(workflowId)} in squad ${manifest.id}`] };
  const engineId = resolveWorkflowEngineId(manifest, workflow, str(args.engine));
  const adapter = registry.get(engineId);
  if (!adapter) {
    const known = registry.list().map((entry) => entry.id).join(", ");
    return { ok: false, errors: [`unknown workflow engine ${JSON.stringify(engineId)} (known: ${known || "none"})`] };
  }
  if (!adapter.resume) {
    return { ok: false, errors: [`workflow engine ${JSON.stringify(engineId)} does not support resume`] };
  }
  const approved = typeof args.approve === "boolean" ? args.approve : args.approved;
  if (typeof approved !== "boolean" && args.cancel !== true) {
    return { ok: false, errors: ["workflow-engine-resume needs an explicit approval or cancellation"] };
  }
  if (unverifiedEngine(manifest, adapter)) return { ok: false, errors: ["Local only requires a verified OpenClaw workflow engine."] };
  const hostConfig = deps.readHostConfig?.();
  const isApproved = args.cancel !== true && approved === true;
  const missingRunner = isApproved && deletedWorkflowRunnerReason(hostConfig, workflow.steps, manifest.ephemerals);
  if (missingRunner) return { ok: false, errors: [missingRunner] };
  const res = await adapter.resume({
    manifest,
    workflow,
    token: str(args.token)?.trim() || undefined,
    approvalId: str(args.approvalId)?.trim() || undefined,
    threadId: str(args.threadId)?.trim() || undefined,
    stepId: str(args.stepId)?.trim() || undefined,
    approved: isApproved,
    args,
    panelDeps: deps,
    run: deps.run,
    callGateway: deps.callGateway,
    board: deps.workboard,
    hostConfig,
    fetch: deps.engineFetch,
  });
  if (!res.ok) return { ok: false, errors: res.errors };
  return { ...res, workflowId };
}

/** Validates and compares one workflow across all registered engines (Lobster default, LangGraph, Workboard, custom). */
export function runWorkflowEngineCompare(
  deps: PanelActionDeps,
  manifest: SquadManifest,
  args: Record<string, unknown>,
): PanelActionResult {
  const workflowId = str(args.workflowId)?.trim();
  if (!workflowId) return { ok: false, errors: ["workflow-engine-compare needs workflowId"] };
  const workflow = listWorkflows(manifest).find((wf) => wf.id === workflowId);
  if (!workflow) return { ok: false, errors: [`no workflow ${JSON.stringify(workflowId)} in squad ${manifest.id}`] };
  const registry = deps.workflowEngines ?? defaultWorkflowEngineRegistry;
  return { ok: true, ...compareWorkflowEngines(manifest, workflow, registry, deps.readHostConfig?.()) };
}

/** Imports a declarative Graph v1 JSON object into a validated workflow proposal (never writes the manifest). */
export function runWorkflowGraphImport(
  deps: PanelActionDeps,
  manifest: SquadManifest,
  args: Record<string, unknown>,
): PanelActionResult {
  const defaultRunner = str(args.defaultRunner)?.trim() || manifest.coordinator.id;
  const project = str(args.project)?.trim() || undefined;
  const imported = importDeclarativeGraphToSquadWorkflow(args.graph, {
    defaultRunner,
    ...(project ? { project } : {}),
  });
  if (!imported.ok) return { ok: false, errors: imported.errors };
  const checked = validateWorkflowProposal(manifest, imported.workflow, deps.readHostConfig?.(), deps.registry);
  if (!checked.ok) return { ok: false, errors: checked.errors };
  return { ok: true, proposal: checked.workflow, graphId: imported.graph.id };
}

/** Lists registered pluggable memory adapters and reports the squad's resolved adapter (default: knowledge). */
export function runMemoryAdapterList(manifest: SquadManifest): PanelActionResult {
  return {
    ok: true,
    defaultAdapter: DEFAULT_MEMORY_ADAPTER_ID,
    configuredAdapter: resolveMemoryAdapterId(manifest),
    adapters: defaultMemoryAdapterRegistry.list(),
  };
}

/** Lists registered pluggable board adapters and reports the squad's resolved adapter. */
export function runBoardAdapterList(manifest: SquadManifest, deps: PanelActionDeps): PanelActionResult {
  const registry = deps.boardAdapters ?? defaultBoardAdapterRegistry;
  return {
    ok: true,
    defaultAdapter: DEFAULT_BOARD_ADAPTER_ID,
    configuredAdapter: resolveBoardAdapterId(manifest, deps.readHostConfig?.()),
    adapters: registry.list(),
  };
}
