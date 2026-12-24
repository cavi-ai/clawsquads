import { describe, expect, it } from "vitest";
import type { ClawCommandResult } from "../../../src/runners/claws-add-runner.js";
import {
  buildCatalog,
  CATALOG_MAX_STALE_TTLS,
  createCatalogCache,
  createHostModelsCache,
} from "../../../src/control-ui/data/catalog.js";
import { loadCatalogModels } from "../../../src/host/catalog/host-catalog.js";
import type { Archetype } from "../../../src/control-ui/data/archetypes.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";
import { manifest, baseOptions, ok, cfgUnset, fail, runner, defaultsUnset, modelsDoc, deferred, settledOrPending } from "../../helpers/catalog-fixtures.js";

const cfgOk = (value: unknown): ClawCommandResult => ({ code: 0, stdout: JSON.stringify(value), stderr: "" });

describe("buildCatalog", () => {
  it("every source ok with no manifest, models sorted (available desc, configured desc, name asc) with isDefault flagged", async () => {
    const r = runner({
      "agents list": ok([{ id: "atlas" }]),
      "models list": ok({
        models: [
          { key: "m1", name: "Model One", available: true, local: false, tags: ["configured"], input: "text+image", contextWindow: 64000 },
          { key: "m2", name: "Model Two", available: false, local: true, tags: [] },
          { key: "m3", name: "Model Three", available: null, local: null, tags: ["configured"] },
        ],
      }),
      "skills list": ok({ skills: [] }),
      ...defaultsUnset,
      "config get agents.defaults.model": cfgOk({ primary: "m2" }),
    });
    const catalog = await buildCatalog(baseOptions(), { run: r.run, archetypes: async () => [], now: () => 42 });
    expect(catalog.at).toBe(42);
    expect(catalog.models.ok).toBe(true);
    if (!catalog.models.ok) throw new Error("unreachable");
    expect(catalog.models.data).toEqual([
      { key: "m1", name: "Model One", available: true, local: false, configured: true, isDefault: false, input: "text+image", contextWindow: 64000 },
      { key: "m3", name: "Model Three", available: null, local: null, configured: true, isDefault: false },
      { key: "m2", name: "Model Two", available: false, local: true, configured: false, isDefault: true },
    ]);
    expect(catalog.agents).toMatchObject({ ok: true, data: [{ id: "atlas", name: "atlas" }] });
    expect(catalog.skills).toMatchObject({ ok: true, data: { agent: "atlas", list: [] } });
    expect(catalog.sandbox).toMatchObject({ ok: true, data: {} });
  });

  it("agents get `inSquad` from squadMembers, sorted by name", async () => {
    const r = runner({
      "agents list": ok([
        { id: "ranger" },
        { id: "atlas", identityName: "Atlas" },
        { id: "vale" },
      ]),
      "models list": ok({ models: [] }),
      "skills list": ok({ skills: [] }),
      ...defaultsUnset,
    });
    const catalog = await buildCatalog(
      baseOptions({ squadMembers: { "squad-a": ["atlas", "vale"] } }),
      { run: r.run, archetypes: async () => [] },
    );
    expect(catalog.agents).toMatchObject({
      ok: true,
      data: [
        { id: "atlas", name: "Atlas", inSquad: "squad-a" },
        { id: "ranger", name: "ranger" },
        { id: "vale", name: "vale", inSquad: "squad-a" },
      ],
    });
    expect(catalog.agents.ok && catalog.agents.data[1]!.inSquad).toBeUndefined();
  });

  it("agents carry proposer access when readHostConfig is given", async () => {
    const r = runner({ "agents list": ok([{ id: "atlas" }]), "models list": ok({ models: [] }), "skills list": ok({ skills: [] }), ...defaultsUnset });
    const catalog = await buildCatalog(baseOptions(), {
      run: r.run,
      archetypes: async () => [],
      readHostConfig: () => ({ agents: { entries: { atlas: { tools: { profile: "coding" } } } } }),
    });
    expect(catalog.agents).toMatchObject({ ok: true, data: [{ id: "atlas", proposer: { ready: false } }] });
  });

  it("skills: reads the manifest coordinator when the host roster knows it", async () => {
    const r = runner({
      "agents list": ok([{ id: "atlas" }, { id: "vale" }]),
      "models list": ok({ models: [] }),
      "skills list": (args) => ok({ skills: args.includes("atlas") ? [{ name: "coordinator-skill", eligible: true }] : [] }),
      ...defaultsUnset,
    });
    const catalog = await buildCatalog(baseOptions({ manifest: manifest() }), { run: r.run, archetypes: async () => [] });
    expect(catalog.skills).toMatchObject({ ok: true, data: { agent: "atlas", list: [{ name: "coordinator-skill", eligible: true }] } });
  });

  it("skills: falls back to the first host agent when the coordinator is unknown to the roster", async () => {
    const r = runner({
      "agents list": ok([{ id: "someone-else" }]),
      "models list": ok({ models: [] }),
      "skills list": (args) => ok({ skills: args.includes("someone-else") ? [{ name: "s", eligible: false }] : [] }),
      ...defaultsUnset,
    });
    const catalog = await buildCatalog(baseOptions({ manifest: manifest() }), { run: r.run, archetypes: async () => [] });
    expect(catalog.skills).toMatchObject({ ok: true, data: { agent: "someone-else" } });
  });

  it("skills: no host agent at all -> ok:false with 'no agent to list skills for'", async () => {
    const r = runner({
      "agents list": ok([]),
      "models list": ok({ models: [] }),
      ...defaultsUnset,
    });
    const catalog = await buildCatalog(baseOptions(), { run: r.run, archetypes: async () => [] });
    expect(catalog.skills).toMatchObject({ ok: false, reason: "no agent to list skills for" });
  });

  it("skills: carries source/bundled/workspaceDir through when the CLI sends them", async () => {
    const r = runner({
      "agents list": ok([{ id: "atlas" }]),
      "models list": ok({ models: [] }),
      "skills list": ok({
        workspaceDir: "/home/atlas/workspace",
        skills: [{ name: "custom-thing", eligible: true, source: "openclaw-workspace", bundled: false }],
      }),
      ...defaultsUnset,
    });
    const catalog = await buildCatalog(baseOptions(), { run: r.run, archetypes: async () => [] });
    expect(catalog.skills).toMatchObject({
      ok: true,
      data: {
        agent: "atlas",
        workspaceDir: "/home/atlas/workspace",
        list: [{ name: "custom-thing", eligible: true, source: "openclaw-workspace", bundled: false }],
      },
    });
  });

  it("skills: omits source/bundled/workspaceDir cleanly when the CLI does not send them", async () => {
    const r = runner({
      "agents list": ok([{ id: "atlas" }]),
      "models list": ok({ models: [] }),
      "skills list": ok({ skills: [{ name: "plain-skill", eligible: true }] }),
      ...defaultsUnset,
    });
    const catalog = await buildCatalog(baseOptions(), { run: r.run, archetypes: async () => [] });
    expect(catalog.skills.ok).toBe(true);
    if (!catalog.skills.ok) throw new Error("unreachable");
    expect("workspaceDir" in catalog.skills.data).toBe(false);
    const [skill] = catalog.skills.data.list;
    expect(skill).toEqual({ name: "plain-skill", eligible: true });
    expect("source" in skill!).toBe(false);
    expect("bundled" in skill!).toBe(false);
  });

  it("skills sorts eligible first, then by name", async () => {
    const r = runner({
      "agents list": ok([{ id: "atlas" }]),
      "models list": ok({ models: [] }),
      "skills list": ok({ skills: [{ name: "zeta", eligible: false }, { name: "alpha", eligible: true }, { name: "beta", eligible: true }] }),
      ...defaultsUnset,
    });
    const catalog = await buildCatalog(baseOptions(), { run: r.run, archetypes: async () => [] });
    expect(catalog.skills).toMatchObject({
      ok: true,
      data: { list: [{ name: "alpha" }, { name: "beta" }, { name: "zeta" }] },
    });
  });

  it("sandbox reports partial keys from agents.defaults.{sandbox,model,workspace}", async () => {
    const r = runner({
      "agents list": ok([]),
      "models list": ok({ models: [] }),
      "config get agents.defaults.sandbox": cfgOk({ image: "node:20" }),
      "config get agents.defaults.model": cfgOk({ primary: "anthropic/claude" }),
      "config get agents.defaults.workspace": cfgUnset("agents.defaults.workspace"),
      "config get plugins.entries.openshell": cfgUnset("plugins.entries.openshell"),
    });
    const catalog = await buildCatalog(baseOptions(), { run: r.run, archetypes: async () => [] });
    expect(catalog.sandbox).toMatchObject({ ok: true, data: { image: "node:20", backend: "docker", openshell: { enabled: false }, defaultModel: "anthropic/claude" } });
    expect(catalog.sandbox.ok && "network" in catalog.sandbox.data).toBe(false);
    expect(catalog.sandbox.ok && "workspace" in catalog.sandbox.data).toBe(false);
  });

  it("sandbox reports the gateway's backend and whether its OpenShell plugin is enabled", async () => {
    const r = runner({
      "agents list": ok([]),
      "models list": ok({ models: [] }),
      "config get agents.defaults.sandbox": cfgOk({ backend: " openshell ", image: "node:20" }),
      "config get agents.defaults.model": cfgUnset("agents.defaults.model"),
      "config get agents.defaults.workspace": cfgUnset("agents.defaults.workspace"),
      "config get plugins.entries.openshell": cfgOk({ enabled: true, config: {} }),
    });
    const catalog = await buildCatalog(baseOptions(), { run: r.run, archetypes: async () => [] });
    expect(catalog.sandbox).toMatchObject({ ok: true, data: { backend: "openshell", openshell: { enabled: true } } });
  });

  it("a failing `models list` leaves agents/skills/sandbox ok, with models carrying the reason", async () => {
    const r = runner({
      "agents list": ok([{ id: "atlas" }]),
      "models list": fail("models list exploded"),
      "skills list": ok({ skills: [] }),
      ...defaultsUnset,
    });
    const catalog = await buildCatalog(baseOptions(), { run: r.run, archetypes: async () => [] });
    expect(catalog.models).toMatchObject({ ok: false, reason: "models list exploded" });
    expect(catalog.agents.ok).toBe(true);
    expect(catalog.skills.ok).toBe(true);
    expect(catalog.sandbox.ok).toBe(true);
  });

  it("preserves unresolved availability and locality", async () => {
    const r = runner({
      "agents list": ok([]),
      "models list": ok({ models: [{ key: "m1", name: "M1", available: null, local: null, tags: [] }] }),
      ...defaultsUnset,
    });
    const catalog = await buildCatalog(baseOptions(), { run: r.run, archetypes: async () => [] });
    expect(catalog.models).toMatchObject({ ok: true, data: [{ key: "m1", available: null, local: null }] });
  });

  it("roles: unique specialist-archetype role strings, in archetype order; domains: manifest specialists + preset specialists, unique and sorted", async () => {
    const archetypes: Archetype[] = [
      { key: "a:specialist:0", tier: "specialist", role: "planner", domain: "delivery", source: "a" },
      { key: "a:specialist:1", tier: "specialist", role: "planner", domain: "ops", source: "a" },
      { key: "b:specialist:0", tier: "specialist", role: "builder", domain: "ops", source: "b" },
      { key: "b:ephemeral:0", tier: "ephemeral", purpose: "scout", source: "b" },
      { key: "custom:specialist", tier: "specialist", source: "custom" },
    ];
    const r = runner({ "agents list": ok([]), "models list": ok({ models: [] }), ...defaultsUnset });
    const catalog = await buildCatalog(baseOptions({ manifest: manifest() }), { run: r.run, archetypes: async () => archetypes });
    expect(catalog.roles).toEqual(["planner", "builder"]);
    expect(catalog.domains).toEqual(["delivery", "ops"]);
  });

  it("domains from an unconfigured install come only from the archetypes", async () => {
    const archetypes: Archetype[] = [{ key: "a:specialist:0", tier: "specialist", domain: "ops", source: "a" }];
    const r = runner({ "agents list": ok([]), "models list": ok({ models: [] }), ...defaultsUnset });
    const catalog = await buildCatalog(baseOptions(), { run: r.run, archetypes: async () => archetypes });
    expect(catalog.domains).toEqual(["ops"]);
  });

  it("never throws: a broken archetypes loader degrades to no roles/domains from presets", async () => {
    const r = runner({ "agents list": ok([]), "models list": ok({ models: [] }), ...defaultsUnset });
    const catalog = await buildCatalog(baseOptions(), { run: r.run, archetypes: async () => { throw new Error("boom"); } });
    expect(catalog.roles).toEqual([]);
    expect(catalog.domains).toEqual([]);
  });
});

