import { describe, expect, it } from "vitest";

import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { extractFunction } from "../../helpers/runtime-source.js";

type Details = { open: boolean };
type Api = { drawerOpenDetails: () => number[]; reopenDrawerDetails: (open: number[]) => void };

function load(blocks: Details[]): Api {
  const body = `${extractFunction(PANEL_APP_SOURCE, "drawerOpenDetails")}\n${extractFunction(PANEL_APP_SOURCE, "reopenDrawerDetails")}\nreturn { drawerOpenDetails, reopenDrawerDetails };`;
  const document = { querySelectorAll: (selector: string) => (selector === "#drawer details" ? blocks : []) };
  return new Function("document", body)(document) as Api;
}

describe("drawer <details> across a same-drawer re-render", () => {
  it("reads which blocks are open and opens the same positions in the rebuilt drawer", () => {
    const before = load([{ open: false }, { open: true }, { open: true }]);
    const open = before.drawerOpenDetails();
    expect(open).toEqual([1, 2]);
    const rebuilt: Details[] = [{ open: false }, { open: false }, { open: false }];
    load(rebuilt).reopenDrawerDetails(open);
    expect(rebuilt.map((d) => d.open)).toEqual([false, true, true]);
  });

  it("skips a position the rebuilt drawer no longer has", () => {
    const rebuilt: Details[] = [{ open: false }];
    expect(() => load(rebuilt).reopenDrawerDetails([0, 4])).not.toThrow();
    expect(rebuilt[0]!.open).toBe(true);
  });

  it("render() reads the open blocks before it rebuilds the drawer and restores them after", () => {
    const render = extractFunction(PANEL_APP_SOURCE, "render");
    const read = render.indexOf("drawerOpenDetails()");
    const rebuild = render.indexOf('document.getElementById("drawer").innerHTML = renderDrawer()');
    const restore = render.indexOf("reopenDrawerDetails(openDetails)");
    expect(read).toBeGreaterThan(-1);
    expect(rebuild).toBeGreaterThan(read);
    expect(restore).toBeGreaterThan(rebuild);
  });
});
