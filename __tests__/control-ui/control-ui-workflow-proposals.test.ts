// The tab's side of an agent-submitted workflow proposal: the page snapshot and the live poll carry
// the squad's pending proposals, Approve (the manifest route with approvedWorkflow) retires the
// pending entry only after the manifest write succeeds, and workflow-reject removes one.
import { mkdtempSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import type { LiveData } from "../../src/control-ui/data/live-data.js";
import { hostPort } from "../../src/host/host.js";
import type { WorkboardCardRecord } from "../../src/host/host-port.js";
import { PANEL_ACTION_PATH, PANEL_MANIFEST_PATH, PANEL_PATH, registerControlUiPanel } from "../../src/control-ui/register.js";
import type { ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { openLedger } from "../../src/ledger/store.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { manifestReadDigest, rememberManifestRead } from "../../src/manifest/squad-manifest-file.js";
import { workflowRevision } from "../../src/workflow/workflow-run.js";
import { createWorkflowProposalStore, type WorkflowProposalStore } from "../../src/workflow/workflow-proposals.js";
import { createStaticRegistry } from "../helpers/static-registry.js";
import { res } from "../helpers/route-response.js";
import { loadWorkflowHelpers, type WorkflowFixture } from "../helpers/workflow-runtime.js";
import { baseWorkflowState, fakeWorkflowDrawerDocument, workflowFixture, workflowSnapshot, workflowStep } from "../helpers/panel-app-runtime.js";
import { loadTab } from "../helpers/tab-script.js";

type RouteParams = { path: string; auth: string; handler: Function };

function squad(): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: "/srv/squads/alpha/shared",
    privateRoot: "/srv/squads/alpha/private",
    coordinator: { id: "member-one", role: "planner" },
    specialists: [{ id: "member-two", domain: "delivery" }],
    ephemerals: [{ id: "scout", purpose: "read-only survey" }],
  });
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.manifest;
}

const host: ClawCommandRunner = async (args) => {
  if (args[0] === "agents") return { code: 0, stdout: "[]", stderr: "" };
  if (args[0] === "models") return { code: 0, stdout: JSON.stringify({ models: [{ key: "acme/one", available: true }] }), stderr: "" };
  if (args[0] === "config" && args[1] === "get" && args[2] === "agents.entries") return { code: 0, stdout: "{}", stderr: "" };
  if (args[0] === "config" && args[1] === "get" && args[2] === "plugins.entries.clawsquads.hooks") return { code: 0, stdout: '{"allowConversationAccess":true}', stderr: "" };
  return { code: 1, stdout: "", stderr: "unexpected" };
};

const flow = {
  id: "career-hunt",
  name: "Career hunt",
  steps: [
    { id: "scan", title: "Scan listings", runner: "member-two" },
    { id: "draft", title: "Draft applications", runner: "member-one", needs: ["scan"] },
  ],
};

function setup(overrides: {
  writeManifest?: (file: string, manifest: SquadManifest) => Promise<void>;
  boardCards?: WorkboardCardRecord[];
  memberWorkspace?: string;
} = {}) {
  const routes: RouteParams[] = [];
  const api = {
    registerHttpRoute: (params: RouteParams) => routes.push(params),
    on: () => {},
    session: { controls: { registerControlUiDescriptor: () => {} } },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  } as unknown as OpenClawPluginApi;
  const m = squad();
  const ledger = openLedger(":memory:");
  const manifestPath = path.join(mkdtempSync(path.join(os.tmpdir(), "wf-squad-")), "squad.json");
  const store: WorkflowProposalStore = createWorkflowProposalStore(mkdtempSync(path.join(os.tmpdir(), "wf-pending-")), undefined, ledger);
  const hostAdapter = hostPort(host);
  registerControlUiPanel(api, {
    registry: createStaticRegistry([{ id: "squad-alpha", path: manifestPath, manifest: m }]),
    run: host,
    ...(overrides.memberWorkspace ? { hostConfig: { agents: { entries: { [m.coordinator.id]: { workspace: overrides.memberWorkspace } } } } } : {}),
    ...(overrides.boardCards ? {
      host: { ...hostAdapter, workboard: { ...hostAdapter.workboard, listCards: async () => ({ ok: true, value: overrides.boardCards! }) } },
    } : {}),
    ledger,
    lastSquadPath: path.join(mkdtempSync(path.join(os.tmpdir(), "wf-last-")), "last.json"),
    workflowProposals: store,
    archetypes: async () => [],
    getLive: async () => ({ at: 1, gateway: { ok: true, data: {}, ms: 0 }, cards: { ok: false, reason: "off", ms: 0 }, usage: { ok: true, data: {}, ms: 0 } }) as LiveData,
    prewarm: false,
    writeManifest: overrides.writeManifest ?? ((file, manifest) => writeFile(file, JSON.stringify(manifest))),
  });
  const route = (p: string) => routes.find((r) => r.path === p)!;
  return { m, store, ledger, manifestPath, get: route(PANEL_PATH), manifestRoute: route(PANEL_MANIFEST_PATH), action: route(PANEL_ACTION_PATH) };
}