describe("buildCatalog: scanWorkspaceSkills", () => {
  function manifestWithEphemeralSkills(skillNames: string[]): SquadManifest {
    const r = parseSquadManifest({
      schemaVersion: 1, id: "squad-a", sharedDir: "/s/shared", privateRoot: "/s/private",
      coordinator: { id: "atlas" }, specialists: [],
      ephemerals: [{ id: "scout", purpose: "scouts things", skills: skillNames }],
    });
    if (!r.ok) throw new Error(r.errors.join("; "));
    return r.manifest;
  }

  const workspaceSkills = (extra: Record<string, unknown>[] = []) =>
    ok({
      workspaceDir: "/ws",
      skills: [
        { name: "chain-auditor", description: "Smart contract engineering for the ticketing platform.", emoji: "⚙️", eligible: true, source: "openclaw-workspace" },
        ...extra,
      ],
    });

  // The skills source falls back to the first host agent when the coordinator is not on the
  // gateway. That fallback is right for the ADD wizard's checkbox list and wrong for this scan.
  it("refuses to scan when the host answered for an agent other than the squad's coordinator", async () => {
    const r = runner({
      "agents list": ok([{ id: "nova" }]),
      "models list": ok({ models: [] }),
      "skills list": ok({
        workspaceDir: "/marketing",
        skills: [{ name: "trend-oracle", description: "reads trends", eligible: true, source: "openclaw-workspace" }],
      }),
      ...defaultsUnset,
    });
    const readSkillFile = async () => "## Identity\n";
    const catalog = await buildCatalog(
      // coordinator "atlas" is not in the host roster, so the skills source answered for nova
      baseOptions({ manifest: manifestWithEphemeralSkills([]) }),
      { run: r.run, archetypes: async () => [], readSkillFile },
    );
    expect(catalog.scanWorkspaceSkills.ok).toBe(false);
    const reason = catalog.scanWorkspaceSkills.ok ? "" : catalog.scanWorkspaceSkills.reason;
    expect(reason).toContain("atlas");
    expect(reason).toContain("nova");
    // and it must offer nothing rather than another agent's specialists
    expect(JSON.stringify(catalog.scanWorkspaceSkills)).not.toContain("trend-oracle");
  });

  it("a persona body classifies agent and yields a well-formed proposed ephemeral", async () => {
    const r = runner({
      "agents list": ok([{ id: "atlas" }]),
      "models list": ok({ models: [] }),
      "skills list": workspaceSkills(),
      ...defaultsUnset,
    });
    const readSkillFile = async (dir: string, name: string) =>
      dir === "/ws" && name === "chain-auditor" ? "## Identity\n" : undefined;
    const catalog = await buildCatalog(baseOptions(), { run: r.run, archetypes: async () => [], readSkillFile });
    expect(catalog.scanWorkspaceSkills).toMatchObject({
      ok: true,
      data: [
        {
          name: "chain-auditor",
          description: "Smart contract engineering for the ticketing platform.",
          emoji: "⚙️",
          shape: "agent",
          proposedEphemeral: {
            id: "chain-auditor",
            purpose: "Smart contract engineering for the ticketing platform.",
            skills: ["chain-auditor"],
          },
        },
      ],
    });
    expect(catalog.scanWorkspaceSkills.ok && catalog.scanWorkspaceSkills.data[0]!.signals.length).toBeGreaterThan(0);
  });

  it("a procedure body classifies tool", async () => {
    const r = runner({
      "agents list": ok([{ id: "atlas" }]),
      "models list": ok({ models: [] }),
      "skills list": workspaceSkills(),
      ...defaultsUnset,
    });
    const readSkillFile = async () => "## Trigger\nUse for repo triage.\n";
    const catalog = await buildCatalog(baseOptions(), { run: r.run, archetypes: async () => [], readSkillFile });
    expect(catalog.scanWorkspaceSkills).toMatchObject({ ok: true, data: [{ name: "chain-auditor", shape: "tool" }] });
  });

  it("a missing file is unsure with a reason", async () => {
    const r = runner({
      "agents list": ok([{ id: "atlas" }]),
      "models list": ok({ models: [] }),
      "skills list": workspaceSkills(),
      ...defaultsUnset,
    });
    const readSkillFile = async () => undefined;
    const catalog = await buildCatalog(baseOptions(), { run: r.run, archetypes: async () => [], readSkillFile });
    expect(catalog.scanWorkspaceSkills.ok).toBe(true);
    if (!catalog.scanWorkspaceSkills.ok) throw new Error("unreachable");
    const [candidate] = catalog.scanWorkspaceSkills.data;
    expect(candidate?.shape).toBe("unsure");
    expect(candidate?.signals[0]).toMatch(/no SKILL\.md found/);
  });

  it("an already-declared skill is excluded", async () => {
    const r = runner({
      "agents list": ok([{ id: "atlas" }]),
      "models list": ok({ models: [] }),
      "skills list": workspaceSkills([
        { name: "frontend-lead", description: "Frontend work.", eligible: true, source: "openclaw-workspace" },
      ]),
      ...defaultsUnset,
    });
    const readSkillFile = async () => "## Trigger\n";
    const catalog = await buildCatalog(
      baseOptions({ manifest: manifestWithEphemeralSkills(["chain-auditor"]) }),
      { run: r.run, archetypes: async () => [], readSkillFile },
    );
    expect(catalog.scanWorkspaceSkills).toMatchObject({ ok: true, data: [{ name: "frontend-lead" }] });
    expect(catalog.scanWorkspaceSkills.ok && catalog.scanWorkspaceSkills.data.some((c) => c.name === "chain-auditor")).toBe(false);
  });

  it("the coordinator's own skill is excluded", async () => {
    const r = runner({
      "agents list": ok([{ id: "atlas" }]),
      "models list": ok({ models: [] }),
      "skills list": workspaceSkills([
        { name: "atlas", description: "Atlas is the coordinator itself.", eligible: true, source: "openclaw-workspace" },
      ]),
      ...defaultsUnset,
    });
    const readSkillFile = async () => "## Trigger\n";
    const catalog = await buildCatalog(baseOptions({ manifest: manifest() }), { run: r.run, archetypes: async () => [], readSkillFile });
    expect(catalog.scanWorkspaceSkills.ok && catalog.scanWorkspaceSkills.data.some((c) => c.name === "atlas")).toBe(false);
  });

  it("a name that would escape workspaceDir is refused", async () => {
    const r = runner({
      "agents list": ok([{ id: "atlas" }]),
      "models list": ok({ models: [] }),
      "skills list": workspaceSkills([
        { name: "../../etc/evil", description: "not a real skill", eligible: true, source: "openclaw-workspace" },
      ]),
      ...defaultsUnset,
    });
    const readCalls: string[] = [];
    const readSkillFile = async (_dir: string, name: string) => {
      readCalls.push(name);
      return "## Trigger\n";
    };
    const catalog = await buildCatalog(baseOptions(), { run: r.run, archetypes: async () => [], readSkillFile });
    expect(catalog.scanWorkspaceSkills.ok).toBe(true);
    if (!catalog.scanWorkspaceSkills.ok) throw new Error("unreachable");
    const evil = catalog.scanWorkspaceSkills.data.find((c) => c.name === "../../etc/evil");
    expect(evil?.shape).toBe("unsure");
    expect(evil?.signals[0]).toMatch(/escape the workspace directory/);
    expect(readCalls.includes("../../etc/evil")).toBe(false);
  });

  it("a failed skills call degrades this source without breaking the rest of the catalog", async () => {
    const r = runner({
      "agents list": ok([{ id: "atlas" }]),
      "models list": ok({ models: [] }),
      "skills list": fail("skills list exploded"),
      ...defaultsUnset,
    });
    const catalog = await buildCatalog(baseOptions(), { run: r.run, archetypes: async () => [] });
    expect(catalog.scanWorkspaceSkills).toMatchObject({ ok: false, reason: "skills list exploded" });
    expect(catalog.agents.ok).toBe(true);
    expect(catalog.models.ok).toBe(true);
    expect(catalog.sandbox.ok).toBe(true);
  });
});

