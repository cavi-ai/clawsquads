import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runPanelAction } from "../../../src/control-ui/panel/panel-actions.js";
import { openLedger } from "../../../src/ledger/store.js";
import { WORKFLOW_APPROVAL_LABEL, workflowCardKey, workflowCardLabels, workflowRevision, workflowStepLabel } from "../../../src/workflow/workflow-run.js";
import { parseSquadManifest } from "../../../src/manifest/squad-manifest.js";
import { listManifestHistory, manifestDigest, writeManifestText } from "../../../src/manifest/squad-history.js";
import { manifest, ok, ledgerRoots, harness, deps, boardList } from "../../helpers/panel-actions-harness.js";

afterEach(async () => {
  vi.unstubAllEnvs();
  while (ledgerRoots.length) await fs.rm(ledgerRoots.pop()!, { recursive: true, force: true });
});
async function tempLedger(file = "ledger.sqlite") {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-approve-"));
  ledgerRoots.push(root);
  return openLedger(path.join(root, file));
}

describe("runPanelAction: browse-dir", () => {
  const listing = {
    path: "/Users/alex/work",
    parent: "/Users/alex",
    home: "/Users/alex",
    entries: [
      { name: "app", path: "/Users/alex/work/app" },
      { name: ".git-old", path: "/Users/alex/work/.git-old", hidden: true as const },
    ],
  };
  const fsError = (code: string, message: string) => Object.assign(new Error(message), { code });

  it("lists one folder and returns path, parent, home and entries, never calling the host CLI", async () => {
    const listDir = vi.fn(async () => listing);
    const { deps, run } = harness({ listDir });
    const result = await runPanelAction(deps, "browse-dir", { path: "/Users/alex/work" });
    expect(listDir).toHaveBeenCalledWith("/Users/alex/work");
    expect(result).toEqual({ ok: true, ...listing });
    expect(run).not.toHaveBeenCalled();
  });

  it("an empty or absent path asks for the home folder", async () => {
    const listDir = vi.fn(async () => listing);
    const { deps } = harness({ listDir });
    await runPanelAction(deps, "browse-dir", {});
    await runPanelAction(deps, "browse-dir", { path: "" });
    expect(listDir.mock.calls).toEqual([[""], [""]]);
  });

  it("omits parent at the filesystem root", async () => {
    const { deps } = harness({ listDir: async () => ({ path: "/", home: "/Users/alex", entries: [] }) });
    expect(await runPanelAction(deps, "browse-dir", { path: "/" })).toEqual({ ok: true, path: "/", home: "/Users/alex", entries: [] });
  });

  it("works with no squad configured, so the CREATE form can browse", async () => {
    const { deps } = harness({ listDir: async () => listing }, null);
    expect((await runPanelAction(deps, "browse-dir", { path: "/Users/alex/work" })).ok).toBe(true);
  });

  it("refuses a relative, non-string, NUL-bearing or over-long path before any listing", async () => {
    const listDir = vi.fn(async () => listing);
    const { deps } = harness({ listDir });
    for (const path of ["relative/dir", "~/work", 42, "/a\0b", `/${"x".repeat(2000)}`]) {
      const result = await runPanelAction(deps, "browse-dir", { path });
      expect(result.ok).toBe(false);
      expect(result).not.toHaveProperty("missing");
    }
    expect(listDir).not.toHaveBeenCalled();
  });

  it("accepts a path of exactly 2000 characters", async () => {
    const { deps } = harness({ listDir: async () => listing });
    expect((await runPanelAction(deps, "browse-dir", { path: `/${"x".repeat(1999)}` })).ok).toBe(true);
  });

  it("maps ENOENT and ENOTDIR to missing:true", async () => {
    for (const error of [fsError("ENOENT", "ENOENT: no such file or directory, scandir '/nope'"), fsError("ENOTDIR", "ENOTDIR: not a directory, scandir '/etc/hosts'")]) {
      const { deps } = harness({ listDir: async () => { throw error; } });
      expect(await runPanelAction(deps, "browse-dir", { path: "/nope" })).toEqual({ ok: false, errors: [error.message], missing: true });
    }
  });

  it("any other failure is the error text with no missing flag", async () => {
    const error = fsError("EACCES", "EACCES: permission denied, scandir '/root'");
    const { deps } = harness({ listDir: async () => { throw error; } });
    expect(await runPanelAction(deps, "browse-dir", { path: "/root" })).toEqual({ ok: false, errors: [error.message] });
  });
});

