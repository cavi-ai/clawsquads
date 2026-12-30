import { describe, expect, it } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { applyBackingConfig, listEphemeralBackings } from "../../src/profiles/ephemeral/ephemeral-backing.js";
import {
  backingOwnerIssue,
  decideSpawn,
  parseProfileLabel,
  registerEphemeralSpawnHook,
  PROFILE_LABEL_PREFIX,
  SPAWN_TOOL_NAME,
} from "../../src/profiles/ephemeral/ephemeral-spawn-hook.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";

const scout = {
  id: "scout",
  purpose: "read-only survey",
  model: "anthropic/sonnet-4.6",
  thinking: "low",
  runTimeoutSeconds: 300,
  isolation: "backing" as const,
  tools: { allow: ["read"] },
};

function manifest(ephemerals: unknown[] = [scout]): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: "/srv/squads/alpha/shared",
    privateRoot: "/srv/squads/alpha/private",
    coordinator: { id: "member-one" },
    ephemerals,
  });
  if (!result.ok) {
    throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
  }
  return result.manifest;
}

describe("profile label", () => {
  it("recognises a bare marker", () => {
    expect(parseProfileLabel("eph:scout")).toEqual({ profileId: "scout" });
  });

  it("keeps a human suffix after the marker", () => {
    expect(parseProfileLabel("eph:scout - survey the parser")).toEqual({
      profileId: "scout",
      rest: "survey the parser",
    });
  });

  it("ignores a label that is not a marker", () => {
    expect(parseProfileLabel("just a label")).toBeUndefined();
    expect(parseProfileLabel("ephemeral: scout")).toBeUndefined();
    expect(parseProfileLabel(undefined)).toBeUndefined();
    expect(parseProfileLabel(42)).toBeUndefined();
  });

  it("accepts an em-dash separator, not only a hyphen", () => {
    expect(parseProfileLabel("eph:scout — survey the parser")).toEqual({
      profileId: "scout",
      rest: "survey the parser",
    });
  });

  it("lower-cases the marker and id whatever case the caller used", () => {
    expect(parseProfileLabel("EPH:Scout")).toEqual({ profileId: "scout" });
    expect(parseProfileLabel("Eph:SCOUT-01 — Recon")).toEqual({
      profileId: "scout-01",
      rest: "Recon",
    });
  });

  it("rejects a marker carrying no id", () => {
    expect(parseProfileLabel("eph:")).toBeUndefined();
    expect(parseProfileLabel("eph: ")).toBeUndefined();
    expect(parseProfileLabel("eph:-survey")).toBeUndefined();
  });
});

