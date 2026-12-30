import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";

import { renderPanelHtml } from "../../../src/control-ui/panel/panel-html.js";
import { loadTab } from "../../helpers/tab-script.js";

describe("drawer <details> across a same-drawer re-render", () => {
  function drawerTab() {
    const snap = {
      configured: true,
      nonce: "n1",
      readToken: "tok-1",
      squad: { id: "alpha" },
      team: { name: "Alpha" },
      squads: [{ id: "alpha", name: "Alpha" }],
      manifest: {
        id: "alpha",
        coordinator: { id: "lead", role: "lead" },
        specialists: [{ id: "dev", role: "builder", domain: "code" }],
        ephemerals: [],
        sandbox: { enabled: false },
      },
      members: [
        { id: "lead", displayName: "Lead", tier: "coordinator", role: "lead" },
        { id: "dev", displayName: "Dev", tier: "specialist", role: "builder", domain: "code" },
      ],
      ephemerals: [],
      doctor: [],
      scopes: [],
      graph: { width: 100, height: 100, captions: [], domains: [], edges: [], nodes: [] },
    };
    const tab = loadTab({ SNAPSHOT: snap, fetch: () => new Promise(() => {}) });
    const parsed = parseHTML(renderPanelHtml(snap as never, { version: "test", commit: "test", builtAt: "test" } as never));
    tab.document.body.innerHTML = parsed.document.body.innerHTML;
    return tab;
  }

  it("reads which blocks are open and opens the same positions in the rebuilt drawer", () => {
    const tab = drawerTab();
    const drawer = tab.document.getElementById("drawer");
    drawer.innerHTML = "<details><summary>A</summary></details><details><summary>B</summary></details><details><summary>C</summary></details>";
    const initial = [...drawer.querySelectorAll("details")] as Array<{ open: boolean }>;
    initial[1]!.open = true;
    initial[2]!.open = true;
    const open = tab.drawerOpenDetails();
    expect(open).toEqual([1, 2]);
    drawer.innerHTML = "<details><summary>A</summary></details><details><summary>B</summary></details><details><summary>C</summary></details>";
    tab.reopenDrawerDetails(open);
    const rebuilt = [...drawer.querySelectorAll("details")] as Array<{ open: boolean }>;
    expect(rebuilt.map((d) => Boolean(d.open))).toEqual([false, true, true]);
  });

  it("skips a position the rebuilt drawer no longer has", () => {
    const tab = drawerTab();
    const drawer = tab.document.getElementById("drawer");
    drawer.innerHTML = "<details><summary>A</summary></details>";
    expect(() => tab.reopenDrawerDetails([0, 4])).not.toThrow();
    expect((drawer.querySelector("details") as { open: boolean }).open).toBe(true);
  });

  it("render() keeps open <details> elements open across a same-drawer rebuild", () => {
    const tab = drawerTab();
    tab.state.view = "#select";
    tab.state.node = "squad";
    tab.render(true);

    const drawer = tab.document.getElementById("drawer");
    const before = [...drawer.querySelectorAll("details")] as Array<{ open: boolean }>;
    expect(before.length).toBeGreaterThan(0);
    before[0]!.open = true;

    tab.render(true);
    const after = [...drawer.querySelectorAll("details")] as Array<{ open: boolean }>;
    expect(after[0]!.open).toBe(true);
  });
});
