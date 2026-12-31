// Bidirectional Squad <-> Swarm sync. Export writes a run directory under `<sharedDir>/swarms/<runId>/`
// (plan, workers, profiles, brief, board); ingest reads it back — the plan plus the board
// transcript — and folds it into thread, worker and step status and the screenshot timeline.
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { z } from "zod";
import { memberFolder, type MemberFolder } from "../host/member/member-folder.js";
import { listWorkflows, type SquadManifest, type SquadWorkflow } from "../manifest/squad-manifest.js";
import { fail, type Failure } from "../values.js";
import { workflowRevision } from "../workflow/workflow-run.js";
import { approvalRestrictedSteps, foldSwarmBoard, parseBoardTranscript, swarmPrerequisitesComplete, type SwarmBoardState } from "./swarm-board.js";
import { renderSwarmBrief } from "./swarm-brief.js";
import { isSafeRunId, resolveSwarmRunDir, resolveSwarmRunReference, SWARM_DIR_NAME } from "./swarm-paths.js";
import { compileSwarmBundle, SWARM_PLAN_SCHEMA, type SwarmBundle, type SwarmPlan, type SwarmWorker } from "./swarm-plan.js";

export const SWARM_STATE_SCHEMA = "swarm-state-v1";
export const SWARM_FILES = { plan: "plan.json", workers: "workers.json", profiles: "profiles.json", brief: "brief.md", events: "events.jsonl", state: "state.json" } as const;
const MAX_FILE_BYTES = 5 * 1024 * 1024;

export type SwarmRunFiles = { runDir: string; plan: string; workers: string; profiles: string; brief: string; events: string };

export type SwarmLaunchSummary = {
  lead: string;
  workers: { name: string; kind: string; model?: string; workspace: string }[];
  threads: number;
  steps: number;
  verifier?: string;
  monitor?: string;
  approvalSteps: string[];
};

export type ExportSwarmOptions = { runId?: string; monitor?: boolean; now?: () => Date };

export type ExportSwarmResult =
  | { ok: true; runId: string; runDir: string; files: SwarmRunFiles; bundle: SwarmBundle; launch: SwarmLaunchSummary; warnings: string[] }
  | { ok: false; errors: string[] };

export function defaultSwarmRunId(workflowId: string, now: Date = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "z").toLowerCase();
  return `${workflowId.slice(0, 40).replace(/-+$/, "")}-${stamp}`;
}

export function summarizeLaunch(bundle: SwarmBundle): SwarmLaunchSummary {
  const find = (kind: string) => bundle.workers.find((worker) => worker.kind === kind)?.name;
  const verifier = find("verifier");
  const monitor = find("monitor");
  return {
    lead: bundle.plan.lead,
    workers: bundle.workers.map((worker) => ({ name: worker.name, kind: worker.kind, ...(worker.model ? { model: worker.model } : {}), workspace: worker.workspace })),
    threads: bundle.plan.threads.length,
    steps: bundle.plan.steps.length,
    ...(verifier ? { verifier } : {}),
    ...(monitor ? { monitor } : {}),
    approvalSteps: bundle.approvalSteps,
  };
}

