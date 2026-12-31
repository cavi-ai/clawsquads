import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { PANEL_PATH, registerControlUiPanel } from "../../src/control-ui/register.js";
import { hostPort } from "../../src/host/host.js";
import { cliWorkboardPort, gatewayWorkboardPort, workboardPort, workboardSessionBoardLookup } from "../../src/host/host-port.js";
import { openLedger } from "../../src/ledger/store.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "../../src/runners/gateway-rpc.js";
import { createStaticRegistry } from "../helpers/static-registry.js";

const cards = [{ id: "card-1", status: "todo" }, { id: "card-2", status: "done", metadata: { archivedAt: 5 } }];

function cli(reply: (argv: string[]) => ClawCommandResult) {
  const calls: string[][] = [];
  const port = cliWorkboardPort(async (argv) => {
    calls.push(argv);
    return reply(argv);
  });
  return { port, calls };
}

function gateway(reply: (method: string, params: unknown) => unknown) {
  const calls: { method: string; params: unknown; options: unknown }[] = [];
  const rest = cli(() => ({ code: 0, stdout: "{}", stderr: "" }));
  const port = gatewayWorkboardPort(async (method, params, options) => {
    calls.push({ method, params, options });
    return reply(method, params) as never;
  }, rest.port);
  return { port, calls, rest };
}

