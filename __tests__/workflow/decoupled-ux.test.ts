import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { runPanelAction } from "../../src/control-ui/panel/panel-actions.js";
import { buildPanelSnapshot } from "../../src/control-ui/panel/panel-data.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { createInstallHealthChecks } from "../../src/squad/lifecycle/install-checks.js";
import { WORKFLOW_RULES } from "../../src/squad/method/squad-method-workflow.js";
import { createInternalBoardPort, drainInternalBoardRuns } from "../../src/workboard/adapters/index.js";
import { shouldBypassWorkboardForWorkflow } from "../../src/workboard/dispatch-confinement.js";
import { openShellHandoffIssues } from "../../src/workflow/artifacts.js";
import { compareWorkflowEngines, defaultWorkflowEngineRegistry, resolveWorkflowEngine } from "../../src/workflow/adapters/index.js";
import { createWorkflowEngineRegistry, type WorkflowEngineAdapter } from "../../src/workflow/engine-adapter.js";
import { cliHarness } from "../helpers/cli-harness.js";
import { harness } from "../helpers/panel-actions-harness.js";

const dirs: string[] = [];
afterEach(async () => {
  await drainInternalBoardRuns();
  while (dirs.length) await fs.rm(dirs.pop()!, { recursive: true, force: true });
});

async function makeSquad(overrides: { engine?: string; boardAdapter?: string } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-ux-"));
  dirs.push(dir);
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "ux-squad",
    sharedDir: path.join(dir, "shared"),
    privateRoot: path.join(dir, "private"),
    coordinator: { id: "lead", role: "coordinator" },
    specialists: [{ id: "dev", role: "engineer", domain: "code" }],
    sandbox: { enabled: true, backend: "openshell" },
    ...(overrides.boardAdapter ? { board: { adapter: overrides.boardAdapter } } : {}),
    workflows: [{
      id: "wf1",
      ...(overrides.engine ? { engine: overrides.engine } : {}),
      steps: [{ id: "plan", title: "Plan", runner: "lead" }],
    }],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return { dir, manifest: parsed.manifest, workflow: parsed.manifest.workflows![0]! };
}

