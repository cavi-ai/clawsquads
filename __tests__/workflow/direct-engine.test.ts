import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { parseSquadManifest, type SquadManifest, type SquadWorkflow } from "../../src/manifest/squad-manifest.js";
import {
  directStepSessionKey,
  loadDirectWorkflowRun,
  resumeDirectWorkflow,
  runDirectWorkflow,
} from "../../src/workflow/direct/direct-runner.js";
import { renderSquadPipeline, validateSquadPipeline } from "../../src/workflow/lobster/lobster-pipeline.js";
import { runSquadLobsterWorkflow } from "../../src/workflow/lobster/lobster-runner.js";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";

const dirs: string[] = [];
const servers: http.Server[] = [];

afterEach(async () => {
  while (servers.length) {
    const server = servers.pop()!;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  while (dirs.length) {
    const dir = dirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

function squad(overrides: Record<string, unknown> = {}): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "os-squad",
    sharedDir: "/tmp/os-squad/shared",
    privateRoot: "/tmp/os-squad/private",
    coordinator: { id: "lead", role: "coordinator" },
    specialists: [{ id: "builder", role: "engineer", domain: "code" }],
    sandbox: { enabled: true, backend: "openshell" },
    ...overrides,
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

function agentOk(text: string): ClawCommandResult {
  return {
    code: 0,
    stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text }] } }),
    stderr: "",
  };
}

describe("direct workflow engine (zero Workboard dependency)", () => {
  it("runs parallel waves via openclaw agent with non-main keys and propagates prior outputs", async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-direct-"));
    dirs.push(stateDir);
    const workflow: SquadWorkflow = {
      id: "ship",
      steps: [
        { id: "spec", title: "Write spec", runner: "lead" },
        { id: "assets", title: "Prep assets", runner: "builder" },
        { id: "build", title: "Implement", runner: "builder", needs: ["spec", "assets"] },
      ],
    };
    const calls: string[][] = [];
    const res = await runDirectWorkflow({
      manifest: squad(),
      workflow,
      stateDir,
      hostConfig: { plugins: { entries: { workboard: { enabled: false } } } },
      run: async (argv) => {
        calls.push(argv);
        const key = argv[argv.indexOf("--session-key") + 1]!;
        return agentOk(`done:${key}`);
      },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.status).toBe("ok");
    expect(res.completedSteps.sort()).toEqual(["assets", "build", "spec"]);
    expect(calls).toHaveLength(3);
    expect(calls.every((argv) => argv[0] === "agent")).toBe(true);
    const buildCall = calls.find((argv) => argv[argv.indexOf("--session-key") + 1] === directStepSessionKey("os-squad", "ship", 1, "build"))!;
    const buildMsg = buildCall[buildCall.indexOf("--message") + 1]!;
    expect(buildMsg).toContain(`done:${directStepSessionKey("os-squad", "ship", 1, "spec")}`);
    expect(buildMsg).toContain(`done:${directStepSessionKey("os-squad", "ship", 1, "assets")}`);
    expect(buildMsg).not.toContain("workboard_complete");
    expect(calls.some((argv) => argv.some((part) => part.includes("workboard")))).toBe(false);
  });

  it("pauses at approval gates, persists state, resumes on approve, and cancels on reject", async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-direct-gate-"));
    dirs.push(stateDir);
    const workflow: SquadWorkflow = {
      id: "release",
      steps: [
        { id: "draft", title: "Draft notes", runner: "lead" },
        { id: "publish", title: "Publish", runner: "builder", needs: ["draft"], approval: { prompt: "Ship it?" } },
      ],
    };
    const run = async (argv: string[]) => agentOk(`ok:${argv[argv.indexOf("--session-key") + 1]}`);
    const paused = await runDirectWorkflow({ manifest: squad(), workflow, stateDir, run });
    expect(paused).toMatchObject({
      ok: true,
      engine: "direct",
      status: "needs_approval",
      runId: "release-r1",
      pendingApprovals: [{ stepId: "publish", prompt: "Ship it?" }],
    });
    const saved = await loadDirectWorkflowRun("os-squad", "release-r1", stateDir);
    expect(saved?.status).toBe("needs_approval");

    const resumed = await resumeDirectWorkflow({
      manifest: squad(),
      workflow,
      runId: "release-r1",
      stepId: "publish",
      approved: true,
      stateDir,
      run,
    });
    expect(resumed).toMatchObject({ ok: true, status: "ok", completedSteps: ["draft", "publish"] });

    const paused2 = await runDirectWorkflow({ manifest: squad(), workflow, stateDir, run });
    expect(paused2).toMatchObject({ ok: true, status: "needs_approval", runId: "release-r2" });
    const cancelled = await resumeDirectWorkflow({
      manifest: squad(),
      workflow,
      runId: "release-r2",
      stepId: "publish",
      approved: false,
      stateDir,
      run,
    });
    expect(cancelled).toMatchObject({ ok: true, status: "cancelled", runId: "release-r2" });
  });

  it("reports step failures without marking downstream waves complete", async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-direct-fail-"));
    dirs.push(stateDir);
    const workflow: SquadWorkflow = {
      id: "broken",
      steps: [
        { id: "one", title: "Step one", runner: "lead" },
        { id: "two", title: "Step two", runner: "builder", needs: ["one"] },
      ],
    };
    const res = await runDirectWorkflow({
      manifest: squad(),
      workflow,
      stateDir,
      run: async () => ({ code: 1, stdout: "", stderr: "agent crashed" }),
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors[0]).toContain("one:");
    expect(res.steps?.two).toBeUndefined();
  });
});

