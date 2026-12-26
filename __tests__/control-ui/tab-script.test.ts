import { describe, expect, it } from "vitest";

import { loadTab } from "../helpers/tab-script.js";

describe("the tab script under test", () => {
  it("runs whole on the served page and exposes its functions", () => {
    const tab = loadTab();
    expect(typeof tab.esc).toBe("function");
    expect(tab.esc("<a>")).toBe("&lt;a&gt;");
    expect(typeof tab.renderWorkflowApprovalGates).toBe("function");
    expect(typeof tab.libraryCamera).toBe("function");
    expect(typeof tab.inferenceMarkupFor).toBe("function");
  });

  it("gives each load its own globals", () => {
    const a = loadTab({ state: { marker: "a" } });
    const b = loadTab();
    expect((a.state as { marker?: string }).marker).toBe("a");
    expect((b.state as { marker?: string }).marker).toBeUndefined();
  });
});
