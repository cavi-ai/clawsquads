import { readFileSync } from "node:fs";
import { parseHTML } from "linkedom";
import type { ControlUiHost } from "openclaw/plugin-sdk/control-ui";
import { expect, it, vi } from "vitest";
import { mountWorkflowWidget } from "../../src/control-ui/native/workflow-widget.js";
import type { WorkflowStartResponse } from "../../src/control-ui/native/payloads.js";

it("blocks stale workflow buttons, binds session on start, and gates on canWrite", async () => {
  const { document } = parseHTML("<html><body></body></html>");
  vi.stubGlobal("document", document);
  const squad = { id: "studio", name: "Studio" };
  const refresh = Promise.withResolvers<{ squad: typeof squad }>();
  const start = Promise.withResolvers<WorkflowStartResponse>();
  const request = vi.fn(async (method: string) => {
    if (method === "clawsquads.squad.status") return refresh.promise;
    if (method === "clawsquads.workflows.list") return { workflows: [{ id: "release", name: "Release", waves: [] }] };
    if (method === "clawsquads.workflow.start") return start.promise;
    throw new Error(method);
  });
  request.mockResolvedValueOnce({ squad });
  const connection = { canWrite: true, canGrant: true };
  const sessions = {
    normalizeKey: (key: string) => key,
    rows: [{ key: "agent:lead:main", agentId: "lead", sessionId: "sid-9", lifecycleRevision: 2 }],
  };
  const ctx = {
    host: { request, connection, sessions } as unknown as ControlUiHost,
    signal: new AbortController().signal,
    props: { agentId: "lead", sessionKey: "agent:lead:main", widget: { name: "workflow-dag", props: { squadId: squad.id } } },
    presented: true,
    mountDefault: () => () => {},
  };
  const widget = mountWorkflowWidget(document.body, ctx);
  try {
    await vi.waitFor(() => expect(document.querySelector("button")?.textContent).toBe("Start Release"));
    const oldButton = document.querySelector("button")!;
    oldButton.click();
    await vi.waitFor(() => expect(request).toHaveBeenCalledWith("clawsquads.workflow.start", {
      squadId: "studio",
      workflowId: "release",
      session: { sessionKey: "agent:lead:main", agentId: "lead", sessionId: "sid-9", lifecycleRevision: 2 },
    }));

    const statusCallsBefore = request.mock.calls.filter(([method]) => method === "clawsquads.squad.status").length;
    widget.update(ctx);
    expect(request.mock.calls.filter(([method]) => method === "clawsquads.squad.status")).toHaveLength(statusCallsBefore);

    connection.canWrite = false;
    widget.update({ ...ctx });
    expect(oldButton.hidden).toBe(true);
    connection.canWrite = true;
    widget.update({ ...ctx });
    expect(oldButton.hidden).toBe(false);

    widget.update({ ...ctx, props: { ...ctx.props, sessionKey: "agent:lead:other" } });
    expect(oldButton.disabled).toBe(true);
    oldButton.click();
    refresh.resolve({ squad });
    await vi.waitFor(() => expect(document.querySelector("button")?.textContent).toBe("Start Release"));
    expect(document.querySelector("button")?.disabled).toBe(true);
    expect(document.body.textContent).toContain("Starting Release");

    start.resolve({ started: ["release"] });
    await vi.waitFor(() => expect(document.body.textContent).toContain("Started 1 step(s)."));
    expect(document.querySelector("button")?.disabled).toBe(false);
    expect(request.mock.calls.filter(([method]) => method === "clawsquads.workflow.start")).toHaveLength(1);
  } finally {
    widget.dispose();
    vi.unstubAllGlobals();
  }
});

it.runIf(process.env.CLAWSQUADS_BROWSER === "1")("hides native write controls from layout and keyboard navigation", async () => {
  const { chromium } = await import("playwright-core");
  await using browser = await chromium.launch({ headless: true, channel: "chrome" });
  const page = await browser.newPage();
  const css = readFileSync(new URL("../../src/control-ui/native/index.css", import.meta.url), "utf8");
  await page.setContent(`<style>${css}</style><section class="cs-native-root">
    <button id="first">First</button>
    <form class="cs-native-assign" hidden><input></form>
    <form class="cs-native-designer" hidden><input></form>
    <button class="cs-native-btn" hidden>Start</button>
    <button id="last">Last</button>
  </section>`);
  for (const control of await page.locator(".cs-native-root [hidden]").all()) {
    expect(await control.isVisible()).toBe(false);
  }
  await page.locator("#first").focus();
  await page.keyboard.press("Tab");
  expect(await page.locator(":focus").getAttribute("id")).toBe("last");
  await page.close();
}, 30_000);
