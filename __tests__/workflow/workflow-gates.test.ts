import { describe, expect, it } from "vitest";

import { openLedger } from "../../src/ledger/store.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { loadWorkflowRun } from "../../src/workflow/workflow-gates.js";
import { approvalBinding, approvalKey, workflowCardKey, workflowCardLabels } from "../../src/workflow/workflow-run.js";

const parsed = parseSquadManifest({
  schemaVersion: 1,
  id: "gates-crew",
  sharedDir: "/srv/gates-crew/shared",
  privateRoot: "/srv/gates-crew/private",
  coordinator: { id: "lead" },
  workflows: [
    {
      id: "ship",
      steps: [
        { id: "plan", title: "Plan", runner: "lead" },
        { id: "release", title: "Release", runner: "lead", needs: ["plan"], approval: { prompt: "Go?" } },
      ],
    },
  ],
});
if (!parsed.ok) throw new Error(parsed.errors.join("; "));
const manifest = parsed.manifest;
const workflow = manifest.workflows![0]!;
const [plan, release] = workflow.steps as [typeof workflow.steps[number], typeof workflow.steps[number]];
const planDone = {
  id: "c1-plan",
  status: "done",
  updatedAt: 5,
  labels: workflowCardLabels(workflow, "plan", false),
  metadata: { automation: { idempotencyKey: workflowCardKey("gates-crew", "ship", 1, "plan") } },
};

describe("loadWorkflowRun", () => {
  it("opens a gated step once its approval is recorded, reading the record when the gates are asked for", async () => {
    const run = await loadWorkflowRun(manifest, workflow, [planDone]);
    expect(run.state.run).toBe(1);
    const ledger = openLedger(":memory:");
    expect(run.gates(ledger).gateFor(release)).toEqual({ state: "needs-approval" });
    ledger.recordWorkflowApproval({
      squad: "gates-crew", workflow: "ship", run: 1, step: "release", decision: "approved",
      binding: approvalKey(approvalBinding(workflow, run.state, "release")), via: "tab", requested_by: null, at: 1,
    });
    const gates = run.gates(ledger);
    expect(gates.approved).toEqual(new Set(["release"]));
    expect(gates.gateFor(release)).toEqual({ state: "open" });
    expect(gates.rows.map((row) => row.step)).toEqual(["release"]);
    ledger.close();
  });

  it("refuses a step that needs a recorded approval while the record is unavailable, and decides the rest", async () => {
    const unreadable = {
      unavailable: "disk is read-only",
      listWorkflowApprovals: () => { throw new Error("read while unavailable"); },
    };
    const started = await loadWorkflowRun(manifest, workflow, [planDone]);
    expect(started.gates(unreadable).gateFor(release)).toEqual({ state: "unavailable", error: "The approval record is unavailable: disk is read-only" });
    expect(started.gates(unreadable).gateFor(plan)).toEqual({ state: "open" });
    const fresh = await loadWorkflowRun(manifest, workflow, []);
    expect(fresh.gates(unreadable).gateFor(release)).toEqual({ state: "waiting", waitingOn: ["plan"] });
  });
});
