import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { formatManifest, writeManifestAtomic } from "../../src/manifest/manifest-write.js";
import { runVoiceAction } from "../../src/control-ui/voice/voice-actions.js";
import {
  bumpManifestVersion,
  listManifestHistory,
  manifestDigest,
  readManifestRevision,
  createManifestText,
  ManifestConflictError,
  restoreManifestRevision,
  SQUAD_HISTORY_MAX,
  summarizeManifestChange,
  undoManifestChange,
  writeManifestText,
} from "../../src/manifest/squad-history.js";
import { readSquadManifest, SquadManifestError } from "../../src/manifest/squad-manifest-file.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { unifiedDiff } from "../../src/manifest/text-diff.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";
import { createInternalBoardPort } from "../../src/workboard/internal-board-store.js";
import { createWorkflowApplier } from "../../src/workflow/workflow-apply.js";
import { restoreWithWorkflowScheduleCleanup } from "../../src/workflow/workflow-schedules.js";
import { cliWorkboardPort } from "../../src/host/host-port.js";
import { workshopRun } from "../helpers/workshop-fixture.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

async function home() {
  const squadsDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-history-")));
  roots.push(squadsDir);
  const dir = path.join(squadsDir, "career");
  await fs.mkdir(dir, { recursive: true });
  const manifestPath = path.join(dir, "squad.json");
  return { squadsDir, manifestPath, read: () => fs.readFile(manifestPath, "utf8") };
}

function m(over: Record<string, unknown> = {}): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "career",
    sharedDir: "/srv/squads/career/shared",
    privateRoot: "/srv/squads/career/private",
    coordinator: { id: "mira", role: "coordinator" },
    specialists: [{ id: "scout", domain: "search" }],
    ...over,
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

const probe = (purpose: string) => ({ ephemerals: [{ id: "probe", purpose }] });
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

