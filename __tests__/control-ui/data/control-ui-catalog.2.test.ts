import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildCatalog,
  createCatalogCache,
  createHostModelsCache,
} from "../../../src/control-ui/data/catalog.js";
import { loadCatalogModels } from "../../../src/host/catalog/host-catalog.js";
import { baseOptions, ok, fail, runner, defaultsUnset, modelsDoc, deferred, settledOrPending } from "../../helpers/catalog-fixtures.js";

describe("createHostModelsCache", () => {
  it("waits for the first slow read, then serves the cached list at once while a stale read refreshes in the background", async () => {
    let time = 0;
    const gate = deferred<void>();
    let reads = 0;
    const r = runner({
      "models list": async () => {
        reads += 1;
        if (reads > 1) await gate.promise;
        return reads === 1 ? modelsDoc("m1") : modelsDoc("m1", "m2");
      },
      ...defaultsUnset,
    });
    const cache = createHostModelsCache(100, () => loadCatalogModels(r.run), () => time);
    const first = await cache.get();
    expect(first.ok && first.data.map((m) => m.key)).toEqual(["m1"]);

    time = 150;
    const stale = await settledOrPending(cache.get());
    expect(stale).not.toBe("pending");
    expect(stale !== "pending" && stale.ok && stale.data.map((m) => m.key)).toEqual(["m1"]);
    expect(reads).toBe(2);
    // A second stale get while the refresh is in flight does not start another read.
    await cache.get();
    expect(reads).toBe(2);

    gate.resolve();
    await new Promise((res) => setTimeout(res, 20));
    const refreshed = await cache.get();
    expect(refreshed.ok && refreshed.data.map((m) => m.key)).toEqual(["m1", "m2"]);
  });

  it("keeps the last good list when a later read fails, and retries on the next get", async () => {
    let time = 0;
    let reads = 0;
    const r = runner({
      "models list": () => { reads += 1; return reads === 2 ? fail("timed out") : modelsDoc("m1"); },
      ...defaultsUnset,
    });
    const cache = createHostModelsCache(100, () => loadCatalogModels(r.run), () => time);
    await cache.get();
    time = 150;
    await cache.get();
    await new Promise((res) => setTimeout(res, 20));
    const after = await cache.get();
    expect(after.ok && after.data.map((m) => m.key)).toEqual(["m1"]);
    // The retry's `models list` starts only after its defaults read settles.
    await new Promise((res) => setTimeout(res, 20));
    expect(reads).toBe(3);
  });

  it("does not remember a failed first read", async () => {
    let reads = 0;
    const r = runner({
      "models list": () => { reads += 1; return reads === 1 ? fail("gateway starting") : modelsDoc("m1"); },
      ...defaultsUnset,
    });
    const cache = createHostModelsCache(100, () => loadCatalogModels(r.run));
    const first = await cache.get();
    expect(first).toMatchObject({ ok: false, reason: "gateway starting" });
    const second = await cache.get();
    expect(second.ok && second.data.map((m) => m.key)).toEqual(["m1"]);
  });
});

describe("catalog with a slow `models list` (158 models, seconds per read)", () => {
  it("only the first catalog build waits for models; the rebuild after the TTL serves the cached list", async () => {
    let time = 0;
    const gate = deferred<void>();
    let modelReads = 0;
    const many = Array.from({ length: 158 }, (_, i) => `m${String(i).padStart(3, "0")}`);
    const r = runner({
      "agents list": ok([{ id: "atlas" }]),
      "models list": async () => {
        modelReads += 1;
        if (modelReads > 1) await gate.promise;
        return modelsDoc(...many);
      },
      "skills list": ok({ skills: [] }),
      ...defaultsUnset,
    });
    const hostModels = createHostModelsCache(100, () => loadCatalogModels(r.run), () => time);
    const cache = createCatalogCache(
      100,
      (key) => buildCatalog(baseOptions({ squadMembers: { [key]: [] } }), { run: r.run, archetypes: async () => [], models: () => hostModels.get() }),
      () => time,
    );
    const first = await cache.get("a");
    expect(first.models.ok && first.models.data).toHaveLength(158);

    time = 150;
    const rebuilt = await settledOrPending(cache.get("a"));
    expect(rebuilt).not.toBe("pending");
    if (rebuilt === "pending") throw new Error("unreachable");
    expect(rebuilt.models.ok && rebuilt.models.data).toHaveLength(158);
    gate.resolve();
  });

  it("a catalog built while models failed is served for one TTL, then built again", async () => {
    let reads = 0, time = 0;
    const r = runner({
      "agents list": ok([{ id: "atlas" }]),
      "models list": () => { reads += 1; return reads === 1 ? fail("gateway starting") : modelsDoc("m1"); },
      "skills list": ok({ skills: [] }),
      ...defaultsUnset,
    });
    const hostModels = createHostModelsCache(100, () => loadCatalogModels(r.run), () => time);
    const cache = createCatalogCache(
      100,
      () => buildCatalog(baseOptions(), { run: r.run, archetypes: async () => [], models: () => hostModels.get() }),
      () => time,
    );
    const first = await cache.get("");
    expect(first.models.ok).toBe(false);
    time = 50;
    expect((await cache.get("")).models.ok).toBe(false);
    expect(reads).toBe(1);
    time = 100;
    const second = await cache.get("");
    expect(second.models.ok).toBe(true);
  });
});

