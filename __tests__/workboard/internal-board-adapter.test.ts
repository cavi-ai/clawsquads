import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildLiveData } from "../../src/control-ui/data/live-data.js";
import { runPanelAction } from "../../src/control-ui/panel/panel-actions.js";
import { cardDetail } from "../../src/control-ui/register/card-detail.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { openLedger, type Ledger } from "../../src/ledger/store.js";
import { withWriteLock } from "../../src/memory/fact-file.js";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { parseStepCardNotes } from "../../src/squad/squad-workflow.js";
import { cardOutcome } from "../../src/workboard/card-outcome.js";
import { createBoardAdapterRegistry } from "../../src/workboard/board-adapter.js";
import {
  boardPortFor,
  createInternalBoardPort,
  drainInternalBoardRuns,
  openclawBoardAdapter,
  resolveBoardAdapterId,
  resolveBoardPort,
} from "../../src/workboard/adapters/index.js";
import { buildWorkflowStepCardSpec, WORKFLOW_APPROVAL_LABEL, workflowCardHandoff, workflowCardKey } from "../../src/workflow/workflow-run.js";
import { harness } from "../helpers/panel-actions-harness.js";

const dirs: string[] = [];
afterEach(async () => {
  await drainInternalBoardRuns();
  while (dirs.length) await fs.rm(dirs.pop()!, { recursive: true, force: true });
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function makeManifest(dir: string, overrides: Record<string, unknown> = {}): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "os-board",
    name: "OpenShell Crew",
    sharedDir: path.join(dir, "shared"),
    privateRoot: path.join(dir, "private"),
    coordinator: { id: "lead", role: "coordinator" },
    specialists: [{ id: "dev", role: "engineer", domain: "code" }],
    sandbox: { enabled: true, backend: "openshell" },
    workflows: [{
      id: "ship",
      steps: [
        { id: "plan", title: "Plan work", runner: "lead" },
        { id: "build", title: "Build work", runner: "dev", needs: ["plan"] },
      ],
    }],
    ...overrides,
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

const agentOk = (text: string): ClawCommandResult => ({
  code: 0,
  stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text }] } }),
  stderr: "",
});

