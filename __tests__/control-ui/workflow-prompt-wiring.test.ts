// Live OpenClaw approval prompts can only be resolved through the authenticated Control UI panel
// action route (`action-handler.ts`), never bypassed through the `operator.write` gateway RPC or
// `panel.approveWorkflow`. The plugin manifest's `dashboard.design` verb describes the `session`
// object its handler authorizes.
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "../../api.js";
import { buildLiveData } from "../../src/control-ui/data/live-data.js";
import { registerSquadGatewayMethods, type SquadGatewayMethodDeps } from "../../src/control-ui/gateway-methods.js";
import { registerControlUiPanel } from "../../src/control-ui/register.js";
import { cliGitPort } from "../../src/host/git-port.js";
import type { Ledger } from "../../src/ledger/store.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { bindingFor } from "../../src/notifications.js";
import { createInternalBoardPort } from "../../src/workboard/adapters/index.js";
import { mergeCardBranch } from "../../src/workboard/branch-review.js";
import { loadDirectWorkflowRun } from "../../src/workflow/direct/direct-runner.js";
import { workflowLinkOfCard } from "../../src/workflow/workflow-card-link.js";
import type { PendingWorkflowApproval } from "../../src/workflow/workflow-run.js";
import { testLedger } from "../helpers/live-data-fixtures.js";
import { createStaticRegistry } from "../helpers/static-registry.js";
import { makeRepo, removeAll } from "../host/git-repo.js";

const tempRoots: string[] = [];
afterEach(async () => {
  while (tempRoots.length) await fs.rm(tempRoots.pop()!, { recursive: true, force: true });
});

function squad(id: string): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1, id, name: "Release Desk",
    sharedDir: `/tmp/${id}/shared`, privateRoot: `/tmp/${id}/private`, sharedMount: "/squad",
    coordinator: { id: `${id}-lead`, role: "lead" },
    specialists: [{ id: `${id}-writer`, role: "writer", domain: "copy" }],
    ephemerals: [], sandbox: { enabled: false },
    workflows: [{
      id: "ship", name: "Ship", engine: "direct",
      steps: [{ id: "gate", title: "Approve the release", runner: `${id}-lead`, approval: { prompt: "Ship it?" } }],
    }],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

type Respond = (ok: boolean, payload?: unknown, error?: { code: string; message: string }) => void;
type Authority = (target: unknown, fn: (entry: { sessionId: string; lifecycleRevision?: string | number | null }) => unknown) => Promise<unknown>;
type Handler = (ctx: { params?: Record<string, unknown>; respond: Respond; withSessionTurnAuthority?: Authority }) => unknown;

function capturingApi() {
  const methods = new Map<string, Handler>();
  const api = {
    registerGatewayMethod: (name: string, handler: Handler) => methods.set(name, handler),
    registerHttpRoute: () => {},
    on: () => {},
    session: { controls: { registerControlUiDescriptor: () => {} } },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  } as unknown as OpenClawPluginApi;
  async function call(name: string, params: Record<string, unknown>, authority?: Authority) {
    const handler = methods.get(name);
    if (!handler) throw new Error(`missing gateway method ${name}`);
    let answer: { ok: boolean; payload?: unknown; error?: { code: string; message: string } } | undefined;
    await handler({ params, withSessionTurnAuthority: authority, respond: (ok, payload, error) => { answer = { ok, payload, error }; } });
    return answer!;
  }
  return { api, call };
}

const hostRun = async (args: string[]) => {
  if (args[0] === "agents") return { code: 0, stdout: "[]", stderr: "" };
  if (args.includes("list")) return { code: 0, stdout: JSON.stringify({ cards: [] }), stderr: "" };
  return { code: 0, stdout: JSON.stringify({ id: "card-1" }), stderr: "" };
};

function gatewayDeps(manifest: SquadManifest, ledger: Ledger, extra: Partial<SquadGatewayMethodDeps> = {}): SquadGatewayMethodDeps {
  return {
    registry: createStaticRegistry([{ id: manifest.id, path: `/tmp/${manifest.id}.json`, manifest }]),
    ledger,
    run: vi.fn(hostRun),
    expireLive: vi.fn(),
    createCard: vi.fn(async () => ({ ok: true as const, cardId: "card-1" })),
    createLinkedCard: vi.fn(async () => ({ ok: true as const, cardId: "linked-1" })),
    upsertBoard: vi.fn(async () => ({ ok: true as const, board: { id: manifest.id, name: manifest.id } })),
    identitySet: vi.fn(async () => ({ ok: true as const, manifest, host: "skipped: not provisioned" as const })),
    ...extra,
  } as SquadGatewayMethodDeps;
}

