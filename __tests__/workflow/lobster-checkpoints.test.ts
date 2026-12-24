import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { openLedger } from "../../src/ledger/store.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { resumeSquadLobsterWorkflow, runSquadLobsterWorkflow, type LobsterEnvelope } from "../../src/workflow/lobster/lobster-runner.js";
import { workflowCardKey, workflowCardLabels } from "../../src/workflow/workflow-run.js";

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

async function setup() {
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-checkpoint-"));
  roots.push(stateDir);
  vi.stubEnv("OPENCLAW_STATE_DIR", stateDir);
  const parsed = parseSquadManifest({
    schemaVersion: 1, id: "team", sharedDir: "/srv/team/shared", privateRoot: "/srv/team/private",
    coordinator: { id: "lead" }, specialists: [{ id: "writer", domain: "copy" }],
    projects: [{ id: "site", path: "/srv/site" }],
    workflows: [{ id: "publish", project: "site", steps: [
      { id: "release", runner: "lead", title: "Publish report", approval: { prompt: "Publish?" } },
    ] }],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  const manifest = parsed.manifest;
  return { manifest, stateDir, workflow: manifest.workflows![0]!, env: {} };
}

function pause(resumeToken: string, approvalId = "approval"): LobsterEnvelope {
  return { ok: true, status: "needs_approval", requiresApproval: { prompt: "Publish?", items: [], resumeToken, approvalId } };
}

describe("Lobster checkpoints", () => {
  it.each(["runner", "task", "project"])("refuses a changed direct %s under an earlier approval and still permits cancellation", async change => {
    const fixture = await setup();
    const run = vi.fn(async () => ({
      code: 0, stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text: "done" }] } }), stderr: "",
    }));
    const options = { ...fixture, direct: true, approvals: { run } };
    const paused = await runSquadLobsterWorkflow(options);
    if (!paused.ok || !paused.requiresApproval) throw new Error(JSON.stringify(paused));
    const token = paused.requiresApproval.resumeToken;
    if (change === "runner") fixture.workflow.steps[0]!.runner = "writer";
    if (change === "task") fixture.workflow.steps[0]!.title = "Publish the replacement";
    if (change === "project") fixture.manifest.projects![0]!.path = "/srv/different";
    expect(await resumeSquadLobsterWorkflow({ ...options, token })).toMatchObject({
      ok: false, errors: [expect.stringMatching(/workflow has changed/i)],
    });
    expect(run).not.toHaveBeenCalled();
    expect(await resumeSquadLobsterWorkflow({ ...options, token, cancel: true })).toMatchObject({ ok: true, status: "cancelled" });
  });

  it.each(["new", "replaced", "updated", "unchanged"])("checks the original Workboard approval binding (hold: %s)", async change => {
    const fixture = await setup();
    const { workflow, manifest } = fixture;
    const card = {
      id: "hold", status: "blocked", updatedAt: 1, labels: workflowCardLabels(workflow, "release", true),
      metadata: { automation: { idempotencyKey: workflowCardKey(manifest.id, workflow.id, 1, "release") } },
    };
    const cards = change === "new" ? [] : [card];
    const run = async () => ({ code: 0, stdout: JSON.stringify({ cards }), stderr: "" });
    const ledger = openLedger(":memory:");
    const runtime = {
      runToolRequest: async () => pause("first"),
      resumeToolRequest: vi.fn(async () => ({ ok: true })),
    };
    const options = { ...fixture, direct: false, approvals: { run, ledger }, runtime };
    expect(await runSquadLobsterWorkflow(options)).toMatchObject({ ok: true, status: "needs_approval" });
    if (change === "new") cards.push(card);
    if (change === "replaced") card.id = "another";
    if (change === "updated") card.updatedAt++;
    const result = await resumeSquadLobsterWorkflow({ ...options, token: "first" });
    const allowed = change === "unchanged";
    expect(result.ok).toBe(allowed);
    expect(runtime.resumeToolRequest).toHaveBeenCalledTimes(allowed ? 1 : 0);
    expect(ledger.listWorkflowApprovals({ squad: manifest.id, workflow: workflow.id, run: 1 })).toHaveLength(allowed ? 1 : 0);
  });

  it("does not dispatch through a different configured gateway when resuming at the old URL", async () => {
    const fixture = await setup();
    const runtime = {
      runToolRequest: async () => pause("first"),
      resumeToolRequest: vi.fn(async () => ({ ok: true })),
    };
    const options = { ...fixture, direct: true, approvals: { run: vi.fn() }, runtime, gatewayUrl: "http://127.0.0.1:18789" };
    expect(await runSquadLobsterWorkflow(options)).toMatchObject({ ok: true, status: "needs_approval" });
    const changed = { ...options, token: "first", env: { OPENCLAW_GATEWAY_PORT: "19999" } };
    expect(await resumeSquadLobsterWorkflow(changed)).toMatchObject({ ok: false, errors: [expect.stringMatching(/configured.*gateway/i)] });
    expect(runtime.resumeToolRequest).not.toHaveBeenCalled();
    expect(await resumeSquadLobsterWorkflow({ ...changed, cancel: true })).toMatchObject({ ok: true });
  });

  it("refuses a checkpoint that provides no usable resume identifier", async () => {
    const fixture = await setup();
    const runtime = {
      runToolRequest: async () => pause("  ", ""),
      resumeToolRequest: vi.fn(),
    };
    expect(await runSquadLobsterWorkflow({ ...fixture, direct: true, approvals: { run: vi.fn() }, runtime }))
      .toMatchObject({ ok: false, errors: [expect.stringMatching(/resume token or approval ID/)] });
  });

  it("allows cancellation but refuses approval after the workflow is removed", async () => {
    const fixture = await setup();
    const runtime = {
      runToolRequest: async () => pause("first"),
      resumeToolRequest: vi.fn(async () => ({ ok: true, status: "cancelled" as const })),
    };
    const options = { ...fixture, direct: false, runtime };
    expect(await runSquadLobsterWorkflow(options)).toMatchObject({ ok: true, status: "needs_approval" });
    fixture.manifest.workflows = [];
    const resume = { ...options, token: "first" };
    expect(await resumeSquadLobsterWorkflow(resume)).toMatchObject({
      ok: false, errors: [expect.stringMatching(/workflow has changed/i)],
    });
    expect(runtime.resumeToolRequest).not.toHaveBeenCalled();
    expect(await resumeSquadLobsterWorkflow({ ...resume, cancel: true })).toMatchObject({ ok: true, status: "cancelled" });
  });

  it("keeps a reused short approval ID attached to the next checkpoint", async () => {
    const fixture = await setup();
    fixture.workflow.steps.push({ ...fixture.workflow.steps[0]!, id: "archive", needs: ["release"] });
    const runtime = {
      runToolRequest: async () => pause("first"),
      resumeToolRequest: vi.fn().mockResolvedValueOnce(pause("second")).mockResolvedValueOnce({ ok: true, status: "ok" }),
    };
    const options = { ...fixture, direct: true, approvals: { run: vi.fn() }, runtime };
    expect(await runSquadLobsterWorkflow(options)).toMatchObject({ ok: true, status: "needs_approval" });
    expect(await resumeSquadLobsterWorkflow({ ...options, token: "first" })).toMatchObject({ ok: true, status: "needs_approval" });
    expect(await resumeSquadLobsterWorkflow({ ...options, token: "first" })).toMatchObject({ ok: false });
    expect(await resumeSquadLobsterWorkflow({ ...options, approvalId: "approval" })).toMatchObject({ ok: true, status: "ok" });
    expect(runtime.resumeToolRequest).toHaveBeenLastCalledWith(expect.objectContaining({ token: "second" }));
  });

  it("serializes concurrent decisions using a short ID and token for the same checkpoint", async () => {
    const fixture = await setup();
    const runtime = {
      runToolRequest: async () => pause("first"),
      resumeToolRequest: vi.fn(async () => ({ ok: true })),
    };
    const options = { ...fixture, direct: true, approvals: { run: vi.fn() }, runtime };
    expect(await runSquadLobsterWorkflow(options)).toMatchObject({ ok: true, status: "needs_approval" });
    const decisions = await Promise.all([
      resumeSquadLobsterWorkflow({ ...options, token: "first" }),
      resumeSquadLobsterWorkflow({ ...options, approvalId: "approval", cancel: true }),
    ]);
    expect(decisions.filter(result => result.ok)).toHaveLength(1);
    expect(runtime.resumeToolRequest).toHaveBeenCalledTimes(1);
  });
});
