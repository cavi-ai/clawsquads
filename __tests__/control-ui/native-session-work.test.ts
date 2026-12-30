import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

it.runIf(process.env.CI || process.env.CLAWSQUADS_BROWSER === "1")("fills OpenClaw's flex slot when the Squad tab opens and resizes", async ({ onTestFinished }) => {
  const { chromium } = await import("playwright-core");
  const assets = fs.mkdtempSync(path.join(os.tmpdir(), "squad-slot-"));
  onTestFinished(() => fs.rmSync(assets, { recursive: true, force: true }));
  execFileSync(process.execPath, ["scripts/build-control-ui.mjs", assets], { stdio: "pipe" });
  const hostAssets = path.resolve("node_modules/openclaw/dist/control-ui/assets");
  const styles = fs.readdirSync(hostAssets).filter(name => /^control-ui-boot-(shared|chat)-styles-.*\.css$/.test(name));
  await using browser = await chromium.launch({ headless: true, channel: "chrome" });
  await using page = await browser.newPage({ viewport: { width: 1500, height: 1118 } });
  await page.route("https://panel.invalid/**", route => {
    const file = new URL(route.request().url()).pathname.slice(1);
    if (file) return route.fulfill({ path: path.join(styles.includes(file) ? hostAssets : assets, path.basename(file)) });
    // OpenClaw's PluginView and its mount point both use display:contents.
    return route.fulfill({ contentType: "text/html", body: `<!DOCTYPE html>
      ${styles.map(file => `<link rel="stylesheet" href="/${file}">`).join("")}
      <link rel="stylesheet" href="/index.css">
      <div class="side-panel__panel" data-region="side" style="width:790px;height:100vh">
        <openclaw-plugin-view data-sidebar-panel-host style="display:contents">
          <div data-plugin-view-root style="display:contents"></div>
        </openclaw-plugin-view>
      </div>
      <script type="module">
        import { activate } from "/index.js";
        const noop = () => () => {};
        const squad = {
          id: "studio", name: "Studio Ops", panelUrl: "/studio", ephemerals: [],
          members: [{id: "editor", name: "Editor", role: "planner", known: true}],
          workflows: [{id: "publish", name: "Publish report", stepCount: 3, hasApproval: true}],
          live: {cardsRunning: 1, cardsQueued: 0, cardsReview: 1, cardsBlocked: 0, cardsDone: 13,
            activeCards: [{id: "draft", title: "Review the final report", status: "review", agentId: "editor",
              updatedAt: 1751968800000, requestedAt: 1751968800000, approvalId: "plugin:review",
              update: "The report is ready for approval."}]}
        };
        const host = {connection: {canGrant: true, canWrite: true}, sessions: {}, onEvent: noop,
          request: async (method, params) => {
            if (method === "clawsquads.card.approve") document.body.dataset.decision = JSON.stringify({ method, params });
            return {matched: true, squad, squads: [{id: squad.id, name: squad.name}]};
          },
          ui: {registerNavigation: noop, registerAccessory: noop, registerWidget: noop, registerNoticeView: noop,
            registerPanel(panel) {
              const handle = panel.mount(document.querySelector("[data-plugin-view-root]"), {
                host, signal: new AbortController().signal, props: {sessionKey: "agent:editor:main", agentId: "editor"}
              });
              return () => handle.dispose();
            }}
        };
        activate(host);
      </script>` });
  });
  await page.goto("https://panel.invalid/");
  const slot = page.locator(".side-panel__panel");
  const panel = page.locator(".cs-native-panel");
  const accept = page.getByRole("button", { name: "Accept result" });
  await accept.waitFor({ timeout: 3000 });
  expect(await slot.evaluate(node => getComputedStyle(node).display)).toBe("flex");
  for (const width of [790, 460, 340, 790]) {
    await slot.evaluate((node, width) => { node.style.width = width + "px"; }, width);
    await slot.screenshot({ path: `tmp/squad-slot-${width}.png` });
    const box = (await slot.boundingBox())!;
    const content = (await panel.boundingBox())!;
    expect(content.width).toBeCloseTo(box.width, 0);
    expect(content.height).toBeCloseTo(box.height, 0);
    expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    const title = page.getByText("Studio Ops", { exact: true }).filter({ visible: true }).first();
    expect(await title.evaluate(node => node.clientHeight <= Math.ceil(parseFloat(getComputedStyle(node).lineHeight)))).toBe(true);
    await accept.click({ trial: true, timeout: 2000 });
  }
  await accept.click();
  expect(JSON.parse((await page.locator("body").getAttribute("data-decision"))!)).toEqual({
    method: "clawsquads.card.approve",
    params: { squadId: "studio", cardId: "draft", expectedUpdatedAt: 1751968800000 },
  });
}, 30_000);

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
    const events = new EventTarget();
    const connection = { canGrant: false, canWrite: true };
    const assignments: unknown[] = [];
    window.addEventListener("completed", () => {
      connection.canGrant = true;
      squad.live.recent[0]!.result = "Summary ready.";
      events.dispatchEvent(new CustomEvent("plugin.clawsquads.board-changed", { detail: { squadId: squad.id } }));
    });
    window.addEventListener("changeRoster", () => {
      squad.members = [{ id: "writer", name: "Writer", known: true, role: "writer" },
        { ...squad.members[0]!, ...{ homeSquad: "other" } }];
      Object.assign(squad.pendingApprovals[0]!, { approvalId: "plugin:publish" });
      events.dispatchEvent(new CustomEvent("plugin.workboard.changed", { detail: { epoch: "board", cardsRevision: 1 } }));
    });
    window.addEventListener("rename", () => {
      Object.assign(squad.members[0]!, { name: "Lead", role: "planner", laneCount: 2 });
      events.dispatchEvent(new CustomEvent("plugin.workboard.changed", { detail: { epoch: "board", cardsRevision: 2 } }));
    });
    (window as unknown as { mountSquadPanel: (element: HTMLElement, ctx: unknown) => void }).mountSquadPanel(document.querySelector("main")!, {
      signal: new AbortController().signal, props: { agentId: "editor", sessionKey: "agent:editor:main" },
      host: {
        connection,
        sessions: {
          rows: [{ key: "agent:editor:main", agentId: "editor", sessionId: "draft-session", lifecycleRevision: "revision" }],
          normalizeKey: (key: string) => key,
        },
        onEvent(name: string, cb: (data: unknown) => void) {
          const listen = (e: Event) => cb((e as CustomEvent).detail);
          events.addEventListener(name, listen);
          return () => events.removeEventListener(name, listen);
        },
        request: async (method: string, params: unknown) => {
          if (method === "clawsquads.card.retry") {
            squad.live.activeCards.find(card => card.id === "archive")!.status = "todo";
            return { ok: true, started: false, startError: "The editor is over its budget." };
          }
          if (method === "approval.resolve") {
            document.body.dataset.decision = JSON.stringify(params);
            squad.pendingApprovals = [];
            squad.live.activeCards = squad.live.activeCards.filter(card => card.id !== "held");
            events.dispatchEvent(new CustomEvent("plugin.clawsquads.approval-settled", { detail: { squadId: squad.id } }));
            return {};
          }
          if (method === "clawsquads.card.assign") {
            assignments.push(params);
            document.body.dataset.assignments = JSON.stringify(assignments);
            await new Promise(resolve => window.addEventListener("finish", resolve, { once: true }));
            return { started: true };
          }
          if (method === "clawsquads.squad.status") {
            document.body.dataset.refreshes = String(Number(document.body.dataset.refreshes ?? 0) + 1);
          }
          return structuredClone({ matched: true, squad, squads: [] });
        },
      },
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
  await page.getByRole("button", { name: "Retry once" }).click();
  await page.getByText("Queued", { exact: true }).waitFor({ timeout: 3000 });
  expect(await page.getByText("Task requeued. The editor is over its budget.", { exact: true }).isVisible()).toBe(true);
  const draft = page.getByLabel("Task to assign");
  const select = page.getByLabel("Assign to member");
  const submit = page.getByRole("button", { name: "Assign", exact: true });
  await draft.fill("Prepare a summary");
  expect(await select.inputValue()).toBe("editor");
  await page.evaluate(() => window.dispatchEvent(new Event("changeRoster")));
  await page.getByText("Writer", { exact: true }).filter({ visible: true }).first().waitFor({ timeout: 2000 });
  expect(await select.inputValue()).toBe("");
  expect(await select.locator('option[value="editor"]').count()).toBe(0);
  expect(await draft.inputValue()).toBe("Prepare a summary");
  expect(await page.getByRole("button", { name: "Approve Send the report" }).count()).toBe(0);
  expect(await page.getByText("Send the report", { exact: true }).count()).toBe(1);
  await select.selectOption("writer");
  await page.evaluate(() => window.dispatchEvent(new Event("rename")));
  await page.getByText("2 lanes").waitFor({ timeout: 2000 });
  expect(await select.inputValue()).toBe("writer");
  expect(await select.locator("option:checked").textContent()).toBe("Lead");
  await submit.click();
  await draft.fill("Next draft");
  await page.locator(".cs-native-assign").dispatchEvent("submit");
  await page.evaluate(() => window.dispatchEvent(new Event("finish")));
  await page.getByText("Assigned to writer.").waitFor({ timeout: 2000 });
  expect(JSON.parse((await page.locator("body").getAttribute("data-assignments"))!)).toEqual([
    { member: "writer", task: "Prepare a summary", squadId: "studio",
      session: { sessionKey: "agent:editor:main", agentId: "editor", sessionId: "draft-session", lifecycleRevision: "revision" } },
  ]);
  expect(await draft.inputValue()).toBe("Next draft");
  const row = await page.getByText("Two entries ready for review.").elementHandle();
  await page.locator('body[data-refreshes="3"]').waitFor({ timeout: 2000 });
  expect(await row?.evaluate(node => node.isConnected)).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event("completed")));
  await page.getByText("Summary ready.").waitFor({ timeout: 2000 });
  await page.getByRole("button", { name: "Approve Send the report" }).click({ timeout: 2000 });
  await page.getByText("Send the report", { exact: true }).waitFor({ state: "detached", timeout: 2000 });
  expect(JSON.parse((await page.locator("body").getAttribute("data-decision"))!)).toEqual({
    id: "plugin:publish", kind: "plugin", decision: "allow-once",
  });
  expect(await draft.inputValue()).toBe("Next draft");

  await page.reload();
  await page.evaluate(() => {
    const session = { key: "agent:editor:main", agentId: "editor", sessionId: "chat-one", lifecycleRevision: "version-one" };
    const rows = [session];
    const squad = { id: "studio", name: "Studio", panelUrl: "/studio", workflows: [], ephemerals: [],
      members: [{ id: "writer", name: "Writer", known: true, role: "writer" }] };
    const requests: unknown[] = [];
    const host = {
      onEvent: () => () => {},
      sessions: { rows, selectedKey: "agent:other:main", normalizeKey: (key: string) => key.toLowerCase() },
      connection: { canWrite: true, canGrant: true },
      request: async (method: string, params: unknown) => {
        if (method === "clawsquads.card.assign" || method === "sessions.describe") {
          requests.push({ method, params });
          document.body.dataset.requests = JSON.stringify(requests);
          if (method === "sessions.describe") {
            if (document.body.dataset.unavailable) return { session: null };
            return { session: { ...session, sessionId: "chat-two", lifecycleRevision: "version-two" } };
          }
          rows.length = 0;
          return { started: true };
        }
        return { squad, squads: [] };
      },
    };
    (window as unknown as { mountSquadPanel: (element: HTMLElement, ctx: unknown) => void }).mountSquadPanel(document.querySelector("main")!, {
      signal: new AbortController().signal, props: { agentId: "editor", sessionKey: session.key }, host,
    });
  });
  const requests = async () => JSON.parse((await page.locator("body").getAttribute("data-requests"))!);
  const assigned = (task: string, n: string) => ({
    method: "clawsquads.card.assign",
    params: { squadId: "studio", member: "writer", task,
      session: { agentId: "editor", sessionKey: "agent:editor:main", sessionId: `chat-${n}`, lifecycleRevision: `version-${n}` } },
  });
  await draft.fill("First task");
  await submit.click();
  expect(await requests()).toEqual([assigned("First task", "one")]);
  await draft.fill("Second task");
  await submit.click();
  expect(await requests()).toEqual([assigned("First task", "one"),
    { method: "sessions.describe", params: { key: "agent:editor:main", agentId: "editor" } }, assigned("Second task", "two")]);
  await page.evaluate(() => { document.body.dataset.unavailable = "true"; });
  await draft.fill("Keep this draft");
  await submit.click();
  await page.getByText(/No task was created/).waitFor({ timeout: 2000 });
  expect(await draft.inputValue()).toBe("Keep this draft");
  expect((await requests()).map((r: { method: string }) => r.method)).toEqual([
    "clawsquads.card.assign", "sessions.describe", "clawsquads.card.assign", "sessions.describe",
  ]);
});
