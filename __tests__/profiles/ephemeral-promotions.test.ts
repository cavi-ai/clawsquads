import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeManifestAtomic } from "../../src/manifest/manifest-write.js";
import { createLedgerSampler } from "../../src/ledger/sampler.js";
import { openLedger, type Ledger } from "../../src/ledger/store.js";
import { parseSquadManifest, PRIVATE_MEMORY_TOOLS, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { manifestReadDigest, readSquadManifestSync } from "../../src/manifest/squad-manifest-file-sync.js";
import { ephemeralPromotions } from "../../src/profiles/ephemeral/ephemeral-promotions.js";
import { openclawCliRunner } from "../../src/runners/claws-add-runner.js";
import { instantiatePreset } from "../../src/templates/presets.js";
import { privateStudio } from "../helpers/private-studio.js";
import { buildWorkflowStepCardSpec, type WorkflowBoardCard } from "../../src/workflow/workflow-run.js";

const day = 86_400_000;
const now = Date.UTC(2026, 2, 31, 12);
const range = { since: now - 30 * day, now };

function squad(mode?: "backed" | "private") {
  const parsed = parseSquadManifest({
    schemaVersion: 1, id: "press", sharedDir: "/press/shared", privateRoot: "/press/private",
    coordinator: { id: "lead" }, specialists: [{ id: "editor", domain: "editing" }],
    ephemerals: [{
      id: "sources", purpose: "Check sources",
      ...(mode === "private" ? { owner: "lead", memory: "private", tools: { allow: PRIVATE_MEMORY_TOOLS } }
        : mode === "backed" ? { isolation: "backing", tools: { allow: ["read"] } } : {}),
    }],
    workflows: ["brief", "article"].map((id, index) => ({
      id, steps: [{ id: "check", title: "Check sources", runner: index && mode !== "private" ? "editor" : "lead", ephemeral: "sources" }],
    })),
  });
  if (!parsed.ok) throw new Error(parsed.errors.join(", "));
  return parsed.manifest;
}

describe("advisory promotion evidence", () => {
  let store: Ledger;
  let sampler: ReturnType<typeof createLedgerSampler>;
  let cards: Map<string, WorkflowBoardCard>;
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "promotion-"));
    cards = new Map();
    store = openLedger(path.join(dir, "ledger.sqlite"));
    sampler = createLedgerSampler({ run: openclawCliRunner(), store, now: () => now, readFile });
  });
  afterEach(async () => {
    store.close();
    await rm(dir, { recursive: true, force: true });
  });

  async function record(manifest: SquadManifest, run: number, daysAgo: number, options: {
    workflow?: number; step?: number; status?: string; session?: string;
  } = {}) {
    const workflow = manifest.workflows![options.workflow ?? 0]!;
    const step = workflow.steps[options.step ?? 0]!;
    const built = buildWorkflowStepCardSpec({ manifest, workflow, step, run, parents: [] });
    if (!built.ok) throw new Error("Expected a workflow card");
    const id = "card-" + cards.size;
    const card = {
      id, agentId: built.spec.agentId, status: options.status ?? "done",
      completedAt: now - daysAgo * day, sessionKey: options.session ?? "session-" + id, runId: "run-" + id,
      metadata: { automation: { idempotencyKey: built.spec.idempotencyKey } }, labels: built.spec.labels,
    };
    cards.set(id, card);
    await sampler.sampleCards(manifest, [card]);
    return card;
  }
  function recommendations(manifest: SquadManifest) {
    return ephemeralPromotions(manifest, cards, store.listRuns(), store.listStamps(), range);
  }

  it("counts separate days and runs without exposing session keys or changing the roster", async () => {
    const manifest = squad();
    const before = JSON.stringify(manifest);
    await record(manifest, 1, 2);
    await record(manifest, 2, 2);
    await record(manifest, 3, 2);
    expect(recommendations(manifest)).toEqual([]);
    await record(manifest, 4, 1);
    expect(recommendations(manifest)).toEqual([{
      id: "sources", target: "hybrid", evidence: "workflow-sessions", sessions: 4, days: 2,
      workflows: ["brief"], runners: ["lead"], lastAt: now - day,
    }]);
    expect(JSON.stringify(manifest)).toBe(before);
  });

  it("ignores retry duplicates, failed, pending, stale, foreign and unattributed work", async () => {
    const manifest = squad();
    await record(manifest, 1, 2);
    await record(manifest, 1, 1);
    await record(manifest, 2, 2, { session: "reused" });
    await record(manifest, 3, 1, { session: "reused" });
    await record(manifest, 4, 1, { status: "blocked" });
    await record(manifest, 5, 1, { status: "review" });
    await record(manifest, 6, 31);
    await record(manifest, 7, -1);
    await record({ ...manifest, id: "other" }, 8, 1);
    const untagged = await record(manifest, 9, 1);
    cards.set(untagged.id, { ...untagged, labels: [], title: "eph:sources" });
    const otherSession = await record(manifest, 10, 1);
    cards.set(otherSession.id, { ...otherSession, sessionKey: "changed" });
    expect(recommendations(manifest)).toEqual([]);
  });

  it("requires sustained work for multiple runners and workflows before suggesting a specialist", async () => {
    const manifest = squad("backed");
    for (let i = 1; i <= 6; i++) await record(manifest, i, i);
    expect(recommendations(manifest)).toEqual([]);
    await record(manifest, 1, 0, { workflow: 1 });
    expect(recommendations(manifest)).toMatchObject([{
      id: "sources", target: "specialist", sessions: 7, workflows: ["article", "brief"], runners: ["editor", "lead"],
    }]);
  });

  it("requires more observations for a private profile restricted to one owner", async () => {
    const manifest = squad("private");
    for (let i = 1; i <= 7; i++) await record(manifest, i, i, { workflow: i % 2 });
    expect(recommendations(manifest)).toEqual([]);
    await record(manifest, 8, 0);
    expect(recommendations(manifest)).toMatchObject([{ target: "specialist", sessions: 8, runners: ["lead"] }]);
  });

  it("counts a director's completed notes steps across both studio workflows, never the producer's cards", async () => {
    const parsed = parseSquadManifest(instantiatePreset(await privateStudio(), {
      squadId: "studio", sharedDir: "/studio/shared", privateRoot: "/studio/private",
    }));
    if (!parsed.ok) throw new Error(parsed.errors.join(", "));
    const manifest = parsed.manifest;
    for (let run = 1; run <= 4; run++) {
      for (const workflow of [0, 1]) {
        await record(manifest, run, run, { workflow });
        await record(manifest, run, run, { workflow, step: 1 });
        if (run < 4 || !workflow) await record(manifest, run, run, { workflow, step: 2 });
      }
    }
    expect(recommendations(manifest)).toEqual([{
      id: "studio-sound-notes", target: "specialist", evidence: "workflow-sessions",
      sessions: 8, days: 4, workflows: ["episode-production", "episode-review"], runners: ["studio-audio"], lastAt: now - day,
    }]);
    const { sessionKey, runId, ...card } = await record(manifest, 4, 4, { workflow: 1, step: 2 });
    const nested = { ...card, execution: { sessionKey, runId } };
    cards.set(card.id, nested);
    expect(recommendations(manifest).find(r => r.id === "studio-cut-notes")).toMatchObject({
      target: "specialist", sessions: 8, days: 4, runners: ["studio-video"],
    });
    for (const mismatch of [{ sessionKey: "different" }, { runId: "different" }, { execution: { sessionKey, runId: "different" } }]) {
      cards.set(card.id, { ...nested, ...mismatch });
      expect(recommendations(manifest).map(r => r.id)).toEqual(["studio-sound-notes"]);
    }
  });

  it("drops obsolete workflow steps and runs stamped under a previous role", async () => {
    const file = path.join(dir, "squad.json");
    await writeManifestAtomic(file, squad());
    const manifest = readSquadManifestSync(file)!;
    store.recordStamp({
      member: "lead", at: now - 10 * day, skills: [],
      squad: { version: manifest.version, digest: manifestReadDigest(manifest)!, rev: 1 },
    });
    for (let i = 1; i <= 3; i++) await record(manifest, i, i);
    expect(recommendations(manifest)).toHaveLength(1);
    expect(ephemeralPromotions(manifest, cards, store.listRuns(), [], range)).toEqual([]);
    const edited = squad();
    edited.workflows![0]!.steps[0]!.title = "A different task";
    expect(recommendations(edited)).toEqual([]);
    await writeManifestAtomic(file, { ...manifest, coordinator: { ...manifest.coordinator, role: "Publisher" } });
    expect(recommendations(readSquadManifestSync(file)!)).toEqual([]);
  });
});
