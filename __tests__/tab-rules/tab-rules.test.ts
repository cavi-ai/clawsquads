import { describe, expect, it } from "vitest";

import { INFERENCE_APP_SOURCE } from "../../src/control-ui/inference/inference-app.js";
import { LIBRARY_APP_SOURCE } from "../../src/control-ui/library/library-app.js";
import { PANEL_APP_SOURCE } from "../../src/control-ui/panel/panel-app.js";
import type { StampSummary } from "../../src/ledger/report.js";
import { parseSquadManifest, type SquadWorkflow } from "../../src/manifest/squad-manifest.js";
import { compareStamps } from "../../src/tab-rules/compare-stamps.js";
import { buildProposedManifest, deriveDomain, formForMember, formForSquad, resolveSkinShape } from "../../src/tab-rules/edit-model.js";
import { fitRow, maxRowChars, workflowLayoutGraph } from "../../src/tab-rules/graph-layout.js";
import { TAB_RULE_SETS, TAB_RULES_SOURCE } from "../../src/tab-rules/index.js";
import { computeWaves, findWorkflowCycle } from "../../src/tab-rules/workflow-waves.js";

const TAB_SCRIPT = PANEL_APP_SOURCE + LIBRARY_APP_SOURCE + INFERENCE_APP_SOURCE;
const functionNames = TAB_RULE_SETS.flatMap((set) => set.functions.map((fn) => fn.name));
const constantNames = TAB_RULE_SETS.flatMap((set) => Object.keys(set.constants ?? {}));

/** The rule source evaluated on its own, the way the tab evaluates it ahead of its chunks. */
function tabRules(): Record<string, (...args: any[]) => any> {
  return new Function('"use strict";\n' + TAB_RULES_SOURCE + "return { " + functionNames.join(", ") + " };")();
}

function stamp(runs: number, successRate: number, tokensPerRun: number, costPerRun: number | null = null): StampSummary {
  return { stampId: "s", at: 0, skillsDigest: "d", runs, completed: runs, successRate, tokensPerRun, costPerRun, medianDurationMs: 1000 };
}

