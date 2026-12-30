import fs, { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseHTML } from "linkedom";
import { describe, expect, it, vi } from "vitest";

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
import { directRunsDir, saveRunState } from "../../src/workflow/direct/direct-state.js";
import { boardList, harness, ok } from "../helpers/panel-actions-harness.js";
import { loadTab } from "../helpers/tab-script.js";

function makeManifest(): { manifest: SquadManifest; workflow: SquadWorkflow } {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "alpha-squad",
    sharedDir: "/srv/alpha-squad/shared",
    privateRoot: "/srv/alpha-squad/private",
    coordinator: { id: "lead", role: "coordinator" },
    specialists: [],
    workflows: [
      {
        id: "batch-apply",
        name: "Apply batch",
        steps: [
          { id: "source", title: "Pick roles and record QC", runner: "lead" },
          { id: "answers", title: "Match every form question to a stored answer", runner: "lead", needs: ["source"] },
          {
            id: "go",
            title: "Send operator one table and collect his go and any missing answers",
            runner: "lead",
            needs: ["answers"],
            approval: { prompt: "Submit these roles? Send any missing answers with your go." },
          },
          { id: "fill", title: "Fill the approved forms", runner: "lead", needs: ["go"] },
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

function firstStepApproval(workflow: SquadWorkflow) {
  workflow.steps[0]!.approval = { prompt: "Proceed with sourcing?" };
}

function stepCard(manifest: SquadManifest, workflow: SquadWorkflow, run: number, stepId: string, status: string, options: {
  held?: boolean; archived?: boolean; direct?: boolean;
} = {}) {
  const labels = workflowCardLabels(workflow, stepId, options.held ?? false);
  if (options.direct) labels.push(DIRECT_WORKFLOW_CARD_LABEL);
  return {
    id: `c-${run}-${stepId}`,
    title: stepId,
    agentId: "lead",
    status,
    updatedAt: 100,
    labels,
    metadata: {
      automation: { idempotencyKey: workflowCardKey(manifest.id, workflow.id, run, stepId, options.direct ? "direct" : undefined) },
      ...(options.archived ? { archivedAt: 200 } : {}),
    },
  };
}

function loadWorkflowTab(manifest: SquadManifest, workflow: SquadWorkflow, live: unknown) {
  const revision = workflowRevision(workflow);
  const tab = loadTab({
    SNAPSHOT: {
      nonce: "n1",
      configured: true,
      squad: { id: manifest.id, name: "Alpha Squad" },
      manifest,
      members: [{ id: "lead", tier: "coordinator", identity: { name: "Lead" } }],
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
  it("disables a cardless approval when the live revision differs from the prompt on screen", async () => {
    const { manifest, workflow } = makeManifest();
    firstStepApproval(workflow);
    const saved = structuredClone(manifest);
    const savedWorkflow = saved.workflows![0]!;
    savedWorkflow.steps[0]!.approval = { prompt: "Proceed and publish the results?" };
    const live = await buildLiveData(saved, {}, { run: workboardCli([]) });
    const tab = loadWorkflowTab(manifest, workflow, live);
    const { document } = parseHTML(tab.renderWorkflowsBlock());
    const gate = document.querySelector('[data-wf-gate="source"]');
    const button = gate?.querySelector<HTMLButtonElement>("[data-workflow-approve]");

    expect(gate?.textContent).toContain("Proceed with sourcing?");
    expect(button?.disabled).toBe(true);
    expect(button?.getAttribute("data-wf-revision")).toBe(workflowRevision(workflow));
  });

  it("uses the next cardless gate after the tab's held run is archived", async () => {
    const { manifest, workflow } = makeManifest();
    firstStepApproval(workflow);
    const cards = [
      stepCard(manifest, workflow, 1, "source", "blocked", { held: true, archived: true }),
      stepCard(manifest, workflow, 1, "answers", "todo", { archived: true }),
    ];
    const live = await buildLiveData(manifest, {}, { run: workboardCli(cards) });
    const tab = loadWorkflowTab(manifest, workflow, live);
    const result = tab.workflowStartResult(workflow.id, {
      run: 1,
      pendingApprovals: [{ stepId: "source", prompt: workflow.steps[0]!.approval!.prompt }],
    });
    const entry = { busy: false, result };
    tab.state.workflowStart[workflow.id] = entry;

    const { document } = parseHTML(tab.renderWorkflowsBlock());
    const gate = document.querySelector('[data-wf-gate="source"]');
    const button = gate?.querySelector<HTMLButtonElement>("[data-workflow-approve]");
    expect(gate?.textContent).toContain("Run 2");
    expect(button?.disabled).toBe(false);
    expect(button?.getAttribute("data-wf-run")).toBe("2");
    expect(button?.hasAttribute("data-wf-card")).toBe(false);

    tab.reconcileWorkflowResults(live);
    expect(entry.result.pendingApprovals).toEqual([]);
  });

  it("reads each Direct directory once for all workflows and preserves IDs containing -r", async ({ onTestFinished }) => {
    const { manifest, workflow } = makeManifest();
    firstStepApproval(workflow);
    const other = { ...workflow, id: workflow.id + "-r2" };
    manifest.workflows = [workflow, other];
    manifest.id = "history-squad";
    const dir = directRunsDir(manifest.id);
    const history = path.join(dir, "history");
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    for (const [wf, run] of [[workflow, 10], [workflow, 2], [other, 3]] as const) {
      await saveRunState({
        squadId: manifest.id, workflowId: wf.id, run, runId: wf.id + "-r" + run, revision: workflowRevision(wf),
        status: "ok", ownerPid: process.pid, ownerStartedAt: 1, approvedSteps: [], steps: {}, createdAt: 1, updatedAt: 1,
      });
    }
    const moving = workflow.id + "-r10.json";
    await fs.rename(path.join(history, moving), path.join(dir, moving));
    const reads = vi.spyOn(fs, "readdir");
    try {
      const live = await buildLiveData(manifest, {}, { run: workboardCli([]) });
      if (!live.cards.ok) throw new Error(live.cards.reason);
      expect(live.cards.data.workflowGates?.[workflowStepKey(manifest.id, workflow.id, "source")]).toMatchObject({ run: 11 });
      expect(live.cards.data.workflowGates?.[workflowStepKey(manifest.id, other.id, "source")]).toMatchObject({ run: 4 });
      expect(reads.mock.calls.map(([target]) => target).filter(target => target === dir || target === history)).toEqual([dir, history]);
    } finally {
      reads.mockRestore();
    }
  });

  it("serves board cards and its review queue when Direct history cannot be read", async ({ onTestFinished }) => {
    const { manifest, workflow } = makeManifest();
    firstStepApproval(workflow);
    const dir = directRunsDir(manifest.id);
    await mkdir(dir, { recursive: true });
    const history = path.join(dir, "history");
    await writeFile(history, "", { flag: "wx" });
    onTestFinished(() => rm(history));

    const card = stepCard(manifest, workflow, 1, "source", "blocked", { held: true });
    const live = await buildLiveData(manifest, {}, { run: workboardCli([card]) });
    if (!live.cards.ok) throw new Error(live.cards.reason);
    expect(live.cards.data.list).toMatchObject([{ id: card.id, awaitingApproval: true }]);
    expect(live.cards.data.byMember.lead?.counts).toEqual({ blocked: 1 });
    expect(live.cards.data.pendingApprovals).toMatchObject([{ cardId: card.id }]);

    const tab = loadWorkflowTab(manifest, workflow, live);
    const { document } = parseHTML(tab.renderWorkflowsBlock());
    expect(document.querySelector<HTMLButtonElement>("[data-workflow-approve]")?.disabled).toBe(true);
  });

  it("shows newer Direct cards until the open Workboard run needs approval", async () => {
    const { manifest, workflow } = makeManifest();
    const cards = [
      stepCard(manifest, workflow, 1, "source", "done"),
      stepCard(manifest, workflow, 1, "answers", "running"),
      stepCard(manifest, workflow, 2, "source", "running", { direct: true }),
    ];
    const live = await buildLiveData(manifest, {}, { run: workboardCli(cards) });
    if (!live.cards.ok) throw new Error(live.cards.reason);
    const goKey = workflowStepKey(manifest.id, workflow.id, "go");
    expect(live.cards.data.workflowRuns).toEqual({ [workflow.id]: 2 });
    expect(live.cards.data.workflowGates?.[goKey]).toEqual({ state: "waiting", waitingOn: ["answers"] });
    const tab = loadWorkflowTab(manifest, workflow, live);
    expect(tab.workflowCardStatusMap(workflow)).toEqual({ source: "running" });
    expect(tab.renderWorkflowsBlock()).toContain('data-card="c-2-source"');

    cards[1]!.status = "done";
    cards.push(stepCard(manifest, workflow, 1, "go", "blocked", { held: true }));
    const ready = await buildLiveData(manifest, {}, { run: workboardCli(cards) });
    if (!ready.cards.ok) throw new Error(ready.cards.reason);
    expect(ready.cards.data.workflowRuns).toEqual({ [workflow.id]: 1 });
    expect(ready.cards.data.workflowGates?.[goKey]).toMatchObject({
      state: "needs-approval", run: 1, cardId: "c-1-go",
    });
  });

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
