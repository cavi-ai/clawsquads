import { describe, expect, it } from "vitest";
import {
  computeWaves,
  findDanglingNeeds,
  findWorkflowCycle,
  type WorkflowStep,
} from "../../src/squad/squad-workflow.js";
import { findDuplicateStepIds } from "../../src/manifest/step-ids.js";

function ids(waves: string[][]): Set<string>[] {
  return waves.map((wave) => new Set(wave));
}

describe("computeWaves", () => {
  it("layers a linear chain one step per wave", () => {
    const steps: WorkflowStep[] = [
      { id: "a" },
      { id: "b", needs: ["a"] },
      { id: "c", needs: ["b"] },
    ];
    expect(ids(computeWaves(steps))).toEqual([new Set(["a"]), new Set(["b"]), new Set(["c"])]);
  });

  it("layers a diamond into three waves with parallel middles rejoining", () => {
    const steps: WorkflowStep[] = [
      { id: "a" },
      { id: "b", needs: ["a"] },
      { id: "c", needs: ["a"] },
      { id: "d", needs: ["b", "c"] },
    ];
    expect(ids(computeWaves(steps))).toEqual([
      new Set(["a"]),
      new Set(["b", "c"]),
      new Set(["d"]),
    ]);
  });

  it("puts independent roots in the same wave 0", () => {
    const steps: WorkflowStep[] = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(ids(computeWaves(steps))).toEqual([new Set(["a", "b", "c"])]);
  });

  it("gives every step exactly one wave appearance", () => {
    const steps: WorkflowStep[] = [
      { id: "a" },
      { id: "b", needs: ["a"] },
      { id: "c", needs: ["a"] },
      { id: "d", needs: ["b", "c"] },
      { id: "e" },
    ];
    const waves = computeWaves(steps);
    const seen = waves.flat();
    expect(seen.sort()).toEqual(["a", "b", "c", "d", "e"]);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("returns nothing for the empty list", () => {
    expect(computeWaves([])).toEqual([]);
  });

  it("throws rather than hanging on a self-edge", () => {
    const steps: WorkflowStep[] = [{ id: "a", needs: ["a"] }];
    expect(() => computeWaves(steps)).toThrow(/cycle/i);
  });

  it("throws rather than hanging on a two-node cycle", () => {
    const steps: WorkflowStep[] = [
      { id: "a", needs: ["b"] },
      { id: "b", needs: ["a"] },
    ];
    expect(() => computeWaves(steps)).toThrow(/cycle/i);
  });

  it("throws rather than hanging on a longer cycle", () => {
    const steps: WorkflowStep[] = [
      { id: "a", needs: ["c"] },
      { id: "b", needs: ["a"] },
      { id: "c", needs: ["b"] },
    ];
    expect(() => computeWaves(steps)).toThrow(/cycle/i);
  });

  it("does not let a dangling need stall the graph forever", () => {
    const steps: WorkflowStep[] = [{ id: "a", needs: ["ghost"] }, { id: "b", needs: ["a"] }];
    expect(ids(computeWaves(steps))).toEqual([new Set(["a"]), new Set(["b"])]);
  });
});

describe("findWorkflowCycle", () => {
  it("finds nothing in an acyclic graph", () => {
    const steps: WorkflowStep[] = [{ id: "a" }, { id: "b", needs: ["a"] }];
    expect(findWorkflowCycle(steps)).toBeUndefined();
  });

  it("reports a self-edge as its own two-element cycle", () => {
    const steps: WorkflowStep[] = [{ id: "a", needs: ["a"] }];
    expect(findWorkflowCycle(steps)).toEqual(["a", "a"]);
  });

  it("reports a two-node cycle in order", () => {
    const steps: WorkflowStep[] = [
      { id: "a", needs: ["b"] },
      { id: "b", needs: ["a"] },
    ];
    expect(findWorkflowCycle(steps)).toEqual(["a", "b", "a"]);
  });

  it("reports a longer cycle in order", () => {
    const steps: WorkflowStep[] = [
      { id: "a", needs: ["b"] },
      { id: "b", needs: ["c"] },
      { id: "c", needs: ["a"] },
    ];
    expect(findWorkflowCycle(steps)).toEqual(["a", "b", "c", "a"]);
  });

  it("never follows a dangling need into a false cycle", () => {
    const steps: WorkflowStep[] = [{ id: "a", needs: ["ghost"] }];
    expect(findWorkflowCycle(steps)).toBeUndefined();
  });

  it("returns nothing for the empty list", () => {
    expect(findWorkflowCycle([])).toBeUndefined();
  });
});

describe("findDanglingNeeds", () => {
  it("reports a step needing an id that does not exist", () => {
    const steps: WorkflowStep[] = [{ id: "a", needs: ["ghost", "b"] }, { id: "b" }];
    expect(findDanglingNeeds(steps)).toEqual([{ stepId: "a", missing: ["ghost"] }]);
  });

  it("reports nothing when every need resolves", () => {
    const steps: WorkflowStep[] = [{ id: "a" }, { id: "b", needs: ["a"] }];
    expect(findDanglingNeeds(steps)).toEqual([]);
  });

  it("returns nothing for the empty list", () => {
    expect(findDanglingNeeds([])).toEqual([]);
  });
});

describe("findDuplicateStepIds", () => {
  it("reports an id used by more than one step", () => {
    const steps: WorkflowStep[] = [{ id: "a" }, { id: "b" }, { id: "a" }];
    expect(findDuplicateStepIds(steps)).toEqual(["a"]);
  });

  it("reports nothing when ids are unique", () => {
    const steps: WorkflowStep[] = [{ id: "a" }, { id: "b" }];
    expect(findDuplicateStepIds(steps)).toEqual([]);
  });

  it("returns nothing for the empty list", () => {
    expect(findDuplicateStepIds([])).toEqual([]);
  });
});
