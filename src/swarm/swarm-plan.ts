// Compiles a squad workflow DAG plus its manifest into a canonical `swarm-plan-v1` bundle: a plan
// (goal, per-worker tasks, outcome threads), a worker roster with @mention handoffs, and the
// profiles a Swarm-capable lead needs to launch every worker. Pure: no filesystem, no clock.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import {
  effortToThinking,
  ephemeralSpawnIssue,
  listFirstClassMembers,
  listProjects,
  thinkingToEffort,
  type ProfileEffort,
  type SquadEphemeral,
  type SquadManifest,
  type SquadMemberTools,
  type SquadWorkflow,
  type SquadWorkflowStep,
  type ThinkingLevel,
} from "../manifest/squad-manifest.js";
import { hasEphemeralBacking } from "../profiles/ephemeral/ephemeral-backing.js";
import { findDuplicateStepIds } from "../manifest/step-ids.js";
import { computeWaves, findDanglingNeeds } from "../squad/squad-workflow.js";
import type { WorkflowEngineValidation } from "../workflow/engine-adapter.js";
import { workflowRevision } from "../workflow/workflow-run.js";

export const SWARM_PLAN_SCHEMA = "swarm-plan-v1" as const;
export const VERIFIER_WORKER = "verifier";
export const MONITOR_WORKER = "monitor";

export type SwarmWorkspaceMode = "share" | "branch" | "inherit";
export type SwarmWorkerKind = "lead" | "specialist" | "profile" | "verifier" | "monitor";

export type SwarmWorker = {
  name: string;
  role: string;
  kind: SwarmWorkerKind;
  model?: string;
  effort?: ProfileEffort;
  thinking?: ThinkingLevel;
  workspace: SwarmWorkspaceMode;
  readOnly: boolean;
  skills: string[];
  /** The receiving harness must enforce this policy when launching the worker. */
  tools: SquadMemberTools;
  steps: string[];
  inputs: string[];
  outputs: string[];
  check?: string;
  /** Workers whose output this worker waits for, as `@mention`s. */
  waitsFor: string[];
  /** Who to `@mention` when this worker finishes. */
  handoffs: string[];
  /** The standing member a profile lane reports back to, as an `@mention`. */
  reportsTo?: string;
  /** The profile lane's declared specialist owner, as an `@mention`. */
  launchedBy?: string;
  /** Runtime profile lanes owned by a domain specialist that it may launch as helpers. */
  lanes?: string[];
};

export type SwarmThread = { id: string; title: string; goal: string; tasks: string[]; domain?: string };

export type SwarmPlanStep = {
  id: string;
  title: string;
  worker: string;
  /** The member responsible for launching this delegated step, as an `@mention`. */
  launchedBy?: string;
  thread: string;
  needs: string[];
  approval?: string;
  check?: string;
};

export type SwarmPlan = {
  schema: typeof SWARM_PLAN_SCHEMA;
  squadId: string;
  workflowId?: string;
  workflowRevision?: string;
  runId: string;
  lead: string;
  createdAt?: string;
  goal: { title: string; line: string };
  tasks: Record<string, string>;
  threads: SwarmThread[];
  steps: SwarmPlanStep[];
};

export type SwarmProfile = {
  name: string;
  kind: SwarmWorkerKind;
  purpose: string;
  persona?: string;
  owner?: string;
  domain?: string;
  memory?: "private";
  runTimeoutSeconds?: number;
  tools?: SquadMemberTools;
};

export type SwarmBundle = {
  plan: SwarmPlan;
  workers: SwarmWorker[];
  profiles: SwarmProfile[];
  waves: string[][];
  approvalSteps: string[];
  runnableSteps: string[];
  warnings: string[];
};

export type CompileSwarmOptions = { runId: string; monitor?: boolean };

const WRITE_TOOLS = ["write", "edit", "apply_patch"];
const READ_TOOLS = new Set(["read", "grep", "find", "ls", "glob", "memory_search", "memory_get"]);
const VERIFIER_PERSONA =
  "Read-only verifier. Never edit, move or delete files. Check each finished step against its stated check. Start each verdict with `[done] <step-id>` and the evidence or `[blocked] <step-id>` and the exact failure. Mention the worker who must fix it.";
const MONITOR_PERSONA =
  "Read-only monitor. Watch the board for stalls, unanswered @mentions and workers that went quiet. Post one short nudge to the lead when progress stops; never do a worker's job.";

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

const unique = <T>(values: readonly T[]): T[] => [...new Set(values)];

