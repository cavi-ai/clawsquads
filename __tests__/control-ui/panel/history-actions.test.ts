import fs from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";

import { runPanelAction } from "../../../src/control-ui/panel/panel-actions.js";
import { listManifestHistory, manifestDigest } from "../../../src/manifest/squad-history.js";
import { SKILL_ITEM, SKILL_WORKFLOW, workshopFixture, workshopPanelDeps } from "../../helpers/workshop-fixture.js";

const STALE = "this squad changed after this page read it. The page now shows the squad as it is.";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

async function setup() {
  const fixture = await workshopFixture(roots);
  return { ...fixture, panelDeps: workshopPanelDeps(fixture), held: async () => manifestDigest(await fixture.text()) };
}

describe("runPanelAction: undo, restore and the squad's version", () => {
  it("manifest-undo after a workflow apply removes that workflow", async () => {
    const { panelDeps, workflowIds, text, manifestPath, held } = await setup();
    const before = await text();
    expect((await runPanelAction(panelDeps, "workshop-item-apply", { id: SKILL_ITEM })).ok).toBe(true);
    expect(await workflowIds()).toEqual([SKILL_WORKFLOW]);

    expect(await runPanelAction(panelDeps, "manifest-undo", { baseDigest: await held() })).toEqual({ ok: true, restored: 1, rev: 3 });
    expect(await workflowIds()).toEqual([]);
    expect(await text()).toBe(before);
    const { current, revisions } = await listManifestHistory(manifestPath);
    expect(current).toMatchObject({ rev: 3, actor: "tab", summary: "undid revision 2" });
    expect(revisions.map((revision) => revision.rev)).toEqual([2, 1]);
  });

  it("manifest-bump raises the version and manifest-restore brings a kept revision back", async () => {
    const { panelDeps, workflowIds, text, manifestPath, held } = await setup();
    await runPanelAction(panelDeps, "workshop-item-apply", { id: SKILL_ITEM });
    const applied = await text();

    expect(await runPanelAction(panelDeps, "manifest-bump", { part: "minor", baseDigest: await held() })).toEqual({ ok: true, from: "0.1.0", to: "0.2.0", rev: 3 });
    expect((JSON.parse(await text()) as { version: string }).version).toBe("0.2.0");
    expect(await workflowIds()).toEqual([SKILL_WORKFLOW]);
    expect((await listManifestHistory(manifestPath)).current).toMatchObject({ rev: 3, actor: "tab", summary: "version 0.1.0 to 0.2.0" });

    expect(await runPanelAction(panelDeps, "manifest-restore", { rev: 2, baseDigest: await held() })).toEqual({ ok: true, restored: 2, rev: 4 });
    expect(await text()).toBe(applied);
    expect((await listManifestHistory(manifestPath)).current).toMatchObject({ rev: 4, actor: "tab", summary: "restored revision 2" });
  });

  it("refuses a restore and a raise made from an older read and leaves the manifest as it is", async () => {
    const { panelDeps, text, held } = await setup();
    const older = await held();
    await runPanelAction(panelDeps, "workshop-item-apply", { id: SKILL_ITEM });
    const applied = await text();

    expect(await runPanelAction(panelDeps, "manifest-restore", { rev: 1, baseDigest: older })).toEqual({ ok: false, errors: [`Not restored: ${STALE}`] });
    expect(await runPanelAction(panelDeps, "manifest-restore", { rev: 1 })).toEqual({ ok: false, errors: [`Not restored: ${STALE}`] });
    expect(await runPanelAction(panelDeps, "manifest-bump", { part: "patch", baseDigest: older })).toEqual({ ok: false, errors: [`Version not raised: ${STALE}`] });
    expect(await runPanelAction(panelDeps, "manifest-bump", { part: "patch" })).toEqual({ ok: false, errors: [`Version not raised: ${STALE}`] });
    expect(await text()).toBe(applied);
  });

  it("refuses a revision that is not kept, a rev that is not a whole number and a part that is not one", async () => {
    const { panelDeps, text, manifestPath, held } = await setup();
    const before = await text();
    const baseDigest = await held();
    expect(await runPanelAction(panelDeps, "manifest-restore", { rev: 9, baseDigest })).toEqual({
      ok: false,
      errors: [`Not restored: revision 9 is not kept for ${manifestPath}`],
    });
    for (const rev of [undefined, "2", 0, -1, 1.5]) {
      expect(await runPanelAction(panelDeps, "manifest-restore", { rev, baseDigest })).toEqual({ ok: false, errors: ["Not restored: manifest-restore needs rev"] });
    }
    expect(await runPanelAction(panelDeps, "manifest-bump", { part: "build", baseDigest })).toEqual({
      ok: false,
      errors: ["Version not raised: manifest-bump needs part: major, minor or patch"],
    });
    expect(await text()).toBe(before);
    expect((await listManifestHistory(manifestPath)).revisions).toEqual([]);
  });
});
