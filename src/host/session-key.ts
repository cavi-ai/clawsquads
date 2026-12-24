// The host session keys clawsquads' own agent turns run under, so they never land in an agent's
// main chat. Keys are `agent:<agentId>:<rest>`; a bare key given to `openclaw agent --agent <id>` is
// scoped to that agent by the host (src/routing/session-key.ts), and `rest` must never start with a
// reserved prefix (`subagent:`, `cron:`, `acp:`), which the `clawsquads:` prefix guarantees.
// Persistent per squad + purpose (no run id): the operator opens the same session again from the
// host's session list.

export type SquadSessionPurpose = "design" | "scan" | "ask" | "teach" | "apply";

/** The bare key passed as `--session-key` next to `--agent`. */
export function squadSessionKey(squadId: string, purpose: SquadSessionPurpose): string {
  return `clawsquads:${squadId}:${purpose}`;
}

/** The key the host stores a bare `squadSessionKey` under for `agentId`. */
export function scopedSquadSessionKey(agentId: string, squadId: string, purpose: SquadSessionPurpose): string {
  return `agent:${agentId}:${squadSessionKey(squadId, purpose)}`;
}

/** The fully scoped key a squad workflow's Lobster steps run under (`openclaw.invoke --session-key`). */
export function squadWorkflowSessionKey(agentId: string, squadId: string, workflowId: string): string {
  return `agent:${agentId}:clawsquads:${squadId}:wf:${workflowId}`;
}