describe("manifest history", () => {
  it("refuses schedule cleanup for a restore planned from a superseded manifest", async () => {
    const { squadsDir, manifestPath, read } = await home();
    await writeManifestAtomic(manifestPath, m());
    const scheduled = m({ workflows: [{ id: "wf", steps: [{ id: "s1", title: "Step 1", runner: "scout" }] }] });
    await writeManifestAtomic(manifestPath, scheduled);
    const newer = { ...scheduled, name: "Concurrent edit" };
    const workboard = createInternalBoardPort({ run: workshopRun, stateDir: path.join(squadsDir, "boards"), readOnly: true });
    const commands: string[][] = [];
    const restore = restoreWithWorkflowScheduleCleanup(async (args) => {
      commands.push(args);
      return { code: 0, stdout: '{"jobs":[]}', stderr: "" };
    }, manifestPath, 1, async (change) => {
      await writeManifestAtomic(manifestPath, newer);
      return restoreManifestRevision(manifestPath, 1, { ...change, workboard });
    });

    await expect(restore).rejects.toBeInstanceOf(ManifestConflictError);
    expect(commands).toEqual([]);
    expect(await read()).toBe(formatManifest(newer));
  });

  it("rejects a stale voice edit from either file reader", async () => {
    const { manifestPath, squadsDir, read } = await home();
    await writeManifestAtomic(manifestPath, m());
    const fromFile = await readSquadManifest(manifestPath);
    const fromRegistry = createSquadRegistry({ squadsDir }).get("career")!.manifest!;
    const newer = m({ name: "Newer name" });
    await writeManifestAtomic(manifestPath, newer);
    for (const manifest of [fromFile, fromRegistry]) {
      const result = await runVoiceAction(
        { manifest, manifestPath, writeManifest: writeManifestAtomic },
        "voice-set", { memberId: "scout", voiceId: "alloy" },
      );
      expect(result.ok).toBe(false);
      expect(await read()).toEqual(formatManifest(newer));
    }
  });

  it("keeps each replaced revision with who changed it, when and what changed", async () => {
    const { manifestPath, read } = await home();
    const first = formatManifest(m());
    const second = formatManifest(m(probe("survey")));
    await writeManifestText(manifestPath, first, { actor: "cli" }, fs, () => new Date("2026-01-02T03:04:05.000Z"));
    await writeManifestAtomic(manifestPath, m(probe("survey")), { actor: "tab" });
    await writeManifestAtomic(manifestPath, m(probe("deep survey")));

    const history = await listManifestHistory(manifestPath);
    expect(history.current).toEqual({ rev: 3, digest: manifestDigest(await read()), at: expect.stringMatching(ISO), actor: "clawsquads", summary: "ephemerals ~probe" });
    expect(history.revisions).toEqual([
      { rev: 2, digest: manifestDigest(second), at: expect.stringMatching(ISO), actor: "tab", summary: "ephemerals +probe" },
      { rev: 1, digest: manifestDigest(first), at: "2026-01-02T03:04:05.000Z", actor: "cli", summary: "created" },
    ]);
    expect(await readManifestRevision(manifestPath, 2)).toMatchObject({ rev: 2, text: second });
    expect(await readManifestRevision(manifestPath)).toMatchObject({ rev: 3, text: await read() });
    expect(await readManifestRevision(manifestPath, 7)).toBeUndefined();
  });

  it("restores a kept revision byte for byte, and the restore can be undone", async () => {
    const { manifestPath, read } = await home();
    const first = formatManifest(m());
    await writeManifestAtomic(manifestPath, m(), { actor: "cli" });
    await writeManifestAtomic(manifestPath, m({ name: "Career crew" }), { actor: "tab" });

    const restored = await restoreManifestRevision(manifestPath, 1, { actor: "cli" });
    expect(await read()).toBe(first);
    expect(restored).toMatchObject({ rev: 3, digest: manifestDigest(first), actor: "cli", summary: "restored revision 1" });

    const undone = await undoManifestChange(manifestPath, { actor: "cli" });
    expect(undone).toMatchObject({ restored: 2, current: { rev: 4, actor: "cli", summary: "undid revision 3" } });
    expect(await read()).toBe(formatManifest(m({ name: "Career crew" })));
    expect((await listManifestHistory(manifestPath)).revisions.map((revision) => revision.rev)).toEqual([3, 2, 1]);
  });

  it("undoing a coordinator's workflow apply removes that workflow", async () => {
    const { squadsDir, manifestPath, read } = await home();
    await writeManifestAtomic(manifestPath, m(), { actor: "cli" });
    const before = await read();
    const apply = createWorkflowApplier({ registry: createSquadRegistry({ squadsDir }) });
    const workflow = {
      id: "job-hunt",
      steps: [
        { id: "find", title: "Find roles", runner: "scout" },
        { id: "apply", title: "Apply", runner: "mira", needs: ["find"] },
      ],
    };
    expect(await apply("career", workflow)).toEqual({ ok: true });
    expect((JSON.parse(await read()) as { workflows: Array<{ id: string }> }).workflows.map((entry) => entry.id)).toEqual(["job-hunt"]);
    expect((await listManifestHistory(manifestPath)).current).toMatchObject({ rev: 2, actor: "mira", summary: "workflows +job-hunt" });

    await expect(undoManifestChange(manifestPath, { actor: "cli" })).rejects.toThrow(/Workboard unavailable/);
    await expect(apply("career", { ...workflow, name: "Changed" })).resolves.toMatchObject({
      ok: false, errors: [expect.stringContaining("Workboard unavailable")],
    });
    expect((await listManifestHistory(manifestPath)).current?.rev).toBe(2);
    await undoManifestChange(manifestPath, { actor: "cli", workboard: cliWorkboardPort(workshopRun) });
    expect(await read()).toBe(before);
  });

  it("allows a kept revision to repair a malformed current manifest", async () => {
    const { manifestPath, read } = await home();
    await writeManifestAtomic(manifestPath, m());
    const original = await read();
    await writeManifestAtomic(manifestPath, m({ name: "Later" }));
    await fs.writeFile(manifestPath, "{");
    await restoreManifestRevision(manifestPath, 1);
    expect(await read()).toBe(original);
  });

  it("keeps a manifest that was edited outside ClawSquads as a revision that was not recorded", async () => {
    const { manifestPath } = await home();
    await writeManifestAtomic(manifestPath, m(), { actor: "cli" });
    const edited = formatManifest(m({ name: "Hand edit" }));
    await fs.writeFile(manifestPath, edited);
    expect((await listManifestHistory(manifestPath)).current).toMatchObject({ rev: 2, actor: "unknown", summary: "not recorded", digest: manifestDigest(edited) });

    await writeManifestAtomic(manifestPath, m({ name: "Tab edit" }), { actor: "tab" });
    const history = await listManifestHistory(manifestPath);
    expect(history.current).toMatchObject({ rev: 3, actor: "tab", summary: "name" });
    expect(history.revisions).toMatchObject([{ rev: 2, actor: "unknown", summary: "not recorded", digest: manifestDigest(edited) }]);
  });

  it("records who created a manifest that was written with an exclusive create", async () => {
    const { manifestPath } = await home();
    const text = formatManifest(m());
    await createManifestText(manifestPath, text, { actor: "cli" }, () => new Date("2026-01-02T03:04:05.000Z"));
    await expect(createManifestText(manifestPath, "other")).rejects.toThrow("already exists");
    await writeManifestAtomic(manifestPath, m({ name: "Career crew" }), { actor: "tab" });
    expect((await listManifestHistory(manifestPath)).revisions).toEqual([
      { rev: 1, digest: manifestDigest(text), at: "2026-01-02T03:04:05.000Z", actor: "cli", summary: "created" },
    ]);
  });

  it("writing the same manifest again adds no revision", async () => {
    const { manifestPath } = await home();
    await writeManifestAtomic(manifestPath, m(), { actor: "cli" });
    const { ino } = await fs.stat(manifestPath);
    await writeManifestAtomic(manifestPath, m(), { actor: "tab" });
    expect((await fs.stat(manifestPath)).ino).toBe(ino);
    expect(await listManifestHistory(manifestPath)).toMatchObject({ current: { rev: 1, actor: "cli" }, revisions: [] });
  });

  it(`keeps the newest ${SQUAD_HISTORY_MAX} replaced revisions`, async () => {
    const { manifestPath } = await home();
    for (let n = 1; n <= SQUAD_HISTORY_MAX + 3; n += 1) await writeManifestAtomic(manifestPath, m({ name: `Crew ${n}` }), { actor: "cli" });
    const history = await listManifestHistory(manifestPath);
    expect(history.current?.rev).toBe(SQUAD_HISTORY_MAX + 3);
    expect(history.revisions).toHaveLength(SQUAD_HISTORY_MAX);
    expect(history.revisions[0]?.rev).toBe(SQUAD_HISTORY_MAX + 2);
    expect(history.revisions.at(-1)?.rev).toBe(3);
  }, 30_000);

  it("refuses to restore a revision that is not kept or is not a valid manifest, and leaves the manifest alone", async () => {
    const { manifestPath, read } = await home();
    await fs.writeFile(manifestPath, JSON.stringify({ schemaVersion: 1, id: "career" }));
    await writeManifestAtomic(manifestPath, m(), { actor: "cli" });
    const current = await read();

    const refused = await restoreManifestRevision(manifestPath, 1).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(SquadManifestError);
    expect((refused as SquadManifestError).message).toBe("revision 1 is not a valid squad manifest");
    expect((refused as SquadManifestError).errors.length).toBeGreaterThan(0);
    await expect(restoreManifestRevision(manifestPath, 9)).rejects.toThrow("revision 9 is not kept");
    expect(await read()).toBe(current);
    expect((await listManifestHistory(manifestPath)).current?.rev).toBe(2);
  });

  it("a write that fails keeps the manifest and its history as they were", async () => {
    const { manifestPath, read } = await home();
    await writeManifestAtomic(manifestPath, m(), { actor: "cli" });
    const before = await read();
    const lost = m({ name: "Lost" });

    const noSpace = { writeFile: async () => { throw new Error("ENOSPC"); }, rename: fs.rename, rm: fs.rm };
    await expect(writeManifestAtomic(manifestPath, lost, { actor: "tab" }, noSpace)).rejects.toThrow("ENOSPC");
    const noRename = { writeFile: fs.writeFile, rename: async () => { throw new Error("EXDEV"); }, rm: fs.rm };
    await expect(writeManifestAtomic(manifestPath, lost, { actor: "tab" }, noRename)).rejects.toThrow("EXDEV");

    expect(await read()).toBe(before);
    expect(await listManifestHistory(manifestPath)).toMatchObject({ current: { rev: 1, actor: "cli", summary: "created" }, revisions: [] });
    expect((await fs.readdir(path.dirname(manifestPath))).sort()).toEqual([".history", "squad.json"]);

    await writeManifestAtomic(manifestPath, m({ name: "Kept" }), { actor: "tab" });
    const history = await listManifestHistory(manifestPath);
    expect(history.current).toMatchObject({ rev: 2, actor: "tab", summary: "name" });
    expect(history.revisions).toMatchObject([{ rev: 1, actor: "cli", summary: "created" }]);
  });

  it("keeps every revision when two manifest writers overlap", async () => {
    const { manifestPath } = await home();
    await writeManifestAtomic(manifestPath, m());
    await Promise.all([
      writeManifestAtomic(manifestPath, m({ name: "First edit" })),
      writeManifestAtomic(manifestPath, m({ name: "Second edit" })),
    ]);
    const history = await listManifestHistory(manifestPath);
    expect(history.current?.rev).toBe(3);
    expect(history.revisions.map((revision) => revision.rev)).toEqual([2, 1]);
    const edits = await Promise.all([readManifestRevision(manifestPath, 2), readManifestRevision(manifestPath, 3)]);
    expect(edits.map((revision) => JSON.parse(revision!.text).name).sort()).toEqual(["First edit", "Second edit"]);
  });
});

