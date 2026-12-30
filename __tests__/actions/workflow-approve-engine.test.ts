// `workflow-approve` without an explicit engine picks the engine from the identifiers the caller holds:
// a LangGraph thread, a Lobster resume token or approval id, a Direct run, or a Workboard card revision.
import { afterEach, describe, expect, it, vi } from "vitest";
import { runPanelAction } from "../../src/control-ui/panel/panel-actions.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import {
  createWorkflowEngineRegistry,
  type WorkflowEngineAdapter,
  type WorkflowEngineResumeContext,
} from "../../src/workflow/engine-adapter.js";
import { harness } from "../helpers/panel-actions-harness.js";

function gatedManifest(): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: "/srv/squads/alpha/shared",
    privateRoot: "/srv/squads/alpha/private",
    coordinator: { id: "member-one" },
    specialists: [{ id: "member-two", domain: "delivery" }],
    workflows: [{
      id: "wf1",
      steps: [
        { id: "draft", title: "Draft the release", runner: "member-two" },
        { id: "review", title: "Review the release", runner: "member-one", needs: ["draft"], approval: { prompt: "Ship it?" } },
      ],
    }],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("workflow-approve infers the engine through the built-in adapters", () => {
  it("sends a threadId-only approval to the LangGraph server, not to Workboard or Lobster", async () => {
    vi.stubEnv("LANGGRAPH_API_URL", "http://langgraph.test:8123");
    const engineFetch = vi.fn<typeof globalThis.fetch>(async () => new Response("{}", { status: 404 }));
    const { deps, run } = harness({ engineFetch }, gatedManifest());

    const result = await runPanelAction(deps, "workflow-approve", {
      workflowId: "wf1", threadId: "thread-7", stepId: "review", approved: true,
    });

    expect(result).toEqual({ ok: false, errors: ["LangGraph thread lookup failed (404)"] });
    expect(engineFetch).toHaveBeenCalledTimes(1);
    expect(String(engineFetch.mock.calls[0]![0])).toBe("http://langgraph.test:8123/threads/thread-7");
    expect(run).not.toHaveBeenCalled();
  });

  it("sends a token-only or approvalId-only approval to the Lobster checkpoint store", async () => {
    vi.stubEnv("LANGGRAPH_API_URL", "http://langgraph.test:8123");
    const engineFetch = vi.fn<typeof globalThis.fetch>(async () => new Response("{}", { status: 500 }));
    const { deps, run } = harness({ engineFetch }, gatedManifest());

    for (const ids of [{ token: "resume-token-1" }, { approvalId: "approval-1" }]) {
      expect(await runPanelAction(deps, "workflow-approve", { workflowId: "wf1", ...ids, approved: true }))
        .toEqual({ ok: false, errors: ["No matching Lobster checkpoint in this squad"] });
    }
    expect(engineFetch).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("refuses the inferred engine's local-only boundary the same way as an explicit one", async () => {
    const engineFetch = vi.fn<typeof globalThis.fetch>();
    const local = { ...gatedManifest(), modelRouting: "local-only" as const };
    const { deps } = harness({ engineFetch }, local);

    const inferred = await runPanelAction(deps, "workflow-approve", { workflowId: "wf1", threadId: "thread-7", stepId: "review" });
    const explicit = await runPanelAction(deps, "workflow-approve", { workflowId: "wf1", engine: "langgraph", threadId: "thread-7", stepId: "review" });

    expect(inferred.ok).toBe(false);
    expect(inferred).toEqual(explicit);
    expect(engineFetch).not.toHaveBeenCalled();
  });
});

type Resumed = { engine: string; threadId?: string; token?: string; approvalId?: string; stepId?: string; approved: boolean };

function recordingEngines() {
  const resumed: Resumed[] = [];
  const adapter = (id: string): WorkflowEngineAdapter => ({
    id,
    label: id,
    description: `${id} test engine`,
    capabilities: { parallel: false, approvalGates: true, resume: true },
    validate: () => ({ ok: true, waves: [], approvalSteps: [], runnableSteps: [] }),
    run: async () => ({ ok: false, engine: id, errors: ["not started here"] }),
    async resume(ctx: WorkflowEngineResumeContext) {
      const { threadId, token, approvalId, stepId, approved } = ctx;
      resumed.push({ engine: id, threadId, token, approvalId, stepId, approved });
      return { ok: true, engine: id, status: approved ? "ok" : "cancelled" };
    },
  });
  const registry = createWorkflowEngineRegistry(["workboard", "direct", "langgraph", "lobster"].map(adapter));
  return { registry, resumed };
}

describe("workflow-approve engine precedence", () => {
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ["a thread id", { threadId: "thread-7" }, "langgraph"],
    ["a resume token", { token: "resume-token-1" }, "lobster"],
    ["an approval id", { approvalId: "approval-1" }, "lobster"],
    ["a thread id and a token", { threadId: "thread-7", token: "resume-token-1" }, "langgraph"],
    ["a blank thread id and a token", { threadId: "   ", token: "resume-token-1" }, "lobster"],
    ["a run id and a thread id", { runId: "run-1", threadId: "thread-7" }, "direct"],
    ["an explicit engine and a thread id", { engine: "lobster", threadId: "thread-7" }, "lobster"],
    ["a card revision only", { run: 3, revision: "rev-1" }, "workboard"],
    ["no engine identifiers", {}, "workboard"],
  ];

  it.each(cases)("routes %s to the %s adapter", async (_label, ids, engine) => {
    const { registry, resumed } = recordingEngines();
    const { deps } = harness({ workflowEngines: registry }, gatedManifest());

    const result = await runPanelAction(deps, "workflow-approve", { workflowId: "wf1", stepId: "review", ...ids });

    expect(result).toEqual({ ok: true, engine, status: "ok", workflowId: "wf1" });
    expect(resumed.map((entry) => entry.engine)).toEqual([engine]);
  });

  it("passes the trimmed identifiers and a cancellation through to the inferred adapter", async () => {
    const { registry, resumed } = recordingEngines();
    const { deps } = harness({ workflowEngines: registry }, gatedManifest());

    await runPanelAction(deps, "workflow-approve", { workflowId: "wf1", stepId: " review ", threadId: " thread-7 " });
    await runPanelAction(deps, "workflow-approve", { workflowId: "wf1", approvalId: " approval-1 ", cancel: true });

    expect(resumed).toEqual([
      { engine: "langgraph", threadId: "thread-7", token: undefined, approvalId: undefined, stepId: "review", approved: true },
      { engine: "lobster", threadId: undefined, token: undefined, approvalId: "approval-1", stepId: undefined, approved: false },
    ]);
  });

  it("refuses an unknown workflow before any adapter resumes", async () => {
    const { registry, resumed } = recordingEngines();
    const { deps } = harness({ workflowEngines: registry }, gatedManifest());

    expect(await runPanelAction(deps, "workflow-approve", { workflowId: "missing", threadId: "thread-7" }))
      .toEqual({ ok: false, errors: ['no workflow "missing" in squad squad-alpha'] });
    expect(resumed).toEqual([]);
  });
});
