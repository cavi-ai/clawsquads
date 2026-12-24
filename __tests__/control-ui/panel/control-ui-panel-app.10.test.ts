import { describe, expect, it, vi } from "vitest";

import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { extractFunction, makeFn } from "../../helpers/runtime-source.js";
import { loadWorkflowHelpers, type DoctorFindingLike, type WorkflowStartEntry } from "../../helpers/workflow-runtime.js";
import { loadScanHelpers, workflowStep, workflowFixture, workflowSnapshot, baseWorkflowState } from "../../helpers/panel-app-runtime.js";

// DESIGN A WORKFLOW (/add=workflow) + WORKFLOWS (BOARD view): "ask the specialist to design a workflow"
// end to end — the goal box posts workflow-propose, the reply is an editable proposal (runner is
// always a <select> of real ids, needs always a checkbox list of earlier steps only) that Approve
// posts through the existing manifest route, and the BOARD view's Workflows block renders a saved
// workflow's own SVG graph, steps, doctor findings, and a Start workflow button that renders
// created/reused/guidance honestly.

describe("computeWaves — runtime hand-port of squad-workflow.ts's computeWaves", () => {
  it("layers a diamond into three waves", () => {
    const { computeWaves } = loadWorkflowHelpers(workflowSnapshot(), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const steps = [
      workflowStep("plan", "Plan", "atlas"),
      workflowStep("build", "Build", "vale", { needs: ["plan"] }),
      workflowStep("test", "Test", "rue", { needs: ["plan"] }),
      workflowStep("ship", "Ship", "atlas", { needs: ["build", "test"] }),
    ];
    expect(computeWaves(steps)).toEqual([["plan"], ["build", "test"], ["ship"]]);
  });

  it("throws on a cycle rather than looping forever", () => {
    const { computeWaves } = loadWorkflowHelpers(workflowSnapshot(), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const steps = [workflowStep("a", "A", "atlas", { needs: ["b"] }), workflowStep("b", "B", "vale", { needs: ["a"] })];
    expect(() => computeWaves(steps)).toThrow();
  });

  it("treats a dangling needs id as already satisfied instead of stalling every wave after it", () => {
    const { computeWaves } = loadWorkflowHelpers(workflowSnapshot(), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const steps = [workflowStep("only", "Solo", "atlas", { needs: ["ghost"] })];
    expect(computeWaves(steps)).toEqual([["only"]]);
  });

  // F9b: squad-workflow.ts's own computeWaves collapses a duplicate step id before layering (its
  // byId Map keeps the LAST occurrence's data) — confirmed live via `npx tsx`:
  // computeWaves([{id:"a"},{id:"a"}]) === [["a"]]. This hand-port used to iterate the raw, still-
  // duplicated `steps` array and yield [["a","a"]] instead — unreachable through
  // parseSquadManifest (squadWorkflowSchema rejects duplicate step ids) but reachable for a
  // hand-edited manifest, which is exactly the case a byte-for-byte hand-port exists to cover.
  it("dedupes a duplicate step id exactly like squad-workflow.ts's computeWaves — one entry, not two", () => {
    const { computeWaves } = loadWorkflowHelpers(workflowSnapshot(), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const steps = [workflowStep("a", "First A", "atlas"), workflowStep("a", "Second A", "vale")];
    expect(computeWaves(steps)).toEqual([["a"]]);
  });

  it("keeps the LAST duplicate's needs — a later needs edge on a repeated id is what layering honors", () => {
    const { computeWaves } = loadWorkflowHelpers(workflowSnapshot(), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    // "gate" first with no needs, then redefined needing "plan" — squad-workflow.ts's Map keeps the
    // second definition's needs at "gate"'s original (first) position in the wave ordering.
    const steps = [
      workflowStep("plan", "Plan", "atlas"),
      workflowStep("gate", "Gate v1", "vale"),
      workflowStep("gate", "Gate v2", "vale", { needs: ["plan"] }),
    ];
    expect(computeWaves(steps)).toEqual([["plan"], ["gate"]]);
  });
});

describe("workflowFindingsFor", () => {
  it("matches this workflow's own path and any sub-path beneath it, never a different workflow's", () => {
    const doctor: DoctorFindingLike[] = [
      { code: "workflow-cycle", severity: "error", path: "workflows.0", message: "circular" },
      { code: "workflow-unknown-runner", severity: "error", path: "workflows.0.steps.1.runner", message: "unknown" },
      { code: "workflow-cycle", severity: "error", path: "workflows.1", message: "different workflow" },
      { code: "workflow-orphan-step", severity: "error", path: "workflows.10.steps.0.needs", message: "double digit index" },
    ];
    const { workflowFindingsFor } = loadWorkflowHelpers(workflowSnapshot(undefined, doctor), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const found = workflowFindingsFor(0);
    expect(found.map((f) => f.code)).toEqual(["workflow-cycle", "workflow-unknown-runner"]);
  });
});

describe("runWorkflowStart / renderWorkflowStartResult — created/reused/guidance each in their own right", () => {
  const gated = workflowFixture({ steps: [workflowStep("sign", "Sign", "atlas", { approval: { prompt: "Sign?" } })] });
  const configured = (engine: string) => ({
    ...workflowSnapshot([gated]),
    workflowExecution: { [gated.id]: { effectiveEngine: engine } },
    workflowRevisions: { [gated.id]: "v1" },
  });

  it.each(["lobster", "langgraph"])("resumes a %s approval returned by Start workflow exactly once", async engine => {
    const state = baseWorkflowState({ live: { cards: { ok: true, data: {} } } });
    const snapshot = configured(engine);
    const gate = engine === "lobster"
      ? { requiresApproval: { prompt: "Sign?", approvalId: "gate", resumeToken: "private-token" } }
      : { approvals: [{ prompt: "Sign?", stepId: "sign", approvalId: "gate" }], threadId: "thread", assistantId: "bot" };
    const post = vi.fn().mockResolvedValueOnce({ ok: true, engine, status: "needs_approval", ...gate })
      .mockResolvedValueOnce({ ok: true, engine, status: "ok" });
    const api = loadWorkflowHelpers(snapshot, state, post, vi.fn(), vi.fn(), vi.fn());
    await api.runWorkflowStart(gated.id);
    const html = api.renderWorkflowCard(gated, 0);
    expect(html.match(/Approve &amp; resume/g)).toHaveLength(1);
    expect(html).not.toContain('data-workflow-approve="1"');
    expect(html).not.toContain("private-token");
    await api.runWorkflowStart(gated.id);
    expect(post).toHaveBeenCalledTimes(1);
    const name = engine === "lobster" ? "resumeWorkflowLobster" : "resumeWorkflowLangGraph";
    const entry = engine === "lobster" ? "workflowLobsterEntry" : "workflowLangGraphEntry";
    const resume = new Function("SNAPSHOT", "state", "post", "render", "poll",
      extractFunction(PANEL_APP_SOURCE, entry) + "\nasync " + extractFunction(PANEL_APP_SOURCE, name) + "\nreturn " + name,
    )(snapshot, state, post, vi.fn(), vi.fn());
    if (engine === "lobster") await resume(gated.id, "approve");
    else await resume(gated.id, "0", "approve");
    expect(post.mock.calls[1][1]).toMatchObject(engine === "lobster"
      ? { action: "workflow-lobster-resume", args: { workflowId: gated.id, token: "private-token", approvalId: "gate", approve: true } }
      : { action: "workflow-engine-resume", args: { threadId: "thread", assistantId: "bot", stepId: "sign", approvalId: "gate", approved: true } });
    expect(api.renderWorkflowCard(gated, 0)).not.toContain("Waiting for approval");
  });

  it("drops cached results and checkpoints only for a successfully deleted workflow", async () => {
    const state = baseWorkflowState();
    const caches = ["workflowStart", "workflowLobster", "workflowLangGraph", "workflowEngineCompare", "workflowGradeUi"];
    for (const key of caches) state[key] = { [gated.id]: { result: "old" }, retained: { result: "keep" } };
    const post = vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true });
    const api = loadWorkflowHelpers(configured("lobster"), state, post, vi.fn(), vi.fn(), vi.fn());
    await api.deleteWorkflow(gated.id);
    expect(state.workflowLobster).toHaveProperty(gated.id);
    await api.deleteWorkflow(gated.id);
    for (const key of caches) expect(state[key]).toEqual({ retained: { result: "keep" } });
  });

  it("keeps the offline LangGraph artifacts from the configured engine", async () => {
    const state = baseWorkflowState();
    const post = vi.fn().mockResolvedValue({ ok: true, engine: "langgraph", status: "exported", spec: { nodes: [] }, python: "example" });
    const api = loadWorkflowHelpers(configured("langgraph"), state, post, vi.fn(), vi.fn(), vi.fn());
    await api.runWorkflowStart(gated.id);
    const html = api.renderWorkflowCard(gated, 0);
    expect(html).toContain("Copy JSON");
    expect(html).toContain("Copy Python");
  });

  it("drops a prior squad's result and pending run on a squad switch", async () => {
    const state = baseWorkflowState();
    const snapshot = configured("direct");
    const poll = vi.fn();
    const api = loadWorkflowHelpers(snapshot, state, async () => ({ ok: true, engine: "direct", status: "ok" }), vi.fn(), poll, vi.fn());
    const pending = api.runWorkflowStart(gated.id);
    new Function("state", "SNAPSHOT", "newDashboardDesigner", "clearErrors", "applySkin", "refreshTitle", "go", "poll",
      "var CATALOG_GEN = 0, CATALOG_LOADING = false;\n" + extractFunction(PANEL_APP_SOURCE, "enterSquad") + "\nenterSquad();",
    )(state, snapshot, vi.fn(), vi.fn(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    await pending;
    expect(state.workflowStart).toBeNull();
    expect(poll).not.toHaveBeenCalled();
  });

  it("uses the saved stale flag on the current Direct checkpoint and keeps cancellation available", async () => {
    const gate = { workflowId: gated.id, runId: "r", stepId: "sign", prompt: "Sign?" };
    const state = baseWorkflowState();
    const post = vi.fn().mockResolvedValue({ ok: true, engine: "direct", status: "needs_approval", runId: "r", pendingApprovals: [gate] });
    const api = loadWorkflowHelpers(configured("direct"), state, post, vi.fn(), vi.fn(), vi.fn());
    await api.runWorkflowStart(gated.id);
    state.live = { directApprovals: [{ ...gate, stale: true }] };
    const html = api.renderWorkflowCard(gated, 0);
    expect(html).toMatch(/data-wf-direct-resume="approve"[^>]* disabled/);
    expect(html).toMatch(/data-wf-direct-resume="cancel"[^>]*data-wf-step="sign">/);
  });

  it("posts workflow-start with the given id, is busy until it resolves, then stores created/reused/guidance", async () => {
    let resolvePost!: (value: unknown) => void;
    const postPromise = new Promise((resolve) => {
      resolvePost = resolve;
    });
    const post = vi.fn(() => postPromise);
    const poll = vi.fn();
    const state = baseWorkflowState();
    const { runWorkflowStart } = loadWorkflowHelpers(workflowSnapshot(), state, post, vi.fn(), poll, vi.fn());

    const call = runWorkflowStart("dev-team");
    expect((state.workflowStart as Record<string, WorkflowStartEntry>)["dev-team"].busy).toBe(true);
    expect(post).toHaveBeenCalledWith("/plugins/clawsquads/panel/action", {
      nonce: "n1",
      action: "workflow-start",
      args: { workflowId: "dev-team" },
    });

    resolvePost({
      ok: true,
      created: [{ stepId: "plan", cardId: "c1", runner: "atlas", parents: [] }],
      reused: [],
      guidance: [],
    });
    await call;

    const entry = (state.workflowStart as Record<string, WorkflowStartEntry>)["dev-team"];
    expect(entry.busy).toBe(false);
    expect(entry.result?.created).toEqual([{ stepId: "plan", cardId: "c1", runner: "atlas", parents: [] }]);
    expect(poll).toHaveBeenCalledTimes(1);
  });

  it("does nothing while that workflow's own start is already busy — a double-click can't double-post", async () => {
    const post = vi.fn();
    const state = baseWorkflowState({ workflowStart: { "dev-team": { busy: true, result: null } } });
    const { runWorkflowStart } = loadWorkflowHelpers(workflowSnapshot(), state, post, vi.fn(), vi.fn(), vi.fn());
    await runWorkflowStart("dev-team");
    expect(post).not.toHaveBeenCalled();
  });

  it("renders created, reused, and guidance each under their own heading", () => {
    const { renderWorkflowStartResult } = loadWorkflowHelpers(workflowSnapshot(), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const entry: WorkflowStartEntry = {
      busy: false,
      result: {
        created: [{ stepId: "plan", cardId: "c1", runner: "atlas", parents: [] }],
        reused: ["build"],
        guidance: [{ stepId: "spawn-step", runner: "scout", reason: "runner \"scout\" is an ephemeral profile" }],
      },
    };
    const html = renderWorkflowStartResult(entry);
    expect(html).toContain("Created");
    expect(html).toContain("plan → c1 (Atlas)");
    expect(html).toContain("Already on the board: build");
    expect(html).toContain("Needs you");
    expect(html).toContain("ephemeral profile");
  });

  it("says explicitly that nothing started when created/reused/guidance are all empty, rather than looking like success", () => {
    const { renderWorkflowStartResult } = loadWorkflowHelpers(workflowSnapshot(), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const html = renderWorkflowStartResult({ busy: false, result: { created: [], reused: [], guidance: [] } });
    expect(html.length).toBeGreaterThan(0);
    expect(html.toLowerCase()).not.toContain("created");
  });

  it("renders nothing before any start has run", () => {
    const { renderWorkflowStartResult } = loadWorkflowHelpers(workflowSnapshot(), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    expect(renderWorkflowStartResult({ busy: false, result: null })).toBe("");
  });
});

describe("renderWorkflowsBlock / renderWorkflowCard — absent for a squad with no workflows", () => {
  it("renders nothing when manifest.workflows is absent", () => {
    const { renderWorkflowsBlock } = loadWorkflowHelpers(workflowSnapshot(undefined), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    expect(renderWorkflowsBlock()).toBe("");
  });

  it("renders nothing when manifest.workflows is an empty array", () => {
    const { renderWorkflowsBlock } = loadWorkflowHelpers(workflowSnapshot([]), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    expect(renderWorkflowsBlock()).toBe("");
  });

  it("renders a workflow's name, goal, its SVG graph reusing the .node/.edge classes, its steps table, and a Start workflow button once one exists", () => {
    const { renderWorkflowsBlock } = loadWorkflowHelpers(workflowSnapshot([workflowFixture()]), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const html = renderWorkflowsBlock();
    expect(html).toContain("<h2>Workflows</h2>");
    expect(html).toContain("dev-team");
    expect(html).toContain("Ship the billing feature");
    expect(html).toContain('class="node wf-click"');
    expect(html).toContain('data-wf-edit-step="dev-team:plan"');
    expect(html).toContain('data-wf-edit="dev-team"');
    expect(html).toContain('data-wf-new="1"');
    expect(html).toContain("+ New workflow");
    expect(html).toContain('data-wf-delete="dev-team"');
    expect(html).toContain('class="edge"');
    expect(html).toContain("Plan the schema");
    expect(html).toContain('data-workflow-start="dev-team"');
    expect(html).toContain("Start workflow");
  });

  it("keeps Delete workflow in the More menu as a red item with no inline confirm, and shows a refused delete under its workflow", () => {
    const wf = workflowFixture({ id: "dev-team" });
    const { renderWorkflowCard } = loadWorkflowHelpers(workflowSnapshot([wf]), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const html = renderWorkflowCard(wf, 0);
    expect(html).toContain('<button type="button" class="danger" data-wf-delete="dev-team"><b>Delete workflow</b></button>');
    expect(html).not.toContain("data-wf-delete-yes");
    const refused = loadWorkflowHelpers(workflowSnapshot([wf]), baseWorkflowState({ wfDeleteFor: "dev-team", errorsAt: "workflow-delete", errors: ["manifest changed"] }), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    expect(refused.renderWorkflowCard(wf, 0)).toContain("manifest changed");
  });

  it("asks in the danger dialog before deleting a workflow, and deletes only on its red button", async () => {
    const body =
      extractFunction(PANEL_APP_SOURCE, "workflowDeleteAsk") + "\n" +
      extractFunction(PANEL_APP_SOURCE, "askDeleteWorkflow") + "\nreturn askDeleteWorkflow;";
    for (const answer of [false, true]) {
      const asked: unknown[] = [];
      const deleted: Array<[string, string]> = [];
      const snapshot = { manifestDigest: "shown", manifest: { workflows: [{ id: "dev-team", name: "Dev team" }] } };
      const ask = new Function("state", "SNAPSHOT", "confirmDanger", "deleteWorkflow", body)(
        { workflowSaveBusy: false },
        snapshot,
        async (opts: unknown) => { asked.push(opts); snapshot.manifestDigest = "changed"; return answer; },
        async (id: string, digest: string) => { deleted.push([id, digest]); },
      ) as (id: string) => Promise<void>;
      await ask("dev-team");
      await ask("gone");
      expect(asked).toEqual([{ title: "Delete Dev team?", message: "The workflow and its steps are removed from this squad.", confirmLabel: "Delete workflow" }]);
      expect(deleted).toEqual(answer ? [["dev-team", "shown"]] : []);
    }
  });

  it("renders + New workflow in patterns-only state and move/ID controls in step rows", () => {
    const patternsSnap = {
      ...workflowSnapshot(undefined),
      workflowPatterns: [{ patternId: "ship-loop", name: "Ship loop", score: 90, why: "Common flow" }],
    };
    const { renderWorkflowsBlock, renderWorkflowStepRow } = loadWorkflowHelpers(patternsSnap, baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    expect(renderWorkflowsBlock()).toContain('data-wf-new="1"');
    const steps = [workflowStep("a", "A", "atlas"), workflowStep("b", "B", "vale")];
    const row0 = renderWorkflowStepRow(steps[0], 0, steps);
    const row1 = renderWorkflowStepRow(steps[1], 1, steps);
    expect(row0).toContain('data-f="wfStepId0"');
    expect(row0).toMatch(/data-wf-step-move="0:-1"[^>]*disabled/);
    expect(row0).not.toMatch(/data-wf-step-move="0:1"[^>]*disabled/);
    expect(row1).toMatch(/data-wf-step-move="1:1"[^>]*disabled/);
  });

  it("falls back to a graph-unavailable message for a cyclic workflow instead of crashing, while still showing its steps and the cycle finding", () => {
    const cyclic = workflowFixture({
      steps: [workflowStep("a", "A", "atlas", { needs: ["b"] }), workflowStep("b", "B", "vale", { needs: ["a"] })],
    });
    const doctor: DoctorFindingLike[] = [{ code: "workflow-cycle", severity: "error", path: "workflows.0", message: "workflow has a circular dependency: a -> b -> a" }];
    const { renderWorkflowCard } = loadWorkflowHelpers(workflowSnapshot([cyclic], doctor), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const html = renderWorkflowCard(cyclic, 0);
    expect(html).toContain("Graph unavailable");
    expect(html).not.toContain('class="node"');
    expect(html).toContain("circular dependency");
    expect(html).toContain("<td>B</td></tr>");
    expect(html).toContain("<td>A</td></tr>");
  });

  it("shows a workflow's own doctor findings on its card, not only implied by TEAM CHECK elsewhere", () => {
    const doctor: DoctorFindingLike[] = [{ code: "workflow-unknown-runner", severity: "error", path: "workflows.0.steps.1.runner", message: 'step "build" names runner "ghost", which is not a member or ephemeral of this squad' }];
    const wf = workflowFixture({ steps: [workflowStep("plan", "Plan", "atlas"), workflowStep("build", "Build", "ghost")] });
    const { renderWorkflowCard } = loadWorkflowHelpers(workflowSnapshot([wf], doctor), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const html = renderWorkflowCard(wf, 0);
    expect(html).toContain("workflow-unknown-runner");
    expect(html).toContain("is not a member or ephemeral");
  });
});

type HostScanCandidate = { name: string; shape: string; description?: string; emoji?: string; proposedEphemeral: { id: string; purpose: string; skills: string[] } };
type HostScan = { agent: string; gen: number; busy: boolean; candidates: HostScanCandidate[]; unscanned: { memberId: string; reason: string }[]; checked: Record<string, boolean> };
type HostScanHelpers = {
  hostScanMarkup: (scan: HostScan | null, agentId: string) => string;
  hostScanAfterResponse: (current: HostScan | null, gen: number, body: unknown) => HostScan | null;
  hostScanProposals: (scan: HostScan | null) => { id: string; purpose: string; skills: string[] }[];
};

/** Evaluates the ADD Existing-agent "Their ephemerals" helpers exactly as they appear in PANEL_APP_SOURCE. */
function loadHostScanHelpers(): HostScanHelpers {
  const body =
    'var state = {}; var SNAPSHOT = { members: [{ id: "vale", displayName: "Vale" }] };\n' +
    ["esc", "displayNameOf", "findMember", "unscannedMarkup", "hostScanMarkup", "hostScanAfterResponse", "hostScanProposals"].map((n) => extractFunction(PANEL_APP_SOURCE, n)).join("\n") +
    "\nreturn { hostScanMarkup: hostScanMarkup, hostScanAfterResponse: hostScanAfterResponse, hostScanProposals: hostScanProposals };";
  return makeFn(body)() as HostScanHelpers;
}

describe("ADD Existing-agent: their ephemerals", () => {
  const h = loadHostScanHelpers();
  const scribe: HostScanCandidate = { name: "scribe", shape: "agent", description: "takes notes", proposedEphemeral: { id: "scribe", purpose: "takes notes", skills: ["scribe"] } };
  const linter: HostScanCandidate = { name: "linter", shape: "tool", proposedEphemeral: { id: "linter", purpose: "linter", skills: ["linter"] } };
  const loaded = (over: Partial<HostScan> = {}): HostScan => ({ agent: "orion-lead", gen: 1, busy: false, candidates: [scribe, linter], unscanned: [], checked: {}, ...over });

  it("says it is loading while the scan runs, or while the scan is for another agent", () => {
    expect(h.hostScanMarkup(null, "orion-lead")).toContain("Looking through orion-lead&#39;s workspace");
    expect(h.hostScanMarkup(loaded({ busy: true }), "orion-lead")).toContain("Looking through orion-lead&#39;s workspace");
    expect(h.hostScanMarkup(loaded(), "nova")).toContain("Looking through nova&#39;s workspace");
  });

  it("lists every candidate unchecked with its shape badge", () => {
    const html = h.hostScanMarkup(loaded(), "orion-lead");
    expect(html).toContain('data-hostscan-check="scribe"');
    expect(html).toContain('data-hostscan-check="linter"');
    expect(html).not.toContain(" checked");
    expect(html).toContain('<span class="badge ok">agent</span>');
    expect(html).toContain('<span class="badge warn">tool</span>');
  });

  it("keeps a checked candidate checked across renders", () => {
    expect(h.hostScanMarkup(loaded({ checked: { scribe: true } }), "orion-lead")).toContain('data-hostscan-check="scribe" checked');
  });

  it("says so when the workspace has nothing, and shows the host's reason when it refused", () => {
    expect(h.hostScanMarkup(loaded({ candidates: [] }), "orion-lead")).toContain("No ephemerals found in orion-lead's workspace.");
    const refused = h.hostScanMarkup(loaded({ candidates: [], unscanned: [{ memberId: "orion-lead", reason: 'unknown agent id "orion-lead"' }] }), "orion-lead");
    expect(refused).toContain("Could not scan Orion Lead: unknown agent id &quot;orion-lead&quot;");
    expect(refused).not.toContain("No ephemerals found");
  });

  it("drops a response from an older fetch and turns a malformed body into a reason", () => {
    const current = loaded({ gen: 2, busy: true, candidates: [] });
    expect(h.hostScanAfterResponse(current, 1, { candidates: [scribe], unscanned: [] })).toBe(current);
    expect(h.hostScanAfterResponse(current, 2, { candidates: [scribe], unscanned: [] })).toMatchObject({ busy: false, candidates: [scribe] });
    expect(h.hostScanAfterResponse(current, 2, null)).toMatchObject({ candidates: [], unscanned: [{ memberId: "orion-lead", reason: "the gateway did not answer the scan" }] });
  });

  it("proposes only the checked candidates, in list order", () => {
    expect(h.hostScanProposals(loaded({ checked: { linter: true, scribe: true } })).map((p) => p.id)).toEqual(["scribe", "linter"]);
    expect(h.hostScanProposals(loaded())).toEqual([]);
    expect(h.hostScanProposals(null)).toEqual([]);
  });
});

describe("SCAN SKILLS for any lead (/add=scan:<id>)", () => {
  const snapshot = () => ({ nonce: "n1", manifest: { coordinator: { id: "orion-lead" }, specialists: [{ id: "nova" }], ephemerals: [] } });
  const candidate = (name: string, memberId: string) => ({
    name,
    shape: "agent",
    signals: [],
    source: { memberId },
    proposedEphemeral: { id: name, purpose: name, skills: [name] },
  });

  it("reads the lead from /add=scan:<id> and falls back to the coordinator for bare /add=scan", () => {
    const state: Record<string, unknown> = { add: "scan:nova" };
    const h = loadScanHelpers(snapshot(), state, vi.fn(), vi.fn(), vi.fn(), vi.fn());
    expect(h.scanLead()).toBe("nova");
    state.add = "scan";
    expect(h.scanLead()).toBe("orion-lead");
  });

  it("feeds a lead's checklist from Discover, only that lead's candidates, and the host's reason when it was unscanned", () => {
    const h = loadScanHelpers(snapshot(), {}, vi.fn(), vi.fn(), vi.fn(), vi.fn());
    expect(h.leadScanSource("nova", null, [])).toBeNull();
    expect(h.leadScanSource("nova", [candidate("scribe", "nova"), candidate("critic", "orion-lead")], [])).toEqual({
      ok: true,
      data: [candidate("scribe", "nova")],
    });
    expect(h.leadScanSource("nova", [], [{ memberId: "nova", reason: "unknown agent id" }])).toEqual({
      ok: false,
      reason: "Could not scan nova: unknown agent id",
    });
  });

  it("names the lead in the header and asks that lead, not the coordinator", async () => {
    const state: Record<string, unknown> = {
      add: "scan:nova",
      discover: [candidate("scribe", "nova")],
      discoverUnscanned: [],
      scan: { checked: { scribe: true }, confirming: false },
      scanAskBusy: false,
    };
    const post = vi.fn(() => Promise.resolve({ ok: true, proposal: [] }));
    const h = loadScanHelpers(snapshot(), state, post, vi.fn(), vi.fn(), vi.fn());
    expect(h.renderScanSkills()).toContain("Scan nova's workspace skills");
    await h.runScanAsk();
    expect(post).toHaveBeenCalledWith("/plugins/clawsquads/panel/action", { nonce: "n1", action: "scan-propose", args: { skills: ["scribe"], lead: "nova" } });
  });
});

describe("SYNC while the sync facts are still loading", () => {
  it("says checking instead of claiming in sync", () => {
    const body =
      ["esc", "syncFindings", "renderSyncBlock"].map((n) => extractFunction(PANEL_APP_SOURCE, n)).join("\n") + "\nreturn renderSyncBlock;";
    const render = (snapshot: unknown) => makeFn("SNAPSHOT", "state", body)(snapshot, { reconcileBusy: false, reconcileResult: null })() as string;
    const pending = render({ syncPending: true, doctor: [] });
    expect(pending).toContain("Board: checking…");
    expect(pending).not.toContain("in sync");
    expect(render({ syncPending: false, doctor: [] })).toContain("Board: in sync.");
  });
});
