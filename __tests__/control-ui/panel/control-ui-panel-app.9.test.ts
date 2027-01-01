import { describe, expect, it, vi } from "vitest";

import { tabFn } from "../../helpers/tab-script.js";
import { loadWorkflowHelpers, type WorkflowFixture } from "../../helpers/workflow-runtime.js";
import { workflowStep, workflowFixture, workflowSnapshot, baseWorkflowState, fakeWorkflowDrawerDocument } from "../../helpers/panel-app-runtime.js";

// DESIGN A WORKFLOW (/add=workflow) + WORKFLOWS (BOARD view): "ask the specialist to design a workflow"
// end to end — the goal box posts workflow-propose, the reply is an editable proposal (runner is
// always a <select> of real ids, needs always a checkbox list of earlier steps only) that Approve
// posts through the existing manifest route, and the BOARD view's Workflows block renders a saved
// workflow's own SVG graph, steps, doctor findings, and a Start workflow button that renders
// created/reused/guidance honestly.

describe("renderWorkflowStepRow / renderWorkflowProposalReview — runner is a select of real ids, needs is a checkbox list of earlier steps only", () => {
  it("offers exactly the squad's member and ephemeral ids as runner options, none other", () => {
    const { renderWorkflowStepRow } = loadWorkflowHelpers(workflowSnapshot(), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const steps = [workflowStep("plan", "Plan it", "atlas")];
    const html = renderWorkflowStepRow(steps[0], 0, steps);
    expect(html).toContain('<select data-f="wfRunner0">');
    expect(html).toContain('<option value="atlas" selected>Atlas</option>');
    expect(html).toContain('<option value="vale">Vale</option>');
    expect(html).toContain('<option value="rue">Rue</option>');
    // never a free-text box for the runner.
    expect(html).not.toMatch(/data-f="wfRunnerText/);
  });

  it("preserves unknown runners and distinguishes private notes from profile execution", () => {
    const snapshot = workflowSnapshot();
    snapshot.ephemerals = [{ id: "notes", memory: "private", owner: "atlas" }];
    const { renderWorkflowStepRow } = loadWorkflowHelpers(snapshot, baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const steps = [workflowStep("plan", "Plan it", "ghost-writer")];
    const html = renderWorkflowStepRow(steps[0], 0, steps);
    expect(html).toContain('<option value="ghost-writer" selected>ghost-writer (unknown)</option>');
    const contextStep = workflowStep("check", "Check the brief", "atlas", { ephemeral: "notes", ephemeralMode: "context" });
    const context = renderWorkflowStepRow(contextStep, 0, [contextStep]);
    expect(context).toContain('<option value="context:notes" selected>notes · Notes only</option>');
    expect(context).toContain('<option value="notes">notes · Execute</option>');
  });

  it("offers a needs checkbox for every earlier step and none for the step itself or a later one", () => {
    const { renderWorkflowStepRow } = loadWorkflowHelpers(workflowSnapshot(), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const steps = [
      workflowStep("plan", "Plan it", "atlas"),
      workflowStep("build", "Build it", "vale", { needs: ["plan"] }),
      workflowStep("ship", "Ship it", "atlas"),
    ];
    const html = renderWorkflowStepRow(steps[2], 2, steps);
    expect(html).toContain('data-f="wfNeeds2" value="plan"');
    expect(html).toContain('data-f="wfNeeds2" value="build"');
    expect(html).not.toMatch(/data-f="wfNeeds2" value="ship"/);
    // the already-checked need (none here) vs an unchecked one: build carries no needs entry yet.
    expect(html).toMatch(/value="plan"[^>]*>/);
  });

  it("checks exactly the needs the step already carries", () => {
    const { renderWorkflowStepRow } = loadWorkflowHelpers(workflowSnapshot(), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const steps = [workflowStep("plan", "Plan it", "atlas"), workflowStep("build", "Build it", "vale", { needs: ["plan"] })];
    const html = renderWorkflowStepRow(steps[1], 1, steps);
    expect(html).toMatch(/data-f="wfNeeds1" value="plan" checked/);
  });

  it("preserves dependencies from a later row when editing an existing workflow", () => {
    const { renderWorkflowStepRow } = loadWorkflowHelpers(workflowSnapshot(), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const steps = [
      workflowStep("plan", "Plan it", "atlas"),
      workflowStep("ship", "Ship it", "atlas", { needs: ["plan", "build"] }),
      workflowStep("build", "Build it", "vale"),
    ];
    const html = renderWorkflowStepRow(steps[1], 1, steps);
    expect(html).toContain('data-f="wfNeeds1" value="plan" checked');
    expect(html).toContain('data-f="wfNeeds1" value="build" checked');
  });

  it("the first step shows no needs checkboxes at all — nothing earlier to depend on", () => {
    const { renderWorkflowStepRow } = loadWorkflowHelpers(workflowSnapshot(), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const steps = [workflowStep("plan", "Plan it", "atlas")];
    const html = renderWorkflowStepRow(steps[0], 0, steps);
    expect(html).not.toContain("wfNeeds0");
    expect(html).toContain("nothing earlier to depend on");
  });

  it("renderWorkflowProposalReview renders one row per step, the goal as read-only text, and Approve/Discard", () => {
    const state = baseWorkflowState({ workflowProposal: workflowFixture() });
    const { renderWorkflowProposalReview } = loadWorkflowHelpers(workflowSnapshot(), state, vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const html = renderWorkflowProposalReview();
    expect(html).toContain('data-f="wfTitle0"');
    expect(html).toContain('data-f="wfTitle1"');
    expect(html).toContain("Ship the billing feature");
    expect(html).toContain('data-workflow-approve="1"');
    expect(html).toContain('data-workflow-discard="1"');
    expect(html).toContain('class="wf-review-meta"');
    expect(html).toContain('class="wf-drawer-actions"');
  });

  it("renders check and notes as textareas and inputs/outputs as structured chips without duplicating Verify or why-model", () => {
    const { renderWorkflowStepRow } = loadWorkflowHelpers(workflowSnapshot(), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const step = workflowStep("run", "Run pipeline", "atlas", {
      inputs: ["workflows/pipeline/runner.md"],
      outputs: ["output/pipeline/submitted.md"],
      check: "Every queued role is confirmed.",
      notes: "Runs only when submitted.",
      ephemeral: "scout",
    });
    const html = renderWorkflowStepRow(step, 0, [step]);
    expect(html).toContain('<textarea data-f="wfCheck0" rows="2"');
    expect(html).toContain('<textarea data-f="wfNotes0" rows="3"');
    expect(html).toContain('<dl class="wf-step-io">');
    expect(html).toContain('<code class="cfile">workflows/pipeline/runner.md</code>');
    expect(html).toContain('<code class="cfile">output/pipeline/submitted.md</code>');
    expect(html).not.toContain("why-model");
    expect(html).not.toContain("<dt>Verify</dt>");
    expect(html).not.toContain("<dt>Profile</dt>");
  });
});

describe("renderWorkflowDesign", () => {
  it("shows the goal box and Ask button when there is no proposal yet", () => {
    const { renderWorkflowDesign } = loadWorkflowHelpers(workflowSnapshot(), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const html = renderWorkflowDesign();
    expect(html).toContain("Design a workflow");
    expect(html).toContain('data-f="goal"');
    expect(html).toContain('data-workflow-ask="1"');
  });

  it("disables the goal field and the Ask button, and names who is working, while a propose is in flight", () => {
    const state = baseWorkflowState({ workflowAskBusy: true });
    const { renderWorkflowDesign } = loadWorkflowHelpers(workflowSnapshot(), state, vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const html = renderWorkflowDesign();
    expect(html).toMatch(/<textarea data-f="goal" rows="4" disabled>/);
    expect(html).toMatch(/data-workflow-ask="1" disabled/);
    expect(html).toContain('data-prog="workflow-ask" role="progressbar"');
    expect(html).toContain("Asking atlas");
    expect(html).toContain('<code data-session-key="1">agent:atlas:clawsquads:squad-x:design</code>');
  });

  it("shows the proposal review instead of the goal box once a proposal exists", () => {
    const state = baseWorkflowState({ workflowProposal: workflowFixture() });
    const { renderWorkflowDesign } = loadWorkflowHelpers(workflowSnapshot(), state, vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const html = renderWorkflowDesign();
    expect(html).not.toContain('data-f="goal"');
    expect(html).toContain('data-workflow-approve="1"');
  });
});

describe("askWorkflowPropose", () => {
  it("keeps an editor opened while the proposal was in flight", async () => {
    const state = baseWorkflowState();
    const post = vi.fn(async () => ({ ok: true, proposal: workflowFixture(), sessionKey: "old" }));
    const api = loadWorkflowHelpers(workflowSnapshot(), state, post, vi.fn(), vi.fn(), vi.fn(), fakeWorkflowDrawerDocument({ goal: "Prepare a release" }));
    const pending = api.askWorkflowPropose();
    const opened = workflowFixture({ id: "opened" });
    Object.assign(state, { workflowProposal: opened, workflowEditing: true, workflowSessionKey: "new" });
    await pending;
    expect(state.workflowProposal).toBe(opened);
    expect(state.workflowSessionKey).toBe("new");
    expect(state.workflowAskBusy).toBe(false);
  });

  it("allocates a distinct bounded ID for a separate new design and rechecks on save", async () => {
    const id = "a".repeat(48);
    const existing = workflowFixture({ id, name: "Existing" });
    const snapshot = workflowSnapshot([existing]);
    const state = baseWorkflowState();
    const post = vi.fn().mockResolvedValueOnce({ ok: true, proposal: workflowFixture({ id }) }).mockResolvedValueOnce({ ok: true });
    const api = loadWorkflowHelpers(snapshot, state, post, vi.fn(), vi.fn(), vi.fn(), fakeWorkflowDrawerDocument({ goal: "Another workflow", wfTarget: "__new__" }));
    await api.askWorkflowPropose();
    const allocated = "a".repeat(46) + "-2";
    expect(state.workflowProposal).toMatchObject({ id: allocated });
    const additional = workflowFixture({ id: allocated, name: "Saved by another tab" });
    (snapshot.manifest as { workflows: WorkflowFixture[] }).workflows.push(additional);
    await api.approveWorkflowProposal();
    expect(post.mock.calls[1]![1].manifest.workflows).toEqual([existing, additional, workflowFixture({ id: "a".repeat(46) + "-3" })]);
  });

  it("posts workflow-propose with the typed goal, is busy until it resolves, then stores the proposal", async () => {
    let resolvePost!: (value: unknown) => void;
    const postPromise = new Promise((resolve) => {
      resolvePost = resolve;
    });
    const post = vi.fn(() => postPromise);
    const render = vi.fn();
    const state = baseWorkflowState();
    const doc = fakeWorkflowDrawerDocument({ goal: "Ship the billing feature" });
    const { askWorkflowPropose } = loadWorkflowHelpers(workflowSnapshot(), state, post, render, vi.fn(), vi.fn(), doc);

    const call = askWorkflowPropose();
    expect(state.workflowAskBusy).toBe(true);
    expect(post).toHaveBeenCalledWith("/plugins/clawsquads/panel/action", {
      nonce: "n1",
      action: "workflow-propose",
      args: { goal: "Ship the billing feature" },
    });

    const proposal = workflowFixture();
    resolvePost({ ok: true, proposal });
    await call;

    expect(state.workflowAskBusy).toBe(false);
    expect(state.workflowProposal).toEqual(proposal);
  });

  it("does nothing when the goal box is empty", async () => {
    const post = vi.fn();
    const { askWorkflowPropose } = loadWorkflowHelpers(workflowSnapshot(), baseWorkflowState(), post, vi.fn(), vi.fn(), vi.fn(), fakeWorkflowDrawerDocument({ goal: "  " }));
    await askWorkflowPropose();
    expect(post).not.toHaveBeenCalled();
  });

  it("does nothing while already busy — a double-click can't double-post", async () => {
    const post = vi.fn();
    const state = baseWorkflowState({ workflowAskBusy: true });
    const { askWorkflowPropose } = loadWorkflowHelpers(workflowSnapshot(), state, post, vi.fn(), vi.fn(), vi.fn(), fakeWorkflowDrawerDocument({ goal: "Ship it" }));
    await askWorkflowPropose();
    expect(post).not.toHaveBeenCalled();
  });

  it("keeps the reported session available after interruption without posting another request", async () => {
    const post = vi.fn(() => Promise.resolve({ ok: false, errors: ["Check the session before retrying."], sessionKey: "agent:atlas:design-turn" }));
    const state = baseWorkflowState();
    const { askWorkflowPropose, renderWorkflowDesign } = loadWorkflowHelpers(workflowSnapshot(), state, post, vi.fn(), vi.fn(), vi.fn(), fakeWorkflowDrawerDocument({ goal: "Ship it" }));
    await askWorkflowPropose();
    expect(renderWorkflowDesign()).toContain('<code data-session-key="1">agent:atlas:design-turn</code>');
    expect(state.workflowAskBusy).toBe(false);
    expect(state.workflowProposal).toBeNull();
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("/plugins/clawsquads/panel/action", expect.objectContaining({ action: "workflow-propose" }));
  });
});

describe("workflowProposalFromForm", () => {
  it("overlays live form values over the base proposal's steps, splitting the needs checkbox group back into an array", () => {
    const state = baseWorkflowState({ workflowProposal: workflowFixture() });
    const details = {
      approval: { prompt: "Approve the API change?" },
      ephemeral: "reviewer", ephemeralMode: "context", inputs: ["/squad/plan.md"], outputs: ["/squad/api.json"], check: "Validate the schema",
    };
    Object.assign(state.workflowProposal!.steps[1], details);
    const doc = fakeWorkflowDrawerDocument({
      fieldInputs: [
        { dataset: { f: "wfTitle0" }, value: "Plan the schema, revised" },
        { dataset: { f: "wfRunner0" }, value: "vale" },
        { dataset: { f: "wfTitle1" }, value: "Build the API" },
        { dataset: { f: "wfRunner1" }, value: "atlas" },
        { dataset: { f: "wfNeeds1" }, type: "checkbox", checked: true, value: "plan" },
        { dataset: { f: "wfPriority1" }, value: "high" },
      ],
    });
    const { workflowProposalFromForm } = loadWorkflowHelpers(workflowSnapshot(), state, vi.fn(), vi.fn(), vi.fn(), vi.fn(), doc);
    const result = workflowProposalFromForm();
    expect(result?.steps[0]).toEqual({ id: "plan", title: "Plan the schema, revised", runner: "vale" });
    expect(result?.steps[1]).toEqual({
      id: "build", title: "Build the API", runner: "atlas", needs: ["plan"], priority: "high",
      ...details,
    });
    expect(result?.id).toBe("dev-team");
    expect(result?.goal).toBe("Ship the billing feature");
  });

  it("drops needs entirely once every checkbox is unchecked", () => {
    const state = baseWorkflowState({ workflowProposal: workflowFixture() });
    const doc = fakeWorkflowDrawerDocument({
      fieldInputs: [{ dataset: { f: "wfNeeds1" }, type: "checkbox", checked: false, value: "plan" }],
    });
    const { workflowProposalFromForm } = loadWorkflowHelpers(workflowSnapshot(), state, vi.fn(), vi.fn(), vi.fn(), vi.fn(), doc);
    expect(workflowProposalFromForm()?.steps[1].needs).toBeUndefined();
  });

  it("overlays editable ephemeral, approval gate, and check fields and clears them when emptied", () => {
    const state = baseWorkflowState({ workflowProposal: workflowFixture() });
    state.workflowProposal!.steps[1].approval = { prompt: "Old?" };
    state.workflowProposal!.steps[1].ephemeral = "reviewer";
    state.workflowProposal!.steps[1].ephemeralMode = "context";
    state.workflowProposal!.steps[1].check = "old check";
    const selectedProfile = { dataset: { f: "wfEphemeral0" }, value: "reviewer" };
    const doc = fakeWorkflowDrawerDocument({
      fieldInputs: [
        selectedProfile,
        { dataset: { f: "wfApproval0" }, value: "Approve step 0?" },
        { dataset: { f: "wfCheck0" }, value: "lint passes" },
        { dataset: { f: "wfEphemeral1" }, value: "" },
        { dataset: { f: "wfApproval1" }, value: "   " },
        { dataset: { f: "wfCheck1" }, value: "" },
      ],
    });
    const { workflowProposalFromForm } = loadWorkflowHelpers(workflowSnapshot(), state, vi.fn(), vi.fn(), vi.fn(), vi.fn(), doc);
    const result = workflowProposalFromForm();
    expect(result?.steps[0]).toMatchObject({ ephemeral: "reviewer", approval: { prompt: "Approve step 0?" }, check: "lint passes" });
    expect(result?.steps[1].ephemeral).toBeUndefined();
    expect(result?.steps[1].ephemeralMode).toBeUndefined();
    expect(result?.steps[1].approval).toBeUndefined();
    expect(result?.steps[1].check).toBeUndefined();
    selectedProfile.value = "context:reviewer";
    expect(workflowProposalFromForm()?.steps[0]).toMatchObject({ ephemeral: "reviewer", ephemeralMode: "context" });
  });

  it("returns null when there is no proposal to build from", () => {
    const { workflowProposalFromForm } = loadWorkflowHelpers(workflowSnapshot(), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    expect(workflowProposalFromForm()).toBeNull();
  });

  it("renames step IDs, rewires downstream needs, dedupes/drops self-refs, and avoids collisions", () => {
    const proposal = workflowFixture({
      steps: [
        workflowStep("plan", "Plan", "atlas"),
        workflowStep("build", "Build", "vale", { needs: ["plan"] }),
        workflowStep("ship", "Ship", "atlas", { needs: ["plan", "build"] }),
      ],
    });
    const state = baseWorkflowState({ workflowProposal: proposal });
    const doc = fakeWorkflowDrawerDocument({
      fieldInputs: [
        { dataset: { f: "wfStepId0" }, value: "Draft Spec!" },
        { dataset: { f: "wfTitle0" }, value: "Draft spec" },
        { dataset: { f: "wfStepId1" }, value: "draft-spec" },
        { dataset: { f: "wfTitle1" }, value: "Build" },
        { dataset: { f: "wfNeeds1" }, value: "plan", type: "checkbox", checked: true },
        { dataset: { f: "wfNeeds1" }, value: "build", type: "checkbox", checked: true },
        { dataset: { f: "wfStepId2" }, value: "ship" },
        { dataset: { f: "wfTitle2" }, value: "Ship" },
        { dataset: { f: "wfNeeds2" }, value: "plan", type: "checkbox", checked: true },
        { dataset: { f: "wfNeeds2" }, value: "build", type: "checkbox", checked: true },
      ],
    });
    const { workflowProposalFromForm } = loadWorkflowHelpers(workflowSnapshot(), state, vi.fn(), vi.fn(), vi.fn(), vi.fn(), doc);
    const result = workflowProposalFromForm();
    expect(result?.steps.map((s) => s.id)).toEqual(["draft-spec", "build", "ship"]);
    expect(result?.steps[1].needs).toEqual(["draft-spec"]);
    expect(result?.steps[2].needs).toEqual(["draft-spec", "build"]);
  });

  it("adding a step keeps renamed dependencies without restoring obsolete checkbox values", () => {
    const state = baseWorkflowState({ workflowProposal: workflowFixture() });
    const snapshot = { ...workflowSnapshot(), squad: { id: "squad-x" } };
    const render = vi.fn();
    const doc = fakeWorkflowDrawerDocument({ fieldInputs: [
      { dataset: { f: "wfStepId0" }, value: "spec" },
      { dataset: { f: "wfNeeds1" }, value: "plan", type: "checkbox", checked: true },
    ] });
    const { workflowProposalFromForm } = loadWorkflowHelpers(snapshot, state, vi.fn(), render, vi.fn(), vi.fn(), doc);
    tabFn("state", "SNAPSHOT", "render", "workflowProposalFromForm", "addWorkflowDraftStep();")(state, snapshot, render, workflowProposalFromForm);
    const draft = state.workflowProposal as WorkflowFixture;
    expect(draft.steps).toHaveLength(3);
    expect(draft.steps[1].needs).toEqual(["spec"]);
    expect(render).toHaveBeenCalledWith(true);
  });

  it("moves draft steps up and down while preserving live edits and clearing drawer focus key", () => {
    const proposal = workflowFixture({
      steps: [workflowStep("plan", "Plan", "atlas"), workflowStep("build", "Build", "vale")],
    });
    const state = baseWorkflowState({ workflowProposal: proposal, _drawerKey: "wf" });
    const render = vi.fn();
    const doc = fakeWorkflowDrawerDocument({
      fieldInputs: [
        { dataset: { f: "wfStepId0" }, value: "plan" },
        { dataset: { f: "wfTitle0" }, value: "Updated plan" },
        { dataset: { f: "wfStepId1" }, value: "build" },
        { dataset: { f: "wfTitle1" }, value: "Build" },
      ],
    });
    const { moveWorkflowDraftStep } = loadWorkflowHelpers(workflowSnapshot(), state, vi.fn(), render, vi.fn(), vi.fn(), doc);
    moveWorkflowDraftStep(0, 1);
    const moved = state.workflowProposal as WorkflowFixture;
    expect(moved.steps.map((s) => s.id)).toEqual(["build", "plan"]);
    expect(moved.steps[1].title).toBe("Updated plan");
    expect(state._drawerKey).toBe("");
    expect(render).toHaveBeenCalledWith(true);
  });

  it("preserves existing IDs when an edit collides and normalizes long new IDs", () => {
    const proposal = workflowFixture({
      steps: [
        workflowStep("plan", "Plan", "atlas"),
        workflowStep("build", "Build", "vale", { needs: ["plan"] }),
        workflowStep("ship", "Ship", "atlas", { needs: ["build"] }),
      ],
    });
    const state = baseWorkflowState({ workflowProposal: proposal });
    const doc = fakeWorkflowDrawerDocument({
      fieldInputs: [
        { dataset: { f: "wfStepId0" }, value: "build" },
        { dataset: { f: "wfStepId2" }, value: "release".repeat(12) },
      ],
    });
    const { workflowProposalFromForm } = loadWorkflowHelpers(workflowSnapshot(), state, vi.fn(), vi.fn(), vi.fn(), vi.fn(), doc);
    const steps = workflowProposalFromForm()?.steps;
    expect(steps?.map((step) => step.id)).toEqual(["plan", "build", "release".repeat(12).slice(0, 48)]);
    expect(steps?.[1].needs).toEqual(["plan"]);
  });

  it("preserves a saved step ID once a workflow has a run", () => {
    const proposal = workflowFixture();
    const state = baseWorkflowState({
      workflowProposal: proposal,
      live: { cards: { ok: true, data: { workflowRuns: { [proposal.id]: 1 } } } },
    });
    const doc = fakeWorkflowDrawerDocument({ fieldInputs: [{ dataset: { f: "wfStepId0" }, value: "new-plan" }] });
    const { workflowProposalFromForm } = loadWorkflowHelpers(workflowSnapshot([proposal]), state, vi.fn(), vi.fn(), vi.fn(), vi.fn(), doc);
    expect(workflowProposalFromForm()?.steps[0].id).toBe(proposal.steps[0].id);
  });
});

describe("deleteWorkflow", () => {
  it("deletes manifest.workflows when removing the last workflow and clears selection", async () => {
    const post = vi.fn(() => Promise.resolve({ ok: true }));
    const render = vi.fn();
    const poll = vi.fn();
    const wf = workflowFixture({ id: "only-wf" });
    const state = baseWorkflowState({ wf: "only-wf" });
    const { deleteWorkflow } = loadWorkflowHelpers(workflowSnapshot([wf]), state, post, render, poll, vi.fn());
    await deleteWorkflow("only-wf");
    const sentManifest = (post.mock.calls[0] as unknown[])[1] as { manifest: Record<string, unknown> };
    expect("workflows" in sentManifest.manifest).toBe(false);
    expect(state.wfDeleteFor).toBe("");
    expect(state.wf).toBe("");
    expect(render).toHaveBeenCalled();
    expect(poll).toHaveBeenCalled();
  });

  it("keeps remaining workflows when deleting one of several", async () => {
    const post = vi.fn(() => Promise.resolve({ ok: true }));
    const wfA = workflowFixture({ id: "wf-a" });
    const wfB = workflowFixture({ id: "wf-b" });
    const state = baseWorkflowState({ wf: "wf-b" });
    const { deleteWorkflow } = loadWorkflowHelpers(workflowSnapshot([wfA, wfB]), state, post, vi.fn(), vi.fn(), vi.fn());
    await deleteWorkflow("wf-a");
    const sentManifest = (post.mock.calls[0] as unknown[])[1] as { manifest: { workflows: WorkflowFixture[] } };
    expect(sentManifest.manifest.workflows.map((w) => w.id)).toEqual(["wf-b"]);
    expect(state.wf).toBe("wf-b");
  });
});

describe("approveWorkflowProposal", () => {
  it("does not submit before an active refinement has finished", async () => {
    const post = vi.fn();
    const state = baseWorkflowState({ workflowProposal: workflowFixture(), workflowRefineBusy: {} });
    const api = loadWorkflowHelpers(workflowSnapshot(), state, post, vi.fn(), vi.fn(), vi.fn(), fakeWorkflowDrawerDocument());
    await api.approveWorkflowProposal();
    expect(post).not.toHaveBeenCalled();
    expect(api.renderWorkflowProposalReview()).toContain('data-workflow-approve="1" disabled');
  });

  it("keeps edits made during the save as a revision of the newly saved workflow", async () => {
    const proposal = workflowFixture();
    const state = baseWorkflowState({ add: "workflow", workflowProposal: proposal });
    const snapshot = workflowSnapshot();
    const title = { dataset: { f: "wfTitle0" }, value: "Submitted" };
    const go = vi.fn();
    const post = vi.fn().mockResolvedValue({ ok: true });
    const api = loadWorkflowHelpers(snapshot, state, post, vi.fn(), vi.fn(), go, fakeWorkflowDrawerDocument({ fieldInputs: [title] }));
    const pending = api.approveWorkflowProposal();
    title.value = "Still editing";
    Object.assign(snapshot, { ...workflowSnapshot([proposal]), workflowRevisions: { [proposal.id]: "saved" } });
    await pending;
    expect(go).not.toHaveBeenCalled();
    expect(state).toMatchObject({ workflowEditing: true, workflowProposal: { id: proposal.id }, workflowSourceRevision: "saved" });
    expect(api.workflowProposalFromForm()?.steps[0].title).toBe("Still editing");
    await api.approveWorkflowProposal();
    expect(post.mock.calls[1][1].manifest.workflows.map((wf: WorkflowFixture) => wf.id)).toEqual([proposal.id]);
  });

  it("discard detaches only a workflow design job so reloading cannot restore it", () => {
    const state = baseWorkflowState({ workflowProposal: workflowFixture(), jobRef: "job.workflow-refine" });
    const api = loadWorkflowHelpers(workflowSnapshot(), state, vi.fn(), vi.fn(), vi.fn(), vi.fn());
    api.discardWorkflowProposal();
    expect(state.jobRef).toBe("");
    state.jobRef = "other.workflow-start";
    api.discardWorkflowProposal();
    expect(state.jobRef).toBe("other.workflow-start");
  });

  it("does not close or reset an unrelated drawer opened during a save", async () => {
    const state = baseWorkflowState({ add: "workflow", workflowProposal: workflowFixture() });
    const go = vi.fn();
    const api = loadWorkflowHelpers(workflowSnapshot(), state, async () => ({ ok: true }), vi.fn(), vi.fn(), go, fakeWorkflowDrawerDocument());
    const pending = api.approveWorkflowProposal();
    Object.assign(state, { add: null, node: "member", _drawerKey: "node=member" });
    await pending;
    expect(go).not.toHaveBeenCalled();
    expect(state).toMatchObject({ workflowProposal: null, workflowSaveBusy: false, _drawerKey: "node=member" });
  });

  it("does not discard a different draft when a save finishes", async () => {
    const state = baseWorkflowState({ workflowProposal: workflowFixture() });
    const go = vi.fn();
    const api = loadWorkflowHelpers(workflowSnapshot(), state, async () => ({ ok: true }), vi.fn(), vi.fn(), go, fakeWorkflowDrawerDocument());
    const pending = api.approveWorkflowProposal();
    const opened = workflowFixture({ id: "another-draft" });
    Object.assign(state, { workflowProposal: opened, workflowPendingId: opened.id });
    await pending;
    expect(state.workflowProposal).toBe(opened);
    expect(state.workflowPendingId).toBe(opened.id);
    expect(go).not.toHaveBeenCalled();
    expect(state.workflowSaveBusy).toBe(false);
  });

  it("posts the edited workflow appended to manifest.workflows through the manifest route, then clears the proposal", async () => {
    const post = vi.fn(() => Promise.resolve({ ok: true }));
    const render = vi.fn();
    const go = vi.fn();
    const poll = vi.fn();
    const state = baseWorkflowState({ workflowProposal: workflowFixture() });
    const snapshot = workflowSnapshot();
    const { approveWorkflowProposal } = loadWorkflowHelpers(snapshot, state, post, render, poll, go, fakeWorkflowDrawerDocument());
    await approveWorkflowProposal();
    expect(post).toHaveBeenCalledWith(
      "/plugins/clawsquads/panel/manifest",
      expect.objectContaining({ nonce: "n1", manifest: expect.objectContaining({ workflows: [workflowFixture()] }) }),
      "drawer",
    );
    expect(state.workflowProposal).toBeNull();
    expect(go).toHaveBeenCalledWith("#fight");
    expect(poll).toHaveBeenCalledTimes(1);
  });

  it("edits an existing workflow without losing its engine or duplicating it", async () => {
    const post = vi.fn(() => Promise.resolve({ ok: true }));
    const existing = workflowFixture({ name: "Old plan", engine: "workboard" });
    const state = baseWorkflowState({ workflowEditing: true, workflowProposal: { ...existing, name: "New plan" } });
    const snapshot = workflowSnapshot([existing, workflowFixture({ id: "other-workflow" })]);
    const { approveWorkflowProposal } = loadWorkflowHelpers(snapshot, state, post, vi.fn(), vi.fn(), vi.fn(), fakeWorkflowDrawerDocument());
    await approveWorkflowProposal();
    const call = post.mock.calls[0][1] as { manifest: { workflows: WorkflowFixture[] } };
    expect(call.manifest.workflows).toHaveLength(2);
    expect(call.manifest.workflows.find((w) => w.id === "dev-team")?.name).toBe("New plan");
    expect(call.manifest.workflows.find((w) => w.id === "dev-team")?.engine).toBe("workboard");
    expect(call.manifest.workflows.find((w) => w.id === "other-workflow")).toBeTruthy();
  });

  it("never posts an empty workflows array — the approved workflow is always in it", async () => {
    const post = vi.fn(() => Promise.resolve({ ok: true }));
    const state = baseWorkflowState({ workflowProposal: workflowFixture() });
    const snapshot = workflowSnapshot();
    const { approveWorkflowProposal } = loadWorkflowHelpers(snapshot, state, post, vi.fn(), vi.fn(), vi.fn(), fakeWorkflowDrawerDocument());
    await approveWorkflowProposal();
    const call = post.mock.calls[0][1] as { manifest: { workflows: WorkflowFixture[] } };
    expect(call.manifest.workflows.length).toBeGreaterThan(0);
  });

  it("does nothing while already busy", async () => {
    const post = vi.fn();
    const state = baseWorkflowState({ workflowProposal: workflowFixture(), workflowSaveBusy: true });
    const { approveWorkflowProposal } = loadWorkflowHelpers(workflowSnapshot(), state, post, vi.fn(), vi.fn(), vi.fn(), fakeWorkflowDrawerDocument());
    await approveWorkflowProposal();
    expect(post).not.toHaveBeenCalled();
  });

  it("clears busy but keeps the proposal open on a failed post, never navigating away", async () => {
    const post = vi.fn(() => Promise.resolve({ ok: false, errors: ["refused"] }));
    const go = vi.fn();
    const state = baseWorkflowState({ workflowProposal: workflowFixture() });
    const { approveWorkflowProposal } = loadWorkflowHelpers(workflowSnapshot(), state, post, vi.fn(), vi.fn(), go, fakeWorkflowDrawerDocument());
    await approveWorkflowProposal();
    expect(state.workflowSaveBusy).toBe(false);
    expect(state.workflowProposal).not.toBeNull();
    expect(go).not.toHaveBeenCalled();
  });
});
