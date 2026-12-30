import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import type { WorkboardCardRecord, WorkboardPort } from "../../src/host/host-port.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { boardPortFor, createInternalBoardPort, drainInternalBoardRuns } from "../../src/workboard/adapters/index.js";
import { registerBoardAdvanceHook } from "../../src/workboard/advance-hook.js";
import { hasPendingCompletions } from "../../src/workboard/internal-board-recovery.js";

// A read-only port (panel render, status read) may record a finished run, but it must never
// start the cards that the completion released. A normal port does start them.

const BOARD = "ro-board";
const dirs: string[] = [];

afterEach(async () => {
  await drainInternalBoardRuns();
  vi.unstubAllEnvs();
  while (dirs.length) await fs.rm(dirs.pop()!, { recursive: true, force: true });
});

const agentOk = (text: string): ClawCommandResult => ({
  code: 0,
  stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text }] } }),
  stderr: "",
});

async function readDisk(dir: string): Promise<WorkboardCardRecord[]> {
  return JSON.parse(await fs.readFile(path.join(dir, `${BOARD}.json`), "utf8")) as WorkboardCardRecord[];
}

const statusOf = (cards: readonly WorkboardCardRecord[], id: string) => cards.find((card) => card.id === id)?.status;

/**
 * Leaves the parent card's finished run unrecorded: while the parent's agent runs, the board file
 * is replaced by a directory, so the completion write fails and is parked as a pending completion.
 * The child waits on the parent and only a recovery dispatch can start it.
 */
async function seedPendingCompletion(dir?: string) {
  if (!dir) {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-ro-recovery-"));
    dirs.push(dir);
  }
  const boardFile = path.join(dir, `${BOARD}.json`);
  const parked = path.join(dir, "parked-board.bak");
  const run = vi.fn(async (args: string[]): Promise<ClawCommandResult> => {
    const agentId = args[args.indexOf("--agent") + 1];
    if (agentId === "lead") {
      await fs.rename(boardFile, parked);
      await fs.mkdir(boardFile);
      return agentOk("parent finished");
    }
    return agentOk("child finished");
  });
  const writer = createInternalBoardPort({ stateDir: dir, run });
  const parent = await writer.createCard({ boardId: BOARD, agentId: "lead", title: "Parent", priority: "normal" });
  if (!parent.ok) throw new Error(parent.errors.join("; "));
  const child = await writer.createCard({ boardId: BOARD, agentId: "dev", title: "Child", priority: "normal", parents: [parent.value.cardId] });
  if (!child.ok) throw new Error(child.errors.join("; "));

  expect(await writer.dispatch(BOARD)).toMatchObject({ ok: true, value: { started: [parent.value.cardId] } });
  await drainInternalBoardRuns(BOARD);
  await fs.rm(boardFile, { recursive: true });
  await fs.rename(parked, boardFile);

  expect(hasPendingCompletions(boardFile)).toBe(true);
  const disk = await readDisk(dir);
  expect(statusOf(disk, parent.value.cardId)).toBe("running");
  expect(statusOf(disk, child.value.cardId)).toBe("todo");
  expect(run).toHaveBeenCalledTimes(1);
  return { dir, boardFile, run, parentId: parent.value.cardId, childId: child.value.cardId };
}

const readOnlyPort = (dir: string, run: (args: string[]) => Promise<ClawCommandResult>): WorkboardPort =>
  boardPortFor(null, { run, stateDir: dir, readOnly: true, explicitAdapter: "internal" });

const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

