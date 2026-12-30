import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  compileLangGraphSpec,
  defaultWorkflowEngineRegistry,
  langGraphEngineAdapter,
  renderLangGraphPython,
} from "../../src/workflow/adapters/index.js";
import { createWorkflowEngineRegistry, type WorkflowEngineAdapter } from "../../src/workflow/engine-adapter.js";
import { runPanelAction } from "../../src/control-ui/panel/panel-actions.js";
import { buildLiveData } from "../../src/control-ui/data/live-data.js";
import { langGraphRevision } from "../../src/workflow/adapters/langgraph-checkpoints.js";
import type { SquadManifest, SquadWorkflow } from "../../src/manifest/squad-manifest.js";

function sampleManifest(): SquadManifest {
  return {
    schemaVersion: 1,
    id: "studio-team",
    name: "Studio Team",
    sharedDir: "/tmp/studio/shared",
    privateRoot: "/tmp/studio/private",
    sharedMount: "/workspace/shared",
    coordinator: { id: "lead", role: "director" },
    specialists: [
      { id: "writer", role: "scriptwriter" },
      { id: "editor", role: "video-editor" },
    ],
    ephemerals: [{ id: "qa-pass", purpose: "Check pacing and subtitles" }],
    projects: [{ id: "pilot", name: "Pilot Reel", path: "/tmp/studio/projects/pilot" }],
    sandbox: { enabled: false, backend: "docker" },
    workflows: [
      {
        id: "release-cut",
        name: "Release Cut",
        goal: "Ship one short video with approval before publish",
        project: "pilot",
        steps: [
          { id: "brief", title: "Write creative brief", runner: "lead" },
          { id: "script", title: "Draft dialogue", runner: "writer", needs: ["brief"] },
          { id: "score", title: "Draft audio cue sheet", runner: "editor", needs: ["brief"] },
          { id: "check", title: "Run pacing QA", runner: "qa-pass", needs: ["script", "score"] },
          {
            id: "publish",
            title: "Publish release cut",
            runner: "lead",
            needs: ["check"],
            approval: { prompt: "Approve final cut for release?" },
          },
        ],
      },
    ],
  } as SquadManifest;
}

