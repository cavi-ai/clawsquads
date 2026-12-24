// Wave layering for a workflow's steps: everything in wave N is unblocked once every step in
// waves 0..N-1 has completed. Duplicate step ids keep the last occurrence, and a `needs` id with
// no matching step counts as already satisfied, so neither can stall the layering.
export type WorkflowStep = {
  id: string;
  needs?: string[];
};

/** Every step whose needs list names a missing step. */
export function findDanglingNeeds(steps: WorkflowStep[]): { stepId: string; missing: string[] }[] {
  const ids = new Set(steps.map((step) => step.id));
  const result: { stepId: string; missing: string[] }[] = [];
  for (const step of steps) {
    const missing = (step.needs ?? []).filter((need) => !ids.has(need));
    if (missing.length > 0) result.push({ stepId: step.id, missing });
  }
  return result;
}

/** Workboard cannot attach a parent card for a missing step or an ephemeral runner. */
export function workboardDependencyErrors(steps: (WorkflowStep & { runner: string })[], ephemeralIds: ReadonlySet<string>): string[] {
  const manualSteps = new Set(steps.filter((step) => ephemeralIds.has(step.runner)).map((step) => step.id));
  const errors = findDanglingNeeds(steps).map(({ stepId, missing }) =>
    "Step " + JSON.stringify(stepId) + " has missing prerequisites: " + missing.map((id) => JSON.stringify(id)).join(", ") + ".",
  );
  for (const step of steps) {
    for (const need of step.needs ?? []) {
      if (manualSteps.has(need)) {
        const prerequisite = JSON.stringify(need);
        errors.push(
          "Step " + JSON.stringify(step.id) + " depends on " + prerequisite + ", which has an ephemeral runner. " +
          "Set a standing member as the runner of " + prerequisite + " and select the profile for delegation.",
        );
      }
    }
  }
  return errors;
}

/**
 * Finds one cycle in the `needs` graph, as an ordered id list starting and ending on the same id
 * (e.g. `["a", "b", "a"]`), suitable for joining into a message. Returns undefined for an acyclic
 * graph. A dangling `needs` id (no such step) is not part of any cycle and is never followed.
 */
export function findWorkflowCycle(steps: WorkflowStep[]): string[] | undefined {
  const byId = new Map<string, WorkflowStep>();
  for (const step of steps) {
    byId.set(step.id, step);
  }

  const state = new Map<string, "visiting" | "done">();
  const stack: string[] = [];

  function visit(id: string): string[] | undefined {
    const step = byId.get(id);
    if (!step) {
      return undefined;
    }
    if (state.get(id) === "done") {
      return undefined;
    }
    if (state.get(id) === "visiting") {
      const start = stack.indexOf(id);
      return [...stack.slice(start), id];
    }
    state.set(id, "visiting");
    stack.push(id);
    for (const need of step.needs ?? []) {
      const cycle = visit(need);
      if (cycle) {
        return cycle;
      }
    }
    stack.pop();
    state.set(id, "done");
    return undefined;
  }

  for (const step of byId.values()) {
    if (state.get(step.id) !== "done") {
      const cycle = visit(step.id);
      if (cycle) {
        return cycle;
      }
    }
  }
  return undefined;
}

/**
 * Layers steps into topological waves: everything in wave N is unblocked once every step in
 * waves 0..N-1 has completed. Each id appears in exactly one wave.
 *
 * Throws when the graph cannot be fully layered (a cycle, including a self-edge) rather than
 * returning a partial result.
 */
export function computeWaves(steps: WorkflowStep[]): string[][] {
  const byId = new Map<string, WorkflowStep>();
  for (const step of steps) {
    byId.set(step.id, step);
  }
  const ids = new Set(byId.keys());
  const uniqueSteps = [...byId.values()];

  const dependsOn = new Map<string, Set<string>>();
  for (const step of uniqueSteps) {
    dependsOn.set(step.id, new Set((step.needs ?? []).filter((need) => ids.has(need))));
  }

  const waves: string[][] = [];
  const placed = new Set<string>();

  while (placed.size < uniqueSteps.length) {
    const wave = uniqueSteps
      .map((step) => step.id)
      .filter((id) => !placed.has(id))
      .filter((id) => [...dependsOn.get(id)!].every((need) => placed.has(need)));

    if (wave.length === 0) {
      const cycle = findWorkflowCycle(uniqueSteps);
      const detail = cycle ? cycle.join(" -> ") : "unresolved dependency";
      throw new Error("squad workflow has a cycle: " + detail);
    }

    for (const id of wave) {
      placed.add(id);
    }
    waves.push(wave);
  }

  return waves;
}

export const WORKFLOW_WAVES_RULES = { functions: [findWorkflowCycle, computeWaves, findDanglingNeeds, workboardDependencyErrors] };