// F9d: the real-filesystem default for readSkillFile used to re-walk <workspaceDir>/skills and
// re-read every SKILL.md on every candidate lookup — O(candidates * skills), ~440 reads for
// orion-lead's 22 skills. It now indexes the whole tree once per buildCatalog call and answers
// every candidate from that index, so the SKILL.md read count tracks the number of files on disk,
// never the number of candidates asking about them.
describe("buildCatalog: scanWorkspaceSkills default file reader reads each SKILL.md once per build (F9d)", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    while (tempDirs.length) {
      const dir = tempDirs.pop();
      if (dir) await fs.rm(dir, { recursive: true, force: true });
    }
  });

  async function workspaceWithSkills(count: number): Promise<string> {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-catalog-")));
    tempDirs.push(dir);
    const skillsDir = path.join(dir, "skills");
    await fs.mkdir(skillsDir, { recursive: true });
    for (let i = 0; i < count; i++) {
      const skillDir = path.join(skillsDir, `dir-${i}`);
      await fs.mkdir(skillDir, { recursive: true });
      await fs.writeFile(path.join(skillDir, "SKILL.md"), `---\nname: skill-${i}\ndescription: test skill ${i}\n---\n# Skill ${i}\n`);
    }
    return dir;
  }

  it("costs one directory walk and one read per on-disk skill, not one walk per candidate", async () => {
    const SKILL_COUNT = 6;
    const workspaceDir = await workspaceWithSkills(SKILL_COUNT);
    const allCandidates = Array.from({ length: SKILL_COUNT }, (_, i) => ({
      name: `skill-${i}`,
      eligible: true,
      source: "openclaw-workspace",
    }));

    const buildWithCandidates = async (candidates: unknown[]) => {
      const r = runner({
        "agents list": ok([{ id: "atlas" }]),
        "models list": ok({ models: [] }),
        "skills list": ok({ workspaceDir, skills: candidates }),
        ...defaultsUnset,
      });
      // No readSkillFile override: exercises the real-filesystem default this finding is about.
      return buildCatalog(baseOptions(), { run: r.run, archetypes: async () => [] });
    };

    const readFileSpy = vi.spyOn(fs, "readFile");
    const readdirSpy = vi.spyOn(fs, "readdir");
    const skillMdReadCount = () => readFileSpy.mock.calls.filter((call) => String(call[0]).endsWith("SKILL.md")).length;

    // N=1 candidate.
    const one = await buildWithCandidates([allCandidates[0]!]);
    expect(one.scanWorkspaceSkills).toMatchObject({ ok: true });
    expect(readdirSpy).toHaveBeenCalledTimes(1);
    expect(skillMdReadCount()).toBe(SKILL_COUNT);

    // N=SKILL_COUNT candidates against the same on-disk tree, in a fresh buildCatalog call: still
    // exactly one walk and SKILL_COUNT reads, not SKILL_COUNT*SKILL_COUNT — the read count does not
    // grow with the number of candidates.
    readFileSpy.mockClear();
    readdirSpy.mockClear();
    const many = await buildWithCandidates(allCandidates);
    expect(many.scanWorkspaceSkills.ok).toBe(true);
    if (!many.scanWorkspaceSkills.ok) throw new Error("unreachable");
    expect(many.scanWorkspaceSkills.data).toHaveLength(SKILL_COUNT);
    expect(readdirSpy).toHaveBeenCalledTimes(1);
    expect(skillMdReadCount()).toBe(SKILL_COUNT);
  });

  it("reads agents and sandbox defaults in-process from readHostConfig without spawning agents list or config get", async () => {
    const seen: string[][] = [];
    const run = vi.fn(async (args: string[]) => {
      seen.push(args);
      if (args[0] === "models") return { code: 0, stdout: JSON.stringify({ models: [] }), stderr: "" };
      if (args[0] === "skills") return { code: 0, stdout: JSON.stringify({ skills: [] }), stderr: "" };
      return { code: 1, stdout: "", stderr: `unexpected CLI call: ${args.join(" ")}` };
    });
    const hostConfig = {
      agents: {
        defaults: {
          model: { primary: "openai/gpt-5" },
          workspace: "/srv/default-ws",
          sandbox: { backend: "openshell", image: "sandbox:latest", network: "none" },
        },
        list: [{ id: "lead", workspace: "/srv/lead", model: "openai/gpt-5", identity: { name: "Lead" } }],
      },
      plugins: { entries: { openshell: { enabled: true } } },
    };

    const catalog = await buildCatalog(
      { manifest: null, squads: [], squadMembers: {}, squadsDir: "/srv/squads", home: "/srv/home", presets: [] },
      { run, readHostConfig: () => hostConfig, archetypes: async () => [] },
    );

    expect(seen.some((args) => args[0] === "agents" || args[0] === "config")).toBe(false);
    expect(catalog.agents.ok).toBe(true);
    if (catalog.agents.ok) {
      expect(catalog.agents.data.map((a) => a.id)).toEqual(["lead"]);
    }
    expect(catalog.sandbox).toMatchObject({
      ok: true,
      data: {
        backend: "openshell",
        openshell: { enabled: true },
        image: "sandbox:latest",
        network: "none",
        defaultModel: "openai/gpt-5",
        workspace: "/srv/default-ws",
      },
    });
  });
});