describe("workflow approval gates: holds Workboard accepts", () => {
  const gated = () => {
    const parsed = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-alpha",
      sharedDir: "/srv/alpha/shared",
      privateRoot: "/srv/alpha/private",
      coordinator: { id: "lead", role: "planner" },
      workflows: [
        {
          id: "song-wf",
          steps: [
            { id: "draft", title: "Draft", runner: "lead" },
            { id: "signoff", title: "Sign off", runner: "lead", needs: ["draft"], approval: { prompt: "Approve?" } },
          ],
        },
      ],
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    return parsed.manifest;
  };
  const draftLabels = workflowCardLabels(gated().workflows![0]!, "draft", false);
  const signoffLabels = workflowCardLabels(gated().workflows![0]!, "signoff", true);
  const key = (step: string) => ({ automation: { idempotencyKey: workflowCardKey("squad-alpha", "song-wf", 1, step) } });
  const holdCall = (patch: Record<string, unknown>) => ["gateway", "call", "workboard.cards.update", "--params", JSON.stringify({ id: "c-2", expectedUpdatedAt: 42, patch }), "--json"];
  const boardRun = (...cards: Record<string, unknown>[]) =>
    vi.fn().mockImplementation(async (args: string[]) => (args.includes("workboard.cards.update") ? ok("{}") : boardList(...cards)));
  // Workboard refuses a blocked card that waits on parents that are not done.
  const workboard = (doneIds: string[] = [], first = 1) => {
    let next = first;
    return vi.fn().mockImplementation(async (spec: { status?: string; parents?: string[] }) =>
      spec.status === "blocked" && (spec.parents ?? []).some((id) => !doneIds.includes(id))
        ? { ok: false, error: "terminal child cards cannot gain incomplete parent dependencies." }
        : { ok: true, cardId: "c-" + next++ },
    );
  };
  const startCard = () => vi.fn().mockResolvedValue({ ok: true });

  it("holds a gated step without a dispatch time and keeps its unfinished needs linked", async () => {
    const createLinkedCard = workboard();
    const run = boardRun();
    const res = await runPanelAction(harness({ run, createLinkedCard, startCard: startCard() }, gated()).deps, "workflow-start", { workflowId: "song-wf" });
    expect(res).toMatchObject({
      ok: true,
      created: [
        { stepId: "draft", cardId: "c-1", parents: [] },
        { stepId: "signoff", cardId: "c-2", parents: ["c-1"] },
      ],
      started: ["draft"],
    });
    expect(createLinkedCard.mock.calls[1]![0]).toMatchObject({ status: "scheduled", parents: ["c-1"], labels: signoffLabels });
    expect(createLinkedCard.mock.calls[1]![0]).not.toHaveProperty("scheduledAt");
    expect(run).not.toHaveBeenCalledWith(expect.arrayContaining(["workboard.cards.update"]));
  });

  it("creates a gated step whose needs are done as a blocked card in one call", async () => {
    const createLinkedCard = workboard(["c-1"], 2);
    const run = boardRun({ id: "c-1", status: "done", labels: draftLabels, metadata: key("draft") });
    const res = await runPanelAction(harness({ run, createLinkedCard, startCard: startCard() }, gated()).deps, "workflow-start", { workflowId: "song-wf" });
    expect(res).toMatchObject({ ok: true, created: [{ stepId: "signoff", cardId: "c-2", parents: ["c-1"] }], started: [] });
    expect(createLinkedCard.mock.calls[0]![0]).toMatchObject({ status: "blocked", parents: ["c-1"], labels: signoffLabels });
    expect(run).not.toHaveBeenCalledWith(expect.arrayContaining(["workboard.cards.update"]));
  });

  it("blocks again a gated step's card that is queued without its hold", async () => {
    const createLinkedCard = workboard();
    const run = boardRun(
      { id: "c-1", status: "running", labels: draftLabels, metadata: key("draft") },
      { id: "c-2", status: "todo", updatedAt: 42, labels: signoffLabels, metadata: key("signoff") },
    );
    const res = await runPanelAction(harness({ run, createLinkedCard, startCard: startCard() }, gated()).deps, "workflow-start", { workflowId: "song-wf" });
    expect(res).toMatchObject({ ok: true, created: [], started: [] });
    expect(createLinkedCard).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledWith(holdCall({ status: "blocked" }));
  });

  it("restores a queued approval hold before refusing to start with an unavailable ledger", async () => {
    const createLinkedCard = workboard();
    const start = startCard();
    const run = boardRun(
      { id: "c-1", status: "done", labels: draftLabels, metadata: key("draft") },
      { id: "c-2", status: "todo", updatedAt: 42, labels: signoffLabels, metadata: key("signoff") },
    );
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-approve-"));
    ledgerRoots.push(root);
    const ledger = openLedger(root, { logger: { error: () => {} } });
    const { deps } = harness({ run, createLinkedCard, startCard: start, ledger }, gated());

    const result = await runPanelAction(deps, "workflow-start", { workflowId: "song-wf" });

    expect(result).toEqual({ ok: false, errors: [expect.stringMatching(/^The approval record is unavailable: ./)] });
    expect(run).toHaveBeenCalledWith(holdCall({ status: "blocked" }));
    expect(createLinkedCard).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });
});

