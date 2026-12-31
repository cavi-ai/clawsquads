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
    worker.lanes?.length ? `domain lanes ${worker.lanes.map((lane) => `@${lane}`).join(" ")}` : undefined,
  ].filter(Boolean);
  const flow = [
    worker.launchedBy ? `launched by ${worker.launchedBy}` : undefined,
    worker.waitsFor.length ? `waits for ${worker.waitsFor.join(" ")}` : undefined,
    worker.handoffs.length ? `hands off to ${worker.handoffs.join(" ")}` : undefined,
    worker.reportsTo ? `reports to ${worker.reportsTo}` : undefined,
  ].filter(Boolean);
  return `- ${bits.join("; ")}${flow.length ? `\n  - ${flow.join("; ")}` : ""}`;
}

export function renderSwarmBrief(bundle: SwarmBundle): string {
  const { plan, workers, approvalSteps } = bundle;
  const gate = workers.find((worker) => worker.kind === "verifier");
  const hasDomainOrchestrators = workers.some(
    (worker) => Boolean(worker.launchedBy || (worker.kind === "specialist" && worker.lanes?.length && worker.steps.length)),
  );
  const lines: string[] = [
    `# Swarm brief: ${plan.goal.title}`,
    "",
    plan.goal.line,
    "",
    `Plan \`${plan.schema}\` · squad \`${plan.squadId}\`${plan.workflowId ? ` · workflow \`${plan.workflowId}\`` : ""} · run \`${plan.runId}\``,
    "",
    `Lead: \`${plan.lead}\`. Keep the configured workspace and tool boundaries.${hasDomainOrchestrators ? " Domain specialists launch and coordinate their owned profile lanes." : ""}${plan.workflowId ? " Start only workers with assigned tasks." : ""}`,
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
    "- Start each verdict with `[done] <step-id>` or `[blocked] <step-id>`, then give the evidence or reason. Send one verdict per message.",
    "- Report a screenshot as its own line: `Screenshot: <path inside the run directory> | <what changed, at most 10 words>`.",
    ...(gate ? [`- @${gate.name} checks finished steps read-only.${approvalSteps.length ? " Leave the listed approval decisions to the operator." : ""}`] : []),
    "- Save the board transcript to `events.jsonl` in this run directory (one JSON message per line: `seq`, `agent`, `text`, `time`).",
    "",
    "## Sync back to the squad",
    "",
    `Run \`openclaw clawsquads swarm sync --squad ${plan.squadId} --run ${plan.runId}\` (or call \`squad_swarm_sync\`) to fold the board into thread, worker and step status and the screenshot timeline.`,
    "",
  ];
  return lines.join("\n");
}
