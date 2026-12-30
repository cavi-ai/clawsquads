import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { workflowStartArgs } from "../../src/cli/commands/cmd-workflow-schedule.js";
import { readRecordsView } from "../../src/control-ui/data/views/records-data.js";
import { memberMatrix } from "../../src/control-ui/data/views/member-matrix.js";
import { buildPanelSnapshot } from "../../src/control-ui/panel/panel-data.js";
import { createPanelWiring } from "../../src/control-ui/register/panel-wiring.js";
import { createPanelReaders } from "../../src/control-ui/register/panel-readers.js";
import { createPanelViews } from "../../src/control-ui/register/panel-views.js";
import type { WorkboardPort } from "../../src/host/host-port.js";
import { openLedger } from "../../src/ledger/store.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { createBoardAdapterRegistry } from "../../src/workboard/board-adapter.js";
import { createInternalBoardPort, drainInternalBoardRuns, registerBoardAdapter, resolveBoardPort } from "../../src/workboard/adapters/index.js";
import { registerHandoff } from "../../src/workboard/handoff.js";
import { directEngineAdapter } from "../../src/workflow/adapters/direct-adapter.js";
import { openShellHandoffIssues } from "../../src/workflow/artifacts.js";
import { registerWorkflowAssignGate } from "../../src/workflow/assign-gate.js";
import { runDirectWorkflow } from "../../src/workflow/direct/direct-runner.js";
import { resumeSquadLobsterWorkflow, runSquadLobsterWorkflow } from "../../src/workflow/lobster/lobster-runner.js";
import { runWorkflowStart } from "../../src/workflow/workboard-workflow.js";
import { createStaticRegistry } from "../helpers/static-registry.js";
import { cliHarness } from "../helpers/cli-harness.js";

const dirs: string[] = [];
const OPENSHELL_CFG = { agents: { defaults: { sandbox: { mode: "all", backend: "openshell" } } } };

afterEach(async () => {
  await drainInternalBoardRuns();
  while (dirs.length) await fs.rm(dirs.pop()!, { recursive: true, force: true });
});

async function makeTempDir(prefix = "cs-adapt-"): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function makeOpenShellManifest(dir: string, overrides: Partial<Record<string, unknown>> = {}): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "os-squad",
    sharedDir: path.join(dir, "shared"),
    privateRoot: path.join(dir, "private"),
    sandbox: { enabled: true, backend: "openshell" },
    coordinator: { id: "lead", role: "planner" },
    specialists: [{ id: "worker", role: "builder", domain: "code" }],
    workflows: [{
      id: "handoff-wf",
      steps: [
        { id: "setup", title: "Write setup probe", runner: "lead", outputs: ["setup.json"] },
        { id: "verify", title: "Verify setup probe", runner: "worker", needs: ["setup"], inputs: ["setup.json"], outputs: ["probe.json"] },
      ],
    }],
    ...overrides,
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

function spyPort(label: string): { port: WorkboardPort; calls: string[] } {
  const calls: string[] = [];
  const rec = (name: string) => async () => {
    calls.push(`${label}:${name}`);
    return { ok: true as const, value: [] };
  };
  const port: WorkboardPort = {
    listCards: rec("listCards"),
    showCard: async () => { calls.push(`${label}:showCard`); return { ok: false, kind: "refused", errors: ["none"] }; },
    dispatch: async () => { calls.push(`${label}:dispatch`); return { ok: true, value: {} }; },
    moveCard: async () => { calls.push(`${label}:moveCard`); return { ok: true, value: undefined }; },
    updateCard: async () => { calls.push(`${label}:updateCard`); return { ok: true, value: undefined }; },
    archiveCard: async () => { calls.push(`${label}:archiveCard`); return { ok: true, value: undefined }; },
    createCard: async () => { calls.push(`${label}:createCard`); return { ok: true, value: { cardId: "c1" } }; },
    startCard: async () => { calls.push(`${label}:startCard`); return { ok: true, value: undefined }; },
    upsertBoard: async () => { calls.push(`${label}:upsertBoard`); return { ok: true, value: {} }; },
    listBoards: rec("listBoards"),
  };
  return { port, calls };
}

