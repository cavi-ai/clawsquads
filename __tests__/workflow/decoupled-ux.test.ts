import fs from "node:fs/promises";
import { once } from "node:events";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { runPanelAction } from "../../src/control-ui/panel/panel-actions.js";
import { buildLiveData } from "../../src/control-ui/data/live-data.js";
import { buildPanelSnapshot } from "../../src/control-ui/panel/panel-data.js";
import { PANEL_PATH, registerControlUiPanel } from "../../src/control-ui/register.js";
import { openLedger } from "../../src/ledger/store.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { createNotificationReconciler } from "../../src/notifications.js";
import { createInstallHealthChecks } from "../../src/squad/lifecycle/install-checks.js";
import { WORKFLOW_RULES } from "../../src/squad/method/squad-method-workflow.js";
import { createInternalBoardPort, drainInternalBoardRuns } from "../../src/workboard/adapters/index.js";
import { shouldBypassWorkboardForWorkflow } from "../../src/workboard/dispatch-confinement.js";
import { openShellHandoffIssues } from "../../src/workflow/artifacts.js";
import { compareWorkflowEngines, defaultWorkflowEngineRegistry, resolveWorkflowEngine } from "../../src/workflow/adapters/index.js";
import { createWorkflowEngineRegistry, type WorkflowEngineAdapter } from "../../src/workflow/engine-adapter.js";
import { loadDirectWorkflowRun } from "../../src/workflow/direct/direct-runner.js";
import { saveRunState } from "../../src/workflow/direct/direct-state.js";
import { langGraphCheckpointPath, loadLangGraphCheckpoint } from "../../src/workflow/adapters/langgraph-checkpoints.js";
import { workflowLinkOfCard } from "../../src/workflow/workflow-card-link.js";
import { workflowReviewQueue } from "../../src/workflow/workflow-gates.js";
import { workflowApprovalRequest, workflowCardKey, workflowRevision } from "../../src/workflow/workflow-run.js";
import { cliHarness } from "../helpers/cli-harness.js";
import { harness } from "../helpers/panel-actions-harness.js";
import { createStaticRegistry } from "../helpers/static-registry.js";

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

  it.each([
    { hostConfig: {}, command: "openclaw.invoke --tool squad_assign" },
    { hostConfig: { plugins: { entries: { workboard: { enabled: false } } } }, command: "clawsquads.step" },
  ])("uses $command in the panel preview and Lobster export", async ({ hostConfig, command }) => {
    const { dir, manifest: squad } = await makeSquad({ engine: "lobster" });
    const manifest = { ...squad, sandbox: { enabled: false } };
    const { deps } = harness({ readHostConfig: () => hostConfig }, manifest);
    const snap = await buildPanelSnapshot({
      manifest, squads: [], squadsDir: dir, presets: [], archetypes: async () => [], hostConfig,
    });
    const exported = await runPanelAction(deps, "workflow-engine-export", { workflowId: "wf1", engine: "lobster" });

    const preview = snap.configured && snap.workflowPipelines?.wf1?.lobster;
    expect(preview).toContain(command);
    expect(exported).toMatchObject({ ok: true, content: preview });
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
    expect(openShellHandoffIssues(manifest, wf, osCfg)).toMatchObject([{ stepIndex: 0, message: expect.stringContaining("not a valid Workboard handoff path") }]);
    const openclawDirect = await makeSquad({ engine: "direct", boardAdapter: "openclaw" });
    expect(openShellHandoffIssues(openclawDirect.manifest, wf, osCfg)).toMatchObject([{ stepIndex: 0, message: expect.stringContaining("artifact handoffs") }]);

    const snap = await buildPanelSnapshot({
      manifest, squads: [], squadsDir: dir, presets: [], archetypes: async () => [], hostConfig: osCfg,
    });
    expect(snap.configured).toBe(true);
    if (!snap.configured) return;
    expect(snap.workboard.adapter).toBe("internal");
    expect(snap.workflowExecution?.wf1).toMatchObject({ effectiveEngine: "direct", bypassesWorkboard: true });
    expect(snap.workflowPipelines?.wf1?.lobster).toContain("clawsquads.step");
  });

  it("preserves Workboard history when both engines allocate on the same board", async () => {
    const { dir, manifest, workflow } = await makeSquad();
    workflow.id = "history";
    const run = async () => ({ code: 0, stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text: "step-ok" }] } }), stderr: "" });
    const board = createInternalBoardPort({ stateDir: dir, run });
    const { deps } = harness({ run, workboard: board, manifestPath: path.join(dir, "squad.json") }, manifest);
    const args = { workflowId: workflow.id };

    expect(await runPanelAction(deps, "workflow-start", { ...args, engine: "workboard" })).toMatchObject({ ok: true, run: 1 });
    await drainInternalBoardRuns(manifest.id);
    const first = await board.listCards(manifest.id);
    if (!first.ok || first.value.length !== 1) throw new Error("Workboard run was not recorded");
    const history = first.value[0];

    // Direct reserves its number before publishing a mirror. Workboard must see that reservation.
    const reachedMirror = Promise.withResolvers<void>();
    const releaseMirror = Promise.withResolvers<void>();
    const directBoard = { ...board, async upsertBoard(spec: Parameters<typeof board.upsertBoard>[0]) {
      reachedMirror.resolve();
      await releaseMirror.promise;
      return board.upsertBoard(spec);
    } };
    const nextDirect = runPanelAction({ ...deps, workboard: directBoard }, "workflow-start", { ...args, engine: "direct" });
    try {
      await Promise.race([reachedMirror.promise, nextDirect.then(() => { throw new Error("Direct run never reached its board mirror"); })]);
      expect(await runPanelAction(deps, "workflow-start", { ...args, engine: "workboard" })).toMatchObject({ ok: true, run: 3 });
    } finally {
      releaseMirror.resolve();
      await nextDirect;
    }
    expect(await nextDirect).toMatchObject({ ok: true, run: 2, status: "ok" });
    await drainInternalBoardRuns(manifest.id);
    const cards = await board.listCards(manifest.id);
    if (!cards.ok) throw new Error(cards.errors.join("\n"));
    expect(cards.value.find((card) => card.id === history?.id)).toEqual(history);
    expect(cards.value.map(workflowLinkOfCard)).toEqual([
      { squadId: manifest.id, workflowId: workflow.id, run: 1, stepId: "plan" },
      { squadId: manifest.id, workflowId: workflow.id, run: 3, stepId: "plan" },
      { squadId: manifest.id, workflowId: workflow.id, run: 2, stepId: "plan", engine: "direct" },
    ]);
  });

  it("requires an explicit fresh review to bind and release an older Workboard hold", async ({ onTestFinished }) => {
    const { dir, manifest, workflow } = await makeSquad();
    workflow.id = "review-older-hold";
    workflow.steps[0]!.approval = { prompt: "Start the plan?" };
    const ledger = openLedger(":memory:");
    onTestFinished(() => ledger.close());
    const run = async () => ({ code: 0, stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text: "planned" }] } }), stderr: "" });
    const board = createInternalBoardPort({ stateDir: dir, run });
    const { deps } = harness({ run, ledger, workboard: board, manifestPath: path.join(dir, "squad.json") }, manifest);
    await runPanelAction(deps, "workflow-start", { workflowId: workflow.id, engine: "workboard" });
    const listed = await board.listCards(manifest.id);
    if (!listed.ok || !listed.value[0]) throw new Error("Missing held step");
    const card = listed.value[0];
    const labels = (card.labels as string[]).filter(label => !label.startsWith("clawsquads:v:"));
    expect(await board.updateCard({ id: String(card.id), patch: { labels } })).toMatchObject({ ok: true });
    const live = await buildLiveData(manifest, {}, { run, workboard: board });
    if (!live.cards.ok) throw new Error(live.cards.reason);
    const [gate] = live.cards.data.pendingApprovals ?? [];
    expect(gate).toMatchObject({ cardId: card.id, rebind: true });
    if (!gate) throw new Error("Missing approval");
    expect(workflowApprovalRequest(manifest.id, gate)).toMatchObject({
      description: expect.stringContaining("Bind this card to the current workflow"),
      detail: "Start the plan?", allowedDecisions: ["allow-once", "deny"],
    });
    expect(await runPanelAction(deps, "workflow-approve", { ...gate, rebind: false })).toMatchObject({ ok: false });
    expect(await runPanelAction(deps, "workflow-approve", { ...gate, updatedAt: 1 })).toMatchObject({ ok: false });
    expect(await board.showCard(gate.cardId)).toMatchObject({ value: { status: "blocked", labels } });
    expect(await runPanelAction(deps, "workflow-approve", gate)).toMatchObject({ ok: true, run: 1 });
    await drainInternalBoardRuns(manifest.id);
    expect(await board.showCard(gate.cardId)).toMatchObject({ value: {
      status: "done", labels: expect.arrayContaining(["clawsquads:v:" + workflowRevision(workflow)]),
    } });
    expect(await runPanelAction(deps, "workflow-approve", gate)).toMatchObject({ ok: false });
  });

  it("keeps an older Workboard approval actionable alongside a newer Direct approval", async ({ onTestFinished }) => {
    const { dir, manifest, workflow } = await makeSquad();
    workflow.id = "parallel-approvals";
    workflow.steps[0]!.approval = { prompt: "Start the plan?" };
    const ledger = openLedger(":memory:");
    onTestFinished(() => ledger.close());
    const run = async () => ({ code: 0, stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text: "planned" }] } }), stderr: "" });
    const board = createInternalBoardPort({ stateDir: dir, run });
    const { deps } = harness({ run, ledger, workboard: board, manifestPath: path.join(dir, "squad.json") }, manifest);
    const args = { workflowId: workflow.id };

    expect(await runPanelAction(deps, "workflow-start", { ...args, engine: "workboard" })).toMatchObject({ ok: true, run: 1 });
    expect(await runPanelAction(deps, "workflow-start", { ...args, engine: "direct" })).toMatchObject({ ok: true, run: 2, status: "needs_approval" });
    const live = await buildLiveData(manifest, {}, { run, workboard: board });
    if (!live.cards.ok) throw new Error(live.cards.reason);
    const [workboardApproval] = live.cards.data.pendingApprovals ?? [];
    expect(workboardApproval).toMatchObject({ ...args, run: 1, stepId: "plan" });
    expect(live.cards.data.workflowRuns).toEqual({ [workflow.id]: 1 });
    expect(live.directApprovals).toMatchObject([{ ...args, run: 2, stepId: "plan" }]);

    const listed = await board.listCards(manifest.id);
    if (!listed.ok || !workboardApproval) throw new Error("Workboard approval was lost");
    expect(createNotificationReconciler().inspect(manifest, listed.value)).toEqual([workboardApproval]);
    expect(await runPanelAction(deps, "workflow-approve", workboardApproval)).toMatchObject({ ok: true, engine: "workboard", run: 1 });
    await drainInternalBoardRuns(manifest.id);
    expect(await board.showCard(workboardApproval.cardId)).toMatchObject({ ok: true, value: { status: "done" } });
    expect(await loadDirectWorkflowRun(manifest.id, "parallel-approvals-r2")).toMatchObject({ status: "needs_approval" });
    expect(await runPanelAction(deps, "workflow-start", { ...args, engine: "workboard" })).toMatchObject({ ok: true, run: 3 });
  });

  it("refuses to rebind a held card after its project workspace changes", async ({ onTestFinished }) => {
    const { dir, manifest, workflow } = await makeSquad();
    manifest.projects = [{ id: "first", path: path.join(dir, "first") }, { id: "second", path: path.join(dir, "second") }];
    workflow.project = "first";
    workflow.steps[0]!.approval = { prompt: "Start the plan?" };
    const ledger = openLedger(":memory:");
    onTestFinished(() => ledger.close());
    const run = async () => ({ code: 0, stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text: "planned" }] } }), stderr: "" });
    const board = createInternalBoardPort({ stateDir: dir, run });
    const { deps } = harness({ run, ledger, workboard: board }, manifest);
    expect(await runPanelAction(deps, "workflow-start", { workflowId: workflow.id, engine: "workboard" })).toMatchObject({ ok: true });
    const listed = await board.listCards(manifest.id);
    if (!listed.ok || !listed.value[0]) throw new Error("Missing held card");
    const cardId = String(listed.value[0].id);
    const labels = (listed.value[0].labels as string[]).filter(label => !label.startsWith("clawsquads:v:"));
    expect(await board.updateCard({ id: cardId, patch: { labels } })).toMatchObject({ ok: true });
    const before = await buildLiveData(manifest, {}, { run, workboard: board });
    const gate = before.cards.ok && before.cards.data.pendingApprovals?.[0];
    if (!gate) throw new Error("Missing approval for the original workspace");

    workflow.project = "second";
    const after = await buildLiveData(manifest, {}, { run, workboard: board });
    expect.soft(after.cards).toMatchObject({ ok: true, data: { pendingApprovals: [] } });
    expect(await runPanelAction(deps, "workflow-approve", { ...gate, revision: workflowRevision(workflow) })).toMatchObject({ ok: false });
    expect(await board.showCard(cardId)).toMatchObject({ ok: true, value: { status: "blocked", labels } });
  });

  it("offers fresh review for a scheduled OpenShell handoff after its parent completes", async ({ onTestFinished }) => {
    const { dir, manifest, workflow } = await makeSquad();
    workflow.steps.push({ id: "release", title: "Release", runner: "dev", needs: ["plan"],
      outputs: ["release.md"], approval: { prompt: "Release?" } });
    const ledger = openLedger(":memory:");
    onTestFinished(() => ledger.close());
    const run = async () => ({ code: 0, stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text: "planned" }] } }), stderr: "" });
    const board = createInternalBoardPort({ stateDir: dir, run });
    const { deps } = harness({ run, ledger, workboard: board }, manifest);
    expect(await runPanelAction(deps, "workflow-start", { workflowId: workflow.id, engine: "workboard" })).toMatchObject({ ok: true });
    await drainInternalBoardRuns(manifest.id);
    const listed = await board.listCards(manifest.id);
    const held = listed.ok && listed.value.find(card => card.title === "Release");
    if (!held) throw new Error("Missing held card");
    expect(held).toMatchObject({ status: "scheduled", notes: expect.stringContaining("squad_handoff") });
    const cardId = String(held.id);
    const labels = (held.labels as string[]).filter(label => !label.startsWith("clawsquads:v:"));
    expect(await board.updateCard({ id: cardId, patch: { labels } })).toMatchObject({ ok: true });
    const live = await buildLiveData(manifest, {}, { run, workboard: board });
    const gate = live.cards.ok && live.cards.data.pendingApprovals?.[0];
    expect(gate).toMatchObject({ cardId, stepId: "release", rebind: true });
    if (!gate) throw new Error("Missing approval after prerequisite completion");
    expect(await runPanelAction(deps, "workflow-approve", gate)).toMatchObject({ ok: true, started: ["release"] });
  });

  it("resumes the saved Direct approval from fresh live data and updates its original mirror", async () => {
    const { dir, manifest, workflow } = await makeSquad();
    workflow.id = "review";
    workflow.steps.push({ id: "release", title: "Release", runner: "dev", needs: ["plan"], approval: { prompt: "Release?" } });
    const sessions: string[] = [];
    const run = async (args: string[]) => {
      if (args[0] === "agent") sessions.push(args[args.indexOf("--session-key") + 1]!);
      return { code: 0, stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text: "step-ok" }] } }), stderr: "" };
    };
    const board = createInternalBoardPort({ stateDir: dir, run });
    const { deps } = harness({ run, workboard: board, manifestPath: path.join(dir, "squad.json") }, manifest);
    expect(await runPanelAction(deps, "workflow-start", { workflowId: workflow.id, engine: "direct" })).toMatchObject({ ok: true, runId: "review-r1", status: "needs_approval" });

    const loaded = await buildLiveData(manifest, {}, { run, workboard: board });
    const [approval] = loaded.directApprovals ?? [];
    expect(approval).toMatchObject({ workflowId: workflow.id, runId: "review-r1", stepId: "release", stale: false });
    expect(loaded.cards).toMatchObject({ ok: true, data: { pendingApprovals: [] } });
    const held = await board.listCards(manifest.id);
    if (!held.ok || !approval) throw new Error("Direct approval was not restored");
    const mirror = held.value.find((card) => card.status === "blocked");
    if (!mirror) throw new Error("Direct approval has no held card");
    expect(approval.cardId).toBe(mirror.id);
    expect(approval.requestedAt).toBeGreaterThan(0);
    const mirroredGate = {
      workflowId: approval.workflowId, run: approval.run, stepId: approval.stepId, cardId: approval.cardId!,
      revision: workflowRevision(workflow), updatedAt: Number(mirror.updatedAt), agentId: approval.runner,
      title: approval.title, prompt: approval.prompt,
    };
    expect(workflowReviewQueue(undefined, loaded.directApprovals).all).toEqual([approval]);
    expect(workflowReviewQueue([mirroredGate], loaded.directApprovals).all).toEqual([approval]);
    expect(workflowReviewQueue([mirroredGate], [{ ...approval, stale: true }]).all).toEqual([]);
    const independentGate = { ...mirroredGate, cardId: "independent-workboard-card" };
    expect(workflowReviewQueue([independentGate], [{ ...approval, cardId: undefined }]).workboard).toEqual([independentGate]);

    expect(loaded.cards).toMatchObject({
      ok: true,
      data: { summary: { cardsReview: 1, cardsBlocked: 0, activeCards: [{ id: mirror.id, awaitingApproval: true }] } },
    });
    const devRow = loaded.matrix?.evidence.findIndex((row) => row.member === "dev");
    expect(loaded.matrix?.rows[devRow ?? -1]?.at(-1)).toBe("Approval · Release");

    const edited = structuredClone(manifest);
    edited.workflows![0]!.steps[1]!.approval!.prompt = "Release the revised plan?";
    const stale = await buildLiveData(edited, {}, { run, workboard: board });
    expect(stale.directApprovals).toMatchObject([{ runId: "review-r1", stepId: "release", stale: true }]);
    expect(stale.cards).toMatchObject({
      ok: true,
      data: { summary: { cardsReview: 0, cardsBlocked: 1, activeCards: [{ id: mirror.id, status: "blocked" }] } },
    });
    expect(stale.matrix?.rows[devRow ?? -1]?.at(-1)).toBe("blocked · Release");

    expect(await runPanelAction(deps, "workflow-approve", approval)).toMatchObject({ ok: true, engine: "direct", status: "ok" });
    expect(await loadDirectWorkflowRun(manifest.id, approval.runId)).toMatchObject({ status: "ok" });
    expect(await board.showCard(String(mirror.id))).toMatchObject({ ok: true, value: { status: "done" } });
    expect(sessions).toEqual(["clawsquads:ux-squad:wf:review:r1:plan", "clawsquads:ux-squad:wf:review:r1:release"]);
  });

  it("repairs a cancelled Direct mirror when the board comes back online", async () => {
    const { dir, manifest, workflow } = await makeSquad({ engine: "direct", boardAdapter: "internal" });
    workflow.id = "cancel-offline";
    const runId = `${workflow.id}-r1`;
    const calls: string[][] = [];
    const run = async (args: string[]) => {
      calls.push(args);
      return { code: 1, stdout: "", stderr: "Host query unavailable in this fixture" };
    };
    const board = createInternalBoardPort({ stateDir: dir, run });
    await saveRunState({
      squadId: manifest.id, workflowId: workflow.id, run: 1, runId, revision: workflowRevision(workflow),
      status: "running", steps: {}, approvedSteps: [], ownerPid: process.pid, ownerStartedAt: 0, createdAt: 1, updatedAt: 1,
    });
    const mirror = await board.createCard({
      boardId: manifest.id, idempotencyKey: workflowCardKey(manifest.id, workflow.id, 1, "plan", "direct"),
      title: "Plan", agentId: "lead", priority: "normal", status: "running",
    });
    if (!mirror.ok) throw new Error(mirror.errors.join(", "));
    const offline = { ...board, listCards: async () => ({ ok: false as const, kind: "unreadable" as const, errors: ["Board unavailable"] }) };
    const { deps } = harness({ run, workboard: offline }, manifest);
    expect(await runPanelAction(deps, "workflow-approve", { workflowId: workflow.id, runId, cancel: true })).toMatchObject({ ok: true, status: "cancelled" });
    expect(await loadDirectWorkflowRun(manifest.id, runId)).toMatchObject({ status: "cancelled" });
    expect(await board.showCard(mirror.value.cardId)).toMatchObject({ ok: true, value: { status: "running" } });

    const live = await buildLiveData(manifest, {}, { run, workboard: board });
    expect(live.interruptedDirectRuns).toBeUndefined();
    expect(await board.showCard(mirror.value.cardId)).toMatchObject({
      ok: true, value: { status: "blocked", metadata: { automation: { summary: "Cancelled by operator." } } },
    });
    expect(calls.some(([command]) => command === "agent")).toBe(false);
  });

  it.runIf(process.env.CLAWSQUADS_BROWSER === "1").each(["approve", "cancel", "langgraph"] as const)("continues a saved workflow (%s) after reloading the Workflows tab in Chrome", async (action) => {
    const { chromium } = await import("playwright-core");
    const interrupted = action === "cancel";
    const langgraph = action === "langgraph";
    const { dir, manifest, workflow } = await makeSquad({ engine: langgraph ? "langgraph" : "direct", boardAdapter: interrupted ? "internal" : "openclaw" });
    workflow.id = `reload-${action}`;
    const runId = `${workflow.id}-r1`;
    workflow.steps[0]!.approval = { prompt: "Start the plan?" };
    const manifestPath = path.join(dir, "squad.json");
    const run = async (args: string[]) => args[0] === "agent"
      ? { code: 0, stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text: "planned" }] } }), stderr: "" }
      : { code: 1, stdout: "", stderr: "Host query unavailable in this fixture" };
    const board = createInternalBoardPort({ run });
    let mirrorId: string | undefined;
    if (interrupted) {
      await saveRunState({
        squadId: manifest.id, workflowId: workflow.id, run: 1, runId, revision: workflowRevision(workflow),
        status: "running", steps: {}, approvedSteps: [], ownerPid: process.pid, ownerStartedAt: 0, createdAt: 1, updatedAt: 1,
      });
      const mirror = await board.createCard({
        boardId: manifest.id, idempotencyKey: workflowCardKey(manifest.id, workflow.id, 1, "plan", "direct"),
        title: "Plan", agentId: "lead", priority: "normal", status: "running",
      });
      if (!mirror.ok) throw new Error(mirror.errors.join(", "));
      mirrorId = mirror.value.cardId;
    } else if (!langgraph) {
      const { deps } = harness({ run, manifestPath }, manifest);
      expect(await runPanelAction(deps, "workflow-start", { workflowId: workflow.id })).toMatchObject({
        ok: true, runId, status: "needs_approval",
      });
    }

    type Route = Parameters<OpenClawPluginApi["registerHttpRoute"]>[0];
    const routes = new Map<string, Route["handler"]>();
    const api = {
      registerHttpRoute: (route: Route) => routes.set(route.path, route.handler),
      session: { controls: { registerControlUiDescriptor: () => {} } },
    } as unknown as OpenClawPluginApi;
    registerControlUiPanel(api, {
      registry: createStaticRegistry([{ id: manifest.id, path: manifestPath, manifest }]),
      ledgerPath: path.join(dir, "ledger.sqlite"), run, prewarm: false,
    });
    const decisions: unknown[] = [];
    const threadId = "reload-thread";
    const server = createServer(async (req, res) => {
      const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
      if (langgraph && pathname.startsWith("/test-langgraph/threads")) {
        res.setHeader("Content-Type", "application/json");
        if (pathname.endsWith("/threads")) res.end(JSON.stringify({ thread_id: threadId }));
        else if (pathname.endsWith("/runs/wait")) {
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(chunk);
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { command?: unknown };
          if (body.command) {
            decisions.push(body.command);
            res.end(JSON.stringify({ status: "completed" }));
          } else res.end(JSON.stringify({ __interrupt__: [{ id: "review-plan", value: { stepId: "plan" } }] }));
        } else res.end(JSON.stringify({ metadata: { squad_id: manifest.id, workflow_id: workflow.id, assistant_id: workflow.id } }));
        return;
      }
      const route = routes.get(pathname);
      if (route) void route(req, res);
      else res.writeHead(404).end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    onTestFinished(async () => {
      await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
      await browser?.close();
    }, 20_000);
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Panel listener is unavailable");
    if (langgraph) {
      const previous = process.env.LANGGRAPH_API_URL;
      process.env.LANGGRAPH_API_URL = `http://127.0.0.1:${address.port}/test-langgraph`;
      onTestFinished(() => {
        if (previous === undefined) delete process.env.LANGGRAPH_API_URL;
        else process.env.LANGGRAPH_API_URL = previous;
      });
    }

    browser = await chromium.launch({ headless: true, channel: "chrome" });
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    await page.goto(`http://127.0.0.1:${address.port}${PANEL_PATH}?squad=${manifest.id}#workflows`);
    if (langgraph) {
      await page.locator(`[data-workflow-start="${workflow.id}"]`).first().click();
      const approve = page.locator('[data-wf-langgraph-resume="approve"]');
      await approve.waitFor();
      await page.reload();
      await approve.click();
      const file = langGraphCheckpointPath(manifest.id, workflow.id);
      await expect.poll(() => loadLangGraphCheckpoint(file), { timeout: 10_000 }).toMatchObject({ threadId, closed: true });
      expect(decisions).toEqual([{ resume: { "review-plan": { approved: true, stepId: "plan" } } }]);
      return;
    }
    const button = page.locator(`[data-wf-direct-resume="${action}"][data-wf-run-id="${runId}"]`);
    await button.waitFor();
    if (mirrorId) {
      expect(await board.showCard(mirrorId)).toMatchObject({ ok: true, value: { status: "blocked" } });
      expect(await loadDirectWorkflowRun(manifest.id, runId)).toMatchObject({ status: "interrupted" });
    }
    await page.reload();
    await button.click();
    await expect.poll(() => loadDirectWorkflowRun(manifest.id, runId), { timeout: 10_000 }).toMatchObject({ status: interrupted ? "cancelled" : "ok" });
    await page.reload();
    await page.locator(`[data-workflow-start="${workflow.id}"]`).first().waitFor({ state: "attached" });
    expect(await button.count()).toBe(0);
  }, 30_000);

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
