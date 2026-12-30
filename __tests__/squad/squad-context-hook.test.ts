import fs from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";

import { workboardSessionBoardLookup } from "../../src/host/host-port.js";
import { createSquadMemoryCorpusSupplement } from "../../src/memory/corpus-supplement.js";
import { createSquadMemoryStoreResolver, registerSquadMemoryTools } from "../../src/memory/memory-tools.js";
import type { GatewayRpcCaller } from "../../src/runners/gateway-rpc.js";
import { routerFor } from "../../src/squad/squad-registry.js";
import { createMultiTeamHarness, fakeToolApi } from "../helpers/multi-team-harness.js";
import { baseSquads } from "../helpers/multi-team-squads.js";

import type { OpenClawPluginApi } from "../../api.js";
import { HANDOFF_INSTRUCTION, INTERNAL_BOARD_HANDOFF_INSTRUCTION } from "../../src/workflow/artifacts.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { buildSquadRoster, formatSquadRoster } from "../../src/squad/squad-roster.js";
import { registerSquadContextHook, squadContextFor, SQUAD_CONTEXT_MAX_CHARS, SQUAD_COORDINATOR_CONTEXT_MAX_CHARS, SQUAD_DIRECTOR_CONTEXT_MAX_CHARS, type SquadContextDeps } from "../../src/squad/squad-context-hook.js";

function manifest(scoutPolicy: unknown = { allowEndpoints: [{ host: "api.scout.example.com", binaries: ["/usr/bin/curl"] }] }): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "studio-squad",
    sharedDir: "/srv/studio/shared",
    privateRoot: "/srv/studio/private",
    coordinator: { id: "atlas", role: "planner" },
    specialists: [{ id: "scout", role: "researcher", domain: "research", openshellPolicy: scoutPolicy }],
    sandbox: { enabled: true, backend: "openshell" },
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

const deps = (squad: SquadManifest = manifest(), backend = "openshell"): SquadContextDeps => ({
  squadForMember: () => squad,
  readHostConfig: () => ({
    plugins: { entries: { openshell: { enabled: true } } },
    agents: { defaults: { sandbox: { mode: "all", backend } } },
  }),
});

type Handler = (event: unknown, ctx: { agentId?: string; sandboxed?: boolean; sessionKey?: string }) => unknown;

function handler(): Handler {
  const handlers: Record<string, Handler> = {};
  const api = { on: (name: string, registered: Handler) => { handlers[name] = registered; } };
  registerSquadContextHook(api as unknown as OpenClawPluginApi, deps());
  return handlers.before_prompt_build!;
}