describe("internal board recovery honours readOnly ports", () => {
  it("reads a snapshot without settling a pending completion or notifying a dispatcher", async () => {
    const { dir, boardFile, run, parentId, childId } = await seedPendingCompletion();
    const listed = await readOnlyPort(dir, run).listCards(BOARD, { snapshot: true });
    if (!listed.ok) throw new Error(listed.errors.join("; "));
    expect(statusOf(listed.value, parentId)).toBe("running");
    expect(statusOf(listed.value, childId)).toBe("todo");
    expect(hasPendingCompletions(boardFile)).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("a readOnly listCards records the pending completion but starts no released card", async () => {
    const { dir, boardFile, run, parentId, childId } = await seedPendingCompletion();
    const listed = await readOnlyPort(dir, run).listCards(BOARD);
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(statusOf(listed.value, parentId)).toBe("done");
    expect(statusOf(listed.value, childId)).toBe("todo");
    expect(hasPendingCompletions(boardFile)).toBe(false);

    await settle();
    await drainInternalBoardRuns(BOARD);
    expect(run).toHaveBeenCalledTimes(1);
    expect(statusOf(await readDisk(dir), childId)).toBe("todo");

    // The released child is still startable by an explicit, writable dispatch.
    const writable = boardPortFor(null, { run, stateDir: dir, explicitAdapter: "internal" });
    expect(await writable.dispatch(BOARD)).toMatchObject({ ok: true, value: { started: [childId] } });
    await drainInternalBoardRuns(BOARD);
    expect(statusOf(await readDisk(dir), childId)).toBe("done");
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("a readOnly showCard records the pending completion but starts no released card", async () => {
    const { dir, run, parentId, childId } = await seedPendingCompletion();
    expect(await readOnlyPort(dir, run).showCard(parentId)).toMatchObject({ ok: true, value: { status: "done" } });

    await settle();
    await drainInternalBoardRuns(BOARD);
    expect(run).toHaveBeenCalledTimes(1);
    expect(statusOf(await readDisk(dir), childId)).toBe("todo");
  });

  it("hands a recovered completion from a read-only port to the board advancer", async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-ro-advancer-"));
    dirs.push(stateDir);
    vi.stubEnv("OPENCLAW_STATE_DIR", stateDir);
    const { dir, run, parentId, childId } = await seedPendingCompletion(path.join(stateDir, "clawsquads", "boards"));
    const parsed = parseSquadManifest({
      schemaVersion: 1, id: BOARD, sharedDir: "/srv/shared", privateRoot: "/srv/private",
      coordinator: { id: "lead" }, specialists: [{ id: "dev", domain: "development" }], board: { adapter: "internal" },
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    let stop: (() => void) | undefined;
    registerBoardAdvanceHook({
      on: (name: string, handler: () => void) => { if (name === "gateway_stop") stop = handler; },
      logger: { warn() {} },
    } as unknown as OpenClawPluginApi, {
      run, listManifests: () => [parsed.manifest], readHostConfig: () => ({ agents: { entries: { lead: {}, dev: {} } } }),
    });
    try {
      const listed = await readOnlyPort(dir, run).listCards(BOARD);
      expect(listed.ok && statusOf(listed.value, parentId)).toBe("done");
      await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
      await drainInternalBoardRuns(BOARD);
      expect(statusOf(await readDisk(dir), childId)).toBe("done");
    } finally {
      stop?.();
    }
  });

  it("a normal listCards records the pending completion and dispatches the released card", async () => {
    const { dir, run, parentId, childId } = await seedPendingCompletion();
    const port = boardPortFor(null, { run, stateDir: dir, explicitAdapter: "internal" });
    const listed = await port.listCards(BOARD);
    expect(listed.ok && statusOf(listed.value, parentId)).toBe("done");

    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    await drainInternalBoardRuns(BOARD);
    const disk = await readDisk(dir);
    expect(statusOf(disk, childId)).toBe("done");
    expect(run.mock.calls[1]![0]).toEqual(expect.arrayContaining(["--agent", "dev"]));
  });

  it("a readOnly listCards still blocks an interrupted run and never restarts it", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-ro-interrupted-"));
    dirs.push(dir);
    const run = vi.fn(async () => agentOk("unused"));
    const writer = createInternalBoardPort({ stateDir: dir, run, now: () => 1_000 });
    const card = await writer.createCard({ boardId: BOARD, agentId: "lead", title: "Crashed", priority: "normal" });
    if (!card.ok) throw new Error(card.errors.join("; "));
    // A run owned by a process that no longer exists.
    await writer.updateCard({
      id: card.value.cardId,
      patch: { status: "running", execution: { runId: "run_deadbeef0001", startedAt: 1_000, ownerPid: 999_999, ownerStartedAt: 1 } },
    });

    const listed = await boardPortFor(null, { run, stateDir: dir, readOnly: true, explicitAdapter: "internal", now: () => 2_000 }).listCards(BOARD);
    expect(listed.ok && listed.value.find((entry) => entry.id === card.value.cardId)).toMatchObject({
      status: "blocked",
      execution: { finishedAt: 2_000 },
    });
    await settle();
    expect(run).not.toHaveBeenCalled();
  });
});