export function swarmExportRestrictions(manifest: SquadManifest, workflow?: SquadWorkflow): string[] {
  if (manifest.modelRouting === "local-only") {
    return ["A local-only squad must use a native workflow engine that can verify model routing."];
  }
  if (!workflow) return [];
  const standing = new Map(listFirstClassMembers(manifest).map((member) => [member.id, member]));
  const profiles = new Map(manifest.ephemerals.map((profile) => [profile.id, profile]));
  return workflow.steps.flatMap((step) => {
    if (step.ephemeralMode === "context") {
      return [`step ${JSON.stringify(step.id)} requires a native workflow engine for its private context consultation`];
    }
    if (step.ephemeral && !standing.has(step.runner)) {
      return [`step ${JSON.stringify(step.id)} needs a standing squad member to launch profile ${JSON.stringify(step.ephemeral)}`];
    }
    const profile = profiles.get(workerOf(step));
    if (!profile) return [];
    if (profile.memory === "private" || hasEphemeralBacking(profile)) {
      return [`step ${JSON.stringify(step.id)} needs its native profile owner or private workspace`];
    }
    if (step.ephemeral === profile.id) {
      const spawnIssue = ephemeralSpawnIssue(profile, standing.get(step.runner));
      return spawnIssue
        ? [`step ${JSON.stringify(step.id)} cannot launch profile ${JSON.stringify(profile.id)}: ${spawnIssue}`]
        : [];
    }
    if (step.runner === profile.id && profile.owner && profile.owner !== manifest.coordinator.id) {
      return [`step ${JSON.stringify(step.id)} must set runner to profile owner ${JSON.stringify(profile.owner)} and ephemeral to ${JSON.stringify(profile.id)}`];
    }
    return [];
  });
}

export function validateSwarmWorkflow(manifest: SquadManifest, workflow: SquadWorkflow): WorkflowEngineValidation {
  const errors = swarmExportRestrictions(manifest, workflow);
  if (workflow.project && !listProjects(manifest).some((entry) => entry.id === workflow.project)) {
    errors.push(`workflow ${JSON.stringify(workflow.id)} names unknown project ${JSON.stringify(workflow.project)}`);
  }
  if (workflow.steps.length === 0) errors.push(`workflow ${JSON.stringify(workflow.id)} has no steps`);
  for (const id of findDuplicateStepIds(workflow.steps)) errors.push(`step id ${JSON.stringify(id)} is used more than once`);
  for (const { stepId, missing } of findDanglingNeeds(workflow.steps)) {
    errors.push(`step ${JSON.stringify(stepId)} needs unknown step(s) ${missing.map((id) => JSON.stringify(id)).join(", ")}`);
  }
  let waves: string[][] = [];
  try {
    waves = computeWaves(workflow.steps);
  } catch (error) {
    errors.push(formatErrorMessage(error));
  }
  if (errors.length) return { ok: false, errors };

  const known = new Set([...listFirstClassMembers(manifest).map((member) => member.id), ...manifest.ephemerals.map((entry) => entry.id)]);
  const warnings: string[] = [];
  for (const step of workflow.steps) {
    if (!known.has(step.runner)) warnings.push(`step ${JSON.stringify(step.id)} runner ${JSON.stringify(step.runner)} is not a squad member or profile`);
    if (step.ephemeral && !known.has(step.ephemeral)) warnings.push(`step ${JSON.stringify(step.id)} names unknown profile ${JSON.stringify(step.ephemeral)}`);
  }
  const runnableSteps = waves.flat();
  const approvalSteps = runnableSteps.filter((id) => workflow.steps.some((step) => step.id === id && step.approval));
  return { ok: true, waves, approvalSteps, runnableSteps, ...(warnings.length ? { warnings } : {}) };
}

/** Who actually does a step: the profile lane when it delegates, otherwise the runner. */
function workerOf(step: SquadWorkflowStep): string {
  return step.ephemeral && step.ephemeralMode !== "context" ? step.ephemeral : step.runner;
}

function stepTask(step: SquadWorkflowStep): string {
  const parts = [`[${step.id}] ${step.title}`];
  if (step.notes) parts.push(step.notes);
  if (step.needs?.length) parts.push(`Waits for: ${step.needs.join(", ")}.`);
  if (step.inputs?.length) parts.push(`Inputs: ${step.inputs.join(", ")}.`);
  if (step.outputs?.length) parts.push(`Outputs: ${step.outputs.join(", ")}.`);
  if (step.check) parts.push(`Check: ${step.check}`);
  if (step.approval) parts.push(`Operator approval required: ${step.approval.prompt}`);
  return parts.join(" ");
}

