import type { SessionEntry } from "openclaw/plugin-sdk/session-store-runtime";
import type { GatewayRpcCaller } from "./gateway-rpc.js";

const MAX_SESSION_TITLE_CHARS = 160;

function collapse(value: string | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

/** Builds a non-empty presentation title so OpenClaw's sidebar keeps the run session visible. */
export function formatRunSessionTitle(prefix: string | undefined, title: string | undefined): string {
  const head = collapse(prefix);
  const body = collapse(title);
  const combined = head && body && !body.toLowerCase().startsWith(head.toLowerCase())
    ? `${head}: ${body}`
    : body || head || "Workflow run";
  return combined.length > MAX_SESSION_TITLE_CHARS ? `${combined.slice(0, MAX_SESSION_TITLE_CHARS - 1)}…` : combined;
}

/**
 * Gives the run session a sidebar title before launching `openclaw agent`.
 */
export async function ensureVisibleRunSession(
  callGateway: GatewayRpcCaller | undefined,
  params: { sessionKey: string; agentId: string; title?: string; prefix?: string },
): Promise<void> {
  if (!callGateway) return;
  const displayName = formatRunSessionTitle(params.prefix, params.title);
  const target = { key: params.sessionKey, agentId: params.agentId };
  const options = { fallbackToCli: false, timeoutMs: 4000 };
  try {
    const created = await callGateway<{ entry?: SessionEntry }>("sessions.create", { ...target, displayName }, options);
    const entry = created?.entry;
    if (!entry?.sessionId || entry.label?.trim() || entry.displayName?.trim() || entry.subject?.trim() || entry.autoLabel?.trim()) return;
    // Creation adopts an existing session as-is. The host projects autoLabel below operator titles.
    await callGateway("sessions.patch", {
      ...target, expectedSessionId: entry.sessionId, expectedLifecycleRevision: entry.lifecycleRevision ?? null,
      autoLabel: displayName,
    }, options);
  } catch {
    // Best-effort: never block launching the agent turn if session pre-registration is unavailable.
  }
}
