import { describe, expect, it, vi } from "vitest";

import { runPanelAction, type PanelActionDeps } from "../../../src/control-ui/panel/panel-actions.js";
import { proposerAccess } from "../../../src/host/member/proposer-access.js";

function deps(over: Partial<PanelActionDeps> = {}) {
  const draft: Record<string, unknown> = { agents: { entries: { main: { tools: { profile: "coding" } } } } };
  const mutateConfig = vi.fn(async ({ mutate }: { mutate: (d: Record<string, unknown>) => void }) => mutate(draft));
  const value = {
    run: async () => ({ code: 0, stdout: JSON.stringify([{ id: "main" }]), stderr: "" }),
    getManifest: () => null,
    mutateConfig,
    liveSwapRefusal: async () => undefined,
    readHostConfig: () => draft,
    ...over,
  } as unknown as PanelActionDeps;
  return { value, draft, mutateConfig };
}

describe("runPanelAction: proposer-grant", () => {
  it("writes the grant with no squad configured and returns the access read after it", async () => {
    const { value, draft, mutateConfig } = deps();
    expect(await runPanelAction(value, "proposer-grant", { agentId: "main" })).toEqual({
      ok: true, agentId: "main", changed: true, access: { ready: true, missing: [] },
    });
    expect(mutateConfig).toHaveBeenCalledTimes(1);
    expect(proposerAccess(draft, "main").ready).toBe(true);
  });

  it("returns the busy gateway's line without writing", async () => {
    const { value, mutateConfig } = deps({ liveSwapRefusal: async () => "a run is in flight" });
    expect(await runPanelAction(value, "proposer-grant", { agentId: "main" })).toEqual({ ok: false, errors: ["a run is in flight"] });
    expect(mutateConfig).not.toHaveBeenCalled();
  });

  it("refuses a deny-blocked agent without writing", async () => {
    const { value, mutateConfig } = deps({ readHostConfig: () => ({ agents: { entries: { main: { tools: { deny: ["squad_propose"] } } } } }) });
    expect(await runPanelAction(value, "proposer-grant", { agentId: "main" })).toEqual({
      ok: false, errors: ["A deny rule blocks the squad planning tools for main."],
    });
    expect(mutateConfig).not.toHaveBeenCalled();
  });

  it("rejects an agent the gateway does not have without writing", async () => {
    const { value, mutateConfig } = deps();
    expect((await runPanelAction(value, "proposer-grant", { agentId: "ghost" })).ok).toBe(false);
    expect(mutateConfig).not.toHaveBeenCalled();
  });
});
