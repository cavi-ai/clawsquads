import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runReconcile, runUpsertBoard } from "../../src/actions/squad-actions.js";
import { buildPanelSnapshot } from "../../src/control-ui/panel/panel-data.js";
import { PANEL_APP_SOURCE } from "../../src/control-ui/panel/panel-app.js";
import { LIBRARY_CARD_TITLE, pingMembers, runLibrarySetup } from "../../src/library/library-run.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";
import { squadContextFor } from "../../src/squad/squad-context-hook.js";
import { buildProposedManifest, formForSquad } from "../../src/tab-rules/edit-model.js";
import { createInternalBoardPort, drainInternalBoardRuns } from "../../src/workboard/adapters/index.js";
import { handoffGuidance, INTERNAL_BOARD_HANDOFF_INSTRUCTION } from "../../src/workflow/artifacts.js";
import { createWorkflowApplier } from "../../src/workflow/workflow-apply.js";
import { extractFunction, extractVarDecl, makeFn } from "../helpers/runtime-source.js";
import { harness } from "../helpers/panel-actions-harness.js";

const dirs: string[] = [];
afterEach(async () => {
  await drainInternalBoardRuns();
  while (dirs.length) await fs.rm(dirs.pop()!, { recursive: true, force: true });
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

function makeManifest(dir: string, overrides: Record<string, unknown> = {}): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "wave2-squad",
    name: "Wave Two Crew",
    sharedDir: path.join(dir, "shared"),
    privateRoot: path.join(dir, "private"),
    coordinator: { id: "lead", role: "coordinator" },
    specialists: [{ id: "dev", role: "engineer", domain: "code" }],
    sandbox: { enabled: true, backend: "openshell" },
    ...overrides,
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

describe("Wave 2 decoupling: internal board across squad actions, library, workflow apply", () => {
  it("runUpsertBoard and runReconcile target the internal board on OpenShell without invoking OpenClaw Workboard", async () => {
    const dir = await makeTempDir("cs-w2-upsert-");
    const manifest = makeManifest(dir);
    const osCfg = { agents: { defaults: { sandbox: { mode: "all", backend: "openshell" } } } };
    const run = vi.fn(async () => {
      throw new Error("unexpected CLI call");
    });
    const { deps } = harness({
      run,
      readHostConfig: () => osCfg,
      boardStateDir: dir,
      memoryDir: path.join(dir, "memory"),
      manifestPath: path.join(dir, "squad.json"),
    }, manifest);

    const up = await runUpsertBoard(deps, manifest);
    expect(up).toMatchObject({ ok: true, board: { id: "wave2-squad", name: "Wave Two Crew" } });

    const rec = await runReconcile(deps, manifest);
    expect(rec).toMatchObject({ ok: true, board: { id: "wave2-squad" } });

    const board = createInternalBoardPort({ stateDir: dir, run });
    const listed = await board.listBoards();
    expect(listed.ok && listed.value).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "wave2-squad", name: "Wave Two Crew" })]),
    );
    expect(run).not.toHaveBeenCalled();
  });

  it("pingMembers and runLibrarySetup create and reuse guide cards on the internal board with zero OpenClaw calls", async () => {
    const dir = await makeTempDir("cs-w2-lib-");
    const manifest = makeManifest(dir);
    const osCfg = { agents: { defaults: { sandbox: { mode: "all", backend: "openshell" } } } };
    const run = vi.fn(async (argv: string[]) => {
      if (argv[0] === "config" && argv[1] === "get") {
        if (argv[2] === "plugins.slots.memory") return { code: 0, stdout: '"knowledge"', stderr: "" };
        if (argv[2] === "plugins.entries.knowledge.enabled") return { code: 0, stdout: "true", stderr: "" };
        if (argv[2] === "plugins.entries.knowledge.config.stores") return { code: 0, stdout: "{}", stderr: "" };
      }
      throw new Error(`unexpected host command: ${argv.join(" ")}`);
    });

    const first = await pingMembers(manifest, run, osCfg, { boardStateDir: dir });
    expect(first.failed).toEqual([]);
    expect(first.created).toHaveLength(2);
    expect(first.reused).toEqual([]);

    const second = await pingMembers(manifest, run, osCfg, { boardStateDir: dir });
    expect(second.failed).toEqual([]);
    expect(second.created).toEqual([]);
    expect(second.reused).toHaveLength(2);

    const setup = await runLibrarySetup({
      manifest,
      hostConfig: osCfg,
      mode: "team",
      run,
      boardStateDir: dir,
      mutateConfig: async () => undefined,
    });
    expect(setup.refusals).toEqual([]);
    expect(setup.cards?.reused).toHaveLength(2);
    expect(setup.cards?.failed).toEqual([]);
    const port = createInternalBoardPort({ stateDir: dir, run });
    const cards = await port.listCards(manifest.id);
    expect(cards.ok && cards.value.filter((c) => c.title === LIBRARY_CARD_TITLE)).toHaveLength(2);
    expect(run.mock.calls.some(([argv]) => argv.some((part) => part.includes("workboard")))).toBe(false);
  });

  it("createWorkflowApplier resolves a per-manifest board port via workboardFor", async () => {
    const dir = await makeTempDir("cs-w2-apply-");
    const squadsDir = path.join(dir, "squads");
    const squadDir = path.join(squadsDir, "wave2-squad");
    await fs.mkdir(squadDir, { recursive: true });
    const manifest = makeManifest(dir);
    await fs.writeFile(path.join(squadDir, "squad.json"), JSON.stringify(manifest, null, 2));

    const seenSquads: string[] = [];
    const seenWorkboards: unknown[] = [];
    const registry = createSquadRegistry({ squadsDir });
    const fakeBoard = createInternalBoardPort({ stateDir: dir, run: async () => ({ code: 0, stdout: "{}", stderr: "" }) });
    const applier = createWorkflowApplier({
      registry,
      workboardFor: (m) => {
        seenSquads.push(m.id);
        return fakeBoard;
      },
      write: async (p, m, opts) => {
        seenWorkboards.push(opts?.workboard);
        await fs.writeFile(p, JSON.stringify(m, null, 2));
      },
    });
    const res = await applier("wave2-squad", {
      id: "wf1",
      steps: [{ id: "plan", title: "Plan", runner: "lead" }],
    });
    expect(res, JSON.stringify(res)).toEqual({ ok: true });
    expect(seenSquads).toEqual(["wave2-squad"]);
    expect(seenWorkboards).toEqual([fakeBoard]);
  });
});

