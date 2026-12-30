import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { createSquadProposalStore, proposalManifestObject } from "../../src/squad/proposals/squad-proposals.js";
import { exportSquadTemplates, SQUAD_EXPORT_FILE } from "../../src/templates/template-export.js";
import { importSquadExport, reviewSquadExport } from "../../src/templates/template-import.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

async function exported() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-import-")));
  roots.push(root);
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    version: "1.4.2",
    id: "squad-alpha",
    name: "Alpha Squad",
    modelRouting: "local-only",
    sharedDir: path.join(root, "home", "shared"),
    privateRoot: path.join(root, "home", "private"),
    coordinator: { id: "member-one", role: "planner", model: "acme/large", identity: { name: "Ada", emoji: "🧭" } },
    specialists: [
      { id: "member-two", role: "builder", model: "acme/compact", domain: "delivery", persona: "Builds what the plan says.", tools: { deny: ["exec"] }, identity: { name: "Bea" } },
      { id: "member-three", source: "host", role: "reviewer", domain: "review" },
    ],
    ephemerals: [{
      id: "scout",
      purpose: "read-only survey",
      thinking: "low",
      role: "Reviewer",
      identity: { name: "Scout", emoji: "🛰️" },
    }],
    workflows: [
      {
        id: "ship",
        steps: [
          { id: "plan", title: "Plan", runner: "member-one" },
          { id: "build", title: "Build", runner: "member-two", needs: ["plan"], approval: { prompt: "Build it?" } },
        ],
      },
    ],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  const outDir = path.join(root, "export");
  const result = await exportSquadTemplates(parsed.manifest, { manifestDir: path.join(root, "home"), outDir });
  const store = createSquadProposalStore(path.join(root, "squads", ".proposals"));
  return { root, outDir, result, store, manifest: parsed.manifest };
}

describe("importSquadExport", () => {
  it("files an exported squad as one pending proposal whose members and workflows equal the original", async () => {
    const { root, outDir, result, store, manifest } = await exported();
    expect(result.squadFile).toBe(path.join(outDir, SQUAD_EXPORT_FILE));
    const text = await fs.readFile(result.squadFile, "utf8");
    expect(text).not.toContain(path.join(root, "home"));

    const imported = await importSquadExport(outDir, { store });
    if (!imported.ok) throw new Error(imported.errors.join("; "));
    expect(imported.packages).toEqual([path.join(outDir, "member-one"), path.join(outDir, "member-two")]);
    const pending = await store.list();
    expect(pending.map((proposal) => proposal.id)).toEqual([imported.proposal.id]);
    expect(pending[0]).toMatchObject({ status: "pending", proposedBy: "import" });

    const rebuilt = parseSquadManifest(
      proposalManifestObject(pending[0]!.squad, { sharedDir: path.join(root, "new", "shared"), privateRoot: path.join(root, "new", "private") }),
    );
    if (!rebuilt.ok) throw new Error(rebuilt.errors.join("; "));
    const shape = (squad: SquadManifest) => ({
      id: squad.id,
      name: squad.name,
      version: squad.version,
      modelRouting: squad.modelRouting,
      members: [squad.coordinator, ...squad.specialists].map((member) => ({
        id: member.id,
        role: member.role,
        domain: "domain" in member ? member.domain : undefined,
        model: member.model,
        persona: member.persona,
        tools: member.tools,
        name: member.identity?.name,
        emoji: member.identity?.emoji,
      })),
      ephemerals: squad.ephemerals,
      workflows: squad.workflows,
    });
    expect(shape(rebuilt.manifest)).toEqual(shape(manifest));
    expect(rebuilt.manifest.coordinator).toMatchObject({ source: "template", template: path.join(outDir, "member-one") });
    expect(rebuilt.manifest.specialists.map((member) => [member.source, member.template])).toEqual([
      ["template", path.join(outDir, "member-two")],
      ["host", undefined],
    ]);
  });

  it("files nothing when the directory holds no export or a member's package is gone", async () => {
    const { root, outDir, store } = await exported();
    const none = await importSquadExport(path.join(root, "home"), { store });
    expect(none.ok).toBe(false);
    await fs.rm(path.join(outDir, "member-two"), { recursive: true });
    const missing = await importSquadExport(outDir, { store });
    expect(missing).toEqual({ ok: false, errors: [`member-two: no Template package at ${path.join(outDir, "member-two")}`] });
    expect(await store.list()).toEqual([]);
  });

  it("refuses a package path that leaves the export directory", async () => {
    const { outDir, store } = await exported();
    const file = path.join(outDir, SQUAD_EXPORT_FILE);
    const document = JSON.parse(await fs.readFile(file, "utf8")) as { squad: { coordinator: { template: string } } };
    document.squad.coordinator.template = "./../elsewhere";
    await fs.writeFile(file, JSON.stringify(document));
    const result = await importSquadExport(outDir, { store });
    expect(result.ok).toBe(false);
    expect(await store.list()).toEqual([]);
  });

  it("deduplicates shared ./pkg paths in importSquadExport and reviewSquadExport", async () => {
    const { outDir, store } = await exported();
    const file = path.join(outDir, SQUAD_EXPORT_FILE);
    const document = JSON.parse(await fs.readFile(file, "utf8")) as {
      squad: { coordinator: { template: string }; specialists: Array<Record<string, unknown>> };
    };
    document.squad.specialists = [
      { ...document.squad.specialists[0]!, source: "template", template: document.squad.coordinator.template },
    ];
    await fs.writeFile(file, JSON.stringify(document));

    const reviewed = await reviewSquadExport(outDir);
    if (!reviewed.ok) throw new Error(reviewed.errors.join("; "));
    expect(reviewed.packages).toEqual(["./member-one"]);
    const filePaths = reviewed.files.map((entry) => entry.path);
    expect(new Set(filePaths).size).toBe(filePaths.length);

    const imported = await importSquadExport(outDir, { store });
    if (!imported.ok) throw new Error(imported.errors.join("; "));
    expect(imported.packages).toEqual([path.join(outDir, "member-one")]);
  });

  it("round-trips media-studio preserving delegates, owner, private memory, isolation, and context mode", async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-import-media-")));
    roots.push(root);
    const { instantiatePreset } = await import("../../src/templates/presets.js");
    const { privateStudio } = await import("../helpers/private-studio.js");
    const { evaluateProposal } = await import("../../src/squad/proposals/squad-proposals.js");
    const { squadExportDocument } = await import("../../src/templates/template-export.js");
    const preset = await privateStudio();
    const instantiated = parseSquadManifest(instantiatePreset(preset, {
      squadId: "ms-exp",
      sharedDir: path.join(root, "shared"),
      privateRoot: path.join(root, "private"),
    }));
    if (!instantiated.ok) throw new Error(instantiated.errors.join("; "));
    const { createSquadRegistry } = await import("../../src/squad/squad-registry.js");
    const doc = squadExportDocument(instantiated.manifest, new Set());
    const evaluated = await evaluateProposal(doc.squad, { registry: createSquadRegistry({ squadsDir: path.join(root, "new-squads") }) });
    expect(evaluated.errors).toEqual([]);
    expect(evaluated.manifest).toBeDefined();
    if (!evaluated.manifest) return;
    expect(evaluated.manifest.specialists.find((s) => s.delegates?.length)?.delegates?.length).toBeGreaterThan(0);
    expect(evaluated.manifest.ephemerals.some((e) => e.memory === "private" && Boolean(e.owner))).toBe(true);
    expect(evaluated.manifest.workflows?.some((w) => w.steps.some((s) => s.ephemeralMode === "context"))).toBe(true);
  });
});
