import fs from "node:fs/promises";
import path from "node:path";
import { resolveStateDir } from "../../../api.js";
import { listProjects, type SquadManifest, type SquadWorkflow } from "../../manifest/squad-manifest.js";
import { atomicWrite, withWriteLock } from "../../memory/fact-file.js";
import { executionOwnerExited } from "../../runners/execution-owner.js";
import { workflowCardKey, workflowRevision } from "../workflow-run.js";

export const DEFAULT_STEP_TIMEOUT_SECONDS = 600;
export const DIRECT_INTERRUPTED_MESSAGE = "The run stopped before its result was recorded. Review its agent sessions before starting again.";
export const SAFE_RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const OWNER_ONLY = { mode: 0o600, dirMode: 0o700 } as const;

export type DirectStepState = {
  status: "done" | "failed" | "skipped";
  runner: string;
  sessionKey?: string;
  text?: string;
  error?: string;
  durationMs?: number;
};

export type DirectPendingApproval = { stepId: string; title: string; prompt: string; runner: string };
export type DirectRunIdentity = { workflowId: string; runId: string; run: number };
export type DirectActiveRun = DirectRunIdentity & {
  status: "running" | "needs_approval" | "interrupted";
  revision: string;
};
export type SavedDirectApproval = DirectPendingApproval & DirectRunIdentity & { stale: boolean; requestedAt: number; cardId?: string };

export type DirectWorkflowRunState = DirectRunIdentity & {
  squadId: string;
  revision: string;
  projectPath?: string;
  status: "running" | "needs_approval" | "interrupted" | "ok" | "failed" | "cancelled";
  /** This run started without a board and has no mirrors to update. */
  mirrorBoard?: false;
  ownerPid: number;
  ownerStartedAt: number;
  approvedSteps: string[];
  pendingApproval?: DirectPendingApproval;
  steps: Record<string, DirectStepState>;
  createdAt: number;
  updatedAt: number;
};

export function directRunsDir(squadId: string, stateDir?: string): string {
  return path.join(stateDir ?? path.join(resolveStateDir(), "clawsquads", "direct"), squadId);
}

const historyDir = (dir: string) => path.join(dir, "history");
export const runStatePath = (squadId: string, runId: string, stateDir?: string) =>
  path.join(directRunsDir(squadId, stateDir), `${runId}.json`);
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

async function runFiles(dir: string): Promise<string[]> {
  try {
    return (await fs.readdir(dir)).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5));
  } catch (error) {
    if (missing(error)) return [];
    throw error;
  }
}

function runIdentity(runId: string): DirectRunIdentity | undefined {
  const split = runId.lastIndexOf("-r");
  if (split <= 0) return undefined;
  const suffix = runId.slice(split + 2);
  const run = Number(suffix);
  if (!Number.isSafeInteger(run) || run < 1 || String(run) !== suffix) return undefined;
  return { runId, workflowId: runId.slice(0, split), run };
}

/** Always list active runs before history so a concurrent archive move cannot hide a run. */
async function latestRunNumbers(dir: string, active: readonly string[]): Promise<Map<string, number>> {
  const latest = new Map<string, number>();
  for (const files of [active, await runFiles(historyDir(dir))]) {
    for (const id of files) {
      const identity = runIdentity(id);
      if (identity && identity.run > (latest.get(identity.workflowId) ?? 0)) latest.set(identity.workflowId, identity.run);
    }
  }
  return latest;
}

export async function latestDirectRunNumber(squadId: string, workflowId: string, stateDir?: string): Promise<number> {
  const dir = directRunsDir(squadId, stateDir);
  return (await latestRunNumbers(dir, await runFiles(dir))).get(workflowId) ?? 0;
}

async function readRunFile(file: string, squadId: string, runId: string): Promise<DirectWorkflowRunState | undefined> {
  try {
    const state = JSON.parse(await fs.readFile(file, "utf8")) as DirectWorkflowRunState;
    const identity = runIdentity(runId);
    if (!identity || state?.squadId !== squadId || state.runId !== runId || state.workflowId !== identity.workflowId ||
        state.run !== identity.run || !(terminal(state) || state.status === "running" || state.status === "interrupted" ||
          (state.status === "needs_approval" && state.pendingApproval?.stepId))) {
      throw new Error(`Invalid Direct checkpoint ${runId}.`);
    }
    return state;
  } catch (error) {
    if (missing(error)) return undefined;
    throw error;
  }
}

export async function loadDirectWorkflowRun(squadId: string, runId: string, stateDir?: string): Promise<DirectWorkflowRunState | undefined> {
  if (!SAFE_RUN_ID_RE.test(runId)) return undefined;
  const active = runStatePath(squadId, runId, stateDir);
  return (await readRunFile(active, squadId, runId)) ?? readRunFile(path.join(historyDir(path.dirname(active)), path.basename(active)), squadId, runId);
}

function terminal(state: DirectWorkflowRunState): boolean {
  return state.status === "ok" || state.status === "failed" || state.status === "cancelled";
}

async function archiveRunFile(file: string): Promise<void> {
  const history = historyDir(path.dirname(file));
  // The terminal snapshot is already durable. A failed move can be retried by a later read.
  try {
    await fs.mkdir(history, { recursive: true, mode: OWNER_ONLY.dirMode });
    await fs.rename(file, path.join(history, path.basename(file)));
  } catch {
    // Keep the state in the original directory.
  }
}

