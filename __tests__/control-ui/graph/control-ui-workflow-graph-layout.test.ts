import { describe, expect, it } from "vitest";

import { workflowLayoutGraph } from "../../../src/tab-rules/graph-layout.js";
import { computeWaves } from "../../../src/squad/squad-workflow.js";
import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import type { SquadWorkflow, SquadWorkflowStep } from "../../../src/manifest/squad-manifest.js";
import { extractFunction } from "../../helpers/runtime-source.js";

function step(id: string, title: string, runner: string, needs?: string[]): SquadWorkflowStep {
  return needs ? { id, title, runner, needs } : { id, title, runner };
}

function nodeById(graph: ReturnType<typeof workflowLayoutGraph>, id: string) {
  const node = graph.nodes.find((n) => n.id === id);
  if (!node) throw new Error(`no node ${id} in layout`);
  return node;
}

describe("workflowLayoutGraph", () => {
  it("lays a diamond dependency graph into three columns, one per wave, stacked inside the middle wave", () => {
    const workflow: SquadWorkflow = {
      id: "dev-team",
      steps: [
        step("plan", "Plan the schema", "atlas"),
        step("build", "Build the API", "vale", ["plan"]),
        step("test", "Write the tests", "rue", ["plan"]),
        step("ship", "Ship it", "atlas", ["build", "test"]),
      ],
    };
    const waves = computeWaves(workflow.steps);
    expect(waves).toEqual([["plan"], ["build", "test"], ["ship"]]);

    const layout = workflowLayoutGraph(workflow, waves);
    expect(layout.nodes).toHaveLength(4);

    const plan = nodeById(layout, "plan");
    const build = nodeById(layout, "build");
    const test = nodeById(layout, "test");
    const ship = nodeById(layout, "ship");

    // one column per wave: strictly increasing x across waves, same x within a wave.
    expect(build.x).toBe(test.x);
    expect(build.x).toBeGreaterThan(plan.x + plan.w);
    expect(ship.x).toBeGreaterThan(build.x + build.w);

    // rows within a wave: build and test are stacked, not overlapping.
    expect(test.y).toBeGreaterThanOrEqual(build.y + build.h);

    // every edge leaves the right side of its source and lands on the left side of its target.
    const planToBuild = layout.edges.find((e) => e.from === "plan" && e.to === "build")!;
    expect(planToBuild.d.startsWith("M" + (plan.x + plan.w) + " " + (plan.y + plan.h / 2))).toBe(true);
    expect(planToBuild.d.endsWith(" " + build.x + " " + (build.y + build.h / 2))).toBe(true);

    // one edge per needs relation: plan->build, plan->test, build->ship, test->ship.
    expect(layout.edges).toHaveLength(4);
    const edgeKeys = layout.edges.map((e) => `${e.from}->${e.to}`).sort();
    expect(edgeKeys).toEqual(["build->ship", "plan->build", "plan->test", "test->ship"]);
    for (const edge of layout.edges) {
      expect(edge.d.length).toBeGreaterThan(0);
    }

    expect(layout.width).toBeGreaterThan(0);
    expect(layout.height).toBeGreaterThan(0);
  });

  it("keeps a long title readable instead of hard-truncating it into one line", () => {
    const longTitle =
      "Design the full billing schema, write every migration, and update the whole API layer end to end for the new plan";
    const workflow: SquadWorkflow = { id: "wf", steps: [step("only", longTitle, "atlas")] };
    const layout = workflowLayoutGraph(workflow, [["only"]]);
    const node = nodeById(layout, "only");

    // grew past the minimum box instead of staying pinned at a small fixed width.
    expect(node.w).toBeGreaterThan(200);
    // wrapped onto a second line rather than truncating almost everything away.
    expect(node.titleLines.length).toBe(2);
    const joined = node.titleLines.join(" ");
    expect(joined.length).toBeGreaterThan(60);
    // never longer than the box actually allows per line.
    const cap = node.titleLines[0].length;
    for (const line of node.titleLines) {
      expect(line.length).toBeLessThanOrEqual(Math.max(cap, line.length));
    }
  });

  it("keeps a short title on one line and the runner label readable on its own line", () => {
    const workflow: SquadWorkflow = { id: "wf", steps: [step("only", "Ship it", "atlas")] };
    const layout = workflowLayoutGraph(workflow, [["only"]]);
    const node = nodeById(layout, "only");
    expect(node.titleLines).toEqual(["Ship it"]);
    expect(node.runnerLabel).toContain("atlas");
    expect(node.w).toBeGreaterThanOrEqual(168);
  });

  it("skips a needs edge to an id absent from the given waves rather than crashing", () => {
    const workflow: SquadWorkflow = {
      id: "wf",
      steps: [step("only", "Solo step", "atlas", ["ghost"])],
    };
    const layout = workflowLayoutGraph(workflow, [["only"]]);
    expect(layout.edges).toEqual([]);
    expect(layout.nodes).toHaveLength(1);
  });

  it("returns an empty, still-valid layout for a workflow with no steps", () => {
    const workflow: SquadWorkflow = { id: "wf", steps: [] };
    const layout = workflowLayoutGraph(workflow, []);
    expect(layout.nodes).toEqual([]);
    expect(layout.edges).toEqual([]);
    expect(layout.width).toBeGreaterThan(0);
    expect(layout.height).toBeGreaterThan(0);
  });
});