describe("adapter-first routing & artifact handoff fixes", () => {
  it("Bug #1: openclawWorkboard only serves openclaw squads, never overriding internal/custom boards", async () => {
    const dir = await makeTempDir();
    const osManifest = makeOpenShellManifest(dir);
    const openclawManifest = makeOpenShellManifest(dir, {
      id: "oc-squad",
      sandbox: { enabled: false },
      board: { adapter: "openclaw" },
    });
    const hostWb = spyPort("host-openclaw");
    const customWb = spyPort("custom");
    const registry = createBoardAdapterRegistry([
      {
        id: "openclaw", label: "OC", description: "",
        capabilities: { cards: true, dispatch: true, approvalHolds: true, openshellCompatible: false, localOnly: true, attachments: true },
        createPort: () => spyPort("created-oc").port,
      },
      {
        id: "internal", label: "Internal", description: "",
        capabilities: { cards: true, dispatch: true, approvalHolds: true, openshellCompatible: true, localOnly: true, attachments: true },
        createPort: () => createInternalBoardPort({ stateDir: dir, run: async () => ({ code: 0, stdout: "", stderr: "" }) }),
      },
      {
        id: "custom", label: "Custom", description: "",
        capabilities: { cards: true, dispatch: true, approvalHolds: true, openshellCompatible: true, localOnly: true },
        createPort: () => customWb.port,
      },
    ]);
    const noopRun = async () => ({ code: 0, stdout: "{}", stderr: "" });
    expect(resolveBoardPort(openclawManifest, { run: noopRun, hostConfig: {}, openclawWorkboard: hostWb.port, boardRegistry: registry }).port).toBe(hostWb.port);
    const osResolved = resolveBoardPort(osManifest, { run: noopRun, hostConfig: OPENSHELL_CFG, openclawWorkboard: hostWb.port, boardRegistry: registry });
    expect(osResolved.adapterId).toBe("internal");
    expect(osResolved.port).not.toBe(hostWb.port);
    const customResolved = resolveBoardPort(makeOpenShellManifest(dir, { board: { adapter: "custom" } }), { run: noopRun, hostConfig: OPENSHELL_CFG, openclawWorkboard: hostWb.port, boardRegistry: registry });
    expect(customResolved.port).toBe(customWb.port);

    // Panel wiring with deps.host set (production shape from index.ts) must NOT read host.workboard for OpenShell squads.
    const prevState = process.env.OPENCLAW_STATE_DIR;
    process.env.OPENCLAW_STATE_DIR = dir;
    try {
      const ledger = openLedger(path.join(dir, "ledger.sqlite"));
      const deps = {
        registry: createStaticRegistry([{ id: osManifest.id, path: path.join(dir, "squad.json"), manifest: osManifest, parseError: null }], dir),
        run: noopRun,
        readHostConfig: () => OPENSHELL_CFG,
        ledger,
        host: {
          workboard: hostWb.port,
          listAgents: async () => [],
          agentSkills: async () => ({ list: [] }),
          agentSkillFiles: async () => [],
          agentEntries: async () => [],
          libraryConfig: async () => ({}),
        },
      };
      const wiring = createPanelWiring({ logger: { info() {}, warn() {}, error() {} } } as unknown as OpenClawPluginApi, deps as never);
      const readers = createPanelReaders(wiring, deps as never);
      const views = createPanelViews(wiring, deps as never);
      await views.getLive(osManifest);
      await readers.doctorFor(osManifest, { withSync: true });
      expect(hostWb.calls).toEqual([]);
      ledger.close();
    } finally {
      if (prevState === undefined) delete process.env.OPENCLAW_STATE_DIR;
      else process.env.OPENCLAW_STATE_DIR = prevState;
    }
  });

  it.each([true, false])("checks OpenShell handoffs before completing an internal card (reads input=%s)", async (readsInput) => {
    const dir = await makeTempDir();
    const prevState = process.env.OPENCLAW_STATE_DIR;
    process.env.OPENCLAW_STATE_DIR = dir;
    try {
      const manifest = makeOpenShellManifest(dir);
      const wf = manifest.workflows![0]!;
      expect(openShellHandoffIssues(manifest, wf, OPENSHELL_CFG)).toEqual([]);

      const badWf = { ...wf, steps: [{ id: "a", title: "A", runner: "lead", outputs: ["bad:name"] }] };
      expect(openShellHandoffIssues(manifest, badWf, OPENSHELL_CFG)[0]?.message).toMatch(/valid Workboard handoff path/);

      const deniedManifest = makeOpenShellManifest(dir, { coordinator: { id: "lead", tools: { deny: ["squad_handoff"] } } });
      expect(openShellHandoffIssues(deniedManifest, wf, OPENSHELL_CFG)[0]?.message).toMatch(/denies squad_handoff/);

      // Register real squad_handoff tool against the internal board.
      const tools = new Map<string, { execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; details: Record<string, unknown> }> }>();
      const api = {
        registerTool: (factory: (ctx: { agentId: string; sessionKey: string }) => { name: string; execute: never }, meta: { name: string }) => {
          tools.set(meta.name, factory as never);
        },
        on: () => {},
      } as unknown as OpenClawPluginApi;
      const prompts: Array<{ agent: string; message: string; sessionKey: string }> = [];
      const boardsDir = path.join(dir, "clawsquads", "boards");
      let childReadText = "";
      const run = vi.fn(async (args: string[]) => {
        const agent = args[args.indexOf("--agent") + 1]!;
        const bareKey = args[args.indexOf("--session-key") + 1]!;
        const message = args[args.indexOf("--message") + 1]!;
        const sessionKey = `agent:${agent}:${bareKey}`;
        prompts.push({ agent, message, sessionKey });
        const cardId = /Card ID: (card_[a-f0-9]+)/.exec(message)?.[1];
        if (!cardId) throw new Error(`missing Card ID in prompt: ${message}`);
        const tool = (tools.get("squad_handoff") as unknown as (ctx: { agentId: string; sessionKey: string }) => { execute: (id: string, p: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; details: Record<string, unknown> }> })({ agentId: agent, sessionKey });
        if (agent === "lead") {
          await tool.execute("t1", { action: "write", cardId, fileName: "setup.json", content: '{"probe":"ok-42"}' });
          return { code: 0, stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text: "setup-summary-42" }] } }), stderr: "" };
        }
        if (readsInput) {
          const readRes = await tool.execute("t2", { cardId, fileName: "setup.json" });
          childReadText = readRes.content[0]!.text;
        }
        await tool.execute("t3", { action: "write", cardId, fileName: "probe.json", content: '{"verified":"ok-42"}' });
        return { code: 0, stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text: "verified-42" }] } }), stderr: "" };
      });
      registerHandoff(api, {
        call: async () => { throw new Error("must not call OpenClaw Workboard RPC on internal board"); },
        run,
        squadForMember: () => manifest,
        readHostConfig: () => OPENSHELL_CFG,
      });

      const board = createInternalBoardPort({ stateDir: boardsDir, run });
      const ledger = openLedger(path.join(dir, "ledger.sqlite"));
      const started = await runWorkflowStart({
        run,
        readHostConfig: () => OPENSHELL_CFG,
        workboard: board,
        ledger,
        getManifest: () => manifest,
        manifestPath: path.join(dir, "squad.json"),
        createCard: async () => { throw new Error("unused"); },
        createLinkedCard: async () => { throw new Error("unused"); },
        upsertBoard: async () => { throw new Error("unused"); },
        identitySet: async () => { throw new Error("unused"); },
        mkdir: async () => {},
        writeNewFile: async () => {},
        getLiveCards: async () => [],
      } as never, manifest, { workflowId: "handoff-wf" });
      expect(started.ok).toBe(true);
      await drainInternalBoardRuns(manifest.id);

      expect(childReadText).toBe(readsInput ? '{"probe":"ok-42"}' : "");
      expect(prompts[1]?.message).toContain("setup-summary-42");
      expect(prompts[1]?.message).toContain("Card ID: card_");
      const listed = await board.listCards(manifest.id);
      expect(listed.ok && listed.value.map((c) => c.status)).toEqual(["done", readsInput ? "done" : "blocked"]);
      if (!readsInput && listed.ok) {
        expect(listed.value[1]?.execution).toMatchObject({ error: expect.stringContaining("Read required handoff input") });
      }

      // Missing required output must block the card instead of silently marking it done.
      const silentRun = async () => ({ code: 0, stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text: "forgot output" }] } }), stderr: "" });
      const strictBoard = createInternalBoardPort({ stateDir: path.join(dir, "strict-boards"), run: silentRun });
      const created = await strictBoard.createCard({
        title: "Need output",
        agentId: "lead",
        boardId: manifest.id,
        priority: "normal",
        handoffOutputs: { text: ["setup.json"], references: [] },
      });
      expect(created.ok).toBe(true);
      if (created.ok) {
        await strictBoard.startCard(created.value.cardId);
        await drainInternalBoardRuns(manifest.id);
        const shown = await strictBoard.showCard(created.value.cardId);
        expect(shown.ok && shown.value.status).toBe("blocked");
        expect(shown.ok && String((shown.value.metadata as { automation?: { summary?: string } })?.automation?.summary)).toContain("setup.json");
      }
      ledger.close();
    } finally {
      if (prevState === undefined) delete process.env.OPENCLAW_STATE_DIR;
      else process.env.OPENCLAW_STATE_DIR = prevState;
    }
  });

  it("refuses Direct handoffs on a board without attachments and rejects invalid declarations before dispatch", async () => {
    const dir = await makeTempDir();
    const manifest = makeOpenShellManifest(dir);
    const wf = manifest.workflows![0]!;
    const openclawNoMirror = await runDirectWorkflow({
      manifest: makeOpenShellManifest(dir, { board: { adapter: "openclaw" } }),
      workflow: wf,
      hostConfig: OPENSHELL_CFG,
      run: async () => ({ code: 0, stdout: "{}", stderr: "" }),
      stateDir: path.join(dir, "direct-no-mirror"),
    });
    expect(openclawNoMirror.ok).toBe(false);
    if (!openclawNoMirror.ok) expect(openclawNoMirror.errors[0]).toMatch(/artifact handoffs/);
    const run = vi.fn(async () => ({ code: 0, stdout: "{}", stderr: "" }));
    wf.steps[0]!.outputs = ["bad:name"];
    const board = createInternalBoardPort({ stateDir: dir, run });
    expect(await runDirectWorkflow({ manifest, workflow: wf, board, run, hostConfig: OPENSHELL_CFG, stateDir: dir }))
      .toMatchObject({ ok: false, errors: [expect.stringContaining("not a valid Workboard handoff path")] });
    expect(run).not.toHaveBeenCalled();
  });

  it.each(["listCards", "createCard", "updateCard"] as const)("refuses Direct dispatch when the required board %s fails", async (method) => {
    const dir = await makeTempDir();
    const manifest = makeOpenShellManifest(dir);
    const run = vi.fn(async () => ({ code: 0, stdout: "{}", stderr: "" }));
    const internal = createInternalBoardPort({ stateDir: dir, run });
    const board = { ...internal, [method]: async () => ({ ok: false as const, kind: "unreadable" as const, errors: ["Board unavailable"] }) };
    const result = await runDirectWorkflow({
      manifest, workflow: manifest.workflows![0]!, run, board, hostConfig: OPENSHELL_CFG, stateDir: dir,
    });
    expect(result).toMatchObject({ ok: false, errors: [expect.stringMatching(/handoff/i)] });
    expect(run).not.toHaveBeenCalled();
  });

  it("restores Direct Lobster handoff cards across an approval", async ({ onTestFinished }) => {
    const dir = await makeTempDir();
    vi.stubEnv("OPENCLAW_STATE_DIR", dir);
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const manifest = makeOpenShellManifest(dir);
    const workflow = manifest.workflows![0]!;
    workflow.steps[0]!.outputs = ["/squad/setup.json"];
    workflow.steps[1]!.inputs = ["/squad/setup.json"];
    workflow.steps[1]!.approval = { prompt: "Verify the probe?" };
    type HandoffFactory = (ctx: { agentId: string; sessionKey: string }) => {
      execute(id: string, params: Record<string, string>): Promise<{ content: Array<{ text: string }> }>;
    };
    let handoff: HandoffFactory | undefined;
    const api = {
      registerTool: (factory: HandoffFactory) => { handoff = factory; },
      on: () => {},
    } as unknown as OpenClawPluginApi;
    const run = vi.fn(async (args: string[]) => {
      const agentId = args[args.indexOf("--agent") + 1]!;
      const sessionKey = `agent:${agentId}:${args[args.indexOf("--session-key") + 1]}`;
      const prompt = args[args.indexOf("--message") + 1]!;
      const cardId = /Card ID: (card_[a-f0-9]+)/.exec(prompt)?.[1];
      if (!cardId || !handoff) throw new Error("Missing handoff card or tool");
      const tool = handoff({ agentId, sessionKey });
      if (agentId === "lead") {
        expect(prompt).toContain("Outputs: setup.json");
        await tool.execute("write-setup", { action: "write", cardId, fileName: "setup.json", content: '{"setup":true}' });
      } else {
        expect(prompt).toContain("Inputs: setup.json");
        const read = await tool.execute("read-setup", { cardId, fileName: "setup.json" });
        expect(read.content[0]?.text).toBe('{"setup":true}');
        await tool.execute("write-probe", { action: "write", cardId, fileName: "probe.json", content: '{"verified":true}' });
      }
      return { code: 0, stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text: "finished" }] } }), stderr: "" };
    });
    registerHandoff(api, { call: async () => { throw new Error("Unexpected Workboard RPC"); }, run, squadForMember: () => manifest, readHostConfig: () => OPENSHELL_CFG });
    const board = createInternalBoardPort({ run });
    const options = { manifest, workflow, direct: true, board, hostConfig: OPENSHELL_CFG, stateDir: path.join(dir, "lobster"), approvals: { run } };
    const paused = await runSquadLobsterWorkflow(options);
    if (!paused.ok) throw new Error(paused.errors.join("\n"));
    expect(paused.status).toBe("needs_approval");
    expect(run).toHaveBeenCalledTimes(1);

    const resumed = await resumeSquadLobsterWorkflow({ ...options, token: paused.requiresApproval?.resumeToken });
    if (!resumed.ok) throw new Error(resumed.errors.join("\n"));
    expect(resumed.status).toBe("ok");
    expect(run).toHaveBeenCalledTimes(2);
    const listed = await board.listCards(manifest.id);
    expect(listed).toMatchObject({ ok: true, value: [{ status: "done" }, { status: "done" }] });
  });

  it("Bug #3: assign-gate, records-data, and direct-adapter route through resolved board adapters", async () => {
    const dir = await makeTempDir();
    const prevState = process.env.OPENCLAW_STATE_DIR;
    process.env.OPENCLAW_STATE_DIR = dir;
    try {
      const manifest = makeOpenShellManifest(dir, {
        workflows: [{ id: "gated", steps: [{ id: "s1", title: "Step", runner: "lead", approval: { prompt: "Go?" } }] }],
      });
      const ledger = openLedger(path.join(dir, "ledger.sqlite"));
      const run = vi.fn(async () => ({ code: 0, stdout: JSON.stringify({ cards: [] }), stderr: "" }));
      let hook: ((ev: { toolName: string; params: Record<string, unknown> }, ctx: { agentId: string }) => Promise<unknown>) | undefined;
      registerWorkflowAssignGate({
        on: (_name: string, fn: never) => { hook = fn; },
      } as unknown as OpenClawPluginApi, {
        squadForMember: () => manifest,
        run,
        readHostConfig: () => OPENSHELL_CFG,
        ledger,
      });
      await hook!({ toolName: "squad_assign", params: { member: "lead", workflow: "gated", step: "s1" } }, { agentId: "lead" });
      expect(run).not.toHaveBeenCalled();

      // records-data must also avoid OpenClaw Workboard CLI when OpenShell uses internal board.
      const records = await readRecordsView({ ledger, run, readHostConfig: () => OPENSHELL_CFG, now: Date.now }, manifest);
      expect(records.ok).toBe(true);
      expect(run).not.toHaveBeenCalled();

      // direct-adapter uses a custom non-openclaw registered board adapter.
      const customBoard = spyPort("custom-direct");
      registerBoardAdapter({
        id: "test-direct-custom",
        label: "Test Custom",
        description: "Test",
        capabilities: { cards: true, dispatch: true, approvalHolds: true, openshellCompatible: true, localOnly: true },
        createPort: () => customBoard.port,
      });
      const customManifest = makeOpenShellManifest(dir, { board: { adapter: "test-direct-custom" } });
      await directEngineAdapter.run({
        manifest: customManifest,
        workflow: { id: "plain", steps: [{ id: "s1", title: "S1", runner: "lead" }] },
        hostConfig: OPENSHELL_CFG,
        stateDir: path.join(dir, "direct-custom"),
        run: async () => ({ code: 0, stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text: "done" }] } }), stderr: "" }),
      });
      expect(customBoard.calls.some((c) => c.startsWith("custom-direct:"))).toBe(true);
      ledger.close();
    } finally {
      if (prevState === undefined) delete process.env.OPENCLAW_STATE_DIR;
      else process.env.OPENCLAW_STATE_DIR = prevState;
    }
  });

  it("Bug #5: memberMatrix reports Internal board for OpenShell internal-board squads and Lobster preview uses direct mode", async () => {
    const dir = await makeTempDir();
    const manifest = makeOpenShellManifest(dir);
    const matrix = memberMatrix(manifest, OPENSHELL_CFG, {
      at: 1,
      gateway: { ok: true, ms: 0, data: { lead: { known: true, workspaceMatches: true }, worker: { known: true, workspaceMatches: true } } },
      usage: { ok: true, ms: 0, data: {} },
      runs: { ok: true, ms: 0, data: { lead: { sandboxed: true, backend: "openshell", binds: 0, openshell: { enabled: true, state: "ready" } } } },
      knowledge: { error: "unavailable", errorSummary: "unavailable" },
      cards: { ok: true, ms: 0, data: { boardId: manifest.id, byMember: {}, finished: [], list: [] } },
    });
    expect(matrix.rows[0]?.[3]).toBe("Internal board");

    const snap = await buildPanelSnapshot({
      manifest, squads: [], squadsDir: dir, presets: [], archetypes: async () => [], hostConfig: OPENSHELL_CFG,
    });
    expect(snap.configured).toBe(true);
    if (snap.configured) {
      expect(snap.workflowPipelines?.["handoff-wf"]?.lobster).toContain("clawsquads.step");
    }
  });

  it("Bug #6: workflow schedule honors configured workflow/squad engine", async () => {
    const dir = await makeTempDir();
    const squadsDir = path.join(dir, "squads");
    const manifest = makeOpenShellManifest(dir, {
      workflowEngine: "lobster",
      workflows: [
        { id: "wf-direct", engine: "direct", steps: [{ id: "a", title: "A", runner: "lead" }] },
        { id: "wf-inherit", steps: [{ id: "a", title: "A", runner: "lead" }] },
      ],
    });
    await fs.mkdir(path.join(squadsDir, manifest.id), { recursive: true });
    await fs.writeFile(path.join(squadsDir, manifest.id, "squad.json"), JSON.stringify(manifest));
    const calls: string[][] = [];
    const cli = cliHarness({
      writeJson: () => {},
      registry: createStaticRegistry([{ id: manifest.id, path: path.join(squadsDir, manifest.id, "squad.json"), manifest, parseError: null }], squadsDir),
      runClawCommand: async (args) => { calls.push(args); return { code: 0, stdout: JSON.stringify({ job: { id: "j1", enabled: true } }), stderr: "" }; },
    }, { squadsDir });
    await cli.run("clawsquads workflow schedule", { squad: manifest.id, workflow: "wf-direct", every: "1h", json: true });
    await cli.run("clawsquads workflow schedule", { squad: manifest.id, workflow: "wf-inherit", every: "2h", json: true });
    const argv0 = JSON.parse(calls[0]![calls[0]!.indexOf("--command-argv") + 1]!) as string[];
    const argv1 = JSON.parse(calls[1]![calls[1]!.indexOf("--command-argv") + 1]!) as string[];
    expect(argv0.slice(-2)).toEqual(["--engine", "direct"]);
    expect(argv1.slice(-2)).toEqual(["--engine", "lobster"]);
    expect(workflowStartArgs(manifest.id, "wf-direct", "direct").slice(-2)).toEqual(["--engine", "direct"]);
  });

  it("throws ToolInputError on caller-fixable squad_handoff errors", async () => {
    const dir = await makeTempDir();
    const prevState = process.env.OPENCLAW_STATE_DIR;
    process.env.OPENCLAW_STATE_DIR = dir;
    try {
      const manifest = makeOpenShellManifest(dir);
      const boardsDir = path.join(dir, "clawsquads", "boards");
      const run = async () => ({ code: 0, stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text: "ok" }] } }), stderr: "" });
      const board = createInternalBoardPort({ stateDir: boardsDir, run });
      const created = await board.createCard({
        title: "Handoff check",
        agentId: "lead",
        boardId: manifest.id,
        priority: "normal",
        handoffOutputs: { text: ["declared.json"], references: [] },
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;

      const factories = new Map<string, (ctx: { agentId?: string; sessionKey?: string }) => { execute: (id: string, p: Record<string, unknown>) => Promise<unknown> }>();
      const api = {
        registerTool: (factory: (ctx: { agentId?: string; sessionKey?: string }) => { execute: (id: string, p: Record<string, unknown>) => Promise<unknown> }, meta: { name: string }) => {
          factories.set(meta.name, factory);
        },
        on: () => {},
      } as unknown as OpenClawPluginApi;
      registerHandoff(api, {
        call: async () => { throw new Error("unexpected RPC"); },
        run,
        squadForMember: () => manifest,
        readHostConfig: () => OPENSHELL_CFG,
      });

      const missingSessionTool = factories.get("squad_handoff")!({ agentId: "stranger" });
      await expect(missingSessionTool.execute("e1", { action: "read", cardId: created.value.cardId, fileName: "declared.json" }))
        .rejects.toMatchObject({ name: "ToolInputError" });

      const validTool = factories.get("squad_handoff")!({ agentId: "lead", sessionKey: `agent:lead:clawsquads:${manifest.id}:card:${created.value.cardId}` });
      await expect(validTool.execute("e2", { action: "write", cardId: created.value.cardId, fileName: "undeclared.json", content: "{}" }))
        .rejects.toMatchObject({ name: "ToolInputError" });
      await expect(validTool.execute("e3", { action: "read", cardId: created.value.cardId, fileName: "missing.json" }))
        .rejects.toMatchObject({ name: "ToolInputError" });
    } finally {
      if (prevState === undefined) delete process.env.OPENCLAW_STATE_DIR;
      else process.env.OPENCLAW_STATE_DIR = prevState;
    }
  });

  it("retries CAS conflicts on parallel squad_handoff url writes and honors card.metadata.artifacts in before_tool_call", async () => {
    const dir = await makeTempDir("cs-handoff-cas-");
    const manifest = makeOpenShellManifest(dir, {
      board: { adapter: "openclaw" },
      workflows: [{
        id: "ref-wf",
        steps: [{ id: "publish", title: "Publish refs", runner: "lead", outputs: ["video.mp4", "thumb.png"] }],
      }],
    });
    const wf = manifest.workflows![0]!;
    const { workflowCardKey, workflowCardLabels } = await import("../../src/workflow/workflow-run.js");
    const runKey = workflowCardKey(manifest.id, wf.id, 1, "publish");
    const attemptStartedAt = Date.now() - 50;
    const cardId = "00000000-0000-4000-8000-000000000001";
    const sessionKey = `agent:lead:subagent:workboard-${manifest.id}-${cardId}`;
    const card: Record<string, unknown> = {
      id: cardId,
      boardId: manifest.id,
      status: "running",
      agentId: "lead",
      updatedAt: 1,
      execution: { sessionKey, runId: "run-1", startedAt: attemptStartedAt },
      labels: workflowCardLabels(wf, "publish", false),
      metadata: {
        automation: { boardId: manifest.id, idempotencyKey: runKey },
        attempts: [{ startedAt: attemptStartedAt }],
        artifacts: [{ path: "video.mp4", url: "https://example.com/stale", createdAt: attemptStartedAt - 10_000 }],
      },
    };
    let conflictsLeft = 1;
    let replaceAttempt = false;
    let updateCalls = 0;
    const call = vi.fn(async (method: string, params: Record<string, unknown>) => {
      if (method === "workboard.cards.list") return { cards: [structuredClone(card)] };
      if (method === "workboard.cards.get") return { card: structuredClone(card) };
      if (method === "workboard.cards.update") {
        updateCalls += 1;
        if (conflictsLeft > 0) {
          conflictsLeft -= 1;
          card.updatedAt = (card.updatedAt as number) + 1;
          if (replaceAttempt) card.execution = { sessionKey, runId: "run-2", startedAt: Date.now() };
          const meta = card.metadata as { artifacts: unknown[] };
          meta.artifacts = [...meta.artifacts, { path: "thumb.png", url: "https://example.com/thumb", createdAt: Date.now() }];
          throw new Error("conflict: expectedUpdatedAt mismatch");
        }
        const patch = params.patch as { metadata?: { artifacts?: unknown[] } };
        card.metadata = { ...(card.metadata as object), ...(patch.metadata ?? {}) };
        card.updatedAt = (card.updatedAt as number) + 1;
        return { card: structuredClone(card) };
      }
      return {};
    });

    const tools = new Map<string, (ctx: { agentId?: string; sessionKey?: string }) => { execute: (id: string, p: Record<string, unknown>) => Promise<unknown> }>();
    let beforeToolCall: ((event: { toolName: string; params: Record<string, unknown> }, ctx: { agentId?: string; sessionKey?: string }) => Promise<{ block?: boolean; blockReason?: string; params?: { summary?: string } } | undefined>) | undefined;
    registerHandoff({
      registerTool: (factory: unknown, meta: { name: string }) => { tools.set(meta.name, factory as never); },
      on: (name: string, fn: unknown) => { if (name === "before_tool_call") beforeToolCall = fn as never; },
    } as unknown as OpenClawPluginApi, {
      call: call as never,
      run: async () => ({ code: 0, stdout: "{}", stderr: "" }),
      workboardSessionBoard: async () => manifest.id,
      squadForMember: () => manifest,
      squadForId: (id) => (id === manifest.id ? manifest : undefined),
      squadIds: () => [manifest.id],
      readHostConfig: () => OPENSHELL_CFG,
    });

    const ctx = { agentId: "lead", sessionKey };
    // Stale artifact from previous attempt must NOT satisfy completion before fresh write.
    const blockedBefore = await beforeToolCall!({ toolName: "workboard_complete", params: { id: cardId, summary: "done" } }, ctx);
    expect(blockedBefore?.block).toBe(true);

    // First write conflicts against concurrent thumb write, retries after showCard, and preserves BOTH.
    await tools.get("squad_handoff")!(ctx).execute("w1", {
      action: "write", cardId, fileName: "video.mp4", url: "https://example.com/fresh-video",
    });
    expect(updateCalls).toBe(2);
    const paths = ((card.metadata as { artifacts: Array<{ path: string; url: string }> }).artifacts).map((a) => `${a.path}=${a.url}`);
    expect(paths).toEqual(expect.arrayContaining([
      "thumb.png=https://example.com/thumb",
      "video.mp4=https://example.com/fresh-video",
    ]));

    // workboard_complete without event.params.artifacts succeeds using card.metadata.artifacts.
    const allowed = await beforeToolCall!({ toolName: "workboard_complete", params: { id: cardId, summary: "done" } }, ctx);
    expect(allowed?.block).toBeUndefined();
    expect(allowed?.params?.summary).toContain("Referenced video.mp4");
    expect(allowed?.params?.summary).toContain("Referenced thumb.png");

    conflictsLeft = 1;
    replaceAttempt = true;
    await expect(tools.get("squad_handoff")!(ctx).execute("w2", {
      action: "write", cardId, fileName: "video.mp4", url: "https://example.com/old-attempt",
    })).rejects.toThrow(/handoff attempt changed/);
    expect(updateCalls).toBe(3);
    expect(card.metadata).not.toEqual(expect.objectContaining({
      artifacts: expect.arrayContaining([expect.objectContaining({ url: "https://example.com/old-attempt" })]),
    }));
  });
});