describe("adapter-first workflow engine UX", () => {
  it("resolves compatibility via adapter contract without hardcoded engine branching", async () => {
    const { manifest, workflow } = await makeSquad({ boardAdapter: "openclaw" });
    const osCfg = { agents: { defaults: { sandbox: { mode: "all", backend: "openshell" } } } };
    expect(shouldBypassWorkboardForWorkflow(manifest, workflow, osCfg)).toEqual({
      bypass: true, reason: "openshell-confinement", runners: ["lead"],
    });
    const resolved = resolveWorkflowEngine(manifest, workflow, osCfg, { defaultEngine: "workboard" });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved).toMatchObject({
      configuredEngine: "workboard",
      effectiveEngine: "direct",
      fallbackApplied: true,
      bypassesWorkboard: true,
    });

    // When using ClawSquads' internal board, workboard adapter reports compatible on OpenShell.
    const internalSquad = await makeSquad();
    const internalResolved = resolveWorkflowEngine(internalSquad.manifest, internalSquad.workflow, osCfg, { defaultEngine: "workboard" });
    expect(internalResolved.ok && internalResolved.effectiveEngine).toBe("workboard");
    expect(internalResolved.ok && internalResolved.fallbackApplied).toBe(false);
  });

  it("dispatches panel workflow-start and workflow-approve through a custom registered WorkflowEngineAdapter", async () => {
    const { dir, manifest } = await makeSquad({ engine: "acme" });
    const calls: string[] = [];
    const customAdapter: WorkflowEngineAdapter = {
      id: "acme",
      label: "Acme Engine",
      description: "Custom test adapter",
      capabilities: { parallel: false, approvalGates: true, resume: true },
      validate: () => ({ ok: true, waves: [["plan"]], approvalSteps: [], runnableSteps: ["plan"] }),
      compatibility: () => ({ compatible: true }),
      async run(ctx) {
        calls.push(`run:${ctx.workflow.id}`);
        return { ok: true, engine: "acme", status: "needs_approval", runToken: "t-1" };
      },
      async resume(ctx) {
        calls.push(`resume:${ctx.workflow.id}:${String(ctx.approved)}`);
        return { ok: true, engine: "acme", status: ctx.approved ? "ok" : "cancelled" };
      },
    };
    const registry = createWorkflowEngineRegistry([customAdapter]);
    const { deps } = harness({ workflowEngines: registry, manifestPath: path.join(dir, "squad.json") }, manifest);

    const started = await runPanelAction(deps, "workflow-start", { workflowId: "wf1" });
    expect(started).toMatchObject({ ok: true, engine: "acme", status: "needs_approval", runToken: "t-1" });
    const approved = await runPanelAction(deps, "workflow-approve", { workflowId: "wf1", engine: "acme", approve: true });
    expect(approved).toMatchObject({ ok: true, engine: "acme", status: "ok" });
    expect(calls).toEqual(["run:wf1", "resume:wf1:true"]);
  });

  it("routes CLI workflow run --dry-run through any registered engine adapter", async () => {
    const { dir, manifest } = await makeSquad();
    const squadsDir = path.join(dir, "squads");
    await fs.mkdir(path.join(squadsDir, manifest.id), { recursive: true });
    await fs.writeFile(path.join(squadsDir, manifest.id, "squad.json"), JSON.stringify(manifest));
    const stdout: string[] = [];
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: unknown) => {
      stdout.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    try {
      const cli = cliHarness({}, { squadsDir });
      await cli.run("clawsquads workflow run", { squad: manifest.id, workflow: "wf1", engine: "langgraph", dryRun: true, json: true });
    } finally {
      process.stdout.write = origWrite;
    }
    const parsed = JSON.parse(stdout.join(""));
    expect(parsed).toMatchObject({ ok: true, dryRun: true, engine: "langgraph", workflowId: "wf1" });
  });

  it("flags Workboard upfront in engine comparison and doctor only when explicitly pinned on openclaw board + OpenShell", async () => {
    const { manifest, workflow } = await makeSquad({ engine: "workboard", boardAdapter: "openclaw" });
    const osCfg = { agents: { defaults: { sandbox: { mode: "all", backend: "openshell" } } } };
    const comparison = compareWorkflowEngines(manifest, workflow, defaultWorkflowEngineRegistry, osCfg);
    const wbRow = comparison.engines.find((row) => row.id === "workboard")!;
    const directRow = comparison.engines.find((row) => row.id === "direct")!;
    expect(directRow.valid).toBe(true);
    expect(wbRow.compatible).toBe(false);
    expect(wbRow.warnings?.[0]).toMatch(/OpenShell/i);

    const rule = WORKFLOW_RULES.find((r) => r.code === "workflow-workboard-openshell")!;
    expect(rule.check(manifest, { hostConfig: osCfg } as never)).toHaveLength(1);
    const internalManifest = { ...manifest, board: undefined };
    expect(rule.check(internalManifest, { hostConfig: osCfg } as never)).toHaveLength(0);
  });

  it("downgrades plugin-workboard to info for internal-board or direct squads", async () => {
    const { manifest } = await makeSquad();
    const osCfg = { agents: { defaults: { sandbox: { mode: "all", backend: "openshell" } } } };
    const checks = createInstallHealthChecks({
      listManifests: () => [manifest],
      ledgerUnavailable: () => undefined,
      ledgerPath: "/tmp/ledger.db",
      hostPlugins: async () => [{ id: "workboard", enabled: false }],
      gatewayBuild: async () => ({ unreachable: "down" }),
      agentWorkspace: async () => undefined,
      build: { version: "1.0.0", commit: "abc", dirty: false },
    });
    const wbCheck = checks.find((c) => c.id.endsWith("plugin-workboard"))!;
    const findings = await wbCheck.detect({ cfg: osCfg } as never);
    expect(findings[0]?.severity).toBe("info");
    expect(findings[0]?.message).toMatch(/internal board/i);
  });

  it("reports unsupported OpenShell file handoffs and renders internal board metadata on PanelSnapshot", async () => {
    const { dir, manifest } = await makeSquad({ engine: "direct" });
    const osCfg = { agents: { defaults: { sandbox: { mode: "all", backend: "openshell" } } } };
    const wf = { ...manifest.workflows![0]!, steps: [{ id: "a", title: "A", runner: "lead", outputs: ["bad:name"] }] };
    expect(openShellHandoffIssues(manifest, wf, osCfg)).toMatchObject([{ stepIndex: 0, message: expect.stringContaining("artifact handoffs") }]);

    const snap = await buildPanelSnapshot({
      manifest, squads: [], squadsDir: dir, presets: [], archetypes: async () => [], hostConfig: osCfg,
    });
    expect(snap.configured).toBe(true);
    if (!snap.configured) return;
    expect(snap.workboard.adapter).toBe("internal");
    expect(snap.workflowExecution?.wf1).toMatchObject({ effectiveEngine: "direct", bypassesWorkboard: true });
    expect(snap.workflowPipelines?.wf1?.lobster).toContain("clawsquads.step");
  });

  it("mirrors direct workflow runs and approval holds into an injected board port", async () => {
    const { dir, manifest } = await makeSquad({ engine: "direct" });
    const board = createInternalBoardPort({ stateDir: dir, run: async () => ({ code: 0, stdout: "{}", stderr: "" }) });
    const run = async () => ({ code: 0, stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text: "step-ok" }] } }), stderr: "" });
    const { deps } = harness({ run, workboard: board, manifestPath: path.join(dir, "squad.json") }, manifest);
    const res = await runPanelAction(deps, "workflow-start", { workflowId: "wf1" });
    expect(res).toMatchObject({ ok: true, engine: "direct", status: "ok" });
    const cards = await board.listCards(manifest.id);
    expect(cards.ok && cards.value).toHaveLength(1);
    expect(cards.ok && cards.value[0]?.status).toBe("done");
  });
});
