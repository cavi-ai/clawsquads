import fs from "node:fs/promises";
import path from "node:path";
import { resolveStateDir } from "../../../api.js";
import { listProjects, type SquadManifest, type SquadWorkflow } from "../../manifest/squad-manifest.js";
import { atomicWrite, withWriteLock } from "../../memory/fact-file.js";
import { cliCommandTimeoutMs } from "../../runners/claws-add-runner.js";
import { executionOwnerExited } from "../../runners/execution-owner.js";
import { workflowRevision } from "../workflow-run.js";

export const DEFAULT_STEP_TIMEOUT_SECONDS = 600;
export const DIRECT_INTERRUPTED_MESSAGE = "The run stopped before its result was recorded. Review its agent sessions before starting again.";
export const SAFE_RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const OWNER_ONLY = { mode: 0o600, dirMode: 0o700 } as const;
const LEGACY_RECOVERY_MS = 2 * cliCommandTimeoutMs(["agent", "--timeout", String(DEFAULT_STEP_TIMEOUT_SECONDS)]);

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
export type SavedDirectApproval = DirectPendingApproval & DirectRunIdentity & { stale: boolean; requestedAt: number; cardId?: string };

export type DirectWorkflowRunState = DirectRunIdentity & {
  squadId: string;
  revision: string;
  projectPath?: string;
  status: "running" | "needs_approval" | "interrupted" | "ok" | "failed" | "cancelled";
  /** This run started without a board and has no mirrors to update. */
  mirrorBoard?: false;
  ownerPid?: number;
  ownerStartedAt?: number;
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

export async function latestDirectRunNumber(squadId: string, workflowId: string, stateDir?: string): Promise<number> {
  const prefix = `${workflowId}-r`;
  const dir = directRunsDir(squadId, stateDir);
  // Read in this order so moving a completed run into history cannot hide its number.
  const active = await runFiles(dir);
  let latest = 0;
  for (const id of [...active, ...await runFiles(historyDir(dir))]) {
    if (!id.startsWith(prefix)) continue;
    const run = Number(id.slice(prefix.length));
    if (Number.isSafeInteger(run) && run > latest) latest = run;
  }
  return latest;
}

async function readRunFile(file: string): Promise<DirectWorkflowRunState | undefined> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8")) as DirectWorkflowRunState;
  } catch (error) {
    if (missing(error)) return undefined;
    throw error;
  }
}

export async function loadDirectWorkflowRun(squadId: string, runId: string, stateDir?: string): Promise<DirectWorkflowRunState | undefined> {
  if (!SAFE_RUN_ID_RE.test(runId)) return undefined;
  const active = runStatePath(squadId, runId, stateDir);
  return (await readRunFile(active)) ?? readRunFile(path.join(historyDir(path.dirname(active)), path.basename(active)));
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

function wasInterrupted(state: DirectWorkflowRunState, now: number): boolean {
  return state.status === "running" &&
    (executionOwnerExited(state) ?? now - state.updatedAt > LEGACY_RECOVERY_MS);
}

/** Called with the checkpoint lock held. An uncertain step is never replayed. */
export async function recoverDirectRun(state: DirectWorkflowRunState, now: number, stateDir?: string): Promise<void> {
  if (!wasInterrupted(state, now)) return;
  state.status = "interrupted";
  state.updatedAt = now;
  await saveRunState(state, stateDir);
}

type PendingDirectRun = DirectWorkflowRunState & { pendingApproval: DirectPendingApproval };

export function directRunBinding(manifest: SquadManifest, workflow: SquadWorkflow) {
  const project = workflow.project && listProjects(manifest).find(entry => entry.id === workflow.project);
  return { revision: workflowRevision(workflow), projectPath: project ? project.path : undefined };
}

export function directRunStale(state: DirectWorkflowRunState, binding: ReturnType<typeof directRunBinding>): boolean {
  return state.revision !== binding.revision || state.projectPath !== binding.projectPath;
}

export async function readDirectRunCheckpoints(manifest: SquadManifest, stateDir?: string, now = Date.now()): Promise<{
  approvals: SavedDirectApproval[];
  pendingMirrorRuns: PendingDirectRun[];
  interrupted: DirectRunIdentity[];
}> {
  const workflows = new Map((manifest.workflows ?? []).map((workflow) => [workflow.id, directRunBinding(manifest, workflow)]));
  const approvals: SavedDirectApproval[] = [];
  const pendingMirrorRuns: PendingDirectRun[] = [];
  const interrupted: DirectRunIdentity[] = [];
  if (!workflows.size) return { approvals, pendingMirrorRuns, interrupted };
  for (const id of await runFiles(directRunsDir(manifest.id, stateDir))) {
    if (!SAFE_RUN_ID_RE.test(id)) continue;
    const file = runStatePath(manifest.id, id, stateDir);
    let state = await readRunFile(file).catch(() => undefined);
    if (!state || state.squadId !== manifest.id || state.runId !== id) continue;
    if (terminal(state)) {
      await archiveRunFile(file);
      continue;
    }
    const binding = workflows.get(state.workflowId);
    if (!binding) continue;
    if (wasInterrupted(state, now)) {
      state = await withWriteLock(file, async () => {
        const current = await readRunFile(file);
        if (current) await recoverDirectRun(current, now, stateDir);
        return current;
      }).catch(() => undefined);
      if (!state) continue;
    }
    const identity = { workflowId: state.workflowId, runId: id, run: state.run };
    if (state.status === "interrupted") interrupted.push(identity);
    if (state.status === "needs_approval" && state.pendingApproval) {
      const stale = directRunStale(state, binding);
      approvals.push({ ...state.pendingApproval, ...identity, stale, requestedAt: state.updatedAt });
      if (!stale && state.mirrorBoard !== false) pendingMirrorRuns.push({ ...state, pendingApproval: state.pendingApproval });
    }
  }
  return { approvals: approvals.sort((a, b) => b.run - a.run), pendingMirrorRuns, interrupted: interrupted.sort((a, b) => b.run - a.run) };
}
