import fs from "node:fs/promises";
import path from "node:path";
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";

import { listFirstClassMembers, listProjects, listSharedMembers, listWorkflows, type SquadManifest, type SquadWorkflow } from "../manifest/squad-manifest.js";
import { askAgentForJson } from "../runners/ask-coordinator.js";
import { askModelForJson } from "../runners/ask-model.js";
import { executionOwnerExited } from "../runners/execution-owner.js";
import { runSquadDoctor } from "../squad/health/squad-doctor.js";
import { verifyModelRoutes } from "../squad/routing/model-routing.js";
import { authorizedSharedHome } from "../squad/squad-registry.js";
import { SQUAD_CARD_PRIORITIES } from "../workboard/card-spec.js";
import { isTemporaryPath, workflowTemporaryNoteIssues } from "../workflow/durable-paths.js";
import { parseLobsterCheckpoint } from "../workflow/lobster/lobster-checkpoint.js";
import { resolveWorkflowDir } from "../workflow/workflow-dirs.js";
import { repairHandoffError } from "../workflow/verify-path-repair.js";
import { validateWorkflowProposal, workflowProposalSchema, type WorkflowProposalValidation } from "../workflow/workflow-proposals.js";
import { readLobsterActiveMarker, readLobsterJson, squadLobsterStateDir, withLobsterCheckpointWrite, workflowRevision } from "../workflow/workflow-run.js";
import { str } from "./helpers.js";
import type { PanelActionDeps, PanelActionResult } from "./types.js";

export type WorkflowDesignDeps = Pick<PanelActionDeps, "run" | "callGateway" | "getManifest" | "registry" | "readHostConfig">;

const CHECKPOINT_FILE_RE = /^[a-z0-9._-]{1,128}\.json$/i;
const ACTIVE_PROCESS_WAIT_ERROR = "Wait for the active Lobster process to finish before discarding checkpoints.";
const IGNORED_SCAN_DIRS = new Set(["node_modules", ".git"]);
const MAX_SCAN_DEPTH = 2;
const MAX_SCAN_ENTRIES = 60;

export async function designRouteFailure(
  deps: WorkflowDesignDeps,
  manifest: SquadManifest,
  model?: string,
): Promise<PanelActionResult | undefined> {
  if (manifest.modelRouting !== "local-only") return;
  const { id, model: assigned } = manifest.coordinator;
  if (assigned && model && model !== assigned) {
    return { ok: false, errors: ["Workflow design requires the coordinator's assigned local model."] };
  }
  try {
    await verifyModelRoutes(manifest, deps.run, deps.readHostConfig?.(), { agentId: id, model }, deps.callGateway);
  } catch (error) {
    return { ok: false, errors: [formatErrorMessage(error)] };
  }
}

export function workflowRosterPrompt(manifest: SquadManifest, registry: PanelActionDeps["registry"]): string {
  const roster = listFirstClassMembers(manifest).map(({ id, tier, role, domain, delegates, tools, skills }) =>
    ({ id, tier, role, domain, delegates, tools, skills }));
  const profiles = manifest.ephemerals.map(({ id, purpose, owner, memory }) => ({ id, purpose, owner, memory }));
  const shared = listSharedMembers(manifest).filter((ref) => authorizedSharedHome(registry, manifest, ref.id));
  return [
    `Standing members: ${JSON.stringify(roster)}`,
    ...(shared.length ? [`Authorized shared standing members: ${JSON.stringify(shared)}`] : []),
    ...(profiles.length ? [
      `Ephemeral profiles: ${JSON.stringify(profiles)}`,
      'Use "ephemeral" only when needed. Its owner must run the step. Set ephemeralMode to "context" only to consult private notes.',
    ] : []),
    "Honor assigned owners. Match each unassigned step to a standing runner by domain, skills and access. Coordinator status alone confers no specialist expertise.",
    "Plan from the project brief and prior results. Show each delegated task as a workflow step with one owner, an output and a check.",
    "Include a review or verify the result against the brief in the delivery step. Record evidence before delivery.",
    "Run independent work in parallel within configured limits. Each input must match a durable output from a direct dependency in needs.",
    `Optional priority values are ${SQUAD_CARD_PRIORITIES.map((value) => JSON.stringify(value)).join(", ")}. Omit unset fields.`,
    "Keep the owner's check with the work. Avoid duplicate reviews, invented cutoffs and repeated context. Reconcile uncertain actions before retrying.",
    "Preserve configured decisions. Add an approval only when explicitly requested by the operator.",
    "",
  ].join("\n");
}

