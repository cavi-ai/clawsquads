import path from "node:path";
import { resolveStateDir } from "../../api.js";
import { parseJsonOutput } from "../cli/cli-output.js";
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

export async function removeWorkflowSchedules(run: ClawCommandRunner, squadId: string, workflowId?: string): Promise<{ ok: true; ids: string[] } | Failure> {
  const listed = await run(["automations", "list", "--all", "--json"]);
  if (listed.code !== 0) return fail(`the host did not list its automations: ${automationError(listed)}`);
  const jobs = parseJsonOutput<{ jobs?: unknown }>(listed.stdout)?.jobs;
  if (!Array.isArray(jobs)) return fail("the host's automations list held no jobs");

  const prefix = squadSchedulePrefix(squadId);
  const key = workflowId === undefined ? undefined : workflowScheduleKey(squadId, workflowId);
  const ids: string[] = [];
  for (const job of jobs as Array<{ id?: unknown; declarationKey?: unknown } | null>) {
    const declaration = job?.declarationKey;
    if (typeof declaration !== "string" || (key === undefined ? !declaration.startsWith(prefix) : declaration !== key)) continue;
    if (typeof job?.id !== "string" || !job.id.trim()) return fail("the host returned a workflow automation without an id");
    const removed = await run(["automations", "rm", job.id]);
    if (removed.code !== 0) return fail(`the host did not remove automation ${job.id}: ${automationError(removed)}`);
    ids.push(job.id);
  }
  return { ok: true, ids };
}
