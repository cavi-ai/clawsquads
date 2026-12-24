import { describe, expect, it } from "vitest";

import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { extractFunction } from "../../helpers/runtime-source.js";

type El = { focus: () => void };
type Doc = { activeElement: El | null; querySelector: (selector: string) => El | null };
type Api = { restoreDrawerFocus: (key: string | null, caret: number[] | null) => void; firstDrawerControl: () => El | null };

/** A document whose elements are built against it: focusable ones take focus, disabled ones ignore focus(). */
function load(build: (focusable: () => El, disabled: () => El) => Record<string, El | null>) {
  const doc: Doc = { activeElement: null, querySelector: () => null };
  const focusable = (): El => { const el: El = { focus: () => { doc.activeElement = el; } }; return el; };
  const disabled = (): El => ({ focus: () => {} });
  const found = build(focusable, disabled);
  doc.querySelector = (selector) => found[selector] ?? null;
  const body = `${["restoreDrawerFocus", "firstDrawerControl"].map((n) => extractFunction(PANEL_APP_SOURCE, n)).join("\n")}\nreturn { restoreDrawerFocus, firstDrawerControl };`;
  const api = new Function("document", "drawerFocusSelector", body)(doc, (key: string) => `[${key}]`) as Api;
  return { doc, api, found };
}

describe("focus after a same-drawer rebuild", () => {
  it("puts focus back on the control it was on", () => {
    const t = load((focusable) => ({ "[data-workflow-ask=1]": focusable() }));
    t.api.restoreDrawerFocus("data-workflow-ask=1", null);
    expect(t.doc.activeElement).toBe(t.found["[data-workflow-ask=1]"]);
  });

  it("moves to the drawer's first usable control when the control is now disabled (an Ask while it runs)", () => {
    const t = load((focusable, disabled) => ({ "[data-workflow-ask=1]": disabled(), "#drawer button[data-close]": focusable() }));
    t.api.restoreDrawerFocus("data-workflow-ask=1", null);
    expect(t.doc.activeElement).toBe(t.found["#drawer button[data-close]"]);
  });

  it("moves to the drawer's first usable control when the control is gone", () => {
    const t = load((focusable) => ({ "#drawer button[data-close]": focusable() }));
    t.api.restoreDrawerFocus("data-gone=1", null);
    expect(t.doc.activeElement).toBe(t.found["#drawer button[data-close]"]);
  });

  it("opens a drawer on its marked first control, ahead of the form fields", () => {
    const t = load((focusable) => ({ "#drawer [data-first]:not([disabled])": focusable(), "#drawer [data-f]:not([disabled])": focusable() }));
    expect(t.api.firstDrawerControl()).toBe(t.found["#drawer [data-first]:not([disabled])"]);
  });

  it("skips a disabled field when choosing the drawer's first control", () => {
    const t = load((focusable) => ({ "#drawer button[data-close]": focusable() }));
    expect(t.api.firstDrawerControl()).toBe(t.found["#drawer button[data-close]"]);
  });
});
