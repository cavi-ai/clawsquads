import { describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "../../api.js";
import type { SquadManifest } from "../../src/manifest/squad-manifest.js";
import { routerFor } from "../../src/squad/squad-registry.js";
import { registerSquadWorkflowRunTool } from "../../src/workflow/workflow-run-tool.js";

function squadManifest(): SquadManifest {
  return {
    schemaVersion: 1,
    id: "career",
    name: "Career Crew",
    sharedDir: "/srv/squads/career/shared",
    privateRoot: "/srv/squads/career/private",
    coordinator: { id: "margaret", role: "Coordinator" },
    specialists: [{ id: "rev", role: "Recovery" }],
    ephemerals: [],
    workflows: [
      {
        id: "shift-pipeline",
        name: "Shift pipeline",
        goal: "Run and record shift batches",
        steps: [
          { id: "run", title: "Run shift", runner: "margaret" },
          { id: "record", title: "Record results", runner: "rev", needs: ["run"], check: "submitted.md updated" },
        ],
      },
    ],
  };
}

function setup(startWorkflow = vi.fn(async () => ({
  ok: true as const,
  workflowId: "shift-pipeline",
  run: 2,
  created: [{ stepId: "run", cardId: "c-run", runner: "margaret", parents: [] }],
  reused: [{ stepId: "record", cardId: "c-rec", runner: "rev", parents: ["c-run"] }],
  started: ["run"],
  startFailures: [],
}))) {
  const manifest = squadManifest();
  const registry = {
    get: (id: string) => (id === manifest.id ? { manifest, path: "/tmp/squad.json" } : undefined),
    byMember: (id: string) => (id === "margaret" || id === "rev" ? { manifest, path: "/tmp/squad.json" } : undefined),
    list: () => [{ id: manifest.id, manifest, path: "/tmp/squad.json" }],
  };
  const router = routerFor(registry as never);
  const onAssignment = vi.fn(async () => {});
  let factory: ((ctx: { agentId?: string; sessionKey?: string; sessionId?: string }) => {
    name: string;
    execute: (id: string, params: unknown) => Promise<{ content: Array<{ text: string }>; details: Record<string, unknown> }>;
  }) | undefined;
  const api = {
    registerTool(f: typeof factory) { factory = f; },
  } as unknown as OpenClawPluginApi;
  registerSquadWorkflowRunTool(api, { router, startWorkflow, onAssignment });
  const call = (agentId: string | undefined, params: unknown) =>
    factory!({ agentId, sessionKey: "agent:margaret:main", sessionId: "chat-1" }).execute("t1", params);
  return { call, startWorkflow, onAssignment };
}

describe("squad_workflow_run", () => {
  it("lists saved workflows in chat when workflowId is omitted", async () => {
    const h = setup();
    const res = await h.call("margaret", {});
    expect(h.startWorkflow).not.toHaveBeenCalled();
    expect(res.content[0]!.text).toContain("shift-pipeline");
    expect(res.content[0]!.text).toContain("Shift pipeline");
    expect(res.content[0]!.text).toContain("verify: submitted.md updated");
    expect(res.details).toMatchObject({ ok: true, squad: "career", workflows: [{ id: "shift-pipeline" }] });
  });

  it("starts a saved workflow immediately and binds created/reused cards to the calling session", async () => {
    const h = setup();
    const res = await h.call("margaret", { workflowId: "shift-pipeline" });
    expect(h.startWorkflow).toHaveBeenCalledWith(expect.objectContaining({ id: "career" }), "shift-pipeline");
    expect(h.onAssignment).toHaveBeenCalledTimes(2);
    expect(h.onAssignment).toHaveBeenNthCalledWith(
      1,
      { agentId: "margaret", sessionKey: "agent:margaret:main", sessionId: "chat-1" },
      "career",
      "c-run",
      expect.any(Number),
      undefined,
    );
    expect(h.onAssignment).toHaveBeenNthCalledWith(
      2,
      { agentId: "margaret", sessionKey: "agent:margaret:main", sessionId: "chat-1" },
      "career",
      "c-rec",
      expect.any(Number),
      ["c-run"],
    );
    expect(res.content[0]!.text).toContain("run 2 is active: 1 started (run), 1 created, 1 reused.");
  });

  it("refuses unknown workflows and non-members cleanly", async () => {
    const h = setup();
    await expect(h.call("margaret", { workflowId: "missing" })).rejects.toThrow(/No workflow "missing"/);
    await expect(h.call("outsider", {})).rejects.toThrow(/not a member/);
  });
});
