import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { sessionGateway } from "../helpers/session-gateway.js";
import { SQUAD_WORKFLOWS_PLUGIN_KIND, SQUAD_OVERVIEW_PLUGIN_KIND } from "../../src/squad/lifecycle/dashboard-seed.js";

it.runIf(process.env.CI || process.env.CLAWSQUADS_BROWSER === "1")(
  "fills the OpenClaw sidebar and resolves the workflow in the originating conversation",
  async ({ onTestFinished }) => {
    const { chromium } = await import("playwright-core");
    const { url, session, board, cardId, call, ledgerPath } = await sessionGateway();
    await using browser = await chromium.launch({ headless: true, channel: "chrome" });
    await using page = await browser.newPage({ viewport: { width: 1920, height: 1118 } });
    page.setDefaultTimeout(15_000);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.name));
    await page.goto(url);
    const chip = page.getByRole("button", { name: "Squad · Studio Ops" });
    try {
      await chip.waitFor();
    } catch (error) {
      const controls = await page.getByRole("button").allTextContents();
      throw new Error(`OpenClaw controls: ${controls.join(" ")}. Page errors: ${errors.join(", ")}`, { cause: error });
    }
    const sessionTitle = page.locator(".chat-pane__session-title-text:visible").first();
    expect((await chip.boundingBox())!.x).toBeCloseTo((await sessionTitle.boundingBox())!.x, 0);
    await chip.click();
    const panel = page.locator(".cs-native-panel:visible");
    const slot = page.locator(".side-panel__panel").filter({ has: panel });
    const accept = panel.getByRole("button", { name: "Accept result" });
    await accept.waitFor();
    expect(await panel.getByText("Guard", { exact: true }).count()).toBe(0);
    expect(await slot.evaluate(node => getComputedStyle(node).display)).toBe("flex");
    const divider = page.getByLabel("Resize side panel", { exact: true }).filter({ visible: true });
    for (const width of [790, 460, 340, 790]) {
      // The divider moves as OpenClaw opens the panel. Wait for a stable pointer target.
      await divider.hover();
      const bounds = (await slot.boundingBox())!;
      const handle = (await divider.boundingBox())!;
      const x = handle.x + handle.width / 2;
      const y = handle.y + handle.height / 2;
      await page.mouse.down();
      try {
        expect(await divider.evaluate(node => node.classList.contains("dragging"))).toBe(true);
        const direction = x < bounds.x + bounds.width / 2 ? 1 : -1;
        await page.mouse.move(x + (bounds.width - width) * direction, y, { steps: 10 });
        await expect.poll(async () => (await slot.boundingBox())!.width).toBeCloseTo(width, 0);
      } finally {
        await page.mouse.up();
      }
      await expect.poll(async () => (await slot.boundingBox())!.width).toBeCloseTo(width, 0);
      await slot.screenshot({ path: `tmp/squad-slot-${width}.png` });
      const box = (await slot.boundingBox())!;
      const content = (await panel.boundingBox())!;
      expect(content.width).toBeCloseTo(box.width, 0);
      expect(content.height).toBeCloseTo(box.height, 0);
      expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      const title = panel.getByRole("heading", { name: "Studio Ops", exact: true });
      expect(await title.evaluate(node => node.clientHeight <= Math.ceil(parseFloat(getComputedStyle(node).lineHeight)))).toBe(true);
      await accept.click({ trial: true, timeout: 2000 });
    }
    await accept.click();
    await expect.poll(async () => {
      const card = await board.showCard(cardId);
      return card.ok && card.value.status;
    }).toBe("done");
    const draft = panel.getByLabel("Task to assign");
    expect(await panel.getByLabel("Assign to member").inputValue()).toBe("editor");
    await draft.fill("Next draft");
    await panel.getByRole("button", { name: "Run", exact: true }).click();
    const approve = panel.getByRole("button", { name: "Approve Send the report" });
    await approve.waitFor();
    await panel.getByText(/^Requested /).waitFor();
    expect(await panel.getByText("Send the report", { exact: true }).count()).toBe(1);
    const pending = await call("plugin.approval.list");
    expect(pending).toMatchObject([{ request: { pluginId: "clawsquads", sessionKey: session.sessionKey } }]);
    const db = new DatabaseSync(ledgerPath, { readOnly: true });
    onTestFinished(() => db.close());
    const route = db.prepare("SELECT target FROM notice_targets WHERE board = 'studio' AND ref GLOB 'card:*'").get();
    expect(JSON.parse(String(route?.target))).toMatchObject({ sessionId: session.sessionId, sessionKey: session.sessionKey });
    await approve.click();
    await expect.poll(() => db.prepare("SELECT decision, via FROM workflow_approvals WHERE squad = 'studio'").all(),
      { timeout: 15_000 }).toEqual([{ decision: "approved", via: "prompt" }]);
    expect(await call("plugin.approval.list")).toEqual([]);
    await approve.waitFor({ state: "detached" });
    expect(await draft.inputValue()).toBe("Next draft");
    const target = { sessionKey: session.sessionKey, agentId: session.agentId };
    const summary = page.locator("details > summary").filter({ hasText: "Send the report" }).filter({ hasText: "Approved" });
    try {
      await expect.poll(() => db.prepare("SELECT delivery FROM session_notices WHERE id GLOB 'applied:*' OR id GLOB 'failed:*'").all(),
        { timeout: 15_000 }).toEqual([{ delivery: "transcript" }]);
      await summary.waitFor();
    } catch (error) {
      const history = await call<{ messages: { api?: string; openclawDeliveryMirror?: { type: string } }[] }>("chat.history", target);
      const messages = history.messages.map(m => [m.api, m.openclawDeliveryMirror?.type]);
      const rows = await page.locator("[data-chat-row-key]").allInnerTexts();
      throw new Error(JSON.stringify({ messages, rows: rows.map(text => text.slice(0, 90)), errors }), { cause: error });
    }
    expect(await summary.innerText()).toContain("Studio Ops · Approved");
    await summary.click();
    const notice = page.locator(".cs-native-notice").filter({ hasText: "Approved" });
    await notice.waitFor();
    expect(await notice.innerText()).toContain("Send the report");
    expect(await notice.innerText()).not.toMatch(/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/);
    await notice.getByRole("button", { name: "Open Squad" }).click();
    await panel.waitFor();

    await draft.fill("Prepare a summary");
    await panel.getByRole("button", { name: "Assign", exact: true }).click();
    await panel.getByText(/^Assigned to editor\./).waitFor();
    expect(await draft.inputValue()).toBe("");
    const cards = await board.listCards("studio");
    if (!cards.ok) throw new Error(cards.errors.join(", "));
    const assigned = cards.value.filter(card => card.title === "Prepare a summary");
    expect(assigned).toMatchObject([{ agentId: "editor" }]);
    const destination = db.prepare("SELECT target FROM notice_targets WHERE board = 'studio' AND ref = ?")
      .get(`card:${assigned[0]!.id}`);
    expect(JSON.parse(String(destination?.target))).toMatchObject({ sessionId: session.sessionId, sessionKey: session.sessionKey });

    const overview = page.locator(".cs-native-widget").getByRole("heading", { name: "Studio Ops", exact: true });
    const start = page.getByRole("button", { name: "Start Publish report" });
    try {
      // Open Dashboard from the conversation's desktop panel launcher.
      await page.locator(".side-panel__header-tabs").getByRole("button", { name: "New tab", exact: true }).click();
      await page.locator(".side-panel-launcher").getByRole("button", { name: /^Dashboard\b/ }).click();
      await call("board.update", { ...target, ops: [{ kind: "tab_create", tabId: "squad", title: "Studio Ops" }] });
      for (const [name, pluginKind] of [["overview", SQUAD_OVERVIEW_PLUGIN_KIND], ["workflows", SQUAD_WORKFLOWS_PLUGIN_KIND]]) {
        await call("board.widget.put", {
          ...target, name, title: name, content: { kind: "plugin", pluginKind, props: { squadId: "studio" } },
          placement: { tabId: "squad", size: "lg" },
        });
      }
      await overview.waitFor();
      await start.waitFor();
      // OpenClaw only displays the tab strip for boards with multiple tabs.
      await call("board.update", { ...target, ops: [{ kind: "tab_create", tabId: "notes", title: "Notes" }] });
      await page.getByRole("tab", { name: "Notes", exact: true }).click();
      await overview.waitFor({ state: "hidden" });
      await page.getByRole("tab", { name: "Studio Ops" }).click();
      await overview.waitFor();
      await start.waitFor();
    } catch (error) {
      const tabs = await page.locator(".side-panel__header:visible").allInnerTexts();
      const panels = await page.locator(".side-panel__panel:visible").allInnerTexts();
      throw new Error(JSON.stringify({ tabs, panels: panels.map(text => text.slice(0, 400)), errors }), { cause: error });
    }
    expect(await start.isEnabled()).toBe(true);
    expect(errors).toEqual([]);
  }, 145_000,
);