describe("spawn decision", () => {
  it("checks the owner for a labelled or direct native backing target, including normalized IDs", () => {
    const squad = manifest([{ ...scout, owner: "member-one", memory: "private",
      tools: { allow: ["memory_search", "memory_get", "write"] } }]);
    const params = { label: "eph:scout", task: "Check earlier work" };
    expect(decideSpawn(squad, params, "other").kind).toBe("block");
    expect(decideSpawn(squad, params).kind).toBe("block");
    const allowed = decideSpawn(squad, params, "member-one");
    expect(allowed).toMatchObject({ kind: "apply", params: {
      agentId: "squad-alpha-eph-scout", task: expect.stringContaining("memory/*.md"),
    } });
    expect(backingOwnerIssue([squad], "SQUAD-ALPHA-EPH-SCOUT", "other")).toContain("member-one");
    expect(backingOwnerIssue([squad], "squad-alpha-eph-scout", "member-one")).toContain("workspace");
    expect(backingOwnerIssue([squad], "some-agent", "other")).toBeUndefined();
    expect(backingOwnerIssue([manifest()], "squad-alpha-eph-scout", "other")).toContain("workspace");
  });

  it("checks the actual backing workspace and current policy after owner edits or profile removal", () => {
    const squad = manifest([{ ...scout, owner: "member-one", memory: "private",
      tools: { allow: ["memory_search", "memory_get", "write"] } }]);
    squad.sandbox = { enabled: true, backend: "openshell" };
    const [backing] = listEphemeralBackings(squad);
    const target = backing!.agentId;
    const entry = { workspace: backing!.workspace };
    const cfg = { agents: { entries: { [target]: entry } } };
    expect(backingOwnerIssue([squad], target, "member-one", cfg)).toContain("policy");
    applyBackingConfig(cfg, [backing!], { sandbox: squad.sandbox });
    expect(backingOwnerIssue([squad], target, "member-one", cfg)).toBeUndefined();
    expect(backingOwnerIssue([squad], target, "member-one", cfg, { tool: "sessions_spawn", params: {} })).toBeUndefined();
    expect(backingOwnerIssue([squad], target, "member-one", cfg, { tool: "sessions_create", params: {} })).toContain("local backing workspace");
    expect(backingOwnerIssue([], target, "member-one", cfg)).toContain("previous profile");
    expect(backingOwnerIssue([manifest()], target, "other", cfg)).toContain("previous profile");
    const switched = structuredClone(squad);
    switched.coordinator.id = "other";
    switched.ephemerals[0]!.owner = "other";
    const changed = decideSpawn(switched, { label: "eph:scout" }, "other");
    expect(changed.kind).toBe("apply");
    if (changed.kind !== "apply") throw new Error("Expected a resolved profile");
    expect(backingOwnerIssue([switched], String(changed.params.agentId), "other", cfg)).toContain("workspace");
    delete squad.ephemerals[0]!.memory;
    expect(backingOwnerIssue([squad], target, "member-one", cfg)).toContain("policy");
  });

  it("prevents redirecting an owner's unbacked profile to a different agent", () => {
    const squad = manifest([{ id: "draft", purpose: "Draft", owner: "member-one" }]);
    expect(decideSpawn(squad, { label: "eph:draft", agentId: "unrelated" }, "member-one").kind).toBe("block");
    expect(decideSpawn(squad, { label: "eph:draft" }, "member-one").kind).toBe("apply");
  });

  it("leaves an unlabelled spawn completely alone", () => {
    expect(decideSpawn(manifest(), { task: "do a thing", model: "mine" })).toEqual({
      kind: "ignore",
    });
  });

  it("writes the profile's settings into the spawn", () => {
    const decision = decideSpawn(manifest(), { task: "survey", label: "eph:scout" });
    expect(decision.kind).toBe("apply");
    if (decision.kind !== "apply") return;
    expect(decision.params).toMatchObject({
      task: [
        "You are the scout lane of the squad-alpha squad. A squad member started you for the one task below.",
        "Your part: read-only survey",
        "You hold no Workboard card and you are not a squad member: leave Workboard and squad tools alone.",
        "Reply with what you made, the full paths of its files, and anything you could not do. Only cite files that exist.",
        "",
        "Profile guidance:",
        "Allowed tools: read.",
        "",
        "Requested task:",
        "survey",
      ].join("\n"),
      model: "anthropic/sonnet-4.6",
      thinking: "low",
      runTimeoutSeconds: 300,
    });
  });

  it("overrides settings the caller tried to choose for itself", () => {
    const decision = decideSpawn(manifest(), {
      task: "survey",
      label: "eph:scout",
      model: "something/expensive",
      runTimeoutSeconds: 99999,
    });
    expect(decision.kind).toBe("apply");
    if (decision.kind !== "apply") return;
    expect(decision.params.model).toBe("anthropic/sonnet-4.6");
    expect(decision.params.runTimeoutSeconds).toBe(300);
  });

  it("passes a backed profile's persona and effort to the child", () => {
    const profiled = manifest([{ ...scout, thinking: undefined, effort: "max", persona: "Check the source first." }]);
    expect(decideSpawn(profiled, { task: "Review the mix.", label: "eph:scout" })).toMatchObject({
      kind: "apply",
      params: {
        agentId: "squad-alpha-eph-scout",
        thinking: "max",
        task: expect.stringMatching(/^You are the scout lane of the squad-alpha squad\.[\s\S]*\n\nProfile guidance:\nCheck the source first\.\nAllowed tools: read\.\n\nRequested task:\nReview the mix\.$/),
      },
    });
  });

  it("strips the marker so the run carries a readable label", () => {
    const bare = decideSpawn(manifest(), { label: "eph:scout" });
    const suffixed = decideSpawn(manifest(), { label: "eph:scout - survey the parser" });
    expect(bare.kind === "apply" && bare.params.label).toBe("scout");
    expect(suffixed.kind === "apply" && suffixed.params.label).toBe("scout — survey the parser");
  });

  it("does not invent settings a profile never declared", () => {
    const decision = decideSpawn(manifest([{ id: "plain", purpose: "nothing special" }]), {
      label: "eph:plain",
    });
    expect(decision.kind).toBe("apply");
    if (decision.kind !== "apply") return;
    expect(decision.params).not.toHaveProperty("model");
    expect(decision.params).not.toHaveProperty("thinking");
    expect(decision.params).not.toHaveProperty("runTimeoutSeconds");
    expect(decision.applied).toEqual([]);
  });

  it("blocks an unknown profile rather than running it unconfigured", () => {
    const decision = decideSpawn(manifest(), { label: "eph:ghost" });
    expect(decision.kind).toBe("block");
    if (decision.kind !== "block") return;
    expect(decision.reason).toContain("ghost");
    expect(decision.reason).toContain("scout");
  });

  it("blocks a labelled spawn when no squad is configured", () => {
    const decision = decideSpawn(null, { label: "eph:scout" });
    expect(decision.kind).toBe("block");
  });

  it("never touches tool policy, which has no per-spawn surface", () => {
    const decision = decideSpawn(manifest(), { label: "eph:scout" });
    expect(decision.kind).toBe("apply");
    if (decision.kind !== "apply") return;
    expect(decision.params).not.toHaveProperty("tools");
    expect(JSON.stringify(decision.params)).not.toContain("read");
  });
});

