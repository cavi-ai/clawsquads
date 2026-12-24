// Plain-text rendering of a synced Swarm run, shared by the agent tool and the operator CLI.
import type { SwarmRunState, SwarmSquadSync } from "./swarm-sync.js";

export function formatSwarmState(state: SwarmRunState, squad?: SwarmSquadSync): string {
  const lines: string[] = [
    `Swarm ${state.runId}: ${state.goal.title} — ${state.status} (${state.progress.done}/${state.progress.total} steps done, ${state.messageCount} board message(s))`,
    "Threads:",
    ...state.threads.map((thread) => `  ${thread.id} [${thread.status}] ${thread.done}/${thread.total} ${thread.title}`),
    "Workers:",
    ...state.workers.map((worker) => `  @${worker.name} [${worker.status}] ${worker.kind}${worker.steps.length ? ` (${worker.steps.join(", ")})` : ""}`),
  ];
  if (squad?.pendingApprovals.length) lines.push("Awaiting approval:", ...squad.pendingApprovals.map((entry) => `  ${entry.stepId}: ${entry.prompt}`));
  if (state.screenshots.length) {
    lines.push("Screenshot timeline:", ...state.screenshots.map((shot) => `  #${shot.seq} @${shot.agent}${shot.time ? ` ${shot.time}` : ""}: ${shot.caption} (${shot.path})`));
  }
  if (state.rejected.length) lines.push(`Refused ${state.rejected.length} unsafe screenshot path(s): ${state.rejected.map((entry) => entry.reason).join("; ")}`);
  for (const warning of state.warnings) lines.push(`Note: ${warning}`);
  return lines.join("\n");
}
