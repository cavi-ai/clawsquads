import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyManifestEdit, formatManifest, writeManifestAtomic, writeSkinAtomic } from "../../../src/manifest/manifest-write.js";
import type { Skin } from "../../../src/manifest/skins.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";

const base = { schemaVersion: 1, id: "s", sharedDir: "/s/shared", privateRoot: "/s/private", coordinator: { id: "atlas", role: "planner" },
  specialists: [{ id: "vale", role: "builder", domain: "delivery" }], ephemerals: [{ id: "scout", purpose: "survey" }] };
function m(over: Record<string, unknown> = {}): SquadManifest { const r = parseSquadManifest({ ...base, ...over }); if (!r.ok) throw new Error(r.errors.join()); return r.manifest; }

describe("applyManifestEdit", () => {
  it("accepts an ephemeral edit and a new specialist", () => {
    const r = applyManifestEdit(m(), { ...base, specialists: [...base.specialists, { id: "rue", role: "reviewer", domain: "review" }], ephemerals: [{ id: "scout", purpose: "deep survey", thinking: "low" }] }, ["atlas", "vale"]);
    expect(r.ok).toBe(true);
    if (r.ok) { expect(r.manifest.specialists.map((l) => l.id)).toEqual(["vale", "rue"]); expect(r.manifest.ephemerals[0]?.thinking).toBe("low"); }
  });
  it("refuses path changes", () => {
    const r = applyManifestEdit(m(), { ...base, sharedDir: "/elsewhere" }, []);
    expect(r).toEqual({ ok: false, errors: ["sharedDir cannot be changed from the tab"] });
  });
  it("refuses removing or renaming a provisioned member", () => {
    expect(applyManifestEdit(m(), { ...base, specialists: [] }, ["atlas", "vale"])).toEqual({ ok: false, errors: ['"vale" is provisioned; remove it with clawsquads remove, not from the tab'] });
    expect(applyManifestEdit(m(), { ...base, coordinator: { id: "atlas2" } }, ["atlas"])).toEqual({ ok: false, errors: ['"atlas" is provisioned; remove it with clawsquads remove, not from the tab'] });
  });
  it("projects: absent stays absent through an edit, a present list round-trips, and a dangling workflow project is refused", () => {
    const untouched = applyManifestEdit(m(), { ...base, specialists: [] }, ["atlas"]);
    expect(untouched.ok && "projects" in untouched.manifest).toBe(false);
    const wf = { id: "flow", project: "web", steps: [{ id: "a", title: "A", runner: "atlas" }] };
    const projects = [{ id: "web", path: "/work/web" }];
    const added = applyManifestEdit(m(), { ...base, projects, workflows: [wf] }, ["atlas", "vale"]);
    expect(added.ok && added.manifest.projects).toEqual(projects);
    const dangling = applyManifestEdit(m(), { ...base, workflows: [wf] }, ["atlas", "vale"]);
    expect(dangling.ok).toBe(false);
    if (!dangling.ok) expect(dangling.errors[0]).toMatch(/^workflows\.0\.project: /);
  });
  it("allows removing an unprovisioned specialist", () => {
    expect(applyManifestEdit(m(), { ...base, specialists: [] }, ["atlas"]).ok).toBe(true);
  });
  it("returns schema errors verbatim", () => {
    const r = applyManifestEdit(m(), { ...base, specialists: [{ id: "Bad Id" }] }, []);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]).toMatch(/^specialists\.0\.id: /);
  });

  it("keeps a member's identity and the squad's ui block through an edit", () => {
    const withIdentity = {
      ...base,
      coordinator: { ...base.coordinator, identity: { emoji: "🧭" } },
      specialists: [{ ...base.specialists[0], role: "specialist builder", identity: { emoji: "🔨" } }],
      ui: { skin: "noir", dashboards: ["ops"] },
    };
    const r = applyManifestEdit(m(), withIdentity, ["atlas", "vale"]);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.manifest.coordinator.identity).toEqual({ emoji: "🧭" });
      expect(r.manifest.specialists[0].identity).toEqual({ emoji: "🔨" });
      expect(r.manifest.ui).toEqual({ skin: "noir", dashboards: ["ops"] });
    }
  });

  it("accepts ui.skin when it is one of the known skin ids", () => {
    const r = applyManifestEdit(m(), { ...base, ui: { skin: "modern" } }, [], ["arcade", "modern", "crt"]);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.manifest.ui).toEqual({ skin: "modern" });
  });

  it("refuses an unknown ui.skin, naming the known ids", () => {
    const r = applyManifestEdit(m(), { ...base, ui: { skin: "noir" } }, [], ["arcade", "modern", "crt"]);
    expect(r).toEqual({ ok: false, errors: ["ui.skin must be one of: arcade, modern, crt"] });
  });

  it("skips the ui.skin check when no known ids are supplied", () => {
    const r = applyManifestEdit(m(), { ...base, ui: { skin: "noir" } }, []);
    expect(r.ok).toBe(true);
  });

  it("accepts ui.dashboards when every id is known", () => {
    const r = applyManifestEdit(m(), { ...base, ui: { dashboards: ["overview", "cost"] } }, [], undefined, ["overview", "cost", "throughput"]);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.manifest.ui).toEqual({ dashboards: ["overview", "cost"] });
  });

  it("refuses an unknown ui.dashboards id, naming the known ids", () => {
    const r = applyManifestEdit(m(), { ...base, ui: { dashboards: ["overview", "bogus"] } }, [], undefined, ["overview", "cost", "throughput"]);
    expect(r).toEqual({ ok: false, errors: ["ui.dashboards must be one of: overview, cost, throughput"] });
  });

  it("skips the ui.dashboards check when no known ids are supplied", () => {
    const r = applyManifestEdit(m(), { ...base, ui: { dashboards: ["bogus"] } }, []);
    expect(r.ok).toBe(true);
  });

  it("round-trips ui.victory through an edit", () => {
    const r = applyManifestEdit(m(), { ...base, ui: { victory: "chiptune" } }, []);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.manifest.ui).toEqual({ victory: "chiptune" });
  });
});