describe("the Workboard port", () => {
  it("lists the same cards through either adapter", async () => {
    const viaCli = cli(() => ({ code: 0, stdout: "", stderr: `[plugins] ready\n${JSON.stringify({ cards })}` }));
    const cursor = { position: 0, createdAt: 1, id: "card-1" };
    const viaGateway = gateway((_method, params) =>
      (params as { after?: unknown }).after ? { cards: [cards[1]] } : { cards: [cards[0]], nextCursor: cursor },
    );
    expect(await viaCli.port.listCards("squad-alpha")).toEqual({ ok: true, value: cards });
    expect(await viaGateway.port.listCards("squad-alpha")).toEqual({ ok: true, value: cards });
    expect(viaCli.calls).toEqual([["workboard", "list", "--board", "squad-alpha", "--json"]]);
    expect(viaGateway.calls.map((call) => [call.method, call.params])).toEqual([
      ["workboard.cards.list", { boardId: "squad-alpha" }],
      ["workboard.cards.list", { boardId: "squad-alpha", after: cursor }],
    ]);
  });

  it("refuses a repeated cursor instead of returning partial evidence or reading forever", async () => {
    const { port, calls } = gateway(() => ({ cards, nextCursor: { position: 0, createdAt: 1, id: "card-2" } }));
    expect(await port.listCards("squad-alpha")).toMatchObject({ ok: false, errors: ["Invalid Workboard page cursor."] });
    expect(calls).toHaveLength(2);
  });

  it("reads a bare card array and asks for archived cards by name", async () => {
    const { port, calls } = cli(() => ({ code: 0, stdout: JSON.stringify(cards), stderr: "" }));
    expect(await port.listCards("squad-alpha", { includeArchived: true })).toEqual({ ok: true, value: cards });
    expect(calls).toEqual([["workboard", "list", "--board", "squad-alpha", "--include-archived", "--json"]]);
  });

  it("does not let an unrelated JSON notice hide a board on stderr", async () => {
    const { port } = cli(() => ({ code: 0, stdout: '{"notice":"loaded"}', stderr: JSON.stringify({ cards }) }));
    expect(await port.listCards("squad-alpha")).toEqual({ ok: true, value: cards });
  });

  it.each(['{"cards":null}', '{"error":"offline"}', '[null]', '[[]]'])("refuses an invalid card list %s", async stdout => {
    const { port } = cli(() => ({ code: 0, stdout, stderr: "" }));
    expect(await port.listCards("squad-alpha")).toMatchObject({ ok: false, kind: "unreadable" });
  });

  it("tells a call the host refused from an answer it cannot read", async () => {
    const refused = cli(() => ({ code: 1, stdout: "", stderr: JSON.stringify({ error: { message: "board is locked" } }) }));
    expect(await refused.port.listCards("squad-alpha")).toEqual({ ok: false, kind: "refused", errors: ["board is locked"] });
    const silent = cli(() => ({ code: 0, stdout: "done", stderr: "" }));
    expect(await silent.port.listCards("squad-alpha")).toEqual({ ok: false, kind: "unreadable", errors: ["workboard list returned no readable card list"] });
    expect(await silent.port.showCard("card-1")).toEqual({ ok: false, kind: "unreadable", errors: ["workboard show returned no card"] });
    const down = gateway(() => {
      throw new Error("gateway closed");
    });
    expect(await down.port.listCards("squad-alpha")).toEqual({ ok: false, kind: "refused", errors: ["gateway closed"] });
    expect(await down.port.dispatch("squad-alpha")).toEqual({ ok: false, kind: "refused", errors: ["gateway closed"] });
    expect(await down.port.archiveCard({ id: "card-1", expectedUpdatedAt: 7 })).toEqual({ ok: false, kind: "unreadable", errors: ["gateway closed"] });
  });

  it("shows one card", async () => {
    const { port, calls } = cli(() => ({ code: 0, stdout: JSON.stringify({ card: cards[0] }), stderr: "" }));
    expect(await port.showCard("card-1")).toEqual({ ok: true, value: cards[0] });
    expect(calls).toEqual([["workboard", "show", "card-1", "--json"]]);
  });

  it("runs a board pass with restricted workspace access through either adapter", async () => {
    const viaCli = cli(() => ({ code: 0, stdout: JSON.stringify({ started: ["card-1"], startFailures: [] }), stderr: "" }));
    const viaGateway = gateway(() => ({ started: ["card-1"], startFailures: [] }));
    expect(await viaCli.port.dispatch("squad-alpha")).toEqual({ ok: true, value: { started: ["card-1"], startFailures: [] } });
    expect(await viaGateway.port.dispatch("squad-alpha")).toEqual({ ok: true, value: { started: ["card-1"], startFailures: [] } });
    expect(viaCli.calls).toEqual([["workboard", "dispatch", "--board", "squad-alpha", "--json"]]);
    expect(viaGateway.calls).toEqual([
      { method: "workboard.cards.dispatch", params: { boardId: "squad-alpha" }, options: { scopes: ["operator.write", "operator.read"] } },
    ]);
  });

  it("moves a card from a known revision through the gateway method, and without one through the CLI command", async () => {
    const { port, calls } = cli(() => ({ code: 0, stdout: "{}", stderr: "" }));
    expect(await port.moveCard({ id: "card-1", status: "done", expectedUpdatedAt: 7 })).toEqual({ ok: true, value: undefined });
    expect(await port.moveCard({ id: "card-1", status: "todo" })).toEqual({ ok: true, value: undefined });
    expect(await port.updateCard({ id: "card-1", expectedUpdatedAt: 7, patch: { status: "todo" } })).toEqual({ ok: true, value: undefined });
    expect(calls).toEqual([
      ["gateway", "call", "workboard.cards.move", "--params", JSON.stringify({ id: "card-1", status: "done", expectedUpdatedAt: 7 }), "--json"],
      ["workboard", "move", "card-1", "--status", "todo", "--json"],
      ["gateway", "call", "workboard.cards.update", "--params", JSON.stringify({ id: "card-1", expectedUpdatedAt: 7, patch: { status: "todo" } }), "--json"],
    ]);
  });

  it("archives a card from a known revision through the gateway method", async () => {
    const { port, calls } = cli(() => ({ code: 0, stdout: "{}", stderr: "" }));
    expect(await port.archiveCard({ id: "card-1", expectedUpdatedAt: 7 })).toEqual({ ok: true, value: undefined });
    expect(calls).toEqual([["gateway", "call", "workboard.cards.archive", "--params", JSON.stringify({ id: "card-1", archived: true, expectedUpdatedAt: 7 }), "--json"]]);
  });

  it("uses the SDK for writes when given and the CLI for card detail", async () => {
    const { port, calls, rest } = gateway(() => ({ cards: [] }));
    await port.showCard("card-1");
    await port.updateCard({ id: "card-1", patch: { status: "todo" } });
    expect(calls).toMatchObject([{ method: "workboard.cards.update", params: { id: "card-1", patch: { status: "todo" } } }]);
    expect(rest.calls.map((argv) => argv.slice(0, 3))).toEqual([["workboard", "show", "card-1"]]);
    const runs: string[][] = [];
    await workboardPort(async (argv) => {
      runs.push(argv);
      return { code: 0, stdout: JSON.stringify({ cards: [] }), stderr: "" };
    }).listCards("squad-alpha");
    expect(runs).toHaveLength(1);
  });
});