describe("hook registration", () => {
  type Handler = (
    event: { toolName: string; params: Record<string, unknown> },
    ctx?: { agentId?: string },
  ) => { params?: Record<string, unknown>; block?: boolean; blockReason?: string } | undefined;

  function provision(squads: SquadManifest[]) {
    const config = { agents: { entries: {} as Record<string, { workspace: string }> } };
    for (const squad of squads) {
      const backings = listEphemeralBackings(squad);
      for (const backing of backings) config.agents.entries[backing.agentId] = { workspace: backing.workspace };
      applyBackingConfig(config, backings, { sandbox: squad.sandbox });
    }
    return config;
  }

  function harness(squads: SquadManifest[], hostConfig: unknown = provision(squads)) {
    const hooks = new Map<string, Handler>();
    const api = {
      on(name: string, handler: Handler) {
        hooks.set(name, handler);
      },
      logger: { info() {}, warn() {}, error() {}, debug() {} },
    } as unknown as OpenClawPluginApi;
    const router = {
      squadFor: (agentId?: string) =>
        agentId ? squads.find((s) => s.coordinator.id === agentId || s.specialists.some((l) => l.id === agentId)) ?? null : null,
      squadIds: () => squads.map((s) => s.id),
    };
    registerEphemeralSpawnHook(api, {
      router,
      readHostConfig: () => hostConfig,
      listManifests: () => squads,
      squadsForProfile: (id) => squads.filter((s) => s.ephemerals.some((e) => e.id === id)),
    });
    return hooks;
  }

  it("subscribes to before_tool_call", () => {
    expect([...harness([manifest()]).keys()]).toEqual(["before_tool_call"]);
  });

  it.each([undefined, "research"])("requires reapplied permissions for direct and labelled spawns (domain %s)", (domain) => {
    const original = manifest([{ ...scout, domain, isolation: "backing", tools: { allow: ["read", "exec"] } }]);
    const revised = manifest([{ ...scout, domain }]);
    const config = provision([original]);
    const handler = harness([revised], config).get("before_tool_call")!;
    const caller = { agentId: "member-one" };
    const agentId = "squad-alpha-eph-scout";
    const events = [
      { toolName: "sessions_spawn", params: { label: "eph:scout" } },
      { toolName: "sessions_spawn", params: { agentId } },
      { toolName: "sessions_create", params: { agentId } },
    ];
    for (const event of events) {
      expect(handler(event, caller)).toMatchObject({ block: true, blockReason: expect.stringContaining("clawsquads up") });
    }
    applyBackingConfig(config, listEphemeralBackings(revised), { sandbox: revised.sandbox });
    expect(handler(events[0]!, caller)?.params).toMatchObject({ agentId });
    expect(handler(events[1]!, caller)).toBeUndefined();
    expect(handler(events[2]!, caller)).toBeUndefined();
  });

  it("ignores tools that are not a spawn", () => {
    const handler = harness([manifest()]).get("before_tool_call")!;
    expect(
      handler({ toolName: "read_file", params: { label: "eph:scout" } }, { agentId: "member-one" }),
    ).toBeUndefined();
  });

  it("checks independent sessions against the same local routing policy without rewriting their titles", async () => {
    const squad = manifest();
    const handler = harness([squad]).get("before_tool_call")!;
    const session = { toolName: "sessions_create", params: { label: "eph:scout", model: "cloud/override" } };
    expect(handler(session, { agentId: "member-one" })).toBeUndefined();
    squad.modelRouting = "local-only";
    expect(await handler(session, { agentId: "member-one" })).toMatchObject({
      block: true, blockReason: "Local model verification is unavailable.",
    });
    expect(session.params.label).toBe("eph:scout");
  });

  it("enforces local-only routing when a non-squad caller targets a local-only squad member", async () => {
    const squad = manifest();
    squad.modelRouting = "local-only";
    const handler = harness([squad]).get("before_tool_call")!;
    for (const toolName of ["sessions_spawn", "sessions_create"]) {
      expect(await handler({ toolName, params: { agentId: "member-one", model: "cloud/override" } }, { agentId: "main" })).toMatchObject({
        block: true,
        blockReason: "Local model verification is unavailable.",
      });
    }
    const open = manifest();
    const openHandler = harness([open]).get("before_tool_call")!;
    expect(openHandler({ toolName: "sessions_spawn", params: { agentId: "member-one", model: "cloud/override" } }, { agentId: "main" })).toBeUndefined();
  });

  it("checks ownership before a direct independent session can use private notes", () => {
    const squad = manifest([{ ...scout, owner: "member-one", memory: "private",
      tools: { allow: ["memory_search", "memory_get", "write"] } }]);
    squad.sandbox = { enabled: true, backend: "openshell" };
    const handler = harness([squad]).get("before_tool_call")!;
    expect(handler({ toolName: "sessions_create", params: { agentId: "squad-alpha-eph-scout" } },
      { agentId: "other" })).toMatchObject({ block: true, blockReason: expect.stringContaining("member-one") });
  });

  it("refuses both direct and profile spawns when a standing member has two squad owners", () => {
    const first = manifest();
    const second = { ...manifest(), id: "squad-beta" };
    const handler = harness([first, second]).get("before_tool_call")!;
    const conflict = { block: true, blockReason: expect.stringContaining("Multiple squad roles claim OpenClaw agent member-one") };
    expect(handler({ toolName: "sessions_create", params: { agentId: "member-one" } }, { agentId: "other" })).toMatchObject(conflict);
    expect(handler({ toolName: "sessions_spawn", params: { label: "eph:scout" } }, { agentId: "member-one" })).toMatchObject(conflict);
  });

  it("rewrites params for a labelled spawn", () => {
    const handler = harness([manifest()]).get("before_tool_call")!;
    const result = handler(
      { toolName: SPAWN_TOOL_NAME, params: { label: `${PROFILE_LABEL_PREFIX}scout` } },
      { agentId: "member-one" },
    );
    expect(result?.params).toMatchObject({ model: "anthropic/sonnet-4.6", label: "scout" });
  });

  it("blocks a spawn naming an unknown profile", () => {
    const handler = harness([manifest()]).get("before_tool_call")!;
    const result = handler(
      { toolName: SPAWN_TOOL_NAME, params: { label: "eph:ghost" } },
      { agentId: "member-one" },
    );
    expect(result?.block).toBe(true);
    expect(result?.blockReason).toContain("ghost");
  });

  it("picks up a manifest that changed after registration", () => {
    let squads: SquadManifest[] = [];
    const hooks = new Map<string, Handler>();
    const api = {
      on(name: string, handler: Handler) {
        hooks.set(name, handler);
      },
      logger: { info() {}, warn() {}, error() {}, debug() {} },
    } as unknown as OpenClawPluginApi;
    const router = {
      squadFor: (agentId?: string) =>
        agentId ? squads.find((s) => s.coordinator.id === agentId || s.specialists.some((l) => l.id === agentId)) ?? null : null,
      squadIds: () => squads.map((s) => s.id),
    };
    registerEphemeralSpawnHook(api, {
      router,
      readHostConfig: () => provision(squads),
      listManifests: () => squads,
      squadsForProfile: (id) => squads.filter((s) => s.ephemerals.some((e) => e.id === id)),
    });
    const handler = hooks.get("before_tool_call")!;

    expect(
      handler({ toolName: SPAWN_TOOL_NAME, params: { label: "eph:scout" } }, { agentId: "member-one" })?.block,
    ).toBe(true);
    squads = [manifest()];
    expect(
      handler({ toolName: SPAWN_TOOL_NAME, params: { label: "eph:scout" } }, { agentId: "member-one" })?.params,
    ).toMatchObject({ model: "anthropic/sonnet-4.6" });
  });

  it("a non-member spawner gets the one squad that declares the profile, and is refused when two do", () => {
    const alpha = manifest();
    const beta = { ...manifest(), id: "squad-beta", coordinator: { ...manifest().coordinator, id: "b-one" }, specialists: [] } as SquadManifest;
    const one = harness([alpha]).get("before_tool_call")!;
    expect(one({ toolName: SPAWN_TOOL_NAME, params: { label: "eph:scout" } }, { agentId: "outsider" })?.params).toMatchObject({ label: "scout" });
    const two = harness([alpha, beta]).get("before_tool_call")!;
    const result = two({ toolName: SPAWN_TOOL_NAME, params: { label: "eph:scout" } }, { agentId: "outsider" });
    expect(result?.block).toBe(true);
    expect(result?.blockReason).toContain("squad-alpha");
    expect(result?.blockReason).toContain("squad-beta");
  });

  it("a member's own squad wins even when another squad declares the same profile", () => {
    const alpha = manifest();
    const beta = { ...manifest(), id: "squad-beta", coordinator: { ...manifest().coordinator, id: "b-one" }, specialists: [], ephemerals: [{ id: "scout", purpose: "beta", model: "acme/beta" }] } as SquadManifest;
    const handler = harness([alpha, beta]).get("before_tool_call")!;
    expect(handler({ toolName: SPAWN_TOOL_NAME, params: { label: "eph:scout" } }, { agentId: "b-one" })?.params).toMatchObject({ model: "acme/beta" });
  });

  it("allows an ephemeral profile without model to inherit host default, and checks reserved models only when configured", () => {
    const openProfile = manifest([{ id: "quick", purpose: "Inherit host default model" }]);
    const handler = harness([openProfile]).get("before_tool_call")!;
    const allowed = handler(
      { toolName: SPAWN_TOOL_NAME, params: { label: "eph:quick", task: "Check status" } },
      { agentId: "member-one" },
    );
    expect(allowed?.block).toBeUndefined();
    expect(allowed?.params).toMatchObject({ label: "quick" });
    expect(allowed?.params).not.toHaveProperty("model");

    // When reservedLaneModels is configured, omitted model checks inherited subagents.model, fallbacks,
    // agent primary, non-native routes, and fails closed when no verifiable model exists.
    const makeReservedHandler = (hostConfig: unknown, reservedLaneModels: readonly string[] = ["acme/reserved-flagship"]) => {
      const hooks = new Map<string, Handler>();
      const api = {
        on(name: string, fn: Handler) {
          hooks.set(name, fn);
        },
        logger: { info() {}, warn() {}, error() {}, debug() {} },
      } as unknown as OpenClawPluginApi;
      registerEphemeralSpawnHook(api, {
        router: { squadFor: (id?: string) => (id === "member-one" ? openProfile : null), squadIds: () => [openProfile.id] },
        readHostConfig: () => hostConfig,
        reservedLaneModels,
        listManifests: () => [openProfile],
        squadsForProfile: () => [openProfile],
      });
      return hooks.get("before_tool_call")!;
    };
    const spawn = (hostConfig: unknown, params: Record<string, unknown> = {}, ctx?: { agentId?: string }) =>
      makeReservedHandler(hostConfig)({ toolName: SPAWN_TOOL_NAME, params: { label: "eph:quick", task: "Run", ...params } }, ctx);

    // Blocks reserved agent primary.
    expect(spawn({ agents: { entries: { "member-one": { model: "acme/reserved-flagship" } } } }, {}, { agentId: "member-one" }))
      .toMatchObject({ block: true, blockReason: expect.stringContaining("reserved") });
    // Blocks reserved agent subagents.model even when agent primary is non-reserved.
    expect(spawn({
      agents: { entries: { "member-one": { model: "acme/fast-worker", subagents: { model: "acme/reserved-flagship" } } } },
    }, {}, { agentId: "member-one" })).toMatchObject({ block: true, blockReason: expect.stringContaining("reserved") });
    // Blocks reserved defaults.subagents.model even when agent primary is non-reserved.
    expect(spawn({
      agents: {
        defaults: { subagents: { model: "acme/reserved-flagship" } },
        entries: { "member-one": { model: "acme/fast-worker" } },
      },
    }, {}, { agentId: "member-one" })).toMatchObject({ block: true, blockReason: expect.stringContaining("reserved") });
    // Blocks reserved subagents.model.fallbacks (both explicit primary and fallback-only per-agent override).
    expect(spawn({
      agents: {
        entries: {
          "member-one": {
            model: "acme/fast-worker",
            subagents: { model: { primary: "acme/fast-worker", fallbacks: ["acme/reserved-flagship"] } },
          },
        },
      },
    }, {}, { agentId: "member-one" })).toMatchObject({ block: true, blockReason: expect.stringContaining("reserved") });
    expect(spawn({
      agents: {
        defaults: { subagents: { model: "acme/fast-worker" } },
        entries: {
          "member-one": {
            model: "acme/fast-worker",
            subagents: { model: { fallbacks: ["acme/reserved-flagship"] } },
          },
        },
      },
    }, {}, { agentId: "member-one" })).toMatchObject({ block: true, blockReason: expect.stringContaining("reserved") });
    // Blocks non-native ACP or remote placement even when target has no configured model.
    const acpProfile = manifest([{ id: "quick", purpose: "ACP lane", runtime: "acp" }]);
    const acpHooks = new Map<string, Handler>();
    registerEphemeralSpawnHook(
      { on: (n: string, fn: Handler) => acpHooks.set(n, fn), logger: { info() {}, warn() {}, error() {}, debug() {} } } as unknown as OpenClawPluginApi,
      {
        router: { squadFor: () => acpProfile, squadIds: () => [acpProfile.id] },
        readHostConfig: () => ({ agents: { entries: { "member-one": {} } } }),
        reservedLaneModels: ["acme/reserved-flagship"],
        listManifests: () => [acpProfile],
        squadsForProfile: () => [acpProfile],
      },
    );
    expect(acpHooks.get("before_tool_call")!({ toolName: SPAWN_TOOL_NAME, params: { label: "eph:quick", runtime: "acp" } }, { agentId: "member-one" }))
      .toMatchObject({ block: true, blockReason: expect.stringContaining("outside the native Gateway route") });
    expect(spawn({ agents: { entries: { "member-one": {} } } }, { placement: { kind: "remote" } }, { agentId: "member-one" }))
      .toMatchObject({ block: true, blockReason: expect.stringContaining("outside the native Gateway route") });
    // Fails closed when target is missing or has no configured model.
    expect(spawn({ agents: { entries: {} } }, {}, {})).toMatchObject({ block: true, blockReason: expect.stringContaining("inherited default model") });
    expect(spawn({ agents: { entries: { "member-one": {} } } }, {}, { agentId: "member-one" }))
      .toMatchObject({ block: true, blockReason: expect.stringContaining("inherited default model") });
    // Allows non-reserved subagents.model or agent primary.
    expect(spawn({
      agents: { entries: { "member-one": { model: "acme/reserved-flagship", subagents: { model: "acme/fast-worker" } } } },
    }, {}, { agentId: "member-one" })?.params).not.toHaveProperty("model");
    expect(spawn({ agents: { entries: { "member-one": { model: "acme/fast-worker" } } } }, {}, { agentId: "member-one" })?.params)
      .toMatchObject({ label: "quick", model: "acme/fast-worker" });
    // With reservedLaneModels empty, omitted model stays allowed even without configured model.
    expect(makeReservedHandler({ agents: { entries: { "member-one": {} } } }, [])(
      { toolName: SPAWN_TOOL_NAME, params: { label: "eph:quick", task: "Run" } },
      { agentId: "member-one" },
    )?.params).toMatchObject({ label: "quick" });
  });
});
