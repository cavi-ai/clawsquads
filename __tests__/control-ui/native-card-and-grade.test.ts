import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ControlUiHost } from "openclaw/plugin-sdk/control-ui";
import type { OpenClawPluginApi } from "../../api.js";
import { registerSquadGatewayMethods } from "../../src/control-ui/gateway-methods.js";
import { workSection } from "../../src/control-ui/native/session-work.js";
import { mountWorkflowWidget } from "../../src/control-ui/native/workflow-widget.js";
import type { SquadPayload } from "../../src/control-ui/native/payloads.js";
import { cliGitPort } from "../../src/host/git-port.js";
import type { SquadManifest } from "../../src/manifest/squad-manifest.js";
import { createInternalBoardPort, drainInternalBoardRuns } from "../../src/workboard/adapters/index.js";
import { testLedger } from "../helpers/live-data-fixtures.js";
import { createStaticRegistry } from "../helpers/static-registry.js";
import { makeRepo, removeAll } from "../host/git-repo.js";

function createDom() {
  const { document, Event } = parseHTML("<html><body></body></html>");
  vi.stubGlobal("document", document);
  return { document, container: document.body, Event };
}

function makeHost(overrides: Partial<ControlUiHost> & Record<string, unknown>) {
  const noop = () => () => {};
  return {
    connection: { canWrite: true, canGrant: true },
    onEvent: noop,
    request: vi.fn(async () => ({})),
    sessions: {
      normalizeKey: (key: string) => key,
      rows: [],
      create: vi.fn(async () => "agent:director:new"),
      open: vi.fn(),
    },
    ...overrides,
    ui: {
      registerNoticeView: noop,
      registerNavigation: noop,
      registerPanel: noop,
      registerAccessory: noop,
      registerWidget: noop,
      openPanel: vi.fn(),
      ...overrides.ui,
    },
  } as unknown as ControlUiHost;
}

function sampleSquadPayload(overrides: Partial<SquadPayload> = {}): SquadPayload {
  return {
    id: "studio",
    name: "Creative Studio",
    panelUrl: "/plugins/clawsquads/panel?squad=studio",
    members: [
      { id: "director", name: "Director", emoji: null, tier: "coordinator", role: "lead", domain: null, known: true },
      { id: "writer", name: "Writer", emoji: null, tier: "specialist", role: "writer", domain: "copy", known: true },
    ],
    ephemerals: [],
    workflows: [
      { id: "wf-a", name: "Alpha", goal: "First pipeline", waves: [["s1"]] },
      { id: "wf-b", name: "Beta", goal: "Second pipeline", waves: [["s2"]] },
      { id: "wf-c", name: "Gamma", goal: "Ungraded pipeline", waves: [["s3"]] },
    ],
    live: null,
    ...overrides,
  };
}

function sampleManifest(overrides: Partial<SquadManifest> = {}): SquadManifest {
  return {
    schemaVersion: 1,
    id: "studio",
    name: "Creative Studio",
    sharedDir: "/tmp/studio/shared",
    privateRoot: "/tmp/studio/private",
    sharedMount: "/squad",
    board: { adapter: "internal" },
    coordinator: { id: "director", role: "lead" },
    specialists: [{ id: "writer", role: "writer", domain: "copy" }],
    ephemerals: [],
    workflows: [
      {
        id: "launch-reel",
        name: "Launch reel",
        steps: [
          { id: "cut", title: "Assemble cut", runner: "director", approval: { prompt: "Approve?" } },
        ],
      },
    ],
    sandbox: { enabled: true },
    ...overrides,
  };
}

type CapturedHandler = (ctx: {
  params?: Record<string, unknown>;
  respond: (ok: boolean, payload?: unknown, error?: { code: string; message: string; details?: unknown }) => void;
}) => unknown;