describe("workflow approval gates", () => {
  it("releases an existing card while its budget pauses new cards and their approvals", async () => {
    const team = manifest();
    const workflow = { id: "partial", steps: [
      { id: "plan", title: "Plan", runner: team.coordinator.id, approval: { prompt: "Plan?" } },
      { id: "next", title: "Next", runner: team.coordinator.id, approval: { prompt: "Next?" } },
    ] };
    team.workflows = [workflow];
    team.budget = { tokens: 100, period: "day" };
    const now = Date.now();
    const ledger = await tempLedger();
    const board = boardList({
      id: "c-plan", status: "blocked", updatedAt: 42, labels: workflowCardLabels(workflow, "plan", true),
      metadata: { automation: { idempotencyKey: workflowCardKey(team.id, workflow.id, 1, "plan") } },
    });
    const run = vi.fn(async (args: string[]) => args.includes("workboard.cards.update") ? ok("{}") : board);
    const createLinkedCard = vi.fn();
    const startCard = vi.fn().mockResolvedValue({ ok: true });
    const { deps } = harness({ run, ledger, startCard, createLinkedCard, now: () => now }, team);
    const target = { workflowId: workflow.id, run: 1, revision: workflowRevision(workflow) };
    try {
      ledger.recordAgentRun({ runId: "spent", member: team.coordinator.id, squadId: team.id,
        startedAt: now - 2000, endedAt: now - 1000, success: true, inputTokens: 100, outputTokens: 0, tokens: 100, calls: 1 });
      expect(await runPanelAction(deps, "workflow-approve", { ...target, stepId: "next", cardId: null }))
        .toMatchObject({ ok: false, errors: [expect.stringContaining("budget")] });
      expect(ledger.listWorkflowApprovals({ squad: team.id })).toEqual([]);
      expect(await runPanelAction(deps, "workflow-approve", { ...target, stepId: "plan", cardId: "c-plan", updatedAt: 42 }))
        .toMatchObject({ ok: true, approved: { stepId: "plan", run: 1 }, created: [], started: ["plan"],
          startFailures: [{ stepId: "next", error: expect.stringContaining("budget") }] });
      expect(ledger.listWorkflowApprovals({ squad: team.id })).toMatchObject([{ step: "plan", decision: "approved" }]);
      expect(createLinkedCard).not.toHaveBeenCalled();
    } finally {
      ledger.close();
    }
  });

  it("pauses at a step-1 approval gate until workflow-approve records it, whatever the request claims", async () => {
    const wfManifest = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-alpha",
      sharedDir: "/srv/alpha/shared",
      privateRoot: "/srv/alpha/private",
      coordinator: { id: "lead", role: "planner" },
      specialists: [{ id: "dev", domain: "delivery" }],
      workflows: [
        { id: "wf-1", steps: [{ id: "plan", title: "Plan", runner: "lead", approval: { prompt: "Approve the plan?" } }] },
      ],
    });
    if (!wfManifest.ok) throw new Error(wfManifest.errors.join("; "));
    const createLinkedCard = vi.fn().mockResolvedValue({ ok: true, cardId: "c-plan" });
    const startCard = vi.fn().mockResolvedValue({ ok: true });
    let board: Record<string, unknown>[] = [];
    const run = vi.fn().mockImplementation(async (args: string[]) => (args.includes("workboard.cards.update") ? ok("{}") : boardList(...board)));
    const ledger = await tempLedger();
    const { deps } = harness({ run, createLinkedCard, startCard, ledger, now: () => 42 }, wfManifest.manifest);

    const paused = await runPanelAction(deps, "workflow-start", { workflowId: "wf-1", approvedSteps: ["plan"] });
    expect(paused).toEqual({
      ok: true,
      engine: "workboard",
      status: "needs_approval",
      workflowId: "wf-1",
      run: 1,
      created: [{ stepId: "plan", cardId: "c-plan", runner: "lead", parents: [] }],
      reused: [],
      guidance: [],
      started: [],
      startFailures: [],
      pendingApprovals: [
        { stepId: "plan", title: "Plan", prompt: "Approve the plan?", runner: "lead", waitingOn: [] },
      ],
    });
    // The held step's card exists, blocked: Workboard itself will not start it.
    expect(createLinkedCard.mock.calls[0]![0]).toMatchObject({
      status: "blocked",
      labels: [workflowStepLabel("wf-1", "plan"), expect.stringMatching(/^clawsquads:v:[a-f0-9]{24}$/), WORKFLOW_APPROVAL_LABEL],
      idempotencyKey: "clawsquads:squad-alpha:wf-1:r1:plan",
    });
    expect(startCard).not.toHaveBeenCalled();
    expect(ledger.listWorkflowApprovals({ squad: "squad-alpha" })).toEqual([]);

    const workflow = wfManifest.manifest.workflows![0]!;
    board = [{
      id: "c-plan",
      status: "blocked",
      updatedAt: 42,
      labels: workflowCardLabels(workflow, "plan", true),
      metadata: { automation: { idempotencyKey: workflowCardKey("squad-alpha", "wf-1", 1, "plan") } },
    }];
    expect(await runPanelAction(deps, "workflow-start", { workflowId: "wf-1" })).toMatchObject({ created: [], reused: ["plan"], started: [] });
    expect(startCard).not.toHaveBeenCalled();

    const target = { workflowId: "wf-1", stepId: "plan", cardId: "c-plan", run: 1, revision: workflowRevision(workflow), updatedAt: 42 };
    for (const invalid of [{ run: 2 }, { revision: "old" }, { cardId: "c-old" }, { updatedAt: 41 }, { cardId: null, updatedAt: undefined }]) {
      expect(await runPanelAction(deps, "workflow-approve", { ...target, ...invalid })).toMatchObject({ ok: false, errors: [expect.stringContaining("out of date")] });
    }
    expect(ledger.listWorkflowApprovals({ squad: "squad-alpha" })).toEqual([]);
    expect(startCard).not.toHaveBeenCalled();
    const approved = await runPanelAction(deps, "workflow-approve", target);
    expect(approved).toMatchObject({
      ok: true,
      approved: { stepId: "plan", run: 1 },
      created: [],
      reused: ["plan"],
      started: ["plan"],
    });
    expect(approved).not.toHaveProperty("pendingApprovals");
    expect(run).toHaveBeenCalledWith([
      "gateway", "call", "workboard.cards.update",
      "--params", JSON.stringify({ id: "c-plan", expectedUpdatedAt: 42, patch: { status: "todo", labels: workflowCardLabels(workflow, "plan", false) } }),
      "--json",
    ]);
    expect(startCard).toHaveBeenCalledWith("c-plan", expect.any(Function), undefined);
    expect(ledger.listWorkflowApprovals({ squad: "squad-alpha" })).toEqual([
      expect.objectContaining({ workflow: "wf-1", run: 1, step: "plan", decision: "approved", via: "tab", requested_by: null, at: 42 }),
    ]);
  });

  it("runs pre-gate waves, holds gated and downstream steps, and starts the approved gate once parents are done", async () => {
    const wfManifest = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-alpha",
      sharedDir: "/srv/alpha/shared",
      privateRoot: "/srv/alpha/private",
      coordinator: { id: "lead", role: "planner" },
      specialists: [{ id: "dev", domain: "delivery" }],
      workflows: [
        {
          id: "media-wf",
          steps: [
            { id: "brief", title: "Brief", runner: "lead" },
            { id: "music", title: "Music", runner: "dev", needs: ["brief"] },
            { id: "visuals", title: "Visuals", runner: "dev", needs: ["brief"] },
            { id: "signoff", title: "Sign off", runner: "lead", needs: ["music", "visuals"], approval: { prompt: "Approve cut?" } },
            { id: "release", title: "Release", runner: "dev", needs: ["signoff"] },
          ],
        },
      ],
    });
    if (!wfManifest.ok) throw new Error(wfManifest.errors.join("; "));

    let next = 1;
    const createLinkedCard = vi.fn().mockImplementation(async () => ({ ok: true, cardId: `c-${next++}` }));
    const startCard = vi.fn().mockResolvedValue({ ok: true });
    const run1 = vi.fn().mockResolvedValue(boardList());
    const res1 = await runPanelAction(harness({ run: run1, createLinkedCard, startCard }, wfManifest.manifest).deps, "workflow-start", { workflowId: "media-wf" });
    expect(res1).toMatchObject({
      ok: true,
      created: [
        { stepId: "brief", cardId: "c-1", runner: "lead", parents: [] },
        { stepId: "music", cardId: "c-2", runner: "dev", parents: ["c-1"] },
        { stepId: "visuals", cardId: "c-3", runner: "dev", parents: ["c-1"] },
        { stepId: "signoff", cardId: "c-4", runner: "lead", parents: ["c-2", "c-3"] },
        { stepId: "release", cardId: "c-5", runner: "dev", parents: ["c-4"] },
      ],
      started: ["brief"],
      pendingApprovals: [
        { stepId: "signoff", title: "Sign off", prompt: "Approve cut?", runner: "lead", waitingOn: ["music", "visuals"] },
      ],
    });
    expect(createLinkedCard).toHaveBeenCalledTimes(5);
    expect(createLinkedCard.mock.calls[3]![0]).toMatchObject({ status: "scheduled", parents: ["c-2", "c-3"], labels: [workflowStepLabel("media-wf", "signoff"), expect.stringMatching(/^clawsquads:v:[a-f0-9]{24}$/), WORKFLOW_APPROVAL_LABEL] });
    expect(createLinkedCard.mock.calls[4]![0]).not.toHaveProperty("status");

    const startArgs = { workflowId: "media-wf" };
    const wf = wfManifest.manifest.workflows![0]!;
    const approveArgs = { workflowId: "media-wf", stepId: "signoff", run: 1, revision: workflowRevision(wf), cardId: "c-4", updatedAt: 42 };
    const ledger = await tempLedger();
    const signoffLabels = workflowCardLabels(wf, "signoff", true);
    const cards = [
      { id: "c-1", status: "done", labels: workflowCardLabels(wf, "brief", false), metadata: { automation: { idempotencyKey: workflowCardKey("squad-alpha", "media-wf", 1, "brief") } } },
      { id: "c-2", status: "done", labels: workflowCardLabels(wf, "music", false), metadata: { automation: { idempotencyKey: workflowCardKey("squad-alpha", "media-wf", 1, "music") } } },
      { id: "c-3", status: "done", labels: workflowCardLabels(wf, "visuals", false), metadata: { automation: { idempotencyKey: workflowCardKey("squad-alpha", "media-wf", 1, "visuals") } } },
      { id: "c-4", status: "scheduled", updatedAt: 42, labels: signoffLabels, metadata: { automation: { idempotencyKey: workflowCardKey("squad-alpha", "media-wf", 1, "signoff") } } },
      { id: "c-5", status: "todo", labels: workflowCardLabels(wf, "release", false), metadata: { automation: { idempotencyKey: workflowCardKey("squad-alpha", "media-wf", 1, "release") } } },
    ];
    let board = [cards[0]!, cards[1]!, { ...cards[2]!, status: "running" }, cards[3]!, cards[4]!];
    const run2 = vi.fn().mockImplementation(async (args: string[]) => (args.includes("workboard.cards.update") ? ok("{}") : boardList(...board)));
    createLinkedCard.mockClear();
    startCard.mockClear();
    const { deps } = harness({ run: run2, createLinkedCard, startCard, ledger }, wfManifest.manifest);
    expect(await runPanelAction(deps, "workflow-approve", approveArgs)).toEqual({ ok: false, errors: ["Sign off waits on: visuals"] });
    expect(ledger.listWorkflowApprovals({ squad: "squad-alpha" })).toEqual([]);
    expect(createLinkedCard).not.toHaveBeenCalled();
    expect(startCard).not.toHaveBeenCalled();
    board = cards;

    const res2 = await runPanelAction(deps, "workflow-approve", approveArgs);
    expect(res2).toMatchObject({
      ok: true,
      reused: ["brief", "music", "visuals", "signoff", "release"],
      created: [],
      started: ["signoff"],
    });
    expect(run2).toHaveBeenCalledWith(expect.arrayContaining(["workboard.cards.update"]));
    expect(startCard).toHaveBeenCalledTimes(1);
    expect(startCard).toHaveBeenCalledWith("c-4", expect.any(Function), undefined);

    board = [...cards.slice(0, 3), { ...cards[3]!, status: "ready", labels: workflowCardLabels({ ...wf, name: "Old workflow" }, "signoff", false) }, cards[4]!];
    startCard.mockClear();
    createLinkedCard.mockClear();
    for (const [action, args] of [["workflow-start", startArgs], ["card-start", { cardId: "c-4" }]] as const) {
      expect(await runPanelAction(deps, action, args)).toMatchObject({ ok: false, errors: [expect.stringContaining("no longer matches")] });
    }
    const oldRelease = workflowCardLabels({ ...wf, name: "Old workflow" }, "release", false);
    for (const [action, status] of [["card-start", "todo"], ["card-retry", "blocked"], ["card-return", "review"]] as const) {
      board = [...cards.slice(0, 4), { ...cards[4]!, status, labels: oldRelease, updatedAt: 43 }];
      run2.mockClear();
      expect(await runPanelAction(deps, action, { cardId: "c-5", note: "Check release" }))
        .toMatchObject({ ok: false, errors: [expect.stringContaining("no longer matches")] });
      expect(run2).toHaveBeenCalledTimes(1);
    }
    expect(startCard).not.toHaveBeenCalled();
    board = [...cards.slice(0, 3), { ...cards[3]!, status: "ready", labels: workflowCardLabels(wf, "signoff", false) }, cards[4]!];
    expect(await runPanelAction(deps, "workflow-start", startArgs)).toMatchObject({
      ok: true, created: [], started: ["signoff"],
    });
    expect(createLinkedCard).not.toHaveBeenCalled();
    expect(startCard).toHaveBeenCalledExactlyOnceWith("c-4", expect.any(Function), undefined);
  });

  it("holds both gates and refuses to approve the downstream one first", async () => {
    const wfManifest = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-alpha",
      sharedDir: "/srv/alpha/shared",
      privateRoot: "/srv/alpha/private",
      coordinator: { id: "lead", role: "planner" },
      specialists: [{ id: "dev", domain: "delivery" }],
      workflows: [
        {
          id: "two-gates",
          steps: [
            { id: "gate1", title: "Gate 1", runner: "lead", approval: { prompt: "First?" } },
            { id: "gate2", title: "Gate 2", runner: "dev", needs: ["gate1"], approval: { prompt: "Second?" } },
          ],
        },
      ],
    });
    if (!wfManifest.ok) throw new Error(wfManifest.errors.join("; "));
    let next = 1;
    const createLinkedCard = vi.fn().mockImplementation(async () => ({ ok: true, cardId: `g-${next++}` }));
    const startCard = vi.fn().mockResolvedValue({ ok: true });
    const run = vi.fn().mockResolvedValue(boardList());
    const ledger = await tempLedger();
    const { deps } = harness({ run, createLinkedCard, startCard, ledger }, wfManifest.manifest);
    expect(await runPanelAction(deps, "workflow-approve", { workflowId: "two-gates", stepId: "gate2" })).toEqual({
      ok: false,
      errors: ["Gate 2 waits on: gate1"],
    });
    const res = await runPanelAction(deps, "workflow-start", { workflowId: "two-gates" });
    expect(res).toMatchObject({
      ok: true,
      created: [
        { stepId: "gate1", cardId: "g-1", parents: [] },
        { stepId: "gate2", cardId: "g-2", parents: ["g-1"] },
      ],
      started: [],
      pendingApprovals: [{ stepId: "gate1", prompt: "First?" }],
    });
    // Both gates retain their own approval hold, even after the earlier card completes.
    expect(createLinkedCard.mock.calls[0]![0]).toMatchObject({ status: "blocked" });
    expect(createLinkedCard.mock.calls[1]![0]).toMatchObject({ status: "scheduled", parents: ["g-1"], labels: expect.arrayContaining([WORKFLOW_APPROVAL_LABEL]) });
    expect(startCard).not.toHaveBeenCalled();
  });

  it("refuses to approve a step an ephemeral profile runs", async () => {
    const wfManifest = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-alpha",
      sharedDir: "/srv/alpha/shared",
      privateRoot: "/srv/alpha/private",
      coordinator: { id: "lead" },
      ephemerals: [{ id: "scout", purpose: "survey" }],
      workflows: [{ id: "wf-1", steps: [{ id: "look", title: "Look", runner: "scout", approval: { prompt: "Go?" } }] }],
    });
    if (!wfManifest.ok) throw new Error(wfManifest.errors.join("; "));
    const run = vi.fn().mockResolvedValue(boardList());
    const ledger = await tempLedger();
    const { deps } = harness({ run, ledger }, wfManifest.manifest);
    expect(await runPanelAction(deps, "workflow-approve", { workflowId: "wf-1", stepId: "look" })).toEqual({
      ok: false,
      errors: ["Look is run by an ephemeral profile; Workboard cannot run it."],
    });
    expect(run).not.toHaveBeenCalled();
    expect(ledger.listWorkflowApprovals({ squad: "squad-alpha" })).toEqual([]);
  });

  it("records and creates nothing when the approval record cannot be opened", async () => {
    const wfManifest = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-alpha",
      sharedDir: "/srv/alpha/shared",
      privateRoot: "/srv/alpha/private",
      coordinator: { id: "lead" },
      workflows: [{ id: "wf-1", steps: [{ id: "plan", title: "Plan", runner: "lead", approval: { prompt: "Go?" } }] }],
    });
    if (!wfManifest.ok) throw new Error(wfManifest.errors.join("; "));
    const createLinkedCard = vi.fn();
    const run = vi.fn().mockResolvedValue(boardList());
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-approve-"));
    ledgerRoots.push(root);
    const ledger = openLedger(root, { logger: { error: () => {} } });
    const { deps } = harness({ run, createLinkedCard, ledger }, wfManifest.manifest);
    const res = await runPanelAction(deps, "workflow-approve", { workflowId: "wf-1", stepId: "plan" });
    expect(res).toEqual({ ok: false, errors: [expect.stringMatching(/^The approval record is unavailable: ./)] });
    expect(run).not.toHaveBeenCalled();
    expect(createLinkedCard).not.toHaveBeenCalled();
  });

  it("creates the cards of the next run once every card of the last one is done", async () => {
    const done = ["plan", "build", "review"].map((step) => ({
      id: `c1-${step}`,
      status: "done",
      metadata: { automation: { idempotencyKey: workflowCardKey("squad-alpha", "wf1", 1, step) } },
    }));
    const createLinkedCard = vi.fn(async () => ({ ok: true as const, cardId: "c2" }));
    const result = await runPanelAction(deps(vi.fn().mockResolvedValue(boardList(...done)), createLinkedCard), "workflow-start", { workflowId: "wf1" });
    expect(result).toMatchObject({ ok: true, run: 2, reused: [] });
    expect(createLinkedCard.mock.calls.map((call) => (call as unknown as [{ idempotencyKey: string }])[0].idempotencyKey)).toEqual(
      ["plan", "build", "review"].map((step) => `clawsquads:squad-alpha:wf1:r2:${step}`),
    );
  });
});

