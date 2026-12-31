import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import type { ClawCommandResult, ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "../../src/runners/gateway-rpc.js";
import { createInternalBoardPort, drainInternalBoardRuns } from "../../src/workboard/adapters/index.js";
import { registerBoardAdvanceHook } from "../../src/workboard/advance-hook.js";
import { onInternalBoardWrite } from "../../src/workboard/internal-board-observers.js";

function manifest(id: string, coordinator: string, specialists: string[] = []): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id,
    sharedDir: "/srv/" + id + "/shared",
    privateRoot: "/srv/" + id + "/private",
    coordinator: { id: coordinator },
    specialists: specialists.map((s) => ({ id: s, domain: "delivery" })),
  });
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.manifest;
}

const MANIFESTS = [manifest("squad-alpha", "member-one", ["member-two"])];
const HOST_CONFIG = { agents: { entries: { "member-one": {}, "member-two": {} } } };

type HookOptions = {
  run: ClawCommandRunner;
  callGateway?: GatewayRpcCaller;
  checkBoard?: (squadId: string) => void;
  afterPass?: (squadId: string) => Promise<void>;
};

function register(options: HookOptions) {
  const handlers: Record<string, (event: unknown, ctx: unknown) => void> = {};
  const warn = vi.fn();
  const api = {
    on: (name: string, fn: (event: unknown, ctx: unknown) => void) => { handlers[name] = fn; },
    logger: { warn, info() {}, error() {}, debug() {} },
  } as unknown as OpenClawPluginApi;
  registerBoardAdvanceHook(api, {
    listManifests: () => MANIFESTS,
    readHostConfig: () => HOST_CONFIG,
    run: options.run,
    ...(options.callGateway ? { callGateway: options.callGateway } : {}),
    ...(options.checkBoard ? { checkBoard: options.checkBoard } : {}),
    ...(options.afterPass ? { afterPass: options.afterPass } : {}),
  });
  return {
    end: (agentId: string) => handlers["agent_end"]!({ success: true }, { agentId }),
    stop: () => handlers["gateway_stop"]!(undefined, undefined),
    warn,
  };
}