function gatewayHarness(manifest: SquadManifest, run: Parameters<typeof createInternalBoardPort>[0]["run"]) {
  const entries = new Map<string, { handler: CapturedHandler; scope?: string }>();
  const api = {
    registerGatewayMethod(method: string, handler: CapturedHandler, opts?: { scope?: string }) {
      entries.set(method, { handler, scope: opts?.scope });
    },
  } as unknown as OpenClawPluginApi;
  const ledger = testLedger();
  const expireLive = vi.fn();
  registerSquadGatewayMethods(api, {
    registry: createStaticRegistry([{ id: manifest.id, path: "/tmp/studio/squad.json", manifest }]),
    ledger,
    run,
    expireLive,
    createCard: vi.fn(),
    createLinkedCard: vi.fn(),
    upsertBoard: vi.fn(async () => ({ ok: true as const, boardId: manifest.id })),
    identitySet: vi.fn(async () => ({ ok: true as const })),
  });
  const call = async (method: string, params?: Record<string, unknown>) => {
    const entry = entries.get(method);
    if (!entry) throw new Error(`Missing method ${method}`);
    let result: { ok: boolean; payload?: unknown; error?: { code: string; message: string; details?: unknown } } | undefined;
    await entry.handler({
      params,
      respond: (okFlag, payload, error) => {
        result = { ok: okFlag, payload, error };
      },
    });
    return result!;
  };
  return { call, ledger, expireLive };
}

const tempRoots: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  while (tempRoots.length) {
    const dir = tempRoots.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("clawsquads.card.cancel gateway RPC", () => {
  it("archives queued, blocked, and running cards with archiveRunning, and refuses running without it", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "card-cancel-rpc-"));
    tempRoots.push(stateDir);
    vi.stubEnv("OPENCLAW_STATE_DIR", stateDir);

    const runningStarted = Promise.withResolvers<void>();
    const finishRunning = Promise.withResolvers<void>();
    const run = vi.fn(async () => {
      runningStarted.resolve();
      await finishRunning.promise;
      return { code: 0, stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text: "Done" }] } }), stderr: "" };
    });

    const manifest = sampleManifest();
    const board = createInternalBoardPort({ run });
    const h = gatewayHarness(manifest, run);

    try {
      const queued = await board.createCard({ boardId: manifest.id, agentId: "writer", title: "Queued card", priority: "normal" });
      const blocked = await board.createCard({ boardId: manifest.id, agentId: "writer", title: "Blocked card", priority: "normal", status: "blocked" });
      const active = await board.createCard({ boardId: manifest.id, agentId: "writer", title: "Running card", priority: "normal" });
      if (!queued.ok || !blocked.ok || !active.ok) throw new Error("Failed to seed cards");

      expect(await board.startCard(active.value.cardId)).toMatchObject({ ok: true });
      await runningStarted.promise;

      expect(await h.call("clawsquads.card.cancel", { squadId: manifest.id, cardId: queued.value.cardId })).toMatchObject({
        ok: true,
        payload: { ok: true, cardId: queued.value.cardId, archived: true },
      });
      expect(await h.call("clawsquads.card.cancel", { squadId: manifest.id, cardId: blocked.value.cardId })).toMatchObject({
        ok: true,
        payload: { ok: true, cardId: blocked.value.cardId, archived: true },
      });
      expect(await h.call("clawsquads.card.cancel", { squadId: manifest.id, cardId: active.value.cardId })).toMatchObject({
        ok: false,
        error: { code: "INVALID_REQUEST", message: expect.stringContaining("still running") },
      });
      expect(await h.call("clawsquads.card.cancel", {
        squadId: manifest.id,
        cardId: active.value.cardId,
        archiveRunning: true,
      })).toMatchObject({
        ok: true,
        payload: { ok: true, cardId: active.value.cardId, archived: true, archivedRunning: true },
      });
      expect(await board.listCards(manifest.id, { includeArchived: false })).toEqual({ ok: true, value: [] });
    } finally {
      finishRunning.resolve();
      await drainInternalBoardRuns(manifest.id);
    }
  });

  it("returns discardConfirmationRequired when cancelling a held workflow card with an open branch without confirm", async ({ onTestFinished }) => {
    const stateDir = await mkdtemp(join(tmpdir(), "card-cancel-held-"));
    tempRoots.push(stateDir);
    vi.stubEnv("OPENCLAW_STATE_DIR", stateDir);

    const run = vi.fn(async () => ({ code: 0, stdout: "{}", stderr: "" }));
    const manifest = sampleManifest();
    const board = createInternalBoardPort({ run });
    const h = gatewayHarness(manifest, run);

    const started = await h.call("clawsquads.workflow.start", {
      squadId: manifest.id,
      workflowId: "launch-reel",
      engine: "workboard",
    });
    expect(started).toMatchObject({ ok: true });
    await drainInternalBoardRuns(manifest.id);
    const listed = await board.listCards(manifest.id);
    if (!listed.ok) throw new Error(listed.errors.join("; "));
    const cardId = String(listed.value[0]!.id);

    const repos: string[] = [];
    onTestFinished(() => removeAll(repos));
    const repo = makeRepo(repos);
    const branch = "squad/director/cut";
    const added = await cliGitPort().addCard({ repo, folder: repo, branch, base: "main" });
    if (!added.ok) throw new Error(added.errors.join("; "));

    h.ledger.saveCardBranch({
      cardId,
      squad: manifest.id,
      project: "launch-reel",
      member: "director",
      title: "Assemble cut",
      repo,
      branch,
      base: "main",
      worktree: added.value.worktree,
      state: "open",
      comments: [],
      files: [],
      createdAt: 1,
      updatedAt: 1,
    });

    const refused = await h.call("clawsquads.card.cancel", { squadId: manifest.id, cardId });
    expect(refused).toMatchObject({
      ok: false,
      error: { code: "INVALID_REQUEST", details: { discardConfirmationRequired: true } },
    });
    expect(h.ledger.listCardBranches({ cardId })[0]?.state).toBe("open");

    const shown = await board.showCard(cardId);
    if (!shown.ok) throw new Error(shown.errors.join("; "));
    const confirmed = await h.call("clawsquads.card.cancel", {
      squadId: manifest.id,
      cardId,
      expectedUpdatedAt: shown.value.updatedAt,
      confirm: true,
    });
    expect(confirmed).toMatchObject({ ok: true, payload: { ok: true, cardId, archived: true } });
    expect(h.ledger.listCardBranches({ cardId })[0]?.state).toBe("discarded");
  });
});