describe("workflow engine adapters and LangGraph compatibility", () => {
  it("registers workboard, lobster, and langgraph in the default registry", () => {
    const ids = defaultWorkflowEngineRegistry.list().map((entry) => entry.id);
    expect(ids).toContain("workboard");
    expect(ids).toContain("lobster");
    expect(ids).toContain("langgraph");
  });

  it("compiles a workflow DAG into a canonical LangGraph StateGraph JSON spec", () => {
    const manifest = sampleManifest();
    const workflow = manifest.workflows![0]!;
    const compiled = compileLangGraphSpec(manifest, workflow);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;

    const { spec } = compiled;
    expect(spec.schemaVersion).toBe("clawsquads.langgraph.v1");
    expect(spec.graphId).toBe("studio-team:release-cut");
    expect(spec.project?.id).toBe("pilot");
    expect(spec.interruptBefore).toEqual(["publish"]);
    expect(spec.nodes.map((n) => n.id)).toEqual(["brief", "script", "score", "check", "publish"]);
    expect(spec.nodes.find((n) => n.id === "check")?.kind).toBe("ephemeral");
    expect(spec.nodes.find((n) => n.id === "brief")?.kind).toBe("standing");
    expect(spec.edges).toContainEqual({ from: "__start__", to: "brief" });
    expect(spec.edges).toContainEqual({ from: "brief", to: "script" });
    expect(spec.edges).toContainEqual({ from: "brief", to: "score" });
    expect(spec.edges).toContainEqual({ from: "publish", to: "__end__" });
  });

  it("rejects cycles and unknown projects", () => {
    const manifest = sampleManifest();
    const cyclic: SquadWorkflow = {
      id: "cyclic",
      steps: [
        { id: "a", title: "A", runner: "lead", needs: ["b"] },
        { id: "b", title: "B", runner: "writer", needs: ["a"] },
      ],
    };
    expect(compileLangGraphSpec(manifest, cyclic).ok).toBe(false);

    const badProject: SquadWorkflow = {
      id: "bad-proj",
      project: "does-not-exist",
      steps: [{ id: "a", title: "A", runner: "lead" }],
    };
    const res = compileLangGraphSpec(manifest, badProject);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errors[0]).toMatch(/unknown project/);
  });

  it("renders a StateGraph with a fan-in barrier, parallel output reducer, and explicit approval", () => {
    const manifest = sampleManifest();
    const workflow = manifest.workflows![0]!;
    const rendered = renderLangGraphPython(manifest, workflow);
    expect(rendered.ok).toBe(true);
    if (!rendered.ok) return;
    expect(rendered.python).toContain("from langgraph.graph import END, START, StateGraph");
    expect(rendered.python).toContain("MemorySaver");
    expect(rendered.python).toContain("graph.add_edge(parents if parents else START, step_id)");
    expect(rendered.python).toContain("Annotated[dict[str, Any], _merge_outputs]");
    expect(rendered.python).toContain("decision = interrupt(");
    expect(rendered.python).toContain("publish");
  });

  it("exports offline when no LANGGRAPH_API_URL is configured and rejects credentialed URLs", async () => {
    const manifest = sampleManifest();
    const workflow = manifest.workflows![0]!;
    const offline = await langGraphEngineAdapter.run({
      manifest,
      workflow,
      env: {},
    });
    expect(offline.ok).toBe(true);
    if (offline.ok) {
      expect(offline.status).toBe("exported");
      expect(offline.engine).toBe("langgraph");
    }

    const badUrl = await langGraphEngineAdapter.run({
      manifest,
      workflow,
      env: { LANGGRAPH_API_URL: "https://user:pass@langgraph.example.com" },
    });
    expect(badUrl.ok).toBe(false);
    if (!badUrl.ok) expect(badUrl.errors[0]).toMatch(/credentials/i);

    const fetch = vi.fn();
    const override = await langGraphEngineAdapter.run({
      manifest, workflow, env: {}, fetch, args: { endpointUrl: "https://example.test" },
    });
    expect(override.ok).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("dispatches to a LangGraph Server and resumes via Command(resume=...)", async () => {
    const manifest = sampleManifest();
    const workflow = manifest.workflows![0]!;
    const calls: Array<{ url: string; body: Record<string, unknown>; apiKey?: string }> = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url, body, apiKey: headers["x-api-key"] });
      if (url.endsWith("/threads")) {
        return new Response(JSON.stringify({ thread_id: "thr-123" }), { status: 200 });
      }
      if (url.endsWith("/threads/thr-123")) {
        return Response.json({ metadata: { squad_id: manifest.id, workflow_id: workflow.id, assistant_id: workflow.id } });
      }
      if (body.command) {
        return new Response(JSON.stringify({ status: "completed", step_outputs: { publish: "ok" } }), { status: 200 });
      }
      return Response.json({ __interrupt__: [{ id: "publish-interrupt", value: { stepId: "publish" } }] });
    });

    const deletedRunner = workflow.steps.find((step) => step.id === "publish")!.runner;
    const hostConfig = { agents: { list: [...new Set(workflow.steps.map((step) => step.runner))]
      .filter((runner) => runner !== deletedRunner).map((id) => ({ id })) } };
    await expect(langGraphEngineAdapter.run({
      manifest, workflow, hostConfig, env: { LANGGRAPH_API_URL: "http://127.0.0.1:8123" }, fetch: fetchMock,
    })).resolves.toMatchObject({ ok: false, errors: [expect.stringContaining("no longer configured in OpenClaw")] });
    expect(fetchMock).not.toHaveBeenCalled();

    const runRes = await langGraphEngineAdapter.run({
      manifest,
      workflow,
      env: { LANGGRAPH_API_URL: "http://127.0.0.1:8123/", LANGGRAPH_API_KEY: "test-key" },
      fetch: fetchMock as unknown as typeof globalThis.fetch,
    });
    expect(runRes.ok).toBe(true);
    if (!runRes.ok) return;
    expect(runRes.status).toBe("needs_approval");
    expect(runRes.threadId).toBe("thr-123");
    expect(runRes.approvals).toEqual([
      { stepId: "publish", approvalId: "publish-interrupt", prompt: workflow.steps.find((step) => step.id === "publish")!.approval!.prompt },
    ]);
    expect(calls[0]?.url).toBe("http://127.0.0.1:8123/threads");
    expect(calls[0]?.body.metadata.workflow_revision).toBe(langGraphRevision(manifest, workflow));
    expect(calls[0]?.apiKey).toBe("test-key");
    expect(calls[1]?.url).toBe("http://127.0.0.1:8123/threads/thr-123/runs/wait");
    expect(calls[1]?.body.input).toEqual({ squad_id: manifest.id, workflow_id: workflow.id, inputs: {} });
    const live = (current = manifest) => buildLiveData(current, {}, { run: async () => ({ code: 0, stdout: "[]", stderr: "" }) });
    expect((await live()).langGraphApprovals).toMatchObject([{ workflowId: workflow.id, threadId: "thr-123", approvals: runRes.approvals, stale: false }]);
    expect(await langGraphEngineAdapter.run({
      manifest, workflow, env: { LANGGRAPH_API_URL: "http://127.0.0.1:8123" }, fetch: fetchMock,
    })).toMatchObject({ ok: false, errors: [expect.stringContaining("already has a LangGraph run")] });
    expect(calls).toHaveLength(2);

    const moved = { ...manifest, projects: [{ ...manifest.projects![0]!, path: "/tmp/studio/projects/new-location" }] };
    expect((await live(moved)).langGraphApprovals).toMatchObject([{ threadId: "thr-123", stale: true }]);
    expect(await langGraphEngineAdapter.resume!({
      manifest: moved, workflow, threadId: "thr-123", stepId: "publish", approvalId: "publish-interrupt", approved: true,
      env: { LANGGRAPH_API_URL: "http://127.0.0.1:8123" }, fetch: fetchMock,
    })).toMatchObject({ ok: false, errors: [expect.stringContaining("workflow changed")] });
    expect(calls).toHaveLength(2);

    await expect(langGraphEngineAdapter.resume!({
      manifest, workflow, hostConfig, threadId: "thr-123", stepId: "publish", approvalId: "publish-interrupt", approved: true,
      env: { LANGGRAPH_API_URL: "http://127.0.0.1:8123" }, fetch: fetchMock,
    })).resolves.toMatchObject({ ok: false, errors: [expect.stringContaining("no longer configured in OpenClaw")] });
    expect(calls).toHaveLength(2);

    const resumeRes = await langGraphEngineAdapter.resume!({
      manifest,
      workflow,
      threadId: "thr-123",
      stepId: "publish",
      approvalId: "publish-interrupt",
      approved: true,
      env: { LANGGRAPH_API_URL: "http://127.0.0.1:8123" },
      fetch: fetchMock as unknown as typeof globalThis.fetch,
    });
    expect(resumeRes.ok).toBe(true);
    if (!resumeRes.ok) return;
    expect(resumeRes.status).toBe("ok");
    expect(calls[2]?.url).toBe("http://127.0.0.1:8123/threads/thr-123");
    expect(calls[3]?.body.command).toEqual({ resume: { "publish-interrupt": { approved: true, stepId: "publish" } } });
    expect((await live()).langGraphApprovals).toBeUndefined();

    const other = await langGraphEngineAdapter.resume!({
      manifest: { ...manifest, id: "other-team" }, workflow, threadId: "thr-123", stepId: "publish", approved: true,
      env: { LANGGRAPH_API_URL: "http://127.0.0.1:8123" },
      fetch: fetchMock as unknown as typeof globalThis.fetch,
    });
    expect(other.ok).toBe(false);
    expect(calls).toHaveLength(5);
  });

  it.each(["missing", "changed", "moved-project", "wrong-interrupt", "matching"])("checks the remote revision and gate without a local checkpoint (%s)", async (scenario) => {
    const manifest = sampleManifest();
    const workflow = manifest.workflows![0]!;
    const originalManifest = scenario === "moved-project"
      ? { ...manifest, projects: [{ ...manifest.projects![0]!, path: "/tmp/studio/projects/earlier" }] } : manifest;
    const originalRevision = langGraphRevision(
      originalManifest, scenario === "changed" ? { ...workflow, goal: "Earlier goal" } : workflow,
    );
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "langgraph-approval-"));
    const posted: string[] = [];
    try {
      const result = await langGraphEngineAdapter.resume!({
        manifest, workflow, stateDir, threadId: "thread-1", stepId: "publish", approvalId: "gate", approved: true,
        env: { LANGGRAPH_API_URL: "http://localhost:8123" },
        fetch: async (url, init) => {
          if (init?.method === "POST") {
            posted.push(String(url));
            return Response.json({ status: "ok" });
          }
          if (String(url).endsWith("/state")) return Response.json({ interrupts: [
            { id: scenario === "wrong-interrupt" ? "other" : "gate", value: { stepId: "publish" } },
          ] });
          return Response.json({ metadata: {
            squad_id: manifest.id, workflow_id: workflow.id, assistant_id: workflow.id,
            workflow_revision: scenario === "missing" ? undefined : originalRevision,
          } });
        },
      });
      expect(posted).toHaveLength(scenario === "matching" ? 1 : 0);
      expect(result.ok).toBe(scenario === "matching");
    } finally {
      await fs.rm(stateDir, { recursive: true, force: true });
    }
  });

  it("keeps a second gate stale when rejecting an older thread without local state", async () => {
    const manifest = sampleManifest();
    const workflow = manifest.workflows![0]!;
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "langgraph-reject-"));
    try {
      const options = {
        manifest, workflow, stateDir, threadId: "older", stepId: "publish", env: { LANGGRAPH_API_URL: "http://localhost:8123" },
        fetch: async (_url: unknown, init?: RequestInit) => init?.method === "POST"
          ? Response.json({ interrupts: [{ id: "next", value: { stepId: "publish" } }] })
          : Response.json({ metadata: { squad_id: manifest.id, workflow_id: workflow.id, assistant_id: workflow.id } }),
      };
      expect(await langGraphEngineAdapter.resume!({ ...options, approvalId: "previous", approved: false }))
        .toMatchObject({ ok: true, status: "needs_approval" });
      expect(await langGraphEngineAdapter.resume!({ ...options, approvalId: "next", approved: true }))
        .toMatchObject({ ok: false, errors: [expect.stringContaining("changed")] });
    } finally {
      await fs.rm(stateDir, { recursive: true, force: true });
    }
  });

  it("recovers approvals from the existing thread when the run only returns its interrupt status", async () => {
    const manifest = sampleManifest();
    const workflow = manifest.workflows![0]!;
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "langgraph-interrupt-"));
    let available = false;
    const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/threads")) return Response.json({ thread_id: "thread-1" });
      if (url.endsWith("/runs/wait")) return Response.json({ status: "interrupted" });
      if (url.endsWith("/state") && available) {
        return Response.json({ tasks: [{ interrupts: [{ id: "review-1", value: { stepId: "publish" } }] }] });
      }
      return new Response("", { status: 503 });
    });
    const options = { manifest, workflow, stateDir, env: { LANGGRAPH_API_URL: "http://localhost:8123" }, fetch };
    try {
      expect(await langGraphEngineAdapter.run(options)).toMatchObject({
        ok: true, status: "needs_approval", threadId: "thread-1", approvals: [],
      });
      available = true;
      expect(await langGraphEngineAdapter.run(options)).toMatchObject({
        ok: true, status: "needs_approval", threadId: "thread-1",
        approvals: [{ stepId: "publish", approvalId: "review-1" }],
      });
      expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
        "http://localhost:8123/threads",
        "http://localhost:8123/threads/thread-1/runs/wait",
        "http://localhost:8123/threads/thread-1/state",
        "http://localhost:8123/threads/thread-1/state",
      ]);
    } finally {
      await fs.rm(stateDir, { recursive: true, force: true });
    }
  });

  it("allows custom OSS third-party adapters to register and run through panel actions", async () => {
    const manifest = sampleManifest();
    const custom: WorkflowEngineAdapter = {
      id: "temporal-demo",
      label: "Temporal Demo",
      description: "Custom test adapter",
      capabilities: { parallel: true, approvalGates: false, resume: false },
      validate: (_m, wf) => ({ ok: true, waves: [wf.steps.map((s) => s.id)], approvalSteps: [], runnableSteps: wf.steps.map((s) => s.id) }),
      async run(ctx) {
        return { ok: true, engine: "temporal-demo", status: "ok", ranWorkflow: ctx.workflow.id };
      },
    };
    const registry = createWorkflowEngineRegistry([langGraphEngineAdapter, custom]);
    const deps = {
      run: async () => ({ code: 0, stdout: "", stderr: "" }),
      getManifest: () => manifest,
      manifestPath: "/tmp/studio/squad.json",
      identitySet: async () => ({ ok: true as const, manifest: "written" as const, host: "skipped" as const }),
      upsertBoard: async () => ({ ok: true as const, board: { id: "b1", name: "Studio" } }),
      createCard: async () => ({ ok: true as const, cardId: "c1" }),
      createLinkedCard: async () => ({ ok: true as const, cardId: "c1" }),
      mkdir: async () => undefined,
      writeNewFile: async () => {},
      getLiveCards: async () => [],
      workflowEngines: registry,
    };

    const listRes = await runPanelAction(deps, "workflow-engine-list", {});
    expect(listRes.ok).toBe(true);
    if (listRes.ok) {
      expect((listRes.engines as Array<{ id: string }>).map((e) => e.id)).toEqual(["langgraph", "temporal-demo"]);
    }

    const expRes = await runPanelAction(deps, "workflow-engine-export", {
      workflowId: "release-cut",
      engine: "langgraph",
      format: "python",
    });
    expect(expRes.ok).toBe(true);
    if (expRes.ok) expect(expRes.filename).toBe("release-cut.langgraph.py");

    const runRes = await runPanelAction(deps, "workflow-engine-run", {
      workflowId: "release-cut",
      engine: "temporal-demo",
    });
    expect(runRes.ok).toBe(true);
    if (runRes.ok) expect(runRes.ranWorkflow).toBe("release-cut");
  });

  it("exports a gated step with outputs to graph-v1 by splitting into approval gate + execution node", async () => {
    const { compileDeclarativeGraphV1 } = await import("../../src/workflow/declarative-graph.js");
    const manifest = sampleManifest();
    const workflow: SquadWorkflow = {
      id: "gated-report",
      steps: [
        { id: "draft", title: "Draft report", runner: "writer", outputs: ["report.md"], approval: { prompt: "Approve report?" } },
        { id: "publish", title: "Publish report", runner: "lead", needs: ["draft"], inputs: ["report.md"] },
      ],
    };
    const res = compileDeclarativeGraphV1(manifest, workflow);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.graph.nodes.map((n) => [n.id, n.kind])).toEqual([
      ["approve_draft", "approval"],
      ["draft", "agent"],
      ["publish", "agent"],
    ]);
    expect(res.graph.nodes[0]!.outputs).toBeUndefined();
    expect(res.graph.nodes[1]!.depends).toEqual(["approve_draft"]);
    expect(res.graph.nodes[1]!.outputs).toEqual({ out_1: "report.md" });
    expect(res.graph.nodes[2]!.depends).toEqual(["draft"]);
  });
});
