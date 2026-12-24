import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_MEMORY_ADAPTER_ID,
  defaultMemoryAdapterRegistry,
  factHitToCanonicalSearchResult,
  factToCanonicalGetResult,
  resolveMemoryAdapter,
  resolveMemoryAdapterId,
  resolveKnowledgeCorpus,
  wrapCanonicalCorpusStore,
} from "../../src/memory/adapters/index.js";
import { createMemoryAdapterRegistry, type CanonicalMemoryCorpusProvider, type MemoryAdapter } from "../../src/memory/memory-adapter.js";
import { createSquadMemoryStoreResolver } from "../../src/memory/memory-tools.js";
import { SquadMemoryStore } from "../../src/memory/sqlite-memory-store.js";
import { runPanelAction } from "../../src/control-ui/panel/panel-actions.js";
import type { SquadManifest } from "../../src/manifest/squad-manifest.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-mem-adapters-"));
  tempDirs.push(dir);
  return dir;
}

function sampleManifest(memoryAdapter?: string): SquadManifest {
  return {
    schemaVersion: 1,
    id: "alpha",
    name: "Alpha",
    sharedDir: "/tmp/alpha/shared",
    privateRoot: "/tmp/alpha/private",
    sharedMount: "/workspace/shared",
    coordinator: { id: "lead", role: "planner" },
    specialists: [],
    ephemerals: [],
    sandbox: { enabled: false, backend: "docker" },
    ...(memoryAdapter ? { memory: { adapter: memoryAdapter } } : {}),
  } as SquadManifest;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("pluggable memory adapters — Knowledge default & OpenClaw canonical schema", () => {
  it("defaults to knowledge first in the registry and honors manifest.memory.adapter", () => {
    expect(DEFAULT_MEMORY_ADAPTER_ID).toBe("knowledge");
    const list = defaultMemoryAdapterRegistry.list();
    expect(list[0]?.id).toBe("knowledge");
    expect(list[0]?.isDefault).toBe(true);
    expect(list.map((entry) => entry.id)).toEqual(
      expect.arrayContaining(["knowledge", "sqlite-markdown", "openclaw-canonical"]),
    );

    expect(resolveMemoryAdapterId(sampleManifest())).toBe("knowledge");
    expect(resolveMemoryAdapterId(sampleManifest("sqlite-markdown"))).toBe("sqlite-markdown");
    expect(resolveMemoryAdapter(sampleManifest("openclaw-canonical")).id).toBe("openclaw-canonical");
    // Unknown adapter id safely falls back to the default knowledge adapter.
    expect(resolveMemoryAdapter(sampleManifest("does-not-exist")).id).toBe("knowledge");
  });

  it("emits OpenClaw canonical search and get records verbatim", () => {
    const manifest = sampleManifest();
    const fact = {
      id: "f1",
      text: "Storyboard locks at 120 BPM",
      scope: { member: "lead" },
      source: "run-42",
      createdAt: "2026-12-23T00:00:00.000Z",
      updatedAt: "2026-12-23T01:00:00.000Z",
    };

    const searchRec = factHitToCanonicalSearchResult("knowledge", manifest, { fact, score: -1.5 });
    expect(searchRec).toMatchObject({
      corpus: "knowledge",
      path: "squad/alpha/f1",
      kind: "fact",
      title: "Storyboard locks at 120 BPM",
      score: 1.5,
      snippet: "Storyboard locks at 120 BPM",
      id: "f1",
      source: "run-42",
      provenanceLabel: "squad memory (lead)",
      updatedAt: "2026-12-23T01:00:00.000Z",
    });

    const getRec = factToCanonicalGetResult("knowledge", manifest, fact);
    expect(getRec).toMatchObject({
      corpus: "knowledge",
      path: "squad/alpha/f1",
      content: "Storyboard locks at 120 BPM",
      fromLine: 1,
      lineCount: 1,
      id: "f1",
      provenanceLabel: "squad memory (lead)",
    });
  });

  it("resolves the vault path from the installed memory-wiki config shape", () => {
    const host = { plugins: { entries: { "memory-wiki": { enabled: true, config: { vault: { path: "/srv/wiki" } } } } } };
    expect(resolveKnowledgeCorpus(host)).toEqual({ corpus: "knowledge", vaultPath: "/srv/wiki" });
    expect(resolveKnowledgeCorpus({})).toEqual({ corpus: "clawsquads" });
  });

  it("selects the new adapter when a loaded squad changes its memory configuration", async () => {
    const resolver = createSquadMemoryStoreResolver({ memoryDir: await makeTempDir() });
    const initial = resolver(sampleManifest());
    const selected = resolver(sampleManifest("sqlite-markdown"));
    try {
      expect(selected).not.toBe(initial);
      expect(resolver(sampleManifest("sqlite-markdown"))).toBe(selected);
    } finally {
      selected.close();
      initial.close();
    }
  });

  it("wraps an external OpenClaw canonical corpus provider alongside local scoped storage", async () => {
    const dir = await makeTempDir();
    const local = new SquadMemoryStore({ baseDir: dir });
    const provider: CanonicalMemoryCorpusProvider = {
      async search(params) {
        if (!params.query.toLowerCase().includes("lut")) return [];
        return [
          {
            corpus: "external-vault",
            path: "guides/color-lut.md",
            score: 0.92,
            snippet: "Use neutral Rec709 LUT for final export",
            id: "ext-1",
            sourcePath: "guides/color-lut.md",
            updatedAt: "2026-12-23T02:00:00.000Z",
          },
        ];
      },
      async get(params) {
        if (params.lookup !== "ext-1") return null;
        return {
          corpus: "external-vault",
          path: "guides/color-lut.md",
          content: "Use neutral Rec709 LUT for final export",
          fromLine: 1,
          lineCount: 1,
          id: "ext-1",
        };
      },
    };

    const store = wrapCanonicalCorpusStore(local, provider);
    try {
      await store.remember({ text: "Primary LUT preset lives in color folder", scope: { member: "lead" } });
      const hits = await store.recall({ query: "LUT", scope: { member: "lead" } });
      expect(hits.some((h) => h.fact.text.includes("Primary LUT"))).toBe(true);
      expect(hits.some((h) => h.fact.id === "ext-1" && h.fact.source === "guides/color-lut.md")).toBe(true);

      const remoteFact = await store.get("ext-1");
      expect(remoteFact?.text).toBe("Use neutral Rec709 LUT for final export");
    } finally {
      store.close();
    }
  });

  it("supports registering custom third-party memory adapters and listing via panel action", async () => {
    const dir = await makeTempDir();
    const manifest = sampleManifest();
    const resolver = createSquadMemoryStoreResolver({ memoryDir: dir });
    const store = resolver(manifest);
    try {
      const saved = await store.remember({ text: "Default adapter works cleanly", scope: {} });
      expect(saved.id).toBeTruthy();
    } finally {
      store.close();
    }

    const custom: MemoryAdapter = {
      id: "custom-mem",
      label: "Custom Mem",
      description: "Custom adapter",
      capabilities: { writable: false, scoped: true, fts: false, canonicalCorpus: true, knowledgeVault: false },
      createStore: (ctx) => new SquadMemoryStore({ baseDir: ctx.baseDir }),
    };
    const customRegistry = createMemoryAdapterRegistry([defaultMemoryAdapterRegistry.get("knowledge")!, custom]);
    expect(customRegistry.has("custom-mem")).toBe(true);

    const actionRes = await runPanelAction(
      {
        run: vi.fn(async () => ({ code: 0, stdout: "{}", stderr: "" })),
        getManifest: () => manifest,
        manifestPath: "/tmp/alpha/squad.json",
        identitySet: async () => ({ ok: true as const, manifest: "written" as const, host: "skipped" as const }),
        upsertBoard: async () => ({ ok: true as const, board: { id: "b", name: "Alpha" } }),
        createCard: async () => ({ ok: true as const, cardId: "c1" }),
        createLinkedCard: async () => ({ ok: true as const, cardId: "c1" }),
        mkdir: async () => undefined,
        writeNewFile: async () => {},
        getLiveCards: async () => [],
      },
      "memory-adapter-list",
      {},
    );
    expect(actionRes.ok).toBe(true);
    if (actionRes.ok) {
      expect(actionRes.defaultAdapter).toBe("knowledge");
      expect(actionRes.configuredAdapter).toBe("knowledge");
    }
  });
});
