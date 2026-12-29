import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

it.runIf(process.env.CLAWSQUADS_BROWSER === "1")("keeps outcomes and approvals inside a narrow session panel in Chrome", async ({ onTestFinished }) => {
  const { chromium } = await import("playwright-core");
  const assets = fs.mkdtempSync(path.join(os.tmpdir(), "session-panel-"));
  onTestFinished(() => fs.rmSync(assets, { recursive: true, force: true }));
  execFileSync(process.execPath, ["scripts/build-control-ui.mjs", assets], { stdio: "pipe" });
  const browser = await chromium.launch({ headless: true, channel: "chrome" });
  const page = await browser.newPage({ viewport: { width: 460, height: 930 } });
  onTestFinished(async () => { await page.close(); await browser.close(); }, 30_000);
  await page.route("https://panel.invalid/**", async (route) => {
    const file = new URL(route.request().url()).pathname.slice(1);
    if (file) return route.fulfill({ path: path.join(assets, path.basename(file)) });
    return route.fulfill({ contentType: "text/html", body: `<!DOCTYPE html><link rel="stylesheet" href="/index.css">
      <body style="margin:0;background:#161822"><main></main>
      <script type="module">import { mountSquadPanel } from "/squad-panel.js"; window.mountSquadPanel = mountSquadPanel;</script></body>` });
  });
  await page.goto("https://panel.invalid/");
  await page.evaluate(() => {
    const squad = {
      id: "studio", name: "Studio", panelUrl: "/studio",
      members: [{ id: "editor", name: "Editor", role: "planner", known: true }],
      workflows: [], ephemerals: [],
      pendingApprovals: [{ title: "Send the report", prompt: "Share the two approved entries?", requestedAt: 1751968800000,
        workflowId: "batch", stepId: "publish", cardId: "held", revision: "version", updatedAt: 10, run: 1 }],
      live: { cardsRunning: 0, cardsQueued: 0, cardsReview: 1, cardsBlocked: 1, cardsDone: 13, guardBlocked: 0,
        activeCards: [
          { id: "held", title: "Send the report", status: "blocked", awaitingApproval: true },
          { id: "archive", title: "Record the receipts and prepare the next shift", status: "blocked", agentId: "editor",
            result: "The export is still running. Two entries are waiting for receipts.", updatedAt: 1751968740000 },
        ],
        recent: [{ id: "report", title: "Prepare the report", status: "done", agentId: "editor",
          result: "Two entries ready for review.", updatedAt: 1751968500000 }],
      },
    };
    (window as unknown as { mountSquadPanel: (element: HTMLElement, ctx: unknown) => void }).mountSquadPanel(document.querySelector("main")!, {
      signal: new AbortController().signal, props: { agentId: "editor", sessionKey: "agent:editor:main" },
      host: { request: async () => ({ matched: true, squad, squads: [] }) },
    });
  });
  await page.getByRole("button", { name: "Approve Send the report" }).waitFor({ timeout: 3000 });
  expect(await page.getByText("Send the report", { exact: true }).count()).toBe(1);
  expect(await page.getByText("The export is still running.", { exact: false }).isVisible()).toBe(true);
  expect(await page.getByText("Two entries ready for review.").isVisible()).toBe(true);
  for (const width of [460, 340]) {
    await page.setViewportSize({ width, height: 930 });
    const panel = page.locator(".cs-native-panel");
    expect(await panel.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.screenshot({ path: `tmp/session-panel-${width}.png` });
  }
});
