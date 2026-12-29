import { describe, expect, it } from "vitest";
import { parseHTML } from "linkedom";
import { renderPanelHtml } from "../../../src/control-ui/panel/panel-html.js";
import { loadTab } from "../../helpers/tab-script.js";

const key = "clawsquads:crew:publish:release";
const gate = {
  workflowId: "publish", stepId: "release", title: "Release", run: 2, cardId: "held",
  revision: "revision", updatedAt: 8000, requestedAt: 3000, prompt: "Send <report>?",
};
const card = {
  id: gate.cardId, title: gate.title, status: "blocked", agentId: "lead", awaitingApproval: true,
  createdAt: 1000, updatedAt: gate.updatedAt, events: [{ kind: "created", at: 1000 }],
};

function reviewTab() {
  const tab = loadTab();
  Object.assign(tab.SNAPSHOT, {
    configured: true, team: { name: "Crew" }, squad: { id: "crew", name: "Crew" }, members: [{ id: "lead", displayName: "Lead" }],
    ephemerals: [], workflowRevisions: { publish: gate.revision }, workboard: { boardId: "crew" },
    manifest: { id: "crew", coordinator: { id: "lead" }, workflows: [{
      id: gate.workflowId, name: "Publish", steps: [
        { id: "write", title: "Write", runner: "lead" },
        { id: gate.stepId, title: gate.title, runner: "lead", approval: { prompt: gate.prompt }, needs: ["write"] },
      ],
    }] },
  });
  tab.document = parseHTML(renderPanelHtml(tab.SNAPSHOT)).document;
  Object.assign(tab.state, {
    view: "#workflows", cardView: card.id, cardDetail: { id: card.id, card: { ...card } },
    live: { at: Date.now(), cards: { ok: true, data: {
      list: [card], workflowRuns: { publish: 2 }, workflowCardIds: { [key]: card.id },
      workflowStatuses: { [key]: "awaiting-approval", "clawsquads:crew:publish:write": "done" },
      pendingApprovals: [{ ...gate, rebind: true }],
    } } },
  });
  return tab;
}

describe("approval drawer", () => {
  it("renders the same versioned action in the DAG and drawer, with separate task and request times", () => {
    const tab = reviewTab();
    const drawer = tab.document.getElementById("drawer");
    drawer.innerHTML = tab.renderCardDrawer();
    const button = drawer.querySelector("[data-workflow-approve]");
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("data-wf-rebind")).toBe("1");
    expect(button.getAttribute("data-wf-card")).toBe(card.id);
    expect(button.getAttribute("data-wf-updated")).toBe("8000");
    expect(drawer.querySelector(".wf-gate-prompt").textContent).toBe(gate.prompt);
    expect(drawer.querySelector(".wf-gate-prompt report")).toBeNull();
    const times = drawer.querySelectorAll(".wf-gate-card time");
    expect(times[0].getAttribute("datetime")).toBe(new Date(3000).toISOString());
    expect(times[1].getAttribute("datetime")).toBe(new Date(1000).toISOString());
    const view = tab.document.getElementById("view-workflows");
    tab.renderWorkflowsInto(view);
    expect(view.querySelector("[data-workflow-approve]").outerHTML).toBe(button.outerHTML);
    const graph = view.querySelector(".wf-graph");
    expect(graph).toBeTruthy();
    tab.renderWorkflowsInto(view);
    expect(view.querySelector(".wf-graph")).toBe(graph);
    tab.state.live.cards.data.workflowStatuses[key] = "running";
    tab.renderWorkflowsInto(view);
    expect(view.querySelector("[data-workflow-approve]")).toBeNull();
  });

  it("rejects stale reads, unrelated cards, changed revisions and incomplete dependencies", () => {
    const tab = reviewTab();
    const cards = tab.state.live.cards;
    const drawer = () => tab.renderCardDrawer();
    cards.staleSince = 1;
    expect(drawer()).not.toContain("data-workflow-approve");
    delete cards.staleSince;
    tab.state.cardDetail.card.updatedAt++;
    expect(drawer()).not.toContain("data-workflow-approve");
    tab.state.cardDetail.card.updatedAt--;
    tab.SNAPSHOT.workflowRevisions.publish = "different";
    expect(drawer()).toContain("Reload to review");
    cards.data.pendingApprovals = [];
    expect(drawer()).not.toContain("data-workflow-approve");
    const view = tab.document.getElementById("view-workflows");
    tab.renderWorkflowsInto(view);
    expect(view.querySelector(".wf-graph").textContent).toContain("on hold");
    expect(view.textContent).not.toContain("needs you");
  });

  it("uses the saved checkpoint only for its own Direct mirror", () => {
    const tab = reviewTab();
    tab.state.live.cards.data.pendingApprovals = [];
    const direct = { ...gate, runId: "publish-r2", cardId: "other", stale: false };
    tab.state.live.directApprovals = [direct];
    expect(tab.renderCardDrawer()).not.toContain("data-wf-direct-resume");
    direct.cardId = card.id;
    expect(tab.renderCardDrawer()).toContain('data-wf-direct-resume="approve" data-wf-id="publish" data-wf-run-id="publish-r2"');
    expect(tab.needsYouModel(tab.state.live)[0].gate.runId).toBe(direct.runId);
    direct.stale = true;
    expect(tab.renderCardDrawer()).not.toContain("data-wf-direct-resume");
  });

  it("drops resolved prompts when a decision arrives outside the tab", () => {
    const tab = reviewTab();
    const entry = tab.workflowStartEntry("publish");
    entry.result = { workflowId: "publish", run: 2, pendingApprovals: [gate] };
    tab.state.live.cards.data.workflowStatuses[key] = "running";
    tab.reconcileWorkflowResults(tab.state.live);
    expect(entry.result.pendingApprovals).toEqual([]);
    entry.result = { workflowId: "publish", engine: "direct", runId: "publish-r2", pendingApprovals: [gate] };
    tab.reconcileWorkflowResults(tab.state.live);
    expect(entry.result).toBeTruthy();
    tab.reconcileWorkflowResults({ ...tab.state.live, directApprovals: [] });
    expect(entry.result).toBeNull();
  });

  it("waits for the cached workflow snapshot to expire before refreshing a running board", () => {
    const tab = reviewTab();
    const live = { refreshAfterMs: 14000, cards: { ok: true, data: { list: [{ ...card, status: "running" }] } } };
    expect(tab.pollDelay(live, false)).toBe(14000);
    expect(tab.pollDelay(live, true)).toBe(30000);
    expect(tab.pollDelay(tab.state.live, false)).toBe(30000);
  });
});
