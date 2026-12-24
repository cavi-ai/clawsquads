import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { buildPanelSnapshot } from "../../../src/control-ui/panel/panel-data.js";
import { renderPanelHtml } from "../../../src/control-ui/panel/panel-html.js";
import { catalogWithAgents, manifest } from "../../helpers/panel-model-fixtures.js";

it.runIf(process.env.CLAWSQUADS_BROWSER === "1")("keeps drawer fields and accordion markers aligned in Chrome", async ({ onTestFinished }) => {
  const { chromium } = await import("playwright-core");
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-drawers-")));
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
  const squad = { ...manifest(), sharedDir: path.join(root, "shared"), privateRoot: path.join(root, "private") };
  const snapshot = await buildPanelSnapshot({ manifest: squad, squads: [{ id: squad.id }], squadsDir: root, presets: [] });
  const browser = await chromium.launch({ headless: true, channel: "chrome" });
  onTestFinished(() => browser.close(), 30_000);
  const page = await browser.newPage();
  page.setDefaultTimeout(6_000);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.setContent(renderPanelHtml(snapshot));
  const catalog = catalogWithAgents({ ok: true, ms: 0, data: [{ id: "atlas", name: "Atlas", inSquad: squad.id }] });
  await page.evaluate(data => {
    const panel = window as unknown as { state: { catalog: unknown }; render(): void };
    panel.state.catalog = data;
    panel.render();
  }, catalog);
  const drawer = page.locator("#drawer");
  const checkSummary = async (selector: string) => {
    const box = await drawer.locator(selector).evaluate(el => {
      const row = el.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(el);
      const text = range.getBoundingClientRect();
      const arrow = getComputedStyle(el, "::after");
      return {
        height: row.height, marker: getComputedStyle(el).listStyleType, arrow: arrow.content, inset: arrow.right,
        textCenter: text.top + text.height / 2 - row.top, arrowCenter: parseFloat(arrow.top),
      };
    });
    expect(box.height).toBeGreaterThanOrEqual(40);
    expect(box.marker).toBe("none");
    expect(box.arrow).not.toBe("none");
    expect(box.inset).toBe("13px");
    expect(Math.abs(box.textCenter - box.arrowCenter)).toBeLessThanOrEqual(2);
  };
  for (const width of [1160, 390]) {
    await page.setViewportSize({ width, height: 930 });
    const capture = async (name: string) => {
      if (process.env.CLAWSQUADS_CAPTURE_DIR) await drawer.screenshot({
        path: path.join(process.env.CLAWSQUADS_CAPTURE_DIR, `${name}-${width}.png`), animations: "disabled",
      });
    };
    for (const node of ["squad", "atlas"]) {
      await page.evaluate(id => { location.hash = "#select/node=" + id; }, node);
      if (node === "atlas") {
        const edit = drawer.locator(".medit > summary");
        await edit.waitFor();
        await capture("member-closed");
        await checkSummary(".medit > summary");
        await edit.click();
        await checkSummary(".medit > summary");
      }
      const selector = '.form > details > summary:text-is("Advanced")';
      const advanced = drawer.locator(selector);
      await advanced.waitFor();
      await capture(node);
      await checkSummary(selector);
      await advanced.click();
      await checkSummary(selector);
      await advanced.evaluate(el => el.scrollIntoView({ block: "start" }));
      await capture(node + "-advanced");
      expect(await drawer.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      const fields = await drawer.locator(".form select[data-f]:visible").evaluateAll(elements => elements.map(el => {
        const style = getComputedStyle(el);
        const box = el.getBoundingClientRect();
        const section = el.closest("details, .form")!.getBoundingClientRect();
        return {
          field: el.getAttribute("data-f"), left: box.left - section.left, right: section.right - box.right,
          appearance: style.appearance, arrow: style.backgroundPosition, padding: style.paddingLeft,
        };
      }));
      expect(fields.map(field => field.field)).toEqual(expect.arrayContaining(node === "squad"
        ? ["skin", "runsIn", "memoryAdapter"] : ["role", "model", "budgetPeriod"]));
      for (const field of fields) {
        expect.soft(field, `${width}px ${node} ${field.field}`).toMatchObject({
          left: 0, right: 0, padding: "14px", appearance: "none",
          arrow: "calc(100% - 19px) 50%, calc(100% - 13px) 50%",
        });
      }
    }
  }
  expect(errors).toEqual([]);
}, 60_000);