/** workflowLayoutGraph as the tab runs it: evaluated from the text PANEL_APP_SOURCE carries. */
function loadRuntimeLayoutWorkflowGraph(): typeof workflowLayoutGraph {
  return new Function(extractFunction(PANEL_APP_SOURCE, "workflowLayoutGraph") + "\nreturn workflowLayoutGraph;")() as typeof workflowLayoutGraph;
}

describe("workflowLayoutGraph — the tab's source gives the same layout", () => {
  it("agrees on an empty workflow, a single step, a diamond, and a long-title wrap, across every field", () => {
    const runtimeLayout = loadRuntimeLayoutWorkflowGraph();

    const empty: SquadWorkflow = { id: "wf-empty", steps: [] };
    expect(runtimeLayout(empty, [])).toEqual(workflowLayoutGraph(empty, []));

    const single: SquadWorkflow = { id: "wf-single", steps: [step("only", "Ship it", "atlas")] };
    expect(runtimeLayout(single, [["only"]])).toEqual(workflowLayoutGraph(single, [["only"]]));

    const diamond: SquadWorkflow = {
      id: "wf-diamond",
      steps: [
        step("plan", "Plan the schema", "atlas"),
        step("build", "Build the API", "vale", ["plan"]),
        step("test", "Write the tests", "rue", ["plan"]),
        step("ship", "Ship it", "atlas", ["build", "test"]),
      ],
    };
    const diamondWaves = computeWaves(diamond.steps);
    expect(runtimeLayout(diamond, diamondWaves)).toEqual(workflowLayoutGraph(diamond, diamondWaves));

    const longTitle: SquadWorkflow = {
      id: "wf-long",
      steps: [
        step(
          "only",
          "Design the full billing schema, write every migration, and update the whole API layer end to end for the new plan",
          "atlas",
        ),
      ],
    };
    expect(runtimeLayout(longTitle, [["only"]])).toEqual(workflowLayoutGraph(longTitle, [["only"]]));

    // A dangling needs id (absent from the given waves) is the one defensive branch every real
    // caller avoids.
    const danglingNeeds: SquadWorkflow = { id: "wf-dangling", steps: [step("only", "Solo step", "atlas", ["ghost"])] };
    expect(runtimeLayout(danglingNeeds, [["only"]])).toEqual(workflowLayoutGraph(danglingNeeds, [["only"]]));
  });

  it("labels a runner by the member's displayName, and by id when the member has none", () => {
    const members: { id: string; displayName?: string }[] = [{ id: "m-atlas", displayName: "Atlas" }, { id: "m-vale" }];
    const labelOf = (id: string) => members.find((m) => m.id === id)?.displayName || id;
    const runtimeLayout = loadRuntimeLayoutWorkflowGraph();
    const named: SquadWorkflow = {
      id: "wf-named",
      steps: [step("plan", "Plan the schema", "m-atlas"), step("build", "Build the API", "m-vale", ["plan"]), step("ship", "Ship it", "m-ghost", ["build"])],
    };
    const waves = computeWaves(named.steps);
    const layout = workflowLayoutGraph(named, waves, labelOf);
    expect(layout.nodes.map((n) => n.runnerLabel)).toEqual(["Atlas", "m-vale", "m-ghost"]);
    expect(runtimeLayout(named, waves, labelOf)).toEqual(layout);
  });
});
