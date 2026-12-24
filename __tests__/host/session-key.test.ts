import { describe, expect, it } from "vitest";

import { scopedSquadSessionKey, squadSessionKey, squadWorkflowSessionKey } from "../../src/host/session-key.js";

describe("session keys", () => {
  it("is bare clawsquads:<squad>:<purpose> for --session-key next to --agent", () => {
    expect(squadSessionKey("alpha", "design")).toBe("clawsquads:alpha:design");
    expect(squadSessionKey("alpha", "scan")).toBe("clawsquads:alpha:scan");
    expect(squadSessionKey("alpha", "ask")).toBe("clawsquads:alpha:ask");
  });

  it("scopes the bare key to the agent the way the host does", () => {
    expect(scopedSquadSessionKey("atlas", "alpha", "design")).toBe("agent:atlas:clawsquads:alpha:design");
  });

  it("names a workflow's Lobster session agent:<coordinator>:clawsquads:<squad>:wf:<workflow>", () => {
    expect(squadWorkflowSessionKey("atlas", "alpha", "ship-it")).toBe("agent:atlas:clawsquads:alpha:wf:ship-it");
  });

  it("never starts with a host-reserved prefix", () => {
    for (const key of [squadSessionKey("subagent", "design"), squadSessionKey("cron", "scan")]) {
      expect(key).toMatch(/^clawsquads:/);
      expect(key).not.toMatch(/^(subagent|cron|acp):/);
    }
  });
});