function buildWorkerTasks(steps: SquadWorkflowStep[]): Map<string, string[]> {
  const tasks = new Map<string, string[]>();
  const add = (name: string, task: string) => tasks.set(name, [...(tasks.get(name) ?? []), task]);
  for (const step of steps) {
    const worker = workerOf(step);
    const delegated = worker !== step.runner;
    add(worker, stepTask(step) + (delegated ? ` Send the result to launcher @${step.runner}.` : ""));
    if (delegated) {
      const needs = step.needs?.length ? ` Waits for: ${step.needs.join(", ")}.` : "";
      add(step.runner, `[${step.id}] Launch @${worker} for ${JSON.stringify(step.title)}.${needs}`);
    }
  }
  return tasks;
}

type WorkerDraft = Omit<SwarmWorker, "steps" | "inputs" | "outputs" | "check" | "waitsFor" | "handoffs">;

function baseWorkers(manifest: SquadManifest, used: ReadonlySet<string>, shared: SwarmWorkspaceMode): WorkerDraft[] {
  const workers: WorkerDraft[] = listFirstClassMembers(manifest).map((member) => ({
    name: member.id,
    role: member.role ?? member.id,
    kind: member.tier === "coordinator" ? "lead" : "specialist",
    ...(member.model ? { model: member.model } : {}),
    ...(member.effort ? { effort: member.effort, thinking: effortToThinking(member.effort) } : {}),
    workspace: shared,
    readOnly: false,
    skills: [...(member.skills ?? [])],
    tools: structuredClone(member.tools ?? {}),
  }));
  for (const profile of manifest.ephemerals.filter((entry) => used.has(entry.id))) workers.push(profileWorker(profile, shared));
  return workers;
}

function profileWorker(profile: SquadEphemeral, shared: SwarmWorkspaceMode): WorkerDraft {
  const thinking = profile.thinking ?? (profile.effort ? effortToThinking(profile.effort) : undefined);
  const effort = profile.effort ?? (profile.thinking ? thinkingToEffort(profile.thinking) : undefined);
  const allow = profile.tools?.allow;
  const readOnly = Boolean(allow?.length && allow.every((tool) => READ_TOOLS.has(tool)));
  return {
    name: profile.id,
    role: clip(profile.purpose, 120),
    kind: "profile",
    ...(profile.model ? { model: profile.model } : {}),
    ...(effort ? { effort } : {}),
    ...(thinking ? { thinking } : {}),
    workspace: readOnly ? "inherit" : shared,
    readOnly,
    skills: [...(profile.skills ?? [])],
    tools: structuredClone(profile.tools ?? {}),
  };
}

function gateWorker(name: string, kind: "verifier" | "monitor", role: string, lead: string): SwarmWorker {
  return {
    name, role, kind, workspace: "inherit", readOnly: true, skills: [], tools: { allow: ["read"], deny: [...WRITE_TOOLS] },
    steps: [], inputs: [], outputs: [], waitsFor: [], handoffs: [`@${lead}`],
  };
}

