import { describe, expect, it, vi } from "vitest";

import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { PANEL_STYLE } from "../../../src/control-ui/panel/panel-style.js";
import { extractFunction } from "../../helpers/runtime-source.js";
import { tabChunk } from "../../helpers/tab-chunk.js";

const PANEL_APP_15_RECORDS = tabChunk("panel/panel-app/views/15-records");

const body = ["esc", "recordsFor", "renderRecords"].map((name) => extractFunction(PANEL_APP_SOURCE, name)).join("\n") + "\nreturn renderRecords;";
const render = (records: unknown, snapshot: unknown = { squad: { id: "crew" } }): string =>
  (new Function("state", "SNAPSHOT", body)({ records }, snapshot) as () => string)();

describe("the Records view in the tab", () => {
  it("is a view of its own, after Results", () => {
    expect(PANEL_APP_SOURCE).toContain('"#results", "#records", "#library"');
    expect(PANEL_APP_SOURCE).toContain('document.getElementById("view-records").innerHTML = viewHead("Records"');
  });

  it("says it is reading until the records arrive, also after another squad is picked", () => {
    expect(render(null)).toBe('<p class="dim">Reading the records…</p>');
    expect(render({ squad: "crew", loading: true })).toBe('<p class="dim">Reading the records…</p>');
    expect(render({ squad: "other", html: "<figure></figure>", error: "" })).toBe('<p class="dim">Reading the records…</p>');
    expect(render({ squad: "crew", html: "x", error: "" }, { configured: false })).toBe('<p class="dim">Reading the records…</p>');
  });

  it("shows the host's markup under a Refresh button", () => {
    const html = render({ squad: "crew", html: '<figure class="viz" data-viz="outcomes"></figure>', error: "" });
    expect(html).toContain('data-records-refresh="1"');
    expect(html).toContain('<figure class="viz" data-viz="outcomes"></figure>');
  });

  it("shows why the records could not be read, escaped", () => {
    const html = render({ squad: "crew", html: "", error: "<b>ledger closed</b>" });
    expect(html).toContain("&lt;b&gt;ledger closed&lt;/b&gt;");
    expect(html).not.toContain("<b>ledger closed</b>");
  });

  it("shows one record under a way back to the list", () => {
    const reading = render({ squad: "crew", html: "LIST", error: "", one: { id: "c1", loading: true } });
    expect(reading).toContain('data-records-back="1"');
    expect(reading).toContain("Reading the record…");
    const one = render({ squad: "crew", html: "LIST", error: "", one: { id: "c1", html: '<section class="panel rec-one"></section>', error: "" } });
    expect(one).toContain('<section class="panel rec-one"></section>');
    expect(one).not.toContain("LIST");
    expect(one).not.toContain("data-records-refresh");
    expect(render({ squad: "crew", html: "LIST", error: "", one: { id: "c1", html: "", error: "No task is recorded" } })).toContain("No task is recorded");
  });

  it("keeps the hover line inside the window", () => {
    const place = new Function(extractFunction(PANEL_APP_SOURCE, "vizTipPlace") + "\nreturn vizTipPlace;")() as (...args: number[]) => { left: number; top: number };
    expect(place(100, 100, 200, 40, 800, 600)).toEqual({ left: 112, top: 118 });
    expect(place(700, 100, 200, 40, 800, 600)).toEqual({ left: 592, top: 118 });
    expect(place(100, 580, 200, 40, 800, 600)).toEqual({ left: 112, top: 530 });
  });

  it("drops the hover line on a click, so it never outlives the chart it named", () => {
    const listeners: Record<string, (ev: unknown) => void> = {};
    const tip = { hidden: false };
    const page = {
      addEventListener: (type: string, listener: (ev: unknown) => void) => {
        listeners[type] = listener;
      },
      getElementById: (id: string) => (id === "viz-tip" ? tip : null),
    };
    new Function("document", PANEL_APP_15_RECORDS)(page);
    listeners.click!({ target: { closest: () => null } });
    expect(tip.hidden).toBe(true);
  });

  const reportClick = async (reply: unknown) => {
    const listeners: Record<string, (ev: unknown) => void> = {};
    const page = { addEventListener: (type: string, listener: (ev: unknown) => void) => (listeners[type] = listener), getElementById: () => null };
    const fetched: string[] = [];
    const saved: unknown[][] = [];
    const toasts: unknown[][] = [];
    const request = (url: string) => {
      fetched.push(url);
      return Promise.resolve({ json: () => Promise.resolve(reply) });
    };
    new Function("document", "fetch", "location", "SNAPSHOT", "squadQuery", "saveFile", "toast", PANEL_APP_15_RECORDS)(
      page,
      request,
      { pathname: "/plugins/clawsquads/panel" },
      { readToken: "t0k", squad: { id: "crew" } },
      () => "&squad=crew",
      (...args: unknown[]) => saved.push(args),
      (...args: unknown[]) => toasts.push(args),
    );
    const button = { disabled: false, getAttribute: (name: string) => ({ "data-run-report": "ship it", "data-run": "2" })[name] ?? null };
    listeners.click!({ target: { closest: (selector: string) => (selector === "[data-run-report]" ? button : null) } });
    const busy = button.disabled;
    await new Promise((resolve) => setTimeout(resolve, 0));
    return { fetched, saved, toasts, busy, button };
  };

  it("saves a run's report under the name the host gives it", async () => {
    const done = await reportClick({ ok: true, filename: "crew-ship-run-2.html", content: "<!doctype html><html></html>" });
    expect(done.fetched).toEqual(["/plugins/clawsquads/panel?report=ship%20it&run=2&squad=crew&token=t0k"]);
    expect(done.busy).toBe(true);
    expect(done.button.disabled).toBe(false);
    expect(done.saved).toEqual([["crew-ship-run-2.html", "<!doctype html><html></html>", "text/html"]]);
    expect(done.toasts).toEqual([]);
  });

  it("says why a run's report was not made", async () => {
    const refused = await reportClick({ ok: false, errors: ["No task is recorded for run 2 of workflow ship it in squad crew."] });
    expect(refused.saved).toEqual([]);
    expect(refused.toasts).toEqual([["The run report was not made: No task is recorded for run 2 of workflow ship it in squad crew.", "err"]]);
    expect((await reportClick({ ok: false, code: "token", errors: ["session expired, reload the tab"] })).toasts).toEqual([["The run report was not made: reload the tab and try again.", "err"]]);
  });

  it("hands the browser a file to save and releases it afterwards", () => {
    const anchor = { href: "", download: "", click: vi.fn() };
    const body = { appendChild: vi.fn(), removeChild: vi.fn() };
    const blobs: unknown[] = [];
    const urls = { createObjectURL: (blob: unknown) => (blobs.push(blob), "blob:1"), revokeObjectURL: vi.fn() };
    class FileBlob {
      constructor(readonly parts: unknown[], readonly options: { type: string }) {}
    }
    const saveFile = new Function("document", "URL", "Blob", "setTimeout", extractFunction(PANEL_APP_SOURCE, "saveFile") + "\nreturn saveFile;")(
      { createElement: () => anchor, body },
      urls,
      FileBlob,
      (fn: () => void) => fn(),
    ) as (name: string, content: string, mime: string) => void;
    saveFile("crew-ship-run-2.html", "<p>x</p>", "text/html");
    expect(anchor).toMatchObject({ href: "blob:1", download: "crew-ship-run-2.html" });
    expect(anchor.click).toHaveBeenCalledTimes(1);
    expect(blobs).toEqual([{ parts: ["<p>x</p>"], options: { type: "text/html" } }]);
    expect(body.removeChild).toHaveBeenCalledWith(anchor);
    expect(urls.revokeObjectURL).toHaveBeenCalledWith("blob:1");
  });

  it("styles the charts from fixed series colours and the skin's own inks", () => {
    expect(PANEL_STYLE).toContain("--viz-s1: #338ced; --viz-s2: #e76624; --viz-s3: #00a888; --viz-s7: #9887ef;");
    expect(PANEL_STYLE).toContain(".viz-svg text { font-family: var(--font-content); font-size: 12px; fill: var(--dim); pointer-events: none; }");
    expect(PANEL_STYLE).toContain("#viz-tip {");
  });

  it("defines the chart colours for the whole page, since the task list marks outcomes outside a figure", () => {
    expect(PANEL_STYLE).toMatch(/:root \{ --viz-s1: #338ced;[^}]*--viz-good: #0aac23; --viz-warn: #fbb315; --viz-crit: #dc3c3d;/);
    expect(PANEL_STYLE).not.toMatch(/\.viz \{[^}]*--viz-/);
  });
});