describe("Wave 2 decoupling: OpenShell prompts & registry-driven UI adapters", () => {
  it("switches handoffGuidance and squadContextFor to internal instructions when Workboard is bypassed", async () => {
    const dir = await makeTempDir("cs-w2-prompt-");
    const osCfg = { agents: { defaults: { sandbox: { mode: "all", backend: "openshell" } } } };

    for (const overrides of [
      {},
      { board: { adapter: "internal" } },
      { workflowEngine: "direct" },
    ]) {
      const manifest = makeManifest(dir, overrides);
      expect(handoffGuidance(manifest, osCfg)).not.toContain("Workboard attachments");
      const prompt = squadContextFor({ squadForMember: () => manifest, readHostConfig: () => osCfg }, "dev")!;
      expect(prompt).toContain(INTERNAL_BOARD_HANDOFF_INSTRUCTION);
      expect(prompt).not.toContain("workboard_attachment_add");
    }

    const defaultManifest = makeManifest(dir);
    const disabledCfg = {
      agents: { defaults: { sandbox: { mode: "all", backend: "openshell" } } },
      plugins: { entries: { workboard: { enabled: false } } },
    };
    const promptDisabled = squadContextFor({ squadForMember: () => defaultManifest, readHostConfig: () => disabledCfg }, "dev")!;
    expect(promptDisabled).toContain(INTERNAL_BOARD_HANDOFF_INSTRUCTION);
  });

  it("round-trips boardAdapter and workflowEngine through edit-model and exposes registries on PanelSnapshot", async () => {
    const dir = await makeTempDir("cs-w2-ui-");
    const manifest = makeManifest(dir, { board: { adapter: "internal" }, workflowEngine: "direct" });
    const snap = await buildPanelSnapshot({
      manifest,
      squads: [],
      squadsDir: dir,
      presets: [],
      archetypes: async () => [],
    });
    expect(snap.configured).toBe(true);
    if (!snap.configured) return;
    expect(snap.boardAdapters?.map((a) => a.id)).toEqual(expect.arrayContaining(["openclaw", "internal"]));
    expect(snap.workflowEngines?.map((e) => e.id)).toEqual(expect.arrayContaining(["lobster", "direct", "workboard", "langgraph", "swarm"]));

    const form = formForSquad({ manifest, skin: snap.skin });
    expect(form.fields.boardAdapter).toBe("internal");
    expect(form.fields.workflowEngine).toBe("direct");

    const updated = buildProposedManifest(
      { manifest, skin: snap.skin },
      { ...form, fields: { ...form.fields, boardAdapter: "openclaw", workflowEngine: "lobster" } },
    );
    expect("manifest" in updated && updated.manifest.board).toEqual({ adapter: "openclaw" });
    expect("manifest" in updated && updated.manifest.workflowEngine).toBe("lobster");

    const cleared = buildProposedManifest(
      { manifest, skin: snap.skin },
      { ...form, fields: { ...form.fields, boardAdapter: "", workflowEngine: "" } },
    );
    expect("manifest" in cleared && cleared.manifest.board).toBeUndefined();
    expect("manifest" in cleared && cleared.manifest.workflowEngine).toBeUndefined();

    const badBoard = buildProposedManifest(
      { manifest, skin: snap.skin },
      { ...form, fields: { ...form.fields, boardAdapter: "BAD ID!" } },
    );
    expect("errors" in badBoard && badBoard.errors).toEqual(["Choose a supported board adapter."]);

    const badEngine = buildProposedManifest(
      { manifest, skin: snap.skin },
      { ...form, fields: { ...form.fields, workflowEngine: "BAD ENGINE!" } },
    );
    expect("errors" in badEngine && badEngine.errors).toEqual(["Choose a supported workflow engine."]);
  });

  it("renderKanban shows Internal board chip without Copy Workboard link for internal boards", () => {
    const fns = (names: string[]) => names.map((n) => extractFunction(PANEL_APP_SOURCE, n)).join("\n");
    const render = (adapter: string, cardsState: unknown) => {
      const body =
        "function faceMarkup(m) { return 'F:' + (m.displayName || '?'); }\n" +
        fns(["esc", "ago", "displayNameOf", "findMember", "capitalize", "ageWords", "cardAgeSource", "kanbanLabel", "kanbanModel", "kanbanCardMarkup", "renderKanban"]) +
        extractVarDecl(PANEL_APP_SOURCE, "KANBAN_STATUSES") +
        extractVarDecl(PANEL_APP_SOURCE, "KANBAN_DONE_SHOWN") +
        extractVarDecl(PANEL_APP_SOURCE, "KANBAN_ALWAYS_SHOWN") +
        extractVarDecl(PANEL_APP_SOURCE, "KANBAN_LABELS") +
        extractVarDecl(PANEL_APP_SOURCE, "KANBAN_DOTS") +
        "\nreturn renderKanban;";
      const snapshot = {
        members: [{ id: "lead", displayName: "Lead" }],
        workboard: { boardId: "wave2-squad", path: "/workboard/wave2-squad", adapter },
        boardAdapters: [{ id: "custom", label: "Custom board" }],
      };
      return (makeFn("state", "SNAPSHOT", body)({ live: { cards: cardsState } }, snapshot) as () => string)();
    };

    const internalHtml = render("internal", { ok: true, data: { list: [] } });
    expect(internalHtml).toContain('<span class="chip lo">Internal board</span>');
    expect(internalHtml).not.toContain("Copy Workboard link");

    const internalErrHtml = render("internal", { ok: false, reason: "offline" });
    expect(internalErrHtml).toContain("Cards appear here once the board can be reached.");

    const openclawHtml = render("openclaw", { ok: true, data: { list: [] } });
    expect(openclawHtml).toContain("Copy Workboard link");
    expect(openclawHtml).not.toContain("Internal board");
    const customHtml = render("custom", { ok: true, data: { list: [] } });
    expect(customHtml).toContain("Custom board");
    expect(customHtml).not.toContain("Copy Workboard link");
  });

  it("shows an exported engine result rather than empty board activity", () => {
    const source = ["esc", "workflowStartResult", "renderWorkflowStartResult"]
      .map((name) => extractFunction(PANEL_APP_SOURCE, name)).join("\n");
    const render = makeFn("SNAPSHOT", "body", source +
      "\nreturn renderWorkflowStartResult({ result: workflowStartResult('ship', body) });");
    expect(render({ workflowEngines: [{ id: "swarm", label: "Swarm" }] }, {
      engine: "swarm", status: "exported", message: "Bundle written.",
    })).toContain("Swarm · Exported");
  });
});
