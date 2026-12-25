import fs from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";

import { runPanelAction } from "../../../src/control-ui/panel/panel-actions.js";
import { openLedger } from "../../../src/ledger/store.js";
import { tabChunk } from "../../helpers/tab-chunk.js";
import { listManifestHistory } from "../../../src/manifest/squad-history.js";
import { listWorkshop } from "../../../src/workshop/workshop.js";
import { notesPass, SKILL_ITEM, SKILL_WORKFLOW, workshopFixture, workshopHostRun, workshopPanelDeps } from "../../helpers/workshop-fixture.js";

const PANEL_APP_16_WORKSHOP = tabChunk("panel/panel-app/views/16-workshop");

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

async function setup() {
  const fixture = await workshopFixture(roots);
  const panelDeps = workshopPanelDeps(fixture);
  const ids = async () => (await listWorkshop(fixture.deps, fixture.manifest())).items.map((item) => item.id);
  return { ...fixture, panelDeps, ids };
}

describe("runPanelAction on a squad suggestion", () => {
  it("omits host-agent-fit items, refuses to apply an audit squad suggestion, and discards it cleanly", async () => {
    const fixture = await setup();
    const ledger = openLedger(":memory:");
    const gradeId = "crew:ship:r1:audit";
    const sugId = "sug-model";
    const itemId = `squad:audit-model-change:${gradeId}:${sugId}`;
    const dim = { score: 80, rationale: "Checked." };
    ledger.recordWorkflowGrade({
      id: gradeId,
      squad: "crew",
      workflow: "ship",
      runNumber: 1,
      trigger: "on-demand",
      auditorModel: "openai/gpt-5.4",
      auditorProvider: "openai",
      impartiality: "cross-provider-elite",
      scoredAt: Date.now() - 1000,
      overallScore: 72,
      rubric: { quality: dim, completeness: dim, efficiency: dim, adherence: dim, reliability: dim },
      metrics: { tasks: 2, completed: 2, failed: 0, firstPass: 1, sentBack: 1, tokens: 1500, inputTokens: 1000, outputTokens: 500, cost: 0.02, durationMs: 250, toolCalls: 4, denials: 0, successRatePct: 100 },
      findings: [],
      suggestions: [{ id: sugId, kind: "model_change", target: "brick", summary: "Upgrade builder model", rationale: "Repeated send-back.", recommendedModel: "openai/gpt-5.4", status: "pending" }],
      summary: "Audit notes.",
    });
    const workshop = { ...fixture.deps, sources: { run: workshopHostRun, ledger } };
    const panelDeps = { ...fixture.panelDeps, workshop };
    const listed = async () => (await listWorkshop(workshop, fixture.manifest())).squad.map((entry) => entry.id);
    expect(await listed()).toEqual([itemId]);
    const before = await fixture.text();
    expect(await runPanelAction(panelDeps, "workshop-item-apply", { id: itemId })).toEqual({
      ok: false,
      errors: [`${itemId} is a squad suggestion and holds no workflow to apply. Act on it in the ClawSquads tab, or discard it.`],
    });
    expect(await runPanelAction(panelDeps, "workshop-item-discard", { id: itemId })).toEqual({ ok: true, id: itemId, discarded: true });
    expect(await listed()).toEqual([]);
    expect(await fixture.text()).toBe(before);
  });
});

