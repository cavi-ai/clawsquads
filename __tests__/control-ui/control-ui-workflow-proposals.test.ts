// The tab's side of an agent-submitted workflow proposal: the page snapshot and the live poll carry
// the squad's pending proposals, Approve (the manifest route with approvedWorkflow) retires the
// pending entry only after the manifest write succeeds, and workflow-reject removes one.
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import type { LiveData } from "../../src/control-ui/data/live-data.js";
import { PANEL_ACTION_PATH, PANEL_MANIFEST_PATH, PANEL_PATH, registerControlUiPanel } from "../../src/control-ui/register.js";
import type { ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { openLedger } from "../../src/ledger/store.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { createWorkflowProposalStore, type WorkflowProposalStore } from "../../src/workflow/workflow-proposals.js";
import { createStaticRegistry } from "../helpers/static-registry.js";
import { res } from "../helpers/route-response.js";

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

function setup(overrides: { writeManifest?: () => Promise<void> } = {}) {
  const routes: RouteParams[] = [];
  const api = {
    registerHttpRoute: (params: RouteParams) => routes.push(params),
    on: () => {},
    session: { controls: { registerControlUiDescriptor: () => {} } },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  } as unknown as OpenClawPluginApi;
  const m = squad();
  const store: WorkflowProposalStore = createWorkflowProposalStore(mkdtempSync(path.join(os.tmpdir(), "wf-pending-")));
  registerControlUiPanel(api, {
    registry: createStaticRegistry([{ id: "squad-alpha", path: "/srv/squads/squad-alpha/squad.json", manifest: m }]),
    run: host,
    ledger: openLedger(":memory:"),
    lastSquadPath: path.join(mkdtempSync(path.join(os.tmpdir(), "wf-last-")), "last.json"),
    workflowProposals: store,
    archetypes: async () => [],
    getLive: async () => ({ at: 1, gateway: { ok: true, data: {}, ms: 0 }, cards: { ok: false, reason: "off", ms: 0 }, usage: { ok: true, data: {}, ms: 0 } }) as LiveData,
    prewarm: false,
    writeManifest: overrides.writeManifest ?? (async () => {}),
  });
  const route = (p: string) => routes.find((r) => r.path === p)!;
  return { m, store, get: route(PANEL_PATH), manifestRoute: route(PANEL_MANIFEST_PATH), action: route(PANEL_ACTION_PATH) };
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
      writeManifest: async () => { await store.put(m.id, replacement, "member-two"); },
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
