import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  defaultProfileAdapterRegistry,
  exportProfileViaAdapter,
  importProfileViaAdapter,
  listProfileAdapters,
  type AgentSessionsProfile,
} from "../../src/profiles/adapters/index.js";
import { computeFanoutCostProof } from "../../src/profiles/mcp-profiler.js";
import { defaultMemoryAdapterRegistry, DEFAULT_MEMORY_ADAPTER_ID } from "../../src/memory/adapters/index.js";
import {
  parseObsidianNoteMeta,
  readObsidianNote,
  scanObsidianVault,
  searchObsidianVault,
} from "../../src/memory/adapters/obsidian-vault-adapter.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { buildLibrarySnapshot, createLibraryCache } from "../../src/control-ui/library/library-data.js";
import { readPageFor } from "../../src/control-ui/register/wiki-reader.js";
import { createSquadMemoryCorpusSupplement } from "../../src/memory/corpus-supplement.js";
import { SquadMemoryStore } from "../../src/memory/sqlite-memory-store.js";
import { expandProfileTools, parsePortableProfile, selectPortableProfile, type PortableProfile } from "../../src/profiles/profile-bundle.js";
import { tabChunk } from "../helpers/tab-chunk.js";

const LIB_MARKUP_AND_SETUP = tabChunk("library/library-app/markup-and-setup");
const LIB_READER_AND_RENDER = tabChunk("library/library-app/reader-and-render");
const PANEL_APP_10A_RENDER_ROI_STRIP = tabChunk("panel/panel-app/results/10a-render-roi-strip");

const tempDirs: string[] = [];
async function mkTemp(prefix: string): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

const SAMPLE_PROFILE: PortableProfile = {
  version: 1,
  id: "audio-producer",
  brief: "Designs stems and mixes scenes.",
  model: "openai/gpt-5",
  servers: {
    audio: ["compose", "mix", "export"],
    assets: ["lookup"],
  },
  hostTools: ["read", "exec"],
  tools: { allow: ["audio__compose", "audio__mix", "audio__export", "assets__lookup"] },
  skills: ["mix-review"],
};

