import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import type { OpenClawPluginToolContext } from "../../api.js";
import { workboardSessionBoardLookup } from "../../src/host/host-port.js";
import type { GatewayRpcCaller } from "../../src/runners/gateway-rpc.js";
import { buildLiveData } from "../../src/control-ui/data/live-data.js";
import { layoutSquadGraph } from "../../src/control-ui/graph/graph-layout.js";
import { registerLedgerHooks } from "../../src/ledger/hooks.js";
import { createLedgerSampler } from "../../src/ledger/sampler.js";
import { openLedger, type Ledger } from "../../src/ledger/store.js";
import {
  listFirstClassMembers,
  listRosterMembers,
  parseSquadManifest,
  type SquadManifest,
} from "../../src/manifest/squad-manifest.js";
import { createSquadMemoryCorpusSupplement } from "../../src/memory/corpus-supplement.js";
import { createSquadMemoryStoreResolver, registerSquadMemoryTools } from "../../src/memory/memory-tools.js";
import { disbandSquad, sharedConsumersOf } from "../../src/squad/lifecycle/squad-disband.js";
import { buildSquadPlan } from "../../src/squad/lifecycle/squad-plan.js";
import { checkProvisioning, commitProvisioning, resolveProvisioning } from "../../src/squad/lifecycle/squad-provisioning.js";
import { readBudgetUsage } from "../../src/ledger/member-budget.js";
import { registerEphemeralSpawnHook } from "../../src/profiles/ephemeral/ephemeral-spawn-hook.js";
import { verifyBoardDispatch } from "../../src/squad/routing/model-routing.js";
import { runSquadDoctor } from "../../src/squad/health/squad-doctor.js";
import { buildMemberConfigPatch, removeMemberConfigPatch, type HostConfigDraft } from "../../src/squad/squad-config-patch.js";
import { registerSquadContextHook, squadContextFor } from "../../src/squad/squad-context-hook.js";
import { loadTab } from "../helpers/tab-script.js";
import {
  doctorContextFrom,
  isAuthorizedConsumer,
  resolveSessionSquadId,
  routerFor,
  sessionSquadId,
} from "../../src/squad/squad-registry.js";
import { buildSquadRoster, formatSquadRoster } from "../../src/squad/squad-roster.js";
import { squadIdsForMember } from "../../src/workboard/advance-hook.js";
import { registerHandoff } from "../../src/workboard/handoff.js";
import { registerSquadWorkboardTools } from "../../src/workboard/tools.js";
import { registerWorkflowAssignGate } from "../../src/workflow/assign-gate.js";
import { directStepSessionKey } from "../../src/workflow/direct/direct-runner.js";
import { createInternalBoardPort } from "../../src/workboard/adapters/index.js";
import { baseSquads, mustParse } from "../helpers/multi-team-squads.js";
import { createMultiTeamHarness, fakeToolApi } from "../helpers/multi-team-harness.js";

const { makeTempDir, writeRegistry } = createMultiTeamHarness();

