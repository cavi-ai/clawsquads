// In-memory jobs for the panel's long actions (coordinator turns, workflow start, the discover scan).
// The action route answers `{jobId}` at once and the page polls `?job=<id>`; a job outlives the page
// that started it (a re-render, a frame reload) for `ttlMs` after it finishes. Jobs are keyed by the
// gateway-authenticated scope plus an id, so one page can never read another scope's job. A second
// start with the same dedupe key while one is running returns the running job.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { randomBytes } from "node:crypto";
import type { Failure } from "../../../values.js";

export const JOB_TTL_MS = 600_000;
export const JOB_MAX_RUN_MS = 1_800_000;
export const JOB_MAX_PER_SCOPE = 64;

export type JobStateName = "running" | "done" | "failed";

export type JobView = {
  id: string;
  action: string;
  state: JobStateName;
  step?: number;
  of?: number;
  /** What the job's action asked for, so a reloaded page can re-attach its own context. */
  args?: unknown;
  result?: unknown;
  errors?: string[];
  startedAt: number;
  finishedAt?: number;
};

export type JobOutcome = { ok: true; result: unknown } | (Failure & { result?: unknown });
export type JobRunner = (progress: (step: number, of: number) => void) => Promise<JobOutcome>;

export type JobStore = {
  /** Starts `run` in the background, or returns the running job that already holds `dedupeKey`. */
  start(scope: string, dedupeKey: string, action: string, args: unknown, run: JobRunner, squadId?: string): { job: JobView; existing: boolean };
  get(scope: string, id: string, squadId?: string): JobView | undefined;
  size(scope: string): number;
};

// The capacity limit is per install. Drafts and results belong to the squad that started them.
type Entry = JobView & { dedupeKey: string; squadId?: string };

export function createJobStore(o: { ttlMs?: number; maxRunMs?: number; max?: number; now?: () => number; newId?: () => string } = {}): JobStore {
  const ttl = o.ttlMs ?? JOB_TTL_MS;
  const maxRun = o.maxRunMs ?? JOB_MAX_RUN_MS;
  const max = o.max ?? JOB_MAX_PER_SCOPE;
  const now = o.now ?? Date.now;
  const newId = o.newId ?? (() => randomBytes(18).toString("base64url"));
  const byScope = new Map<string, Map<string, Entry>>();

  const prune = (scope: string): Map<string, Entry> => {
    const jobs = byScope.get(scope) ?? new Map<string, Entry>();
    byScope.set(scope, jobs);
    for (const [id, job] of jobs) {
      const expired = job.state === "running" ? now() - job.startedAt > maxRun : now() - (job.finishedAt ?? job.startedAt) > ttl;
      if (expired) jobs.delete(id);
    }
    return jobs;
  };
  const view = (job: Entry): JobView => {
    const { dedupeKey: _dedupeKey, squadId: _squadId, ...rest } = job;
    return { ...rest };
  };

  return {
    start(scope, dedupeKey, action, args, run, squadId) {
      const jobs = prune(scope);
      for (const job of jobs.values()) {
        if (job.state === "running" && job.squadId === squadId && job.dedupeKey === dedupeKey) return { job: view(job), existing: true };
      }
      // Losing an active job also loses its duplicate guard. Make room only after checking for a join.
      if (jobs.size >= max) {
        const finished = [...jobs.values()].find(job => job.state !== "running");
        if (!finished) throw Object.assign(new Error("All job slots are running."), { code: "JOB_CAPACITY" });
        jobs.delete(finished.id);
      }
      const job: Entry = { id: newId(), action, dedupeKey, squadId, state: "running", args, startedAt: now() };
      jobs.set(job.id, job);
      const finish = (patch: Partial<Entry>) => {
        Object.assign(job, patch, { finishedAt: now() });
      };
      void (async () => {
        try {
          const outcome = await run((step, of) => {
            if (job.state === "running") {
              job.step = step;
              job.of = of;
            }
          });
          if (outcome.ok) finish({ state: "done", result: outcome.result });
          else finish({ state: "failed", errors: outcome.errors, ...(outcome.result !== undefined ? { result: outcome.result } : {}) });
        } catch (error) {
          finish({ state: "failed", errors: [formatErrorMessage(error)] });
        }
      })();
      return { job: view(job), existing: false };
    },
    get(scope, id, squadId) {
      const job = prune(scope).get(id);
      return job && (job.squadId === undefined || job.squadId === squadId) ? view(job) : undefined;
    },
    size(scope) {
      return prune(scope).size;
    },
  };
}