/** A design turn can outlast a change to the roster or the selected project. */
export function validateDesignReply(
  deps: WorkflowDesignDeps,
  manifest: SquadManifest,
  draft: SquadWorkflow,
  projectId = draft.project,
): WorkflowProposalValidation {
  const latest = deps.getManifest();
  if (!latest || latest.id !== manifest.id || latest.coordinator.id !== manifest.coordinator.id) {
    return { ok: false, errors: ["The squad or its coordinator changed during workflow design. Ask again."] };
  }
  if (projectId) {
    const before = listProjects(manifest).find((project) => project.id === projectId);
    const after = listProjects(latest).find((project) => project.id === projectId);
    if (!before || !after || before.path !== after.path || before.isolate !== after.isolate) {
      return { ok: false, errors: [`Project ${projectId} changed during workflow design. Review the project and ask again.`] };
    }
  }
  return validateWorkflowProposal(latest, draft, deps.readHostConfig?.(), deps.registry);
}

/** Runs one coordinator/model JSON design request with local-route preflight and session tracking. */
export async function askWorkflowDesignJson(
  deps: WorkflowDesignDeps,
  manifest: SquadManifest,
  prompt: string,
  model?: string,
): Promise<
  | { ok: true; data: SquadWorkflow; session: { sessionKey?: string } }
  | { ok: false; result: PanelActionResult }
> {
  const request = { agentId: manifest.coordinator.id, prompt, schema: workflowProposalSchema };
  const failure = await designRouteFailure(deps, manifest, model);
  if (failure) return { ok: false, result: failure };
  const result = model
    ? await askModelForJson(deps.run, { ...request, model, modelRouting: manifest.modelRouting })
    : await askAgentForJson({ run: deps.run, callGateway: deps.callGateway }, { ...request, squadId: manifest.id, purpose: "design" });
  const session = "sessionKey" in result && typeof result.sessionKey === "string" ? { sessionKey: result.sessionKey } : {};
  if (!result.ok) {
    return { ok: false, result: { ok: false, errors: result.errors, ...session } };
  }
  return { ok: true, data: result.data, session };
}

function summarizeExistingWorkflow(workflow: SquadWorkflow) {
  return {
    id: workflow.id,
    ...(workflow.name ? { name: workflow.name } : {}),
    ...(workflow.goal ? { goal: workflow.goal } : {}),
    ...(workflow.project ? { project: workflow.project } : {}),
    ...(workflow.dir ? { dir: workflow.dir } : {}),
    steps: workflow.steps.map((step) => ({
      id: step.id,
      title: step.title,
      runner: step.runner,
      ...(step.ephemeral ? { ephemeral: step.ephemeral } : {}),
      ...(step.needs?.length ? { needs: step.needs } : {}),
      ...(step.inputs?.length ? { inputs: step.inputs } : {}),
      ...(step.outputs?.length ? { outputs: step.outputs } : {}),
      ...(step.check ? { check: step.check } : {}),
      ...(step.approval ? { approval: step.approval } : {}),
    })),
  };
}

/** Formats existing squad workflows and in-place evolution instructions for `workflow-propose`. */
export function existingWorkflowsPrompt(manifest: SquadManifest, targetWorkflowId?: string): string {
  const workflows = listWorkflows(manifest);
  if (!workflows.length) return "";
  const lines = [`Existing squad workflows: ${JSON.stringify(workflows.map(summarizeExistingWorkflow))}`];
  if (targetWorkflowId && targetWorkflowId !== "__new__") {
    lines.push(
      `Update existing workflow ${JSON.stringify(targetWorkflowId)} in place: return "id": ${JSON.stringify(targetWorkflowId)} with the complete updated steps array, preserving valid existing step IDs, handoffs, and any approval gates unless explicitly changed, and adding or updating the requested nodes.`,
    );
  } else if (targetWorkflowId === "__new__") {
    lines.push("Create a NEW workflow with a distinct lower-kebab id that does not collide with any existing workflow id listed above.");
  } else {
    lines.push(
      "PREFER UPDATING AN EXISTING WORKFLOW IN PLACE: If this goal adds a node/step to, modifies, or overlaps an existing workflow listed above, return that existing workflow's EXACT `id` with the complete updated `steps` array rather than inventing a duplicate workflow. Mint a new `id` ONLY if the goal is a genuinely separate workflow with a distinct purpose — NEVER create per-run, shift-stamped, or date-stamped workflows.",
    );
  }
  return `${lines.join("\n")}\n\n`;
}

