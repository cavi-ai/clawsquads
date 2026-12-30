import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runPanelAction } from "../../src/control-ui/panel/panel-actions.js";
import { openLedger } from "../../src/ledger/store.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { withWriteLock } from "../../src/memory/fact-file.js";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { createInternalBoardPort, drainInternalBoardRuns } from "../../src/workboard/adapters/index.js";
import { onInternalBoardWrite } from "../../src/workboard/internal-board-observers.js";
import { lobsterWorkflowCardKey, workflowCardKey } from "../../src/workflow/workflow-card-link.js";
import { workflowCardLabels } from "../../src/workflow/workflow-run.js";
import { harness } from "../helpers/panel-actions-harness.js";

const dirs: string[] = [];
afterEach(async () => {
  await drainInternalBoardRuns();
  while (dirs.length) await fs.rm(dirs.pop()!, { recursive: true, force: true });
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function makeManifest(dir: string, overrides: Record<string, unknown> = {}): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "os-board",
    name: "OpenShell Crew",
    sharedDir: path.join(dir, "shared"),
    privateRoot: path.join(dir, "private"),
    coordinator: { id: "lead", role: "coordinator" },
    specialists: [{ id: "dev", role: "engineer", domain: "code" }],
    sandbox: { enabled: true, backend: "openshell" },
    workflows: [{
      id: "ship",
      steps: [
        { id: "plan", title: "Plan work", runner: "lead" },
        { id: "build", title: "Build work", runner: "dev", needs: ["plan"] },
      ],
    }],
    ...overrides,
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

const agentOk = (text: string): ClawCommandResult => ({
  code: 0,
  stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text }] } }),
  stderr: "",
});

