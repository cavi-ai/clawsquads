import fs from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";

import { openLedger } from "../../src/ledger/store.js";
import { applyWorkshopItem, discardWorkshopItem, findWorkshopItem, listWorkshop } from "../../src/workshop/workshop.js";
import { notesPass, SCOUT_ITEM, SKILL_ITEM, workshopFixture, workshopHostRun, workshopRun } from "../helpers/workshop-fixture.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

describe("listWorkshop", () => {
  it("lists pending proposals first, then the mechanical signals detected from the board", async () => {
    const { deps, manifest, proposals } = await workshopFixture(roots);
    await proposals.put("crew", notesPass as never, "quill");
    const { items, notes } = await listWorkshop(deps, manifest());
    expect(notes).toEqual([]);
    expect(items[0]).toMatchObject({ id: "proposal:notes-pass", source: "proposal", submittedBy: "quill", workflowId: "notes-pass", replaces: false, errors: [] });
    const signal = items.find((item) => item.id === SKILL_ITEM)!;
    expect(signal).toMatchObject({ source: "suggestion", kind: "repeated-sequence", replaces: false, evidence: ["draft-1", "draft-2", "draft-3"] });
    expect(signal.diff).toEqual([]);
    expect(items.slice(1).every((item) => item.source === "suggestion")).toBe(true);
  });

  it("names a source it could not read and still lists the proposals", async () => {
    const { deps, manifest, proposals } = await workshopFixture(roots);
    await proposals.put("crew", notesPass as never, "quill");
    const run: typeof workshopRun = async (args) => (args[0] === "workboard" ? { code: 1, stdout: "", stderr: "board store closed" } : workshopRun(args));
    const { items, notes } = await listWorkshop({ ...deps, sources: { run } }, manifest());
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("board crew was not read: ");
    expect(items[0]!.id).toBe("proposal:notes-pass");
  });
});

describe("squad suggestions in the list", () => {
  it("excludes host-agent-fit recruitment cards and idle-member checks from Workshop", async () => {
    const { deps, manifest } = await workshopFixture(roots);
    const now = Date.UTC(2026, 11, 23, 12);
    const day = 86_400_000;
    const ledger = openLedger(":memory:");
    const ran = (member: string, endedAt: number) =>
      ledger.recordAgentRun({ runId: `${member}-${endedAt}`, member, startedAt: endedAt - 60_000, endedAt, success: true, inputTokens: 10, outputTokens: 5, tokens: 15, calls: 1 });
    ran("quill", now - 20 * day);
    ran("brick", now - day);
    const calls: string[][] = [];
    const run: typeof workshopRun = async (args) => (calls.push(args), workshopHostRun(args));
    const { squad, notes } = await listWorkshop({ ...deps, sources: { run, activity: ledger }, now: () => now }, manifest());
    expect(notes).toEqual([]);
    expect(squad).toEqual([]);
    expect(calls.some((args) => args[0] === "skills" && args.includes("scout"))).toBe(false);
    expect(await applyWorkshopItem({ ...deps, sources: { run: workshopHostRun } }, manifest(), SCOUT_ITEM)).toEqual({
      ok: false,
      errors: [`${SCOUT_ITEM} is a squad suggestion and holds no workflow to apply. Act on it in the ClawSquads tab, or discard it.`],
    });
    ledger.close();
  });

  it("lists workshop items without querying the host agent roster", async () => {
    const { deps, manifest } = await workshopFixture(roots);
    const run: typeof workshopRun = async (args) => (args[0] === "agents" ? { code: 1, stdout: "", stderr: "gateway closed" } : workshopRun(args));
    const { items, squad, notes } = await listWorkshop({ ...deps, sources: { run } }, manifest());
    expect(notes).toEqual([]);
    expect(squad).toEqual([]);
    expect(items.map((item) => item.id)).toContain(SKILL_ITEM);
  });
});

describe("findWorkshopItem", () => {
  it("reads a proposal without reading the host, and names an item that is not there", async () => {
    const { deps, manifest, proposals } = await workshopFixture(roots);
    await proposals.put("crew", notesPass as never, "quill");
    const calls: string[][] = [];
    const quiet = { ...deps, sources: { run: async (args: string[]) => (calls.push(args), workshopRun(args)) } };
    const found = await findWorkshopItem(quiet, manifest(), "proposal:notes-pass");
    expect(found.ok && found.item.workflowId).toBe("notes-pass");
    expect(calls).toEqual([]);
    expect(await findWorkshopItem(quiet, manifest(), "proposal:nope")).toEqual({ ok: false, errors: ['no Workshop item "proposal:nope" in squad crew'] });
    expect(await findWorkshopItem(quiet, manifest(), "nope")).toEqual({ ok: false, errors: ['no Workshop item "nope" in squad crew'] });
    expect(calls.length).toBeGreaterThan(0);
  });
});

