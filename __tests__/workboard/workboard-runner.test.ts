import { describe, expect, it, vi } from "vitest";

import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import type { BoardUpsertSpec } from "../../src/workboard/board-spec.js";
import type { SquadCardSpec } from "../../src/workboard/card-spec.js";
import { parseCardId, workboardCreateCardCallArgs, workboardUpsertBoardArgs } from "../../src/host/host-port.js";
import { createSquadCard, upsertBoard } from "../../src/workboard/workboard-runner.js";

const spec: SquadCardSpec = {
  title: "triage inbox",
  agentId: "member-two",
  boardId: "squad-alpha",
  priority: "normal",
};

const boardSpec: BoardUpsertSpec = { id: "squad-alpha", name: "Alpha Squad" };

const ok = (stdout: string): ClawCommandResult => ({ code: 0, stdout, stderr: "" });
const fail = (stdout: string, stderr = ""): ClawCommandResult => ({ code: 1, stdout, stderr });

describe("parseCardId", () => {
  it("reads a top-level id", () => {
    expect(parseCardId('{"id":"card-1"}')).toBe("card-1");
  });
  it("reads a nested card.id behind the [plugins] log prefix", () => {
    expect(parseCardId('[plugins] {"card":{"id":"card-2","title":"x"}}')).toBe("card-2");
    expect(parseCardId('[plugins] {\n  "card": {"id":"card-3"}\n}')).toBe("card-3");
    expect(parseCardId('[plugins] loaded {board}\n{"id":"card-4"}')).toBe("card-4");
  });
  it("is undefined when there is no id", () => {
    expect(parseCardId("nothing here")).toBeUndefined();
    expect(parseCardId('{"title":"x"}')).toBeUndefined();
  });
});

describe("createSquadCard", () => {
  it("creates the card and returns its id", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(ok('{"id":"card-9"}'));
    await expect(createSquadCard(spec, run)).resolves.toEqual({ ok: true, cardId: "card-9" });
    expect(run).toHaveBeenCalledWith(workboardCreateCardCallArgs(spec));
  });

  it("sends a title that starts with a dash as data, never as a CLI option", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(ok('{"card":{"id":"card-9"}}'));
    await createSquadCard({ ...spec, title: "--board other-squad" }, run);
    const args = run.mock.calls[0]![0];
    expect(args.slice(0, 4)).toEqual(["gateway", "call", "workboard.cards.create", "--params"]);
    expect(JSON.parse(args[4]!).title).toBe("--board other-squad");
    expect(args).not.toContain("--board other-squad");
  });

  it("surfaces the CLI's message when creation fails", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(fail('{"message":"board not found"}'));
    await expect(createSquadCard(spec, run)).resolves.toEqual({ ok: false, errors: ["board not found"] });
  });

  it("fails when the CLI succeeds but reports no card id", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(ok("{}"));
    const result = await createSquadCard(spec, run);
    expect(result.ok).toBe(false);
  });
});

describe("workboardUpsertBoardArgs", () => {
  it("builds the gateway call argv for the board upsert", () => {
    expect(workboardUpsertBoardArgs(boardSpec)).toEqual([
      "gateway", "call", "workboard.boards.upsert",
      "--params", JSON.stringify(boardSpec), "--json",
    ]);
  });
});

describe("upsertBoard", () => {
  // The host method answers `{ board }` (extensions/workboard/src/gateway-workspace-methods.ts,
  // `return { board: await store.upsertBoard(requestParams) }`); the rig's reconcile stage caught the
  // envelope leaking through as board.board.
  it("upserts the board and returns the board out of the gateway's { board } answer", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(
      ok('{"board":{"id":"squad-alpha","name":"Alpha Squad","createdAt":1,"updatedAt":1}}'),
    );
    const result = await upsertBoard(run, boardSpec);
    expect(run).toHaveBeenCalledWith(workboardUpsertBoardArgs(boardSpec));
    expect(result).toEqual({ ok: true, board: { id: "squad-alpha", name: "Alpha Squad", createdAt: 1, updatedAt: 1 } });
  });

  it("fails when the answer carries no board object", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(ok('{"id":"squad-alpha"}'));
    const result = await upsertBoard(run, boardSpec);
    expect(result).toEqual({ ok: false, errors: ["workboard.boards.upsert succeeded but reported no board"] });
  });

  it("surfaces the CLI's error message when the upsert fails", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(
      fail('{"message":"board not found"}'),
    );
    const result = await upsertBoard(run, boardSpec);
    expect(result).toEqual({ ok: false, errors: ["board not found"] });
  });

  it("fails when the CLI succeeds but reports nothing parseable", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(ok("nothing here"));
    const result = await upsertBoard(run, boardSpec);
    expect(result.ok).toBe(false);
  });
});

describe("workboardCreateCardCallArgs", () => {
  it("builds a gateway call with parents and idempotencyKey", () => {
    expect(workboardCreateCardCallArgs({ ...spec, parents: ["c1"], idempotencyKey: "k" })).toEqual([
      "gateway", "call", "workboard.cards.create", "--params",
      JSON.stringify({ title: "triage inbox", agentId: "member-two", boardId: "squad-alpha", priority: "normal", parents: ["c1"], idempotencyKey: "k" }),
      "--json",
    ]);
  });
});

describe("workboardCreateCardCallArgs: workspace", () => {
  it("carries a dir workspace as the top-level `workspace` param workboard.cards.create accepts", () => {
    const args = workboardCreateCardCallArgs({ ...spec, workspace: { kind: "dir", path: "/repos/app" } });
    expect(JSON.parse(args[4]!)).toEqual({
      title: "triage inbox", agentId: "member-two", boardId: "squad-alpha", priority: "normal",
      workspace: { kind: "dir", path: "/repos/app" },
    });
  });
});

describe("createSquadCard: linked cards", () => {
  it("returns the card id from {card:{id}}", async () => {
    const run = vi.fn(async () => ok(JSON.stringify({ card: { id: "card-9" } })));
    await expect(createSquadCard(spec, run)).resolves.toEqual({ ok: true, cardId: "card-9" });
  });
  it("surfaces the host error", async () => {
    const run = vi.fn(async () => fail("", JSON.stringify({ error: { message: "card not found: c1" } })));
    const r = await createSquadCard({ ...spec, parents: ["c1"] }, run);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.errors[0]).toContain("card not found: c1");
  });
});