describe("runPanelAction: dashboard-design and dashboard-seed", () => {
  it("dashboard-design validates prompt and assigns a themed brief card to the coordinator", async () => {
    const { deps, createCard } = harness();
    expect(await runPanelAction(deps, "dashboard-design", { prompt: "   " })).toEqual({
      ok: false,
      errors: ["dashboard-design needs a prompt"],
    });
    expect(createCard).not.toHaveBeenCalled();

    const result = await runPanelAction(deps, "dashboard-design", {
      prompt: "Create a live campaign cockpit",
    });
    expect(result).toMatchObject({ ok: true, coordinatorId: "member-one", started: true });
    expect(createCard).toHaveBeenCalledTimes(1);
    const spec = createCard.mock.calls[0]![0] as { agentId: string; notes?: string; labels?: string[] };
    expect(spec.agentId).toBe("member-one");
    expect(spec.labels).toEqual(["dashboard"]);
    expect(spec.notes).toContain("Create a live campaign cockpit");
    expect(spec.notes).toContain("clawsquads.dashboard.seed");
  });

  it("dashboard-seed creates the squad tab and plugin widgets idempotently", async () => {
    const run = vi.fn(async (args: string[]) => {
      if (args[2] === "board.get") return ok(JSON.stringify({ tabs: [], widgets: [] }));
      return ok(JSON.stringify({ revision: 2 }));
    });
    const { deps } = harness({ run });
    const result = await runPanelAction(deps, "dashboard-seed", {});
    expect(result).toEqual({
      ok: true,
      skipped: false,
      createdTab: true,
      placedWidgets: ["squad-overview", "workflow-dag"],
      sessionKey: "agent:member-one:main",
      tabId: "squad",
    });
    expect(run.mock.calls.map((c) => c[0][2])).toEqual([
      "board.get",
      "board.update",
      "board.widget.put",
      "board.widget.put",
    ]);
  });

  it("dashboard-seed rejects explicit invalid targets before invoking gateway", async () => {
    const run = vi.fn(async () => ok(JSON.stringify({ tabs: [], widgets: [] })));
    const { deps } = harness({ run });
    for (const sessionKey of ["", "  ", 42, null]) {
      expect(await runPanelAction(deps, "dashboard-seed", { sessionKey })).toMatchObject({ ok: false });
    }
    expect(run).not.toHaveBeenCalled();
  });

  it("dashboard-seed reports gateway unavailability cleanly", async () => {
    const run = vi.fn(async () => ({ code: 1, stdout: "", stderr: "gateway offline" }));
    const { deps } = harness({ run });
    const result = await runPanelAction(deps, "dashboard-seed", {});
    expect(result).toEqual({ ok: false, errors: ["gateway offline"] });
  });
});