describe("squad-internal board store & WorkboardPort contract", () => {
  it("persists boards and cards with owner-only permissions, idempotency, and optimistic concurrency", async () => {
    const dir = await makeTempDir("cs-ib-crud-");
    let clock = 1_000;
    const port = createInternalBoardPort({ stateDir: dir, run: async () => agentOk("unused"), now: () => ++clock });

    const up = await port.upsertBoard({ id: "os-board", name: "OpenShell Crew" });
    expect(up.ok).toBe(true);
    const boards = await port.listBoards();
    expect(boards).toMatchObject({ ok: true, value: [{ id: "os-board", name: "OpenShell Crew" }] });

    const c1 = await port.createCard({
      boardId: "os-board",
      agentId: "lead",
      title: "Draft plan",
      priority: "normal",
      labels: ["alpha"],
      idempotencyKey: "k-1",
    });
    expect(c1.ok).toBe(true);
    if (!c1.ok) return;
    const dedup = await port.createCard({
      boardId: "os-board",
      agentId: "lead",
      title: "Draft plan",
      priority: "normal",
      idempotencyKey: "k-1",
    });
    expect(dedup).toEqual(c1);

    const cardFileStat = await fs.stat(path.join(dir, "os-board.json"));
    expect(cardFileStat.mode & 0o777).toBe(0o600);

    const shown = await port.showCard(c1.value.cardId);
    expect(shown.ok).toBe(true);
    if (!shown.ok) return;
    const rev = shown.value.updatedAt as number;

    const badMove = await port.moveCard({ id: c1.value.cardId, status: "running", expectedUpdatedAt: rev - 1 });
    expect(badMove.ok).toBe(false);

    const okMove = await port.moveCard({ id: c1.value.cardId, status: "review", expectedUpdatedAt: rev });
    expect(okMove.ok).toBe(true);

    const updated = await port.updateCard({ id: c1.value.cardId, patch: { notes: "updated notes" } });
    expect(updated.ok).toBe(true);

    const archived = await port.archiveCard({ id: c1.value.cardId });
    expect(archived.ok).toBe(true);
    const liveOnly = await port.listCards("os-board", { includeArchived: false });
    expect(liveOnly).toMatchObject({ ok: true, value: [] });
    const withArchived = await port.listCards("os-board", { includeArchived: true });
    expect(withArchived.ok && withArchived.value).toHaveLength(1);
  });

  it("executes ready cards via openclaw agent on non-main keys and auto-dispatches dependent cards", async () => {
    const dir = await makeTempDir("cs-ib-run-");
    const calls: string[][] = [];
    const port = createInternalBoardPort({
      stateDir: dir,
      run: async (argv) => {
        calls.push(argv);
        const agent = argv[argv.indexOf("--agent") + 1]!;
        return agentOk(`finished-by-${agent}`);
      },
    });
    const root = await port.createCard({ boardId: "os-board", agentId: "lead", title: "Plan", priority: "normal" });
    if (!root.ok) throw new Error(root.errors.join("; "));
    const child = await port.createCard({ boardId: "os-board", agentId: "dev", title: "Build", priority: "normal", parents: [root.value.cardId] });
    if (!child.ok) throw new Error(child.errors.join("; "));

    // Child cannot start before parent finishes.
    const premature = await port.startCard(child.value.cardId);
    expect(premature.ok).toBe(false);

    const dispatched = await port.dispatch("os-board");
    expect(dispatched).toMatchObject({ ok: true, value: { started: [root.value.cardId], startFailures: [] } });
    await drainInternalBoardRuns("os-board");

    expect(calls).toHaveLength(2);
    expect(calls[0]![0]).toBe("agent");
    expect(calls[0]![calls[0]!.indexOf("--session-key") + 1]).toContain(":card:");

    const r = await port.showCard(root.value.cardId);
    const c = await port.showCard(child.value.cardId);
    expect(r.ok && r.value.status).toBe("done");
    expect(r.ok && (r.value.metadata as { automation?: { summary?: string } }).automation?.summary).toBe("finished-by-lead");
    expect(c.ok && c.value.status).toBe("done");
    expect(c.ok && (c.value.metadata as { automation?: { summary?: string } }).automation?.summary).toBe("finished-by-dev");
  });

  it("keeps a text-only parent blocked until a retry delivers its result", async () => {
    const dir = await makeTempDir("cs-ib-result-");
    const prompts: string[] = [];
    const port = createInternalBoardPort({
      stateDir: dir,
      run: async (args) => {
        prompts.push(args[args.indexOf("--message") + 1]!);
        if (prompts.length === 1) return agentOk("Blocked: missing repository access.");
        return agentOk("Access restored. The old report said “Blocked: no access”.");
      },
    });
    const boardId = "os-board";
    const root = await port.createCard({ boardId, agentId: "lead", title: "Plan", priority: "normal" });
    if (!root.ok) throw new Error(root.errors.join("; "));
    const id = root.value.cardId;
    const child = await port.createCard({ boardId, agentId: "dev", title: "Build", priority: "normal", parents: [id] });
    if (!child.ok) throw new Error(child.errors.join("; "));

    expect(await port.startCard(id)).toMatchObject({ ok: true });
    await drainInternalBoardRuns(boardId);
    const blocked = await port.showCard(id);
    expect(blocked).toMatchObject({ ok: true, value: { status: "blocked", execution: { error: "missing repository access." } } });
    expect(blocked.ok && cardOutcome(blocked.value).result).toContain("missing repository access.");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Blocked:");
    expect(await port.showCard(child.value.cardId)).toMatchObject({ ok: true, value: { status: "todo" } });
    expect((await port.startCard(child.value.cardId)).ok).toBe(false);

    expect(await port.moveCard({ id, status: "todo" })).toMatchObject({ ok: true });
    expect(await port.startCard(id)).toMatchObject({ ok: true });
    await drainInternalBoardRuns(boardId);
    expect(prompts).toHaveLength(3);
    expect(await port.showCard(id)).toMatchObject({ ok: true, value: { status: "done" } });
    expect(await port.showCard(child.value.cardId)).toMatchObject({ ok: true, value: { status: "done" } });
  });

  it.each(["delegate", "context"] as const)("uses the selected board's %s instructions even without file transfers", async (mode) => {
    const dir = await makeTempDir("cs-ib-notes-");
    const manifest = makeManifest(dir, { sandbox: { enabled: false } });
    const workflow = manifest.workflows![0]!;
    const step = { ...workflow.steps[0]!, ephemeral: "scout", ...(mode === "context" ? { ephemeralMode: mode } : {}) };
    const render = (config: unknown) => {
      const handoff = workflowCardHandoff(manifest, workflow, config);
      const card = buildWorkflowStepCardSpec({ manifest, workflow, step, parents: [], run: 1, handoff });
      if (!card.ok) throw new Error(card.errors.join("; "));
      return card.spec.notes!;
    };
    const local = render({ plugins: { entries: { workboard: { enabled: false } } } });
    const native = render({});
    expect(local).not.toMatch(/workboard_(?:complete|block)|claim token|squad_handoff/);
    expect(local).toContain("Workflow folder:");
    expect(native).toContain("workboard_complete");
    expect(native).toContain("workboard_block");
    expect(parseStepCardNotes(local)).toEqual(parseStepCardNotes(native));
    expect(parseStepCardNotes(local)).toMatchObject({ profile: "scout", ...(mode === "context" ? { ephemeralMode: mode } : {}) });
  });

  it("keeps OpenShell handoff receipts on the parent of a delegated lane", async () => {
    const dir = await makeTempDir("cs-ib-lane-");
    const manifest = makeManifest(dir, {
      ephemerals: [{ id: "scout", purpose: "Review the plan" }],
      workflows: [{ id: "ship", steps: [
        { id: "plan", title: "Plan", runner: "lead", outputs: ["brief.md"] },
        { id: "review", title: "Review", runner: "lead", ephemeral: "scout", needs: ["plan"], inputs: ["brief.md"], outputs: ["review.md"] },
      ] }],
    });
    const workflow = manifest.workflows![0]!;
    const card = buildWorkflowStepCardSpec({
      manifest, workflow, step: workflow.steps[1]!, parents: ["plan-id"], run: 1,
      handoff: workflowCardHandoff(manifest, workflow, {}),
    });
    if (!card.ok) throw new Error(card.errors.join("; "));
    expect(card.spec).toMatchObject({
      agentId: "lead", handoffInputs: ["brief.md"], handoffOutputs: { text: ["review.md"], references: [] },
    });
    expect(card.spec.notes).toContain('label exactly "eph:scout"');
    expect(card.spec.notes).toContain("squad_handoff");
    expect(card.spec.notes).not.toMatch(/workboard_|claim token|Workflow folder:/);
  });

  it("blocks cards on failed agent runs and refuses to start approval-held cards", async () => {
    const dir = await makeTempDir("cs-ib-hold-");
    const port = createInternalBoardPort({
      stateDir: dir,
      run: async () => ({ code: 1, stdout: "", stderr: "boom" }),
    });
    const held = await port.createCard({
      boardId: "os-board",
      agentId: "lead",
      title: "Gated step",
      priority: "normal",
      status: "todo",
      labels: [WORKFLOW_APPROVAL_LABEL],
    });
    if (!held.ok) throw new Error(held.errors.join("; "));
    expect((await port.startCard(held.value.cardId)).ok).toBe(false);

    await port.updateCard({ id: held.value.cardId, patch: { labels: [] } });
    expect((await port.startCard(held.value.cardId)).ok).toBe(true);
    await drainInternalBoardRuns("os-board");
    const after = await port.showCard(held.value.cardId);
    expect(after.ok && after.value.status).toBe("blocked");
    expect(after.ok && cardOutcome(after.value).result).toContain("boom");

    for (const status of ["todo", "blocked"]) {
      expect(await port.moveCard({ id: held.value.cardId, status })).toMatchObject({ ok: true });
    }
    const manuallyBlocked = await port.showCard(held.value.cardId);
    expect(manuallyBlocked.ok && cardOutcome(manuallyBlocked.value).result).toBeUndefined();
  });

  it("does not promote an archived running parent card to done or dispatch its children", async () => {
    const dir = await makeTempDir("cs-ib-archive-race-");
    const manifest = makeManifest(dir);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const started: string[] = [];
    const port = createInternalBoardPort({
      manifest, stateDir: dir,
      run: async (args) => {
        const agentId = args[args.indexOf("--agent") + 1]!;
        started.push(agentId);
        if (agentId === "lead") await gate;
        return agentOk(agentId);
      },
    });
    const parent = await port.createCard({ boardId: manifest.id, agentId: "lead", title: "Parent", priority: "normal" });
    if (!parent.ok) throw new Error(parent.errors.join("; "));
    const child = await port.createCard({
      boardId: manifest.id, agentId: "dev", title: "Child", priority: "normal", parents: [parent.value.cardId],
    });
    if (!child.ok) throw new Error(child.errors.join("; "));
    expect(await port.startCard(parent.value.cardId)).toMatchObject({ ok: true });
    try {
      expect(await port.archiveCard({ id: parent.value.cardId })).toMatchObject({ ok: true });
    } finally {
      release();
    }
    await drainInternalBoardRuns(manifest.id);
    const parentAfter = await port.showCard(parent.value.cardId);
    expect(parentAfter.ok && parentAfter.value.status).not.toBe("done");
    expect(await port.showCard(child.value.cardId)).toMatchObject({ ok: true, value: { status: "todo" } });
    expect(started).toEqual(["lead"]);
  });

  it("checks a dependent card's current local route before auto-dispatch", async () => {
    const dir = await makeTempDir("cs-ib-local-route-");
    const model = "local/worker";
    const manifest = makeManifest(dir, {
      modelRouting: "local-only",
      coordinator: { id: "lead", role: "coordinator", model },
      specialists: [{ id: "dev", role: "engineer", domain: "code", model }],
    });
    const route = { model, utilityModel: model, modelPolicy: { allow: [model] } };
    const config = { agents: { entries: { lead: { ...route }, dev: { ...route } } } };
    const calls: string[] = [];
    const port = createInternalBoardPort({
      manifest, stateDir: dir, hostConfig: structuredClone(config), readHostConfig: () => config,
      run: async (args) => {
        if (args[0] === "models") return { code: 0, stdout: JSON.stringify({ models: [{ key: model, local: true, available: true }] }), stderr: "" };
        const agentId = args[args.indexOf("--agent") + 1]!;
        calls.push(agentId);
        if (agentId === "lead") config.agents.entries.dev.model = "cloud/worker";
        return agentOk(agentId);
      },
    });
    const parent = await port.createCard({ boardId: manifest.id, agentId: "lead", title: "Plan", priority: "normal" });
    if (!parent.ok) throw new Error(parent.errors.join("; "));
    const child = await port.createCard({
      boardId: manifest.id, agentId: "dev", title: "Build", priority: "normal", parents: [parent.value.cardId],
    });
    if (!child.ok) throw new Error(child.errors.join("; "));
    expect(await port.startCard(parent.value.cardId)).toMatchObject({ ok: true });
    await drainInternalBoardRuns(manifest.id);
    expect(calls).toEqual(["lead"]);
    expect(await port.startCard(child.value.cardId)).toMatchObject({ ok: false, errors: [expect.stringContaining("cloud/worker")] });
    config.agents.entries.dev.model = model;
    expect(await port.startCard(child.value.cardId)).toMatchObject({ ok: true });
    await drainInternalBoardRuns(manifest.id);
    expect(calls).toEqual(["lead", "dev"]);
  });

  it("recovers a finished card after its result write failed without rerunning its session", async () => {
    const dir = await makeTempDir("cs-ib-recover-result-");
    const boardId = "recover-result";
    const file = path.join(dir, boardId + ".json");
    const saved = path.join(dir, "saved-board");
    const run = vi.fn(async () => {
      await fs.rename(file, saved);
      await fs.mkdir(file);
      return agentOk("work already finished");
    });
    const port = createInternalBoardPort({ stateDir: dir, run });
    const card = await port.createCard({ boardId, agentId: "lead", title: "Run once", priority: "normal" });
    if (!card.ok) throw new Error(card.errors.join("; "));
    expect(await port.startCard(card.value.cardId)).toMatchObject({ ok: true });
    await drainInternalBoardRuns(boardId);
    await fs.rmdir(file);
    await fs.rename(saved, file);
    expect(JSON.parse(await fs.readFile(file, "utf8"))[0].status).toBe("running");
    expect(await port.showCard(card.value.cardId)).toMatchObject({
      ok: true, value: { status: "done", metadata: { automation: { summary: "work already finished" } } },
    });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("recovers interrupted attempts on a board read and waits for an operator retry", async () => {
    const dir = await makeTempDir("cs-ib-recovery-");
    const manifest = makeManifest(dir);
    const run = vi.fn(async () => agentOk("finished"));
    const oldBoard = createInternalBoardPort({ stateDir: dir, run, now: () => 1000 });
    const create = (title: string, parents?: string[]) => oldBoard.createCard({
      boardId: manifest.id, agentId: "lead", title, priority: "normal", parents,
    });
    const root = await create("Plan");
    const live = await create("Still active");
    if (!root.ok || !live.ok) throw new Error("Could not create test cards");
    const rootId = root.value.cardId;
    const liveId = live.value.cardId;
    const child = await create("Build", [rootId]);
    if (!child.ok) throw new Error("Could not create dependent card");
    const execution = { runId: "run_0123456789ab", startedAt: 1000, ownerPid: process.pid };
    await oldBoard.updateCard({ id: rootId, patch: { status: "running", execution: { ...execution, ownerStartedAt: performance.timeOrigin - 1000 } } });
    await oldBoard.updateCard({ id: liveId, patch: { status: "running", execution: { ...execution, ownerStartedAt: performance.timeOrigin } } });

    const restarted = createInternalBoardPort({ stateDir: dir, run, now: () => 2000 });
    expect(await restarted.dispatch(manifest.id)).toMatchObject({ ok: true, value: { started: [] } });
    expect(await restarted.showCard(rootId)).toMatchObject({ ok: true, value: { status: "blocked", execution: { finishedAt: 2000 } } });
    expect(await restarted.showCard(liveId)).toMatchObject({ ok: true, value: { status: "running" } });
    expect(run).not.toHaveBeenCalled();

    const { deps } = harness({ run, workboard: restarted, manifestPath: path.join(dir, "squad.json") }, manifest);
    expect(await runPanelAction(deps, "card-retry", { cardId: rootId })).toMatchObject({ ok: true, started: true });
    await drainInternalBoardRuns(manifest.id);
    expect(await restarted.showCard(child.value.cardId)).toMatchObject({ ok: true, value: { status: "done" } });
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("board adapter resolution & Control UI integration", () => {
  it("refuses reads and writes instead of redirecting a missing adapter to OpenClaw", async () => {
    const dir = await makeTempDir("cs-unknown-board-");
    const run = vi.fn(async () => agentOk("unexpected"));
    const manifest = makeManifest(dir, { board: { adapter: "missing" } });
    const { port } = resolveBoardPort(manifest, { run });
    expect(await port.listCards(manifest.id)).toMatchObject({ ok: false, errors: [expect.stringContaining("missing")] });
    expect(await port.startCard("one")).toMatchObject({ ok: false });
    expect(run).not.toHaveBeenCalled();
  });

  it("auto-selects internal on OpenShell or disabled Workboard, openclaw on Docker, and honors overrides and custom adapters", async () => {
    const dir = await makeTempDir("cs-ib-res-");
    const osManifest = makeManifest(dir);
    const osCfg = { agents: { defaults: { sandbox: { mode: "all", backend: "openshell" } } } };
    const dockerManifest = makeManifest(dir, { sandbox: { enabled: true, backend: "docker" } });
    const dockerCfg = { agents: { defaults: { sandbox: { mode: "all", backend: "docker" } } } };
    const disabledWbCfg = { plugins: { entries: { workboard: { enabled: false } } } };

    expect(resolveBoardAdapterId(osManifest, osCfg)).toBe("internal");
    expect(resolveBoardAdapterId(dockerManifest, disabledWbCfg)).toBe("internal");
    expect(resolveBoardAdapterId(dockerManifest, dockerCfg)).toBe("openclaw");
    expect(resolveBoardAdapterId(makeManifest(dir, { board: { adapter: "openclaw" } }), osCfg)).toBe("openclaw");
    expect(resolveBoardAdapterId(dockerManifest, dockerCfg, "internal")).toBe("internal");

    const customPort = createInternalBoardPort({ stateDir: dir, run: async () => agentOk("custom") });
    const customRegistry = createBoardAdapterRegistry([
      openclawBoardAdapter,
      {
        id: "custom-board",
        label: "Custom Board",
        description: "Test custom board adapter",
        capabilities: { cards: true, dispatch: false, approvalHolds: false, openshellCompatible: true, localOnly: true },
        createPort: () => customPort,
      },
    ]);
    const resolved = resolveBoardPort(makeManifest(dir, { board: { adapter: "custom-board" } }), {
      run: async () => agentOk("unused"),
      hostConfig: osCfg,
      boardRegistry: customRegistry,
    });
    expect(resolved.adapterId).toBe("custom-board");
    expect(resolved.port).toBe(customPort);
    expect(boardPortFor(makeManifest(dir, { board: { adapter: "custom-board" } }), {
      run: async () => agentOk("unused"),
      hostConfig: osCfg,
      boardRegistry: customRegistry,
    })).toBe(customPort);
  });

  it("wires assign + card-start + buildLiveData + cardDetail through the internal board adapter on OpenShell with zero OpenClaw Workboard calls", async () => {
    const dir = await makeTempDir("cs-ib-flow-");
    const manifest = makeManifest(dir);
    const osCfg = { agents: { defaults: { sandbox: { mode: "all", backend: "openshell" } } } };
    const run = vi.fn(async (argv: string[]): Promise<ClawCommandResult> => {
      if (argv[0] === "agent") return agentOk("done-via-internal-board");
      if (argv[0] === "agents" && argv[1] === "list") return { code: 0, stdout: JSON.stringify({ agents: [] }), stderr: "" };
      throw new Error(`unexpected host command: ${argv.join(" ")}`);
    });
    const { deps } = harness({
      run,
      readHostConfig: () => osCfg,
      boardStateDir: dir,
      manifestPath: path.join(dir, "squad.json"),
    }, manifest);

    const assigned = await runPanelAction(deps, "assign", { member: "lead", task: "Ship release" });
    expect(assigned).toMatchObject({ ok: true, started: true });
    await drainInternalBoardRuns("os-board");

    const live = await buildLiveData(manifest, { lead: path.join(dir, "private", "lead"), dev: path.join(dir, "private", "dev") }, {
      run,
      hostConfig: () => osCfg,
      workboard: createInternalBoardPort({ stateDir: dir, run }),
    });
    expect(live.cards.ok).toBe(true);
    if (!live.cards.ok) return;
    expect(live.cards.data.list).toHaveLength(1);
    expect(live.cards.data.list[0]).toMatchObject({ title: "Ship release", status: "done", agentId: "lead" });

    const port = createInternalBoardPort({ stateDir: dir, run });
    const raw = await port.showCard(String(assigned.ok ? assigned.cardId : ""));
    expect(raw.ok).toBe(true);
    if (!raw.ok) return;
    expect(cardDetail(raw.value)).toMatchObject({
      title: "Ship release",
      status: "done",
      summary: "done-via-internal-board",
    });

    // Also verify workflow card key recognition in buildLiveData.
    await port.createCard({
      boardId: "os-board",
      agentId: "lead",
      title: "Plan work",
      priority: "normal",
      idempotencyKey: workflowCardKey("os-board", "ship", 1, "plan"),
    });
    const live2 = await buildLiveData(manifest, { lead: path.join(dir, "private", "lead"), dev: path.join(dir, "private", "dev") }, {
      run,
      hostConfig: () => osCfg,
      workboard: port,
    });
    expect(live2.cards.ok && live2.cards.data.workflowStatuses?.["clawsquads:os-board:ship:plan"]).toBe("todo");
    expect(run.mock.calls.some(([argv]) => argv.some((part) => part.includes("workboard")))).toBe(false);
  });

  it("enforces squad budget via canStartCard on startCard and caches card-to-board lookups across boards", async () => {
    const dir = await makeTempDir("cs-ib-budget-");
    const ledger: Ledger = openLedger(path.join(dir, "ledger.sqlite"));
    try {
      const now = 10_000_000;
      const manifest = makeManifest(dir, { budget: { tokens: 100, period: "day" } });
      ledger.recordAgentRun({
        runId: "spent-1",
        squadId: manifest.id,
        member: "lead",
        squadId: manifest.id,
        startedAt: now - 2_000,
        endedAt: now - 1_000,
        success: true,
        inputTokens: 120,
        outputTokens: 0,
        tokens: 120,
        calls: 1,
      });
      const run = vi.fn(async () => agentOk("should-not-run"));
      const port = boardPortFor(manifest, {
        run,
        hostConfig: { agents: { defaults: { sandbox: { mode: "all", backend: "openshell" } } } },
        boardStateDir: dir,
        ledger,
        now: () => now,
      });
      const created = await port.createCard({ boardId: "os-board", agentId: "lead", title: "Blocked by budget", priority: "normal" });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      const started = await port.startCard(created.value.cardId);
      expect(started.ok).toBe(false);
      expect(!started.ok && started.errors[0]).toMatch(/over its budget/i);
      expect(run).not.toHaveBeenCalled();

      // Multi-board lookup stays correct after caching board membership.
      const second = await port.createCard({ boardId: "other-board", agentId: "dev", title: "Second board card", priority: "normal" });
      expect(second.ok).toBe(true);
      if (!second.ok) return;
      const listedOther = await port.listCards("other-board");
      expect(listedOther.ok && listedOther.value).toHaveLength(1);
      const shown = await port.showCard(second.value.cardId);
      expect(shown.ok && shown.value.title).toBe("Second board card");

      // canStartCard enforces cardAssigneeGoneReason (empty agentId, removed squad member, revoked shared member).
      const unassigned = await port.createCard({ boardId: "os-board", title: "No agent", priority: "normal" });
      expect(unassigned.ok).toBe(true);
      if (unassigned.ok) expect(await port.startCard(unassigned.value.cardId)).toMatchObject({ ok: false, errors: [expect.stringContaining("no assigned agent")] });
      const outsider = await port.createCard({ boardId: "os-board", agentId: "removed-member", title: "Outsider", priority: "normal" });
      expect(outsider.ok).toBe(true);
      if (outsider.ok) expect(await port.startCard(outsider.value.cardId)).toMatchObject({ ok: false, errors: [expect.stringContaining("no longer a member")] });
      const sharedManifest = makeManifest(dir, { sharedMembers: [{ id: "shared-one", homeSquad: "home" }] });
      const sharedPort = boardPortFor(sharedManifest, {
        run,
        hostConfig: { agents: { list: [{ id: "shared-one" }] } },
        boardStateDir: dir,
        ledger,
        squadForMember: () => makeManifest(dir, { id: "home", coordinator: { id: "shared-one", sharedWith: [] } }),
      });
      const revoked = await sharedPort.createCard({ boardId: "os-board", agentId: "shared-one", title: "Revoked", priority: "normal" });
      expect(revoked.ok).toBe(true);
      if (revoked.ok) expect(await sharedPort.startCard(revoked.value.cardId)).toMatchObject({ ok: false, errors: [expect.stringContaining("no longer authorized")] });
    } finally {
      ledger.close();
    }
  });

  it("removes the attachment file if the card disappears before the board transaction commits", async () => {
    const dir = await makeTempDir("cs-ib-attach-");
    const boardsDir = path.join(dir, "boards");
    const port = createInternalBoardPort({ stateDir: boardsDir, run: async () => agentOk("unused") });
    const created = await port.createCard({ boardId: "os-board", agentId: "lead", title: "Transient", priority: "normal" });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const boardFile = path.join(boardsDir, "os-board.json");
    const attDir = path.join(boardsDir, "attachments");
    const targetCardId = created.value.cardId;

    // Hold the real board write lock while putAttachment reads locateCard and saves its blob,
    // then remove the card from the board file before releasing the lock.
    let putPromise!: Promise<{ ok: boolean }>;
    const lockTask = withWriteLock(boardFile, async () => {
      putPromise = port.putAttachment!({
        cardId: targetCardId,
        fileName: "report.md",
        contentBase64: Buffer.from("hello world", "utf8").toString("base64"),
      });
      const deadline = Date.now() + 2_000;
      while (Date.now() < deadline) {
        const files = await fs.readdir(attDir).catch(() => []);
        if (files.some((f) => f.endsWith(".json"))) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await fs.writeFile(boardFile, JSON.stringify([]), "utf8");
    });

    await lockTask;
    const result = await putPromise;
    expect(result.ok).toBe(false);
    const entries = await fs.readdir(attDir).catch(() => []);
    expect(entries).toEqual([]);
  });

  it("moves isolate:worktree cards to review without dispatching children, includes review comments on retry, and dispatches children on moveCard to done", async () => {
    const dir = await makeTempDir("cs-ib-wt-");
    const repo = path.join(dir, "repo");
    const worktree = path.join(repo, ".worktrees", "wt-1");
    await fs.mkdir(worktree, { recursive: true });
    const manifest = makeManifest(dir, { projects: [{ id: "app", path: repo, isolate: "worktree" }] });
    const prompts: string[] = [];
    const port = createInternalBoardPort({
      manifest,
      stateDir: path.join(dir, "boards"),
      run: async (argv) => {
        prompts.push(argv[argv.indexOf("--message") + 1]!);
        return agentOk(`ran-${prompts.length}`);
      },
    });
    const parent = await port.createCard({
      boardId: manifest.id,
      agentId: "lead",
      title: "Edit repo",
      priority: "normal",
      workspace: { kind: "dir", path: worktree },
    });
    if (!parent.ok) throw new Error(parent.errors.join("; "));
    const child = await port.createCard({
      boardId: manifest.id,
      agentId: "dev",
      title: "Follow up",
      priority: "normal",
      parents: [parent.value.cardId],
    });
    if (!child.ok) throw new Error(child.errors.join("; "));

    expect((await port.startCard(parent.value.cardId)).ok).toBe(true);
    await drainInternalBoardRuns(manifest.id);

    const afterRun = await port.showCard(parent.value.cardId);
    const childAfterParent = await port.showCard(child.value.cardId);
    expect(afterRun.ok && afterRun.value.status).toBe("review");
    expect(afterRun.ok && afterRun.value.completedAt).toBeUndefined();
    expect(childAfterParent.ok && childAfterParent.value.status).toBe("todo");
    expect(prompts).toHaveLength(1);

    // Return with reviewer comment and re-run: prompt must carry the comment body.
    expect((await port.updateCard({
      id: parent.value.cardId,
      patch: { status: "todo", metadata: { comments: [{ id: "c1", body: "Please keep line endings.", createdAt: 123 }] } },
    })).ok).toBe(true);
    expect((await port.startCard(parent.value.cardId)).ok).toBe(true);
    await drainInternalBoardRuns(manifest.id);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("Please keep line endings.");

    // Approving (moving to done) must dispatch the waiting child card.
    expect((await port.moveCard({ id: parent.value.cardId, status: "done" })).ok).toBe(true);
    await drainInternalBoardRuns(manifest.id);
    const childDone = await port.showCard(child.value.cardId);
    expect(childDone.ok && childDone.value.status).toBe("done");
    expect(prompts).toHaveLength(3);
  });

  it("refuses starting an internal board card when its agent is missing from host config", async () => {
    const dir = await makeTempDir("cs-ib-deleted-");
    const manifest = makeManifest(dir);
    const run = vi.fn(async () => agentOk("should-not-run"));
    const hostConfig = {
      agents: {
        defaults: { sandbox: { mode: "all", backend: "openshell" } },
        entries: { lead: {} },
      },
    };
    const port = boardPortFor(manifest, { run, hostConfig, readHostConfig: () => hostConfig, stateDir: dir });
    const created = await port.createCard({ boardId: manifest.id, agentId: "dev", title: "Deleted agent task", priority: "normal" });
    if (!created.ok) throw new Error(created.errors.join("; "));
    const started = await port.startCard(created.value.cardId);
    expect(started).toMatchObject({ ok: false, errors: [expect.stringMatching(/dev.*no longer configured/)] });
    expect(run).not.toHaveBeenCalled();
  });
});
