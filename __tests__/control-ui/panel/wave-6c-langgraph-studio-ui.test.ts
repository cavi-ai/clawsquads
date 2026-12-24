import { describe, expect, it, vi } from "vitest";
import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { runPanelAction } from "../../../src/control-ui/panel/panel-actions.js";
import type { SquadManifest } from "../../../src/manifest/squad-manifest.js";
import { extractFunction } from "../../helpers/runtime-source.js";

function productionManifest(): SquadManifest {
  return {
    schemaVersion: 1,
    id: "studio-squad",
    name: "Studio Squad",
    sharedDir: "/tmp/studio/shared",
    privateRoot: "/tmp/studio/private",
    sharedMount: "/workspace/shared",
    coordinator: { id: "lead", role: "producer", identity: { name: "Conductor", emoji: "🎬" } },
    specialists: [],
    ephemerals: [
      { id: "audio-prof", purpose: "Audio bed" },
      { id: "visual-prof", purpose: "Storyboard" },
      { id: "copy-prof", purpose: "Captions" },
      { id: "release-prof", purpose: "Packaging" },
    ],
    sandbox: { enabled: false, backend: "docker" },
    workflows: [
      {
        id: "short-production",
        name: "Short production",
        goal: "Produce a cohesive short with parallel tracks and final approval",
        steps: [
          { id: "brief", title: "Lock creative brief", runner: "lead" },
          { id: "music", title: "Score direction", runner: "lead", ephemeral: "audio-prof", needs: ["brief"] },
          { id: "visuals", title: "Storyboard", runner: "lead", ephemeral: "visual-prof", needs: ["brief"] },
          { id: "copy", title: "Hooks and captions", runner: "lead", ephemeral: "copy-prof", needs: ["brief"] },
          { id: "release", title: "Release packet", runner: "lead", ephemeral: "release-prof", needs: ["music", "visuals", "copy"] },
          {
            id: "approve",
            title: "Approve final packet",
            runner: "lead",
            needs: ["release"],
            approval: { prompt: "Approve the final release packet?" },
          },
        ],
      },
    ],
  } as SquadManifest;
}

describe("Wave 6C — server-side LangGraph UI & 1-click studio discovery", () => {
  it("exports JSON and Python and runs offline export via workflow-engine-* panel actions on a 6-step parallel DAG", async () => {
    const manifest = productionManifest();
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
    };

    const jsonExp = await runPanelAction(deps, "workflow-engine-export", {
      workflowId: "short-production",
      engine: "langgraph",
      format: "json",
    });
    expect(jsonExp.ok).toBe(true);
    if (jsonExp.ok) {
      expect(jsonExp.filename).toBe("short-production.langgraph.json");
      const parsed = JSON.parse(String(jsonExp.content)) as { waves: string[][]; interruptBefore: string[]; nodes: unknown[] };
      expect(parsed.nodes).toHaveLength(6);
      expect(parsed.waves).toEqual([["brief"], ["music", "visuals", "copy"], ["release"], ["approve"]]);
      expect(parsed.interruptBefore).toEqual(["approve"]);
    }

    const pyExp = await runPanelAction(deps, "workflow-engine-export", {
      workflowId: "short-production",
      engine: "langgraph",
      format: "python",
    });
    expect(pyExp.ok).toBe(true);
    if (pyExp.ok) {
      expect(pyExp.filename).toBe("short-production.langgraph.py");
      expect(String(pyExp.content)).toContain("StateGraph");
      expect(String(pyExp.content)).toContain("MemorySaver");
    }

    const offlineRun = await runPanelAction(deps, "workflow-engine-run", {
      workflowId: "short-production",
      engine: "langgraph",
      dryRun: true,
    });
    expect(offlineRun.ok).toBe(true);
    if (offlineRun.ok) {
      expect(offlineRun.engine).toBe("langgraph");
      expect(offlineRun.status).toBe("exported");
    }
  });

  it("renders LangGraph exported and interrupt-resume cards cleanly", () => {
    const body =
      [
        extractFunction(PANEL_APP_SOURCE, "esc"),
        extractFunction(PANEL_APP_SOURCE, "workflowLangGraphEntry"),
        extractFunction(PANEL_APP_SOURCE, "renderWorkflowLangGraphResult"),
      ].join("\n") + "\nreturn renderWorkflowLangGraphResult;";

    const stateExported = {
      workflowLangGraph: {
        "short-production": {
          busy: false,
          error: "",
          result: {
            ok: true,
            engine: "langgraph",
            status: "exported",
            message: "No LANGGRAPH_API_URL configured; exported runnable LangGraph spec.",
            spec: { nodes: [1, 2, 3, 4, 5, 6], edges: [1, 2, 3, 4, 5, 6, 7, 8], waves: [["a"], ["b", "c"], ["d"], ["e"]], interruptBefore: ["e"] },
            python: "def build_graph(): pass",
          },
        },
      },
    };
    const renderExp = new Function("state", body)(stateExported) as (id: string) => string;
    const expHtml = renderExp("short-production");
    expect(expHtml).toContain("LangGraph exported");
    expect(expHtml).toContain("6 nodes · 8 edges · 4 waves · 1 gates");
    expect(expHtml).toContain("Copy JSON");
    expect(expHtml).toContain("Copy Python");

    const statePaused = {
      workflowLangGraph: {
        "short-production": {
          busy: false,
          error: "",
          result: {
            ok: true,
            engine: "langgraph",
            status: "needs_approval",
            threadId: "thr-99",
            approvals: [{ stepId: "approve", approvalId: "approval-99", prompt: "Approve the final release packet?" }],
          },
        },
      },
    };
    const renderPaused = new Function("state", body)(statePaused) as (id: string) => string;
    const pausedHtml = renderPaused("short-production");
    expect(pausedHtml).toContain("LangGraph interrupt");
    expect(pausedHtml).toContain("thr-99");
    expect(pausedHtml).toContain("Approve the final release packet?");
    expect(pausedHtml).toContain('data-wf-langgraph-resume="approve"');
    expect(pausedHtml).toContain('data-wf-langgraph-resume="reject"');
    expect(pausedHtml).toContain('data-wf-lg-approval="0"');
  });

  it("opens the Team art-style & avatar studio section when state.studioAutoOpen is true", () => {
    const body =
      extractFunction(PANEL_APP_SOURCE, "artStyleStudioSectionMarkup") +
      "\nfunction artStyleStudioMarkup() { return '<div data-art-studio=\"1\"></div>'; }\nreturn artStyleStudioSectionMarkup;";
    const closed = (new Function("state", body)({ studioAutoOpen: false }) as () => string)();
    const opened = (new Function("state", body)({ studioAutoOpen: true }) as () => string)();
    expect(closed).toContain('data-studio-section="1"><summary>');
    expect(opened).toContain('data-studio-section="1" open><summary>');
  });
});