/** Discards one stale or corrupt Lobster checkpoint file once no active Lobster process is running. */
export async function runWorkflowLobsterDiscardCheckpoint(
  _deps: PanelActionDeps,
  manifest: SquadManifest,
  args: Record<string, unknown>,
): Promise<PanelActionResult> {
  if (args.confirm !== true) {
    return { ok: false, errors: ["workflow-lobster-discard-checkpoint needs confirm: true"] };
  }
  const checkpointFile = str(args.checkpointFile)?.trim();
  if (!checkpointFile || !CHECKPOINT_FILE_RE.test(checkpointFile) || checkpointFile.includes("..")) {
    return { ok: false, errors: ["workflow-lobster-discard-checkpoint needs a valid checkpointFile (*.json)"] };
  }
  const stateDir = squadLobsterStateDir(manifest.id);
  const file = path.join(stateDir, "checkpoints", checkpointFile);
  try {
    return await withLobsterCheckpointWrite(file, async () => {
      const activeDir = path.join(stateDir, "active");
      const activeFiles = await fs.readdir(activeDir).catch((error: NodeJS.ErrnoException) => error.code === "ENOENT" ? [] : null);
      if (!activeFiles) return { ok: false, errors: [ACTIVE_PROCESS_WAIT_ERROR] };
      for (const name of activeFiles) {
        if (!name.endsWith(".json")) continue;
        const marker = await readLobsterActiveMarker(path.join(activeDir, name));
        if (marker === undefined) continue;
        if (!marker || marker.squadId !== manifest.id || !executionOwnerExited(marker)) {
          return { ok: false, errors: [ACTIVE_PROCESS_WAIT_ERROR] };
        }
      }
      const checkpoint = parseLobsterCheckpoint(await readLobsterJson(file));
      if (checkpoint?.squadId === manifest.id) {
        return { ok: false, errors: ["This Lobster checkpoint is awaiting approval. Approve or cancel the workflow run before continuing."] };
      }
      await fs.rm(file, { force: true });
      return { ok: true, discarded: checkpointFile };
    });
  } catch (error) {
    return { ok: false, errors: [formatErrorMessage(error)] };
  }
}

async function scanDurableFiles(rootDir: string): Promise<string[]> {
  const collected: string[] = [];
  async function walk(dir: string, prefix: string, depth: number): Promise<void> {
    if (collected.length >= MAX_SCAN_ENTRIES) return;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => null);
    if (!entries) return;
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (collected.length >= MAX_SCAN_ENTRIES) break;
      if (entry.isSymbolicLink()) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (IGNORED_SCAN_DIRS.has(entry.name)) continue;
        if (depth < MAX_SCAN_DEPTH) {
          await walk(path.join(dir, entry.name), rel, depth + 1);
        }
      } else if (entry.isFile()) {
        collected.push(rel);
      }
    }
  }
  await walk(path.resolve(rootDir), "", 0);
  return collected;
}

export function finishWorkflowPathRepair(
  deps: WorkflowDesignDeps,
  manifest: SquadManifest,
  current: SquadWorkflow,
  reply: SquadWorkflow,
): WorkflowProposalValidation {
  const revised = new Map(reply.steps.map((step) => [step.id, step]));
  if (reply.steps.length !== current.steps.length || current.steps.some((step) => !revised.has(step.id))) {
    return { ok: false, errors: ["Path repair must preserve the existing workflow steps."] };
  }
  const { dir: originalDir, ...base } = current;
  const dir = reply.dir ?? (originalDir && !isTemporaryPath(originalDir) ? originalDir : undefined);
  const draft = {
    ...base,
    ...(dir ? { dir } : {}),
    steps: current.steps.map(({ inputs: _inputs, outputs: _outputs, notes: _notes, check: _check, ...step }) => {
      const { inputs, outputs, notes, check } = revised.get(step.id)!;
      return { ...step, ...(inputs ? { inputs } : {}), ...(outputs ? { outputs } : {}), ...(notes ? { notes } : {}), ...(check ? { check } : {}) };
    }),
  };
  const checked = validateDesignReply(deps, manifest, draft);
  if (!checked.ok) return checked;
  const handoffError = repairHandoffError(manifest, current, checked.workflow);
  if (handoffError) return { ok: false, errors: [handoffError] };
  const remaining = workflowTemporaryNoteIssues(manifest, checked.workflow);
  return remaining.length ? { ok: false, errors: remaining.map(({ message }) => message) } : checked;
}

