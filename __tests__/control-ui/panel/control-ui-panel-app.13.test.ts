import { describe, expect, it, vi } from "vitest";

import { loadWorkflowHelpers, type WorkflowFixture } from "../../helpers/workflow-runtime.js";
import { workflowFixture, workflowSnapshot, baseWorkflowState, fakeWorkflowDrawerDocument } from "../../helpers/panel-app-runtime.js";

// DESIGN A WORKFLOW (/add=workflow) + WORKFLOWS (BOARD view): "ask the specialist to design a workflow"
// end to end — the goal box posts workflow-propose, the reply is an editable proposal (runner is
// always a <select> of real ids, needs always a checkbox list of earlier steps only) that Approve
// posts through the existing manifest route, and the BOARD view's Workflows block renders a saved
// workflow's own SVG graph, steps, doctor findings, and a Start workflow button that renders
// created/reused/guidance honestly.

// An agent-submitted workflow proposal waits in SNAPSHOT.workflowProposals: the SQUAD strip lists it
// with who submitted it and when, Review opens it in the existing approval form, Approve posts the
// manifest edit with approvedWorkflow so the server retires the pending entry, Reject posts
// workflow-reject, and an entry that no longer validates shows its errors instead of Review.
describe("agent-submitted workflow proposals in the tab", () => {
  const pendingEntry = (overrides: Record<string, unknown> = {}) => ({
    workflow: workflowFixture({ id: "career-hunt", name: "Career hunt" }),
    proposalId: "original",
    submittedBy: "martina",
    submittedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    errors: [],
    ...overrides,
  });
  const pendingSnapshot = (entries: unknown[]) => ({ ...workflowSnapshot(), workflowProposals: entries });

  it("lists each pending proposal with who submitted it and when, and a Review button", () => {
    const { renderWorkflowProposalsStrip } = loadWorkflowHelpers(pendingSnapshot([pendingEntry()]), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const html = renderWorkflowProposalsStrip();
    expect(html).toContain("Workflow proposals");
    expect(html).toContain("Career hunt");
    expect(html).toContain("submitted by martina 5 min");
    expect(html).toContain('data-wfpending-review="career-hunt"');
    expect(html).toContain('data-wfpending-reject="career-hunt"');
  });

  it("renders nothing for a squad with no pending proposals", () => {
    const { renderWorkflowProposalsStrip } = loadWorkflowHelpers(workflowSnapshot(), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    expect(renderWorkflowProposalsStrip()).toBe("");
  });

  it("shows the validation errors instead of Review when a runner no longer exists", () => {
    const entry = pendingEntry({ errors: ['step "plan" runner: "gone" is not a standing member of squad squad-x'] });
    const { renderWorkflowProposalsStrip } = loadWorkflowHelpers(pendingSnapshot([entry]), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const html = renderWorkflowProposalsStrip();
    expect(html).toContain("is not a standing member");
    expect(html).not.toContain("data-wfpending-review");
    expect(html).toContain('data-wfpending-reject="career-hunt"');
  });

  it("Review opens the pending workflow in the approval form", () => {
    const go = vi.fn();
    const state = baseWorkflowState();
    const { reviewPendingWorkflow, renderWorkflowProposalReview } = loadWorkflowHelpers(pendingSnapshot([pendingEntry()]), state, vi.fn(), vi.fn(), vi.fn(), go);
    reviewPendingWorkflow("career-hunt");
    expect(state.workflowPendingId).toBe("career-hunt");
    expect((state.workflowProposal as WorkflowFixture).id).toBe("career-hunt");
    expect(go).toHaveBeenCalledWith("#fight/add=workflow");
    const html = renderWorkflowProposalReview();
    expect(html).toContain("Submitted by martina");
    expect(html).toContain('data-workflow-approve="1"');
    expect(html).toContain('data-wfpending-reject="career-hunt"');
  });

  it("switching to a pending review leaves the old drawer fields and refinement behind", () => {
    const state = baseWorkflowState({
      _drawerKey: "add=workflow", workflowProposal: workflowFixture(), workflowFocusStep: "plan",
      workflowRefineDrafts: { __all__: "previous instruction" }, workflowRefineBusy: {},
    });
    const api = loadWorkflowHelpers(pendingSnapshot([pendingEntry()]), state, vi.fn(), vi.fn(), vi.fn(), vi.fn());
    api.reviewPendingWorkflow("career-hunt");
    expect(state).toMatchObject({ _drawerKey: "", workflowFocusStep: "", workflowRefineBusy: false });
    expect(api.renderWorkflowProposalReview()).not.toContain("previous instruction");
  });

  it("Approve identifies the reviewed revision after another proposal replaces it", async () => {
    const post = vi.fn(() => Promise.resolve({ ok: true }));
    const state = baseWorkflowState();
    const snapshot = pendingSnapshot([pendingEntry()]);
    const { reviewPendingWorkflow, approveWorkflowProposal, renderWorkflowProposalReview } = loadWorkflowHelpers(snapshot, state, post, vi.fn(), vi.fn(), vi.fn(), fakeWorkflowDrawerDocument());
    reviewPendingWorkflow("career-hunt");
    snapshot.workflowProposals = [pendingEntry({ proposalId: "replacement", submittedBy: "replacement-author" })];
    expect(renderWorkflowProposalReview()).not.toContain("replacement-author");
    await approveWorkflowProposal();
    const call = post.mock.calls[0] as unknown as [string, { approvedWorkflow?: string; approvedProposalId?: string; manifest: { workflows: WorkflowFixture[] } }];
    expect(call[0]).toBe("/plugins/clawsquads/panel/manifest");
    expect(call[1].approvedWorkflow).toBe("career-hunt");
    expect(call[1].approvedProposalId).toBe("original");
    expect(call[1].manifest.workflows.map((w) => w.id)).toEqual(["career-hunt"]);
    expect(state.workflowPendingId).toBeNull();
  });

  it("an Ask-the-coordinator proposal posts no approvedWorkflow", async () => {
    const post = vi.fn(() => Promise.resolve({ ok: true }));
    const state = baseWorkflowState({ workflowProposal: workflowFixture() });
    const { approveWorkflowProposal } = loadWorkflowHelpers(workflowSnapshot(), state, post, vi.fn(), vi.fn(), vi.fn(), fakeWorkflowDrawerDocument());
    await approveWorkflowProposal();
    expect((post.mock.calls[0] as unknown as [string, Record<string, unknown>])[1]).not.toHaveProperty("approvedWorkflow");
  });

  it("does not overwrite a workflow created after its pending proposal was opened", async () => {
    const post = vi.fn().mockResolvedValue({ ok: true });
    const state = baseWorkflowState();
    const snapshot = pendingSnapshot([pendingEntry()]);
    const api = loadWorkflowHelpers(snapshot, state, post, vi.fn(), vi.fn(), vi.fn(), fakeWorkflowDrawerDocument());
    api.reviewPendingWorkflow("career-hunt");
    Object.assign(snapshot, { ...workflowSnapshot([workflowFixture({ id: "career-hunt" })]), workflowRevisions: { "career-hunt": "new" } });
    await api.approveWorkflowProposal();
    expect(post).not.toHaveBeenCalled();
    expect(state.errorsAt).toBe("drawer");
    expect(state.workflowPendingRevision).toBe("original");
  });

  it("never reopens an old design after reviewing and dismissing a pending one", async () => {
    const state = baseWorkflowState();
    const api = loadWorkflowHelpers(pendingSnapshot([pendingEntry()]), state, async () => ({ ok: true, proposal: workflowFixture() }),
      vi.fn(), vi.fn(), vi.fn(), fakeWorkflowDrawerDocument({ goal: "Another workflow" }));
    const pending = api.askWorkflowPropose();
    api.reviewPendingWorkflow("career-hunt");
    api.discardWorkflowProposal();
    await pending;
    expect(state.workflowProposal).toBeNull();
    expect(state.workflowAskBusy).toBe(false);
  });

  it("Reject posts workflow-reject and leaves the manifest unposted", async () => {
    const post = vi.fn(() => Promise.resolve({ ok: true }));
    const state = baseWorkflowState();
    const { rejectPendingWorkflow } = loadWorkflowHelpers(pendingSnapshot([pendingEntry()]), state, post, vi.fn(), vi.fn(), vi.fn());
    await rejectPendingWorkflow("career-hunt");
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("/plugins/clawsquads/panel/action", { nonce: "n1", action: "workflow-reject", args: { workflowId: "career-hunt", proposalId: "original" } }, "proposals");
  });

  it("rejects only the reviewed revision and keeps a replacement open when the response arrives", async () => {
    const snapshot = pendingSnapshot([pendingEntry()]);
    const post = vi.fn(async () => ({ ok: true }));
    const state = baseWorkflowState();
    const api = loadWorkflowHelpers(snapshot, state, post, vi.fn(), vi.fn(), vi.fn());
    api.reviewPendingWorkflow("career-hunt");
    snapshot.workflowProposals = [pendingEntry({ proposalId: "replacement" })];
    const pending = api.rejectPendingWorkflow("career-hunt");
    api.reviewPendingWorkflow("career-hunt");
    await pending;
    expect(post).toHaveBeenCalledWith("/plugins/clawsquads/panel/action", {
      nonce: "n1", action: "workflow-reject", args: { workflowId: "career-hunt", proposalId: "original" },
    }, "drawer");
    expect(state.workflowPendingId).toBe("career-hunt");
    expect(state.workflowProposal).toMatchObject({ id: "career-hunt" });
  });
});