describe("the Workboard port: cards and boards", () => {
  it("shares projections per board, keeping write checks and post-mutation reads independent", async () => {
    const held = Promise.withResolvers<{ cards: typeof cards }>();
    const { port, calls } = gateway((method) => method === "workboard.cards.list" ? held.promise : {});
    const shared = { share: true };
    const reads = [port.listCards("one", shared), port.listCards("one", shared), port.listCards("two", shared), port.listCards("one")];
    expect(calls).toHaveLength(3);
    await port.archiveCard({ id: "card-1", expectedUpdatedAt: 1 });
    reads.push(port.listCards("one", shared));
    expect(calls).toHaveLength(5);
    held.resolve({ cards });
    expect((await Promise.all(reads)).every((read) => read.ok)).toBe(true);
    await port.listCards("one", shared);
    expect(calls).toHaveLength(6);
  });

  it("forgets a failed shared read", async () => {
    const { port, calls } = gateway(() => {
      if (calls.length === 1) throw new Error("offline");
      return { cards };
    });
    const read = () => port.listCards("one", { share: true });
    expect(await Promise.all([read(), read()])).toMatchObject([{ ok: false }, { ok: false }]);
    expect(await read()).toMatchObject({ ok: true, value: cards });
    expect(calls).toHaveLength(2);
  });

  const spec = { title: "--agent someone-else", agentId: "member-two", boardId: "squad-alpha", priority: "normal" as const, parents: ["card-1"], workspace: { kind: "dir" as const, path: "/repos/app" } };

  it("creates a card with its title as data and reads the new card's id from either stream", async () => {
    const { port, calls } = cli(() => ({ code: 0, stdout: "", stderr: '[plugins] {"card":{"id":"card-9","title":"x"}}' }));
    expect(await port.createCard(spec)).toEqual({ ok: true, value: { cardId: "card-9" } });
    expect(calls).toEqual([["gateway", "call", "workboard.cards.create", "--params", JSON.stringify(spec), "--json"]]);
  });

  it("tells a refused create from an answer that names no card", async () => {
    const refused = cli(() => ({ code: 1, stdout: "", stderr: "board is locked" }));
    expect(await refused.port.createCard(spec)).toMatchObject({ ok: false, kind: "refused", errors: [expect.stringContaining("board is locked")] });
    const silent = cli(() => ({ code: 0, stdout: '{"ok":true}', stderr: "" }));
    expect(await silent.port.createCard(spec)).toEqual({ ok: false, kind: "unreadable", errors: ["workboard.cards.create succeeded but reported no card id"] });
  });

  it("starts one card and names a board", async () => {
    const { port, calls } = cli((argv) => ({ code: 0, stdout: argv[2] === "workboard.boards.upsert" ? '{"board":{"id":"squad-alpha","name":"Alpha Squad"}}' : "{}", stderr: "" }));
    expect(await port.startCard("card-9")).toEqual({ ok: true, value: undefined });
    expect(await port.upsertBoard({ id: "squad-alpha", name: "Alpha Squad" })).toEqual({ ok: true, value: { id: "squad-alpha", name: "Alpha Squad" } });
    expect(calls).toEqual([
      ["gateway", "call", "workboard.cards.start", "--params", '{"id":"card-9"}', "--json"],
      ["gateway", "call", "workboard.boards.upsert", "--params", '{"id":"squad-alpha","name":"Alpha Squad"}', "--json"],
    ]);
    const noBoard = cli(() => ({ code: 0, stdout: "{}", stderr: "" }));
    expect(await noBoard.port.upsertBoard({ id: "squad-alpha", name: "Alpha Squad" })).toEqual({ ok: false, kind: "unreadable", errors: ["workboard.boards.upsert succeeded but reported no board"] });
  });

  it("lists the boards the host knows, named or not", async () => {
    const { port, calls } = cli(() => ({ code: 0, stdout: "", stderr: '[plugins] {"boards":[{"id":"squad-alpha","name":"Alpha Squad"},{"id":"squad-beta"}]}' }));
    expect(await port.listBoards()).toEqual({ ok: true, value: [{ id: "squad-alpha", name: "Alpha Squad" }, { id: "squad-beta" }] });
    expect(calls).toEqual([["gateway", "call", "workboard.boards.list", "--json"]]);
    const silent = cli(() => ({ code: 0, stdout: "not json", stderr: "" }));
    expect(await silent.port.listBoards()).toEqual({ ok: false, kind: "unreadable", errors: ["workboard.boards.list returned no JSON"] });
  });

  it("creates and starts through the gateway without a subprocess", async () => {
    const { port, calls, rest } = gateway(() => ({ card: { id: "card-9" } }));
    expect(await port.createCard(spec)).toEqual({ ok: true, value: { cardId: "card-9" } });
    await port.startCard("card-9");
    expect(calls.map(({ method }) => method)).toEqual(["workboard.cards.create", "workboard.cards.start"]);
    expect(rest.calls).toEqual([]);
  });

  it("reuses only a gateway-confirmed revision, including the epoch", async () => {
    const revision = { boardId: spec.boardId, epoch: "first", revision: 1 };
    const pages = [{ cards, revision }, { unchanged: true, revision }, { cards: [], revision: { ...revision, epoch: "new" } }];
    const { port, calls } = gateway(() => pages.shift());
    expect(await port.listCards(spec.boardId)).toEqual({ ok: true, value: cards });
    expect(await port.listCards(spec.boardId)).toEqual({ ok: true, value: cards });
    expect(calls[1]?.params).toEqual({ boardId: spec.boardId, sinceRevision: revision });
    expect(await port.listCards(spec.boardId)).toEqual({ ok: true, value: [] });
  });

  it("discards partial pages when the board changes between cursors", async () => {
    const revision = { boardId: spec.boardId, epoch: "a", revision: 3 };
    const pages = [
      { cards, revision, nextCursor: { position: 1, createdAt: 1, id: "card-2" } },
      { cards: [], revision: { ...revision, revision: 4 } },
      { cards: [], revision: { ...revision, revision: 4 } },
    ];
    const { port, calls } = gateway(() => pages.shift());
    expect(await port.listCards(spec.boardId)).toMatchObject({ ok: false, errors: [expect.stringContaining("changed")] });
    expect(await port.listCards(spec.boardId)).toEqual({ ok: true, value: [] });
    expect(calls[2]?.params).toEqual({ boardId: spec.boardId });
  });

  it("skips identical board writes while respecting later source edits", async () => {
    const board = { id: spec.boardId, name: "Alpha", orchestration: { defaultAssignee: "member-two" } };
    const replies = [{ boards: [board] }, { boards: [{ ...board, name: "Previous" }] }, { board }];
    const { port, calls } = gateway(() => replies.shift());
    expect(await port.upsertBoard(board)).toEqual({ ok: true, value: board });
    expect(await port.upsertBoard(board)).toEqual({ ok: true, value: board });
    expect(calls.map(({ method }) => method)).toEqual(["workboard.boards.list", "workboard.boards.list", "workboard.boards.upsert"]);
  });
});

