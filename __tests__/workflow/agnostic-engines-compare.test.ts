import { describe, expect, it, vi } from "vitest";
import {
  compareWorkflowEngines,
  compileDeclarativeGraphV1,
  DEFAULT_WORKFLOW_ENGINE_ID,
  defaultWorkflowEngineRegistry,
  importDeclarativeGraphToSquadWorkflow,
  resolveWorkflowEngineId,
} from "../../src/workflow/adapters/index.js";
import { createWorkflowEngineRegistry, type WorkflowEngineAdapter } from "../../src/workflow/engine-adapter.js";
import { runPanelAction } from "../../src/control-ui/panel/panel-actions.js";
import type { SquadManifest } from "../../src/manifest/squad-manifest.js";

function sampleManifest(overrides?: Partial<SquadManifest>): SquadManifest {
  return {
    schemaVersion: 1,
    id: "video-studio",
    name: "Video Studio",
    sharedDir: "/tmp/studio/shared",
    privateRoot: "/tmp/studio/private",
    sharedMount: "/workspace/shared",
    coordinator: { id: "director", role: "producer" },
    specialists: [{ id: "composer", role: "audio" }],
    ephemerals: [{ id: "visuals", purpose: "Scene renders" }],
    sandbox: { enabled: false, backend: "docker" },
    workflows: [
      {
        id: "release-video",
        name: "Release Video",
        goal: "Produce a short video with parallel audio and visual lanes",
        steps: [
          { id: "brief", title: "Lock brief", runner: "director", outputs: ["out/brief.md"] },
          { id: "audio", title: "Compose track", runner: "composer", needs: ["brief"], inputs: ["out/brief.md"], outputs: ["out/audio.wav"] },
          { id: "scenes", title: "Render scenes", runner: "director", ephemeral: "visuals", needs: ["brief"], inputs: ["out/brief.md"], outputs: ["out/scenes.json"] },
          { id: "approve", title: "Final approval", runner: "director", needs: ["audio", "scenes"], approval: { prompt: "Approve final video?" } },
        ],
      },
    ],
    ...overrides,
  } as SquadManifest;
}