const flush = async () => {
  for (let i = 0; i < 3; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const agentOk = (text: string): ClawCommandResult => ({
  code: 0,
  stdout: JSON.stringify({ status: "ok", result: { payloads: [{ text }] } }),
  stderr: "",
});

const dirs: string[] = [];
afterEach(async () => {
  await drainInternalBoardRuns();
  while (dirs.length) await fs.rm(dirs.pop()!, { recursive: true, force: true });
});

async function tempBoardDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-settle-"));
  dirs.push(dir);
  return dir;
}

describe("board pass settlement survives a failing dispatch", () => {
  it("runs checkBoard and the branch review when the host reports an unrelated card failed to start", async () => {
    const callGateway = vi.fn(async (method: string) => {
      if (method === "workboard.cards.list") return { cards: [] };
      if (method === "workboard.cards.dispatchWithOptions") {
        return { started: ["card-ok"], startFailures: [{ cardId: "card-unrelated", error: "agent session is busy" }] };
      }
      throw new Error(`unexpected ${method}`);
    });
    const run = vi.fn(async (): Promise<ClawCommandResult> => ({ code: 0, stdout: "{}", stderr: "" }));
    const checkBoard = vi.fn();
    const afterPass = vi.fn(async () => {});
    const { end } = register({ run, callGateway: callGateway as unknown as GatewayRpcCaller, checkBoard, afterPass });

    end("member-one");
    await flush();
    expect(callGateway.mock.calls.map((call) => call[0])).toEqual(["workboard.cards.list", "workboard.cards.dispatchWithOptions"]);
    expect(checkBoard.mock.calls).toEqual([["squad-alpha"]]);
    expect(afterPass.mock.calls).toEqual([["squad-alpha"]]);
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    ["the gateway dispatch call rejects", "gateway", /board is locked/],
    ["the CLI dispatch exits non-zero", "cli-exit", /board pass for squad-alpha failed/],
    ["the CLI dispatch cannot spawn", "cli-throw", /spawn ENOENT/],
  ] as const)("runs checkBoard and the branch review when %s", async (_label, mode, warning) => {
    const run = vi.fn(async (args: string[]): Promise<ClawCommandResult> => {
      if (args[1] === "list") return { code: 0, stdout: '{"cards":[]}', stderr: "" };
      if (mode === "cli-throw") throw new Error("spawn ENOENT");
      return { code: 1, stdout: "", stderr: "dispatch refused by host" };
    });
    const callGateway = mode === "gateway"
      ? (vi.fn(async (method: string) => {
          if (method === "workboard.cards.list") return { cards: [] };
          throw new Error("board is locked");
        }) as unknown as GatewayRpcCaller)
      : undefined;
    const checkBoard = vi.fn();
    const afterPass = vi.fn(async () => {});
    const { end, warn } = register({ run, ...(callGateway ? { callGateway } : {}), checkBoard, afterPass });

    expect(() => end("member-two")).not.toThrow();
    await flush();
    expect(warn.mock.calls.map((call) => String(call[0]))).toEqual(expect.arrayContaining([expect.stringMatching(warning)]));
    expect(checkBoard.mock.calls).toEqual([["squad-alpha"]]);
    expect(afterPass.mock.calls).toEqual([["squad-alpha"]]);
  });

  it("settles once per coalesced pass, including the follow-up pass after a failure", async () => {
    const releases: Array<() => void> = [];
    const run = vi.fn((): Promise<ClawCommandResult> => new Promise((_resolve, reject) => {
      releases.push(() => reject(new Error("host restarting")));
    }));
    const checkBoard = vi.fn();
    const { end } = register({ run, checkBoard });

    end("member-one");
    await flush();
    end("member-two");
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
    expect(checkBoard).not.toHaveBeenCalled();
    releases.shift()!();
    await flush();
    expect(checkBoard).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(2);
    releases.shift()!();
    await flush();
    expect(checkBoard).toHaveBeenCalledTimes(2);
  });
});

describe("internal board writes request a branch review", () => {
  it("requests a review for review, blocked, and done transitions only", async () => {
    const dir = await tempBoardDir();
    const run = vi.fn(async () => agentOk("unused"));
    const reviewed: string[] = [];
    register({ run, afterPass: async (squadId) => { reviewed.push(squadId); } });
    const port = createInternalBoardPort({ stateDir: dir, run });

    const card = await port.createCard({ boardId: "squad-alpha", agentId: "member-two", title: "Ship", priority: "normal", status: "scheduled" });
    if (!card.ok) throw new Error(card.errors.join("; "));
    const id = card.value.cardId;
    await flush();
    expect(reviewed).toEqual([]);

    for (const status of ["triage", "scheduled"] as const) {
      expect((await port.moveCard({ id, status })).ok).toBe(true);
      await flush();
    }
    expect(reviewed).toEqual([]);

    expect((await port.moveCard({ id, status: "review" })).ok).toBe(true);
    await flush();
    expect(reviewed).toEqual(["squad-alpha"]);

    expect((await port.moveCard({ id, status: "blocked" })).ok).toBe(true);
    await flush();
    expect(reviewed).toEqual(["squad-alpha", "squad-alpha"]);

    expect((await port.moveCard({ id, status: "done" })).ok).toBe(true);
    await flush();
    expect(reviewed).toEqual(["squad-alpha", "squad-alpha", "squad-alpha"]);
    expect(run).not.toHaveBeenCalled();
  });

  it("requests a review when a real internal card run finishes", async ({ onTestFinished }) => {
    const dir = await tempBoardDir();
    const run = vi.fn(async () => agentOk("shipped"));
    const reviewed: string[] = [];
    // Observe the committed write before the review hook, even if the card finishes in one tick.
    let reviewsBeforeDone: string[] | undefined;
    onTestFinished(onInternalBoardWrite(run, (_boardId, _cards, changed) => {
      if (changed.some(card => card.status === "done")) reviewsBeforeDone ??= [...reviewed];
    }));
    register({ run, afterPass: async (squadId) => { reviewed.push(squadId); } });
    const port = createInternalBoardPort({ stateDir: dir, run });
    const card = await port.createCard({ boardId: "squad-alpha", agentId: "member-two", title: "Ship", priority: "normal" });
    if (!card.ok) throw new Error(card.errors.join("; "));

    expect(await port.dispatch("squad-alpha")).toMatchObject({ ok: true, value: { started: [card.value.cardId] } });
    expect(reviewed).toEqual([]);
    await drainInternalBoardRuns("squad-alpha");
    await flush();
    expect(reviewsBeforeDone).toEqual([]);
    expect(reviewed).toEqual(["squad-alpha"]);
    expect(await port.showCard(card.value.cardId)).toMatchObject({ ok: true, value: { status: "done" } });
  });

  it("keeps every listener on a shared runner and stops only the one that unsubscribed", async () => {
    const dir = await tempBoardDir();
    const run = vi.fn(async () => agentOk("unused"));
    const first: string[] = [];
    const second: string[] = [];
    const hookA = register({ run, afterPass: async (squadId) => { first.push(squadId); } });
    register({ run, afterPass: async (squadId) => { second.push(squadId); } });
    const observed: string[] = [];
    const stopObserver = onInternalBoardWrite(run, (_boardId, _cards, changed) => {
      observed.push(...changed.map((card) => String(card.status)));
    });
    const throwing = onInternalBoardWrite(run, () => { throw new Error("listener crashed"); });
    const port = createInternalBoardPort({ stateDir: dir, run });

    try {
      const card = await port.createCard({ boardId: "squad-alpha", agentId: "member-two", title: "Ship", priority: "normal", status: "scheduled" });
      if (!card.ok) throw new Error(card.errors.join("; "));
      const id = card.value.cardId;

      expect((await port.moveCard({ id, status: "review" })).ok).toBe(true);
      await flush();
      expect(first).toEqual(["squad-alpha"]);
      expect(second).toEqual(["squad-alpha"]);
      expect(observed).toEqual(["scheduled", "review"]);

      hookA.stop();
      expect((await port.moveCard({ id, status: "blocked" })).ok).toBe(true);
      await flush();
      expect(first).toEqual(["squad-alpha"]);
      expect(second).toEqual(["squad-alpha", "squad-alpha"]);
      expect(observed).toEqual(["scheduled", "review", "blocked"]);

      stopObserver();
      expect((await port.moveCard({ id, status: "review" })).ok).toBe(true);
      await flush();
      expect(second).toEqual(["squad-alpha", "squad-alpha", "squad-alpha"]);
      expect(observed).toEqual(["scheduled", "review", "blocked"]);
      expect(await port.showCard(id)).toMatchObject({ ok: true, value: { status: "review" } });
    } finally {
      stopObserver();
      throwing();
    }
  });

  it("ignores writes made through a different runner", async () => {
    const dir = await tempBoardDir();
    const hookRun = vi.fn(async () => agentOk("unused"));
    const otherRun = vi.fn(async () => agentOk("unused"));
    const reviewed: string[] = [];
    register({ run: hookRun, afterPass: async (squadId) => { reviewed.push(squadId); } });
    const port = createInternalBoardPort({ stateDir: dir, run: otherRun });
    const card = await port.createCard({ boardId: "squad-alpha", agentId: "member-two", title: "Ship", priority: "normal", status: "scheduled" });
    if (!card.ok) throw new Error(card.errors.join("; "));
    expect((await port.moveCard({ id: card.value.cardId, status: "review" })).ok).toBe(true);
    await flush();
    expect(reviewed).toEqual([]);
  });

  it("does not run checkBoard or afterPass when the squad manifest vanishes before the scheduled pass executes", async () => {
    const checkBoard = vi.fn();
    const afterPass = vi.fn(async () => {});
    const run = vi.fn(async () => agentOk("unused"));
    let listCalls = 0;
    let emit: ((event: unknown, ctx: unknown) => void) | undefined;
    registerBoardAdvanceHook({
      on: (name, handler) => { if (name === "agent_end") emit = handler as typeof emit; },
      logger: { warn: () => {} },
    } as unknown as OpenClawPluginApi, {
      checkBoard,
      afterPass,
      listManifests: () => (listCalls++ === 0 ? MANIFESTS : []),
      readHostConfig: () => ({}),
      run,
    });
    emit?.({ success: true }, { agentId: "member-two", sessionKey: "agent:member-two:workboard-card-1" });
    await flush();
    expect(listCalls).toBe(2);
    expect(checkBoard).not.toHaveBeenCalled();
    expect(afterPass).not.toHaveBeenCalled();
  });
});