export async function saveRunState(state: DirectWorkflowRunState, stateDir?: string): Promise<void> {
  const file = runStatePath(state.squadId, state.runId, stateDir);
  await atomicWrite(file, `${JSON.stringify(state, null, 2)}\n`, OWNER_ONLY);
  if (terminal(state)) await archiveRunFile(file);
}

/** Do not replace a concurrent cancellation or overwrite a checkpoint that cannot be verified. */
export async function saveRunStateIfActive(state: DirectWorkflowRunState, stateDir?: string, afterSave?: () => Promise<void>): Promise<boolean> {
  const file = runStatePath(state.squadId, state.runId, stateDir);
  return withWriteLock(file, async () => {
    const onDisk = await loadDirectWorkflowRun(state.squadId, state.runId, stateDir);
    if (!onDisk) throw new Error(`Missing Direct checkpoint ${state.runId}.`);
    if (onDisk.status === "cancelled") {
      state.status = "cancelled";
      delete state.pendingApproval;
      return false;
    }
    await saveRunState(state, stateDir);
    await afterSave?.();
    return true;
  });
}

function wasInterrupted(state: DirectWorkflowRunState): boolean {
  return state.status === "running" && executionOwnerExited(state);
}

/** Called with the checkpoint lock held. An uncertain step is never replayed. */
export async function recoverDirectRun(state: DirectWorkflowRunState, now: number, stateDir?: string): Promise<void> {
  if (!wasInterrupted(state)) return;
  state.status = "interrupted";
  state.updatedAt = now;
  await saveRunState(state, stateDir);
}

export function directRunBinding(manifest: SquadManifest, workflow: SquadWorkflow) {
  const project = workflow.project && listProjects(manifest).find(entry => entry.id === workflow.project);
  return { revision: workflowRevision(workflow), projectPath: project ? project.path : undefined };
}

export function directRunStale(state: DirectWorkflowRunState, binding: ReturnType<typeof directRunBinding>): boolean {
  return state.revision !== binding.revision || state.projectPath !== binding.projectPath;
}

export async function readDirectRunCheckpoints(manifest: SquadManifest, stateDir?: string, now = Date.now()): Promise<{
  empty: boolean;
  approvals: SavedDirectApproval[];
  pendingMirrors: Map<string, SavedDirectApproval>;
  interrupted: DirectRunIdentity[];
  active: DirectActiveRun[];
  unverified: Map<string, string>;
  latestRunNumbers: () => Promise<Map<string, number>>;
}> {
  const workflows = new Map((manifest.workflows ?? []).map((workflow) => [workflow.id, directRunBinding(manifest, workflow)]));
  const approvals: SavedDirectApproval[] = [];
  const pendingMirrors = new Map<string, SavedDirectApproval>();
  const interrupted: DirectRunIdentity[] = [];
  const active: DirectActiveRun[] = [];
  const unverified = new Map<string, string>();
  const dir = directRunsDir(manifest.id, stateDir);
  const files = workflows.size ? await runFiles(dir) : [];
  for (const id of files) {
    const identity = runIdentity(id);
    if (!identity || !SAFE_RUN_ID_RE.test(id)) continue;
    const binding = workflows.get(identity.workflowId);
    if (!binding) continue;
    const file = runStatePath(manifest.id, id, stateDir);
    let state: DirectWorkflowRunState | undefined;
    try {
      state = await readRunFile(file, manifest.id, id);
      if (state && wasInterrupted(state)) {
        state = await withWriteLock(file, async () => {
          const current = await readRunFile(file, manifest.id, id);
          if (current) await recoverDirectRun(current, now, stateDir);
          return current;
        });
      }
    } catch {
      unverified.set(identity.workflowId, `Cannot verify Direct checkpoint ${id}. Check its contents and permissions before retrying.`);
      continue;
    }
    if (!state) continue;
    if (terminal(state)) {
      await archiveRunFile(file);
      continue;
    }
    if (state.status === "running") {
      active.push({ ...identity, status: "running", revision: state.revision });
    }
    if (state.status === "interrupted") {
      interrupted.push(identity);
      active.push({ ...identity, status: "interrupted", revision: state.revision });
    }
    if (state.status === "needs_approval") {
      active.push({ ...identity, status: "needs_approval", revision: state.revision });
      if (state.pendingApproval) {
        const stale = directRunStale(state, binding);
        const approval = { ...state.pendingApproval, ...identity, stale, requestedAt: state.updatedAt };
        approvals.push(approval);
        if (!stale && state.mirrorBoard !== false) {
          pendingMirrors.set(workflowCardKey(manifest.id, state.workflowId, state.run, approval.stepId, "direct"), approval);
        }
      }
    }
  }
  return {
    empty: !files.length,
    unverified,
    latestRunNumbers: () => latestRunNumbers(dir, files),
    approvals: approvals.sort((a, b) => b.run - a.run),
    pendingMirrors,
    interrupted: interrupted.sort((a, b) => b.run - a.run),
    active: active.sort((a, b) => b.run - a.run),
  };
}

/** Admission only needs the named workflow, which may be supplied outside the manifest. */
export function readDirectRunCheckpointsForWorkflow(
  manifest: SquadManifest,
  workflow: SquadWorkflow,
  stateDir?: string,
  now = Date.now(),
) {
  return readDirectRunCheckpoints({ ...manifest, workflows: [workflow] }, stateDir, now);
}
