import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";

import { buildLiveData } from "../../src/control-ui/data/live-data.js";
import { runPanelAction } from "../../src/control-ui/panel/panel-actions.js";
import { openLedger } from "../../src/ledger/store.js";
import { parseSquadManifest, type SquadManifest, type SquadWorkflow } from "../../src/manifest/squad-manifest.js";
import {
  WORKFLOW_APPROVAL_LABEL,
  workflowCardKey,
  workflowCardLabels,
  workflowRevision,
  workflowStepKey,
  workflowStepLabel,
} from "../../src/workflow/workflow-run.js";
import { DIRECT_WORKFLOW_CARD_LABEL } from "../../src/workflow/workflow-card-link.js";
import { boardList, harness, ok } from "../helpers/panel-actions-harness.js";
import { loadTab } from "../helpers/tab-script.js";

function makeManifest(): { manifest: SquadManifest; workflow: SquadWorkflow } {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "career-ops",
    sharedDir: "/srv/career-ops/shared",
    privateRoot: "/srv/career-ops/private",
    coordinator: { id: "margaret", role: "coordinator" },
    specialists: [],
    workflows: [
      {
        id: "apply-batch",
        name: "Apply batch",
        steps: [
          { id: "source", title: "Pick roles and record QC", runner: "margaret" },
          { id: "answers", title: "Match every form question to a stored answer", runner: "margaret", needs: ["source"] },
          {
            id: "go",
            title: "Send Franco one table and collect his go and any missing answers",
            runner: "margaret",
            needs: ["answers"],
            approval: { prompt: "Submit these roles? Send any missing answers with your go." },
          },
          { id: "fill", title: "Fill the approved forms", runner: "margaret", needs: ["go"] },
        ],
      },
    ],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return { manifest: parsed.manifest, workflow: parsed.manifest.workflows![0]! };
}

function workboardCli(cards: Record<string, unknown>[]) {
  return async (args: string[]) => {
    if (args[0] === "workboard" && args[1] === "list") return boardList(...cards);
    if (args[0] === "agents" && args[1] === "list") return ok({ agents: [] });
    if (args.includes("workboard.cards.update")) return ok("{}");
    return ok("{}");
  };
}

function loadWorkflowTab(manifest: SquadManifest, workflow: SquadWorkflow, live: unknown) {
  const revision = workflowRevision(workflow);
  const tab = loadTab({
    SNAPSHOT: {
      nonce: "n1",
      configured: true,
      squad: { id: manifest.id, name: "Career Ops" },
      manifest,
      members: [{ id: "margaret", tier: "coordinator", identity: { name: "Margaret" } }],
      ephemerals: [],
      workflowRevisions: { [workflow.id]: revision },
    },
    state: {
      live,
      workflowStart: {},
      wf: workflow.id,
    },
  }) as ReturnType<typeof loadTab> & {
    renderWorkflowApprovalGates: (wf: SquadWorkflow, entry: { busy: boolean; result?: unknown }, statuses: Record<string, string>) => string;
    renderWorkflowsBlock: () => string;
    workflowCardStatusMap: (wf: SquadWorkflow) => Record<string, string>;
  };
  return tab;
}