describe("a proposal that is submitted again while the operator acts on it", () => {
  const newer = { ...notesPass, goal: "A newer goal nobody has read" };

  it("does not apply a proposal withdrawn while its write was queued", async () => {
    const { deps, manifest, proposals, workflowIds } = await workshopFixture(roots);
    await proposals.put("crew", notesPass, "quill");
    const queued = { ...deps, apply: async (...args: Parameters<typeof deps.apply>) => {
      await proposals.remove("crew", "notes-pass");
      return deps.apply(...args);
    } };
    expect(await applyWorkshopItem(queued, manifest(), "proposal:notes-pass")).toMatchObject({ ok: false });
    expect(await workflowIds()).toEqual([]);
  });

  it.each(["refusal", "exception", "unreadable store"])("reports a written workflow if the pending removal fails with %s", async reason => {
    const { deps, manifest, proposals, workflowIds } = await workshopFixture(roots);
    await proposals.put("crew", notesPass, "quill");
    let readable = true;
    const interrupted = { ...deps, proposals: {
      ...proposals,
      list: async (squadId: string) => readable ? proposals.list(squadId) : [],
      withPending: (squadId: string, digest: string, write: Parameters<typeof proposals.withPending>[2]) =>
        proposals.withPending(squadId, digest, () => write(async () => {
          if (reason === "exception") throw new Error("Entry is locked");
          readable = reason !== "unreadable store";
          return false;
        })),
      remove: async () => {
        if (reason === "exception") throw new Error("Entry is locked");
        readable = reason !== "unreadable store";
        return false;
      },
    } };
    const result = await applyWorkshopItem(interrupted, manifest(), "proposal:notes-pass");
    expect(result).toMatchObject({ ok: false, errors: [expect.stringMatching(/written.*pending/i)] });
    expect(await workflowIds()).toEqual(["notes-pass"]);
    expect(await proposals.list("crew")).toHaveLength(1);
    expect((await applyWorkshopItem(deps, manifest(), "proposal:notes-pass")).ok).toBe(true);
    expect(await proposals.list("crew")).toHaveLength(0);
  });

  it("stays pending when the version before it is applied", async () => {
    const { deps, manifest, proposals, workflowIds } = await workshopFixture(roots);
    await proposals.put("crew", notesPass as never, "quill");
    const racing = {
      ...deps,
      apply: async (...args: Parameters<typeof deps.apply>) => {
        const saved = await deps.apply(...args);
        await proposals.put("crew", newer as never, "quill");
        return saved;
      },
    };
    expect((await applyWorkshopItem(racing, manifest(), "proposal:notes-pass")).ok).toBe(true);
    expect(await workflowIds()).toEqual(["notes-pass"]);
    expect((await proposals.list("crew")).map((entry) => entry.workflow.goal)).toEqual(["A newer goal nobody has read"]);
  });

  it("stays pending when the version before it is discarded", async () => {
    const { deps, manifest, proposals } = await workshopFixture(roots);
    await proposals.put("crew", notesPass as never, "quill");
    const racing = {
      ...deps,
      proposals: {
        ...proposals,
        list: async (squadId: string) => {
          const read = await proposals.list(squadId);
          await proposals.put("crew", newer as never, "quill");
          return read;
        },
      },
    };
    expect(await discardWorkshopItem(racing, manifest(), "proposal:notes-pass")).toEqual({ ok: false, errors: ["proposal:notes-pass could not be discarded in squad crew"] });
    expect((await proposals.list("crew")).map((entry) => entry.workflow.goal)).toEqual(["A newer goal nobody has read"]);
  });
});

it("requires a fresh review of changes to the saved workflow before applying an approval removal", async () => {
  const gated = { ...notesPass, steps: notesPass.steps.map((step) => step.id === "read" ? { ...step, approval: { prompt: "Publish?" } } : step) };
  const { deps, manifest, proposals } = await workshopFixture(roots, { workflows: [gated] });
  await proposals.put("crew", notesPass, "quill");
  const id = "proposal:notes-pass";
  const shown = await findWorkshopItem(deps, manifest(), id);
  if (!shown.ok) throw new Error(shown.errors.join(", "));

  await deps.apply("crew", { ...gated, name: "New title" });
  expect(await applyWorkshopItem(deps, manifest(), id, shown.item.digest)).toMatchObject({ ok: false, errors: [expect.stringContaining("changed since it was shown")] });
  expect((await proposals.list("crew"))).toHaveLength(1);
  expect(manifest().workflows?.[0]?.steps[1]?.approval).toEqual({ prompt: "Publish?" });

  const refreshed = await findWorkshopItem(deps, manifest(), id);
  if (!refreshed.ok) throw new Error(refreshed.errors.join(", "));
  expect((await applyWorkshopItem(deps, manifest(), id, refreshed.item.digest)).ok).toBe(true);
  expect(manifest().workflows?.[0]?.steps[1]?.approval).toBeUndefined();
  expect(await proposals.list("crew")).toHaveLength(0);
});
