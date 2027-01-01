import { describe, expect, it, vi } from "vitest";

import { tabFn } from "../../helpers/tab-script.js";
import { loadWorkflowHelpers } from "../../helpers/workflow-runtime.js";
import { fakeWorkflowDrawerDocument, workflowFixture, workflowSnapshot } from "../../helpers/panel-app-runtime.js";

type Job = { state: string; id?: string; action?: string; step?: number; of?: number; result?: unknown; errors?: string[]; args?: unknown };
type Api = {
  progressMarkup: (slot: string, label: string, busy: boolean) => string;
  tickProgress: () => void;
  jobPollDelay: (n: number) => number;
  waitJob: (id: string, slot?: string) => Promise<Job>;
  postJob: (action: string, args: unknown, slot: string) => Promise<Record<string, unknown> | null>;
  resumeJob: () => Promise<void>;
  fetchDiscoverEphemerals: () => Promise<void>;
  hashWithWf: (hash: string) => string;
  PROG: Record<string, { startedAt: number; step: number; of: number; label: string }>;
  state: Record<string, unknown>;
  SNAPSHOT: Record<string, unknown>;
  delays: number[];
  toasts: Array<[string, string]>;
  refs: string[];
  poll: ReturnType<typeof vi.fn>;
  timers: { set: number; cleared: number };
};

/** Microtask turns until `ready()` holds, at most 50: a reply crossing into the tab's realm takes more than one. */
async function until(ready: () => boolean): Promise<void> {
  for (let i = 0; i < 50 && !ready(); i++) await Promise.resolve();
}

function load(opts: { fetchJobs?: Array<Job | { status: number } | Error>; post?: (path: string, body: unknown) => Promise<unknown>; elements?: unknown[] } = {}): Api {
  const queue = [...(opts.fetchJobs ?? [])];
  const delays: number[] = [];
  const toasts: Array<[string, string]> = [];
  const refs: string[] = [];
  const timers = { set: 0, cleared: 0 };
  const body =
    "var PROG = {}; var PROG_TIMER = 0;\n" +
    "function setJobRef(ref) { state.jobRef = ref || ''; refs.push(state.jobRef); }\n" +
    "function sleepMs(ms) { delays.push(ms); return Promise.resolve(); }\n" +
    "function squadQuery() { return '&squad=s'; }\n" +
    "function scanCandidates() { return state.cands || []; }\n" +
    "return { progressMarkup, tickProgress, jobPollDelay, waitJob, postJob, resumeJob, fetchDiscoverEphemerals, hashWithWf, PROG, state, SNAPSHOT, delays, toasts, refs, timers, poll };";
  const fakeFetch = async () => {
    const next = queue.shift();
    if (next instanceof Error) throw next;
    if (next && "status" in next && !("state" in next)) return { status: next.status, json: async () => ({}) };
    return { status: 200, json: async () => next ?? { state: "running" } };
  };
  const document = { querySelectorAll: () => opts.elements ?? [] };
  const factory = tabFn(
    "SNAPSHOT", "state", "document", "fetch", "location", "post", "render", "poll", "go", "applySkin", "toast", "setInterval", "clearInterval", "delays", "toasts", "refs", "timers",
    body,
  ) as (...args: unknown[]) => Api;
  const state: Record<string, unknown> = {};
  const snapshot: Record<string, unknown> = { nonce: "n0", readToken: "t", configured: true };
  return factory(
    snapshot, state, document, fakeFetch, { pathname: "/panel" }, opts.post ?? (async () => ({ ok: true })), vi.fn(), vi.fn(), vi.fn(), vi.fn(),
    (text: string, kind: string) => toasts.push([text, kind]),
    () => { timers.set++; return 7; }, () => { timers.cleared++; },
    delays, toasts, refs, timers,
  );
}

