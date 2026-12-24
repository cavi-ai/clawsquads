import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { ClawsquadsPluginConfig } from "../../src/config.js";
import { openLedger } from "../../src/ledger/store.js";
import { listManifestHistory } from "../../src/manifest/squad-history.js";
import { cliHarness } from "../helpers/cli-harness.js";
import { notesPass, SCOUT_ITEM, SKILL_ITEM, SKILL_WORKFLOW, workshopFixture, workshopHostRun, workshopRun } from "../helpers/workshop-fixture.js";

const roots: string[] = [];
afterEach(async () => {
  process.exitCode = undefined;
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

async function setup(config: ClawsquadsPluginConfig = {}, run: typeof workshopRun = workshopRun) {
  const fixture = await workshopFixture(roots);
  const json: Array<Record<string, unknown>> = [];
  const cli = cliHarness(
    { runClawCommand: run, writeJson: (value) => json.push(value as Record<string, unknown>), ledger: openLedger(":memory:") },
    { squadsDir: fixture.squadsDir, ledgerPath: path.join(fixture.root, "ledger.sqlite"), ...config },
  );
  const listed = async (): Promise<string[]> => {
    json.length = 0;
    await cli.run("clawsquads workshop list", { squad: "crew", json: true });
    return (json[0]!.items as Array<{ id: string }>).map((item) => item.id);
  };
  return { ...fixture, cli, json, listed };
}

describe("clawsquads workshop on a squad suggestion", () => {
  it("lists it, shows its reason, refuses to apply it and discards it", async () => {
    const { cli, json, text } = await setup({}, workshopHostRun);
    const before = await text();
    await cli.run("clawsquads workshop list", { squad: "crew", json: true });
    const items = json[0]!.items as unknown[];
    expect(json[0]!.squadSuggestions).toEqual([expect.objectContaining({ id: SCOUT_ITEM, kind: "host-agent-fit", agent: { id: "scout", slot: "researcher", skill: "deep-research" } })]);

    await cli.run("clawsquads workshop list", { squad: "crew" });
    expect(cli.logs[0]).toBe(`squad crew: ${items.length + 1} Workshop items (mode propose)`);
    expect(cli.logs.at(-1)).toBe(`${SCOUT_ITEM}  host-agent-fit  Add Scout (scout) as the squad's researcher`);

    cli.logs.length = 0;
    await cli.run("clawsquads workshop show", { squad: "crew", id: SCOUT_ITEM });
    expect(cli.logs[0]).toBe(`${SCOUT_ITEM}  host-agent-fit  Add Scout (scout) as the squad's researcher`);
    expect(cli.logs).toContain("why: No member of the squad fills the researcher role.");
    expect(cli.logs).toContain("rests on: skill deep-research (scout)");

    json.length = 0;
    await cli.run("clawsquads workshop apply", { squad: "crew", id: SCOUT_ITEM, json: true });
    expect(json[0]).toEqual({ ok: false, errors: [`${SCOUT_ITEM} is a squad suggestion and holds no workflow to apply. Act on it in the ClawSquads tab, or discard it.`] });
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;

    json.length = 0;
    await cli.run("clawsquads workshop discard", { squad: "crew", id: SCOUT_ITEM, json: true });
    expect(json[0]).toEqual({ ok: true, squad: "crew", id: SCOUT_ITEM, discarded: true });
    json.length = 0;
    await cli.run("clawsquads workshop list", { squad: "crew", json: true });
    expect(json[0]!.squadSuggestions).toEqual([]);
    expect(await text()).toBe(before);
  });
});

describe("clawsquads workshop list and show", () => {
  it("lists the items with the mode, as JSON and as lines", async () => {
    const { cli, json, proposals } = await setup({ workshop: { mode: "auto" } });
    await proposals.put("crew", notesPass as never, "quill");
    await cli.run("clawsquads workshop list", { squad: "crew", json: true });
    expect(json[0]).toMatchObject({ ok: true, squad: "crew", mode: "auto", notes: [] });
    const items = json[0]!.items as Array<Record<string, unknown>>;
    expect(items[0]).toMatchObject({ id: "proposal:notes-pass", source: "proposal", kind: "proposal", workflowId: "notes-pass", steps: 2, replaces: false, submittedBy: "quill", errors: [] });
    expect(items).toContainEqual(expect.objectContaining({ id: SKILL_ITEM, source: "suggestion", kind: "skill-slot", workflowId: SKILL_WORKFLOW, replaces: false, errors: [] }));
    expect(items[0]).not.toHaveProperty("diff");

    await cli.run("clawsquads workshop list", { squad: "crew" });
    expect(cli.logs[0]).toBe(`squad crew: ${items.length} Workshop items (mode auto)`);
    expect(cli.logs[1]).toBe("proposal:notes-pass  proposal  Notes pass (workflow notes-pass, 2 steps, new)");
    expect(cli.logs.some((line) => line.startsWith(`${SKILL_ITEM}  skill-slot  `))).toBe(true);
  });

  it("shows one item with its reason and its diff", async () => {
    const { cli, json } = await setup();
    await cli.run("clawsquads workshop show", { squad: "crew", id: SKILL_ITEM, json: true });
    const item = json[0]!.item as { id: string; diff: string[]; workflow: { id: string }; digest: string };
    expect(json[0]).toMatchObject({ ok: true, squad: "crew" });
    expect(item.id).toBe(SKILL_ITEM);
    expect(item.workflow.id).toBe(SKILL_WORKFLOW);
    expect(item.diff.slice(0, 2)).toEqual(["--- no workflow", `+++ workflow ${SKILL_WORKFLOW} in this item`]);

    await cli.run("clawsquads workshop show", { squad: "crew", id: SKILL_ITEM });
    expect(cli.logs[0]!.startsWith(`${SKILL_ITEM}  skill-slot  `)).toBe(true);
    expect(cli.logs.some((line) => line.startsWith("why: quill has the skill code-review"))).toBe(true);
    expect(cli.logs).toContain("rests on: skill code-review (quill)");
    expect(cli.logs).toContain("--- no workflow");
    expect(cli.logs).toContain(`+  "id": "${SKILL_WORKFLOW}",`);
  });
});

describe("clawsquads workshop apply and discard", () => {
  it("apply saves the workflow to squad.json and the item leaves the list", async () => {
    const { cli, listed, workflowIds, manifestPath } = await setup();
    expect(await listed()).toContain(SKILL_ITEM);
    await cli.run("clawsquads workshop apply", { squad: "crew", id: SKILL_ITEM });
    expect(cli.logs).toContain(`applied ${SKILL_ITEM}: workflow ${SKILL_WORKFLOW} is saved to squad crew`);
    expect(await workflowIds()).toEqual([SKILL_WORKFLOW]);
    expect((await listManifestHistory(manifestPath)).current?.actor).toBe("cli");
    expect(await listed()).not.toContain(SKILL_ITEM);
    expect(process.exitCode).toBeUndefined();
  });

  it("discard changes no manifest and keeps the item out of the list", async () => {
    const { cli, json, listed, text } = await setup();
    const before = await text();
    json.length = 0;
    await cli.run("clawsquads workshop discard", { squad: "crew", id: SKILL_ITEM, json: true });
    expect(json[0]).toEqual({ ok: true, squad: "crew", id: SKILL_ITEM, discarded: true });
    expect(await text()).toBe(before);
    expect(await listed()).not.toContain(SKILL_ITEM);
  });

  it("applies and discards a pending proposal by its item id", async () => {
    const { cli, json, proposals, workflowIds } = await setup();
    await proposals.put("crew", notesPass as never, "quill");
    await cli.run("clawsquads workshop apply", { squad: "crew", id: "proposal:notes-pass", json: true });
    expect(json[0]).toEqual({ ok: true, squad: "crew", id: "proposal:notes-pass", workflowId: "notes-pass", applied: true });
    expect(await workflowIds()).toEqual(["notes-pass"]);
    expect(await proposals.list("crew")).toEqual([]);
    await proposals.put("crew", { ...notesPass, id: "notes-again" } as never, "quill");
    await cli.run("clawsquads workshop discard", { squad: "crew", id: "proposal:notes-again" });
    expect(cli.logs).toContain("discarded proposal:notes-again from squad crew");
    expect(await proposals.list("crew")).toEqual([]);
    expect(await workflowIds()).toEqual(["notes-pass"]);
  });

  it("refuses an unknown squad, a missing id and an unknown item with exit code 1", async () => {
    const { cli, json, text } = await setup();
    const before = await text();
    await cli.run("clawsquads workshop list", { squad: "nope", json: true });
    expect(json[0]).toEqual({ ok: false, errors: ['no squad "nope" in the squads home (squads: crew)'] });
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
    await cli.run("clawsquads workshop apply", { squad: "crew", id: "  ", json: true });
    expect(json[1]).toEqual({ ok: false, errors: ["pass --id <item> (see clawsquads workshop list)"] });
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
    await cli.run("clawsquads workshop discard", { squad: "crew", id: "nope" });
    expect(cli.logs).toContain('no Workshop item "nope" in squad crew');
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
    await cli.run("clawsquads workshop show", { squad: "crew", id: "nope", json: true });
    expect(json[2]).toEqual({ ok: false, errors: ['no Workshop item "nope" in squad crew'] });
    expect(process.exitCode).toBe(1);
    expect(await text()).toBe(before);
  });
});