/** Compiles the workflow and writes a fresh run directory. Never overwrites an existing run. */
export async function exportSquadSwarmBundle(
  manifest: SquadManifest,
  workflow: SquadWorkflow | undefined,
  options: ExportSwarmOptions = {},
): Promise<ExportSwarmResult> {
  const now = options.now?.() ?? new Date();
  const runId = options.runId ?? defaultSwarmRunId(workflow?.id ?? manifest.id, now);
  const target = resolveSwarmRunDir(manifest.sharedDir, runId);
  if (!target.ok) return target;
  const compiled = compileSwarmBundle(manifest, workflow, { runId, ...(options.monitor ? { monitor: true } : {}) });
  if (!compiled.ok) return compiled;
  const { bundle } = compiled;
  bundle.plan.createdAt = now.toISOString();
  const files: SwarmRunFiles = {
    runDir: target.path,
    plan: path.join(target.path, SWARM_FILES.plan),
    workers: path.join(target.path, SWARM_FILES.workers),
    profiles: path.join(target.path, SWARM_FILES.profiles),
    brief: path.join(target.path, SWARM_FILES.brief),
    events: path.join(target.path, SWARM_FILES.events),
  };
  try {
    await mkdir(manifest.sharedDir, { recursive: true });
    const folder = await memberFolder(manifest.sharedDir);
    const runDir = `${SWARM_DIR_NAME}/${runId}`;
    const staging = `${SWARM_DIR_NAME}/.export-${randomUUID()}`;
    const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
    await folder.mkdir(staging);
    try {
      await folder.write(`${staging}/${SWARM_FILES.plan}`, json(bundle.plan), { overwrite: false });
      await folder.write(`${staging}/${SWARM_FILES.workers}`, json({ schema: SWARM_PLAN_SCHEMA, workers: bundle.workers }), { overwrite: false });
      await folder.write(`${staging}/${SWARM_FILES.profiles}`, json({ schema: SWARM_PLAN_SCHEMA, profiles: bundle.profiles }), { overwrite: false });
      await folder.write(`${staging}/${SWARM_FILES.brief}`, renderSwarmBrief(bundle), { overwrite: false });
      await folder.write(`${staging}/${SWARM_FILES.events}`, `${JSON.stringify({
        seq: 1,
        kind: "initialization",
        agent: bundle.plan.lead,
        text: `Initialized swarm brief for ${bundle.plan.goal.title}.`,
        time: bundle.plan.createdAt,
      })}\n`, { overwrite: false });
      await folder.move(staging, runDir, { overwrite: false });
    } catch (error) {
      await folder.remove(staging, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { ok: false, errors: [code === "already-exists" ? `swarm run ${JSON.stringify(runId)} already exists; pick another run id` : `could not write the swarm bundle: ${formatErrorMessage(error)}`] };
  }
  return { ok: true, runId, runDir: target.path, files, bundle, launch: summarizeLaunch(bundle), warnings: bundle.warnings };
}

const workerSchema = z.object({
  name: z.string().min(1),
  kind: z.enum(["lead", "specialist", "profile", "verifier", "monitor"]),
  role: z.string().optional(),
  model: z.string().optional(),
  workspace: z.enum(["share", "branch", "inherit"]).optional(),
}).passthrough();

const planSchema = z.object({
  schema: z.literal(SWARM_PLAN_SCHEMA),
  squadId: z.string().min(1),
  workflowId: z.string().min(1).optional(),
  workflowRevision: z.string().optional(),
  runId: z.string().min(1),
  lead: z.string().min(1),
  createdAt: z.string().optional(),
  goal: z.object({ title: z.string(), line: z.string() }),
  tasks: z.record(z.string(), z.string()),
  threads: z.array(z.object({ id: z.string(), title: z.string(), goal: z.string(), tasks: z.array(z.string()), domain: z.string().optional() })),
  steps: z.array(z.object({
    id: z.string(), title: z.string(), worker: z.string(), thread: z.string(), needs: z.array(z.string()),
    launchedBy: z.string().optional(), approval: z.string().optional(), check: z.string().optional(),
  })),
});

export type SwarmRunState = SwarmBoardState & {
  runDir: string;
  runId: string;
  squadId: string;
  workflowId?: string;
  lead: string;
  goal: { title: string; line: string };
  messageCount: number;
  skippedEvents: number;
  plan: SwarmPlan;
  rosterWorkers: { name: string; kind: string; role?: string; model?: string; workspace?: string }[];
};

export type ReadSwarmOptions = {
  /** Extra directories a board-reported screenshot may live in, beside the run directory. */
  artifactDirs?: readonly string[];
  mounts?: readonly { from: string; to: string }[];
};

type Loaded = { ok: true; text: string } | (Failure & { missing: boolean });

/** Reads one regular file inside the run directory: no symlinks, no oversized files. */
async function readRunFile(folder: MemberFolder, runId: string, name: string): Promise<Loaded> {
  try {
    return { ok: true, text: await folder.readText(`${SWARM_DIR_NAME}/${runId}/${name}`, { maxBytes: MAX_FILE_BYTES }) };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { ...fail(`could not read ${name}: ${formatErrorMessage(error)}`), missing: code === "ENOENT" || code === "not-found" };
  }
}

function parseJsonFile<T>(loaded: Loaded & { ok: true }, name: string, schema: z.ZodType<T>): { ok: true; value: T } | Failure {
  let raw: unknown;
  try {
    raw = JSON.parse(loaded.text);
  } catch (error) {
    return fail(`${name} is not valid JSON: ${formatErrorMessage(error)}`);
  }
  const parsed = schema.safeParse(raw);
  if (parsed.success) return { ok: true, value: parsed.data };
  return fail(`${name} is not a valid ${SWARM_PLAN_SCHEMA} file: ${parsed.error.issues.slice(0, 3).map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`).join("; ")}`);
}

/** Reads `plan.json`, `workers.json` and `events.jsonl` from a run directory and folds the board into state. */
export async function readSwarmState(sharedDir: string, run: string, options: ReadSwarmOptions = {}): Promise<{ ok: true; state: SwarmRunState } | { ok: false; errors: string[] }> {
  const dir = resolveSwarmRunReference(sharedDir, run);
  if (!dir.ok) return dir;
  const runDir = dir.path;
  const runId = path.basename(runDir);
  const folder = await memberFolder(sharedDir).catch(() => undefined);
  if (!folder) return { ok: false, errors: ["could not open the squad's shared directory"] };
  const [planFile, workersFile, eventsFile] = await Promise.all([
    readRunFile(folder, runId, SWARM_FILES.plan),
    readRunFile(folder, runId, SWARM_FILES.workers),
    readRunFile(folder, runId, SWARM_FILES.events),
  ]);
  if (!planFile.ok) return planFile.missing ? fail("plan.json is missing; export a swarm bundle first") : fail(...planFile.errors);
  const plan = parseJsonFile(planFile, SWARM_FILES.plan, planSchema);
  if (!plan.ok) return plan;

  const warnings: string[] = [];
  if (plan.value.runId !== runId) return { ok: false, errors: ["plan run id differs from its directory name"] };
  let roster: SwarmRunState["rosterWorkers"];
  if (workersFile.ok) {
    const workers = parseJsonFile(workersFile, SWARM_FILES.workers, z.object({ workers: z.array(workerSchema) }));
    if (!workers.ok) return workers;
    roster = workers.value.workers.map((worker) => ({ name: worker.name, kind: worker.kind, ...(worker.role ? { role: worker.role } : {}), ...(worker.model ? { model: worker.model } : {}), ...(worker.workspace ? { workspace: worker.workspace } : {}) }));
  } else if (workersFile.missing) {
    warnings.push("workers.json is missing; the roster was derived from the plan");
    const names = [...new Set([plan.value.lead, ...Object.keys(plan.value.tasks), ...plan.value.steps.map((step) => step.worker)])];
    roster = names.map((name) => ({ name, kind: name === plan.value.lead ? "lead" : name === "verifier" ? "verifier" : name === "monitor" ? "monitor" : "specialist" }));
  } else {
    return fail(...workersFile.errors);
  }

  if (!eventsFile.ok && !eventsFile.missing) return fail(...eventsFile.errors);
  const transcript = eventsFile.ok ? parseBoardTranscript(eventsFile.text) : { messages: [], skipped: 0 };
  if (!eventsFile.ok) warnings.push("events.jsonl is missing; no board activity yet");
  if (transcript.skipped) warnings.push(`${transcript.skipped} board line(s) were not valid messages and were skipped`);

  const board = foldSwarmBoard(plan.value, roster as Pick<SwarmWorker, "name" | "kind">[], transcript.messages, {
    runDir,
    artifactRoots: [runDir, ...(options.artifactDirs ?? [])],
    ...(options.mounts ? { mounts: options.mounts } : {}),
  });
  return {
    ok: true,
    state: {
      ...board,
      warnings: [...warnings, ...board.warnings],
      runDir, runId: plan.value.runId, squadId: plan.value.squadId, lead: plan.value.lead,
      ...(plan.value.workflowId ? { workflowId: plan.value.workflowId } : {}),
      goal: plan.value.goal, messageCount: transcript.messages.filter((message) => message.kind !== "initialization").length,
      skippedEvents: transcript.skipped, plan: plan.value, rosterWorkers: roster,
    },
  };
}

export type SwarmSquadSync = {
  workflowId?: string;
  completedSteps: string[];
  blockedSteps: string[];
  activeSteps: string[];
  pendingApprovals: { stepId: string; prompt: string }[];
};

export type IngestSwarmOptions = { persist?: boolean; now?: () => Date };

export type IngestSwarmResult =
  | { ok: true; state: SwarmRunState; squad: SwarmSquadSync; warnings: string[]; statePath?: string }
  | { ok: false; errors: string[] };

/** Historical runs remain readable. Only a matching workflow can receive their results. */
export function swarmSyncIssue(manifest: SquadManifest, plan: SwarmPlan): string | undefined {
  if (plan.squadId !== manifest.id) return `this run belongs to squad ${JSON.stringify(plan.squadId)}, not ${JSON.stringify(manifest.id)}`;
  if (!plan.workflowId) {
    if (!plan.steps.length && !plan.workflowRevision) return;
    return "This run has no workflow ID. Export the workflow again.";
  }
  const workflow = listWorkflows(manifest).find(entry => entry.id === plan.workflowId);
  if (!workflow) return `squad ${manifest.id} has no workflow ${JSON.stringify(plan.workflowId)}`;
  if (plan.workflowRevision !== workflowRevision(workflow)) {
    return `This run does not match the saved revision of ${workflow.id}. Export the workflow again.`;
  }
}

export function readSquadSwarmState(manifest: SquadManifest, run: string) {
  return readSwarmState(manifest.sharedDir, run, {
    artifactDirs: [manifest.sharedDir],
    mounts: [{ from: manifest.sharedMount, to: manifest.sharedDir }],
  });
}

/** Reads a run and maps it back onto the squad's workflow: which steps finished, are blocked, or await approval. */
export async function ingestSwarmRun(manifest: SquadManifest, runDirInput: string, options: IngestSwarmOptions = {}): Promise<IngestSwarmResult> {
  const read = await readSquadSwarmState(manifest, runDirInput);
  if (!read.ok) return read;
  const { state } = read;
  const issue = swarmSyncIssue(manifest, state.plan);
  if (issue) return { ok: false, errors: [issue] };
  const workflow = state.workflowId ? listWorkflows(manifest).find((entry) => entry.id === state.workflowId) : undefined;

  const warnings = [...state.warnings];
  const workflowSteps = workflow?.steps ?? [];
  const known = new Set(workflowSteps.map((step) => step.id));
  for (const step of state.steps) if (workflow && !known.has(step.id)) warnings.push(`plan step ${JSON.stringify(step.id)} is not in workflow ${workflow.id} any more`);
  const planned = new Set(state.steps.map((step) => step.id));
  for (const id of known) if (!planned.has(id)) warnings.push(`workflow step ${JSON.stringify(id)} is not in this run's plan`);

  const inWorkflow = state.steps.filter((step) => known.has(step.id));
  const approvalRestricted = approvalRestrictedSteps(workflowSteps);
  const reportedDone = inWorkflow.filter((step) => step.status === "done" && !approvalRestricted.has(step.id)).map((step) => step.id);
  const prerequisitesComplete = swarmPrerequisitesComplete(workflowSteps, new Set(reportedDone));
  const completedSteps = reportedDone.filter(prerequisitesComplete);
  const awaitingApproval = new Set(inWorkflow.filter((step) => step.awaitingApproval).map((step) => step.id));
  const squad: SwarmSquadSync = {
    ...(workflow ? { workflowId: workflow.id } : {}),
    completedSteps,
    blockedSteps: inWorkflow.filter((step) => step.status === "blocked").map((step) => step.id),
    activeSteps: inWorkflow.filter((step) => step.status === "working").map((step) => step.id),
    pendingApprovals: workflowSteps.flatMap((step) => step.approval && awaitingApproval.has(step.id) && prerequisitesComplete(step.id)
      ? [{ stepId: step.id, prompt: step.approval.prompt }]
      : []),
  };
  const result: IngestSwarmResult = { ok: true, state, squad, warnings };
  if (options.persist) {
    const written = await persistSwarmState(manifest.sharedDir, state, squad, options.now?.() ?? new Date());
    if (!written.ok) return written;
    result.statePath = written.path;
  }
  return result;
}

async function persistSwarmState(sharedDir: string, state: SwarmRunState, squad: SwarmSquadSync, now: Date): Promise<{ ok: true; path: string } | { ok: false; errors: string[] }> {
  const target = path.join(state.runDir, SWARM_FILES.state);
  const { plan: _plan, feed: _feed, rosterWorkers: _roster, ...summary } = state;
  try {
    const folder = await memberFolder(sharedDir);
    await folder.write(`${SWARM_DIR_NAME}/${state.runId}/${SWARM_FILES.state}`, `${JSON.stringify({ schema: SWARM_STATE_SCHEMA, syncedAt: now.toISOString(), ...summary, squad }, null, 2)}\n`);
    return { ok: true, path: target };
  } catch (error) {
    return { ok: false, errors: [`could not save swarm state: ${formatErrorMessage(error)}`] };
  }
}

export type SwarmRunSummary = { runId: string; runDir: string; workflowId?: string; goal?: string; synced: boolean };

async function readRunSummary(folder: MemberFolder, runId: string) {
  const planFile = await readRunFile(folder, runId, SWARM_FILES.plan);
  if (!planFile.ok) return;
  const plan = parseJsonFile(planFile, SWARM_FILES.plan, planSchema);
  if (!plan.ok || plan.value.runId !== runId) return;
  const state = await folder.stat(`${SWARM_DIR_NAME}/${runId}/${SWARM_FILES.state}`).catch(() => undefined);
  const { squadId, workflowId, goal, createdAt } = plan.value;
  const synced = state?.isFile === true && !state.isSymbolicLink;
  return { runId, squadId, workflowId, goal, createdAt, synced, updatedAt: synced ? state.mtimeMs : Date.parse(createdAt ?? "") || 0 };
}

/** Bound concurrent plan reads. Listing never reads transcripts or worker files. */
export async function readSwarmRunIndex(folder: MemberFolder) {
  const entries = await folder.list(SWARM_DIR_NAME, { withFileTypes: true }).catch(() => []);
  const eligible = entries.filter(entry => entry.isDirectory && !entry.isSymbolicLink && isSafeRunId(entry.name));
  const runs = [];
  for (let i = 0; i < eligible.length; i += 4) {
    const batch = await Promise.all(eligible.slice(i, i + 4).map(entry => readRunSummary(folder, entry.name)));
    for (const summary of batch) if (summary) runs.push(summary);
  }
  return runs;
}

export async function listSwarmRuns(sharedDir: string): Promise<SwarmRunSummary[]> {
  const folder = await memberFolder(sharedDir).catch(() => undefined);
  if (!folder) return [];
  const runs = await readSwarmRunIndex(folder);
  return runs.map(({ runId, workflowId, goal, synced }) => ({
    runId, runDir: path.join(folder.rootDir, SWARM_DIR_NAME, runId),
    ...(workflowId ? { workflowId } : {}),
    goal: goal.title, synced,
  })).sort((a, b) => a.runId.localeCompare(b.runId));
}