describe("progress component", () => {
  it("renders an idle placeholder of the same slot, an indeterminate bar while busy, and a determinate one once steps are known", () => {
    const api = load();
    expect(api.progressMarkup("x", "Working", false)).toBe('<div class="prog" data-prog-idle="x" aria-hidden="true"></div>');
    const busy = api.progressMarkup("x", "Working", true);
    expect(busy).toContain('class="prog on" data-prog="x" role="progressbar" aria-busy="true"');
    expect(busy).toContain("Working · 0s");
    expect(busy).not.toContain("aria-valuenow");
    api.PROG.x!.step = 3;
    api.PROG.x!.of = 4;
    const det = api.progressMarkup("x", "Working", true);
    expect(det).toContain('aria-valuenow="3"');
    expect(det).toContain('style="width:75%"');
    expect(det).toContain("Working 3/4 · 0s");
    expect(api.progressMarkup("x", "Working", false)).toContain("data-prog-idle");
    expect(api.PROG.x).toBeUndefined();
  });

  it("ticks the elapsed seconds and the bar in place, and stops its timer when nothing is shown", () => {
    const el = { attrs: { "data-prog": "x" } as Record<string, string>, label: { textContent: "" }, bar: { className: "", style: { width: "" } } };
    const shown = {
      getAttribute: (k: string) => el.attrs[k],
      setAttribute: (k: string, v: string) => { el.attrs[k] = v; },
      querySelector: (sel: string) => (sel === ".prog-label" ? el.label : el.bar),
    };
    const api = load({ elements: [shown] });
    api.PROG.x = { startedAt: Date.now() - 12_500, step: 1, of: 2, label: "Scanning" };
    api.tickProgress();
    expect(el.label.textContent).toBe("Scanning 1/2 · 12s");
    expect(el.bar.style.width).toBe("50%");
    expect(el.attrs["aria-valuenow"]).toBe("1");
    const idle = load({ elements: [] });
    idle.progressMarkup("y", "x", true);
    expect(idle.timers.set).toBe(1);
    idle.tickProgress();
    expect(idle.timers.cleared).toBe(1);
  });
});

describe("job polling", () => {
  it("backs off from 400ms to a 5s ceiling", () => {
    const api = load();
    expect([0, 1, 2, 3].map(api.jobPollDelay)).toEqual([400, 800, 1200, 1600]);
    expect(api.jobPollDelay(40)).toBe(5000);
  });

  it("polls until the job leaves running, feeding step/of to the progress slot with a growing delay", async () => {
    const api = load({ fetchJobs: [{ state: "running" }, { state: "running", step: 2, of: 5 }, { state: "done", result: { ok: true } }] });
    api.progressMarkup("scan", "Scanning", true);
    const job = await api.waitJob("j1", "scan");
    expect(job.state).toBe("done");
    expect(api.delays).toEqual([400, 800]);
    expect(api.PROG.scan).toMatchObject({ step: 2, of: 5 });
  });

  it("an expired token and a lost gateway are failed jobs, not a hang", async () => {
    expect((await load({ fetchJobs: [{ status: 401 }] }).waitJob("j")).errors[0]).toMatch(/session expired/);
    const lost = load({ fetchJobs: Array.from({ length: 6 }, () => new Error("down")) });
    expect((await lost.waitJob("j")).errors).toEqual(["lost contact with the gateway"]);
    expect(lost.delays).toHaveLength(5);
  });

  it.each([{ status: 500 }, { state: "unexpected" }])("bounds retries on repeated invalid replies %j", async bad => {
    const api = load({ fetchJobs: [...Array(6).fill(bad), { state: "done" }] });
    expect(await api.waitJob("j")).toMatchObject({ state: "failed", resumable: true });
    expect(api.delays).toHaveLength(5);
  });
});

