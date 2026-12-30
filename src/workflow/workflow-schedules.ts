import path from "node:path";
import { resolveStateDir } from "../../api.js";
import { parseJsonOutput } from "../cli/cli-output.js";
import { listManifestHistory, readManifestRevision, type ManifestChange } from "../manifest/squad-history.js";
import { listWorkflows, parseSquadManifest, type SquadManifest, type SquadWorkflow } from "../manifest/squad-manifest.js";
import { withWriteLock } from "../memory/fact-file.js";
import type { ClawCommandResult, ClawCommandRunner } from "../runners/claws-add-runner.js";
import { fail, type Failure } from "../values.js";

const squadSchedulePrefix = (squadId: string) => `clawsquads:workflow:${squadId}:`;
export const workflowScheduleKey = (squadId: string, workflowId: string): string => squadSchedulePrefix(squadId) + workflowId;

export function withWorkflowScheduleLock<T>(squadId: string, run: () => Promise<T>): Promise<T> {
  return withWriteLock(path.join(resolveStateDir(), "clawsquads", "schedule-locks", encodeURIComponent(squadId) + ".json"), run);
}

export const automationError = (result: ClawCommandResult): string =>
  (result.stderr.trim() || result.stdout.trim()).split("\n").pop()?.trim() || `exit ${result.code}`;

export async function removeWorkflowSchedules(run: ClawCommandRunner, squadId: string, workflowIds?: string | readonly string[]): Promise<{ ok: true; ids: string[] } | Failure> {
  const listed = await run(["automations", "list", "--all", "--json"]);
  if (listed.code !== 0) return fail(`the host did not list its automations: ${automationError(listed)}`);
  const jobs = parseJsonOutput<{ jobs?: unknown }>(listed.stdout)?.jobs;
  if (!Array.isArray(jobs)) return fail("the host's automations list held no jobs");

  const prefix = squadSchedulePrefix(squadId);
  const keys = workflowIds === undefined ? undefined : new Set(
    (typeof workflowIds === "string" ? [workflowIds] : workflowIds).map((id) => workflowScheduleKey(squadId, id)),
  );
  const ids: string[] = [];
  for (const job of jobs as Array<{ id?: unknown; declarationKey?: unknown } | null>) {
    const declaration = job?.declarationKey;
    if (typeof declaration !== "string" || (keys ? !keys.has(declaration) : !declaration.startsWith(prefix))) continue;
    if (typeof job?.id !== "string" || !job.id.trim()) return fail("the host returned a workflow automation without an id");
    const removed = await run(["automations", "rm", job.id]);
    if (removed.code !== 0) return fail(`the host did not remove automation ${job.id}: ${automationError(removed)}`);
    ids.push(job.id);
  }
  return { ok: true, ids };
}

/** The engine a scheduled workflow run uses (matches `cmd-workflow-schedule.ts`). */
export function workflowScheduleEngine(
  manifest: Pick<SquadManifest, "workflowEngine">,
  workflow: Pick<SquadWorkflow, "engine">,
): string {
  return (workflow.engine?.trim() || manifest.workflowEngine?.trim() || "workboard").toLowerCase();
}

/** Workflow ids whose host schedules must be removed: deleted workflows or workflows whose effective engine changed. */
export function staleScheduledWorkflowIds(current: SquadManifest, next: SquadManifest): string[] {
  const nextById = new Map(listWorkflows(next).map((workflow) => [workflow.id, workflow]));
  const stale: string[] = [];
  for (const workflow of listWorkflows(current)) {
    const updated = nextById.get(workflow.id);
    if (!updated || workflowScheduleEngine(current, workflow) !== workflowScheduleEngine(next, updated)) {
      stale.push(workflow.id);
    }
  }
  return stale;
}

/** Schedule creation, workflow deletion, and engine changes must observe the same manifest lifetime. */
export async function writeWithWorkflowScheduleCleanup(
  run: ClawCommandRunner,
  current: SquadManifest,
  next: SquadManifest,
  write: (change?: Pick<ManifestChange, "beforeReplace">) => Promise<void>,
): Promise<void> {
  const stale = staleScheduledWorkflowIds(current, next);
  if (!stale.length) return write();
  return withWorkflowScheduleLock(current.id, () => write({
    beforeReplace: async () => {
      const result = await removeWorkflowSchedules(run, current.id, stale);
      if (!result.ok) throw new Error(result.errors.join("; "));
    },
  }));
}

function parseManifestText(text: string | undefined): SquadManifest | undefined {
  if (!text) return undefined;
  try {
    const parsed = parseSquadManifest(JSON.parse(text));
    return parsed.ok ? parsed.manifest : undefined;
  } catch {
    return undefined;
  }
}

/** Cleans up stale host schedules when restoring/undoing a manifest revision deletes a workflow or changes its engine. */
export async function restoreWithWorkflowScheduleCleanup<T>(
  run: ClawCommandRunner,
  manifestPath: string,
  targetRev: number | undefined,
  restore: (change?: Pick<ManifestChange, "beforeReplace">) => Promise<T>,
): Promise<T> {
  const current = parseManifestText((await readManifestRevision(manifestPath))?.text);
  if (!current) return restore();
  const rev = targetRev ?? (await listManifestHistory(manifestPath)).revisions[0]?.rev;
  if (rev === undefined) return restore();
  const next = parseManifestText((await readManifestRevision(manifestPath, rev))?.text);
  if (!next) return restore();
  const stale = staleScheduledWorkflowIds(current, next);
  if (!stale.length) return restore();
  return withWorkflowScheduleLock(current.id, () => restore({
    beforeReplace: async () => {
      const result = await removeWorkflowSchedules(run, current.id, stale);
      if (!result.ok) throw new Error(result.errors.join("; "));
    },
  }));
}
