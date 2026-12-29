import { describe, expect, it } from "vitest";

import { tabFn } from "../../helpers/tab-script.js";

type El = { focus: (opts?: { preventScroll?: boolean }) => void; focusOpts?: { preventScroll?: boolean } };
type Doc = { activeElement: El | null; querySelector: (selector: string) => El | null };
type Api = { restoreDrawerFocus: (key: string | null, caret: number[] | null) => void; firstDrawerControl: () => El | null };

/** A document whose elements are built against it: focusable ones take focus, disabled ones ignore focus(). */
function load(build: (focusable: () => El, disabled: () => El) => Record<string, El | null>) {
  const doc: Doc = { activeElement: null, querySelector: () => null };
  const focusable = (): El => {
    const el: El = { focus: (opts) => { el.focusOpts = opts; doc.activeElement = el; } };
    return el;
  };
  const disabled = (): El => ({ focus: () => {} });
  const found = build(focusable, disabled);
  doc.querySelector = (selector) => found[selector] ?? null;
  const body = "return { restoreDrawerFocus, firstDrawerControl };";
  const api = tabFn("document", "drawerFocusSelector", body)(doc, (key: string) => `[${key}]`) as Api;
  return { doc, api, found };
}

describe("focus after a same-drawer rebuild", () => {
  it("puts focus back on the control it was on without scrolling", () => {
    const t = load((focusable) => ({ "[data-workflow-ask=1]": focusable() }));
    t.api.restoreDrawerFocus("data-workflow-ask=1", null);
    expect(t.doc.activeElement).toBe(t.found["[data-workflow-ask=1]"]);
    expect(t.found["[data-workflow-ask=1]"]?.focusOpts).toEqual({ preventScroll: true });
  });

  it("moves to the drawer's first usable control when the control is now disabled (an Ask while it runs)", () => {
    const t = load((focusable, disabled) => ({ "[data-workflow-ask=1]": disabled(), "#drawer button[data-close]": focusable() }));
    t.api.restoreDrawerFocus("data-workflow-ask=1", null);
    expect(t.doc.activeElement).toBe(t.found["#drawer button[data-close]"]);
    expect(t.found["#drawer button[data-close]"]?.focusOpts).toEqual({ preventScroll: true });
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

  it("recognizes workflow drawer controls in DRAWER_FOCUS_ATTRS", () => {
    const drawerFocusKey = tabFn("return drawerFocusKey;")() as (el: { getAttribute: (name: string) => string | null }) => string | null;
    for (const [attr, val] of [
      ["data-wf-refine-input", "run"],
      ["data-wf-phase-select", "phase-2"],
      ["data-workflow-approve", "1"],
    ] as const) {
      expect(drawerFocusKey({ getAttribute: (name) => (name === attr ? val : null) })).toBe(`${attr}=${val}`);
    }
  });

  it("preserves an open non-card drawer during background polls and restores scrollTop on same-drawer rebuilds", () => {
    const makeDrawer = () => {
      let html = "<div class='existing'>draft</div>";
      let writes = 0;
      return {
        get innerHTML() { return html; },
        set innerHTML(v: string) { html = v; writes++; },
        get writes() { return writes; },
        firstElementChild: {},
        scrollTop: 240,
        classList: { toggle: () => {} },
        querySelectorAll: () => [],
      };
    };
    const mkSec = () => ({ textContent: "", hidden: false, innerHTML: "", firstElementChild: null, _lastHtml: null });
    const runRender = (fromPoll: boolean) => {
      const drawer = makeDrawer();
      const upd = { textContent: "" };
      const secs: Record<string, ReturnType<typeof mkSec>> = { drawer: drawer as unknown as ReturnType<typeof mkSec>, upd: upd as unknown as ReturnType<typeof mkSec> };
      const state = {
        view: "#cabinet", add: "workflow", node: null, move: null, cardView: null,
        _drawerKey: "|workflow||", _renderedSquad: "s1", draft: null, live: { at: 1000 }, liveError: null,
        boardSubtab: "board", workflowProposal: { id: "wf", steps: [] },
      };
      const doc = {
        activeElement: null,
        documentElement: { classList: { toggle: () => {} } },
        getElementById: (id: string) => (secs[id] ??= mkSec()),
        querySelectorAll: () => [],
        querySelector: () => null,
      };
      const noop = () => {};
      const renderDrawer = () => "<div class='rebuilt'>updated</div>";
      const applyDraft = () => {};
      const fn = tabFn(
        "state", "SNAPSHOT", "VIEWS", "document", "readForm", "applyDraft", "renderDrawer", "renderCabinet",
        "viewHead", "renderTier2Bar", "degradedNote", "needsBadgeSync", "pulseSync", "planRevealSettle",
        "mountSwarmOverview", "ensureCatalog", "syncRunsIn", "syncSkinEditor", "ensureHostScan", "ensureFullDoctor",
        "updatedLine", "renderSwitcher", "renderProposalChip", "loadAvatars", "syncLibraryLivePoll",
        "libraryAfterRender", "inferenceAfterRender", "focusActiveSubtab", "drawerHostAgent",
        "return render;",
      )(
        state, { configured: true, squad: { id: "s1" }, manifest: { id: "s1" }, workboard: { adapter: "internal" } },
        ["#cabinet"], doc, () => ({}), applyDraft, renderDrawer, () => "<p>board</p>",
        () => "", () => "", () => "", noop, noop, noop, noop, noop, noop, noop, noop, noop,
        () => "now", noop, noop, noop, noop, noop, noop, noop, () => null,
      ) as (discard?: boolean, fromPoll?: boolean) => void;
      fn(false, fromPoll);
      return drawer;
    };

    const polled = runRender(true);
    expect(polled.writes).toBe(0);
    expect(polled.innerHTML).toBe("<div class='existing'>draft</div>");
    expect(polled.scrollTop).toBe(240);

    const rebuilt = runRender(false);
    expect(rebuilt.writes).toBe(1);
    expect(rebuilt.innerHTML).toBe("<div class='rebuilt'>updated</div>");
    expect(rebuilt.scrollTop).toBe(240);
  });
});