/** Starts the Direct workflow until its gate and records the live OpenClaw prompt for that gate. */
async function pausedRunWithPrompt(call: ReturnType<typeof capturingApi>["call"], manifest: SquadManifest, ledger: Ledger, approvalId: string) {
  const started = await call("clawsquads.workflow.start", { squadId: manifest.id, workflowId: "ship" });
  expect(started).toMatchObject({ ok: true, payload: { engine: "direct", status: "needs_approval" } });
  const runId = String((started.payload as { runId: string }).runId);
  const state = await loadDirectWorkflowRun(manifest.id, runId);
  if (!state?.pendingApproval) throw new Error("Direct run did not pause at its gate");
  const binding = bindingFor(manifest.id, {
    ...state.pendingApproval, runId, run: state.run, workflowId: state.workflowId, requestedAt: state.updatedAt, stale: false,
  });
  const prompts = ledger.notificationState()!;
  const now = Date.now();
  expect(prompts.reserve(binding, now + 60_000, now)).toBe(true);
  prompts.accepted(binding, approvalId, now);
  return { runId, stepId: state.pendingApproval.stepId };
}

describe("resolveWorkflowPrompt boundary", () => {
  it("keeps live prompt resolution off operator.write gateway RPC and panel.approveWorkflow", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "prompt-wiring-"));
    tempRoots.push(dir);
    const manifest = squad("desk-c");
    const ledger = testLedger();
    const resolveWorkflowPrompt = vi.fn(async () => ({ ok: true as const, decisionSent: true }));
    const { api, call } = capturingApi();
    const panel = registerControlUiPanel(api, {
      registry: createStaticRegistry([{ id: manifest.id, path: path.join(dir, "squad.json"), manifest }]),
      ledger, lastSquadPath: path.join(dir, "last.json"), workflowProposalsDir: path.join(dir, "proposals"),
      prewarm: false, run: hostRun, resolveWorkflowPrompt,
    });
    const { runId, stepId } = await pausedRunWithPrompt(call, manifest, ledger, "plugin:approve-3");

    expect(await call("clawsquads.workflow.approve", { squadId: manifest.id, workflowId: "ship", stepId, runId, approved: true }))
      .toMatchObject({ ok: false, error: { code: "INVALID_REQUEST", message: "Resolve the active request in OpenClaw." } });
    expect(await panel.approveWorkflow(manifest, { workflowId: "ship", stepId, runId, approved: false, cancel: true }))
      .toMatchObject({ ok: false, errors: ["Resolve the active request in OpenClaw."] });
    expect(resolveWorkflowPrompt).not.toHaveBeenCalled();
    expect(await loadDirectWorkflowRun(manifest.id, runId)).toMatchObject({ status: "needs_approval", pendingApproval: { stepId } });
    ledger.close();
  });

  it("refuses Gateway cancellation before offering to discard a branch owned by an active approval", async ({ onTestFinished }) => {
    const manifest = squad("desk-workboard");
    manifest.board = { adapter: "internal" };
    manifest.workflows![0]!.engine = "workboard";
    const ledger = testLedger();
    const repos: string[] = [];
    onTestFinished(() => {
      ledger.close();
      removeAll(repos);
    });
    const workboard = createInternalBoardPort({ run: hostRun });
    const { api, call } = capturingApi();
    registerSquadGatewayMethods(api, gatewayDeps(manifest, ledger, {
      getLive: (team) => buildLiveData(team, {}, { run: hostRun, workboard }),
    }));

    const start = { squadId: manifest.id, workflowId: "ship", engine: "workboard" };
    expect(await call("clawsquads.workflow.start", start)).toMatchObject({ ok: true });
    const status = await call("clawsquads.squad.status", { squadId: manifest.id });
    const { squad: { pendingApprovals: [gate] } } = status.payload as { squad: { pendingApprovals: PendingWorkflowApproval[] } };
    if (!gate) throw new Error("Workboard did not hold the approval gate");
    const repo = makeRepo(repos);
    const branch = "squad/desk-workboard-lead/ship";
    const added = await cliGitPort().addCard({ repo, folder: repo, branch, base: "main" });
    if (!added.ok) throw new Error(added.errors.join("; "));
    ledger.saveCardBranch({
      cardId: gate.cardId, squad: manifest.id, project: "ship", member: manifest.coordinator.id, title: gate.title,
      repo, branch, base: "main", worktree: added.value.worktree, state: "open", comments: [], files: [], createdAt: 1, updatedAt: 1,
    });
    const prompts = ledger.notificationState()!;
    const binding = bindingFor(manifest.id, gate);
    const now = Date.now();
    expect(prompts.reserve(binding, now + 60_000, now)).toBe(true);
    prompts.accepted(binding, "plugin:ship", now);

    const cancel = { ...start, ...gate, cancel: true };
    const refusal = { ok: false, payload: undefined, error: { code: "INVALID_REQUEST", message: "Resolve the active request in OpenClaw." } };
    expect(await call("clawsquads.workflow.approve", cancel)).toEqual(refusal);
    expect(await call("clawsquads.workflow.approve", { ...cancel, confirm: true })).toEqual(refusal);
    expect(ledger.listCardBranches({ cardId: gate.cardId })[0]?.state).toBe("open");
    await expect(fs.stat(added.value.worktree)).resolves.toBeDefined();
  });

  it("refuses cancellation when a dependent branch has merged, even if the gate branch is still open", async ({ onTestFinished }) => {
    const manifest = squad("desk-merged-dependent");
    manifest.board = { adapter: "internal" };
    const workflow = manifest.workflows![0]!;
    workflow.engine = "workboard";
    workflow.steps.push({ id: "publish", title: "Publish", runner: manifest.coordinator.id, needs: ["gate"] });
    const ledger = testLedger();
    const repos: string[] = [];
    onTestFinished(() => {
      ledger.close();
      removeAll(repos);
    });
    const workboard = createInternalBoardPort({ run: hostRun });
    const { api, call } = capturingApi();
    registerSquadGatewayMethods(api, gatewayDeps(manifest, ledger, {
      getLive: (team) => buildLiveData(team, {}, { run: hostRun, workboard }),
    }));
    const start = { squadId: manifest.id, workflowId: workflow.id, engine: "workboard" };
    expect(await call("clawsquads.workflow.start", start)).toMatchObject({ ok: true });
    const status = await call("clawsquads.squad.status", { squadId: manifest.id });
    const { squad: { pendingApprovals: [gate] } } = status.payload as { squad: { pendingApprovals: PendingWorkflowApproval[] } };
    const listed = await workboard.listCards(manifest.id);
    if (!listed.ok) throw new Error(listed.errors.join("; "));
    const dependent = listed.value.find((card) => workflowLinkOfCard(card)?.stepId === "publish");
    if (!gate || !dependent) throw new Error("Workboard did not create the gate and dependent cards");

    const repo = makeRepo(repos);
    const git = cliGitPort();
    const addBranch = async (cardId: string, stepId: string) => {
      const branch = `squad/${manifest.coordinator.id}/${stepId}`;
      const added = await git.addCard({ repo, folder: repo, branch, base: "main" });
      if (!added.ok) throw new Error(added.errors.join("; "));
      const row = {
        cardId, squad: manifest.id, project: workflow.id, member: manifest.coordinator.id, title: stepId,
        repo, branch, base: "main", worktree: added.value.worktree, state: "open" as const,
        comments: [], files: [], createdAt: 1, updatedAt: 1,
      };
      ledger.saveCardBranch(row);
      return row;
    };
    const gateBranch = await addBranch(gate.cardId, gate.stepId);
    const dependentBranch = await addBranch(String(dependent.id), "publish");
    const cancel = { ...start, ...gate, cancel: true };
    expect(await call("clawsquads.workflow.approve", cancel)).toMatchObject({
      ok: false, error: { code: "INVALID_REQUEST", details: { discardConfirmationRequired: true } },
    });
    expect(await mergeCardBranch({ git, ledger }, dependentBranch)).toMatchObject({ ok: true, row: { state: "merged" } });

    const refusal = {
      ok: false, payload: undefined,
      error: { code: "INVALID_REQUEST", message: "Step publish: The branch has already merged; there is nothing to cancel." },
    };
    expect(await call("clawsquads.workflow.approve", cancel)).toEqual(refusal);
    expect(await call("clawsquads.workflow.approve", { ...cancel, confirm: true })).toEqual(refusal);
    expect(await workboard.listCards(manifest.id, { includeArchived: false })).toEqual(listed);
    expect(ledger.listCardBranches({ cardId: gate.cardId })).toEqual([expect.objectContaining({ state: "open" })]);
    await expect(fs.stat(gateBranch.worktree)).resolves.toBeDefined();
  });
});

