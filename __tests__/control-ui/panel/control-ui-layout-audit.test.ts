import { describe, expect, it } from "vitest";
import { PANEL_STYLE } from "../../../src/control-ui/panel/panel-style.js";

describe("Control UI layout audit fixes", () => {
  it("wraps nav.views tabs on narrow viewports instead of clipping tabs horizontally", () => {
    expect(PANEL_STYLE).toMatch(/\.views \{[^}]*flex-wrap: wrap;/);
    const mobile = PANEL_STYLE.match(/@media \(max-width: 720px\) \{\s*\.views \{[^}]+\}/)?.[0] ?? "";
    expect(mobile).toContain("padding: 6px 12px");
    expect(mobile).not.toContain("overflow-x: auto");
  });

  it("reserves a fixed right action track on Right now rows so status and age align with Start buttons", () => {
    expect(PANEL_STYLE).toMatch(/(?:^|\n)\.frow \{[^}]*display: flex;/);
    expect(PANEL_STYLE).toMatch(/\.rn \.frow \{[^}]*display: grid;[^}]*grid-template-columns: minmax\(0, 1fr\) 72px;/);
    expect(PANEL_STYLE).toMatch(/\.rn \.frow > \.btn\.sm \{[^}]*justify-self: end;/);
  });

  it("allows campfire speech bubbles to wrap cleanly up to 2 lines and keeps narrow trophies clear", () => {
    expect(PANEL_STYLE).toMatch(/\.cm-bubble \.t \{[^}]*white-space: normal;/);
    expect(PANEL_STYLE).toMatch(/\.cm-bubble \.t \{[^}]*-webkit-line-clamp: 2;/);
    const mobileCamp = PANEL_STYLE.match(/@media \(max-width: 720px\) \{\s*\.camp \{[^}]+\}/)?.[0] ?? "";
    expect(mobileCamp).toContain("height: 268px");
  });

  it("pushes workflow proposal actions to the right edge and right-aligns Skill changes metrics", () => {
    expect(PANEL_STYLE).toMatch(/\.wfproposals \.wfpending > div > span:last-child \{[^}]*margin-left: auto;/);
    expect(PANEL_STYLE).toMatch(/\.sc-count, \.sc-when \{[^}]*text-align: right;/);
    expect(PANEL_STYLE).toMatch(/\.sc-acts \.btn\.link \{[^}]*min-height: 36px;/);
  });

  it("stacks By member Results table into labeled cards inside narrow containers via CSS", () => {
    expect(PANEL_STYLE).toMatch(/#view-results \.rt-fit \{[^}]*container-type: inline-size;/);
    for (const label of ["Finished", "Stopped", "Tokens a run", "Typical time", "Tool calls a run", "Cost a run", "Tokens, 30 days"]) {
      expect(PANEL_STYLE).toContain(`content: "${label}";`);
    }
  });

  it("wraps Journey world tabs without ellipsis", () => {
    expect(PANEL_STYLE).toMatch(/\.jtabs \{[^}]*flex-wrap: wrap;/);
    expect(PANEL_STYLE).toMatch(/\.jwname \{[^}]*white-space: normal;/);
  });

  it("styles Workshop/Records Refresh and Board copy link as proper secondary buttons and wraps diff lines", () => {
    expect(PANEL_STYLE).toMatch(/#view-workshop \.ws-top \.quiet \{[^}]*min-height: 36px;[^}]*border: 1px solid/);
    expect(PANEL_STYLE).toMatch(/#view-records \.rec-top \.quiet \{[^}]*min-height: 36px;[^}]*border: 1px solid/);
    expect(PANEL_STYLE).toMatch(/#view-cabinet \.kanban \.khead \.quiet \{[^}]*min-height: 36px;[^}]*border: 1px solid/);
    expect(PANEL_STYLE).toMatch(/#view-workshop \.ws-l \{[^}]*white-space: pre-wrap;/);
    expect(PANEL_STYLE).toMatch(/#view-library \.lib-title \{[^}]*-webkit-line-clamp: 2;[^}]*white-space: normal;/);
  });
});