describe("internal board recovery and observer regressions", () => {
  it("reconciles crashed Lobster handoff cards on showCard, listCards, and dispatch while keeping live ones running", async () => {
    const dir = await makeTempDir("cs-ib-lobster-");
    const manifest = makeManifest(dir);
    const run = vi.fn(async () => agentOk("unused"));
    const port = createInternalBoardPort({ stateDir: dir, run, now: () => 1_000 });
    const deadKey = lobsterWorkflowCardKey(manifest.id, "ship", "11111111-1111-1111-1111-111111111111", "plan");
    const liveKey = lobsterWorkflowCardKey(manifest.id, "ship", "22222222-2222-2222-2222-222222222222", "plan");
    const dead = await port.createCard({ boardId: manifest.id, agentId: "lead", title: "Dead handoff", priority: "normal", idempotencyKey: deadKey });
    const live = await port.createCard({ boardId: manifest.id, agentId: "lead", title: "Live handoff", priority: "normal", idempotencyKey: liveKey });
    if (!dead.ok || !live.ok) throw new Error("Failed to create handoff cards");
    await port.updateCard({
      id: dead.value.cardId,
      patch: { status: "running", execution: { runId: "lobster_11111111-1111-1111-1111-111111111111", startedAt: 1_000, ownerPid: 999_999, ownerStartedAt: 1 } },
    });
    await port.updateCard({
      id: live.value.cardId,
      patch: { status: "running", execution: { runId: "lobster_22222222-2222-2222-2222-222222222222", startedAt: 1_000, ownerPid: process.pid, ownerStartedAt: performance.timeOrigin } },
    });

    const restarted = createInternalBoardPort({ stateDir: dir, run, now: () => 2_500 });
    expect(await restarted.showCard(dead.value.cardId)).toMatchObject({
      ok: true,
      value: { status: "blocked", execution: { finishedAt: 2_500 } },
    });
    expect(await restarted.showCard(live.value.cardId)).toMatchObject({ ok: true, value: { status: "running" } });
    const listed = await restarted.listCards(manifest.id);
    expect(listed.ok && listed.value.find((c) => c.id === dead.value.cardId)?.status).toBe("blocked");
    expect(listed.ok && listed.value.find((c) => c.id === live.value.cardId)?.status).toBe("running");

    // Verify listCards/dispatch also recover a newly written crashed Lobster handoff card.
    const thirdKey = lobsterWorkflowCardKey(manifest.id, "ship", "33333333-3333-3333-3333-333333333333", "plan");
    const third = await port.createCard({ boardId: manifest.id, agentId: "lead", title: "Third dead", priority: "normal", idempotencyKey: thirdKey });
    if (!third.ok) throw new Error("Failed to create third handoff card");
    await port.updateCard({
      id: third.value.cardId,
      patch: { status: "running", execution: { runId: "lobster_33333333-3333-3333-3333-333333333333", startedAt: 1_000, ownerPid: 999_999, ownerStartedAt: 1 } },
    });
    expect(await restarted.dispatch(manifest.id)).toMatchObject({ ok: true, value: { started: [] } });
    const raw = JSON.parse(await fs.readFile(path.join(dir, `${manifest.id}.json`), "utf8")) as Array<{ id: string; status: string }>;
    expect(raw.find((c) => c.id === third.value.cardId)?.status).toBe("blocked");
    expect(run).not.toHaveBeenCalled();
  });

  it("moves isolate:worktree cards in project root or regular subdirs to done and dispatches children", async () => {
    const dir = await makeTempDir("cs-ib-wt-tight-");
    const repo = path.join(dir, "repo");
    const subdir = path.join(repo, "src");
    await fs.mkdir(subdir, { recursive: true });
    const manifest = makeManifest(dir, { projects: [{ id: "app", path: repo, isolate: "worktree" }] });
    const run = vi.fn(async () => agentOk("completed"));
    const port = createInternalBoardPort({ manifest, stateDir: path.join(dir, "boards"), run });

    const rootCard = await port.createCard({
      boardId: manifest.id, agentId: "lead", title: "Project root", priority: "normal",
      workspace: { kind: "dir", path: repo },
    });
    const subCard = await port.createCard({
      boardId: manifest.id, agentId: "lead", title: "Project subdir", priority: "normal",
      workspace: { kind: "dir", path: subdir },
    });
    const wtRoot = path.join(repo, ".worktrees");
    await fs.mkdir(wtRoot, { recursive: true });
    const containerCard = await port.createCard({
      boardId: manifest.id, agentId: "lead", title: "Worktrees root", priority: "normal",
      workspace: { kind: "dir", path: wtRoot },
    });
    if (!rootCard.ok || !subCard.ok || !containerCard.ok) throw new Error("Failed to create cards");
    const child = await port.createCard({
      boardId: manifest.id, agentId: "dev", title: "Follow up", priority: "normal",
      parents: [rootCard.value.cardId],
    });
    if (!child.ok) throw new Error("Failed to create child");

    expect((await port.dispatch(manifest.id)).ok).toBe(true);
    await drainInternalBoardRuns(manifest.id);

    expect(await port.showCard(rootCard.value.cardId)).toMatchObject({ ok: true, value: { status: "done" } });
    expect(await port.showCard(subCard.value.cardId)).toMatchObject({ ok: true, value: { status: "done" } });
    expect(await port.showCard(containerCard.value.cardId)).toMatchObject({ ok: true, value: { status: "done" } });
    expect(await port.showCard(child.value.cardId)).toMatchObject({ ok: true, value: { status: "done" } });
  });

  it("re-checks shared workflow runner verification inside startInternalCard write lock (TOCTOU)", async () => {
    const dir = await makeTempDir("cs-ib-toctou-");
    const manifest = makeManifest(dir);
    const run = vi.fn(async () => agentOk("should-not-run"));
    const port = createInternalBoardPort({ manifest, stateDir: dir, run });
    const created = await port.createCard({
      boardId: manifest.id,
      agentId: "lead",
      title: "Workflow step",
      priority: "normal",
      labels: workflowCardLabels(manifest.workflows![0]!, "plan", false),
      idempotencyKey: workflowCardKey(manifest.id, "ship", 1, "plan"),
    });
    if (!created.ok) throw new Error(created.errors.join("; "));
    const boardFile = path.join(dir, `${manifest.id}.json`);

    let startPromise!: Promise<{ ok: boolean; errors?: string[] }>;
    await withWriteLock(boardFile, async () => {
      startPromise = port.startCard(created.value.cardId) as Promise<{ ok: boolean; errors?: string[] }>;
      await new Promise((resolve) => setTimeout(resolve, 25));
      const cards = JSON.parse(await fs.readFile(boardFile, "utf8")) as Array<Record<string, unknown>>;
      cards[0]!.agentId = "shared-helper";
      await fs.writeFile(boardFile, JSON.stringify(cards, null, 2), "utf8");
    });

    const result = await startPromise;
    expect(result).toMatchObject({ ok: false, errors: [expect.stringMatching(/changed before its runner was verified/)] });
    expect(run).not.toHaveBeenCalled();
  });

  it("dispatches waiting children when updateCard transitions a card to done, not when already done", async () => {
    const dir = await makeTempDir("cs-ib-update-done-");
    const run = vi.fn(async () => agentOk("child-ran"));
    const port = createInternalBoardPort({ stateDir: dir, run });
    const parent = await port.createCard({ boardId: "os-board", agentId: "lead", title: "Parent", priority: "normal" });
    if (!parent.ok) throw new Error(parent.errors.join("; "));
    const child = await port.createCard({ boardId: "os-board", agentId: "dev", title: "Child", priority: "normal", parents: [parent.value.cardId] });
    if (!child.ok) throw new Error(child.errors.join("; "));

    expect((await port.updateCard({ id: parent.value.cardId, patch: { status: "done" } })).ok).toBe(true);
    await drainInternalBoardRuns("os-board");
    expect(await port.showCard(child.value.cardId)).toMatchObject({ ok: true, value: { status: "done" } });
    expect(run).toHaveBeenCalledTimes(1);

    const lateChild = await port.createCard({ boardId: "os-board", agentId: "dev", title: "Late child", priority: "normal", parents: [parent.value.cardId] });
    if (!lateChild.ok) throw new Error(lateChild.errors.join("; "));
    expect((await port.updateCard({ id: parent.value.cardId, patch: { status: "done", notes: "note edit" } })).ok).toBe(true);
    await drainInternalBoardRuns("os-board");
    expect(await port.showCard(lateChild.value.cardId)).toMatchObject({ ok: true, value: { status: "todo" } });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("diffs onInternalBoardWrite notifications by card id across real create, update, and archive writes", async () => {
    const dir = await makeTempDir("cs-ib-observer-");
    const run = vi.fn(async () => agentOk("unused"));
    const port = createInternalBoardPort({ stateDir: dir, run });
    const events: Array<{ boardId: string; savedIds: string[]; changedIds: string[] }> = [];
    const unsub = onInternalBoardWrite(run, (boardId, saved, changed) => {
      events.push({
        boardId,
        savedIds: saved.map((card) => String(card.id)),
        changedIds: changed.map((card) => String(card.id)),
      });
    });
    try {
      const a = await port.createCard({ boardId: "os-board", agentId: "lead", title: "Card A", priority: "normal" });
      const b = await port.createCard({ boardId: "os-board", agentId: "lead", title: "Card B", priority: "normal" });
      const c = await port.createCard({ boardId: "os-board", agentId: "dev", title: "Card C", priority: "normal" });
      if (!a.ok || !b.ok || !c.ok) throw new Error("Failed to create observer test cards");

      expect(events).toEqual([
        { boardId: "os-board", savedIds: [a.value.cardId], changedIds: [a.value.cardId] },
        { boardId: "os-board", savedIds: [a.value.cardId, b.value.cardId], changedIds: [b.value.cardId] },
        { boardId: "os-board", savedIds: [a.value.cardId, b.value.cardId, c.value.cardId], changedIds: [c.value.cardId] },
      ]);

      events.length = 0;
      expect((await port.updateCard({ id: c.value.cardId, patch: { status: "running", notes: "in progress" } })).ok).toBe(true);
      expect(events).toEqual([
        { boardId: "os-board", savedIds: [a.value.cardId, b.value.cardId, c.value.cardId], changedIds: [c.value.cardId] },
      ]);

      events.length = 0;
      expect((await port.archiveCard({ id: a.value.cardId })).ok).toBe(true);
      expect(events).toEqual([
        { boardId: "os-board", savedIds: [a.value.cardId, b.value.cardId, c.value.cardId], changedIds: [a.value.cardId] },
      ]);

      // Remove archived card A and reverse order on disk before updating B: unchanged C must not replay.
      const boardFile = path.join(dir, "os-board.json");
      const raw = JSON.parse(await fs.readFile(boardFile, "utf8")) as Array<{ id: string }>;
      const reordered = raw.filter((card) => card.id !== a.value.cardId).reverse();
      await fs.writeFile(boardFile, JSON.stringify(reordered, null, 2), "utf8");
      events.length = 0;
      expect((await port.updateCard({ id: b.value.cardId, patch: { notes: "edited" } })).ok).toBe(true);
      expect(events).toEqual([
        { boardId: "os-board", savedIds: [c.value.cardId, b.value.cardId], changedIds: [b.value.cardId] },
      ]);
    } finally {
      unsub();
    }
  });

  it("preserves origin.localOnly when runAssign remembers a conversation route", async () => {
    const dir = await makeTempDir("cs-ib-local-origin-");
    const manifest = makeManifest(dir);
    const ledger = openLedger(":memory:");
    try {
      const run = vi.fn(async () => agentOk("done"));
      const { deps } = harness({
        run,
        ledger,
        boardStateDir: dir,
        readHostConfig: () => ({ agents: { defaults: { sandbox: { mode: "all", backend: "openshell" } } } }),
        manifestPath: path.join(dir, "squad.json"),
        authorizeAssignment: async () => ({
          sessionKey: "agent:lead:main",
          sessionId: "sess-1",
          localOnly: true,
        }),
      }, manifest);
      const res = await runPanelAction(deps, "assign", { member: "lead", task: "Local notice task" });
      expect(res).toMatchObject({ ok: true, started: true });
      await drainInternalBoardRuns(manifest.id);
      const saved = ledger.notificationState()!.target(`card:${res.ok ? res.cardId : ""}`, manifest.id);
      expect(saved?.target.localOnly).toBe(true);
    } finally {
      ledger.close();
    }
  });
});