describe("createCatalogCache", () => {
  it("serves the same build within the TTL, rebuilds after it, and keeps keys independent", async () => {
    let time = 0;
    let calls = 0;
    const cache = createCatalogCache(
      100,
      async (key) => { calls += 1; return { at: time, key } as unknown as Awaited<ReturnType<typeof buildCatalog>>; },
      () => time,
    );
    const first = await cache.get("a");
    expect(calls).toBe(1);
    time = 50;
    const second = await cache.get("a");
    expect(calls).toBe(1);
    expect(second).toBe(first);
    time = 150;
    await cache.get("a");
    expect(calls).toBe(2);
    await cache.get("b");
    expect(calls).toBe(3);
  });

  it("serves a good catalog stale for at most CATALOG_MAX_STALE_TTLS TTLs while rebuilds fail, then surfaces the failure", async () => {
    let time = 0;
    let calls = 0;
    const cache = createCatalogCache(
      100,
      async (key) => {
        calls += 1;
        if (calls > 1) throw new Error("host down");
        return { key } as unknown as Awaited<ReturnType<typeof buildCatalog>>;
      },
      () => time,
    );
    const good = await cache.get("a");
    time = 100 * CATALOG_MAX_STALE_TTLS - 1;
    expect(await cache.get("a")).toBe(good);
    time = 100 * CATALOG_MAX_STALE_TTLS;
    await expect(cache.get("a")).rejects.toThrow("host down");
  });
});