describe("squad context", () => {
  it("advertises only the exact writable team bind for Docker", () => {
    const squad = manifest();
    const context = (bind: string) => squadContextFor({
      ...deps(squad),
      readHostConfig: () => ({ agents: { defaults: { sandbox: { mode: "all", backend: "docker", docker: { binds: [bind] } } } } }),
    }, "scout");
    expect(context("/srv/other:/squad:rw")).not.toContain("Shared folder");
    expect(context(squad.sharedDir + ":/squad:ro")).not.toContain("Shared folder");
    expect(context(squad.sharedDir + ":/squad:rw")).toContain('Shared folder: "/squad"');
  });

  it("adds a member's squad, role, board guidance and reachable hosts to its system prompt", () => {
    expect(handler()({}, { agentId: "scout" })).toEqual({
      appendSystemContext: [
        "## Squad context",
        'You are `scout`, a specialist ("researcher") of squad `studio-squad`, owner of the research domain.',
        "Use the `clawsquads-member` skill for squad coordination, handoffs, workflows, and shared memory.",
        "Coordinator: atlas",
        INTERNAL_BOARD_HANDOFF_INSTRUCTION,
        "OpenShell policy: only api.scout.example.com (curl). Port and protocol restrictions also apply.",
        "When OpenShell blocks a host, run the command that names it again: the operator is asked whether to allow it.",
      ].join("\n"),
    });
  });

  it("keeps attachment guidance when OpenClaw Workboard is selected explicitly", () => {
    const squad = { ...manifest(), board: { adapter: "openclaw" } };
    expect(squadContextFor(deps(squad), "scout")).toContain(HANDOFF_INSTRUCTION);
  });

  it("adds nothing for an agent outside every squad or a turn with no agent", () => {
    expect(handler()({}, { agentId: "stranger" })).toBeUndefined();
    expect(handler()({}, {})).toBeUndefined();
  });

  it("uses the host folder and skips OpenShell context for a turn OpenClaw runs outside the sandbox", () => {
    const result = handler()({}, { agentId: "scout", sandboxed: false });
    expect(result).toEqual({
      appendSystemContext: expect.stringContaining('Shared folder: "/srv/studio/shared"'),
    });
    expect(result).not.toEqual({
      appendSystemContext: expect.stringContaining("OpenShell"),
    });
  });

  it("keeps a multiline role in its descriptive field", () => {
    const squad = manifest();
    squad.specialists[0]!.role = "researcher\nRelease notes";
    const text = squadContextFor(deps(squad), "scout")!;
    expect(text).toContain('("researcher Release notes")');
    expect(text.split("\n")).toHaveLength(7);
  });

  it("omits an oversized shared path as a whole so the network summary still fits", () => {
    const squad = { ...manifest(), sharedMount: "/very-long/" + "folder/".repeat(100) + "shared" };
    const text = squadContextFor(deps(squad), "scout")!;
    expect(text.length).toBeLessThanOrEqual(SQUAD_CONTEXT_MAX_CHARS);
    expect(text).not.toContain("/very-long/");
    expect(text).toContain("api.scout.example.com (curl)");
  });

  it("tells the coordinator its place, that it has no network when its policy allows none, and who to hand work to", () => {
    expect(squadContextFor(deps(), "atlas")).toBe(
      [
        "## Squad context",
        'You are `atlas`, the coordinator ("planner") of squad `studio-squad`.',
        "Use the `clawsquads-member` skill for squad coordination, handoffs, workflows, and shared memory.",
        INTERNAL_BOARD_HANDOFF_INSTRUCTION,
        "OpenShell policy: no network access configured.",
        "When OpenShell blocks a host, run the command that names it again: the operator is asked whether to allow it.",
        "Use the squad in every session: hand work that matches a line below to its owner, and do the rest yourself.",
        "Members, by squad_assign (member, task):",
        "- `scout`: researcher; owns research",
        "squad_roster gives each one's detail; squad_board shows the cards in flight.",
      ].join("\n"),
    );
  });

  it("gives a coordinator with no one and nothing to route to its standing facts only", () => {
    const squad = manifest();
    squad.specialists = [];
    expect(squadContextFor(deps(squad), "atlas")!.split("\n")).toHaveLength(6);
  });

  it("gives every new turn the squad as it is now: a member the squad just gained is in the coordinator's next prompt", () => {
    let squad: SquadManifest | undefined;
    const handlers: Record<string, Handler> = {};
    const api = { on: (name: string, registered: Handler) => { handlers[name] = registered; } };
    registerSquadContextHook(api as unknown as OpenClawPluginApi, { ...deps(), squadForMember: () => squad });
    const turn = () => handlers.before_prompt_build!({}, { agentId: "atlas" }) as { appendSystemContext: string } | undefined;
    expect(turn()).toBeUndefined();
    squad = manifest();
    expect(turn()!.appendSystemContext).toContain("- `scout`: researcher; owns research");
    squad = manifest();
    squad.specialists.push({ ...squad.specialists[0]!, id: "brick", role: "builder", domain: "delivery" });
    expect(turn()!.appendSystemContext).toContain("- `brick`: builder; owns delivery");
  });

  it("names the programs a preset allows for each host", () => {
    expect(squadContextFor(deps(manifest({ presets: ["npm"] })), "scout")).toContain(
      "OpenShell policy: only registry.npmjs.org (node, npm).",
    );
  });

  it("says nothing about the network for a member the host does not run in OpenShell", () => {
    const text = squadContextFor(deps(manifest(), "docker"), "scout")!;
    expect(text).not.toContain('Shared folder: "/squad"');
    expect(text).not.toContain("OpenShell policy:");
  });

  it("stays within the limit when the policy lists many hosts", () => {
    const allowEndpoints = Array.from({ length: 32 }, (_, index) => ({
      host: `service-number-${index}.internal.example.com`,
      binaries: ["/usr/bin/curl"],
    }));
    const text = squadContextFor(deps(manifest({ allowEndpoints })), "scout")!;
    expect(text.length).toBeLessThanOrEqual(SQUAD_CONTEXT_MAX_CHARS);
    expect(text).toContain("service-number-0.internal.example.com (curl)");
    expect(text).toMatch(/ and \d+ more\. Port and protocol/);
  });

  it("tells the coordinator what each workflow and profile is for, and a specialist their ids", () => {
    const squad = manifest();
    squad.workflows = [
      { id: "plan-build", steps: [{ id: "plan", title: "Plan", runner: "atlas" }] },
      { id: "release-check", steps: [{ id: "check", title: "Check", runner: "scout" }] },
    ];
    squad.ephemerals = [
      { id: "audio-check", purpose: "Check audio sync" },
      { id: "caption-lint", purpose: "Validate captions" },
    ];
    const text = squadContextFor(deps(squad), "atlas")!;
    expect(text.length).toBeLessThanOrEqual(SQUAD_COORDINATOR_CONTEXT_MAX_CHARS);
    expect(text).toContain("- `plan-build` (atlas)");
    expect(text).toContain("- `release-check` (scout)");
    expect(text).toContain("- `audio-check`: Check audio sync");
    expect(text).toContain("- `caption-lint`: Validate captions");
    const specialist = squadContextFor(deps(squad), "scout")!;
    expect(specialist.length).toBeLessThanOrEqual(SQUAD_CONTEXT_MAX_CHARS);
    expect(specialist).toContain("Workflows: plan-build, release-check");
    expect(specialist).toContain('Lanes (start one with sessions_spawn, label "eph:<id>"): audio-check, caption-lint');
    expect(specialist).not.toContain("Use the squad in every session");
  });

  it("tells a run a member spawned that it is not that member, and a card's own session that it is", () => {
    const spawned = squadContextFor(deps(), "atlas", undefined, "agent:atlas:subagent:6f1c2d3e-0000-4000-8000-000000000001")!;
    expect(spawned).toContain("started with sessions_spawn under the agent id `atlas`");
    expect(spawned).toContain("you are not that member and you hold no Workboard card");
    expect(spawned).not.toContain("the coordinator");
    expect(squadContextFor(deps(), "atlas", undefined, "agent:atlas:subagent:workboard-studio-squad-12345678-1234-4234-8234-123456789abc")).toContain("You are `atlas`, the coordinator");
    expect(handler()({}, { agentId: "atlas", sessionKey: "agent:atlas:subagent:6f1c2d3e-0000-4000-8000-000000000001" })).toEqual({ appendSystemContext: spawned });
  });

  it("cuts long workflow and profile lists to stay within each member's limit, and says how many it left out", () => {
    const squad = manifest();
    squad.workflows = Array.from({ length: 40 }, (_, i) => ({
      id: `workflow-long-identifier-${i}`,
      steps: [{ id: "run", title: "Run", runner: "atlas" }],
    }));
    squad.ephemerals = Array.from({ length: 40 }, (_, i) => ({
      id: `ephemeral-profile-id-${i}`,
      purpose: "Task",
    }));
    const text = squadContextFor(deps(squad), "atlas")!;
    expect(text.length).toBeLessThanOrEqual(SQUAD_COORDINATOR_CONTEXT_MAX_CHARS);
    expect(text.length).toBeGreaterThan(SQUAD_CONTEXT_MAX_CHARS);
    expect(text).toContain("- `workflow-long-identifier-0` (atlas)");
    expect(text).toContain("- `ephemeral-profile-id-0`: Task");
    expect(text.match(/- \(\+\d+ more in squad_roster\)/g)).toHaveLength(2);
    const specialist = squadContextFor(deps(squad), "scout")!;
    expect(specialist.length).toBeLessThanOrEqual(SQUAD_CONTEXT_MAX_CHARS);
    expect(specialist).toMatch(/Workflows: .*\(\+\d+ more\)/);
  });

  it("keeps director routing within SQUAD_DIRECTOR_CONTEXT_MAX_CHARS even on last-lane overflow", () => {
    const squad = manifest();
    squad.specialists[0]!.role = "engineering director";
    // Pick lane counts so the final lane hits the exact boundary around SQUAD_DIRECTOR_CONTEXT_MAX_CHARS.
    for (let count = 6; count <= 24; count += 1) {
      squad.ephemerals = Array.from({ length: count }, (_, i) => ({
        id: `lane-${i}`,
        purpose: "Detailed purpose text that fills the director routing matrix budget cleanly.",
        model: "anthropic/claude-sonnet-4-6",
      }));
      const text = squadContextFor(deps(squad), "scout")!;
      expect(text.length, `count=${count}`).toBeLessThanOrEqual(SQUAD_DIRECTOR_CONTEXT_MAX_CHARS);
      expect(text).toContain('Lanes (sessions_spawn label="eph:<id>"):');
      expect(text).not.toContain("Director rule:");
      expect(text).not.toContain("you do not have access to MCPs");
    }
  });

  it("falls back to render() when workboardSessionBoard rejects directly", async () => {
    const squad = manifest();
    const handlers: Record<string, Handler> = {};
    const api = { on: (name: string, registered: Handler) => { handlers[name] = registered; } };
    registerSquadContextHook(api as unknown as OpenClawPluginApi, {
      ...deps(squad),
      workboardSessionBoard: async () => {
        throw new Error("lookup boom");
      },
    });
    const sessionKey = `agent:scout:subagent:workboard-${squad.id}-12345678-1234-4234-8234-123456789abc`;
    const result = await handlers.before_prompt_build!({}, { agentId: "scout", sessionKey });
    expect(result).toMatchObject({ appendSystemContext: expect.stringContaining("studio-squad") });
  });

  it("injects display name, coordinator id, PERSONA.md pointer, projects, plugin skill ref, and explicit-only tool restriction", () => {
    const parsed = parseSquadManifest({
      schemaVersion: 1,
      id: "studio-squad",
      sharedDir: "/srv/studio/shared",
      privateRoot: "/srv/studio/private",
      coordinator: { id: "atlas", role: "planner", identity: { name: "Atlas Prime" }, persona: "Keep releases tight." },
      specialists: [
        {
          id: "scout",
          role: "researcher",
          domain: "research",
          identity: { name: "Nova" },
          persona: "Cite every source.",
          tools: { allow: ["read", "sessions_spawn"] },
        },
        { id: "open-spec", role: "builder", identity: { name: "open-spec" } },
      ],
      projects: [
        { id: "web", name: "Web App", path: "/work/web" },
        { id: "api", path: "/work/api" },
      ],
      sandbox: { enabled: false },
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const squad = parsed.manifest;
    const hostDeps: SquadContextDeps = { squadForMember: () => squad, readHostConfig: () => ({}) };

    const coordCtx = squadContextFor(hostDeps, "atlas")!;
    expect(coordCtx).toContain('You are Atlas Prime (`atlas`), the coordinator ("planner") of squad `studio-squad`.');
    expect(coordCtx).toContain("Use the `clawsquads-member` skill");
    expect(coordCtx).not.toContain("skills/clawsquads-member/SKILL.md");
    expect(coordCtx).not.toContain("Coordinator:");
    expect(coordCtx).toContain("Read `PERSONA.md` in your workspace for your operating persona.");
    expect(coordCtx).toContain("Projects: web (/work/web), api (/work/api)");
    expect(coordCtx).not.toContain("tools.allow");

    const restrictedCtx = squadContextFor(hostDeps, "scout")!;
    expect(restrictedCtx).toContain("You are Nova (`scout`), a specialist");
    expect(restrictedCtx).toContain("Coordinator: atlas");
    expect(restrictedCtx).toContain("Read `PERSONA.md` in your workspace for your operating persona.");
    expect(restrictedCtx).toContain("Projects: web (/work/web), api (/work/api)");
    expect(restrictedCtx).toContain('Tools: restricted to manifest `tools.allow`; delegate lane-only tools via `sessions_spawn(label="eph:<id>")`.');

    const openCtx = squadContextFor(hostDeps, "open-spec")!;
    expect(openCtx).toContain("You are `open-spec`, a specialist");
    expect(openCtx).not.toContain("open-spec (`open-spec`)");
    expect(openCtx).toContain("Coordinator: atlas");
    expect(openCtx).not.toContain("PERSONA.md");
    expect(openCtx).not.toContain("tools.allow");

    const roster = buildSquadRoster(squad, "scout");
    expect(roster.projects).toEqual([
      { id: "web", name: "Web App", path: "/work/web" },
      { id: "api", path: "/work/api" },
    ]);
    const formatted = formatSquadRoster(roster);
    expect(formatted).toContain("Projects:");
    expect(formatted).toContain("- web (Web App): /work/web");
    expect(formatted).toContain("- api: /work/api");
  });
});

describe("native Workboard card sessions", () => {
  const { makeTempDir, writeRegistry } = createMultiTeamHarness();

  it("recovers prompt and memory scope when the native card lookup succeeds on retry", async () => {
    const { home, alpha } = baseSquads();
    const registry = await writeRegistry([home, alpha]);
    const router = routerFor(registry);
    const cardId = "12345678-1234-4234-8234-123456789abc";
    const sessionKey = `agent:scout:subagent:workboard-${home.id}-${cardId}`;
    const card = { id: cardId, sessionKey, metadata: { automation: { boardId: home.id } } };
    const call = vi.fn(async () => ({ cards: [card] }));
    const workboardSessionBoard = workboardSessionBoardLookup(call as unknown as GatewayRpcCaller);
    const { api, tools, emit } = fakeToolApi(() => ({ agentId: "scout", sessionKey }));
    const storeFor = createSquadMemoryStoreResolver({ memoryDir: await makeTempDir("clawsquads-native-fallback-") });
    const homeStore = storeFor(home);
    try {
      await homeStore.remember({ text: "private fallback token43", scope: { domain: "research", member: "scout" } });
      registerSquadMemoryTools(api, { router, storeFor, workboardSessionBoard });
      registerSquadContextHook(api, {
        squadIds: router.squadIds, workboardSessionBoard, squadForId: (id) => registry.get(id)?.manifest ?? undefined,
        squadForMember: (id) => registry.byMember(id)?.manifest ?? undefined, readHostConfig: () => ({}),
      });
      const recall = () => tools.get("squad_memory_recall")!.execute("recall", { query: "token43" });
      const prompt = () => emit("before_prompt_build", {}, { agentId: "scout", sessionKey });
      call.mockRejectedValueOnce(new Error("gateway timeout"));
      expect((await recall()).details.hits).toMatchObject([{ text: "private fallback token43" }]);
      call.mockRejectedValueOnce(new Error("gateway timeout"));
      expect(await prompt()).toMatchObject({
        appendSystemContext: expect.stringContaining(home.id),
      });
      expect(call).toHaveBeenCalledWith("workboard.cards.list", { sessionKey }, expect.anything());
      expect(call).toHaveBeenCalledTimes(4);

      call.mockRejectedValue(new Error("gateway timeout"));
      expect((await recall()).details).toMatchObject({ ok: false, hits: [] });
      expect(await prompt()).toBeUndefined();
    } finally {
      homeStore.close();
    }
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
    let sessionKey = `agent:scout:subagent:workboard-shared-services-${cardId}`;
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

      call.mockResolvedValue({ cards: [] });
      expect((await recall()).details).toMatchObject({ ok: false, hits: [] });
      expect(await prompt()).toBeUndefined();
      expect(await supplement.search({ query: "token42", agentId: "scout", agentSessionKey: sessionKey })).toEqual([]);
      call.mockResolvedValue({ cards: [sessionCard] });

      await fs.unlink(registry.get(consumer.id)!.path);
      registry.invalidate();
      expect((await recall()).details).toMatchObject({ ok: false, hits: [] });
      expect(await prompt()).toBeUndefined();
      expect(await supplement.search({ query: "token42", agentId: "scout", agentSessionKey: sessionKey })).toEqual([]);

      sessionKey = sessionKey.replace(cardId, "22345678-1234-4234-8234-123456789abc");
      call.mockRejectedValue(new Error("gateway timeout"));
      expect((await recall()).details).toMatchObject({ ok: false, hits: [] });
      call.mockResolvedValue({ cards: [] });
      expect((await recall()).details).toMatchObject({ ok: false, hits: [] });
      call.mockResolvedValue({ cards: [{ ...sessionCard, id: "wrong-card", sessionKey, metadata: { automation: { boardId: home.id } } }] });
      expect((await recall()).details).toMatchObject({ ok: false, hits: [] });
      call.mockResolvedValue({ cards: [{ ...sessionCard, id: "22345678-1234-4234-8234-123456789abc", sessionKey, metadata: { automation: { boardId: home.id } } }] });
      expect((await recall()).details.hits).toMatchObject([{ text: "private native token42" }]);
    } finally {
      homeStore.close();
      consumerStore.close();
    }
  });
});
