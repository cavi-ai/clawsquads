import { describe, expect, it, vi } from "vitest";
import { parseHTML } from "linkedom";
import { panelDepsFor } from "../../src/control-ui/gateway-board-actions.js";
import type { SquadGatewayMethodDeps } from "../../src/control-ui/gateway-methods.js";
import { showWorkflowStart } from "../../src/control-ui/native/dom.js";
import { mustParse } from "../helpers/multi-team-squads.js";

describe("native workflow start feedback and gateway prompt forwarding", () => {
  it("formats Workboard and non-Workboard engine responses without false 'No steps started.'", () => {
    const { document } = parseHTML('<div id="status"></div>');
    const status = document.getElementById("status") as unknown as HTMLElement;

    showWorkflowStart(status, { started: ["s1", "s2"] });
    expect(status.textContent).toBe("Started 2 step(s).");

    showWorkflowStart(status, { engine: "direct", status: "ok", runId: "wf-r1", completedSteps: ["a", "b"] });
    expect(status.textContent).toBe("Direct (wf-r1): Completed (2 step(s)).");

    showWorkflowStart(status, { engine: "lobster", status: "needs_approval", requiresApproval: { prompt: "Ship it?" } });
    expect(status.textContent).toBe("Lobster: Waiting for approval. Approval required: Ship it?");

    showWorkflowStart(status, { engine: "swarm", status: "exported", runDir: "/srv/ops/swarms/r1" });
    expect(status.textContent).toBe("Swarm: Exported. Output: /srv/ops/swarms/r1");

    showWorkflowStart(status, { engine: "langgraph", status: "needs_approval", threadId: "t-9", approvals: [{ prompt: "Confirm" }] });
    expect(status.textContent).toBe("Langgraph (t-9): Waiting for approval. Approval required: Confirm.");

    showWorkflowStart(status, {});
    expect(status.textContent).toBe("No steps started.");
  });

  it("forwards resolveWorkflowPrompt from gateway deps into panelDepsFor", () => {
    const resolveWorkflowPrompt = vi.fn(async () => ({ ok: true as const }));
    const manifest = mustParse({
      schemaVersion: 1,
      id: "ops",
      sharedDir: "/srv/ops/shared",
      privateRoot: "/srv/ops/private",
      coordinator: { id: "lead", role: "lead" },
    });
    const panelDeps = panelDepsFor(
      {
        registry: { get: () => undefined },
        resolveWorkflowPrompt,
      } as unknown as SquadGatewayMethodDeps,
      manifest,
    );
    expect(panelDeps.resolveWorkflowPrompt).toBe(resolveWorkflowPrompt);
  });
});