describe("summarizeManifestChange", () => {
  const text = (value: unknown) => JSON.stringify(value);

  it("names the keys a change touched and the ids added, removed and edited", () => {
    expect(summarizeManifestChange(undefined, text({ id: "s" }))).toBe("created");
    expect(
      summarizeManifestChange(
        text({ name: "A", specialists: [{ id: "x" }, { id: "y", role: "builder" }] }),
        text({ name: "B", specialists: [{ id: "y", role: "reviewer" }, { id: "z" }], workflows: [{ id: "ship" }] }),
      ),
    ).toBe("name; specialists +z -x ~y; workflows +ship");
    expect(summarizeManifestChange(text({ list: [{ id: "x" }, { id: "y" }] }), text({ list: [{ id: "y" }, { id: "x" }] }))).toBe("list reordered");
    expect(summarizeManifestChange(text({ sandbox: { enabled: true } }), text({ sandbox: { enabled: false } }))).toBe("sandbox");
  });

  it("says formatting when only the layout changed and rewritten when the old text was not JSON", () => {
    expect(summarizeManifestChange(text({ a: 1 }), `${JSON.stringify({ a: 1 }, null, 2)}\n`)).toBe("formatting");
    expect(summarizeManifestChange("ORIGINAL", text({ a: 1 }))).toBe("rewritten");
  });
});