/** Mechanical temporary-path detection + on-disk scan followed by coordinator/LLM repair proposal. */
export async function runWorkflowRepairPaths(
  deps: WorkflowDesignDeps,
  manifest: SquadManifest,
  args: Record<string, unknown>,
  model?: string,
): Promise<PanelActionResult> {
  const requestedId = str(args.workflowId)?.trim();
  const workflows = listWorkflows(manifest);
  const tmpFindings = runSquadDoctor(manifest).findings.filter(
    (finding) => finding.code === "workflow-tmp-path" || finding.code === "workflow-tmp-note-ref",
  );
  const affected = workflows
    .map((workflow, index) => ({ workflow, index }))
    .filter(({ index }) => tmpFindings.some((finding) => finding.path?.startsWith(`workflows.${index}.`)));
  const target = requestedId && requestedId !== "*"
    ? affected.find(({ workflow }) => workflow.id === requestedId)
    : affected[0];
  if (!target) {
    if (tmpFindings.some((finding) => finding.path === "workflowsDir")) {
      return { ok: false, errors: ["Link a durable Workflows folder in squad settings before repairing individual workflows."] };
    }
    return { ok: false, errors: ["No workflows with temporary paths were found."] };
  }
  const { workflow, index: wfIndex } = target;
  const remainingWorkflowIds = affected
    .filter(({ workflow: other }) => other.id !== workflow.id)
    .map(({ workflow: other }) => other.id);
  const workflowFindings = tmpFindings.filter(
    (finding) => finding.path === "workflowsDir" || finding.path?.startsWith(`workflows.${wfIndex}.`),
  );

  const durableRoot = manifest.workflowsDir && !isTemporaryPath(manifest.workflowsDir)
    ? path.resolve(manifest.workflowsDir)
    : path.join(path.resolve(manifest.sharedDir), "workflows");
  const durableWorkflowDir = workflow.dir && !isTemporaryPath(workflow.dir)
    ? path.resolve(workflow.dir)
    : path.join(durableRoot, workflow.id);
  const workflowDir = resolveWorkflowDir(manifest, workflow);
  const project = workflow.project ? listProjects(manifest).find((entry) => entry.id === workflow.project) : undefined;
  const [workflowFiles, durableFiles, sharedFiles, projectFiles] = await Promise.all([
    scanDurableFiles(workflowDir),
    durableWorkflowDir !== workflowDir ? scanDurableFiles(durableWorkflowDir) : Promise.resolve([]),
    scanDurableFiles(manifest.sharedDir),
    project?.path ? scanDurableFiles(project.path) : Promise.resolve([]),
  ]);

  const prompt =
    `Repair all temporary paths in workflow ${JSON.stringify(workflow.id)} for squad ${JSON.stringify(manifest.id)}.\n\n` +
    `Current workflow JSON:\n${JSON.stringify(workflow)}\n\n` +
    `Mechanical temporary-path findings:\n${JSON.stringify(workflowFindings.map(({ code, severity, path: p, message }) => ({ code, severity, path: p, message })))}\n\n` +
    `Durable workflow folder layout: ${durableWorkflowDir}/{briefs,inputs,runs}/\n` +
    `Existing files in durable workflow folder (${durableWorkflowDir}): ${JSON.stringify(workflowDir === durableWorkflowDir ? workflowFiles : durableFiles)}\n` +
    (workflowDir !== durableWorkflowDir ? `Existing files in current workflow folder (${workflowDir}): ${JSON.stringify(workflowFiles)}\n` : "") +
    `Existing files in sharedDir (${manifest.sharedDir}): ${JSON.stringify(sharedFiles)}\n` +
    (project ? `Existing files in project ${JSON.stringify(project.id)} (${project.path}): ${JSON.stringify(projectFiles)}\n\n` : "\n") +
    workflowRosterPrompt(manifest, deps.registry) +
    `Instructions:\n` +
    `- Rewrite all tmp, .tmp, /tmp, /var/tmp, or /private/tmp paths in dir, inputs, outputs, notes, and check to durable paths (briefs/, inputs/, runs/ relative to the workflow folder).\n` +
    `- Match existing durable files on disk where applicable, and drop inputs entries that were transient scratch files rather than real static prerequisites.\n` +
    `- Keep every producer -> consumer outputs -> inputs pair aligned.\n` +
    `- Omit dir if it was temporary (or set a durable absolute dir outside privateRoot), and preserve "id": ${JSON.stringify(workflow.id)} and all existing approval prompts.\n` +
    `- Reply with one JSON object representing the FULL updated workflow.`;

  const ask = await askWorkflowDesignJson(deps, manifest, prompt, model);
  if (!ask.ok) return ask.result;

  const checked = finishWorkflowPathRepair(deps, manifest, workflow, ask.data);
  if (!checked.ok) return { ...checked, ...ask.session };
  return {
    ok: true,
    proposal: checked.workflow,
    workflowId: workflow.id,
    editing: true,
    sourceRevision: workflowRevision(workflow),
    remainingWorkflowIds,
    ...ask.session,
  };
}
