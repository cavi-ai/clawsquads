/** Identifies the process that can still record a dispatched agent's result. */
export const executionOwner = { ownerPid: process.pid, ownerStartedAt: performance.timeOrigin };

/** Undefined means the checkpoint predates owner tracking. */
export function executionOwnerExited(attempt: { ownerPid?: unknown; ownerStartedAt?: unknown }): boolean | undefined {
  const pid = attempt.ownerPid;
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return undefined;
  if (pid === process.pid && typeof attempt.ownerStartedAt === "number") {
    return attempt.ownerStartedAt !== executionOwner.ownerStartedAt;
  }
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}
