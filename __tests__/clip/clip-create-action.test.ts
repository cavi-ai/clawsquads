import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { runPanelAction, type PanelActionDeps } from "../../src/control-ui/panel/panel-actions.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";

const tmpRoots: string[] = [];

async function makeTmp(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clip-create-action-"));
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