describe("unifiedDiff", () => {
  const before = `${["a", "b", "c", "d", "e", "f", "g", "h"].join("\n")}\n`;
  const after = `${["a", "b", "c", "D", "e", "f", "g", "h", "i"].join("\n")}\n`;

  it("shows the changed lines in hunks with their line numbers and context", () => {
    expect(unifiedDiff(before, after, { from: "revision 1", to: "revision 2", context: 1 })).toEqual([
      "--- revision 1",
      "+++ revision 2",
      "@@ -3,3 +3,3 @@",
      " c",
      "-d",
      "+D",
      " e",
      "@@ -8,1 +8,2 @@",
      " h",
      "+i",
    ]);
  });

  it("is empty for identical text and puts nearby changes in one hunk", () => {
    expect(unifiedDiff(before, before, { from: "a", to: "b" })).toEqual([]);
    expect(unifiedDiff(before, after, { from: "a", to: "b" })).toEqual([
      "--- a",
      "+++ b",
      "@@ -1,8 +1,9 @@",
      " a",
      " b",
      " c",
      "-d",
      "+D",
      " e",
      " f",
      " g",
      " h",
      "+i",
    ]);
  });
});

describe("a write made from an older manifest", () => {
  it("is refused and leaves the manifest as it is; a write made from the current one lands", async () => {
    const { manifestPath, read } = await home();
    const first = await writeManifestText(manifestPath, formatManifest(m()), { actor: "tab" });
    const second = await writeManifestText(manifestPath, formatManifest(m({ name: "Second" })), { actor: "tab", baseDigest: first.digest });
    expect(second.rev).toBe(first.rev + 1);
    await expect(
      writeManifestText(manifestPath, formatManifest(m({ name: "Third" })), { actor: "tab", baseDigest: first.digest }),
    ).rejects.toBeInstanceOf(ManifestConflictError);
    expect(await read()).toBe(formatManifest(m({ name: "Second" })));
    expect((await listManifestHistory(manifestPath)).current?.rev).toBe(second.rev);
  });
});