function post(url: string, body: unknown) {
  return {
    url,
    method: "POST",
    headers: {},
    [Symbol.asyncIterator]: async function* () {
      yield Buffer.from(JSON.stringify(body));
    },
  };
}
async function loadPage(get: RouteParams) {
  const r = res();
  await get.handler({ url: PANEL_PATH, method: "GET", headers: {} }, r.io);
  return JSON.parse(r.out.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!) as Record<string, any>;
}

describe("pending workflow proposals in the tab", () => {
  it.each(["blocked", "done"])("only switches boards once existing cards are settled (%s)", async (status) => {
    const writeManifest = vi.fn(async () => {});
    const { get, m, manifestRoute } = setup({ writeManifest, boardCards: [{ id: "card-one", status }] });
    const page = await loadPage(get);
    const r = res();
    await manifestRoute.handler(post(PANEL_MANIFEST_PATH, {
      nonce: page.nonce, squad: m.id, manifest: { ...m, board: { adapter: "internal" } },
    }), r.io);
    expect(r.out.statusCode).toBe(status === "done" ? 200 : 409);
    expect(writeManifest).toHaveBeenCalledTimes(status === "done" ? 1 : 0);
  });

  it("the page snapshot carries the squad's pending proposals with who and when", async () => {
    const { get, store, m } = setup();
    expect((await loadPage(get)).workflowProposals).toEqual([]);
    const stored = await store.put(m.id, flow as never, "member-one");
    const snapshot = await loadPage(get);
    expect(snapshot.workflowProposals).toHaveLength(1);
    expect(snapshot.workflowProposals[0].proposalId).toEqual(expect.any(String));
    expect(snapshot.workflowProposals[0]).toMatchObject({ submittedBy: "member-one", submittedAt: stored.ok ? stored.entry.submittedAt : "", errors: [] });
    expect(snapshot.workflowProposals[0].workflow.id).toBe("career-hunt");
  });

  it("a pending proposal whose runner no longer exists carries the validation error", async () => {
    const { get, store, m } = setup();
    await store.put(m.id, { ...flow, steps: [{ id: "scan", title: "Scan", runner: "member-gone" }] } as never, "member-one");
    const snapshot = await loadPage(get);
    expect(snapshot.workflowProposals[0].errors.join(" ")).toMatch(/step "scan" runner: "member-gone" is not a standing member/);
  });

  it("the live poll carries pending proposals submitted after the page loaded", async () => {
    const { get, store, m } = setup();
    const page = await loadPage(get);
    await store.put(m.id, flow as never, "member-one");
    const r = res();
    await get.handler({ url: `${PANEL_PATH}?live=1&token=${encodeURIComponent(page.readToken)}`, method: "GET", headers: {} }, r.io);
    expect(r.out.statusCode).toBe(200);
    expect(JSON.parse(r.out.body).workflowProposals[0]).toMatchObject({ workflow: { id: "career-hunt" }, proposalId: expect.any(String) });
  });

  it("Approve removes the pending entry after the manifest write succeeds", async () => {
    const { get, store, manifestRoute, m } = setup();
    await store.put(m.id, flow as never, "member-one");
    const page = await loadPage(get);
    const r = res();
    await manifestRoute.handler(post(PANEL_MANIFEST_PATH, { nonce: page.nonce, squad: "squad-alpha", manifest: { ...m, workflows: [flow] }, approvedWorkflow: "career-hunt", approvedProposalId: page.workflowProposals[0].proposalId }), r.io);
    expect(r.out.statusCode).toBe(200);
    expect(await store.list(m.id)).toEqual([]);
    expect(JSON.parse(r.out.body).snapshot.workflowProposals).toEqual([]);
  });

  it("Approve saves and retires the proposal without writing into member workspaces", async () => {
    const workspace = mkdtempSync(path.join(os.tmpdir(), "wf-member-"));
    try {
      await writeFile(path.join(workspace, "skills"), "");
      const { get, store, manifestRoute, manifestPath, m, ledger } = setup({ memberWorkspace: workspace });
      try {
        await store.put(m.id, flow, "member-one");
        const page = await loadPage(get);
        const response = res();
        await manifestRoute.handler(post(PANEL_MANIFEST_PATH, {
          nonce: page.nonce, squad: m.id, manifest: { ...m, workflows: [flow] },
          approvedWorkflow: flow.id, approvedProposalId: page.workflowProposals[0].proposalId,
        }), response.io);

        expect(response.out.statusCode).toBe(200);
        const body = JSON.parse(response.out.body);
        expect(body).toMatchObject({
          ok: true,
          snapshot: { workflowProposals: [] },
        });
        expect(body.warnings).toBeUndefined();
        expect(await store.list(m.id)).toEqual([]);
        expect(JSON.parse(await readFile(manifestPath, "utf8")).workflows).toMatchObject([flow]);
        expect(await readFile(path.join(workspace, "skills"), "utf8")).toBe("");
      } finally {
        ledger.close();
      }
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it.each([
    { steps: [], reason: /at least one step/ },
    { steps: [{ ...flow.steps[0]!, runner: "scout" }], reason: /ephemeral profile/ },
  ])("revalidates edited steps on approval for $reason", async ({ steps, reason }) => {
    const writeManifest = vi.fn(async () => {});
    const { get, store, manifestRoute, m } = setup({ writeManifest });
    await store.put(m.id, flow, "member-one");
    const page = await loadPage(get);
    const r = res();
    await manifestRoute.handler(post(PANEL_MANIFEST_PATH, {
      nonce: page.nonce, squad: m.id, manifest: { ...m, workflows: [{ ...flow, steps }] },
      approvedWorkflow: flow.id, approvedProposalId: page.workflowProposals[0].proposalId,
    }), r.io);
    expect(r.out.statusCode).toBe(422);
    expect(JSON.parse(r.out.body).errors.join(" ")).toMatch(reason);
    expect(writeManifest).not.toHaveBeenCalled();
    expect(await store.list(m.id)).toMatchObject([{ workflow: flow }]);
  });

  it.each([false, true])("verifies the operator's edited workflow before retiring it (superseded: %s)", async superseded => {
    const { get, store, manifestRoute, m } = setup({ writeManifest: async (file, manifest) => {
      await writeFile(file, JSON.stringify(superseded ? { ...manifest, workflows: [flow] } : manifest));
    } });
    await store.put(m.id, flow, "member-one");
    const page = await loadPage(get);
    const r = res();
    await manifestRoute.handler(post(PANEL_MANIFEST_PATH, {
      nonce: page.nonce, squad: m.id, manifest: { ...m, workflows: [{ ...flow, name: "Edited" }] },
      approvedWorkflow: flow.id, approvedProposalId: page.workflowProposals[0].proposalId,
    }), r.io);
    expect(r.out.statusCode).toBe(superseded ? 409 : 200);
    expect(await store.list(m.id)).toHaveLength(superseded ? 1 : 0);
  });

  it.each(["exact", "superseded", "edited", "changed on disk", "unrelated edit"])("handles an audit cleanup retry with %s content", async kind => {
    const writeManifest = vi.fn(async () => {});
    const { m, store, ledger, manifestPath, get, manifestRoute } = setup({ writeManifest });
    const draft = { ...flow, name: "Reviewed revision" };
    const newer = { ...flow, name: "Later operator revision" };
    m.workflows = [kind === "superseded" ? newer : draft];
    rememberManifestRead(m, JSON.stringify(m));
    await writeFile(manifestPath, JSON.stringify(m));
    const source = { gradeId: "grade", suggestionId: "review", sourceRevision: workflowRevision(flow) };
    const dim = { score: 80, rationale: "Reviewed" };
    ledger.recordWorkflowGrade!({
      id: source.gradeId, squad: m.id, workflow: flow.id, runNumber: 1, trigger: "on-demand",
      auditorModel: "test/reviewer", auditorProvider: "test", impartiality: "operator-override",
      scoredAt: 1000, overallScore: 80, summary: "Review",
      rubric: { quality: dim, completeness: dim, efficiency: dim, adherence: dim, reliability: dim },
      metrics: {
        revision: source.sourceRevision, tasks: 1, completed: 1, failed: 0, firstPass: 1, sentBack: 0,
        tokens: 20, inputTokens: 10, outputTokens: 10, cost: null, durationMs: 100, toolCalls: 1, denials: 0, successRatePct: 100,
      },
      findings: [], suggestions: [{ id: source.suggestionId, kind: "workflow_patch", target: flow.id, summary: "Rename", rationale: "Clarify", status: "pending" }],
    });
    const stored = await store.put(m.id, draft, undefined, source);
    expect(stored.ok).toBe(true);
    const page = await loadPage(get);
    if (kind === "changed on disk") await writeFile(manifestPath, JSON.stringify({ ...m, workflows: [newer] }));
    const r = res();
    await manifestRoute.handler(post(PANEL_MANIFEST_PATH, {
      nonce: page.nonce, squad: m.id, baseDigest: manifestReadDigest(m),
      manifest: { ...m, ...(kind === "unrelated edit" ? { name: "New squad name" } : {}), workflows: [kind === "edited" ? newer : draft] },
      approvedWorkflow: flow.id, approvedProposalId: page.workflowProposals[0].proposalId,
    }), r.io);
    expect(r.out.statusCode).toBe(kind === "exact" ? 200 : 409);
    expect(writeManifest).not.toHaveBeenCalled();
    expect(await store.list(m.id)).toHaveLength(kind === "exact" ? 0 : 1);
    expect(ledger.getWorkflowGrade!(source.gradeId)?.suggestions[0]?.status).toBe(kind === "exact" ? "applied" : "proposed");
    if (kind === "exact") expect(JSON.parse(r.out.body).snapshot.manifestDigest).toBe(manifestReadDigest(m));
  });

  it("reports a saved workflow separately from a failed pending cleanup", async () => {
    const { get, store, manifestRoute, m } = setup();
    await store.put(m.id, flow, "member-one");
    const page = await loadPage(get);
    vi.spyOn(store, "remove").mockRejectedValueOnce(new Error("disk full"));
    const r = res();
    await manifestRoute.handler(post(PANEL_MANIFEST_PATH, {
      nonce: page.nonce, squad: m.id, manifest: { ...m, workflows: [flow] },
      approvedWorkflow: flow.id, approvedProposalId: page.workflowProposals[0].proposalId,
    }), r.io);
    expect(r.out.statusCode).toBe(409);
    expect(JSON.parse(r.out.body).errors[0]).toContain("Manifest written");
    expect(await store.list(m.id)).toHaveLength(1);
  });

  it("a failed manifest write leaves the proposal pending", async () => {
    const { get, store, manifestRoute, m } = setup({ writeManifest: async () => { throw new Error("disk full"); } });
    await store.put(m.id, flow as never, "member-one");
    const page = await loadPage(get);
    const r = res();
    await manifestRoute.handler(post(PANEL_MANIFEST_PATH, { nonce: page.nonce, squad: "squad-alpha", manifest: { ...m, workflows: [flow] }, approvedWorkflow: "career-hunt", approvedProposalId: page.workflowProposals[0].proposalId }), r.io);
    expect(r.out.statusCode).toBe(500);
    expect((await store.list(m.id)).map((e) => e.workflow.id)).toEqual(["career-hunt"]);
  });

  it.each(["stale", "missing"])("rejects a %s submission ID before writing a manifest or dismissing a replacement", async kind => {
    const writeManifest = vi.fn(async () => {});
    const { get, store, manifestRoute, action, m } = setup({ writeManifest });
    await store.put(m.id, flow, "member-one");
    const page = await loadPage(get);
    const proposalId = kind === "stale" ? page.workflowProposals[0].proposalId : undefined;
    const replacement = { ...flow, name: "Revised workflow" };
    await store.put(m.id, replacement, "member-one");
    const approve = res();
    await manifestRoute.handler(post(PANEL_MANIFEST_PATH, {
      nonce: page.nonce, squad: m.id, manifest: { ...m, workflows: [flow] },
      approvedWorkflow: flow.id, approvedProposalId: proposalId,
    }), approve.io);
    expect(approve.out.statusCode).toBe(409);
    expect(writeManifest).not.toHaveBeenCalled();
    const reject = res();
    await action.handler(post(PANEL_ACTION_PATH, {
      nonce: JSON.parse(approve.out.body).nonce, squad: m.id,
      action: "workflow-reject", args: { workflowId: flow.id, proposalId },
    }), reject.io);
    expect(reject.out.statusCode).toBe(422);
    expect(await store.list(m.id)).toMatchObject([{ workflow: replacement }]);
  });

  it("keeps a replacement submitted while the reviewed manifest is being written", async () => {
    const replacement = { ...flow, name: "Revised workflow" };
    const { get, store, manifestRoute, m } = setup({
      writeManifest: async (file, manifest) => {
        await writeFile(file, JSON.stringify(manifest));
        await store.put(m.id, replacement, "member-two");
      },
    });
    await store.put(m.id, flow, "member-one");
    const page = await loadPage(get);
    const r = res();
    await manifestRoute.handler(post(PANEL_MANIFEST_PATH, {
      nonce: page.nonce, squad: m.id, manifest: { ...m, workflows: [flow] },
      approvedWorkflow: flow.id, approvedProposalId: page.workflowProposals[0].proposalId,
    }), r.io);
    expect(r.out.statusCode).toBe(409);
    expect(JSON.parse(r.out.body).errors[0]).toContain("Manifest written");
    expect(await store.list(m.id)).toMatchObject([{ workflow: replacement, submittedBy: "member-two" }]);
  });

  it("a manifest edit without approvedWorkflow leaves pending proposals alone", async () => {
    const { get, store, manifestRoute, m } = setup();
    await store.put(m.id, flow as never, "member-one");
    const page = await loadPage(get);
    const r = res();
    await manifestRoute.handler(post(PANEL_MANIFEST_PATH, { nonce: page.nonce, squad: "squad-alpha", manifest: { ...m, workflows: [flow] } }), r.io);
    expect(r.out.statusCode).toBe(200);
    expect((await store.list(m.id)).map((e) => e.workflow.id)).toEqual(["career-hunt"]);
  });

  it("workflow-reject removes the pending entry and never touches the manifest", async () => {
    const writeManifest = vi.fn(async () => {});
    const { get, store, action, m } = setup({ writeManifest });
    await store.put(m.id, flow as never, "member-one");
    const page = await loadPage(get);
    const r = res();
    await action.handler(post(PANEL_ACTION_PATH, { nonce: page.nonce, squad: "squad-alpha", action: "workflow-reject", args: { workflowId: "career-hunt", proposalId: page.workflowProposals[0].proposalId } }), r.io);
    expect(r.out.statusCode).toBe(200);
    expect(JSON.parse(r.out.body).snapshot.workflowProposals).toEqual([]);
    expect(await store.list(m.id)).toEqual([]);
    expect(writeManifest).not.toHaveBeenCalled();
  });

  it("workflow-reject on an id that is not pending is refused", async () => {
    const { get, action } = setup();
    const page = await loadPage(get);
    const r = res();
    await action.handler(post(PANEL_ACTION_PATH, { nonce: page.nonce, squad: "squad-alpha", action: "workflow-reject", args: { workflowId: "nope", proposalId: "stale" } }), r.io);
    expect(r.out.statusCode).toBe(422);
    expect(JSON.parse(r.out.body).errors[0]).toMatch(/no pending workflow proposal "nope"/);
  });
});

describe("in-place workflow updates in the proposal UI", () => {
  it("renders Target workflow selector when workflows exist, preserves selection, and sends targetWorkflowId", async () => {
    const existing = workflowFixture({ id: "billing", name: "Billing flow" });
    const snapshot = workflowSnapshot([existing]);
    const state = baseWorkflowState({ workflowAskDraft: { goal: "Update billing", targetWorkflowId: "billing" } });
    const postMock = vi.fn().mockResolvedValue({ ok: true, proposal: { ...existing, steps: [...existing.steps, workflowStep("verify", "Verify", "atlas")] } });
    const doc = {
      ...(fakeWorkflowDrawerDocument({ goal: "Update billing" }) as Record<string, unknown>),
      querySelector: (selector: string) => {
        if (selector === '#drawer [data-f="goal"]') return { value: "Update billing" };
        if (selector === '#drawer [data-f="wfTarget"]') return { value: "billing" };
        return null;
      },
    };
    const api = loadWorkflowHelpers(snapshot, state, postMock, vi.fn(), vi.fn(), vi.fn(), doc) as ReturnType<typeof loadWorkflowHelpers> & {
      applyProposedWorkflowDraft: (proposal: WorkflowFixture, opts?: { project?: string; targetWorkflowId?: string; sourceRevision?: string }) => void;
    };

    const designHtml = api.renderWorkflowDesign();
    expect(designHtml).toContain('data-f="wfTarget"');
    expect(designHtml).toContain('<option value="">Auto (update matching workflow or create new)</option>');
    expect(designHtml).toContain('<option value="billing" selected>Update existing: Billing flow (2 steps)</option>');
    expect(designHtml).toContain('<option value="__new__">Create a separate new workflow</option>');

    expect(api.renderWorkflowDesign.call(null)).toContain('value="billing" selected');
    expect(loadWorkflowHelpers(workflowSnapshot([]), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn()).renderWorkflowDesign()).not.toContain('data-f="wfTarget"');

    await api.askWorkflowPropose();
    expect(postMock).toHaveBeenCalledWith("/plugins/clawsquads/panel/action", {
      nonce: "n1",
      action: "workflow-propose",
      args: { goal: "Update billing", targetWorkflowId: "billing" },
    });
    expect((state.workflowProposal as WorkflowFixture).id).toBe("billing");
    expect(state.workflowEditing).toBe(true);
  });

  it("applyProposedWorkflowDraft updates in place by default and creates a new ID only for __new__", async () => {
    const existing = { ...workflowFixture({ id: "billing", name: "Billing flow", project: "core", engine: "workboard" }), dir: "runs/billing" };
    const snapshot = { ...workflowSnapshot([existing]), workflowRevisions: { billing: "rev-billing" } };
    const state = baseWorkflowState();
    const postMock = vi.fn().mockResolvedValue({ ok: true });
    const api = loadWorkflowHelpers(snapshot, state, postMock, vi.fn(), vi.fn(), vi.fn(), fakeWorkflowDrawerDocument()) as ReturnType<typeof loadWorkflowHelpers> & {
      applyProposedWorkflowDraft: (proposal: WorkflowFixture, opts?: { project?: string; targetWorkflowId?: string; sourceRevision?: string }) => void;
    };

    const inPlace = workflowFixture({
      id: "billing",
      name: "Billing flow v2",
      steps: [workflowStep("plan", "Plan the schema", "atlas"), workflowStep("audit", "Audit billing", "vale")],
    });
    delete inPlace.project;
    api.applyProposedWorkflowDraft(inPlace, { sourceRevision: "rev-billing" });
    expect(inPlace.id).toBe("billing");
    expect(inPlace.project).toBe("core");
    expect((inPlace as WorkflowFixture & { dir?: string }).dir).toBe("runs/billing");
    expect(inPlace.engine).toBe("workboard");
    expect(state.workflowEditing).toBe(true);
    expect(state.workflowSourceRevision).toBe("rev-billing");

    const reviewHtml = api.renderWorkflowProposalReview();
    expect(reviewHtml).toContain('Updating existing workflow "Billing flow" (billing) in place · +1 added · 1 kept');

    await api.approveWorkflowProposal();
    const savedManifest = postMock.mock.calls[0]![1] as { manifest: { workflows: WorkflowFixture[] } };
    expect(savedManifest.manifest.workflows.map((w) => w.id)).toEqual(["billing"]);

    const separate = workflowFixture({ id: "billing", name: "Billing fork" });
    api.applyProposedWorkflowDraft(separate, { targetWorkflowId: "__new__" });
    expect(separate.id).toBe("billing-2");
    expect(state.workflowEditing).toBe(false);
    expect(state.workflowSourceRevision).toBeNull();
  });

  it("wires workshop [data-ws-draft] and resumeJob recovery for workflow-repair-paths and workshop-item-draft", async () => {
    const existing = workflowFixture({ id: "billing", name: "Billing flow" });
    const revised = { ...existing, name: "Billing flow revised", steps: [...existing.steps, workflowStep("check", "Check", "atlas")] };
    const snap = { ...workflowSnapshot([existing]), workflowRevisions: { billing: "rev-1" } };

    // 1) Workshop [data-ws-draft] click -> workshop-item-draft -> review drawer
    const goesWs: string[] = [];
    const wsTab = loadTab({
      SNAPSHOT: snap,
      state: {
        view: "#workshop",
        workshop: { squad: "squad-x", html: '<button type="button" data-ws-draft="sig-1">Draft revision</button>', loading: false, error: "" },
      },
      go: (h: string) => { goesWs.push(h); },
      render: vi.fn(),
      post: vi.fn().mockResolvedValue({
        ok: true,
        proposal: structuredClone(revised),
        sourceRevision: "rev-1",
        signalId: "sig-1",
        sessionKey: "agent:atlas:ws-draft",
      }),
    }, { plainJobs: true }) as unknown as {
      state: Record<string, unknown>;
      document: Document;
      post: ReturnType<typeof vi.fn>;
    };
    const btn = wsTab.document.createElement("button");
    btn.setAttribute("data-ws-draft", "sig-1");
    wsTab.document.body.append(btn);
    btn.click();
    await new Promise((r) => setTimeout(r, 0));

    expect(wsTab.post).toHaveBeenCalledWith("/plugins/clawsquads/panel/action", {
      nonce: "n1",
      action: "workshop-item-draft",
      args: { id: "sig-1" },
    });
    expect(wsTab.state.workflowProposal).toMatchObject({ id: "billing", name: "Billing flow revised" });
    expect(wsTab.state.workflowEditing).toBe(true);
    expect(wsTab.state.workflowSourceRevision).toBe("rev-1");
    expect(wsTab.state.workflowSessionKey).toBe("agent:atlas:ws-draft");
    expect(goesWs).toEqual(["#workflows/add=workflow"]);

    // 2) resumeJob recovery for workflow-repair-paths and workshop-item-draft
    for (const [action, sessionKey] of [["workflow-repair-paths", "agent:atlas:repair"], ["workshop-item-draft", "agent:atlas:draft"]] as const) {
      const goesResume: string[] = [];
      const tab = loadTab({
        SNAPSHOT: snap,
        state: { view: "#select", jobRef: "job-1." + action },
        go: (h: string) => { goesResume.push(h); },
        render: vi.fn(),
        toast: vi.fn(),
        fetch: async () => Response.json({
          state: "done",
          id: "job-1",
          action,
          args: action === "workflow-repair-paths" ? { workflowId: "billing" } : { id: "sig-1" },
          result: { proposal: structuredClone(revised), sourceRevision: "rev-1", sessionKey },
        }),
      }) as unknown as {
        state: Record<string, unknown>;
        resumeJob: () => Promise<void>;
      };
      await tab.resumeJob();
      expect(tab.state.workflowProposal).toMatchObject({ id: "billing", name: "Billing flow revised" });
      expect(tab.state.workflowEditing).toBe(true);
      expect(tab.state.workflowSourceRevision).toBe("rev-1");
      expect(tab.state.workflowSessionKey).toBe(sessionKey);
      expect(goesResume).toEqual(["#workflows/add=workflow"]);
    }
  });
});
