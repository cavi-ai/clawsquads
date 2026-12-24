import fs from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";

import { openLedger } from "../../src/ledger/store.js";
import { listEphemeralBackings } from "../../src/profiles/ephemeral/ephemeral-backing.js";
import { applyWorkshopItem, discardSquadSuggestion, discardWorkshopItem, findSquadSuggestion, findWorkshopItem, listWorkshop } from "../../src/workshop/workshop.js";
import { notesPass, SCOUT_ITEM, SKILL_ITEM, workshopFixture, workshopHostRun, workshopRun } from "../helpers/workshop-fixture.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

describe("listWorkshop", () => {
  it("lists pending proposals first, then the suggestions the squad's skills produce", async () => {
    const { deps, manifest, proposals } = await workshopFixture(roots);
    await proposals.put("crew", notesPass as never, "quill");
    const { items, notes } = await listWorkshop(deps, manifest());
    expect(notes).toEqual([]);
    expect(items[0]).toMatchObject({ id: "proposal:notes-pass", source: "proposal", submittedBy: "quill", workflowId: "notes-pass", replaces: false, errors: [] });
    const skill = items.find((item) => item.id === SKILL_ITEM)!;
    expect(skill).toMatchObject({ source: "suggestion", kind: "skill-slot", replaces: false, evidence: ["skill code-review (quill)"] });
    expect(skill.diff[0]).toBe("--- no workflow");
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
  it("names the host agent whose skill fits a role nobody in the squad fills", async () => {
    const { deps, manifest } = await workshopFixture(roots);
    expect((await listWorkshop(deps, manifest())).squad).toEqual([]);
    const { squad, notes } = await listWorkshop({ ...deps, sources: { run: workshopHostRun } }, manifest());
    expect(notes).toEqual([]);
    expect(squad).toHaveLength(1);
    expect(squad[0]).toMatchObject({ id: SCOUT_ITEM, kind: "host-agent-fit", title: "Add Scout (scout) as the squad's researcher", agent: { id: "scout", slot: "researcher", skill: "deep-research" } });
  });

  it("offers only agents the Existing-agent form offers: none in another squad, none that backs an ephemeral", async () => {
    const { deps, manifest } = await workshopFixture(roots, { ephemerals: [{ id: "digger", owner: "atlas", purpose: "Digs through sources.", isolation: "backing", tools: { allow: ["read"] } }] });
    const backing = listEphemeralBackings(manifest())[0]!;
    const researcher = (id: string, workspace?: string) => ({ id, ...(workspace ? { workspace } : {}) });
    const run: typeof workshopRun = async (args) => {
      if (args[0] === "agents") {
        return { code: 0, stdout: JSON.stringify([{ id: "atlas" }, { id: "brick" }, { id: "quill" }, researcher(backing.agentId, backing.workspace), researcher("scout"), researcher("zoe")]), stderr: "" };
      }
      if (args[0] === "skills" && [backing.agentId, "scout", "zoe"].includes(args[3] ?? "")) {
        return { code: 0, stdout: JSON.stringify({ skills: [{ name: "deep-research", eligible: true, bundled: false }] }), stderr: "" };
      }
      return workshopRun(args);
    };
    const offered = async (squadAgents?: () => string[]) =>
      (await listWorkshop({ ...deps, sources: { run, ...(squadAgents ? { squadAgents } : {}) } }, manifest())).squad
        .filter((entry) => entry.kind === "host-agent-fit")
        .map((entry) => entry.agent?.id);
    expect(await offered()).toEqual(["scout"]);
    expect(await offered(() => ["atlas", "brick", "quill", "scout"])).toEqual(["zoe"]);
    expect(await offered(() => ["scout", "zoe"])).toEqual([]);
  });

  it("stays out of the list once discarded, and is never applied as a workflow", async () => {
    const fixture = await workshopFixture(roots);
    const deps = { ...fixture.deps, sources: { run: workshopHostRun } };
    const before = await fixture.text();
    expect(await applyWorkshopItem(deps, fixture.manifest(), SCOUT_ITEM)).toEqual({
      ok: false,
      errors: [`${SCOUT_ITEM} is a squad suggestion and holds no workflow to apply. Act on it in the ClawSquads tab, or discard it.`],
    });
    expect((await findSquadSuggestion(deps, fixture.manifest(), SCOUT_ITEM)).ok).toBe(true);
    expect((await discardSquadSuggestion(deps, fixture.manifest(), SCOUT_ITEM)).ok).toBe(true);
    expect((await listWorkshop(deps, fixture.manifest())).squad).toEqual([]);
    expect(await discardSquadSuggestion(deps, fixture.manifest(), SCOUT_ITEM)).toEqual({ ok: false, errors: [`no Workshop item "${SCOUT_ITEM}" in squad crew`] });
    expect(await fixture.text()).toBe(before);
  });

  it("lists a member whose last recorded run is more than 14 days old while another member works", async () => {
    const { deps, manifest } = await workshopFixture(roots);
    const now = Date.UTC(2026, 11, 23, 12);
    const day = 86_400_000;
    const ledger = openLedger(":memory:");
    const ran = (member: string, endedAt: number) =>
      ledger.recordAgentRun({ runId: `${member}-${endedAt}`, member, startedAt: endedAt - 60_000, endedAt, success: true, inputTokens: 10, outputTokens: 5, tokens: 15, calls: 1 });
    ran("quill", now - 30 * day);
    ran("quill", now - 20 * day);
    ran("brick", now - day);
    const { squad } = await listWorkshop({ ...deps, sources: { run: workshopRun, activity: ledger }, now: () => now }, manifest());
    expect(squad.map((entry) => [entry.id, entry.title])).toEqual([["squad:idle-member:quill", "quill has not run in 20 days"]]);
    ledger.close();
  });

  it("names the host roster when it cannot be read, and still lists the rest", async () => {
    const { deps, manifest } = await workshopFixture(roots);
    const run: typeof workshopRun = async (args) => (args[0] === "agents" ? { code: 1, stdout: "", stderr: "gateway closed" } : workshopRun(args));
    const { items, squad, notes } = await listWorkshop({ ...deps, sources: { run } }, manifest());
    expect(notes).toEqual(["host agents were not read: gateway closed"]);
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