describe("Option B multi-team shared specialists", () => {
  it("parses sharedWith and sharedMembers without defaulting absent sharedMembers, and separates owned vs roster lists", () => {
    const { home, alpha } = baseSquads();
    expect("sharedMembers" in home).toBe(false);
    expect(listFirstClassMembers(alpha).map((m) => m.id)).toEqual(["alpha-lead", "alpha-dev"]);
    expect(listRosterMembers(alpha).map((m) => [m.id, Boolean(m.shared), m.homeSquad])).toEqual([
      ["alpha-lead", false, undefined],
      ["alpha-dev", false, undefined],
      ["scout", true, "shared-services"],
    ]);

    expect(parseSquadManifest({
      ...alpha,
      sharedMembers: [{ id: "alpha-dev", homeSquad: "shared-services" }],
    }).ok).toBe(false);
    expect(parseSquadManifest({
      ...alpha,
      sharedMembers: [{ id: "scout", homeSquad: "alpha-team" }],
    }).ok).toBe(false);
    expect(parseSquadManifest({
      ...home,
      specialists: [{ id: "scout", sharedWith: ["BAD UPPER"] }],
    }).ok).toBe(false);
  });

  it("keeps ownership strict in registry while exposing servingSquads, authorization, and sessionSquadId", async () => {
    const { home, alpha, beta } = baseSquads();
    const registry = await writeRegistry([home, alpha, beta]);

    expect(registry.byMember("scout")?.id).toBe("shared-services");
    expect(registry.servingSquads("scout")).toEqual(["shared-services", "alpha-team"]);
    expect(isAuthorizedConsumer(registry, "scout", "shared-services")).toBe(true);
    expect(isAuthorizedConsumer(registry, "scout", "alpha-team")).toBe(true);
    expect(isAuthorizedConsumer(registry, "scout", "beta-team")).toBe(false);

    const known = ["shared-services", "alpha-team", "beta-team"];
    expect(sessionSquadId("agent:scout:clawsquads:alpha-team:card:c1")).toBe("alpha-team");
    expect(sessionSquadId("agent:scout:subagent:workboard-alpha-team-card-42", known)).toBe("alpha-team");
    expect(sessionSquadId("agent:scout:subagent:opaque", known, { squadId: "beta-team" })).toBe("beta-team");
    expect(resolveSessionSquadId("agent:scout:subagent:workboard-alpha-team-xyz99", (id) => registry.get(id)?.manifest)).toBe("alpha-team");
    const retired = "agent:scout:subagent:workboard-alpha-team-retired-12345678-1234-4234-8234-123456789abc";
    expect(resolveSessionSquadId(retired, (id) => registry.get(id)?.manifest)).toBeUndefined();
    expect(resolveSessionSquadId(retired, undefined, known)).toBeUndefined();
  });

  it("uses the native card board when a consumer's normalized session key matches its home", async () => {
    const original = baseSquads();
    const consumerId = "shared--services";
    const home = { ...original.home, specialists: original.home.specialists.map((member) =>
      member.id === "scout" ? { ...member, sharedWith: [consumerId] } : member) };
    const consumer = { ...original.alpha, id: consumerId };
    const registry = await writeRegistry([home, consumer]);
    const router = routerFor(registry);
    const cardId = "12345678-1234-4234-8234-123456789abc";
    const sessionKey = `agent:scout:subagent:workboard-shared-services-${cardId}`;
    const sessionCard = { id: cardId, sessionKey, metadata: { automation: { boardId: consumerId } } };
    const call = vi.fn(async () => ({ cards: [sessionCard] }));
    const workboardSessionBoard = workboardSessionBoardLookup(call as unknown as GatewayRpcCaller);
    const { api, tools, emit } = fakeToolApi(() => ({ agentId: "scout", sessionKey }));
    const storeFor = createSquadMemoryStoreResolver({ memoryDir: await makeTempDir("clawsquads-native-memory-") });
    const homeStore = storeFor(home);
    const consumerStore = storeFor(consumer);
    try {
      await homeStore.remember({ text: "private native token42", scope: { domain: "research", member: "scout" } });
      const shared = await consumerStore.remember({ text: "consumer native token42", scope: {} });
      const lookups = { squadForId: (id: string) => registry.get(id)?.manifest ?? null, squadIds: router.squadIds, workboardSessionBoard };
      registerSquadMemoryTools(api, { router, storeFor, workboardSessionBoard });
      registerSquadContextHook(api, {
        ...lookups, squadForId: (id) => registry.get(id)?.manifest ?? undefined,
        squadForMember: (id) => registry.byMember(id)?.manifest ?? undefined, readHostConfig: () => ({}),
      });
      const supplement = createSquadMemoryCorpusSupplement({
        ...lookups, squadForMember: (id) => registry.byMember(id)?.manifest ?? null, storeFor,
      });
      const recall = () => tools.get("squad_memory_recall")!.execute("recall", { query: "token42" });
      const prompt = () => emit("before_prompt_build", {}, { agentId: "scout", sessionKey });
      expect((await recall()).details.hits).toMatchObject([{ id: shared.id }]);
      expect(await prompt()).toMatchObject({ appendSystemContext: expect.stringContaining("consumer squad `shared--services`") });
      expect(call).toHaveBeenCalledWith("workboard.cards.list", { sessionKey }, expect.anything());

      await fs.unlink(registry.get(consumer.id)!.path);
      registry.invalidate();
      expect((await recall()).details).toMatchObject({ ok: false, hits: [] });
      expect(await prompt()).toBeUndefined();
      expect(await supplement.search({ query: "token42", agentId: "scout", agentSessionKey: sessionKey })).toEqual([]);

      call.mockResolvedValue({ cards: [] });
      expect((await recall()).details).toMatchObject({ ok: false, hits: [] });
      call.mockResolvedValue({ cards: [{ ...sessionCard, id: "wrong-card", metadata: { automation: { boardId: home.id } } }] });
      expect((await recall()).details).toMatchObject({ ok: false, hits: [] });
      call.mockResolvedValue({ cards: [{ ...sessionCard, metadata: { automation: { boardId: home.id } } }] });
      expect((await recall()).details.hits).toMatchObject([{ text: "private native token42" }]);
    } finally {
      homeStore.close();
      consumerStore.close();
    }
  });

  it("reports shared-ref-missing, shared-ref-unauthorized, and shared-ref-collision in doctor", async () => {
    const { home, alpha, beta } = baseSquads();
    const registry = await writeRegistry([home, alpha, beta]);

    const alphaDoctor = runSquadDoctor(alpha, doctorContextFrom(registry, alpha.id));
    expect(alphaDoctor.findings.filter((f) => f.code.startsWith("shared-ref-"))).toEqual([]);

    const betaDoctor = runSquadDoctor(beta, doctorContextFrom(registry, beta.id));
    expect(betaDoctor.findings.map((f) => f.code)).toContain("shared-ref-unauthorized");

    const missingRef: SquadManifest = {
      ...alpha,
      id: "gamma-team",
      sharedMembers: [{ id: "ghost", homeSquad: "shared-services" }],
    };
    const missingDoctor = runSquadDoctor(missingRef, doctorContextFrom(registry, missingRef.id));
    expect(missingDoctor.findings.map((f) => f.code)).toContain("shared-ref-missing");

    const colliding: SquadManifest = {
      ...alpha,
      sharedMembers: [{ id: "alpha-dev", homeSquad: "shared-services" }],
    };
    const collidingDoctor = runSquadDoctor(colliding, doctorContextFrom(registry, colliding.id));
    expect(collidingDoctor.findings.map((f) => f.code)).toContain("shared-ref-collision");
  });

  it("allows authorized cross-squad squad_assign, rejects unauthorized, resolves card/board via sessionKey, and extends advance-hook", async () => {
    const { home, alpha, beta } = baseSquads();
    const registry = await writeRegistry([home, alpha, beta]);
    const stateDir = await makeTempDir("clawsquads-multi-board-");
    const port = createInternalBoardPort({ stateDir });

    let currentCtx: Partial<OpenClawPluginToolContext> = { agentId: "alpha-lead" };
    const { api, tools } = fakeToolApi(() => currentCtx);
    registerSquadWorkboardTools(api, {
      squadForMember: (id) => registry.byMember(id)?.manifest ?? null,
      squadForId: (id) => registry.get(id)?.manifest ?? null,
      isAuthorizedConsumer: (target, consumer) => isAuthorizedConsumer(registry, target, consumer),
      squadIds: () => routerFor(registry).squadIds(),
      readHostConfig: () => ({}),
      workboard: port,
      boardStateDir: stateDir,
    });

    const assigned = await tools.get("squad_assign")!.execute("c1", {
      member: "scout",
      task: "Research market trends for alpha",
    });
    const card = assigned.details.card as { cardId: string; boardId: string; agentId: string };
    expect(card.boardId).toBe("alpha-team");
    expect(card.agentId).toBe("scout");

    currentCtx = { agentId: "scout", sessionKey: `agent:scout:clawsquads:alpha-team:card:${card.cardId}` };
    const status = await tools.get("squad_card_status")!.execute("c2", { cardId: card.cardId });
    expect((status.details.card as { boardId: string }).boardId).toBe("alpha-team");
    const board = await tools.get("squad_board")!.execute("c3", {});
    expect(board.details.squad).toBe("alpha-team");

    currentCtx = { agentId: "beta-lead" };
    await expect(
      tools.get("squad_assign")!.execute("c4", { member: "scout", task: "Unauthorized research" }),
    ).rejects.toThrow(/does not authorize/i);

    currentCtx = { agentId: "alpha-lead" };
    await expect(
      tools.get("squad_assign")!.execute("c5", { member: "private-ops", task: "Unreferenced member" }),
    ).rejects.toThrow(/Assign work to members of your own squad/i);

    expect(squadIdsForMember([home, alpha, beta], "scout")).toEqual(["shared-services", "alpha-team"]);
  });

  it("assign-gate resolves budget from caller squad, not shared target home squad", async () => {
    const { home, alpha } = baseSquads();
    const limitedAlpha: SquadManifest = { ...alpha, budget: { tokens: 100, period: "day" } };
    const ledgerDir = await makeTempDir("clawsquads-multi-gate-");
    const ledger = openLedger(path.join(ledgerDir, "ledger.sqlite"));
    const now = Date.now();
    ledger.recordAgentRun({
      runId: "burn-alpha",
      member: "alpha-dev",
      squadId: "alpha-team",
      startedAt: now - 1000,
      endedAt: now,
      success: true,
      inputTokens: 150,
      outputTokens: 0,
      tokens: 150,
      calls: 1,
    });
    const byMember = new Map([["alpha-lead", limitedAlpha], ["scout", home]]);
    const { api, emit } = fakeToolApi(() => ({}));
    registerWorkflowAssignGate(api, {
      squadForMember: (id) => byMember.get(id),
      run: async () => ({ code: 0, stdout: "{}", stderr: "" }),
      ledger,
      now: () => now,
    });
    const decision = await emit(
      "before_tool_call",
      { toolName: "squad_assign", params: { member: "scout" } },
      { agentId: "alpha-lead" },
    );
    expect(decision).toMatchObject({ block: true });
    expect(String((decision as { blockReason: string }).blockReason)).toContain("alpha-team");
    ledger.close();
  });

  it.each([
    "agent:scout:clawsquads:alpha-team:card:c99",
    directStepSessionKey("alpha-team", "ship", 1, "review"),
    `agent:scout:${directStepSessionKey("alpha-team", "ship", "lobster-1", "review")}`,
  ])("isolates service context and consumer memory to consumer squad-shared scope for %s", async (agentSessionKey) => {
    const { home, alpha, beta } = baseSquads();
    const registry = await writeRegistry([home, alpha, beta]);
    const memoryDir = await makeTempDir("clawsquads-multi-mem-");
    const storeFor = createSquadMemoryStoreResolver({ memoryDir });

    const homeStore = storeFor(home);
    const alphaStore = storeFor(alpha);
    const homeSecret = await homeStore.remember({ text: "home-private-secret token42", scope: { domain: "research", member: "scout" } });
    const alphaShared = await alphaStore.remember({ text: "alpha-shared-guideline token42", scope: {} });
    const alphaPrivate = await alphaStore.remember({ text: "alpha-private-lead token42", scope: { member: "alpha-lead" } });
    const alphaDomain = await alphaStore.remember({ text: "alpha-domain-delivery token42", scope: { domain: "delivery" } });

    const ctxText = squadContextFor(
      {
        squadForMember: (id) => registry.byMember(id)?.manifest ?? undefined,
        squadForId: (id) => registry.get(id)?.manifest ?? undefined,
        squadIds: () => routerFor(registry).squadIds(),
        readHostConfig: () => ({}),
      },
      "scout",
      false,
      agentSessionKey,
    );
    expect(ctxText).toContain("Squad service-card context");
    expect(ctxText).toContain("home squad `shared-services`");
    expect(ctxText).toContain("consumer squad `alpha-team`");
    expect(ctxText).not.toContain("Before squad work, read");

    let currentCtx: Partial<OpenClawPluginToolContext> = {
      agentId: "scout",
      sessionKey: agentSessionKey,
    };
    const { api, tools } = fakeToolApi(() => currentCtx);
    registerSquadMemoryTools(api, { router: routerFor(registry), storeFor });

    const recall = await tools.get("squad_memory_recall")!.execute("m1", { query: "token42" });
    const hits = recall.details.hits as Array<{ id: string; text: string }>;
    expect(hits.map((h) => h.id)).toEqual([alphaShared.id]);

    const writePriv = await tools.get("squad_memory_store")!.execute("m2", { text: "bad private write" });
    expect(writePriv.details.ok).toBe(false);
    const writeDomain = await tools.get("squad_memory_store")!.execute("m3", { text: "bad domain write", domainShared: true });
    expect(writeDomain.details.ok).toBe(false);
    const writeShared = await tools.get("squad_memory_store")!.execute("m4", { text: "good shared note token42", shared: true });
    expect(writeShared.details.ok).toBe(true);

    const forgetPriv = await tools.get("squad_memory_forget")!.execute("m5", { id: alphaPrivate.id });
    expect(forgetPriv.details).toMatchObject({ ok: false, code: "scope-denied" });
    const forgetDomain = await tools.get("squad_memory_forget")!.execute("m6", { id: alphaDomain.id });
    expect(forgetDomain.details).toMatchObject({ ok: false, code: "scope-denied" });
    const forgetShared = await tools.get("squad_memory_forget")!.execute("m7", { id: alphaShared.id });
    expect(forgetShared.details).toMatchObject({ ok: true, removed: true });

    currentCtx = { agentId: "scout", sessionKey: "agent:scout:clawsquads:beta-team:card:c1" };
    const unauth = await tools.get("squad_memory_recall")!.execute("m8", { query: "token42" });
    expect(unauth.details.ok).toBe(false);
    currentCtx = { agentId: "scout", sessionKey: agentSessionKey.replace("alpha-team", "removed") };
    const removed = await tools.get("squad_memory_recall")!.execute("m9", { query: "token42" });
    expect(removed.details).toMatchObject({ ok: false, hits: [] });

    const supplement = createSquadMemoryCorpusSupplement({
      squadForMember: (id) => registry.byMember(id)?.manifest ?? null,
      squadForId: (id) => registry.get(id)?.manifest ?? null,
      squadIds: () => routerFor(registry).squadIds(),
      isAuthorizedConsumer: (target, consumer) => isAuthorizedConsumer(registry, target, consumer),
      storeFor,
    });
    const suppHits = await supplement.search({
      query: "token42",
      agentId: "scout",
      agentSessionKey,
    });
    expect(suppHits.map((h) => h.snippet).join(" ")).toContain("good shared note");
    expect(suppHits.map((h) => h.snippet).join(" ")).not.toContain(homeSecret.text);
    expect(suppHits.map((h) => h.snippet).join(" ")).not.toContain("alpha-private-lead");
    expect(
      await supplement.get({ lookup: alphaPrivate.id, agentId: "scout", agentSessionKey }),
    ).toBeNull();
    expect(await supplement.get({ lookup: homeSecret.id, agentId: "scout", agentSessionKey })).toBeNull();
    expect(await supplement.search({ query: "token42", agentId: "scout", agentSessionKey: "agent:scout:subagent:workboard-removed-c1" })).toEqual([]);

    homeStore.close();
    alphaStore.close();
  });

  it("wires consumer allowAgents without touching shared config on consumer disband, and guards home disband", async () => {
    const { home, alpha } = baseSquads();
    const plan = buildSquadPlan(alpha);
    const patch = buildMemberConfigPatch(plan.actions, { sharedMemberIds: ["scout"] });
    expect(patch.agents.entries["alpha-lead"]?.subagents?.allowAgents).toContain("scout");
    expect(patch.agents.entries["alpha-lead"]?.subagents?.delegationMode).toBe("prefer");

    const draft: HostConfigDraft = {
      agents: {
        entries: {
          scout: { tools: { alsoAllow: ["home-tool"] }, subagents: { allowAgents: [] } },
        },
      },
    };
    patch.agents.entries["alpha-lead"] && (draft.agents!.entries!["alpha-lead"] = { subagents: { ...patch.agents.entries["alpha-lead"].subagents } });
    removeMemberConfigPatch(draft, ["alpha-lead", "alpha-dev"], alpha.sharedDir);
    expect(draft.agents?.entries?.["alpha-lead"]?.subagents).toBeUndefined();
    expect(draft.agents?.entries?.scout).toEqual({ tools: { alsoAllow: ["home-tool"] }, subagents: { allowAgents: [] } });

    expect(sharedConsumersOf(home, [alpha])).toEqual([{ memberId: "scout", consumerSquadId: "alpha-team" }]);
    const squadDir = await makeTempDir("clawsquads-multi-disband-");
    await expect(
      disbandSquad({ run: async () => ({ code: 0, stdout: "[]", stderr: "" }), otherManifests: [alpha] }, home, squadDir),
    ).rejects.toThrow(/alpha-team.*scout/);

    const overridden = await disbandSquad(
      {
        run: async () => ({ code: 0, stdout: '{"jobs":[]}', stderr: "" }),
        otherManifests: [alpha],
        allowSharedConsumers: true,
        listAgents: async () => [],
      },
      home,
      squadDir,
    );
    expect(overridden.warnings?.length).toBe(1);
  });

  it("checks current shared authorization before provisioning and on each explicit native launch", async () => {
    const { home, alpha, beta } = baseSquads();
    const registry = await writeRegistry([home, alpha, beta]);
    const config = { agents: { defaults: { sandbox: { backend: "docker" } } } };
    const check = (squad: SquadManifest) => checkProvisioning(resolveProvisioning(squad, buildSquadPlan(squad), config),
      async () => ({ code: 0, stdout: "", stderr: "" }), registry);
    await expect(check(alpha)).resolves.toBeUndefined();
    await expect(check(beta)).rejects.toThrow(/scout.*sharedWith/);

    const { api, emit } = fakeToolApi(() => ({}));
    registerEphemeralSpawnHook(api, { router: routerFor(registry), squadsForProfile: () => [],
      listManifests: () => registry.list().flatMap((entry) => entry.manifest ? [entry.manifest] : []) });
    const launch = (toolName: string, agentId = "alpha-lead") =>
      emit("before_tool_call", { toolName, params: { agentId: "scout" } }, { agentId });
    expect(launch("sessions_spawn")).toBeUndefined();
    expect(launch("sessions_create", "beta-lead")).toMatchObject({ block: true });
    const revoked = { ...home, specialists: home.specialists.map((member) => member.id === "scout" ? { ...member, sharedWith: [] } : member) };
    await fs.writeFile(registry.get(home.id)!.path, JSON.stringify(revoked));
    expect(launch("sessions_spawn")).toMatchObject({ block: true });
    expect(launch("sessions_create")).toMatchObject({ block: true });
    await expect(check(alpha)).rejects.toThrow(/scout.*sharedWith/);
  });

  it("retains a shared agent's primary across both squad writes and checks local-only conflicts under the lock", async () => {
    const { home, alpha } = baseSquads();
    const model = { primary: "provider/current", fallbacks: ["provider/backup"] };
    const config = { agents: { defaults: { sandbox: { backend: "docker" } }, entries: { scout: { model: structuredClone(model) } } } };
    home.specialists[0]!.model = "provider/stale";
    const registry = await writeRegistry([home, alpha]);
    const plan = (squad: SquadManifest) => resolveProvisioning(squad, buildSquadPlan(squad), structuredClone(config));
    const commit = (policy: ReturnType<typeof plan>) => commitProvisioning(policy, async ({ mutate }) => {
      await mutate(config);
      return { persistedSourceConfig: config } as never;
    }, false, registry);
    const run = async () => ({ code: 0, stdout: JSON.stringify({ models: [{ key: model.primary, available: true }] }), stderr: "" });
    for (const squad of [home, alpha]) {
      const policy = plan(squad);
      await checkProvisioning(policy, run, registry);
      await commit(policy);
      expect(config.agents.entries.scout.model).toEqual(model);
    }
    home.modelRouting = "local-only";
    await expect(checkProvisioning(plan(home), run, registry)).rejects.toThrow(/scout.*local-only/);
    await expect(commit(plan(home))).rejects.toThrow(/scout.*local-only/);
    expect(config.agents.entries.scout.model).toEqual(model);
  });

  it.each(["home", "consumer"])("enforces the %s squad's local-only policy on shared native sessions", async (side) => {
    const { home, alpha, beta } = baseSquads();
    const key = "llama-cpp/local";
    const strict = side === "home" ? home : alpha;
    strict.modelRouting = "local-only";
    for (const member of [strict.coordinator, ...strict.specialists]) member.model = key;
    const registry = await writeRegistry([home, alpha, beta]);
    const model = { primary: key, fallbacks: [] };
    const scout = { model, utilityModel: model, subagents: { model }, modelPolicy: { allow: [key] } };
    const { api, emit } = fakeToolApi(() => ({}));
    registerEphemeralSpawnHook(api, {
      router: routerFor(registry), squadsForProfile: () => [], listManifests: () => [home, alpha, beta],
      readHostConfig: () => ({ agents: { entries: { scout } } }),
      run: async () => ({ code: 0, stdout: JSON.stringify({ models: [{ key, available: true, local: true }] }), stderr: "" }),
    });
    for (const toolName of ["sessions_spawn", "sessions_create"]) {
      const launch = (agentId: string, extra = {}) =>
        emit("before_tool_call", { toolName, params: { agentId: "scout", ...extra } }, { agentId });
      expect(await launch("alpha-lead", { model: "cloud/remote" })).toMatchObject({ block: true });
      expect(await launch("alpha-lead")).toEqual({ params: { agentId: "scout" } });
      expect(await launch("beta-lead")).toMatchObject({ block: true });
      scout.modelPolicy.allow.push("cloud/remote");
      expect(await launch("alpha-lead")).toMatchObject({ block: true });
      scout.modelPolicy.allow.pop();
    }
  });

  it("verifies an authorized shared assignee's local route for assignment and board dispatch", async () => {
    const { home, alpha } = baseSquads();
    const key = "llama-cpp/local";
    const strict = mustParse({
      ...alpha, modelRouting: "local-only", board: { adapter: "internal" },
      coordinator: { ...alpha.coordinator, model: key },
      specialists: alpha.specialists.map((member) => ({ ...member, model: key })),
    });
    const registry = await writeRegistry([home, strict]);
    const model = { primary: key, fallbacks: [] };
    const policy = { model, utilityModel: model, subagents: { model }, modelPolicy: { allow: [key] } };
    const config = { agents: { entries: { scout: { ...policy }, "alpha-lead": policy, "alpha-dev": policy } } };
    const run = async () => ({ code: 0, stdout: JSON.stringify({ models: [{ key, available: true, local: true }] }), stderr: "" });
    const squadForMember = (id: string) => registry.byMember(id)?.manifest ?? null;
    const port = createInternalBoardPort({ stateDir: await makeTempDir("clawsquads-local-shared-") });
    const { api, tools } = fakeToolApi(() => ({ agentId: "alpha-lead" }));
    registerSquadWorkboardTools(api, {
      squadForMember, squadForId: (id) => registry.get(id)?.manifest ?? null,
      squadIds: () => routerFor(registry).squadIds(), readHostConfig: () => config,
      run, workboard: port,
    });
    const assigned = await tools.get("squad_assign")!.execute("local", { member: "scout", task: "Compare two items" });
    const card = assigned.details.card as { cardId: string };
    await port.updateCard({ id: card.cardId, patch: { status: "ready" } });
    await expect(verifyBoardDispatch(strict, port, run, config, undefined, squadForMember)).resolves.toBeUndefined();
    await expect(verifyBoardDispatch(strict, port, run, config, undefined, () => null)).rejects.toThrow(/requires a squad member/);
    config.agents.entries.scout.modelPolicy = { allow: [key, "cloud/remote"] };
    await expect(verifyBoardDispatch(strict, port, run, config, undefined, squadForMember)).rejects.toThrow(/scout.*do not guarantee local-only/);
  });

  it.each(["card", "workflow"])("allows shared specialist squad_handoff on an authorized consumer %s", async (kind) => {
    const { home, alpha } = baseSquads();
    const alphaWf = mustParse({
      ...alpha,
      sandbox: { enabled: true, backend: "openshell" },
      workflows: [
        {
          id: "research-flow",
          steps: [
            { id: "brief", title: "Brief", runner: "alpha-lead", outputs: ["brief.md"] },
            { id: "research", title: "Research", runner: "scout", needs: ["brief"], inputs: ["brief.md"], outputs: ["findings.md"] },
          ],
        },
      ],
    });
    const registry = await writeRegistry([home, alphaWf]);
    const stateDir = await makeTempDir("clawsquads-multi-handoff-");
    const port = createInternalBoardPort({ stateDir });

    const briefCreated = await port.createCard({
      title: "Brief",
      agentId: "alpha-lead",
      boardId: alphaWf.id,
      priority: "normal",
      idempotencyKey: `wf:${alphaWf.id}:research-flow:r1:brief`,
    });
    if (!briefCreated.ok) throw new Error(briefCreated.errors.join("; "));
    const briefCardId = briefCreated.value.cardId;
    const briefAtt = await port.putAttachment!({
      cardId: briefCardId,
      fileName: "brief.md",
      contentBase64: Buffer.from("target topic: multi-team", "utf8").toString("base64"),
    });
    if (!briefAtt.ok) throw new Error(briefAtt.errors.join("; "));
    await port.updateCard({ id: briefCardId, patch: { status: "done" } });

    const resCreated = await port.createCard({
      title: "Research",
      agentId: "scout",
      boardId: alphaWf.id,
      priority: "normal",
      parents: [briefCardId],
      idempotencyKey: `wf:${alphaWf.id}:research-flow:r1:research`,
      handoffInputs: ["brief.md"],
      handoffOutputs: { text: ["findings.md"], references: [] },
    });
    if (!resCreated.ok) throw new Error(resCreated.errors.join("; "));
    const resCardId = resCreated.value.cardId;
    const resSessionKey = kind === "card" ? `agent:scout:clawsquads:${alphaWf.id}:card:${resCardId}`
      : `agent:scout:${directStepSessionKey(alphaWf.id, "research-flow", 1, "research")}`;
    const shown = await port.showCard(resCardId);
    if (!shown.ok) throw new Error(shown.errors.join("; "));
    await port.updateCard({
      id: resCardId,
      patch: {
        status: "running",
        metadata: {
          ...((shown.value.metadata as Record<string, unknown>) ?? {}),
          execution: { sessionKey: resSessionKey, runId: "run-1" },
          attempts: [{ startedAt: Date.now() - 1000 }],
          workflowRevision: undefined,
        },
      },
    });
    const { workflowRevision, workflowCardKey, workflowCardLabels } = await import("../../src/workflow/workflow-run.js");
    const rev = workflowRevision(alphaWf.workflows![0]!);
    const briefLabels = workflowCardLabels(alphaWf.workflows![0]!, "brief", false);
    const resLabels = workflowCardLabels(alphaWf.workflows![0]!, "research", false);
    const briefKey = workflowCardKey(alphaWf.id, "research-flow", 1, "brief");
    const resKey = workflowCardKey(alphaWf.id, "research-flow", 1, "research");
    const refreshed = await port.showCard(briefCardId);
    if (!refreshed.ok) throw new Error(refreshed.errors.join("; "));
    await port.updateCard({
      id: briefCardId,
      patch: {
        labels: briefLabels,
        metadata: {
          ...((refreshed.value.metadata as Record<string, unknown>) ?? {}),
          automation: {
            ...(((refreshed.value.metadata as { automation?: Record<string, unknown> })?.automation) ?? {}),
            boardId: alphaWf.id,
            idempotencyKey: briefKey,
          },
          workflowRevision: rev,
        },
      },
    });
    const refreshedRes = await port.showCard(resCardId);
    if (!refreshedRes.ok) throw new Error(refreshedRes.errors.join("; "));
    await port.updateCard({
      id: resCardId,
      patch: {
        status: "running",
        labels: resLabels,
        metadata: {
          ...((refreshedRes.value.metadata as Record<string, unknown>) ?? {}),
          execution: { sessionKey: resSessionKey, runId: "run-1" },
          attempts: [{ startedAt: Date.now() - 1000 }],
          automation: {
            ...(((refreshedRes.value.metadata as { automation?: Record<string, unknown> })?.automation) ?? {}),
            boardId: alphaWf.id,
            idempotencyKey: resKey,
          },
          workflowRevision: rev,
        },
      },
    });

    const currentCtx = { agentId: "scout", sessionKey: resSessionKey };
    const { api, tools } = fakeToolApi(() => currentCtx);
    registerHandoff(api, {
      call: async (method, params) => {
        if (method === "workboard.cards.list") {
          const listed = await port.listCards(String((params as { boardId?: string }).boardId), { share: true });
          if (!listed.ok) throw new Error(listed.errors.join("; "));
          const cards = listed.value.map((card) => {
            if (card.id === resCardId) {
              return {
                ...card,
                sessionKey: resSessionKey,
                runId: "run-1",
                metadata: {
                  ...((card.metadata as Record<string, unknown>) ?? {}),
                  links: [{ type: "parent", targetCardId: briefCardId }],
                },
              };
            }
            return card;
          });
          return { cards };
        }
        if (method === "workboard.cards.attachments.get") {
          const att = await port.getAttachment!(String((params as { id?: string }).id));
          if (!att.ok) throw new Error(att.errors.join("; "));
          return att.value;
        }
        return {};
      },
      squadForMember: (id) => registry.byMember(id)?.manifest ?? undefined,
      squadForId: (id) => registry.get(id)?.manifest ?? undefined,
      squadIds: () => routerFor(registry).squadIds(),
      readHostConfig: () => ({}),
    });
    const readRes = await tools.get("squad_handoff")!.execute("h1", {
      cardId: resCardId,
      fileName: "brief.md",
    });
    expect(readRes.content[0]?.text).toBe("target topic: multi-team");
  });

  it.each(["agent:scout:clawsquads:alpha-team:card:c1", `agent:scout:${directStepSessionKey("alpha-team", "ship", 1, "review")}`])(
    "attributes %s to the consumer and scopes live data, roster, graph, and UI markup", async (sessionKey) => {
    const { home, alpha } = baseSquads();
    const registry = await writeRegistry([home, alpha]);
    const ledgerDir = await makeTempDir("clawsquads-multi-ledger-");
    const ledger: Ledger = openLedger(path.join(ledgerDir, "ledger.sqlite"));
    const now = Date.now();
    const { api, emit } = fakeToolApi(() => ({}));
    registerLedgerHooks(api, {
      store: ledger,
      memberSquad: (id) => registry.byMember(id)?.manifest ?? null,
      squadForId: (id) => registry.get(id)?.manifest ?? null,
      squadIds: () => routerFor(registry).squadIds(),
      now: () => now,
    });

    emit("llm_output", { runId: "r-alpha", usage: { input: 300, output: 100 }, provider: "p", model: "m" }, {
      agentId: "scout",
      sessionKey,
      runId: "r-alpha",
    });
    emit("agent_end", { runId: "r-alpha", success: true }, {
      agentId: "scout",
      sessionKey,
      runId: "r-alpha",
    });

    emit("llm_output", { runId: "r-home", usage: { input: 50, output: 20 }, provider: "p", model: "m" }, {
      agentId: "scout",
      sessionKey: "agent:scout:main",
      runId: "r-home",
    });
    emit("agent_end", { runId: "r-home", success: true }, {
      agentId: "scout",
      sessionKey: "agent:scout:main",
      runId: "r-home",
    });

    expect(ledger.listAgentRuns({ squadId: "alpha-team" })).toMatchObject([{ member: "scout", tokens: 400 }]);
    expect(ledger.listAgentRuns({ squadId: "shared-services" })).toMatchObject([{ member: "scout", tokens: 70 }]);

    const budget = { tokens: 100, period: "day" } as const;
    expect(readBudgetUsage({ ...alpha, budget }, ledger, now, { member: "scout" }).squad).toMatchObject({ used: 400, paused: true });
    expect(readBudgetUsage({ ...home, budget }, ledger, now, { member: "scout" }).squad).toMatchObject({ used: 70, paused: false });

    const homeStamp = ledger.recordStamp({ member: "scout", at: now - 5000, skills: [{ name: "web", sha256: "abc" }] });
    const sampler = createLedgerSampler({ store: ledger, run: async () => ({ code: 0, stdout: "", stderr: "" }) });
    const alphaLive = await buildLiveData(alpha, {}, {
      run: async () => ({ code: 0, stdout: "{}", stderr: "" }),
      readHostAgents: async () => [{ id: "scout", workspace: "/ws/scout" }],
      workboard: createInternalBoardPort({ stateDir: await makeTempDir("clawsquads-live-board-") }),
      readLibraryConfig: async () => ({}),
      ledger: { store: ledger, sampler },
      now: () => now,
    });
    expect(alphaLive.gateway.ok && alphaLive.gateway.data.scout).toMatchObject({ shared: true, homeSquad: "shared-services" });
    expect(alphaLive.usage.ok && alphaLive.usage.data.scout).toMatchObject({ tokens30d: 400, shared: true, homeSquad: "shared-services" });
    expect(alphaLive.ledger?.ok && alphaLive.ledger.data.stamps.scout?.find((s) => s.id === homeStamp.id)).toBeUndefined();

    const old = now - 40 * 86_400_000;
    ledger.recordStamp({ member: "sage", at: old, skills: [] });
    ledger.recordAgentRun({ runId: "legacy", member: "private-ops", startedAt: old - 1000, endedAt: old,
      success: true, inputTokens: 2, outputTokens: 1, tokens: 3, calls: 1 });

    const homeLive = await buildLiveData(home, {}, {
      run: async () => ({ code: 0, stdout: "{}", stderr: "" }),
      readHostAgents: async () => [{ id: "scout", workspace: "/ws/scout" }],
      workboard: createInternalBoardPort({ stateDir: await makeTempDir("clawsquads-live-home-") }),
      readLibraryConfig: async () => ({}),
      ledger: { store: ledger, sampler },
      now: () => now,
    });
    expect(homeLive.usage.ok && homeLive.usage.data.scout?.tokens30d).toBe(70);
    expect(homeLive.idleMembers).toEqual([
      expect.objectContaining({ memberId: "sage", title: "sage has no recorded run" }),
      expect.objectContaining({ memberId: "private-ops", title: "private-ops has not run in 40 days" }),
    ]);

    const roster = buildSquadRoster(alpha, "alpha-lead");
    expect(roster.members.find((m) => m.id === "scout")).toMatchObject({ shared: true, homeSquad: "shared-services" });
    expect(formatSquadRoster(roster)).toContain("[Shared · from shared-services]");

    const graph = layoutSquadGraph(alpha);
    expect(graph.nodes.find((n) => n.id === "scout")?.kind).toBe("shared");
    expect(graph.edges.find((e) => e.kind === "shared")?.to).toEqual(["scout"]);
    expect(graph.edges.find((e) => e.kind === "assign")?.to).toEqual(["alpha-dev"]);

    const tab = loadTab({
      SNAPSHOT: {
        manifest: alpha,
        members: listFirstClassMembers(alpha),
        ephemerals: [],
        squad: { id: alpha.id },
        graph,
      },
      state: { live: alphaLive },
      esc: (v: unknown) => String(v),
      capitalize: (s: string) => s.charAt(0).toUpperCase() + s.slice(1),
      displayNameOf: (id: string) => id,
      humanizeId: (id: string) => id,
      loadoutChipText: () => "tools",
      fitRow: (s: string) => s,
      manifestSpecialist: () => null,
      location: { pathname: "/", hash: "" },
    });
    const svg = (tab.graphMarkup as (g: typeof graph) => string)(graph);
    expect(svg).toContain("Shared · from shared-services");
    expect(svg).toContain('stroke-dasharray="5 4"');
    expect(svg).toContain('class="wire-edge shared"');
    expect(svg).toContain('class="wnode shared"');
    ledger.close();
  });
});
