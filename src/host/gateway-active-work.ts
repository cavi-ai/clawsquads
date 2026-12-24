import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";

/**
 * What the running gateway reports as active work (`gateway call status` → `shutdownBudget.activeWork`).
 * A host config write that replaces a plugin generation (`plugins.*`, see the host's config reload plan)
 * queues behind that work and stalls new session admissions, so a plugin-initiated write of that kind
 * only goes ahead on an idle gateway.
 */
export type GatewayWork =
  | { state: "idle" }
  | { state: "busy"; busy: Record<string, number> }
  | { state: "unreadable"; reason: string };

const STATUS_TIMEOUT_MS = "8000";

export function parseActiveWork(stdout: string, ownRootRequests = 0): GatewayWork {
  const start = stdout.indexOf("{");
  if (start < 0) return { state: "unreadable", reason: "status printed no JSON" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.slice(start));
  } catch {
    return { state: "unreadable", reason: "status JSON did not parse" };
  }
  const budget = (parsed as { shutdownBudget?: { activeWork?: unknown } } | null)?.shutdownBudget;
  const work = budget?.activeWork;
  if (!work || typeof work !== "object" || Array.isArray(work)) {
    return { state: "unreadable", reason: "status reports no shutdownBudget.activeWork" };
  }
  const busy: Record<string, number> = {};
  for (const [key, count] of Object.entries(work as Record<string, unknown>)) {
    let n = Number(count);
    if (!Number.isFinite(n)) return { state: "unreadable", reason: `activeWork.${key} is not a number` };
    // The caller's own HTTP request is active root work to the host; it is not work to wait for.
    if (key === "rootRequests") n = Math.max(0, n - Math.max(0, ownRootRequests));
    if (n > 0) busy[key] = n;
  }
  return Object.keys(busy).length ? { state: "busy", busy } : { state: "idle" };
}

export async function gatewayActiveWork(run: ClawCommandRunner, ownRootRequests = 0): Promise<GatewayWork> {
  let result;
  try {
    result = await run(["gateway", "call", "status", "--json", "--timeout", STATUS_TIMEOUT_MS]);
  } catch (error) {
    return { state: "unreadable", reason: formatErrorMessage(error) };
  }
  if (result.code !== 0) return { state: "unreadable", reason: `gateway call status exited ${result.code}` };
  return parseActiveWork(result.stdout, ownRootRequests);
}

/** The one-line refusal for a write that would swap a plugin generation, or undefined when idle. */
export function liveSwapRefusalLine(work: GatewayWork): string | undefined {
  if (work.state === "idle") return undefined;
  const detail =
    work.state === "busy"
      ? Object.entries(work.busy).map(([key, n]) => `${key}=${n}`).join(", ")
      : `active work unreadable: ${work.reason}`;
  return `gateway has work in flight (${detail}); nothing written — try again when it is idle`;
}

export async function liveSwapRefusal(run: ClawCommandRunner, ownRootRequests = 0): Promise<string | undefined> {
  return liveSwapRefusalLine(await gatewayActiveWork(run, ownRootRequests));
}