type Shape = { type?: string | string[]; additionalProperties?: boolean; properties?: Record<string, Shape>; required?: string[]; minLength?: number };

/** The subset of JSON Schema the plugin manifest's paramShape uses. */
function shapeErrors(shape: Shape, value: unknown, at = "params"): string[] {
  const types = shape.type === undefined ? [] : Array.isArray(shape.type) ? shape.type : [shape.type];
  const kind = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  if (types.length && !types.includes(kind)) return [`${at} is ${kind}, expected ${types.join("|")}`];
  if (typeof value === "string" && shape.minLength !== undefined && value.length < shape.minLength) return [`${at} is too short`];
  if (kind !== "object") return [];
  const record = value as Record<string, unknown>;
  const errors = (shape.required ?? []).filter((key) => !(key in record)).map((key) => `${at}.${key} is required`);
  for (const [key, entry] of Object.entries(record)) {
    const child = shape.properties?.[key];
    if (child) errors.push(...shapeErrors(child, entry, `${at}.${key}`));
    else if (shape.additionalProperties === false) errors.push(`${at}.${key} is not allowed`);
  }
  return errors;
}

describe("dashboard.design paramShape matches its handler", () => {
  const plugin = JSON.parse(readFileSync(new URL("../../openclaw.plugin.json", import.meta.url), "utf8")) as {
    dashboard: { actionVerbs: Array<{ id: string; method: string; paramShape: Shape }> };
  };
  const verb = plugin.dashboard.actionVerbs.find((entry) => entry.id === "dashboard.design");

  it("authorizes the conversation named by a schema-valid session object", async () => {
    expect(verb?.method).toBe("clawsquads.dashboard.design");
    const shape = verb!.paramShape;
    const params = {
      squadId: "desk-d",
      prompt: "A calm release board",
      session: { sessionKey: "agent:desk-d-lead:main", agentId: "desk-d-lead", sessionId: "sid-1", lifecycleRevision: 4 },
    };
    expect(shapeErrors(shape, params)).toEqual([]);
    expect(shapeErrors(shape.properties!.session!, { sessionKey: "agent:desk-d-lead:main" })).toEqual(["params.sessionId is required"]);

    const manifest = squad("desk-d");
    const ledger = testLedger();
    const { api, call } = capturingApi();
    const deps = gatewayDeps(manifest, ledger);
    registerSquadGatewayMethods(api, deps);
    const authority = vi.fn<Authority>(async (_target, fn) => fn({ sessionId: "sid-1", lifecycleRevision: 4 }));

    const designed = await call("clawsquads.dashboard.design", params, authority);
    expect(designed).toMatchObject({ ok: true, payload: { ok: true, squadId: "desk-d", coordinatorId: "desk-d-lead", cardId: "card-1" } });
    expect(authority).toHaveBeenCalledOnce();
    expect(authority.mock.calls[0]![0]).toEqual({ agentId: "desk-d-lead", sessionKey: "agent:desk-d-lead:main", sessionId: "sid-1" });
    expect(ledger.notificationState()!.target("card:card-1", "desk-d")?.target)
      .toEqual({ agentId: "desk-d-lead", sessionKey: "agent:desk-d-lead:main", sessionId: "sid-1", lifecycleRevision: 4, localOnly: false });
    ledger.close();
  });

  it("does not treat schema-invalid top-level session fields as the conversation", async () => {
    const flat = { squadId: "desk-e", prompt: "A calm release board", sessionKey: "agent:desk-e-lead:main", sessionId: "sid-1" };
    expect(shapeErrors(verb!.paramShape, flat)).toEqual(["params.sessionKey is not allowed", "params.sessionId is not allowed"]);

    const manifest = squad("desk-e");
    const ledger = testLedger();
    const { api, call } = capturingApi();
    registerSquadGatewayMethods(api, gatewayDeps(manifest, ledger));
    const authority = vi.fn<Authority>(async (_target, fn) => fn({ sessionId: "sid-1" }));

    expect(await call("clawsquads.dashboard.design", flat, authority)).toMatchObject({ ok: true, payload: { cardId: "card-1" } });
    expect(authority).not.toHaveBeenCalled();
    expect(ledger.notificationState()!.target("card:card-1", "desk-e")).toBeUndefined();
    ledger.close();
  });

  it("refuses a session object the conversation authority does not confirm", async () => {
    const manifest = squad("desk-f");
    const ledger = testLedger();
    const { api, call } = capturingApi();
    const deps = gatewayDeps(manifest, ledger);
    registerSquadGatewayMethods(api, deps);
    const rotated = vi.fn<Authority>(async (_target, fn) => fn({ sessionId: "sid-rotated", lifecycleRevision: 4 }));

    const answer = await call("clawsquads.dashboard.design", {
      squadId: "desk-f", prompt: "A calm release board",
      session: { sessionKey: "agent:desk-f-lead:main", sessionId: "sid-1", lifecycleRevision: 4 },
    }, rotated);
    expect(answer).toMatchObject({ ok: false, error: { code: "INVALID_REQUEST", message: expect.stringContaining("could not verify") } });
    expect(deps.createCard).not.toHaveBeenCalled();
    ledger.close();
  });
});
