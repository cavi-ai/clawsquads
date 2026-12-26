import fs from "node:fs/promises";
import { once } from "node:events";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { CLIP_PATH, createClipHandler } from "../../src/clip/route.js";
import { buildLibrarySnapshot, createLibraryCache, readSharedFile } from "../../src/control-ui/library/library-data.js";
import { readWikiSlice } from "../../src/library/wiki-vault.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { fail } from "../../src/values.js";
import { createInternalBoardPort } from "../../src/workboard/adapters/index.js";
import { createStaticRegistry } from "../helpers/static-registry.js";

const tmpRoots: string[] = [];

async function makeTmp(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clip-lib-pipeline-"));
  tmpRoots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tmpRoots.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

function makeManifest(root: string): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "lab",
    name: "Knowledge Lab",
    sharedDir: path.join(root, "shared"),
    privateRoot: path.join(root, "private"),
    coordinator: { id: "lab-lead", role: "research director" },
    specialists: [{ id: "lab-librarian", role: "librarian", domain: "library", source: "template", template: "stock:librarian" }],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

async function seedWikiVault(vault: string): Promise<void> {
  await fs.mkdir(path.join(vault, "sources"), { recursive: true });
  await fs.mkdir(path.join(vault, "concepts"), { recursive: true });
  await fs.writeFile(
    path.join(vault, "sources", "bridge-sample.md"),
    [
      "---",
      "pageType: source",
      "id: source.bridge.sample-1",
      'title: "Memory Bridge (lab-librarian): MEMORY"',
      "sourceType: memory-bridge",
      "sourcePath: /workspace/lab/MEMORY.md",
      "bridgeAgentIds:",
      "  - lab-librarian",
      "status: active",
      "updatedAt: 2026-12-22T12:00:00.000Z",
      "---",
      "",
      "# Memory Bridge",
      "",
      "Links to [[Shared Team Library]].",
    ].join("\n"),
    "utf8",
  );
  await fs.writeFile(
    path.join(vault, "concepts", "shared-team-library.md"),
    [
      "---",
      "pageType: concept",
      "id: concept.shared-team-library",
      'title: "Shared Team Library"',
      "sourceIds:",
      "  - source.bridge.sample-1",
      "updatedAt: 2026-12-22T13:00:00.000Z",
      "---",
      "",
      "# Shared Team Library",
    ].join("\n"),
    "utf8",
  );
}

describe("ClawClip HTTP -> internal board -> library cache expiry -> reader & wiki vault pipeline", () => {
  it("publishes one readable clip, creates one ingest card on disk, and refreshes the cache for concurrent saves", async ({ onTestFinished }) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "clip-lib-pipeline-"));
    const manifest = makeManifest(root);
    const boardStateDir = path.join(root, "board");
    const vaultDir = path.join(root, "wiki");
    await fs.mkdir(manifest.sharedDir, { recursive: true });
    await seedWikiVault(vaultDir);

    const registry = createStaticRegistry([{ id: manifest.id, path: path.join(root, "squad.json"), manifest }]);
    const port = createInternalBoardPort({ stateDir: boardStateDir });
    onTestFinished(async () => {
      const cards = await port.listCards(manifest.id, { includeArchived: true });
      expect(cards).toMatchObject({ ok: true, value: [expect.objectContaining({ title: "Ingest clip: Pipeline Test Clip" })] });
    });

    const cache = createLibraryCache(60_000, (m) =>
      buildLibrarySnapshot({
        manifest: m,
        readWiki: async (agentIds) => {
          const slice = await readWikiSlice(vaultDir, { agentIds });
          return {
            ok: true,
            data: { vaultPath: vaultDir, scope: "global", mode: "isolated", ...slice },
            ms: 0,
          };
        },
      }),
    );
    const before = await cache(manifest);
    expect(before.shared.files.filter((f) => f.name.startsWith("clips/"))).toEqual([]);
    expect(before.wiki.ok).toBe(true);
    if (before.wiki.ok) expect(before.wiki.data).toMatchObject({ total: 2, skipped: 0 });

    const handler = createClipHandler({
      registry,
      now: () => new Date("2026-12-22T15:30:00.000Z"),
      onWritten: (m) => cache.expire(m),
      assign: async (m, member, task, notes, idempotencyKey) => {
        const up = await port.upsertBoard({ id: m.id, name: m.name });
        if (!up.ok) return fail(...up.errors);
        const created = await port.createCard({
          boardId: m.id,
          agentId: member,
          title: task,
          notes,
          priority: "normal",
          labels: ["clip"],
          idempotencyKey,
        });
        return created.ok ? { ok: true, cardId: created.value.cardId } : fail(...created.errors);
      },
    });

    const body = JSON.stringify({
      squad: manifest.id,
      url: "https://docs.example.com/clip",
      title: "Pipeline Test Clip",
      tags: ["demo"],
      markdown: "## Summary\n\n" + "Cited note.\n".repeat(25_000),
      ingest: true,
    });
    const server = createServer((req, res) => { void handler(req, res); });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("HTTP listener is unavailable");
      const url = `http://127.0.0.1:${address.port}${CLIP_PATH}`;
      const responses = await Promise.all([
        fetch(url, { method: "POST", body }),
        fetch(url, { method: "POST", body }),
      ]);
      expect(responses.map((response) => response.status)).toEqual([200, 200]);
      const results = await Promise.all(responses.map((response) => response.json())) as Array<{
        ok: boolean;
        existing?: boolean;
        card?: { id: string; member: string } | null;
        cardReason?: string;
      }>;
      expect(results.every((result) => result.ok && !result.cardReason)).toBe(true);
      expect(results.filter((result) => result.existing)).toHaveLength(1);
      const created = results.find((result) => !result.existing);
      expect(created?.card).toMatchObject({ id: expect.any(String), member: "lab-librarian" });
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }

    const cards = await port.listCards(manifest.id, { includeArchived: true });
    expect(cards.ok).toBe(true);
    if (cards.ok) {
      expect(cards.value).toHaveLength(1);
      expect(cards.value[0]).toMatchObject({
        agentId: "lab-librarian",
        title: "Ingest clip: Pipeline Test Clip",
        labels: ["clip"],
      });
    }

    const after = await cache(manifest);
    const clip = after.shared.files.find((f) => f.name === "clips/2026-12-22-pipeline-test-clip.md");
    expect(clip).toBeDefined();
    expect(after.wiki.ok).toBe(true);
    if (after.wiki.ok) expect(after.wiki.data).toMatchObject({ total: 2, skipped: 0 });
    const read = await readSharedFile(manifest.sharedDir, clip!.name);
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.body).toContain("Cited note.");
  });
});

describe("memory-wiki 2026.12.17 frontmatter contract", () => {
  it("parses pageType, bridgeAgentIds, sourcePath, status, updatedAt, and Obsidian wikilinks with skipped: 0", async () => {
    const vault = await makeTmp();
    await seedWikiVault(vault);

    const slice = await readWikiSlice(vault, { agentIds: ["lab-librarian"] });
    expect(slice.skipped).toBe(0);
    expect(slice.total).toBe(2);
    const src = slice.pages.find((p) => p.id === "source.bridge.sample-1");
    expect(src).toMatchObject({
      kind: "source",
      agentIds: ["lab-librarian"],
      provenance: "/workspace/lab/MEMORY.md",
      status: "active",
      updatedAt: "2026-12-22T12:00:00.000Z",
      links: ["Shared Team Library"],
    });
    expect(slice.pages.some((p) => p.id === "concept.shared-team-library")).toBe(true);
  });
});