describe("writeManifestAtomic", () => {
  const roots: string[] = [];
  afterEach(async () => { while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true }); });
  it("writes via a temp file and rename, formatted like init", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-write-")); roots.push(dir);
    const file = path.join(dir, "squad.json");
    await writeManifestAtomic(file, m());
    expect(await fs.readFile(file, "utf8")).toBe(formatManifest(m()));
    expect((await fs.readdir(dir)).filter((n) => n !== "squad.json")).toEqual([".history"]);
    expect(formatManifest(m()).endsWith("}\n")).toBe(true);
  });
  it("leaves the original untouched when the write fails", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-write-")); roots.push(dir);
    const file = path.join(dir, "squad.json"); await fs.writeFile(file, "ORIGINAL");
    await expect(writeManifestAtomic(file, m(), {}, { writeFile: async () => { throw new Error("ENOSPC"); }, rename: fs.rename, rm: fs.rm })).rejects.toThrow("ENOSPC");
    expect(await fs.readFile(file, "utf8")).toBe("ORIGINAL");
  });
});

describe("writeSkinAtomic", () => {
  const roots: string[] = [];
  afterEach(async () => { while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true }); });

  const skin: Skin = {
    id: "sunset",
    label: "Sunset",
    tokens: {
      bg: "#101010", bg2: "#181818", ink: "#eeeeee", dim: "#888888", gold: "#ffcc00", hot: "#ff3366",
      cyan: "#33ccff", lime: "#88ff88", red: "#ff4444", orange: "#ff9944", shadow: "#000000", tile: "#202020", tile2: "#282828",
    },
  };

  it("creates the skins directory (which may not exist yet) and writes via a temp file and rename", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-skin-write-")); roots.push(root);
    const skinsDir = path.join(root, "nested", "skins");
    await writeSkinAtomic(skinsDir, skin);
    expect(JSON.parse(await fs.readFile(path.join(skinsDir, "sunset.json"), "utf8"))).toEqual(skin);
    expect(await fs.readdir(skinsDir)).toEqual(["sunset.json"]);
  });

  it("leaves no partial file when the write fails", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-skin-write-")); roots.push(root);
    const skinsDir = path.join(root, "skins");
    await expect(
      writeSkinAtomic(skinsDir, skin, { writeFile: async () => { throw new Error("ENOSPC"); }, rename: fs.rename, rm: fs.rm, mkdir: fs.mkdir }),
    ).rejects.toThrow("ENOSPC");
    expect(await fs.readdir(skinsDir)).toEqual([]);
  });
});
