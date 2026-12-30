/** Compare both shipped Studio workflows without starting a run or changing the manifest. */
export async function runStudioChecks({ snap, frame, page, check, shot, activate }) {
  const workflows = snap.manifest.workflows || [];
  const production = workflows.find(w => w.id === "episode-production");
  if (!production || !workflows.some(w => w.id === "episode-review")) return;
  const pick = frame.locator("#view-workflows [data-workflow-pick]");
  const previous = await pick.inputValue();
  await pick.selectOption(production.id);
  const view = frame.locator("#view-workflows");
  await view.locator('[data-wf-edit="episode-production"]').waitFor({ state: "visible" });
  async function checkGraph(width) {
    const graph = view.locator(".wf-graph");
    await graph.evaluate(el => el.scrollIntoView({ block: "center" }));
    await frame.waitForFunction(() => {
      const graph = document.querySelector("#view-workflows .wf-graph");
      return graph && graph.scrollWidth <= graph.clientWidth + 1;
    }, null, { timeout: 3000 }).catch(() => {});
    check("studio", "all production steps and names fit at " + width,
      await view.locator("[data-wf-gate]").isVisible() && await graph.evaluate((el, count) =>
        el.scrollWidth <= el.clientWidth + 1 && el.querySelectorAll(".node").length === count &&
        [...el.querySelectorAll(".node text")].every(text => !text.textContent.endsWith("…")), production.steps.length));
  }
  await checkGraph(800);
  await shot("episode-production-800");
  await page.setViewportSize({ width: 320, height: 900 });
  await checkGraph(320);
  await shot("episode-production-320");
  await page.setViewportSize({ width: 1280, height: 900 });
  await checkGraph(1280);
  await shot("episode-production");
  if (await activate(frame, "#view-workflows .wf-steps > summary", "studio", "production step details")) {
    const table = view.locator(".wf-steps table");
    const rows = await table.locator("tbody tr").evaluateAll((trs) =>
      trs.map((tr) => ({
        text: tr.textContent || "",
        privateNotes: [...tr.querySelectorAll("dl.wf-step-io > div")]
          .filter((div) => div.querySelector("dt")?.textContent?.trim() === "Private notes")
          .map((div) => div.querySelector("dd")?.textContent?.trim() || ""),
      })),
    );
    const notes = production.steps.filter(step => step.ephemeralMode === "context");
    check("studio", "both director steps show their own private notes",
      rows.length === production.steps.length && notes.length === 2 && notes.every(step =>
        rows.some(row => row.text.includes(step.title) && row.privateNotes.includes(step.ephemeral))));
    await table.evaluate(el => el.scrollIntoView({ block: "center" }));
    await shot("episode-production-steps");
  }
  await pick.selectOption(previous);
}