describe("Lobster direct mode (OpenShell decoupled from Workboard)", () => {
  it("renders squad_step_run pipelines with zero squad_assign or squad_card_status calls", () => {
    const workflow: SquadWorkflow = {
      id: "direct-lob",
      steps: [
        { id: "plan", title: "Plan", runner: "lead" },
        { id: "build", title: "Build", runner: "builder", needs: ["plan"] },
      ],
    };
    const yaml = renderSquadPipeline(squad(), workflow, { direct: true });
    expect(yaml).toContain("openclaw.invoke --tool squad_step_run --action run");
    expect(yaml).not.toContain("squad_assign");
    expect(yaml).not.toContain("squad_card_status");
    expect(yaml).toContain("$plan.json.details.step.text");
    expect(validateSquadPipeline(squad(), workflow, { direct: true }).ok).toBe(true);
  });

  it("auto-selects direct mode in real @clawdbot/lobster/core runtime on OpenShell squads", async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-lob-direct-"));
    dirs.push(stateDir);
    const toolsCalled: Array<{ tool: string; args: Record<string, unknown> }> = [];
    const server = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { tool: string; args: Record<string, unknown> };
      toolsCalled.push({ tool: body.tool, args: body.args });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        ok: true,
        result: {
          content: [{ type: "text", text: `ran:${String(body.args.step)}` }],
          details: { step: { stepId: body.args.step, member: body.args.member, status: "done", text: `out:${String(body.args.step)}` } },
        },
      }));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as { port: number }).port;
    const workflow: SquadWorkflow = {
      id: "os-lob",
      steps: [
        { id: "plan", title: "Plan", runner: "lead" },
        { id: "build", title: "Build", runner: "builder", needs: ["plan"] },
      ],
    };
    const res = await runSquadLobsterWorkflow({
      manifest: squad(),
      workflow,
      stateDir,
      gatewayUrl: `http://127.0.0.1:${port}`,
      gatewayToken: "test-token",
      hostConfig: { agents: { defaults: { sandbox: { mode: "all", backend: "openshell" } } } },
    });
    expect(res, JSON.stringify(res)).toMatchObject({ ok: true, status: "ok" });
    expect(toolsCalled.map((entry) => entry.tool)).toEqual(["squad_step_run", "squad_step_run"]);
    expect(toolsCalled[1]?.args.priorOutputs).toEqual({ plan: "out:plan" });
  });
});