describe("native workSection Cancel button", () => {
  it("shows Archive for running cards and hides Cancel for workflow-managed, held, done, and read-only cards", async () => {
    const { container, Event } = createDom();
    const request = vi.fn(async (_method: string, args: { archiveRunning?: boolean }) => ({
      ok: true,
      ...(args.archiveRunning ? { archivedRunning: true } : {}),
    }));
    const onDecided = vi.fn();
    const squad = sampleSquadPayload({
      live: {
        cardsRunning: 1,
        cardsQueued: 1,
        cardsReview: 1,
        cardsBlocked: 0,
        cardsDone: 1,
        guardBlocked: 0,
        activeCards: [
          { id: "c-run", title: "Run build", status: "running", agentId: "writer", updatedAt: 10 },
          { id: "c-rev", title: "Review copy", status: "review", agentId: "writer", updatedAt: 20 },
          { id: "c-held", title: "Held gate", status: "blocked", awaitingApproval: true, agentId: "director", updatedAt: 30 },
          { id: "c-direct", title: "Direct step", status: "running", workflowManaged: true, agentId: "writer", updatedAt: 35 },
        ],
        recent: [
          { id: "c-done", title: "Published", status: "done", agentId: "writer", updatedAt: 40 },
        ],
      },
    });

    const readOnlyEl = workSection(makeHost({ connection: { canWrite: false, canGrant: false } as ControlUiHost["connection"], request }), squad);
    expect(readOnlyEl?.querySelectorAll('[data-card-action="cancel"]')).toHaveLength(0);

    const host = makeHost({ request });
    const el = workSection(host, squad, onDecided)!;
    container.append(el);

    const runCard = el.querySelector<HTMLElement>('[data-board-card="c-run"]')!;
    const revCard = el.querySelector<HTMLElement>('[data-board-card="c-rev"]')!;
    const heldCard = el.querySelector<HTMLElement>('[data-board-card="c-held"]')!;
    const doneCard = el.querySelector<HTMLElement>('[data-board-card="c-done"]')!;

    expect(runCard.querySelector('[data-card-action="cancel"]')?.textContent).toBe("Archive");
    expect(revCard.querySelector('[data-card-action="cancel"]')).not.toBeNull();
    expect(revCard.querySelector('[data-card-action="approve"]')).not.toBeNull();
    expect(heldCard.querySelector('[data-card-action="cancel"]')).toBeNull();
    expect(doneCard.querySelector('[data-card-action="cancel"]')).toBeNull();
    expect(el.querySelector('[data-board-card="c-direct"] [data-card-action="cancel"]')).toBeNull();

    runCard.querySelector<HTMLButtonElement>('[data-card-action="cancel"]')!
      .dispatchEvent(new Event("click", { bubbles: true }));
    await vi.waitFor(() =>
      expect(request).toHaveBeenCalledWith("clawsquads.card.cancel", {
        squadId: "studio",
        cardId: "c-run",
        expectedUpdatedAt: 10,
        archiveRunning: true,
      }),
    );
    await vi.waitFor(() => expect(runCard.querySelector('[role="status"]')?.textContent).toBe("Card archived. Its run may continue."));
    expect(runCard.querySelector('[data-card-action="cancel"]')).toBeNull();
    expect(onDecided).toHaveBeenCalledTimes(1);

    revCard.querySelector<HTMLButtonElement>('[data-card-action="cancel"]')!
      .dispatchEvent(new Event("click", { bubbles: true }));
    await vi.waitFor(() =>
      expect(request).toHaveBeenCalledWith("clawsquads.card.cancel", {
        squadId: "studio",
        cardId: "c-rev",
        expectedUpdatedAt: 20,
      }),
    );
    await vi.waitFor(() => expect(revCard.querySelector('[role="status"]')?.textContent).toBe("Cancelled"));
    expect(revCard.querySelector('[data-card-action="cancel"]')).toBeNull();
    expect(revCard.querySelector('[data-card-action="approve"]')).toBeNull();
    expect(onDecided).toHaveBeenCalledTimes(2);
  });
});