describe("agnostic workflow engines — Lobster default, Graph-v1 bidirectional, and compare", () => {
  it("defaults to lobster first in the registry and respects workflow.engine / manifest.workflowEngine", () => {
    expect(DEFAULT_WORKFLOW_ENGINE_ID).toBe("lobster");
    expect(defaultWorkflowEngineRegistry.list()[0]?.id).toBe("lobster");

    const base = sampleManifest();
    const wf = base.workflows![0]!;
    expect(resolveWorkflowEngineId(base, wf)).toBe("lobster");
    expect(resolveWorkflowEngineId(sampleManifest({ workflowEngine: "langgraph" }), wf)).toBe("langgraph");
    expect(resolveWorkflowEngineId(sampleManifest({ workflowEngine: "langgraph" }), { ...wf, engine: "workboard" })).toBe("workboard");
    expect(resolveWorkflowEngineId(base, wf, "custom-engine")).toBe("custom-engine");
  });

  it("round-trips a declarative Graph v1 spec bidirectionally across Lobster, LangGraph, and Workboard", () => {
    const manifest = sampleManifest();
    const graphV1 = {
      version: 1,
      id: "music-video-graph",
      description: "Parallel production graph",
      levels: ["draft", "final"],
      nodes: [
        { id: "plan", kind: "agent", task: "Write concept brief", outputs: { brief: "out/brief.md" }, level: "draft" },
        { id: "mix", kind: "step", depends: ["plan"], inputs: ["out/brief.md"], outputs: { mix: "out/mix.wav" }, run: "render_mix", check: "check_mix", level: "final" },
        { id: "plates", kind: "worker", after: ["plan"], inputs: ["out/brief.md"], outputs: { plates: "out/plates.json" }, resources: ["gpu"] },
        { id: "signoff", kind: "approval", depends: ["mix", "plates"], task: "Approve final render?" },
      ],
    };

    const imported = importDeclarativeGraphToSquadWorkflow(graphV1, {
      defaultRunner: "director",
      runnerByKind: { step: "composer" },
      ephemeralByNode: { plates: "visuals" },
    });
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;

    const comparison = compareWorkflowEngines(manifest, imported.workflow);
    expect(comparison.defaultEngine).toBe("lobster");
    expect(comparison.configuredEngine).toBe("lobster");
    expect(comparison.engines.every((row) => row.valid)).toBe(true);
    expect(comparison.engines.find((row) => row.id === "lobster")?.approvalSteps).toEqual(["signoff"]);
    expect(comparison.engines.find((row) => row.id === "langgraph")?.artifactBytes).toBeGreaterThan(0);

    const exported = compileDeclarativeGraphV1(manifest, imported.workflow);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.graph.version).toBe(1);
    expect(exported.graph.nodes).toHaveLength(4);
    expect(exported.graph.nodes.find((n) => n.id === "signoff")?.kind).toBe("approval");

    const lgExport = defaultWorkflowEngineRegistry.get("langgraph")!.exportSpec!(manifest, imported.workflow, { format: "graph-v1" });
    expect(lgExport.ok).toBe(true);
    if (lgExport.ok) expect(lgExport.spec.filename).toBe("music-video-graph.graph.json");
  });

  it("rejects path traversal, cycles, and invalid approval outputs in declarative Graph v1", () => {
    const traversal = importDeclarativeGraphToSquadWorkflow(
      { version: 1, id: "bad-path", nodes: [{ id: "a", kind: "agent", inputs: ["../secret.txt"] }] },
      { defaultRunner: "director" },
    );
    expect(traversal.ok).toBe(false);

    const cycle = importDeclarativeGraphToSquadWorkflow(
      {
        version: 1,
        id: "cyclic",
        nodes: [
          { id: "a", kind: "agent", depends: ["b"] },
          { id: "b", kind: "agent", depends: ["a"] },
        ],
      },
      { defaultRunner: "director" },
    );
    expect(cycle.ok).toBe(false);

    const badApproval = importDeclarativeGraphToSquadWorkflow(
      {
        version: 1,
        id: "bad-approval",
        nodes: [{ id: "gate", kind: "approval", outputs: { out: "a.txt" } }],
      },
      { defaultRunner: "director" },
    );
    expect(badApproval.ok).toBe(false);
  });

  it("exposes workflow-engine-compare and workflow-graph-import via panel actions without mutating the manifest", async () => {
    const manifest = sampleManifest();
    const custom: WorkflowEngineAdapter = {
      id: "custom-dag",
      label: "Custom DAG",
      description: "Custom engine adapter",
      capabilities: { parallel: true, approvalGates: true, resume: false },
      validate: (_m, wf) => ({ ok: true, waves: [wf.steps.map((s) => s.id)], approvalSteps: [], runnableSteps: wf.steps.map((s) => s.id) }),
      async run() {
        return { ok: true, engine: "custom-dag", status: "ok" };
      },
    };
    const registry = createWorkflowEngineRegistry([
      defaultWorkflowEngineRegistry.get("lobster")!,
      defaultWorkflowEngineRegistry.get("langgraph")!,
      defaultWorkflowEngineRegistry.get("workboard")!,
      custom,
    ]);
    const deps = {
      run: vi.fn(async () => ({ code: 0, stdout: "{}", stderr: "" })),
      getManifest: () => manifest,
      manifestPath: "/tmp/studio/squad.json",
      identitySet: async () => ({ ok: true as const, manifest: "written" as const, host: "skipped" as const }),
      upsertBoard: async () => ({ ok: true as const, board: { id: "b", name: "Studio" } }),
      createCard: async () => ({ ok: true as const, cardId: "c1" }),
      createLinkedCard: async () => ({ ok: true as const, cardId: "c1" }),
      mkdir: async () => undefined,
      writeNewFile: async () => {},
      getLiveCards: async () => [],
      workflowEngines: registry,
    };

    const cmp = await runPanelAction(deps, "workflow-engine-compare", { workflowId: "release-video" });
    expect(cmp.ok).toBe(true);
    if (cmp.ok) {
      expect(cmp.defaultEngine).toBe("lobster");
      expect((cmp.engines as Array<{ id: string }>).map((e) => e.id)).toEqual(["lobster", "langgraph", "workboard", "custom-dag"]);
    }

    const beforeCount = manifest.workflows!.length;
    const imp = await runPanelAction(deps, "workflow-graph-import", {
      graph: {
        version: 1,
        id: "imported-flow",
        nodes: [
          { id: "draft", kind: "agent", task: "Draft outline" },
          { id: "review", kind: "approval", depends: ["draft"], task: "Approve outline?" },
        ],
      },
    });
    expect(imp.ok).toBe(true);
    if (imp.ok) {
      expect((imp.proposal as { id: string }).id).toBe("imported-flow");
    }
    expect(manifest.workflows).toHaveLength(beforeCount);
  });

  it("refuses to export a graph the importer would reject", () => {
    const manifest = sampleManifest();
    const workflow = manifest.workflows![0]!;
    const [first, second, ...rest] = workflow.steps;
    if (!first || !second) throw new Error("Expected two workflow steps");
    const result = compileDeclarativeGraphV1(manifest, { ...workflow, steps: [first, { ...second, outputs: first.outputs }, ...rest] });
    expect(result).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.stringContaining("collides with node")]) });
  });
});