describe("runPanelAction: workflow-lobster-run and workflow-lobster-resume", () => {
  it("runs a workflow via injected lobsterRuntime and resumes an approval checkpoint", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "wf-lob-action-"));
    ledgerRoots.push(tmp);
    vi.stubEnv("OPENCLAW_STATE_DIR", tmp);
    const wfManifest = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-alpha",
      sharedDir: path.join(tmp, "shared"),
      privateRoot: path.join(tmp, "private"),
      coordinator: { id: "lead" },
      workflows: [
        {
          id: "wf-gate",
          steps: [{ id: "ship", title: "Ship", runner: "lead", approval: { prompt: "Ship now?" } }],
        },
        { id: "other-gate", steps: [{ id: "ship", title: "Different work", runner: "lead", approval: { prompt: "Proceed?" } }] },
      ],
    });
    if (!wfManifest.ok) throw new Error(wfManifest.errors.join("; "));

    const lobsterRuntime = {
      runToolRequest: vi.fn(async () => ({
        ok: true,
        status: "needs_approval" as const,
        output: [],
        requiresApproval: { prompt: "Ship now?", items: [], resumeToken: "tok-1", approvalId: "ap-1" },
      })),
      resumeToolRequest: vi.fn(async () => ({
        ok: true,
        status: "ok" as const,
        output: [{ done: true }],
        requiresApproval: null,
      })),
    };
    const ledger = await tempLedger();
    const { deps } = harness({
      lobsterRuntime, ledger, run: vi.fn().mockResolvedValue(boardList()),
    }, wfManifest.manifest);

    const runRes = await runPanelAction(deps, "workflow-lobster-run", { workflowId: "wf-gate" });
    expect(runRes).toMatchObject({
      ok: true,
      workflowId: "wf-gate",
      status: "needs_approval",
      requiresApproval: { prompt: "Ship now?", resumeToken: "tok-1", approvalId: "ap-1" },
    });

    for (const action of ["workflow-lobster-resume", "workflow-engine-resume", "workflow-approve"]) {
      const wrong = await runPanelAction(deps, action, {
        workflowId: "other-gate", engine: "lobster", token: "tok-1", approve: true,
      });
      expect(wrong).toMatchObject({ ok: false, errors: [expect.stringContaining("different workflow")] });
    }
    expect(lobsterRuntime.resumeToolRequest).not.toHaveBeenCalled();
    expect(ledger.listWorkflowApprovals({ squad: "squad-alpha", workflow: "wf-gate", run: 1 })).toEqual([]);
    const resumeRes = await runPanelAction(deps, "workflow-lobster-resume", {
      token: "tok-1",
      approvalId: "ap-1",
      approve: true,
    });
    expect(resumeRes).toMatchObject({ ok: true, status: "ok" });
    expect(ledger.listWorkflowApprovals({ squad: "squad-alpha", workflow: "wf-gate", run: 1 })).toEqual([
      expect.objectContaining({ step: "ship", decision: "approved", via: "lobster" }),
    ]);
    expect(lobsterRuntime.resumeToolRequest).toHaveBeenCalledWith(
      expect.objectContaining({ token: "tok-1", approvalId: "ap-1", approved: true }),
    );
  });

  it("refuses missing workflowId or missing resume token/approvalId", async () => {
    const { deps } = harness();
    expect(await runPanelAction(deps, "workflow-lobster-run", {})).toEqual({
      ok: false,
      errors: ["workflow-lobster-run needs workflowId"],
    });
    expect(await runPanelAction(deps, "workflow-lobster-resume", {})).toEqual({
      ok: false,
      errors: ["workflow-lobster-resume needs token or approvalId"],
    });
  });
});