describe("workflow live projection and gate state sync", () => {
  it("hides retired partial Run 1 cards without revision labels and keeps Approve & continue disabled", async () => {
    const { manifest, workflow } = makeManifest();
    const goKey = workflowStepKey(manifest.id, workflow.id, "go");
    const cards = [
      {
        id: "c-source",
        status: "done",
        updatedAt: 100,
        labels: [workflowStepLabel(workflow.id, "source")],
        metadata: { automation: { idempotencyKey: workflowCardKey(manifest.id, workflow.id, 1, "source") } },
      },
      {
        id: "c-answers",
        status: "done",
        updatedAt: 200,
        labels: [workflowStepLabel(workflow.id, "answers")],
        metadata: { automation: { idempotencyKey: workflowCardKey(manifest.id, workflow.id, 1, "answers") } },
      },
    ];

    const live = await buildLiveData(manifest, {}, { run: workboardCli(cards) });
    if (!live.cards.ok) throw new Error(live.cards.reason);

    expect(live.cards.data.workflowRuns).toEqual({});
    expect(live.cards.data.workflowStatuses).toEqual({});
    expect(live.cards.data.workflowCardIds).toEqual({});
    expect(live.cards.data.workflowGates?.[goKey]).toEqual({ state: "waiting", waitingOn: ["answers"] });

    const tab = loadWorkflowTab(manifest, workflow, live);
    const html = tab.renderWorkflowApprovalGates(workflow, { busy: false }, tab.workflowCardStatusMap(workflow));
    const { document } = parseHTML(html);
    const btn = document.querySelector<HTMLButtonElement>("[data-workflow-approve]");

    expect(html).not.toContain("Run 1");
    expect(html).not.toContain("· done");
    expect(btn).not.toBeNull();
    expect(btn?.disabled).toBe(true);
    expect(html).toContain("Start workflow first.");
  });

  it("hides retired partial Run 1 cards carrying an outdated workflow revision label", async () => {
    const { manifest, workflow } = makeManifest();
    const oldWf = { ...workflow, name: "Older Apply Batch" };
    const goKey = workflowStepKey(manifest.id, workflow.id, "go");
    const cards = [
      {
        id: "c-source",
        status: "done",
        updatedAt: 100,
        labels: workflowCardLabels(oldWf, "source", false),
        metadata: { automation: { idempotencyKey: workflowCardKey(manifest.id, workflow.id, 1, "source") } },
      },
      {
        id: "c-answers",
        status: "done",
        updatedAt: 200,
        labels: workflowCardLabels(oldWf, "answers", false),
        metadata: { automation: { idempotencyKey: workflowCardKey(manifest.id, workflow.id, 1, "answers") } },
      },
    ];

    const live = await buildLiveData(manifest, {}, { run: workboardCli(cards) });
    if (!live.cards.ok) throw new Error(live.cards.reason);

    expect(live.cards.data.workflowRuns).toEqual({});
    expect(live.cards.data.workflowStatuses).toEqual({});
    expect(live.cards.data.workflowGates?.[goKey]).toEqual({ state: "waiting", waitingOn: ["answers"] });

    const tab = loadWorkflowTab(manifest, workflow, live);
    const html = tab.renderWorkflowApprovalGates(workflow, { busy: false }, tab.workflowCardStatusMap(workflow));
    const { document } = parseHTML(html);
    expect(document.querySelector<HTMLButtonElement>("[data-workflow-approve]")?.disabled).toBe(true);
    expect(html).toContain("Start workflow first.");
  });

  it("surfaces a stale-revision warning and disables approval for an open run whose revision no longer matches", async () => {
    const { manifest, workflow } = makeManifest();
    const oldWf = { ...workflow, name: "Old revision" };
    const goKey = workflowStepKey(manifest.id, workflow.id, "go");
    const cards = [
      {
        id: "c-source",
        status: "done",
        updatedAt: 100,
        labels: workflowCardLabels(oldWf, "source", false),
        metadata: { automation: { idempotencyKey: workflowCardKey(manifest.id, workflow.id, 1, "source") } },
      },
      {
        id: "c-answers",
        status: "done",
        updatedAt: 200,
        labels: workflowCardLabels(oldWf, "answers", false),
        metadata: { automation: { idempotencyKey: workflowCardKey(manifest.id, workflow.id, 1, "answers") } },
      },
      {
        id: "c-go",
        status: "blocked",
        updatedAt: 300,
        labels: workflowCardLabels(oldWf, "go", true),
        metadata: { automation: { idempotencyKey: workflowCardKey(manifest.id, workflow.id, 1, "go") } },
      },
    ];

    const live = await buildLiveData(manifest, {}, { run: workboardCli(cards) });
    if (!live.cards.ok) throw new Error(live.cards.reason);

    expect(live.cards.data.workflowRuns).toEqual({ [workflow.id]: 1 });
    const runError = live.cards.data.workflowRunErrors?.[workflow.id];
    expect(runError).toContain("no longer matches this workflow");
    expect(live.cards.data.workflowGates?.[goKey]).toEqual({ state: "stale", error: runError });

    const tab = loadWorkflowTab(manifest, workflow, live);
    const cardHtml = tab.renderWorkflowsBlock();
    const { document } = parseHTML(cardHtml);
    const btn = document.querySelector<HTMLButtonElement>("[data-workflow-approve]");
    expect(cardHtml).toContain("no longer matches this workflow");
    expect(btn?.disabled).toBe(true);
    expect(document.querySelector(".wf-gate-hint")?.textContent).toBe(runError);
  });

  it("enables Approve & continue with exact binding attributes when ready and approves cleanly end-to-end", async ({ onTestFinished }) => {
    const { manifest, workflow } = makeManifest();
    const rev = workflowRevision(workflow);
    const goKey = workflowStepKey(manifest.id, workflow.id, "go");
    const cards = [
      {
        id: "c-source",
        status: "done",
        updatedAt: 100,
        labels: workflowCardLabels(workflow, "source", false),
        metadata: { automation: { idempotencyKey: workflowCardKey(manifest.id, workflow.id, 1, "source") } },
      },
      {
        id: "c-answers",
        status: "done",
        updatedAt: 200,
        labels: workflowCardLabels(workflow, "answers", false),
        metadata: { automation: { idempotencyKey: workflowCardKey(manifest.id, workflow.id, 1, "answers") } },
      },
      {
        id: "c-go",
        status: "blocked",
        updatedAt: 300,
        labels: workflowCardLabels(workflow, "go", true),
        metadata: { automation: { idempotencyKey: workflowCardKey(manifest.id, workflow.id, 1, "go") } },
      },
      {
        id: "c-fill",
        status: "todo",
        updatedAt: 310,
        labels: workflowCardLabels(workflow, "fill", false),
        metadata: { automation: { idempotencyKey: workflowCardKey(manifest.id, workflow.id, 1, "fill") } },
      },
    ];

    const live = await buildLiveData(manifest, {}, { run: workboardCli(cards) });
    if (!live.cards.ok) throw new Error(live.cards.reason);

    expect(live.cards.data.workflowGates?.[goKey]).toEqual({
      state: "needs-approval",
      run: 1,
      revision: rev,
      cardId: "c-go",
      updatedAt: 300,
    });

    const tab = loadWorkflowTab(manifest, workflow, live);
    const html = tab.renderWorkflowApprovalGates(workflow, { busy: false }, tab.workflowCardStatusMap(workflow));
    const { document } = parseHTML(html);
    const btn = document.querySelector<HTMLButtonElement>("[data-workflow-approve]");
    expect(btn?.disabled).toBe(false);
    expect(btn?.getAttribute("data-wf-run")).toBe("1");
    expect(btn?.getAttribute("data-wf-revision")).toBe(rev);
    expect(btn?.getAttribute("data-wf-card")).toBe("c-go");
    expect(btn?.getAttribute("data-wf-updated")).toBe("300");

    const ledger = openLedger(":memory:");
    onTestFinished(() => ledger.close());
    const startCard = async () => ({ ok: true as const });
    const { deps } = harness({ run: workboardCli(cards), ledger, startCard }, manifest);
    const res = await runPanelAction(deps, "workflow-approve", {
      workflowId: btn!.getAttribute("data-wf-id"),
      stepId: btn!.getAttribute("data-wf-step"),
      run: Number(btn!.getAttribute("data-wf-run")),
      revision: btn!.getAttribute("data-wf-revision"),
      cardId: btn!.getAttribute("data-wf-card"),
      updatedAt: Number(btn!.getAttribute("data-wf-updated")),
    });
    expect(res).toMatchObject({ ok: true, started: ["go"] });
  });

  it("keeps Workboard Approve & continue disabled when only Direct mirror cards exist", async () => {
    const { manifest, workflow } = makeManifest();
    const goKey = workflowStepKey(manifest.id, workflow.id, "go");
    const cards = [
      {
        id: "d-source",
        status: "done",
        updatedAt: 100,
        labels: [...workflowCardLabels(workflow, "source", false), DIRECT_WORKFLOW_CARD_LABEL],
        metadata: { automation: { idempotencyKey: workflowCardKey(manifest.id, workflow.id, 1, "source", "direct") } },
      },
      {
        id: "d-answers",
        status: "done",
        updatedAt: 200,
        labels: [...workflowCardLabels(workflow, "answers", false), DIRECT_WORKFLOW_CARD_LABEL],
        metadata: { automation: { idempotencyKey: workflowCardKey(manifest.id, workflow.id, 1, "answers", "direct") } },
      },
    ];

    const live = await buildLiveData(manifest, {}, { run: workboardCli(cards) });
    if (!live.cards.ok) throw new Error(live.cards.reason);

    expect(live.cards.data.workflowGates?.[goKey]).toEqual({ state: "waiting", waitingOn: ["answers"] });
    const tab = loadWorkflowTab(manifest, workflow, live);
    const html = tab.renderWorkflowApprovalGates(workflow, { busy: false }, tab.workflowCardStatusMap(workflow));
    const { document } = parseHTML(html);
    expect(document.querySelector<HTMLButtonElement>("[data-workflow-approve]")?.disabled).toBe(true);
  });

  it("projects a complete current-revision run as done with no active approval button", async () => {
    const { manifest, workflow } = makeManifest();
    const cards = workflow.steps.map((step, i) => ({
      id: `c-${step.id}`,
      status: "done",
      updatedAt: 100 + i,
      labels: workflowCardLabels(workflow, step.id, false),
      metadata: { automation: { idempotencyKey: workflowCardKey(manifest.id, workflow.id, 1, step.id) } },
    }));

    const live = await buildLiveData(manifest, {}, { run: workboardCli(cards) });
    if (!live.cards.ok) throw new Error(live.cards.reason);

    expect(live.cards.data.workflowRuns).toEqual({ [workflow.id]: 1 });
    expect(live.cards.data.workflowStatuses).toEqual({
      [workflowStepKey(manifest.id, workflow.id, "source")]: "done",
      [workflowStepKey(manifest.id, workflow.id, "answers")]: "done",
      [workflowStepKey(manifest.id, workflow.id, "go")]: "done",
      [workflowStepKey(manifest.id, workflow.id, "fill")]: "done",
    });

    const tab = loadWorkflowTab(manifest, workflow, live);
    const html = tab.renderWorkflowApprovalGates(workflow, { busy: false }, tab.workflowCardStatusMap(workflow));
    expect(html).not.toContain("data-workflow-approve");
    expect(html).toContain("done");
    expect(tab.renderWorkflowsBlock()).toContain("✓ all done");
  });

  it("returns out-of-date error instead of waits-on when approving a retired Run 1", async ({ onTestFinished }) => {
    const { manifest, workflow } = makeManifest();
    const oldWf = { ...workflow, name: "Older workflow" };
    const cards = [
      {
        id: "c-source",
        status: "done",
        updatedAt: 100,
        labels: workflowCardLabels(oldWf, "source", false),
        metadata: { automation: { idempotencyKey: workflowCardKey(manifest.id, workflow.id, 1, "source") } },
      },
      {
        id: "c-answers",
        status: "done",
        updatedAt: 200,
        labels: workflowCardLabels(oldWf, "answers", false),
        metadata: { automation: { idempotencyKey: workflowCardKey(manifest.id, workflow.id, 1, "answers") } },
      },
    ];
    const ledger = openLedger(":memory:");
    onTestFinished(() => ledger.close());
    const { deps } = harness({ run: workboardCli(cards), ledger }, manifest);
    const res = await runPanelAction(deps, "workflow-approve", {
      workflowId: workflow.id,
      stepId: "go",
      run: 1,
      revision: workflowRevision(workflow),
      cardId: null,
    });
    expect(res).toEqual({
      ok: false,
      errors: ["This approval is out of date. Refresh the workflow to see the current step."],
    });
    // Also verify the approval label guard was not accidentally loosened
    expect(WORKFLOW_APPROVAL_LABEL).toBe("clawsquads:awaiting-approval");
  });
});