describe("workflow-dag widget grade & trend badge", () => {
  it("requests grades for the selected workflow and uses the gateway's trend even when rows include a regrade", async () => {
    const { container, Event } = createDom();
    const request = vi.fn(async (method: string, params?: { workflowId?: string }) => {
      if (method === "clawsquads.squad.status") return { squad: sampleSquadPayload() };
      if (method === "clawsquads.workflows.list") {
        return { squadId: "studio", workflows: sampleSquadPayload().workflows };
      }
      if (method === "clawsquads.workflow.grades") {
        const workflow = params?.workflowId;
        return {
          squadId: "studio",
          grades: [
            { id: "g-a1", workflow: "wf-a", runNumber: 1, overallScore: 85, auditorModel: "m", scoredAt: 10 },
            { id: "g-a2", workflow: "wf-a", runNumber: 2, overallScore: 90, auditorModel: "m", scoredAt: 20 },
            { id: "g-a2-earlier", workflow: "wf-a", runNumber: 2, overallScore: 74, auditorModel: "m", scoredAt: 15 },
          ],
          trend: workflow === "wf-a" ? { workflow, latestScore: 90, scoreDelta: 5 }
            : workflow === "wf-b" ? { workflow, latestScore: 81.5, scoreDelta: -3.5 }
            : null,
        };
      }
      return {};
    });

    const handle = mountWorkflowWidget(container, {
      host: makeHost({ request }),
      signal: new AbortController().signal,
      props: { widget: { name: "workflow-dag", props: { squadId: "studio" } } },
      presented: true,
      mountDefault: () => () => {},
    });

    try {
      await vi.waitFor(() =>
        expect(container.querySelector('[data-workflow-grade-badge="wf-a"]')?.textContent).toBe("Grade 90/100 (+5)"),
      );
      expect(request).toHaveBeenCalledWith("clawsquads.workflow.grades", { squadId: "studio", workflowId: "wf-a", limit: 50 });

      const picker = container.querySelector<HTMLSelectElement>("select")!;
      const selectWorkflow = (id: string) => {
        for (const opt of picker.querySelectorAll("option")) if (opt.selected) opt.selected = false;
        const target = [...picker.querySelectorAll("option")].find((opt) => opt.value === id);
        if (target) target.selected = true;
        picker.dispatchEvent(new Event("change", { bubbles: true }));
      };

      selectWorkflow("wf-b");
      await vi.waitFor(() => expect(container.querySelector('[data-workflow-grade-badge="wf-b"]')?.textContent).toBe("Grade 81.5/100 (-3.5)"));
      expect(request).toHaveBeenCalledWith("clawsquads.workflow.grades", { squadId: "studio", workflowId: "wf-b", limit: 50 });

      selectWorkflow("wf-c");
      expect(container.querySelector('[data-workflow-grade-badge="wf-c"]')).toBeNull();
    } finally {
      handle.dispose();
    }
  });

  it("keeps start feedback after changing the workflow prop while the RPC is in flight", async () => {
    const { container, Event } = createDom();
    const start = Promise.withResolvers<{ started: string[] }>();
    const request = vi.fn(async (method: string) => {
      if (method === "clawsquads.squad.status") return { squad: sampleSquadPayload() };
      if (method === "clawsquads.workflows.list") return { workflows: sampleSquadPayload().workflows };
      if (method === "clawsquads.workflow.start") return start.promise;
      return { trend: null };
    });
    const ctx = {
      host: makeHost({ request }),
      signal: new AbortController().signal,
      props: { widget: { name: "workflow-dag", props: { squadId: "studio", workflowId: "wf-a" } } },
      presented: true,
      mountDefault: () => () => {},
    };
    const handle = mountWorkflowWidget(container, ctx);
    try {
      await vi.waitFor(() => expect(container.querySelector("button")?.textContent).toBe("Start Alpha"));
      container.querySelector("button")!.dispatchEvent(new Event("click", { bubbles: true }));
      await vi.waitFor(() => expect(request).toHaveBeenCalledWith("clawsquads.workflow.start", { squadId: "studio", workflowId: "wf-a" }));

      handle.update({ ...ctx, props: { widget: { name: "workflow-dag", props: { squadId: "studio", workflowId: "wf-b" } } } });
      await vi.waitFor(() => expect(container.querySelector("button")?.textContent).toBe("Start Beta"));
      start.resolve({ started: ["s1"] });
      handle.update(ctx);
      await vi.waitFor(() => {
        expect(container.querySelector("button")?.textContent).toBe("Start Alpha");
        expect(container.querySelector(".cs-native-status")?.textContent).toBe("Started 1 step(s).");
      });
    } finally {
      handle.dispose();
    }
  });

  it("falls back to squad.workflows[].latestGrade when workflow.grades RPC fails", async () => {
    const { container } = createDom();
    const squad = sampleSquadPayload({
      workflows: [
        {
          id: "wf-a",
          name: "Alpha",
          goal: "First pipeline",
          waves: [["s1"]],
          latestGrade: {
            id: "g-fallback",
            runNumber: 3,
            overallScore: 88,
            auditorModel: "m",
            impartiality: "isolated",
            scoredAt: 30,
          },
        },
      ],
    });
    const request = vi.fn(async (method: string) => {
      if (method === "clawsquads.squad.status") return { squad };
      if (method === "clawsquads.workflows.list") return { squadId: "studio", workflows: squad.workflows };
      if (method === "clawsquads.workflow.grades") throw new Error("grades unavailable");
      return {};
    });

    const handle = mountWorkflowWidget(container, {
      host: makeHost({ request }),
      signal: new AbortController().signal,
      props: { widget: { name: "workflow-dag", props: { squadId: "studio" } } },
      presented: true,
      mountDefault: () => () => {},
    });

    try {
      await vi.waitFor(() =>
        expect(container.querySelector('[data-workflow-grade-badge="wf-a"]')?.textContent).toBe("Grade 88/100"),
      );
    } finally {
      handle.dispose();
    }
  });
});
