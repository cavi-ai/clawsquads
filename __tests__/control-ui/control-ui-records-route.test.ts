import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { PANEL_PATH, registerControlUiPanel } from "../../src/control-ui/register.js";
import { openLedger, type Ledger } from "../../src/ledger/store.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { workflowCardKey } from "../../src/workflow/workflow-run.js";
import { createStaticRegistry } from "../helpers/static-registry.js";

type Route = { path: string; handler: (req: unknown, res: unknown) => Promise<unknown> };

function manifest(): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    name: "Alpha Squad",
    sharedDir: "/srv/squads/alpha/shared",
    privateRoot: "/srv/squads/alpha/private",
    coordinator: { id: "member-one", role: "planner" },
    specialists: [{ id: "member-two", domain: "delivery" }],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

const NOW = Date.now();

function ledgerWithOneTask(): Ledger {
  const ledger = openLedger(":memory:");
  ledger.recordRun({
    cardId: "c1",
    member: "member-two",
    boardId: "squad-alpha",
    status: "completed",
    startedAt: NOW - 20 * 60_000,
    completedAt: NOW - 10 * 60_000,
    durationMs: 10 * 60_000,
    tokens: 64_000,
    inputTokens: 50_000,
    outputTokens: 14_000,
    model: "anthropic/claude-opus-5-5",
    sampledAt: NOW - 10 * 60_000,
  });
  return ledger;
}

function harness(ledger: Ledger = ledgerWithOneTask(), cards: unknown[] = [{ id: "c1", title: "Ship the pricing page", status: "done" }]) {
  const calls: string[][] = [];
  const run: ClawCommandRunner = async (args) => {
    calls.push(args);
    if (args[0] === "workboard" && args[1] === "list") return { code: 0, stdout: JSON.stringify({ cards }), stderr: "" };
    if (args[0] === "agents") return { code: 0, stdout: "[]", stderr: "" };
    if (args[0] === "models") return { code: 0, stdout: JSON.stringify({ models: [{ key: "anthropic/claude-opus-5-5", local: true }] }), stderr: "" };
    if (args[0] === "config") return { code: 0, stdout: "{}", stderr: "" };
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  const routes: Route[] = [];
  const api = {
    registerHttpRoute: (route: Route) => routes.push(route),
    on: () => {},
    session: { controls: { registerControlUiDescriptor: () => {} } },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  } as unknown as OpenClawPluginApi;
  const dir = mkdtempSync(path.join(os.tmpdir(), "panel-records-"));
  registerControlUiPanel(api, {
    registry: createStaticRegistry([{ id: "squad-alpha", path: "/srv/squads/squad-alpha/squad.json", manifest: manifest() }]),
    run,
    ledger,
    lastSquadPath: path.join(dir, "panel-last-squad.json"),
    workflowProposalsDir: path.join(dir, "workflow-proposals"),
    prewarm: false,
  });
  const get = routes.find((route) => route.path === PANEL_PATH)!;
  const read = async (query: string, headers: Record<string, string> = {}) => {
    const res = { statusCode: 0, body: "" };
    const io = {
      writeHead(status: number) {
        res.statusCode = status;
        return this;
      },
      end(chunk?: string) {
        res.body = chunk ?? "";
        return this;
      },
    };
    await get.handler({ url: PANEL_PATH + query, method: "GET", headers }, io);
    return res;
  };
  return { read, calls };
}

const boardReads = (calls: string[][]): number => calls.filter((args) => args[0] === "workboard" && args[1] === "list").length;

describe("the Records view's reads", () => {
  it("uses the host catalog already read for setup without requesting the models again", async () => {
    const { read, calls } = harness();
    expect((await read("?catalog=1")).statusCode).toBe(200);
    const res = await read("?records=1");
    expect(JSON.parse(res.body).html).toContain("100% of tokens ran on local models");
    expect(calls.filter(([command]) => command === "models")).toHaveLength(1);
  });

  it("?records=1 answers with the squad's charts and task list from one board read", async () => {
    const { read, calls } = harness();
    const res = await read("?records=1");
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body) as { ok: boolean; html: string; tasks: number };
    expect(body.ok).toBe(true);
    expect(body.tasks).toBe(1);
    expect(body.html).toContain('data-viz="tokens-by-member"');
    expect(body.html).toContain('data-record="c1">Ship the pricing page</button>');
    expect(boardReads(calls)).toBe(1);
  });

  it("?record=<card> answers with that task's record, and 404 for a card with none", async () => {
    const { read } = harness();
    const found = await read("?record=c1");
    expect(found.statusCode).toBe(200);
    expect(JSON.parse(found.body).html).toContain("<h2>Ship the pricing page</h2>");
    const missing = await read("?record=nope");
    expect(missing.statusCode).toBe(404);
    expect(JSON.parse(missing.body)).toEqual({ ok: false, errors: ["No task is recorded for card nope in squad squad-alpha."] });
  });

  it("?report=<workflow>&run=<n> answers with that run's page and its file name, and 404 for a run with no task", async () => {
    const linked = [{ id: "c1", title: "Ship the pricing page", status: "done", metadata: { automation: { idempotencyKey: workflowCardKey("squad-alpha", "ship", 2, "build") } } }];
    const { read } = harness(ledgerWithOneTask(), linked);
    const found = await read("?report=ship&run=2");
    expect(found.statusCode).toBe(200);
    const body = JSON.parse(found.body) as { ok: boolean; filename: string; content: string };
    expect(body.filename).toBe("squad-alpha-ship-run-2.html");
    expect(body.content).toContain("<h1>ship run 2</h1>");
    expect(body.content).toContain("<p>Alpha Squad · ");
    expect(body.content).toContain('<th scope="row">build</th><td class="rep-task">Ship the pricing page</td><td>member-two</td>');
    expect(JSON.parse((await read("?record=c1")).body).html).toContain('data-run-report="ship" data-run="2"');
    const missing = await read("?report=ship&run=9");
    expect(missing.statusCode).toBe(404);
    expect(JSON.parse(missing.body)).toEqual({ ok: false, errors: ["No task is recorded for run 9 of workflow ship in squad squad-alpha."] });
    expect((await read("?report=ship&run=2", { origin: "null" })).statusCode).toBe(401);
  });

  it("refuses a cross-site read without the page's read token", async () => {
    const { read, calls } = harness();
    expect((await read("?records=1", { origin: "null" })).statusCode).toBe(401);
    expect((await read("?record=c1", { origin: "null" })).statusCode).toBe(401);
    expect(boardReads(calls)).toBe(0);
  });

  it("the page carries the Records view and reads no records while it loads", async () => {
    const { read, calls } = harness();
    const page = await read("");
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('<a href="#results">Results</a>');
    expect(page.body).toContain('id: "records", label: "Run Records"');
    expect(page.body).toContain('<section class="view" id="view-records" hidden></section>');
    expect(boardReads(calls)).toBe(0);
  });
});