describe("canonical profile adapters", () => {
  it("registers clawsquads (default), capability-v1, agent-sessions, and cavi-producer", () => {
    const adapters = listProfileAdapters();
    expect(adapters.map((a) => a.id)).toEqual(["clawsquads", "capability-v1", "agent-sessions", "cavi-producer"]);
    expect(defaultProfileAdapterRegistry.get("cavi-producer")).toBeDefined();
    expect(adapters.find((a) => a.isDefault)?.id).toBe("clawsquads");
    expect(defaultProfileAdapterRegistry.get("agent-sessions")).toBeDefined();
  });

  it("round-trips clawsquads and capability-v1 via export/import with auto-detect", () => {
    const canonical = exportProfileViaAdapter(SAMPLE_PROFILE, "clawsquads");
    expect(canonical.ok).toBe(true);
    if (!canonical.ok) return;
    const importedCanonical = importProfileViaAdapter(canonical.output, "auto");
    expect(importedCanonical.ok).toBe(true);
    if (importedCanonical.ok) {
      expect(importedCanonical.adapterId).toBe("clawsquads");
      expect(importedCanonical.profile.id).toBe("audio-producer");
    }

    const cap = exportProfileViaAdapter(SAMPLE_PROFILE, "capability-v1");
    expect(cap.ok).toBe(true);
    if (!cap.ok) return;
    expect(cap.output).toMatchObject({
      version: 1,
      id: "audio-producer",
      host_tools: ["read", "exec"],
      skills: ["mix-review"],
      providers: {
        audio: { compose: {}, mix: {}, export: {} },
        assets: { lookup: {} },
      },
    });
    const importedCap = importProfileViaAdapter(cap.output, "auto");
    expect(importedCap.ok).toBe(true);
    if (importedCap.ok) {
      expect(importedCap.adapterId).toBe("capability-v1");
      expect(importedCap.profile.servers).toEqual({
        audio: ["compose", "mix", "export"],
        assets: ["lookup"],
      });
    }
  });

  it("preserves all host tool permissions when exporting a capability profile", () => {
    const parsed = parsePortableProfile({
      version: 1,
      id: "scout",
      hostTools: ["Read", "Glob"],
      host_tools: ["Glob", "Grep"],
      tools: { deny: ["Glob"] },
    });
    if (!parsed.ok) throw new Error("profile parsing failed");
    const exported = exportProfileViaAdapter(parsed.profile, "capability-v1");
    if (!exported.ok) throw new Error("profile export failed");
    expect(exported.output).toMatchObject({ host_tools: ["Read", "Glob", "Grep"] });
    expect(exported.output).not.toHaveProperty("hostTools");
    const imported = importProfileViaAdapter(exported.output, "auto");
    if (!imported.ok) throw new Error("profile import failed");
    expect(expandProfileTools(imported.profile)).toEqual(expandProfileTools(parsed.profile));
  });

  it("round-trips agent-sessions with deterministic SHA-256 fingerprint", () => {
    const first = exportProfileViaAdapter(SAMPLE_PROFILE, "agent-sessions", { host: "claude" });
    const second = exportProfileViaAdapter(SAMPLE_PROFILE, "agent-sessions", { host: "claude" });
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    const a = first.output as AgentSessionsProfile;
    const b = second.output as AgentSessionsProfile;
    expect(a.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(a).toMatchObject({ format: "clawsquads-agent-sessions", profile: SAMPLE_PROFILE });

    const imported = importProfileViaAdapter(a, "auto");
    expect(imported.ok).toBe(true);
    if (imported.ok) {
      expect(imported.adapterId).toBe("agent-sessions");
      expect(imported.profile.id).toBe("audio-producer");
      expect(imported.profile.model).toBe("openai/gpt-5");
      expect(imported.profile.servers).toEqual(SAMPLE_PROFILE.servers);
    }
    expect(importProfileViaAdapter({ ...a, host: "codex" }, "agent-sessions").ok).toBe(false);
  });

  it("selects one exported profile by ID and preserves its deny rules", () => {
    const profile = { ...SAMPLE_PROFILE, tools: { deny: ["exec"] } };
    const first = exportProfileViaAdapter(profile, "capability-v1");
    const second = exportProfileViaAdapter({ ...profile, id: "second" }, "capability-v1");
    if (!first.ok || !second.ok) throw new Error("profile export failed");
    const bundle = { version: 1, profiles: [first.output, second.output] };
    const fromExternal = (value: unknown) => importProfileViaAdapter(value, "capability-v1");
    expect(selectPortableProfile(bundle, "second", fromExternal)).toMatchObject({
      ok: true, profile: { id: "second", tools: { deny: ["exec"] } },
    });
  });

  it("rejects unknown formats and invalid payloads", () => {
    expect(exportProfileViaAdapter(SAMPLE_PROFILE, "missing").ok).toBe(false);
    expect(importProfileViaAdapter({ foo: "bar" }, "auto").ok).toBe(false);
    expect(importProfileViaAdapter({ host: "unknown", files: [] }, "agent-sessions").ok).toBe(false);
    expect(importProfileViaAdapter({ version: 2, id: "bad" }, "capability-v1").ok).toBe(false);
  });
});

describe("obsidian-vault memory adapter", () => {
  it("ranks changed notes and cached notes together before limiting search results", async () => {
    const vault = await mkTemp("cs-obsidian-ranking-");
    await fs.writeFile(path.join(vault, "b.md"), "reference");
    await fs.writeFile(path.join(vault, "c.md"), "reference");
    expect((await searchObsidianVault(vault, "reference", 1))[0]?.path).toBe("b.md");
    await fs.writeFile(path.join(vault, "a.md"), "reference");
    await fs.writeFile(path.join(vault, "z.md"), "# Reference");
    expect((await searchObsidianVault(vault, "reference", 2)).map((row) => row.path)).toEqual(["z.md", "a.md"]);
  });

  it("searches beyond the Library display limit and rechecks cached file boundaries", async () => {
    const vault = await mkTemp("cs-obsidian-coverage-");
    const outside = await mkTemp("cs-obsidian-outside-");
    const files = Array.from({ length: 501 }, (_, index) => path.join(vault, String(index).padStart(3, "0") + ".md"));
    for (let start = 0; start < files.length; start += 12) {
      await Promise.all(files.slice(start, start + 12).map((file) => fs.writeFile(file, file === files[500] ? "distinctive phrase" : "note")));
    }
    expect(await searchObsidianVault(vault, "distinctive phrase")).toMatchObject([{ path: "500.md" }]);
    await fs.link(files[500]!, path.join(outside, "linked.md"));
    expect(await readObsidianNote(vault, "500.md")).toBeUndefined();
    expect(await searchObsidianVault(vault, "distinctive phrase")).toEqual([]);
    await fs.unlink(files[500]!);
    await fs.symlink(path.join(outside, "linked.md"), files[500]!);
    expect(await searchObsidianVault(vault, "distinctive phrase")).toEqual([]);
  }, 30_000);

  it("registers obsidian-vault without changing the default knowledge adapter", () => {
    expect(DEFAULT_MEMORY_ADAPTER_ID).toBe("knowledge");
    const ids = defaultMemoryAdapterRegistry.list().map((a) => a.id);
    expect(ids).toContain("knowledge");
    expect(ids).toContain("obsidian-vault");
  });

  it("parses YAML frontmatter tags (inline and block) and wikilinks", () => {
    const inline = parseObsidianNoteMeta(
      "---\ntitle: Scene Plan\ntags: [video, #storyboard]\n---\nUses [[Audio Brief]] and [[Cut List|final cut]].",
      "scene",
    );
    expect(inline.title).toBe("Scene Plan");
    expect(inline.tags).toEqual(["storyboard", "video"]);
    expect(inline.links).toEqual(["Audio Brief", "Cut List"]);

    const block = parseObsidianNoteMeta(
      "---\ntags:\n  - lighting\n  - camera\n---\n# Shot Notes\nLink [[Scene Plan]].",
      "shots",
    );
    expect(block.title).toBe("Shot Notes");
    expect(block.tags).toEqual(["camera", "lighting"]);
    expect(block.links).toEqual(["Scene Plan"]);
  });

  it("scans, searches with canonical records, reads notes, and blocks path traversal/symlink escape", async () => {
    const vault = await mkTemp("cs-obsidian-vault-");
    const outside = await mkTemp("cs-obsidian-outside-");
    await fs.writeFile(path.join(outside, "secret.md"), "SECRET");
    await fs.mkdir(path.join(vault, "notes"), { recursive: true });
    await fs.writeFile(
      path.join(vault, "notes", "brief.md"),
      "---\ntitle: Audio Brief\ntags: [audio, stems]\n---\nTarget 120 BPM. See [[Scene Plan]].\n",
    );
    await fs.writeFile(
      path.join(vault, "scene-plan.md"),
      "---\ntitle: Scene Plan\ntags: [video]\n---\nOpens on neon skyline. Follows [[Audio Brief]].\n",
    );
    await fs.symlink(path.join(outside, "secret.md"), path.join(vault, "escape.md"));
    await fs.writeFile(path.join(vault, "credentials.json"), "outside the note set");
    await fs.writeFile(path.join(vault, "large.md"), "x".repeat(512 * 1024 + 1));

    const notes = await scanObsidianVault(vault);
    expect(notes.map((n) => n.path)).toEqual(["notes/brief.md", "scene-plan.md"]);

    const tagHits = await searchObsidianVault(vault, "stems");
    expect(tagHits).toHaveLength(1);
    expect(tagHits[0]).toMatchObject({
      path: "notes/brief.md",
      corpus: "obsidian-vault",
      source: "obsidian-vault",
    });

    const bodyHits = await searchObsidianVault(vault, "120 BPM");
    expect(bodyHits).toHaveLength(1);
    expect(bodyHits[0]?.snippet).toContain("120 BPM");

    const loaded = await readObsidianNote(vault, "notes/brief.md");
    expect(loaded).toMatchObject({ path: "notes/brief.md", corpus: "obsidian-vault" });
    expect(loaded?.content).toContain("Audio Brief");

    await expect(readObsidianNote(vault, "../secret.md")).rejects.toThrow();
    await expect(readObsidianNote(vault, path.join(outside, "secret.md"))).rejects.toThrow();
    await expect(readObsidianNote(vault, "credentials.json")).rejects.toThrow();
    expect(await readObsidianNote(vault, "escape.md")).toBeUndefined();
    expect(await readObsidianNote(vault, "large.md")).toBeUndefined();
  });
});

describe("3-agent fanout cost proof", () => {
  it("quantifies >85% token reduction for 350-tool fanout with lean scoped profiles", () => {
    const proof = computeFanoutCostProof({
      totalTools: 350,
      profileToolCounts: [8, 12, 10],
      fanoutAgents: 3,
      turnsPerAgent: 6,
    });
    expect(proof.fanoutAgents).toBe(3);
    expect(proof.profileToolCounts).toEqual([8, 10, 12]);
    expect(proof.withoutClawSquadsTokens).toBeGreaterThan(proof.withClawSquadsTokens);
    expect(proof.reductionPct).toBeGreaterThan(85);
    expect(proof.estUsdSaved).toBeCloseTo(proof.estUsdWithout - proof.estUsdWith, 3);
  });

  it("handles zero tools without NaN or negative savings", () => {
    const proof = computeFanoutCostProof({ totalTools: 0, profileToolCounts: [] });
    expect(proof.reductionPct).toBeGreaterThanOrEqual(0);
    expect(proof.savedTokens).toBeGreaterThanOrEqual(0);
  });
});

describe("library snapshot obsidian fallback and UI facets", () => {
  it("lists and opens the configured vault in Library and native memory", async () => {
    const root = await mkTemp("cs-lib-obs-");
    const vault = path.join(root, "vault");
    const sharedDir = path.join(root, "shared");
    const privateRoot = path.join(root, "private");
    await fs.mkdir(vault, { recursive: true });
    await fs.mkdir(sharedDir, { recursive: true });
    await fs.mkdir(privateRoot, { recursive: true });
    await fs.writeFile(
      path.join(vault, "overview.md"),
      "---\ntitle: Overview\ntags: [demo, obsidian]\n---\nLinks to [[Details]].\n",
    );
    await fs.writeFile(
      path.join(vault, "details.md"),
      "---\ntitle: Details\ntags: [obsidian]\n---\nBack to [[Overview]].\n",
    );

    const parsed = parseSquadManifest({
      schemaVersion: 1,
      id: "demo-squad",
      sharedDir,
      privateRoot,
      coordinator: { id: "lead" },
      memory: { adapter: "obsidian-vault", vaultPath: vault },
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const cached = createLibraryCache(60_000, (manifest, obsidian) => buildLibrarySnapshot({
      manifest, obsidian,
      readWiki: async () => { throw new Error("The selected vault uses its own reader"); },
    }));
    const snapshot = await cached(parsed.manifest);
    expect(await cached(parsed.manifest)).toBe(snapshot);
    expect(snapshot.memoryAdapter).toBe("obsidian-vault");
    expect(snapshot.vaultPath).toBe(vault);
    expect(snapshot.wiki.ok).toBe(true);
    expect(snapshot.tags?.map((t) => `${t.tag}:${t.count}`)).toEqual(["obsidian:2", "demo:1"]);
    expect(snapshot.backlinks?.["details.md"]).toEqual(["overview.md"]);
    expect(snapshot.backlinks?.["overview.md"]).toEqual(["details.md"]);
    const readPage = readPageFor(() => ({}));
    expect(await readPage(parsed.manifest, "details.md")).toMatchObject({
      ok: true, body: "Back to [[Overview]].\n", page: { title: "Details", path: "details.md" },
    });
    const store = new SquadMemoryStore({ baseDir: path.join(root, "memory") });
    const supplement = createSquadMemoryCorpusSupplement({
      squadForMember: (id) => id === "lead" ? parsed.manifest : null,
      storeFor: () => store,
    });
    const lookup = "squad/demo-squad/obsidian/details.md";
    const found = await supplement.search({ query: "Back to", agentId: "lead" });
    expect(found).toEqual([expect.objectContaining({ path: lookup, corpus: "obsidian-vault" })]);
    expect(await supplement.get({ lookup, agentId: "lead" })).toMatchObject({ path: lookup, corpus: "obsidian-vault" });
    expect(await supplement.get({ lookup, agentId: "other" })).toBeNull();
    const details = path.join(vault, "details.md");
    const moved = path.join(vault, "moved.md");
    await fs.writeFile(details, "---\ntags: [updated]\n---\n# Revised\nNew material.");
    expect(await supplement.search({ query: "Back to", agentId: "lead" })).toEqual([]);
    expect((await cached(parsed.manifest)).tags).toContainEqual({ tag: "updated", count: 1 });
    await fs.rename(details, moved);
    expect(await supplement.get({ lookup, agentId: "lead" })).toBeNull();
    expect(await searchObsidianVault(vault, "material")).toMatchObject([{ path: "moved.md" }]);
    expect((await cached(parsed.manifest)).wiki).toMatchObject({ data: { pages: [{ path: "moved.md" }, { path: "overview.md" }] } });
    await fs.unlink(moved);
    expect(await searchObsidianVault(vault, "material")).toEqual([]);
    expect((await cached(parsed.manifest)).wiki).toMatchObject({ data: { total: 1 } });
  });

  it("exposes adapter status bar, tag facets, backlinks, and fanout proof markup", () => {
    expect(LIB_READER_AND_RENDER).toContain("lib-status-bar");
    expect(LIB_READER_AND_RENDER).toContain("data-lib-scope");
    expect(LIB_READER_AND_RENDER).toContain("data-lib-tag");
    expect(LIB_MARKUP_AND_SETUP).toContain("lib-breadcrumb");
    expect(LIB_MARKUP_AND_SETUP).toContain("Copy path");
    expect(LIB_MARKUP_AND_SETUP).toContain("Referenced by");
    expect(PANEL_APP_10A_RENDER_ROI_STRIP).toContain("Estimated tokens for");
  });
});