describe("the host port", () => {
  it("tracks runtime voice entries without a gateway round trip or a CLI read", async () => {
    let config = { agents: { entries: { lead: { tts: { provider: "google" } } } } };
    const unavailable = async (): Promise<never> => { throw new Error("unexpected host access"); };
    const host = hostPort(unavailable, { callGateway: unavailable, readHostConfig: () => config });
    expect(await host.agentEntries()).toBe(config.agents.entries);
    config = { agents: { entries: { lead: { tts: { provider: "openai" } } } } };
    expect(await host.agentEntries()).toBe(config.agents.entries);
  });

  const entries = { "member-one": { tts: { provider: "acme" } } };
  const skillFile = "/srv/skills/notes/SKILL.md";

  it("answers each read in process when the gateway call and the runtime config are supplied", async () => {
    const started: string[][] = [];
    const host = hostPort(
      async (argv) => {
        started.push(argv);
        return { code: 1, stdout: "", stderr: "no CLI in this test" };
      },
      {
        callGateway: (async (method: string) =>
          method === "config.get"
            ? { hash: "h1", config: { agents: { entries } } }
            : { skills: [{ name: "notes", source: "openclaw-workspace", eligible: true, filePath: skillFile }] }) as GatewayRpcCaller,
        readHostConfig: () => ({ agents: { list: [{ id: "member-one" }] }, plugins: { entries: {} } }),
      },
    );
    expect(await host.agentEntries()).toEqual(entries);
    expect(await host.agentSkillFiles("member-one")).toEqual([{ name: "notes", source: "openclaw-workspace", filePath: skillFile }]);
    expect((await host.agentSkills("member-one")).list.map((skill) => skill.name)).toEqual(["notes"]);
    expect((await host.listAgents()).map((agent) => agent.id)).toEqual(["member-one"]);
    await host.libraryConfig();
    expect(started).toEqual([]);
  });

  it("answers each read with one CLI command when only the runner is supplied", async () => {
    const started: string[] = [];
    const replies: Record<string, unknown> = {
      "config get agents.entries --json": entries,
      "skills list --agent member-one --json": { skills: [{ name: "notes", source: "openclaw-workspace" }] },
      "agents list --json": [{ id: "member-one" }],
    };
    const host = hostPort(async (argv) => {
      started.push(argv.join(" "));
      return { code: 0, stdout: JSON.stringify(replies[argv.join(" ")] ?? {}), stderr: "" };
    });
    expect(await host.agentEntries()).toEqual(entries);
    expect(await host.agentSkillFiles("member-one")).toEqual([{ name: "notes", source: "openclaw-workspace" }]);
    expect((await host.listAgents()).map((agent) => agent.id)).toEqual(["member-one"]);
    expect(started).toEqual(Object.keys(replies));
  });
});

