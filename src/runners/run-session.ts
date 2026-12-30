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
 * Ensures the target session exists with a `displayName` before launching `openclaw agent`.
 * OpenClaw's sidebar hides `createdVia: "run"` sessions without a label, displayName, or subject.
 */
export async function ensureVisibleRunSession(
  callGateway: GatewayRpcCaller | undefined,
  params: { sessionKey: string; agentId: string; title?: string; prefix?: string },
): Promise<void> {
  if (!callGateway) return;
  const displayName = formatRunSessionTitle(params.prefix, params.title);
  try {
    await callGateway(
      "sessions.create",
      { key: params.sessionKey, agentId: params.agentId, displayName },
      { fallbackToCli: false, timeoutMs: 4000 },
    );
  } catch {
    // Best-effort: never block launching the agent turn if session pre-registration is unavailable.
  }
}