describe("raising the squad's version", () => {
  it("writes only the version, as a revision that undo takes back", async () => {
    const { manifestPath, read } = await home();
    await writeManifestText(manifestPath, formatManifest(m(probe("survey"))), { actor: "cli" });
    const before = JSON.parse(await read()) as Record<string, unknown>;

    const result = await bumpManifestVersion(manifestPath, "minor", { actor: "tab" });
    expect(result).toMatchObject({ from: "0.1.0", to: "0.2.0", current: { rev: 2, actor: "tab", summary: "version 0.1.0 to 0.2.0" } });
    const after = JSON.parse(await read()) as Record<string, unknown>;
    expect(Object.keys(after).slice(0, 2)).toEqual(["schemaVersion", "version"]);
    expect(after).toEqual({ ...before, version: "0.2.0" });
    const parsed = parseSquadManifest(after);
    expect(parsed.ok && parsed.manifest.version).toBe("0.2.0");

    expect((await bumpManifestVersion(manifestPath, "patch")).to).toBe("0.2.1");
    await undoManifestChange(manifestPath);
    expect(JSON.parse(await read())).toEqual({ ...before, version: "0.2.0" });
  });

  it("leaves a manifest that does not validate, or is not there, as it is", async () => {
    const { manifestPath, read } = await home();
    await expect(bumpManifestVersion(manifestPath, "patch")).rejects.toBeInstanceOf(SquadManifestError);
    await fs.writeFile(manifestPath, JSON.stringify({ schemaVersion: 1, id: "career" }));
    const text = await read();
    await expect(bumpManifestVersion(manifestPath, "patch")).rejects.toBeInstanceOf(SquadManifestError);
    expect(await read()).toBe(text);
    expect((await listManifestHistory(manifestPath)).revisions).toEqual([]);
  });

  it("throws SquadManifestError when replacing a workflow manifest with invalid JSON", async () => {
    const { manifestPath, read } = await home();
    await writeManifestAtomic(manifestPath, m({
      workflows: [{ id: "wf", steps: [{ id: "s1", title: "Step 1", runner: "scout" }] }],
    }));
    const before = await read();
    await expect(writeManifestText(manifestPath, "{not-valid-json")).rejects.toBeInstanceOf(SquadManifestError);
    expect(await read()).toBe(before);
  });
});