describe("host reads on a tab load", () => {
  it("starts no CLI process when the gateway call is supplied", async () => {
    const parsed = parseSquadManifest({
      schemaVersion: 1, id: "squad-alpha", name: "Alpha Squad", sharedDir: "/srv/squads/alpha/shared", privateRoot: "/srv/squads/alpha/private",
      coordinator: { id: "member-one", role: "planner" }, specialists: [{ id: "member-two", domain: "delivery" }],
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const registry = createStaticRegistry([{ id: "squad-alpha", path: "/srv/squads/squad-alpha/squad.json", manifest: parsed.manifest }]);
    const started: string[] = [];
    const stateDir = mkdtempSync(path.join(os.tmpdir(), "host-reads-"));
    const skillFile = path.join(stateDir, "SKILL.md");
    writeFileSync(skillFile, "# notes\n");
    const hostConfig = {
      agents: {
        defaults: { model: { primary: "acme/one" }, workspace: "/srv/workspaces" },
        list: [{ id: "member-one" }, { id: "member-two" }],
        entries: { "member-one": {}, "member-two": {} },
      },
      plugins: { entries: {} },
    };
    const answers: Record<string, unknown> = {
      "workboard.cards.list": { cards: [] },
      "workboard.boards.list": { boards: [{ id: "squad-alpha" }] },
      "skills.status": { skills: [{ name: "notes", source: "openclaw-workspace", eligible: true, filePath: skillFile }], workspaceDir: "/srv/workspaces/member-one" },
      "models.list": { models: [{ key: "acme/one", available: true }] },
      "config.get": { hash: "h1", config: hostConfig },
    };
    const routes: { path: string; handler: (req: unknown, res: unknown) => Promise<boolean> }[] = [];
    const api = {
      registerHttpRoute: (route: (typeof routes)[number]) => routes.push(route),
      on: () => undefined,
      session: { controls: { registerControlUiDescriptor: () => undefined } },
      logger: { info() {}, warn() {}, error() {}, debug() {} },
    } as unknown as OpenClawPluginApi;
    registerControlUiPanel(api, {
      registry,
      run: async (argv) => {
        started.push(argv.join(" "));
        return { code: 1, stdout: "", stderr: "no CLI in this test" };
      },
      callGateway: (async (method: string) => answers[method] ?? {}) as GatewayRpcCaller,
      hostConfig,
      readHostConfig: () => hostConfig,
      ledger: openLedger(":memory:"),
      lastSquadPath: path.join(stateDir, "panel-last-squad.json"),
      workflowProposalsDir: path.join(stateDir, "proposals"),
      prewarm: false,
    });
    const read = routes.find((route) => route.path === PANEL_PATH)!;
    for (const query of ["snapshot=1&squad=squad-alpha", "live=1&squad=squad-alpha", "catalog=1&squad=squad-alpha", "library=1&squad=squad-alpha", "workshop=1&squad=squad-alpha", "doctor=1&squad=squad-alpha", "skillChanges=1&squad=squad-alpha", "records=1&squad=squad-alpha", "scan=ephemerals&squad=squad-alpha", "history=1&squad=squad-alpha"]) {
      let body = "";
      await read.handler({ url: `${PANEL_PATH}?${query}`, method: "GET", headers: {} }, { writeHead() { return this; }, end(chunk?: string) { body = chunk ?? ""; return this; } });
      expect(body.length, query).toBeGreaterThan(0);
    }
    expect(started).toEqual([]);
  });
});

describe("native Workboard session board lookup", () => {
  const cardId = "12345678-1234-4234-8234-123456789abc";
  const sessionKey = `agent:scout:subagent:workboard-studio-${cardId}`;
  const page = { cards: [{ id: cardId, sessionKey, metadata: { automation: { boardId: "studio" } } }] };

  it("shares concurrent reads and reuses a board only after Workboard confirms its revision", async () => {
    let now = 0;
    const revision = { epoch: "first", revision: 1, sessionKey };
    const call = vi.fn<GatewayRpcCaller>().mockResolvedValue({ ...page, revision });
    const lookup = workboardSessionBoardLookup(call, () => now);
    expect(await Promise.all([lookup(sessionKey, cardId), lookup(sessionKey, cardId)])).toEqual(["studio", "studio"]);
    expect(call).toHaveBeenCalledTimes(1);

    now = 1_000;
    call.mockResolvedValueOnce({ unchanged: true, revision });
    expect(await lookup(sessionKey, cardId)).toBe("studio");
    expect(call).toHaveBeenNthCalledWith(2, "workboard.cards.list", { sessionKey, sinceRevision: revision }, expect.anything());

    now = 5 * 60_000;
    expect(await lookup(sessionKey, cardId)).toBe("studio");
    expect(call).toHaveBeenNthCalledWith(3, "workboard.cards.list", { sessionKey }, expect.anything());

    call.mockRejectedValue(new Error("gateway timeout"));
    expect(await lookup(sessionKey, cardId)).toBeNull();
    expect(call).toHaveBeenCalledTimes(5);

    call.mockResolvedValue({ cards: [] });
    expect(await lookup(sessionKey, cardId)).toBeNull();
    expect(call).toHaveBeenNthCalledWith(6, "workboard.cards.list", { sessionKey }, expect.anything());
  });

  it("requests the full card if the clock goes backward", async () => {
    let now = 300_000;
    const revision = { epoch: "first", revision: 1, sessionKey };
    const call = vi.fn<GatewayRpcCaller>().mockResolvedValueOnce({ ...page, revision }).mockResolvedValue({ cards: [] });
    const lookup = workboardSessionBoardLookup(call, () => now);
    expect(await lookup(sessionKey, cardId)).toBe("studio");

    now = 0;
    expect(await lookup(sessionKey, cardId)).toBeNull();
    expect(call).toHaveBeenNthCalledWith(2, "workboard.cards.list", { sessionKey }, expect.anything());
  });

  it("rejects an unchanged response for a different revision", async () => {
    const revision = { epoch: "first", revision: 1, sessionKey };
    const call = vi.fn<GatewayRpcCaller>()
      .mockResolvedValueOnce({ ...page, revision })
      .mockResolvedValueOnce({ unchanged: true, revision: { ...revision, epoch: "second" } });
    const lookup = workboardSessionBoardLookup(call);
    expect(await lookup(sessionKey, cardId)).toBe("studio");
    expect(await lookup(sessionKey, cardId)).toBeNull();
  });

  it("asks again after a refused or failed lookup", async () => {
    const call = vi.fn(async () => ({ cards: [] as unknown[] }));
    const lookup = workboardSessionBoardLookup(call as unknown as GatewayRpcCaller);
    expect(await lookup(sessionKey, cardId)).toBeNull();
    call.mockResolvedValue(page);
    expect(await lookup(sessionKey, cardId)).toBe("studio");
    expect(call).toHaveBeenCalledTimes(2);
  });
});

describe("putAttachment through the Gateway", () => {
  const upload = { cardId: "card-1", fileName: "report.md", contentBase64: Buffer.from("done\n").toString("base64") };
  const stored = (id: string, fileName: string, createdAt: number) => ({ id, cardId: "card-1", fileName, byteSize: 5, createdAt });

  it("returns the newest attachment with the uploaded name from OpenClaw's { card } reply", async () => {
    const { port, calls } = gateway(() => ({
      card: { id: "card-1", metadata: { attachments: [stored("old", "report.md", 1), stored("new", "report.md", 2), stored("other", "notes.md", 3)] } },
    }));
    expect(await port.putAttachment!(upload)).toEqual({ ok: true, value: stored("new", "report.md", 2) });
    expect(calls.map((call) => [call.method, call.params])).toEqual([
      ["workboard.cards.attachments.add", { id: "card-1", fileName: "report.md", contentBase64: upload.contentBase64 }],
    ]);
  });

  it.each([
    ["the card lists only other files", { card: { metadata: { attachments: [stored("other", "notes.md", 3)] } } }],
    ["the card carries no attachment list", { card: { metadata: {} } }],
    ["the reply is a bare attachment instead of the card", { attachment: stored("new", "report.md", 2) }],
  ])("fails cleanly when %s", async (_case, reply) => {
    const { port } = gateway(() => reply);
    expect(await port.putAttachment!(upload)).toMatchObject({
      ok: false, kind: "unreadable", errors: [expect.stringContaining("reported no attachment")],
    });
  });

  it("reports a Gateway rejection as refused", async () => {
    const { port } = gateway(() => { throw new Error("attachment too large"); });
    expect(await port.putAttachment!(upload)).toMatchObject({ ok: false, kind: "refused", errors: [expect.stringContaining("attachment too large")] });
  });
});