function freeName(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

function buildThreads(workflow: SquadWorkflow, manifest: SquadManifest, waves: string[][]): { threads: SwarmThread[]; steps: SwarmPlanStep[] } {
  const byId = new Map(workflow.steps.map((step) => [step.id, step]));
  const domains = new Map<string, string | undefined>();
  for (const member of listFirstClassMembers(manifest)) domains.set(member.id, member.domain);
  for (const profile of manifest.ephemerals) domains.set(profile.id, profile.domain);
  const steps: SwarmPlanStep[] = [];
  const threads = waves.map((wave, index): SwarmThread => {
    const id = `wave-${index + 1}`;
    const members = wave.map((stepId) => byId.get(stepId)!);
    for (const step of members) {
      const worker = workerOf(step);
      steps.push({
        id: step.id, title: step.title, worker, thread: id, needs: [...(step.needs ?? [])],
        ...(worker !== step.runner ? { launchedBy: `@${step.runner}` } : {}),
        ...(step.approval ? { approval: step.approval.prompt } : {}),
        ...(step.check ? { check: step.check } : {}),
      });
    }
    const outputs = unique(members.flatMap((step) => step.outputs ?? []));
    const wavDomains = unique(members.map((step) => domains.get(workerOf(step))).filter((domain): domain is string => Boolean(domain)));
    return {
      id,
      title: clip(`Wave ${index + 1}: ${members.map((step) => step.title).join(", ")}`, 120),
      goal: clip(outputs.length ? `Produce ${outputs.join(", ")}` : `Complete ${members.map((step) => step.title).join(", ")}`, 240),
      tasks: unique(members.map(workerOf)),
      ...(wavDomains.length === 1 ? { domain: wavDomains[0]! } : {}),
    };
  });
  return { threads, steps };
}

/** Compiles one workflow into a swarm-plan-v1 bundle, or reports why the DAG cannot run as a swarm. */
export function compileSwarmBundle(
  manifest: SquadManifest,
  selectedWorkflow: SquadWorkflow | undefined,
  options: CompileSwarmOptions,
): { ok: true; bundle: SwarmBundle } | { ok: false; errors: string[] } {
  if (!selectedWorkflow) {
    const errors = swarmExportRestrictions(manifest);
    if (errors.length) return { ok: false, errors };
  }
  const workflow: SquadWorkflow = selectedWorkflow ?? { id: manifest.id, name: manifest.name, steps: [] };
  const valid = selectedWorkflow
    ? validateSwarmWorkflow(manifest, workflow)
    : { ok: true as const, waves: [], approvalSteps: [], runnableSteps: [] };
  if (!valid.ok) return valid;
  const byId = new Map(workflow.steps.map((step) => [step.id, step]));
  const ordered = valid.waves.flat().map((id) => byId.get(id)!);
  const workerTasks = buildWorkerTasks(ordered);
  const stepWorker = new Map(ordered.map((step) => [step.id, workerOf(step)]));
  const project = workflow.project ? listProjects(manifest).find((entry) => entry.id === workflow.project) : undefined;
  const shared: SwarmWorkspaceMode = project?.isolate === "worktree" ? "branch" : "share";

  const drafts = baseWorkers(manifest, new Set(stepWorker.values()), shared);
  for (const name of stepWorker.values()) {
    if (!drafts.some((draft) => draft.name === name)) drafts.push({ name, role: name, kind: "specialist", workspace: shared, readOnly: false, skills: [], tools: {} });
  }
  const lead = manifest.coordinator.id;
  const owners = new Map<string, string>();
  const exportLanes = new Map<string, SquadEphemeral[]>();
  for (const profile of manifest.ephemerals) {
    const owner = profile.owner;
    if (!owner) continue;
    owners.set(profile.id, owner);
    if (owner !== lead && (!selectedWorkflow || workerTasks.has(owner)) && profile.memory !== "private" && !hasEphemeralBacking(profile)) {
      exportLanes.set(owner, [...(exportLanes.get(owner) ?? []), profile]);
    }
  }

  const waitsFor = new Map<string, string[]>();
  const handoffs = new Map<string, string[]>();
  const push = (map: Map<string, string[]>, key: string, value: string) => map.set(key, unique([...(map.get(key) ?? []), value]));
  for (const step of ordered) {
    const me = workerOf(step);
    for (const need of step.needs ?? []) {
      const predecessor = stepWorker.get(need);
      if (!predecessor) continue;
      if (predecessor !== me) {
        push(waitsFor, me, `@${predecessor}`);
        push(handoffs, predecessor, `@${me}`);
      }
      if (step.runner !== me && step.runner !== predecessor) {
        push(handoffs, predecessor, `@${step.runner}`);
      }
    }
  }

  const gated = ordered.filter((step) => step.check || step.approval);
  const lanes = [...exportLanes.values()].flat();
  const taken = new Set([...drafts.map((draft) => draft.name), ...lanes.map((profile) => profile.id)]);
  const gates: SwarmWorker[] = [];
  let verifier: SwarmWorker | undefined;
  if (gated.length) {
    const role = valid.approvalSteps.length ? "Checks finished steps and holds approval gates" : "Checks finished steps";
    verifier = gateWorker(freeName(VERIFIER_WORKER, taken), "verifier", role, lead);
    taken.add(verifier.name);
    gates.push(verifier);
    for (const step of gated) {
      const me = workerOf(step);
      push(handoffs, me, `@${verifier.name}`);
      push(waitsFor, verifier.name, `@${me}`);
    }
    verifier.waitsFor = waitsFor.get(verifier.name) ?? [];
  }
  if (options.monitor) gates.push(gateWorker(freeName(MONITOR_WORKER, taken), "monitor", "Watches the board for stalls", lead));

  const workers: SwarmWorker[] = drafts.map((draft) => {
    const mine = ordered.filter((step) => stepWorker.get(step.id) === draft.name);
    const checks = mine.flatMap((step) => (step.check ? [`${step.id}: ${step.check}`] : []));
    const terminal = !(handoffs.get(draft.name)?.length) && draft.name !== lead;
    const owner = owners.get(draft.name);
    const ownedLanes = exportLanes.get(draft.name);
    return {
      ...draft,
      steps: mine.map((step) => step.id),
      inputs: unique(mine.flatMap((step) => step.inputs ?? [])),
      outputs: unique(mine.flatMap((step) => step.outputs ?? [])),
      ...(checks.length ? { check: checks.join("; ") } : {}),
      waitsFor: waitsFor.get(draft.name) ?? [],
      handoffs: handoffs.get(draft.name) ?? (terminal ? [`@${lead}`] : []),
      ...(draft.kind === "profile" && owner && owner !== draft.name ? { reportsTo: `@${owner}` } : {}),
      ...(draft.kind === "profile" && owner && owner !== lead && owner !== draft.name ? { launchedBy: `@${owner}` } : {}),
      ...(ownedLanes?.length ? { lanes: ownedLanes.map((profile) => profile.id) } : {}),
    };
  });
  const roster = [...workers, ...gates];

  const tasks = Object.fromEntries([...workerTasks].map(([name, lines]) => [name, lines.join("\n")]));
  if (verifier) {
    tasks[verifier.name] = gated
      .map((step) => (step.approval
        ? `[${step.id}] Hold the approval gate: ask the operator "${step.approval.prompt}" and wait for their answer.${step.check ? ` Then check: ${step.check}` : ""}`
        : `[${step.id}] Verify ${JSON.stringify(step.title)} from @${workerOf(step)}: ${step.check ?? ""}`))
      .join("\n");
  }
  const monitor = gates.find((gate) => gate.kind === "monitor");
  if (monitor) tasks[monitor.name] = "Watch the board. Nudge @" + lead + " once when a worker is blocked or silent; never take over a task.";

  const { threads, steps } = buildThreads(workflow, manifest, valid.waves);
  const title = clip(workflow.name ?? workflow.id, 120);
  const goal = selectedWorkflow
    ? workflow.goal ?? `Run the ${workflow.name ?? workflow.id} workflow for squad ${manifest.name ?? manifest.id}`
    : `${title} swarm run`;
  if (!selectedWorkflow) threads.push({ id: "thread-main", title: "Coordinator track", goal, tasks: [lead] });
  const plan: SwarmPlan = {
    schema: SWARM_PLAN_SCHEMA,
    squadId: manifest.id,
    ...(selectedWorkflow ? { workflowId: selectedWorkflow.id, workflowRevision: workflowRevision(selectedWorkflow) } : {}),
    runId: options.runId,
    lead,
    goal: { title, line: goal },
    tasks,
    threads,
    steps,
  };
  const profiles: SwarmProfile[] = roster.map((worker) => profileFor(manifest, worker));
  const profiledNames = new Set(profiles.map((profile) => profile.name));
  for (const profile of lanes) {
    if (!profiledNames.has(profile.id)) profiles.push(exportLane(profile));
  }
  return {
    ok: true,
    bundle: {
      plan, workers: roster, profiles, waves: valid.waves, approvalSteps: valid.approvalSteps, runnableSteps: valid.runnableSteps,
      warnings: "warnings" in valid ? (valid.warnings ?? []) : [],
    },
  };
}

function profileFor(manifest: SquadManifest, worker: SwarmWorker): SwarmProfile {
  if (worker.kind === "verifier" || worker.kind === "monitor") {
    return { name: worker.name, kind: worker.kind, purpose: worker.role, persona: worker.kind === "verifier" ? VERIFIER_PERSONA : MONITOR_PERSONA };
  }
  const member = listFirstClassMembers(manifest).find((entry) => entry.id === worker.name);
  if (member) return { name: worker.name, kind: worker.kind, purpose: worker.role, ...(member.persona ? { persona: member.persona } : {}), ...(member.domain ? { domain: member.domain } : {}) };
  const profile = manifest.ephemerals.find((entry) => entry.id === worker.name);
  return profile ? exportLane(profile) : { name: worker.name, kind: worker.kind, purpose: worker.role };
}

function exportLane(profile: SquadEphemeral): SwarmProfile {
  return {
    name: profile.id, kind: "profile", purpose: profile.purpose,
    ...(profile.persona ? { persona: profile.persona } : {}),
    ...(profile.owner ? { owner: profile.owner } : {}),
    ...(profile.domain ? { domain: profile.domain } : {}),
    ...(profile.memory ? { memory: profile.memory } : {}),
    ...(profile.runTimeoutSeconds !== undefined ? { runTimeoutSeconds: profile.runTimeoutSeconds } : {}),
    ...(profile.tools ? { tools: structuredClone(profile.tools) } : {}),
  };
}