describe("tab rules", () => {
  it("is plain script source: named function declarations, no template literal, no module reference", () => {
    expect(TAB_RULES_SOURCE).not.toMatch(/`|\$\{|__vi|\bimport\b/);
    for (const set of TAB_RULE_SETS) {
      for (const fn of set.functions) expect(String(fn).startsWith("function " + fn.name + "(")).toBe(true);
    }
  });

  it("opens the tab script, which declares each rule exactly once", () => {
    expect(PANEL_APP_SOURCE.startsWith('\n"use strict";\n' + TAB_RULES_SOURCE)).toBe(true);
    for (const name of functionNames) expect(TAB_SCRIPT.split("function " + name + "(").length - 1, name).toBe(1);
    for (const name of constantNames) {
      expect(TAB_SCRIPT.match(new RegExp("(?<![\\w.$])" + name + " = ", "g"))?.length, name).toBe(1);
    }
  });

  it("runs on its own and answers what the server's functions answer", () => {
    const tab = tabRules();

    expect(tab.maxRowChars(220, 11)).toBe(maxRowChars(220, 11));
    expect(tab.fitRow("LEAD · BUILDER · DELIVERY", 12)).toBe(fitRow("LEAD · BUILDER · DELIVERY", 12));

    const workflow: SquadWorkflow = {
      id: "wf",
      steps: [
        { id: "plan", title: "Plan the schema, every migration and the whole API layer end to end for the new billing plan", runner: "atlas" },
        { id: "build", title: "Build the API", runner: "vale", needs: ["plan", "ghost"] },
        { id: "test", title: "Write the tests", runner: "rue", needs: ["plan"] },
        { id: "ship", title: "Ship it", runner: "atlas", needs: ["build", "test"] },
      ],
    };
    const waves = computeWaves(workflow.steps);
    expect(tab.computeWaves(workflow.steps)).toEqual(waves);
    const labelOf = (id: string) => id.toUpperCase();
    expect(tab.workflowLayoutGraph(workflow, waves, labelOf)).toEqual(workflowLayoutGraph(workflow, waves, labelOf));
    expect(tab.workflowLayoutGraph(workflow, waves)).toEqual(workflowLayoutGraph(workflow, waves));

    const cyclic = [{ id: "a", needs: ["b"] }, { id: "b", needs: ["a"] }];
    expect(tab.findWorkflowCycle(cyclic)).toEqual(findWorkflowCycle(cyclic));
    expect(() => computeWaves(cyclic)).toThrow("squad workflow has a cycle: a -> b -> a");
    expect(() => tab.computeWaves(cyclic)).toThrow("squad workflow has a cycle: a -> b -> a");

    const pairs: [StampSummary, StampSummary][] = [
      [stamp(2, 50, 1000), stamp(9, 90, 500)],
      [stamp(5, 50, 1000, 0.2), stamp(5, 50, 880, 0.1)],
      [stamp(5, 80, 1000), stamp(5, 60, 1000)],
      [stamp(5, 80, 1000), stamp(5, 85, 1050)],
    ];
    expect(pairs.map(([before, after]) => tab.compareStamps(before, after))).toEqual(pairs.map(([before, after]) => compareStamps(before, after)));
    expect(pairs.map(([before, after]) => compareStamps(before, after).verdict)).toEqual(["insufficient", "better", "worse", "mixed"]);

    const zeroTie = compareStamps(stamp(5, 80, 0), stamp(5, 80, 0));
    expect(zeroTie.verdict).toBe("mixed");
    expect(tab.compareStamps(stamp(5, 80, 0), stamp(5, 80, 0))).toEqual(zeroTie);

    const emptyGraph = workflowLayoutGraph({ id: "empty", steps: [] }, [], undefined, 400);
    expect(emptyGraph.nodes).toEqual([]);
    expect(emptyGraph.edges).toEqual([]);
    expect(Number.isFinite(emptyGraph.width) && emptyGraph.width > 0).toBe(true);
    expect(Number.isFinite(emptyGraph.height) && emptyGraph.height > 0).toBe(true);
    expect(tab.workflowLayoutGraph({ id: "empty", steps: [] }, [], undefined, 400)).toEqual(emptyGraph);
  });

  it("builds the same forms and proposed manifests in the tab as on the server", () => {
    const tab = tabRules();
    const parsed = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-alpha",
      sharedDir: "/s/shared",
      privateRoot: "/s/private",
      coordinator: { id: "atlas", role: "commander", identity: { name: "Atlas Prime", emoji: "🧭" } },
      specialists: [{ id: "scout", role: "builder", domain: "delivery" }],
      ephemerals: [{ id: "scribe", purpose: "note taking", thinking: "low" }],
      projects: [{ id: "site", path: "/work/site" }],
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const snapshot = {
      manifest: parsed.manifest,
      members: [{ id: "scout", identity: { name: "Scout" } }],
      skin: { label: "Noir", tokens: { bg: "#000" }, shape: { radius: "md" } },
    };

    const coordinatorForm = formForMember(snapshot, "atlas");
    expect(coordinatorForm.fields).toMatchObject({ name: "Atlas Prime", emoji: "🧭", role: "commander" });
    expect(coordinatorForm.fields).not.toHaveProperty("domain");
    expect(tab.formForMember(snapshot, "atlas")).toEqual(coordinatorForm);
    expect(formForMember(snapshot, "scout").fields).toMatchObject({ name: "Scout", domain: "delivery" });
    expect(tab.formForMember(snapshot, "scout")).toEqual(formForMember(snapshot, "scout"));

    const squadForm = formForSquad(snapshot);
    expect(squadForm.fields).toMatchObject({ skinName: "Noir", skinColorBg: "#000", skinShapeRadius: "md", skinShapeDensity: "compact", projId_r0: "site" });
    expect(tab.formForSquad(snapshot)).toEqual(squadForm);

    const renamed = { ...coordinatorForm, fields: { ...coordinatorForm.fields, name: "Atlas", emoji: "" } };
    const proposed = buildProposedManifest(snapshot, renamed) as { manifest: { coordinator: { identity?: unknown } } };
    expect(proposed.manifest.coordinator.identity).toEqual({ name: "Atlas" });
    expect(tab.buildProposedManifest(snapshot, renamed)).toEqual(proposed);

    const refused = { kind: "ephemeral" as const, id: "constructor", isNew: true, fields: { purpose: "x", thinking: "extreme" } };
    expect(buildProposedManifest(snapshot, refused)).toEqual({ errors: ["Choose a supported thinking level."] });
    expect(tab.buildProposedManifest(snapshot, refused)).toEqual(buildProposedManifest(snapshot, refused));

    const agent = { id: "ops", workspace: "/home/agents/workspace-Field Ops/" };
    expect(deriveDomain(agent)).toBe("field-ops");
    expect(tab.deriveDomain(agent)).toBe("field-ops");
    expect(tab.resolveSkinShape({ shape: { radius: "lg" } })).toEqual(resolveSkinShape({ shape: { radius: "lg" } }));
    expect(new Function(TAB_RULES_SOURCE + "return AVATAR_MAX_CHARS;")()).toBe(2_800_000);
  });
});
