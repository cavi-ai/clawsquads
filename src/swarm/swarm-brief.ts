// Renders the coordinator launch brief for a swarm-plan-v1 bundle: plain Markdown any
// Swarm-capable harness or ACP lead can read to spawn the roster, run the threads and report back.
import type { SwarmBundle, SwarmWorker } from "./swarm-plan.js";

function workerLine(worker: SwarmWorker): string {
  const bits = [
    `**${worker.name}** (${worker.kind}) — ${worker.role}`,
    worker.model ? `model \`${worker.model}\`` : undefined,
    worker.thinking ? `thinking \`${worker.thinking}\`` : undefined,
    `workspace \`${worker.workspace}\`${worker.readOnly ? " (read-only)" : ""}`,
    worker.skills.length ? `skills ${worker.skills.map((skill) => `\`${skill}\``).join(", ")}` : undefined,
  ].filter(Boolean);
  const flow = [
    worker.waitsFor.length ? `waits for ${worker.waitsFor.join(" ")}` : undefined,
    worker.handoffs.length ? `hands off to ${worker.handoffs.join(" ")}` : undefined,
    worker.reportsTo ? `reports to ${worker.reportsTo}` : undefined,
  ].filter(Boolean);
  return `- ${bits.join("; ")}${flow.length ? `\n  - ${flow.join("; ")}` : ""}`;
}

export function renderSwarmBrief(bundle: SwarmBundle): string {
  const { plan, workers } = bundle;
  const gate = workers.find((worker) => worker.kind === "verifier");
  const lines: string[] = [
    `# Swarm brief: ${plan.goal.title}`,
    "",
    plan.goal.line,
    "",
    `Plan \`${plan.schema}\` · squad \`${plan.squadId}\`${plan.workflowId ? ` · workflow \`${plan.workflowId}\`` : ""} · run \`${plan.runId}\``,
    "",
    `Lead: \`${plan.lead}\`. Review the plan and configure the required workspace and tool boundaries before assigning work.`,
    "",
    "## Threads",
    "",
    ...plan.threads.flatMap((thread) => [`### ${thread.title}`, "", `Goal: ${thread.goal}`, `Workers: ${thread.tasks.map((name) => `@${name}`).join(" ")}`, ""]),
    "## Workers",
    "",
    ...workers.map(workerLine),
    "",
    "## Tasks",
    "",
    ...Object.entries(plan.tasks).flatMap(([name, task]) => [`### @${name}`, "", task, ""]),
    "## Board protocol",
    "",
    "- Post every update to the board as one short message; `@mention` the next worker when you hand off.",
    "- End a finished step with `[done]` and a blocked one with `[blocked]` plus the reason. Name the step id (for example `[done] draft`) when a worker owns several steps.",
    "- Report a screenshot as its own line: `Screenshot: <path inside the run directory> | <what changed, at most 10 words>`.",
    ...(gate ? [`- @${gate.name} is read-only: it checks finished steps and holds operator approval gates. Never approve a gate on the operator's behalf.`] : []),
    "- Save the board transcript to `events.jsonl` in this run directory (one JSON message per line: `seq`, `agent`, `text`, `time`).",
    "",
    "## Sync back to the squad",
    "",
    `Run \`openclaw clawsquads swarm sync --squad ${plan.squadId} --run ${plan.runId}\` (or call \`squad_swarm_sync\`) to fold the board into thread, worker and step status and the screenshot timeline.`,
    "",
  ];
  return lines.join("\n");
}