describe("runPanelAction: workshop-item-apply", () => {
  it("puts the workflow in squad.json and the suggestion leaves the list", async () => {
    const { panelDeps, ids, workflowIds, manifestPath } = await setup();
    expect(await workflowIds()).toEqual([]);
    expect(await ids()).toContain(SKILL_ITEM);
    const result = await runPanelAction(panelDeps, "workshop-item-apply", { id: SKILL_ITEM });
    expect(result).toEqual({ ok: true, id: SKILL_ITEM, workflowId: SKILL_WORKFLOW, applied: true });
    expect(await workflowIds()).toEqual([SKILL_WORKFLOW]);
    expect(await ids()).not.toContain(SKILL_ITEM);
    expect((await listManifestHistory(manifestPath)).current?.actor).toBe("tab");
  });

  it("applies the item the list showed, and refuses one that changed since", async () => {
    const { panelDeps, deps, manifest, text, workflowIds } = await setup();
    const before = await text();
    const stale = await runPanelAction(panelDeps, "workshop-item-apply", { id: SKILL_ITEM, digest: "0000000000000000" });
    expect(stale).toEqual({ ok: false, errors: [`${SKILL_ITEM} changed since it was shown. Refresh the Workshop and read it again.`] });
    expect(await text()).toBe(before);
    const shown = (await listWorkshop(deps, manifest())).items.find((item) => item.id === SKILL_ITEM)!;
    expect((await runPanelAction(panelDeps, "workshop-item-apply", { id: SKILL_ITEM, digest: shown.digest })).ok).toBe(true);
    expect(await workflowIds()).toEqual([SKILL_WORKFLOW]);
  });

  it("saves a pending proposal and clears it from pending", async () => {
    const { panelDeps, proposals, workflowIds, deps, manifest } = await setup();
    await proposals.put("crew", notesPass as never, "quill");
    const { id, digest } = (await listWorkshop(deps, manifest())).items[0]!;
    const result = await runPanelAction(panelDeps, "workshop-item-apply", { id, digest });
    expect(result).toEqual({ ok: true, id: "proposal:notes-pass", workflowId: "notes-pass", applied: true });
    expect(await workflowIds()).toEqual(["notes-pass"]);
    expect(await proposals.list("crew")).toEqual([]);
  });

  it("refuses a proposal the squad cannot run, an unknown item and a call without an id", async () => {
    const { panelDeps, proposals, text, deps, manifest } = await setup();
    await proposals.put("crew", { id: "ghosted", steps: [{ id: "draft", title: "Draft it", runner: "ghost" }] } as never, "quill");
    const before = await text();
    const { id, digest } = (await listWorkshop(deps, manifest())).items[0]!;
    const refused = await runPanelAction(panelDeps, "workshop-item-apply", { id, digest });
    expect(refused.ok).toBe(false);
    expect(refused.ok ? "" : refused.errors.join(" ")).toContain("ghost");
    expect((await proposals.list("crew")).map((entry) => entry.workflow.id)).toEqual(["ghosted"]);
    expect(await runPanelAction(panelDeps, "workshop-item-apply", { id: "nope" })).toEqual({ ok: false, errors: ['no Workshop item "nope" in squad crew'] });
    expect(await runPanelAction(panelDeps, "workshop-item-apply", {})).toEqual({ ok: false, errors: ["workshop-item-apply needs id"] });
    expect(await text()).toBe(before);
  });

  it("is not available without the Workshop", async () => {
    const { panelDeps } = await setup();
    delete panelDeps.workshop;
    expect(await runPanelAction(panelDeps, "workshop-item-apply", { id: SKILL_ITEM })).toEqual({ ok: false, errors: ["workshop-item-apply is not available on this install"] });
    expect(await runPanelAction(panelDeps, "workshop-item-discard", { id: SKILL_ITEM })).toEqual({ ok: false, errors: ["workshop-item-discard is not available on this install"] });
  });
});

describe("runPanelAction: workshop-item-discard", () => {
  it.each(["workshop-item-apply", "workshop-item-discard"])("does not let %s act on a replacement under the same ID", async action => {
    const { panelDeps, deps, proposals, manifest, text } = await setup();
    const before = await text();
    await proposals.put("crew", notesPass, "quill");
    const shown = (await listWorkshop(deps, manifest())).items[0]!;
    const next = { ...notesPass, goal: "Updated after review" };
    await proposals.put("crew", next, "quill");
    for (const digest of [shown.digest, undefined]) {
      const result = await runPanelAction(panelDeps, action, { id: shown.id, digest });
      expect(result).toMatchObject({ ok: false, errors: [expect.stringContaining("Refresh the Workshop")] });
    }
    expect(await proposals.list("crew")).toMatchObject([{ workflow: next }]);
    expect(await text()).toBe(before);
  });

  it("changes no manifest and keeps the suggestion out of the list", async () => {
    const { panelDeps, ids, text, store } = await setup();
    const before = await text();
    const others = (await ids()).filter((id) => id !== SKILL_ITEM);
    expect(others.length).toBeGreaterThan(0);
    expect(await runPanelAction(panelDeps, "workshop-item-discard", { id: SKILL_ITEM })).toEqual({ ok: true, id: SKILL_ITEM, discarded: true });
    expect(await text()).toBe(before);
    expect(await ids()).toEqual(others);
    expect(await store.discarded("crew")).toEqual([SKILL_ITEM]);
    expect(await runPanelAction(panelDeps, "workshop-item-discard", { id: SKILL_ITEM })).toEqual({ ok: false, errors: [`no Workshop item "${SKILL_ITEM}" in squad crew`] });
  });

  it("removes a pending proposal and leaves the manifest", async () => {
    const { panelDeps, proposals, ids, text, deps, manifest } = await setup();
    await proposals.put("crew", notesPass as never, "quill");
    expect((await ids())[0]).toBe("proposal:notes-pass");
    const before = await text();
    const { id, digest } = (await listWorkshop(deps, manifest())).items[0]!;
    expect(await runPanelAction(panelDeps, "workshop-item-discard", { id, digest })).toEqual({ ok: true, id: "proposal:notes-pass", discarded: true });
    expect(await proposals.list("crew")).toEqual([]);
    expect(await text()).toBe(before);
    expect(await runPanelAction(panelDeps, "workshop-item-discard", {})).toEqual({ ok: false, errors: ["workshop-item-discard needs id"] });
  });
});

describe("the Workshop page's actions", () => {
  it("are the two runPanelAction answers", async () => {
    const { panelDeps } = await setup();
    const posted = [...PANEL_APP_16_WORKSHOP.matchAll(/workshopAct\("([a-z-]+)"/g)].map((match) => match[1]!);
    expect([...posted].sort()).toEqual(["workshop-item-apply", "workshop-item-discard"]);
    for (const action of posted) expect(await runPanelAction(panelDeps, action, {})).toEqual({ ok: false, errors: [`${action} needs id`] });
  });
});