describe("postJob and resume", () => {
  it("restores busy state and per-workflow feedback when a grade job finishes after reload", async () => {
    const args = { workflowId: "plan" };
    const api = load({ fetchJobs: [
      { state: "running", args },
      { state: "done", args, result: { grade: { overallScore: 84, auditorModel: "audit-model" } } },
    ] });
    api.state.jobRef = "job.workflow-grade";
    const pending = api.resumeJob();
    await until(() => !!api.state.workflowGradeUi);
    expect(api.state.workflowGradeUi).toMatchObject({ plan: { busy: true } });
    await pending;
    expect(api.state.workflowGradeUi).toMatchObject({ plan: { busy: false, note: "Scored 84/100 (audit-model)." } });
  });

  it("restores a completed suggestion's feedback and refreshes Workshop after reload", async () => {
    const args = { workflowId: "plan", gradeId: "grade", suggestionId: "improve", decision: "apply" };
    const api = load({ fetchJobs: [{ state: "done", args, result: { kind: "workflow_patch" } }] });
    api.state.jobRef = "job.grade-suggestion";
    api.state.workshop = { html: "old" };
    await api.resumeJob();
    expect(api.state.workflowGradeUi).toMatchObject({ plan: { suggestionBusy: "", note: "Ready for review." } });
    expect(api.state.workshop).toBeNull();
    expect(api.poll).toHaveBeenCalledOnce();
  });
  it("returns the job's result like a synchronous reply: fresh nonce and snapshot applied, hash carries the job meanwhile", async () => {
    const post = vi.fn(async () => ({ ok: true, jobId: "job-1", nonce: "n1" }));
    const api = load({
      post,
      fetchJobs: [{ state: "running" }, { state: "done", result: { ok: true, proposal: { id: "wf" }, nonce: "n2", snapshot: { marker: 1 } } }],
    });
    const outcome = await api.postJob("workflow-propose", { goal: "g" }, "workflow-ask", "drawer");
    expect(post).toHaveBeenCalledWith("/plugins/clawsquads/panel/action", { nonce: "n0", action: "workflow-propose", args: { goal: "g" }, async: true }, "drawer", expect.any(Function));
    expect(outcome).toMatchObject({ ok: true, proposal: { id: "wf" } });
    expect(api.SNAPSHOT).toMatchObject({ nonce: "n2", marker: 1 });
    expect(api.refs).toEqual(["job-1.workflow-propose", ""]);
    expect(api.toasts).toEqual([["Workflow proposal finished.", "ok"]]);
  });

  it("a failed job sets state.errors from its result and notifies", async () => {
    const api = load({
      post: async () => ({ ok: true, jobId: "job-2" }),
      fetchJobs: [{ state: "failed", errors: ["refused"], result: { errors: ["bad reply"], nonce: "n3" } }],
    });
    const outcome = await api.postJob("scan-propose", {}, "scan-ask", "drawer");
    expect(outcome).toMatchObject({ ok: false });
    expect(api.state.errors).toEqual(["bad reply"]);
    expect(api.state.errorsAt).toBe("drawer");
    expect(api.SNAPSHOT.nonce).toBe("n3");
    expect(api.toasts[0]).toEqual(["Skill proposal failed: bad reply", "err"]);
  });

  it("keeps the job's error when the failed action only returned a fresh nonce", async () => {
    const api = load({
      post: async () => ({ ok: true, jobId: "job-2" }),
      fetchJobs: [{ state: "failed", errors: ["The operation was cancelled."], result: { nonce: "n4" } }],
    });
    const outcome = await api.postJob("workflow-propose", {}, "workflow-ask");
    expect(outcome).toEqual({ ok: false, errors: ["The operation was cancelled."], nonce: "n4" });
    expect(api.state.errors).toEqual(outcome?.errors);
    expect(api.toasts).toEqual([["Workflow proposal failed: The operation was cancelled.", "err"]]);
  });

  it("does not wait when the post is refused", async () => {
    const refused = load({ post: async () => ({ ok: false, errors: ["x"] }) });
    expect(await refused.postJob("workflow-start", {}, "s")).toMatchObject({ ok: false });
    expect(refused.delays).toEqual([]);
  });

  it("retains the reference through an expired token and a lost connection, then clears it on recovery", async () => {
    const api = load({
      post: async () => ({ ok: true, jobId: "job-retry" }),
      fetchJobs: [{ status: 401 }, ...Array(6).fill(new Error("down")), { state: "done", result: { proposal: { id: "ready" } } }],
    });
    await api.postJob("workflow-propose", {}, "workflow-ask");
    expect(api.state.jobRef).toBe("job-retry.workflow-propose");
    await api.resumeJob();
    expect(api.state.jobRef).toBe("job-retry.workflow-propose");
    await api.resumeJob();
    expect(api.state.jobRef).toBe("");
    expect(api.state.workflowProposal).toEqual({ id: "ready" });
  });

  it("does not clear a newer job's reload reference when an older poll completes", async () => {
    const api = load({ post: async () => ({ ok: true, jobId: "job-old" }), fetchJobs: [{ state: "done" }] });
    const pending = api.postJob("workflow-start", {}, "wfstart");
    await until(() => api.state.jobRef === "job-old.workflow-start");
    expect(api.state.jobRef).toBe("job-old.workflow-start");
    api.state.jobRef = "job-next.workflow-propose";
    await pending;
    expect(api.state.jobRef).toBe("job-next.workflow-propose");
  });

  it("stops a discarded refinement poll without clearing the same job rejoined by a retry", async () => {
    const api = load({
      post: async () => ({ ok: true, jobId: "shared-job" }),
      fetchJobs: [{ state: "running" }, { state: "done" }],
    });
    api.state.workflowRefineBusy = {};
    const old = api.postJob("workflow-refine", {}, "workflow-ask", "drawer");
    await until(() => api.state.jobRef === "shared-job.workflow-refine");
    api.state.workflowRefineBusy = {};
    expect(await old).toBeNull();
    expect(api.state.jobRef).toBe("shared-job.workflow-refine");
    expect(api.delays).toEqual([]);
  });

  it("after a reload the hash's job id is re-attached and its proposal lands where the synchronous reply would", async () => {
    const api = load({
      fetchJobs: [{ state: "running" }, { state: "done", args: { goal: "g", project: "proj" }, result: { ok: true, proposal: { id: "wf", project: "ignored" }, sessionKey: "agent:a:s", nonce: "n9" } }],
    });
    api.state.jobRef = "job-3.workflow-propose";
    await api.resumeJob();
    expect(api.state.workflowAskBusy).toBe(false);
    expect(api.state.workflowProposal).toEqual({ id: "wf", project: "proj" });
    expect(api.state.workflowSessionKey).toBe("agent:a:s");
    expect(api.refs).toEqual([""]);
    expect(api.toasts.map((t) => t[0])).toEqual(["Workflow proposal finished.", "Workflow proposal is ready to review."]);
  });

  it.each([
    ["?keep=1", "j.workflow-propose"],
    ["?squad=old&keep=1", ""],
  ])("keeps the current squad on reload with query %s and job %s", (query, jobRef) => {
    const location = { hash: "#fight&wf=old", href: "https://example.org/panel" + query + "#fight&wf=old" };
    const history = { replaceState: vi.fn() };
    tabFn("state", "SNAPSHOT", "location", "history", "syncWfHash();")({ jobRef }, { squad: { id: "current" } }, location, history);
    const url = new URL(history.replaceState.mock.calls[0]![2], location.href);
    expect(url.searchParams.get("squad")).toBe("current");
    expect(url.searchParams.get("keep")).toBe("1");
    expect(url.hash).toBe(jobRef ? "#fight&job=j.workflow-propose" : "#fight");
  });

  it.each([
    { id: "different-job" }, { action: "scan-propose" }, { resultSquad: "different-squad" },
  ])("cannot load an unrelated result after a reload with %j", async mismatch => {
    const api = load({ fetchJobs: [{
      state: "done", id: "job", action: "workflow-propose", ...mismatch,
      result: { proposal: { id: "other" }, nonce: "other-nonce", snapshot: { squad: { id: "resultSquad" in mismatch ? mismatch.resultSquad : "current" } } },
    }] });
    api.SNAPSHOT.squad = { id: "current" };
    api.state.jobRef = "job.workflow-propose";
    await api.resumeJob();
    expect(api.state.workflowProposal).toBeUndefined();
    expect(api.state.workflowAskBusy).toBe(false);
    expect(api.SNAPSHOT).toMatchObject({ squad: { id: "current" }, nonce: "n0" });
  });

  it("restores pending approvals and start failures after reattaching to a workflow job", async () => {
    const pendingApprovals = [{ stepId: "signoff", prompt: "Approve the cut?" }];
    const startFailures = [{ stepId: "cut", error: "owner busy" }];
    const api = load({
      fetchJobs: [{ state: "done", args: { workflowId: "media" }, result: { pendingApprovals, startFailures } }],
    });
    api.state.jobRef = "job-w.workflow-start";
    await api.resumeJob();
    expect(api.state.workflowStart).toMatchObject({ media: { busy: false, result: { workflowId: "media", pendingApprovals, startFailures } } });
  });

  it.each(["workflow-start", "workflow-approve"])("blocks repeated clicks during a restored %s and keeps the fresh page snapshot", async action => {
    const args = { workflowId: "media" };
    const api = load({ fetchJobs: [
      { state: "running", args },
      { state: "done", args, result: { engine: "langgraph", status: "needs_approval", threadId: "thread", approvals: [{ stepId: "sign" }], nonce: "old", snapshot: { manifestDigest: "old" } } },
    ] });
    api.SNAPSHOT.manifestDigest = "fresh";
    api.state.jobRef = "job." + action;
    const pending = api.resumeJob();
    await until(() => (api.state.workflowStart as { media?: { busy?: boolean } } | undefined)?.media?.busy === true);
    expect(api.state.workflowStart).toMatchObject({ media: { busy: true } });
    await pending;
    expect(api.state.workflowStart).toMatchObject({ media: { busy: false } });
    expect(api.state.workflowLangGraph).toMatchObject({ media: { result: { threadId: "thread", approvals: [{ stepId: "sign" }] } } });
    expect(api.SNAPSHOT).toMatchObject({ nonce: "n0", manifestDigest: "fresh" });
  });

  it("releases a recovered start after an interrupted poll", async () => {
    const api = load({ fetchJobs: [{ state: "running", args: { workflowId: "media" } }, { status: 401 }] });
    api.state.jobRef = "job.workflow-start";
    await api.resumeJob();
    expect(api.state.workflowStart).toMatchObject({ media: { busy: false, result: null } });
    expect(api.state.jobRef).toBe("job.workflow-start");
  });

  it.each(["workflow-propose", "workflow-refine"])("drops a resumed %s response after switching squads", async action => {
    const api = load({ fetchJobs: [{ state: "done", result: { proposal: { id: "old" }, nonce: "old-nonce" } }] });
    api.SNAPSHOT.squad = { id: "first" };
    api.state.jobRef = "job-old." + action;
    const pending = api.resumeJob();
    api.SNAPSHOT.squad = { id: "second" };
    Object.assign(api.state, { jobRef: "job-next.workflow-propose", workflowAskBusy: true, workflowProposal: { id: "current" } });
    await pending;
    expect(api.state.workflowProposal).toEqual({ id: "current" });
    expect(api.state.workflowAskBusy).toBe(true);
    expect(api.state.jobRef).toBe("job-next.workflow-propose");
    expect(api.SNAPSHOT.nonce).toBe("n0");
  });

  it("restores the goal and selected project when a resumed workflow request fails", async () => {
    const args = { goal: "Ship <demo>", project: "docs" };
    const api = load({ fetchJobs: [{ state: "failed", args, errors: ["interrupted"], result: { sessionKey: "agent:atlas:design-turn" } }] });
    api.state.jobRef = "job-f.workflow-propose";
    await api.resumeJob();
    const snapshot = workflowSnapshot();
    Object.assign(snapshot.manifest as object, { projects: [{ id: "docs", name: "Docs", path: "/docs" }] });
    const editor = loadWorkflowHelpers(snapshot, api.state, vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const markup = editor.renderWorkflowDesign();
    expect(markup).toContain("Ship &lt;demo&gt;</textarea>");
    expect(markup).toContain('<option value="docs" selected>');
    expect(markup).toContain("interrupted");
    expect(markup).toContain("agent:atlas:design-turn");
  });

  it("recovers the edited pending draft and instruction when reattaching to a failed refinement", async () => {
    const workflow = { id: "plan", steps: [{ id: "build", title: "Edited title", runner: "lead" }] };
    const api = load({ fetchJobs: [{
      state: "failed", errors: ["agent interrupted"], result: { sessionKey: "agent:lead:revision" },
      args: { workflow, instruction: "Add a review", stepId: "build", pendingId: "plan", proposalId: "original" },
    }] });
    api.state.jobRef = "job-f.workflow-refine";
    await api.resumeJob();
    expect(api.state).toMatchObject({
      workflowProposal: workflow, workflowPendingId: "plan", workflowPendingRevision: "original",
      workflowSessionKey: "agent:lead:revision",
      workflowFocusStep: "build", workflowRefineDrafts: { build: "Add a review" },
      errors: ["agent interrupted"], errorsAt: "drawer", workflowAskBusy: false,
    });
  });

  it.each(["saved", "pending"])("passes the original %s revision through refinement, reload and retry", async mode => {
    const workflow = workflowFixture();
    const snapshot = {
      ...workflowSnapshot([workflow]), workflowRevisions: { [workflow.id]: "source" },
      workflowProposals: [{ workflow, proposalId: "pending-id" }],
    };
    const args = { workflow, sourceRevision: "source", stepId: "plan", instruction: "Add a check",
      ...(mode === "saved" ? { editing: true } : { pendingId: workflow.id, proposalId: "pending-id" }) };
    const refine = async (state: Record<string, unknown>, first: boolean) => {
      const editor = loadWorkflowHelpers(snapshot, state, vi.fn(), vi.fn(), vi.fn(), vi.fn(), fakeWorkflowDrawerDocument());
      if (first && mode === "pending") editor.reviewPendingWorkflow(workflow.id);
      const postJob = vi.fn().mockResolvedValue({ ok: false, sessionKey: "agent:lead:retry" });
      const doc = { querySelector: () => ({ value: "Add a check" }) };
      const run = tabFn("state", "SNAPSHOT", "document", "workflowProposalFromForm", "postJob", "clearErrors", "render", "go",
        "return function (open) { if (open) openWorkflowEditor('dev-team', 'plan'); return refineWorkflowWithAgent('plan'); };",
      )(state, snapshot, doc, editor.workflowProposalFromForm, postJob, vi.fn(), vi.fn(), vi.fn());
      await run(first && mode === "saved");
      expect(postJob.mock.calls[0][1]).toEqual(args);
      expect(state.workflowSessionKey).toBe("agent:lead:retry");
    };
    await refine({ add: "workflow" }, true);
    const api = load({ fetchJobs: [{ state: "failed", args, errors: ["interrupted"] }] });
    Object.assign(api.SNAPSHOT, snapshot);
    api.state.jobRef = "job.workflow-refine";
    await api.resumeJob();
    await refine(api.state, false);
  });

  it.each(["done", "failed"])("keeps the source revision and fresh page snapshot after a %s refinement", async state => {
    const workflow = { id: "plan", steps: [{ id: "write", title: "Write", runner: "atlas" }] };
    const api = load({ fetchJobs: [{
      state, args: { workflow, editing: true, sourceRevision: "original", instruction: "Tighten" },
      result: { proposal: workflow, nonce: "old", snapshot: { workflowRevisions: { plan: "original" } } },
    }] });
    Object.assign(api.SNAPSHOT, workflowSnapshot([workflow]), { workflowRevisions: { plan: "replacement" } });
    api.state.jobRef = "job-f.workflow-refine";
    await api.resumeJob();
    expect(api.SNAPSHOT).toMatchObject({ nonce: "n1", workflowRevisions: { plan: "replacement" } });
    expect(api.state).toMatchObject({ workflowSourceRevision: "original", workflowEditing: true });
    const post = vi.fn().mockResolvedValue({ ok: true });
    const editor = loadWorkflowHelpers(api.SNAPSHOT, api.state, post, vi.fn(), vi.fn(), vi.fn(), fakeWorkflowDrawerDocument());
    await editor.approveWorkflowProposal();
    expect(post).not.toHaveBeenCalled();
  });

  it.each([false, true])("keeps the reviewed proposal identity when reattaching to a refinement (repairPaths: %s)", async (repairPaths) => {
    const workflow = workflowFixture();
    const api = load({ fetchJobs: [{
      state: "done", args: { workflow, pendingId: workflow.id, proposalId: "original", repairPaths }, result: { proposal: workflow },
    }] });
    Object.assign(api.SNAPSHOT, workflowSnapshot([]));
    api.state.jobRef = "job-f.workflow-refine";
    await api.resumeJob();
    expect(api.state.workflowPendingId).toBe(workflow.id);
    expect(api.state.workflowPendingRevision).toBe("original");
    const post = vi.fn().mockResolvedValue({ ok: false });
    const editor = loadWorkflowHelpers(api.SNAPSHOT, api.state, post, vi.fn(), vi.fn(), vi.fn(), fakeWorkflowDrawerDocument());
    await editor.approveWorkflowProposal();
    expect(post).toHaveBeenCalledWith("/plugins/clawsquads/panel/manifest", expect.objectContaining({
      approvedWorkflow: workflow.id,
      approvedProposalId: "original",
      ...(repairPaths ? { pathRepairSource: workflow } : {}),
    }), "drawer");
  });

  it("Teach posts as a job and a reloaded page re-attaches to it, clears teachBusy and toasts", async () => {
    const post = vi.fn(async () => ({ ok: true, jobId: "job-t", nonce: "n1" }));
    const posted = load({ post, fetchJobs: [{ state: "done", result: { ok: true, skill: "triage", changes: [], nonce: "n2" } }] });
    const outcome = await posted.postJob("workshop-teach", { cardId: "c1" }, "teach", "drawer");
    expect(post).toHaveBeenCalledWith("/plugins/clawsquads/panel/action", { nonce: "n0", action: "workshop-teach", args: { cardId: "c1" }, async: true }, "drawer", expect.any(Function));
    expect(outcome).toMatchObject({ ok: true, skill: "triage" });
    expect(posted.refs).toEqual(["job-t.workshop-teach", ""]);
    expect(posted.toasts).toEqual([["Skill update finished.", "ok"]]);

    const api = load({ fetchJobs: [{ state: "running" }, { state: "done", result: { ok: true, nonce: "n9" } }] });
    api.state.jobRef = "job-t2.workshop-teach";
    await api.resumeJob();
    expect(api.state.teachBusy).toBe(false);
    expect(api.refs).toEqual([""]);
    expect(api.toasts.map((t) => t[0])).toEqual(["Skill update finished."]);
  });

  it("a Discover scan that finishes in this page raises the same toast a resumed one does", async () => {
    const api = load({ fetchJobs: [{ jobId: "j9" } as unknown as Job, { state: "done", result: { candidates: [{ name: "c" }], unscanned: [] } }] });
    await api.fetchDiscoverEphemerals();
    expect(api.state.discover).toEqual([{ name: "c" }]);
    expect(api.refs).toEqual(["j9.scan-ephemerals", ""]);
    expect(api.toasts).toEqual([["Discover scan finished.", "ok"]]);
  });

  it("the hash keeps &job= beside &wf=, and drops it once the job is forgotten", () => {
    const api = load();
    api.state.wf = "build";
    api.state.jobRef = "j.workflow-propose";
    expect(api.hashWithWf("#cabinet")).toBe("#cabinet&wf=build&job=j.workflow-propose");
    expect(api.hashWithWf("#cabinet&wf=old&job=old.x")).toBe("#cabinet&wf=build&job=j.workflow-propose");
    api.state.jobRef = "";
    expect(api.hashWithWf("#cabinet&job=old.x")).toBe("#cabinet&wf=build");
  });
});
