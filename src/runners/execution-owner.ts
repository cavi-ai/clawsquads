/** Identifies the process that can still record a dispatched agent's result. */
export const executionOwner = { ownerPid: process.pid, ownerStartedAt: performance.timeOrigin };

/** Only a confirmed exit permits recovery. Elapsed time alone cannot establish that a run stopped. */
export function executionOwnerExited(attempt: { ownerPid?: unknown; ownerStartedAt?: unknown }): boolean {
  const pid = attempt.ownerPid;
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0 || typeof attempt.ownerStartedAt !== "number") return false;
  if (pid === process.pid) return attempt.ownerStartedAt !== executionOwner.ownerStartedAt;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}