/** Records `unhandledRejection` events for the body of one test, then removes the listener. */
async function withUnhandledRejections(work: (unhandled: unknown[]) => Promise<void>): Promise<void> {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on("unhandledRejection", onUnhandled);
  try {
    await work(unhandled);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
}

describe("host CLI rejections stay on the promise the caller awaits", () => {
  it("a rejected models list while the defaults read is still pending rejects loadCatalogModels and emits no unhandledRejection", async () => {
    await withUnhandledRejections(async (unhandled) => {
      const defaults = deferred<{ primary?: unknown } | undefined>();
      let modelReads = 0;
      const r = runner({
        "models list": () => {
          modelReads += 1;
          return fail("ChatMetadataSnapshotUnavailableError");
        },
      });
      const pending = loadCatalogModels(r.run, defaults.promise);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(modelReads).toBe(0);
      expect(unhandled).toEqual([]);
      expect(await settledOrPending(pending)).toBe("pending");

      defaults.resolve(undefined);
      await expect(pending).rejects.toThrow("ChatMetadataSnapshotUnavailableError");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(modelReads).toBe(1);
      expect(unhandled).toEqual([]);
    });
  });

  it("the host-models cache turns that rejection into a degraded catalog, with no unhandledRejection", async () => {
    await withUnhandledRejections(async (unhandled) => {
      const defaults = deferred<ClawCommandResult>();
      let modelReads = 0;
      const r = runner({
        "models list": () => {
          modelReads += 1;
          return fail("ChatMetadataSnapshotUnavailableError");
        },
        "config get agents.defaults.model": () => defaults.promise,
      });
      const cache = createHostModelsCache(100, () => loadCatalogModels(r.run));
      const pending = cache.get();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(modelReads).toBe(0);
      expect(unhandled).toEqual([]);
      expect(await settledOrPending(pending)).toBe("pending");

      defaults.resolve(cfgUnset("agents.defaults.model"));
      await expect(pending).resolves.toMatchObject({ ok: false, reason: "ChatMetadataSnapshotUnavailableError" });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(modelReads).toBe(1);
      expect(unhandled).toEqual([]);
    });
  });

  it("a rejected agents list while models list is still in flight fails the agents source and emits no unhandledRejection", async () => {
    await withUnhandledRejections(async (unhandled) => {
      const modelsGate = deferred<ClawCommandResult>();
      const r = runner({
        "agents list": fail("agents down"),
        "models list": () => modelsGate.promise,
        "skills list": ok({ skills: [] }),
        ...defaultsUnset,
      });
      const pending = buildCatalog(baseOptions(), { run: r.run, archetypes: async () => [], now: () => 1 });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).toEqual([]);
      expect(await settledOrPending(pending)).toBe("pending");

      modelsGate.resolve(modelsDoc("m1"));
      const catalog = await pending;
      expect(catalog.models.ok).toBe(true);
      expect(catalog.agents).toMatchObject({ ok: false, reason: "agents down" });
      expect(catalog.skills).toMatchObject({ ok: false, reason: "agents down" });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).toEqual([]);
    });
  });
});

describe("buildCatalog: the model list survives a failed default-model read", () => {
  it("models stay ok, with no default flagged, when `config get agents.defaults.model` fails", async () => {
    const r = runner({
      "agents list": ok([{ id: "atlas" }]),
      "models list": modelsDoc("m1", "m2"),
      "skills list": ok({ skills: [] }),
      ...defaultsUnset,
      "config get agents.defaults.model": fail("config read exploded"),
    });
    const catalog = await buildCatalog(baseOptions(), { run: r.run, archetypes: async () => [], now: () => 1 });
    expect(catalog.models.ok).toBe(true);
    if (!catalog.models.ok) throw new Error("unreachable");
    expect(catalog.models.data.map((m) => [m.key, m.isDefault])).toEqual([["m1", false], ["m2", false]]);
  });
});