describe("runPanelAction: manifest-undo", () => {
  async function savedTwice() {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-undo-"));
    ledgerRoots.push(root);
    const file = path.join(root, "squad.json");
    const first = JSON.stringify({ ...manifest(), name: "First" }, null, 2) + "\n";
    const second = JSON.stringify({ ...manifest(), name: "Second" }, null, 2) + "\n";
    await writeManifestText(file, first, { actor: "cli" });
    await writeManifestText(file, second, { actor: "cli" });
    return { file, first, second };
  }

  it("after two saves, restores the first manifest and keeps the undo as a third revision by the tab", async () => {
    const { file, first, second } = await savedTwice();
    const result = await runPanelAction(harness({ manifestPath: file }).deps, "manifest-undo", { baseDigest: manifestDigest(second) });
    expect(result).toMatchObject({ ok: true, restored: 1, rev: 3 });
    expect(await fs.readFile(file, "utf8")).toBe(first);
    const history = await listManifestHistory(file);
    expect(history.current).toMatchObject({ rev: 3, actor: "tab" });
    expect(history.revisions.map((revision) => revision.rev)).toEqual([2, 1]);
  });

  it("refuses an undo made from an older read and leaves the manifest as it is", async () => {
    const { file, first, second } = await savedTwice();
    const stale = await runPanelAction(harness({ manifestPath: file }).deps, "manifest-undo", { baseDigest: manifestDigest(first) });
    expect(stale.ok).toBe(false);
    const blind = await runPanelAction(harness({ manifestPath: file }).deps, "manifest-undo", {});
    expect(blind.ok).toBe(false);
    expect(await fs.readFile(file, "utf8")).toBe(second);
  });
});
