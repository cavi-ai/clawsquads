import { describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "../../api.js";
import {
  buildDashboardDesignPrompt,
  CLAWSQUADS_GATEWAY_METHODS,
  registerSquadGatewayMethods,
  type SquadGatewayMethodDeps,
} from "../../src/control-ui/gateway-methods.js";
import { currentBuildInfo } from "../../src/build-info.js";
import { cliGitPort } from "../../src/host/git-port.js";
import { resolveSkin } from "../../src/manifest/skins.js";
import { buildLiveData } from "../../src/control-ui/data/live-data.js";
import { bindingFor } from "../../src/notifications.js";
import { testLedger } from "../helpers/live-data-fixtures.js";
import { createInternalBoardPort, drainInternalBoardRuns } from "../../src/workboard/adapters/index.js";
import { workflowCardLabels, workflowCardKey, workflowRevision } from "../../src/workflow/workflow-run.js";
import type { SquadManifest } from "../../src/manifest/squad-manifest.js";
import { makeRepo, removeAll } from "../host/git-repo.js";
import { createStaticRegistry } from "../helpers/static-registry.js";
import { createMultiTeamHarness } from "../helpers/multi-team-harness.js";
import { baseSquads } from "../helpers/multi-team-squads.js";

function sampleManifest(overrides: Partial<SquadManifest> = {}): SquadManifest {
  return {
    schemaVersion: 1,
    id: "studio",
    name: "Creative Studio",
    sharedDir: "/tmp/studio/shared",
    privateRoot: "/tmp/studio/private",
    sharedMount: "/squad",
    coordinator: { id: "director", role: "creative director", identity: { name: "Director", emoji: "🎬" } },
    specialists: [
      { id: "writer", role: "writer", domain: "copy", identity: { name: "Writer", emoji: "✍️" } },
    ],
    ephemerals: [{ id: "mix-check", purpose: "Check audio sync" }],
    workflows: [
      {
        id: "launch-reel",
        name: "Launch reel",
        goal: "Ship a launch reel",
        steps: [
          { id: "script", title: "Write script", runner: "writer" },
          { id: "cut", title: "Assemble cut", runner: "director", needs: ["script"], approval: { prompt: "Approve?" } },
        ],
      },
    ],
    sandbox: { enabled: true },
    ui: { skin: "campfire" },
    ...overrides,
  };
}

type CapturedHandler = (ctx: {
  params?: Record<string, unknown>;
  respond: (ok: boolean, payload?: unknown, error?: { code: string; message: string }) => void;
  withSessionTurnAuthority?: (target: unknown, fn: (entry: { sessionId: string; lifecycleRevision?: number | null }) => unknown) => Promise<unknown>;
}) => unknown;

function harness(manifest: SquadManifest | null = sampleManifest(), overrides: Partial<SquadGatewayMethodDeps> = {}) {
  const entries = new Map<string, { handler: CapturedHandler; scope?: string }>();
  const api = {
    registerGatewayMethod(method: string, handler: CapturedHandler, opts?: { scope?: string }) {
      entries.set(method, { handler, scope: opts?.scope });
    },
  } as unknown as OpenClawPluginApi;

  const registry = createStaticRegistry(
    manifest ? [{ id: manifest.id, path: "/tmp/squad.json", manifest }] : [],
  );

  const now = Date.now();
  const ledger = testLedger();
  ledger.recordAgentRun({ runId: "dir-1", member: "director", startedAt: now - 2000, endedAt: now - 1000, success: true, inputTokens: 500, outputTokens: 250, tokens: 750, calls: 1, squadId: "studio" });
  ledger.recordAgentRun({ runId: "dir-2", member: "director", startedAt: now - 900, endedAt: now - 500, success: true, inputTokens: 300, outputTokens: 150, tokens: 450, calls: 1, squadId: "studio" });
  ledger.recordAgentRun({ runId: "wri-1", member: "writer", startedAt: now - 800, endedAt: now - 400, success: true, inputTokens: 300, outputTokens: 200, tokens: 500, calls: 1, squadId: "studio" });
  ledger.recordAgentRun({ runId: "out-1", member: "outsider", startedAt: now - 700, endedAt: now - 300, success: true, inputTokens: 5000, outputTokens: 4999, tokens: 9999, calls: 1, squadId: "other" });

  const expireLive = vi.fn();
  const createCard = vi.fn(async (spec) => ({ ok: true as const, cardId: `card:${spec.member}` }));
  const createLinkedCard = vi.fn(async (spec) => ({ ok: true as const, cardId: `linked:${spec.idempotencyKey ?? spec.member}` }));
  const run = vi.fn(async (args: string[]) => {
    if (args[0] === "gateway" && args[2] === "board.get") {
      return { ok: true, stdout: JSON.stringify({ tabs: [], widgets: [] }), stderr: "", code: 0 };
    }
    if (args[0] === "gateway" && args[2] === "board.update") {
      return { ok: true, stdout: JSON.stringify({ revision: 2 }), stderr: "", code: 0 };
    }
    if (args[0] === "gateway" && args[2] === "board.widget.put") {
      return { ok: true, stdout: JSON.stringify({ revision: 3 }), stderr: "", code: 0 };
    }
    if (args.includes("list")) return { ok: true, stdout: "[]", stderr: "", code: 0 };
    return { ok: true, stdout: JSON.stringify({ id: "card-1" }), stderr: "", code: 0 };
  });

  registerSquadGatewayMethods(api, {
    registry,
    ledger,
    run,
    expireLive,
    createCard,
    createLinkedCard,
    upsertBoard: vi.fn(async () => ({ ok: true as const, boardId: "studio" })),
    identitySet: vi.fn(async () => ({ ok: true as const })),
    ...overrides,
  });

  async function call(
    method: string,
    params?: Record<string, unknown>,
    withSessionTurnAuthority?: CapturedHandler extends (ctx: infer C) => unknown ? C extends { withSessionTurnAuthority?: infer W } ? W : never : never,
  ) {
    const entry = entries.get(method);
    if (!entry) throw new Error(`missing method ${method}`);
    let result: { ok: boolean; payload?: unknown; error?: { code: string; message: string } } | undefined;
    await entry.handler({
      params,
      withSessionTurnAuthority,
      respond(ok, payload, error) {
        result = { ok, payload, error };
      },
    });
    return result!;
  }

  return { entries, call, expireLive, createCard, createLinkedCard, ledger };
}

describe("every clawsquads gateway method answers the same protocol errors", () => {
  /** Enough for any method to get past its own required-param check. */
  const params = {
    workflowId: "launch-reel", stepId: "cut", cardId: "card-1", run: 1, revision: "r1", updatedAt: 1,
    gradeId: "g1", suggestionId: "s1", decision: "apply", member: "writer", task: "Draft", prompt: "A board",
  };

  it.each([...CLAWSQUADS_GATEWAY_METHODS])("%s: an id no squad has is NOT_FOUND", async (method) => {
    const answer = await harness().call(method, { ...params, squadId: "ghost" });
    expect(answer).toEqual({ ok: false, payload: undefined, error: { code: "NOT_FOUND", message: "Unknown squad: ghost" } });
  });

  it.each([...CLAWSQUADS_GATEWAY_METHODS])("%s: a failure inside the method is INTERNAL with one plain sentence", async (method) => {
    const down = () => {
      throw new Error("registry down");
    };
    const manifest = sampleManifest();
    const registry = createStaticRegistry([{ id: manifest.id, path: "/tmp/squad.json", manifest }]);
    vi.spyOn(registry, "get").mockImplementation(down);
    vi.spyOn(registry, "list").mockImplementation(down);
    vi.spyOn(registry, "byMember").mockImplementation(down);
    const answer = await harness(manifest, { registry }).call(method, { ...params, squadId: "studio", agentId: "director" });
    expect(answer).toEqual({ ok: false, payload: undefined, error: { code: "INTERNAL", message: `${method} did not finish: an internal error stopped it. The gateway log has the detail.` } });
  });
});

describe("gateway-methods", () => {
  const { writeRegistry } = createMultiTeamHarness();

  it("resolves the session header without loading live data, grades or an unrelated default squad", async () => {
    const getLive = vi.fn(async () => { throw new Error("unnecessary live read"); });
    const getLiveCached = vi.fn(() => undefined);
    const h = harness(sampleManifest(), { getLive, getLiveCached });
    const gradesSpy = vi.spyOn(h.ledger, "listWorkflowGrades");
    const lookup = (agentId: string) => h.call("clawsquads.squad.forSession", { agentId, headerOnly: true });
    const header = await lookup("writer");
    expect(header).toMatchObject({ payload: { matched: true, squad: { id: "studio", name: "Creative Studio" } } });
    expect(header.payload).not.toHaveProperty("squad.members");
    expect(await lookup("other")).toMatchObject({ payload: { matched: false, squad: null } });
    expect(getLive).not.toHaveBeenCalled();
    expect(getLiveCached).not.toHaveBeenCalled();
    expect(gradesSpy).not.toHaveBeenCalled();
  });

  it("keeps the current OpenClaw model through a warm board refresh after a host edit", async () => {
    const manifest = sampleManifest();
    const run = async () => ({ code: 0, stdout: "[]", stderr: "" });
    const cached = await buildLiveData(manifest, {}, {
      run, readHostAgents: async () => [{ id: "writer", model: "provider/previous" }],
    });
    const getLive = vi.fn(async () => cached);
    const h = harness(manifest, {
      getLiveCached: () => cached, getLive,
      readHostConfig: () => ({ agents: { entries: { writer: { model: "provider/current" } } } }),
    });
    const current = { payload: { squad: { members: expect.arrayContaining([
      expect.objectContaining({ id: "writer", model: "provider/current" }),
    ]) } } };
    expect(await h.call("clawsquads.squad.forSession", { agentId: "writer", preferCachedLive: true })).toMatchObject(current);
    expect(await h.call("clawsquads.squad.status", { squadId: "studio" })).toMatchObject(current);
    expect(getLive).toHaveBeenCalledTimes(1);
    const cleared = harness(manifest, { getLive, readHostConfig: () => ({ agents: { entries: { writer: {} } } }) });
    expect(await cleared.call("clawsquads.squad.status", { squadId: "studio" })).toMatchObject({
      payload: { squad: { members: expect.arrayContaining([expect.objectContaining({ id: "writer", model: null })]) } },
    });
  });

  it("keeps host, inherited and changed agent models on a cold session lookup", async () => {
    const h = harness(sampleManifest({
      coordinator: { id: "director", role: "lead", model: "provider/old" },
      specialists: [
        { id: "writer", role: "writer", source: "host" },
        { id: "editor", role: "editor", source: "host" },
      ],
    }), {
      getLiveCached: () => undefined,
      readHostConfig: () => ({ agents: {
        defaults: { model: { primary: "provider/default" } },
        entries: { director: { model: { primary: "provider/current" } }, writer: { model: "provider/text" }, editor: {} },
      } }),
    });
    expect(await h.call("clawsquads.squad.forSession", { agentId: "writer", preferCachedLive: true }))
      .toMatchObject({ ok: true, payload: { squad: { members: [
        { id: "director", model: "provider/current" },
        { id: "writer", model: "provider/text" },
        { id: "editor", model: "provider/default" },
      ] } } });
  });

  it("follows shared work to the authorized squad without redirecting revoked work home", async () => {
    const { home, alpha, beta } = baseSquads();
    const h = harness(home, {
      registry: await writeRegistry([home, alpha, beta]),
      readHostConfig: () => ({ agents: { entries: { scout: { model: "provider/current" } } } }),
    });
    const lookup = (key: string) => h.call("clawsquads.squad.forSession", { sessionKey: "agent:scout:" + key });
    expect(await lookup("main")).toMatchObject({ payload: { matched: true, squad: { id: home.id } } });
    expect(await h.call("clawsquads.squad.forSession", { agentId: "beta-lead", sessionKey: "agent:scout:clawsquads:alpha-team:card:c1" }))
      .toMatchObject({ payload: { agentId: "scout", squad: { id: alpha.id, members: expect.arrayContaining([
        expect.objectContaining({ id: "scout", homeSquad: home.id, model: "provider/current", laneCount: 0 }),
      ]) } } });
    expect(await h.call("clawsquads.squad.status", { squadId: beta.id }))
      .toMatchObject({ payload: { squad: { members: expect.not.arrayContaining([expect.objectContaining({ id: "scout" })]) } } });
    for (const key of ["clawsquads:alpha-team:card:c1", "clawsquads:alpha-team:wf:test", "subagent:workboard-alpha-team-12345678-1234-4234-8234-123456789abc"]) {
      expect(await lookup(key)).toMatchObject({ payload: { matched: true, squad: { id: alpha.id } } });
    }
    for (const key of ["clawsquads:beta-team:card:c1", "clawsquads:missing:card:c1", "subagent:workboard-beta-team-12345678-1234-4234-8234-123456789abc"]) {
      expect(await lookup(key)).toMatchObject({ payload: { matched: false, squad: null } });
    }
  });

  it("registers all 15 clawsquads gateway methods with correct scopes", () => {
    const h = harness();
    expect([...h.entries.keys()]).toEqual([...CLAWSQUADS_GATEWAY_METHODS]);
    expect(h.entries.get("clawsquads.squad.status")?.scope).toBe("operator.read");
    expect(h.entries.get("clawsquads.squad.forSession")?.scope).toBe("operator.read");
    expect(h.entries.get("clawsquads.workflows.list")?.scope).toBe("operator.read");
    expect(h.entries.get("clawsquads.usage.summary")?.scope).toBe("operator.read");
    expect(h.entries.get("clawsquads.workflow.grades")?.scope).toBe("operator.read");
    expect(h.entries.get("clawsquads.workflow.start")?.scope).toBe("operator.write");
    expect(h.entries.get("clawsquads.workflow.approve")?.scope).toBe("operator.write");
    expect(h.entries.get("clawsquads.workflow.grade")?.scope).toBe("operator.write");
    expect(h.entries.get("clawsquads.workflow.rate")?.scope).toBe("operator.write");
    expect(h.entries.get("clawsquads.workflow.gradeSuggestion")?.scope).toBe("operator.write");
    expect(h.entries.get("clawsquads.card.assign")?.scope).toBe("operator.write");
    expect(h.entries.get("clawsquads.card.approve")?.scope).toBe("operator.write");
    expect(h.entries.get("clawsquads.card.retry")?.scope).toBe("operator.write");
    expect(h.entries.get("clawsquads.dashboard.design")?.scope).toBe("operator.write");
    expect(h.entries.get("clawsquads.dashboard.seed")?.scope).toBe("operator.write");
  });

  it("resolves squad.status and rejects unknown squadId", async () => {
    const h = harness();
    const ok = await h.call("clawsquads.squad.status", { squadId: "studio" });
    expect(ok.ok).toBe(true);
    const payload = ok.payload as { squad: { id: string; skin: { tokens: Record<string, string> }; workflows: unknown[] }; squads: unknown[] };
    expect(payload.squad.id).toBe("studio");
    expect(payload.squad.skin.tokens).toBeDefined();
    expect(payload.squad.workflows).toHaveLength(1);
    expect(payload.squads).toHaveLength(1);
    expect((ok.payload as { build: unknown }).build).toEqual(currentBuildInfo());

    const missing = await h.call("clawsquads.squad.status", { squadId: "ghost" });
    expect(missing.ok).toBe(false);
    expect(missing.error?.code).toBe("NOT_FOUND");
  });

  it("matches squad.forSession by agentId or sessionKey and falls back when unmatched", async () => {
    const h = harness();
    const byKey = await h.call("clawsquads.squad.forSession", { sessionKey: "agent:writer:main" });
    expect(byKey.ok).toBe(true);
    expect(byKey.payload).toMatchObject({ matched: true, agentId: "writer", squad: { id: "studio" } });

    const unmatched = await h.call("clawsquads.squad.forSession", { sessionKey: "agent:other:main" });
    expect(unmatched.ok).toBe(true);
    expect(unmatched.payload).toMatchObject({ matched: false, agentId: "other", squad: { id: "studio" } });
  });

  it("matches the consumer board in an authorized shared member session and keeps main on the home squad", async () => {
    const studio = sampleManifest({ specialists: [{ id: "writer", role: "writer", sharedWith: ["lab"] }] });
    const lab = sampleManifest({ id: "lab", coordinator: { id: "lead" }, specialists: [],
      sharedMembers: [{ id: "writer", homeSquad: "studio" }] });
    const registry = createStaticRegistry([studio, lab].map((manifest) => ({
      id: manifest.id, path: `/tmp/${manifest.id}/squad.json`, manifest,
    })));
    const h = harness(studio, { registry });
    const resolve = (sessionKey: string) => h.call("clawsquads.squad.forSession", { sessionKey });
    expect(await resolve("agent:writer:clawsquads:lab:card:one")).toMatchObject({ payload: { matched: true, squad: { id: "lab" } } });
    expect(await resolve("agent:writer:main")).toMatchObject({ payload: { matched: true, squad: { id: "studio" } } });
  });

  it("uses the native board lookup when the home and consumer encode to the same board ID", async () => {
    const { home, alpha } = baseSquads();
    const consumer = { ...alpha, id: "shared--services" };
    home.specialists[0]!.sharedWith = [consumer.id];
    const cardId = "12345678-1234-4234-8234-123456789abc";
    const sessionKey = `agent:scout:subagent:workboard-shared-services-${cardId}`;
    const h = harness(home, {
      registry: await writeRegistry([home, consumer]),
      workboardSessionBoard: async (key, id) => key === sessionKey && id === cardId ? consumer.id : null,
    });
    expect(await h.call("clawsquads.squad.forSession", { sessionKey }))
      .toMatchObject({ payload: { matched: true, squad: { id: consumer.id } } });
  });

  it("honors an explicit squad selection even when the session belongs to another squad", async () => {
    const studio = sampleManifest();
    const lab = sampleManifest({ id: "lab", coordinator: { id: "lead" }, specialists: [] });
    const registry = createStaticRegistry([studio, lab].map((manifest) => ({
      id: manifest.id,
      path: `/tmp/${manifest.id}/squad.json`,
      manifest,
    })));
    const h = harness(studio, { registry });
    const params = { sessionKey: "agent:writer:main", squadId: "lab" };
    expect(await h.call("clawsquads.squad.forSession", params)).toMatchObject({ ok: true, payload: { squad: { id: "lab" } } });
    expect(await h.call("clawsquads.squad.forSession", { ...params, squadId: "missing" })).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });

  it("lists workflows with topological waves and scopes usage.summary to squad members", async () => {
    const h = harness();
    const wf = await h.call("clawsquads.workflows.list", { squadId: "studio" });
    expect(wf.ok).toBe(true);
    expect((wf.payload as { workflows: Array<{ waves: string[][] }> }).workflows[0].waves).toEqual([["script"], ["cut"]]);

    const usage = await h.call("clawsquads.usage.summary", { squadId: "studio" });
    expect(usage.ok).toBe(true);
    expect(usage.payload).toMatchObject({ squadId: "studio", available: true, runs: 3, tokens: 1700 });
    expect((usage.payload as { byMember: Record<string, unknown> }).byMember).not.toHaveProperty("outsider");
  });

  it("strictly validates expectedUpdatedAt on card.approve and card.retry", async () => {
    const h = harness();
    for (const method of ["clawsquads.card.approve", "clawsquads.card.retry"] as const) {
      for (const bad of ["12", 1.5, null, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
        expect(await h.call(method, { squadId: "studio", cardId: "c1", expectedUpdatedAt: bad })).toMatchObject({
          ok: false,
          error: { code: "INVALID_REQUEST", message: "expectedUpdatedAt must be a safe integer" },
        });
      }
    }
  });

  it("enforces session authority and binds real notification routes on workflow.start and dashboard.design", async () => {
    const h = harness();
    const session = { sessionKey: "agent:director:main", agentId: "director", sessionId: "sid-1", lifecycleRevision: 3 };
    const mismatch = async (_t: unknown, fn: (e: { sessionId: string; lifecycleRevision: number }) => unknown) =>
      fn({ sessionId: "sid-other", lifecycleRevision: 3 });
    const allow = async (_t: unknown, fn: (e: { sessionId: string; lifecycleRevision: number }) => unknown) =>
      fn({ sessionId: "sid-1", lifecycleRevision: 3 });
    expect(await h.call("clawsquads.workflow.start", { squadId: "studio", workflowId: "launch-reel", session }, mismatch))
      .toMatchObject({ ok: false, error: { code: "INVALID_REQUEST", message: expect.stringContaining("could not verify") } });
    expect(await h.call("clawsquads.dashboard.design", { squadId: "studio", prompt: "Live board", session }, mismatch))
      .toMatchObject({ ok: false, error: { code: "INVALID_REQUEST", message: expect.stringContaining("could not verify") } });
    expect(h.createLinkedCard).not.toHaveBeenCalled();
    expect(h.createCard).not.toHaveBeenCalled();
    expect(h.ledger.notificationState()!.target("squad:studio", "studio")).toBeUndefined();

    const started = await h.call("clawsquads.workflow.start", { squadId: "studio", workflowId: "launch-reel", session }, allow);
    expect(started.ok).toBe(true);
    const createdStep = (started.payload as { created: Array<{ cardId: string }> }).created[0]!;
    const expected = { agentId: "director", sessionKey: "agent:director:main", sessionId: "sid-1", lifecycleRevision: 3, localOnly: false };
    expect(h.ledger.notificationState()!.target("squad:studio", "studio")?.target).toEqual(expected);
    expect(h.ledger.notificationState()!.target(`card:${createdStep.cardId}`, "studio")?.target).toEqual(expected);

    const designed = await h.call("clawsquads.dashboard.design", { squadId: "studio", prompt: "Live board", session }, allow);
    expect(designed.ok).toBe(true);
    const designCardId = (designed.payload as { cardId: string }).cardId;
    expect(h.ledger.notificationState()!.target(`card:${designCardId}`, "studio")?.target).toEqual(expected);
  });

  it("assigns a card and dispatches a themed dashboard design prompt to the coordinator", async () => {
    const h = harness();
    const assign = await h.call("clawsquads.card.assign", { squadId: "studio", member: "writer", task: "Draft intro" });
    expect(assign.ok).toBe(true);
    expect(h.createCard).toHaveBeenCalledTimes(1);
    expect(h.expireLive).toHaveBeenCalledTimes(1);

    const bad = await h.call("clawsquads.dashboard.design", { squadId: "studio", prompt: "   " });
    expect(bad.ok).toBe(false);
    expect(bad.error?.code).toBe("INVALID_REQUEST");

    const design = await h.call("clawsquads.dashboard.design", {
      squadId: "studio",
      prompt: "Create a neon editing bay board with live audio status",
    });
    expect(design.ok).toBe(true);
    const payload = design.payload as { coordinatorId: string; prompt: string };
    expect(payload.coordinatorId).toBe("director");
    expect(payload.prompt).toContain("Create a neon editing bay board with live audio status");
    expect(payload.prompt).toContain("clawsquads.squad.status");
    expect(payload.prompt).toContain("clawsquads:workflow-dag");
    expect(h.createCard).toHaveBeenCalledTimes(2);
    expect(h.expireLive).toHaveBeenCalledTimes(2);
  });

  it("buildDashboardDesignPrompt includes skin tokens and official dashboard tool guidance", () => {
    const manifest = sampleManifest();
    const skin = resolveSkin([], "openclaw");
    const prompt = buildDashboardDesignPrompt(manifest, skin, "Build a launch tracker");
    expect(prompt).toContain("Build a launch tracker");
    expect(prompt).toContain(skin.tokens.bg);
    expect(prompt).toContain("dashboard");
    expect(prompt).toContain("tab_create");
    expect(prompt).toContain("widget_put");
  });

  it("seeds a squad dashboard via clawsquads.dashboard.seed and maps errors cleanly", async () => {
    const h = harness();
    const missingId = await h.call("clawsquads.dashboard.seed", {});
    expect(missingId).toMatchObject({ ok: false, error: { code: "INVALID_REQUEST" } });

    const notFound = await h.call("clawsquads.dashboard.seed", { squadId: "ghost" });
    expect(notFound).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });

    const seeded = await h.call("clawsquads.dashboard.seed", { squadId: "studio", sessionKey: "agent:director:main" });
    expect(seeded.ok).toBe(true);
    expect(seeded.payload).toMatchObject({
      ok: true,
      skipped: false,
      createdTab: true,
      placedWidgets: ["squad-overview", "workflow-dag"],
      sessionKey: "agent:director:main",
      tabId: "squad",
    });

    const offline = harness(sampleManifest(), {
      run: vi.fn(async () => ({ ok: false, code: 1, stdout: "", stderr: "gateway down" })),
    });
    const unavailable = await offline.call("clawsquads.dashboard.seed", { squadId: "studio" });
    expect(unavailable).toMatchObject({ ok: false, error: { code: "UNAVAILABLE" } });

    const writeFailed = harness(sampleManifest(), {
      run: async (args) => args[2] === "board.get"
        ? { code: 0, stdout: '{"tabs":[],"widgets":[]}', stderr: "" }
        : { code: 1, stdout: "", stderr: "EACCES: /test/session.json" },
    });
    expect(await writeFailed.call("clawsquads.dashboard.seed", { squadId: "studio" })).toMatchObject({
      ok: false,
      error: { code: "INTERNAL", message: "clawsquads.dashboard.seed did not finish: the host refused access to a file. The gateway log has the detail." },
    });
  });

  it("serializes pendingApprovals from live workflow state and approves gated steps via clawsquads.workflow.approve", async () => {
    let scriptStatus = "running";
    let archivedAt: number | undefined;
    let boardUnavailable = false;
    const run = vi.fn(async (args: string[]) => {
        if (args[0] === "workboard" && args[1] === "list") {
          if (boardUnavailable) return { code: 1, stderr: "timed out after 10000ms", stdout: "" };
          return {
            ok: true,
            code: 0,
            stderr: "",
            stdout: JSON.stringify({
              cards: [
                {
                  id: "card-script",
                  status: scriptStatus,
                  agentId: "writer",
                  labels: workflowCardLabels(sampleManifest().workflows![0]!, "script", false),
                  metadata: { automation: { idempotencyKey: workflowCardKey("studio", "launch-reel", 1, "script") } },
                },
                {
                  id: "card-cut",
                  status: "blocked",
                  labels: workflowCardLabels(sampleManifest().workflows![0]!, "cut", true),
                  updatedAt: 7,
                  agentId: "director",
                  metadata: { archivedAt, automation: { idempotencyKey: workflowCardKey("studio", "launch-reel", 1, "cut") } },
                },
              ],
            }),
          };
        }
        return { ok: true, code: 0, stderr: "", stdout: JSON.stringify({ id: "card-1" }) };
    });
    const h = harness(sampleManifest(), {
      run,
      getLive: (manifest) => buildLiveData(manifest, {}, { run }),
    });
    const statusForStudio = () => h.call("clawsquads.squad.status", { squadId: "studio" });
    expect((await statusForStudio()).payload).toMatchObject({ squad: { pendingApprovals: [] } });
    scriptStatus = "done";
    archivedAt = 2;
    expect((await statusForStudio()).payload).toMatchObject({ squad: { pendingApprovals: [] } });
    archivedAt = undefined;
    const status = await h.call("clawsquads.squad.status", { squadId: "studio" });
    expect(status.ok).toBe(true);
    const binding = { run: 1, revision: workflowRevision(sampleManifest().workflows![0]!), updatedAt: 7 };
    expect((status.payload as { squad: { pendingApprovals: unknown[] } }).squad.pendingApprovals).toEqual([
      {
        ...binding,
        workflowId: "launch-reel",
        stepId: "cut",
        cardId: "card-cut",
        title: "Assemble cut",
        prompt: "Approve?",
        agentId: "director",
      },
    ]);

    const params = { squadId: "studio", workflowId: "launch-reel", stepId: "cut", ...binding };
    const bad = await h.call("clawsquads.workflow.approve", params);
    expect(bad).toMatchObject({ ok: false, error: { code: "INVALID_REQUEST" } });
    const stale = await h.call("clawsquads.workflow.approve", { ...params, cardId: "old-cut" });
    expect(stale).toMatchObject({ ok: false, error: { code: "INVALID_REQUEST", message: expect.stringContaining("out of date") } });
    expect(h.ledger.listWorkflowApprovals({ squad: "studio", workflow: "launch-reel", run: 1 })).toEqual([]);

    const approved = await h.call("clawsquads.workflow.approve", { ...params, cardId: "card-cut" });
    expect(approved.ok).toBe(true);
    expect(h.ledger.listWorkflowApprovals({ squad: "studio", workflow: "launch-reel", run: 1 })).toEqual([
      expect.objectContaining({ squad: "studio", workflow: "launch-reel", step: "cut", decision: "approved", via: "tab" }),
    ]);
    expect(h.expireLive).toHaveBeenCalledTimes(2);
    boardUnavailable = true;
    expect((await statusForStudio()).payload).toMatchObject({ squad: { pendingApprovals: [], approvalError: expect.stringMatching(/workboard/i) } });
  });

  it("requires confirmation before cancelling a held Workboard run with an open branch", async ({ onTestFinished }) => {
    const manifest = sampleManifest({ id: "cancel-studio", board: { adapter: "internal" } });
    manifest.workflows![0]!.steps.push({ id: "release", title: "Release", runner: "writer", needs: ["cut"] });
    const run = vi.fn(async (_args: string[]) => ({ code: 0, stderr: "", stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text: "script ready" }] } }) }));
    const board = createInternalBoardPort({ run });
    const h = harness(manifest, { run, getLive: (squad) => buildLiveData(squad, {}, { run, workboard: board }) });
    const start = { squadId: manifest.id, workflowId: "launch-reel", engine: "workboard" };
    expect(await h.call("clawsquads.workflow.start", start)).toMatchObject({ ok: true });
    await drainInternalBoardRuns(manifest.id);
    const status = () => h.call("clawsquads.squad.status", { squadId: manifest.id });
    const ready = (await status()).payload as { squad: { pendingApprovals: Array<{ cardId: string; updatedAt: number }> } };
    const [gate] = ready.squad.pendingApprovals;
    expect(gate).toMatchObject({ stepId: "cut", run: 1 });
    const decision = { ...start, ...gate, cancel: true };
    expect(await h.call("clawsquads.workflow.approve", { ...decision, updatedAt: gate!.updatedAt + 1 })).toMatchObject({ ok: false });
    const repos: string[] = [];
    onTestFinished(() => removeAll(repos));
    const repo = makeRepo(repos);
    const branch = "squad/director/cut";
    const added = await cliGitPort().addCard({ repo, folder: repo, branch, base: "main" });
    if (!added.ok) throw new Error(added.errors.join("; "));
    h.ledger.saveCardBranch({
      cardId: gate!.cardId, squad: manifest.id, project: "launch-reel", member: "director", title: "Cut",
      repo, branch, base: "main", worktree: added.value.worktree, state: "open", comments: [], files: [], createdAt: 1, updatedAt: 1,
    });
    expect(await h.call("clawsquads.workflow.approve", decision)).toMatchObject({
      ok: false, error: { code: "INVALID_REQUEST", details: { discardConfirmationRequired: true } },
    });
    expect(h.ledger.listCardBranches({ cardId: gate!.cardId })[0]?.state).toBe("open");
    expect(await h.call("clawsquads.workflow.approve", { ...decision, confirm: true })).toMatchObject({ ok: true, payload: { status: "cancelled" } });
    expect(h.ledger.listCardBranches({ cardId: gate!.cardId })[0]?.state).toBe("discarded");
    expect(await board.showCard(gate!.cardId)).toMatchObject({ ok: true, value: { metadata: { archivedAt: expect.any(Number) } } });
    expect(await status()).toMatchObject({ payload: { squad: { pendingApprovals: [] } } });
    expect(await h.call("clawsquads.workflow.approve", { ...decision, cancel: false })).toMatchObject({ ok: false });
    expect(await h.call("clawsquads.workflow.start", start)).toMatchObject({ ok: true, payload: { run: 2, started: ["script"] } });
    await drainInternalBoardRuns(manifest.id);
    expect(run.mock.calls.filter(([args]) => args[0] === "agent")).toHaveLength(2);
  });

  it("reads results and blockers from one live snapshot without loading individual cards", async () => {
    const manifest = sampleManifest();
    const cards = [
      { id: "closed", title: "Produce report", status: "done", updatedAt: 10, notes: "Private instructions",
        metadata: { automation: { summary: "Three exports ready" } } },
      { id: "blocked", title: "Archive", status: "blocked", updatedAt: 20,
        metadata: { notifications: [{ id: "event", kind: "failed", message: "Drive unavailable", createdAt: 15 }] } },
    ];
    const run = vi.fn(async (args: string[]) => ({ code: 0, stderr: "",
      stdout: args[0] === "workboard" && args[1] === "list" ? JSON.stringify({ cards }) : "[]" }));
    const live = await buildLiveData(manifest, {}, { run });
    const h = harness(manifest, { run, getLive: async () => live });
    const reads = run.mock.calls.length;
    const response = await h.call("clawsquads.squad.status", { squadId: "studio" });
    expect(response).toMatchObject({ payload: { squad: { live: {
      activeCards: [{ id: "blocked", result: "Drive unavailable", eventAt: 15 }],
      recent: [{ id: "closed", result: "Three exports ready" }],
    } } } });
    expect(JSON.stringify(response)).not.toContain("Private instructions");
    expect(run.mock.calls).toHaveLength(reads);
  });

  it("shows the three latest results even when newer work fills the board page", async () => {
    const manifest = sampleManifest();
    const cards = [
      ...Array.from({ length: 201 }, (_, i) => ({ id: `busy-${i}`, status: "running", updatedAt: 100 + i })),
      ...[2, 4, 1, 3].map((i) => ({
        id: `done-${i}`, title: "Export", status: "done", updatedAt: i, notes: "Private instructions",
        metadata: { automation: { summary: `Export ${i} ready` } },
      })),
      { id: "archived", status: "done", updatedAt: 5, metadata: { archivedAt: 6 } },
    ];
    const run = vi.fn(async (args: string[]) => ({ code: 0, stderr: "",
      stdout: args[0] === "workboard" && args[1] === "list" ? JSON.stringify({ cards }) : "[]" }));
    const live = await buildLiveData(manifest, {}, { run });
    expect(live.cards.ok && live.cards.data.list.some((card) => card.status === "done")).toBe(false);
    const h = harness(manifest, { run, getLive: async () => live });
    const reads = run.mock.calls.length;
    const response = await h.call("clawsquads.squad.status", { squadId: "studio" });
    expect(response).toMatchObject({ payload: { squad: { live: {
      cardsDone: 4,
      recent: [4, 3, 2].map((i) => ({ id: `done-${i}`, result: `Export ${i} ready` })),
    } } } });
    expect(JSON.stringify(response)).not.toContain("Private instructions");
    expect(run.mock.calls).toHaveLength(reads);
  });

  it("counts the full board and includes older urgent cards in the native preview", async () => {
    const manifest = sampleManifest();
    const cards = [
      { id: "old-running", title: "Long-running task", status: "running", updatedAt: 1 },
      { id: "old-blocked", title: "Held task", status: "blocked", updatedAt: 2 },
      { id: "archived", title: "Archived task", status: "running", updatedAt: 3, metadata: { archivedAt: 4 } },
      ...Array.from({ length: 201 }, (_, index) => ({
        id: `done-${index}`, title: "Completed task", status: "done", updatedAt: index + 10,
      })),
    ];
    const run = vi.fn(async (args: string[]) => ({
      code: 0,
      stderr: "",
      stdout: args[0] === "workboard" && args[1] === "list" ? JSON.stringify({ cards }) : "[]",
    }));
    const live = await buildLiveData(manifest, {}, { run });
    expect(live.cards.ok && live.cards.data.list).toHaveLength(200);
    const h = harness(manifest, { run, getLive: async () => live });
    expect(await h.call("clawsquads.squad.status", { squadId: "studio" })).toMatchObject({
      ok: true,
      payload: { squad: { live: {
        cardsRunning: 1, cardsBlocked: 1, cardsDone: 201,
        activeCards: [expect.objectContaining({ id: "old-running" }), expect.objectContaining({ id: "old-blocked" })],
      } } },
    });
  });

  it("reports accurate running, queued, review, blocked, and done counts with member and ephemeral metadata", async () => {
    const manifest = sampleManifest({
      coordinator: { id: "director", role: "creative director", model: "google/gemini-4-neon", identity: { name: "Director", emoji: "🎬" } },
      specialists: [{ id: "writer", role: "writer", domain: "copy", model: "anthropic/claude-sonnet-5-5", identity: { name: "Writer", emoji: "✍️" } }],
      ephemerals: [{ id: "mix-check", purpose: "Check audio sync", owner: "director", domain: "audio", model: "google/gemini-4-hydrogen", tools: { allow: ["read", "exec"] } }],
    });
    const run = vi.fn(async (args: string[]) => {
      if (args[0] === "workboard" && args[1] === "list") {
        return { ok: true, code: 0, stderr: "", stdout: JSON.stringify({ cards: [
          { id: "c-run", title: "Mix chorus", status: "running", agentId: "writer", updatedAt: 10 },
          { id: "c-todo", title: "Plan cover", status: "todo", agentId: "director", updatedAt: 20 },
          { id: "c-ready", title: "Export stems", status: "ready", agentId: "writer", updatedAt: 30 },
          { id: "c-rev", title: "Check master", status: "review", agentId: "director", updatedAt: 40 },
          { id: "c-appr", title: "Approve cut", status: "blocked", labels: workflowCardLabels(manifest.workflows![0]!, "cut", true), agentId: "director", updatedAt: 50, metadata: { automation: { idempotencyKey: workflowCardKey("studio", "launch-reel", 1, "cut") } } },
          { id: "c-appr-wait", title: "Wait for parent", status: "todo", labels: ["clawsquads:awaiting-approval"], agentId: "director", updatedAt: 55 },
          { id: "c-appr-stale", title: "Stale approval hold", status: "blocked", labels: ["clawsquads:awaiting-approval"], agentId: "director", updatedAt: 58 },
          { id: "c-blk", title: "Fix stem", status: "blocked", agentId: "writer", updatedAt: 60 },
          { id: "c-done", title: "Lock brief", status: "done", agentId: "director", updatedAt: 70, labels: workflowCardLabels(manifest.workflows![0]!, "script", false), metadata: { automation: { idempotencyKey: workflowCardKey("studio", "launch-reel", 1, "script") } } },
        ] }) };
      }
      return { ok: true, code: 0, stderr: "", stdout: "[]" };
    });
    const h = harness(manifest, {
      run,
      getLive: (squad) => buildLiveData(squad, {}, { run }),
    });
    const res = await h.call("clawsquads.squad.status", { squadId: "studio" });
    expect(res.ok).toBe(true);
    const squad = (res.payload as {
      squad: {
        live: {
          cardsRunning: number;
          cardsQueued: number;
          cardsReview: number;
          cardsBlocked: number;
          cardsDone: number;
          activeCards: Array<{ id: string; status: string; awaitingApproval?: boolean }>;
        };
        members: Array<{ id: string; model: string | null; laneCount: number }>;
        ephemerals: Array<{ id: string; owner: string | null; domain: string | null; model: string | null; toolCount: number }>;
      };
    }).squad;
    expect(squad.live.cardsRunning).toBe(1);
    expect(squad.live.cardsQueued).toBe(3);
    expect(squad.live.cardsReview).toBe(2);
    expect(squad.live.cardsBlocked).toBe(2);
    expect(squad.live.cardsDone).toBe(1);
    expect(squad.live.activeCards.map((c) => c.id)).toEqual(["c-run", "c-appr", "c-blk", "c-appr-stale", "c-rev", "c-ready"]);
    expect(squad.live.activeCards.find((c) => c.id === "c-appr")?.awaitingApproval).toBe(true);
    expect(squad.live.activeCards.find((c) => c.id === "c-appr-stale")?.awaitingApproval).toBeUndefined();
    expect(squad.members).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "director", model: "google/gemini-4-neon", laneCount: 1 }),
      expect.objectContaining({ id: "writer", model: "anthropic/claude-sonnet-5-5", laneCount: 0 }),
    ]));
    expect(squad.ephemerals).toEqual([
      expect.objectContaining({ id: "mix-check", owner: "director", domain: "audio", model: "google/gemini-4-hydrogen", toolCount: 2 }),
    ]);
  });
});
