import fs from "node:fs/promises";
import { once } from "node:events";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { CLIP_PATH, createClipHandler } from "../../src/clip/route.js";
import { buildLibrarySnapshot, createLibraryCache, readSharedFile } from "../../src/control-ui/library/library-data.js";
import { runPanelAction, type PanelActionDeps } from "../../src/control-ui/panel/panel-actions.js";
import { readWikiSlice } from "../../src/library/wiki-vault.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { createStaticRegistry } from "../helpers/static-registry.js";

const tmpRoots: string[] = [];

async function makeTmp(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clip-lib-e2e-"));
  tmpRoots.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tmpRoots.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

function makeManifest(root: string, withLibrarian: boolean): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "lab",
    name: "Knowledge Lab",
    sharedDir: path.join(root, "shared"),
    privateRoot: path.join(root, "private"),
    coordinator: { id: "lab-lead", role: "research director" },
    specialists: withLibrarian
      ? [{ id: "lab-librarian", role: "librarian", domain: "library", source: "template", template: "stock:librarian" }]
      : [{ id: "lab-analyst", role: "analyst", domain: "analysis" }],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

function panelDeps(manifest: SquadManifest, opts: { failAssign?: boolean } = {}): { deps: PanelActionDeps; assignCalls: Array<{ member: string; task: string; labels?: string[] }> } {
  const assignCalls: Array<{ member: string; task: string; labels?: string[] }> = [];
  const deps: PanelActionDeps = {
    run: async () => ({ code: 0, stdout: "{}", stderr: "" }),
    getManifest: () => manifest,
    manifestPath: path.join(manifest.privateRoot, "squad.json"),
    identitySet: async () => ({ ok: true, id: manifest.coordinator.id, hostApplied: false, hostSkippedReason: "" }),
    upsertBoard: async () => ({ ok: true, boardId: manifest.id }),
    createCard: async (spec) => {
      if (opts.failAssign) return { ok: false, errors: ["workboard disabled"] };
      assignCalls.push({ member: spec.agentId, task: spec.title, labels: spec.labels });
      return { ok: true, cardId: "card-clip-1" };
    },
    createLinkedCard: async () => ({ ok: true, cardId: "card-linked" }),
    mkdir: async () => undefined,
    writeNewFile: async () => {},
    getLiveCards: async () => [],
    now: () => Date.parse("2026-12-22T15:00:00.000Z"),
  };
  return { deps, assignCalls };
}

describe("clip-create panel action", () => {
  it("reconciles a lost create response against archived cards without starting the card twice", async () => {
    const manifest = makeManifest(await makeTmp(), false);
    const { deps } = panelDeps(manifest);
    const args = { url: "https://example.org/document", title: "Document", markdown: "Text" };
    const keys: string[] = [];
    deps.createCard = async (spec) => {
      keys.push(spec.idempotencyKey!);
      return { ok: false, errors: ["response lost"] };
    };
    expect(await runPanelAction(deps, "clip-create", args)).toMatchObject({ ok: true, cardReason: "response lost" });
    expect(keys[0]).toMatch(/^clawsquads:clip:/);
    const methods: string[] = [];
    deps.callGateway = async (method, params) => {
      methods.push(method);
      expect(params?.boardId).toBe(manifest.id);
      return { cards: [{ id: "prior", metadata: { archivedAt: 42, automation: { idempotencyKey: keys[0] } } }] } as never;
    };
    expect(await runPanelAction(deps, "clip-create", args)).toMatchObject({ ok: true, existing: true, card: { id: "prior" } });
    expect(await runPanelAction(deps, "clip-create", args)).toMatchObject({ ok: true, existing: true, card: null });
    expect(keys).toHaveLength(1);
    expect(methods).toEqual(["workboard.cards.list"]);
  });

  it("writes clip markdown, assigns ingest card to librarian (or coordinator), deduplicates, and degrades when Workboard fails", async () => {
    const root = await makeTmp();
    const manifest = makeManifest(root, true);
    const { deps, assignCalls } = panelDeps(manifest);

    const created = await runPanelAction(deps, "clip-create", {
      url: "https://example.com/notes",
      title: "Team Library Guide",
      tags: ["library", "research"],
      markdown: "# Notes\n\nKeep citations.",
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.existing).toBe(false);
    expect(created.relPath).toBe("clips/2026-12-22-team-library-guide.md");
    expect(created.fileKey).toBe("file:clips/2026-12-22-team-library-guide.md");
    expect(created.card).toEqual({ id: "card-clip-1", member: "lab-librarian" });
    expect(assignCalls).toEqual([{ member: "lab-librarian", task: "Ingest clip: Team Library Guide", labels: ["clip"] }]);

    const dup = await runPanelAction(deps, "clip-create", {
      url: "https://example.com/notes",
      title: "Team Library Guide",
      tags: ["library", "research"],
      markdown: "# Notes\n\nKeep citations.",
    });
    expect(dup.ok).toBe(true);
    if (dup.ok) expect(dup.existing).toBe(true);
    expect(assignCalls).toHaveLength(1);

    const noLib = makeManifest(await makeTmp(), false);
    const fallback = panelDeps(noLib, { failAssign: true });
    const degraded = await runPanelAction(fallback.deps, "clip-create", {
      url: "https://example.com/fallback",
      title: "Fallback Clip",
      markdown: "Body text.",
    });
    expect(degraded.ok).toBe(true);
    if (degraded.ok) {
      expect(degraded.card).toBeNull();
      expect(degraded.cardReason).toBe("workboard disabled");
    }
  });
});

describe("ClawClip HTTP -> library cache expiry -> reader pipeline", () => {
  it("publishes one readable clip and refreshes the cache for concurrent saves", async () => {
    const root = await makeTmp();
    const manifest = makeManifest(root, true);
    await fs.mkdir(manifest.sharedDir, { recursive: true });
    const registry = createStaticRegistry([{ id: manifest.id, path: path.join(root, "squad.json"), manifest }]);

    const cache = createLibraryCache(60_000, (m) =>
      buildLibrarySnapshot({ manifest: m, readWiki: async () => ({ ok: false, reason: "off", errorSummary: "off", ms: 0 }) }),
    );
    const before = await cache(manifest);
    expect(before.shared.files.filter((f) => f.name.startsWith("clips/"))).toEqual([]);

    const handler = createClipHandler({
      registry,
      now: () => new Date("2026-12-22T15:30:00.000Z"),
      onWritten: (m) => cache.expire(m),
      assign: async () => { throw new Error("Ingest is disabled for this request"); },
    });

    const body = JSON.stringify({
      squad: manifest.id,
      url: "https://docs.example.com/clip",
      title: "Pipeline Test Clip",
      tags: ["demo"],
      markdown: "## Summary\n\n" + "Cited note.\n".repeat(25_000),
      ingest: false,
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
      const results = await Promise.all(responses.map((response) => response.json()));
      expect(results.every((result) => result.ok && !result.cardReason)).toBe(true);
      expect(results.filter((result) => result.existing)).toHaveLength(1);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }

    const after = await cache(manifest);
    const clip = after.shared.files.find((f) => f.name === "clips/2026-12-22-pipeline-test-clip.md");
    expect(clip).toBeDefined();
    const read = await readSharedFile(manifest.sharedDir, clip!.name);
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.body).toContain("Cited note.");
  });
});

describe("memory-wiki 2026.12.17 frontmatter contract", () => {
  it("parses pageType, bridgeAgentIds, sourcePath, status, updatedAt, and Obsidian wikilinks with skipped: 0", async () => {
    const vault = await makeTmp();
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
