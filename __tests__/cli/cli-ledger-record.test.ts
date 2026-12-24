import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { readRunReport } from "../../src/control-ui/data/views/records-data.js";
import { openLedger, type Ledger, type LedgerRun } from "../../src/ledger/store.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { workflowCardKey } from "../../src/workflow/workflow-run.js";
import { cliHarness } from "../helpers/cli-harness.js";
import { createStaticRegistry } from "../helpers/static-registry.js";

const roots: string[] = [];
afterEach(async () => {
  process.exitCode = undefined;
  while (roots.length) {
    const root = roots.pop();
    if (root) await fs.rm(root, { recursive: true, force: true });
  }
});
async function tempDir(): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-ledger-record-")));
  roots.push(dir);
  return dir;
}

const SQUAD = {
  schemaVersion: 1,
  id: "squad-alpha",
  sharedDir: "/srv/squads/squad-alpha/shared",
  privateRoot: "/srv/squads/squad-alpha/private",
  coordinator: { id: "atlas", role: "planner" },
  specialists: [
    { id: "vale", role: "builder", domain: "delivery" },
    { id: "rue", role: "reviewer", domain: "review" },
  ],
  workflows: [
    {
      id: "ship-change",
      steps: [
        { id: "plan", title: "Plan the change", runner: "atlas" },
        { id: "build", title: "Build it", runner: "vale", needs: ["plan"] },
        { id: "review", title: "Review it", runner: "rue", needs: ["build"] },
      ],
    },
  ],
};

/** The squad as the registry serves it, with its manifest on disk where the CLI reads it. */
async function squadOnDisk(): Promise<{ manifestPath: string; manifest: SquadManifest }> {
  const result = parseSquadManifest(SQUAD);
  if (!result.ok) throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
  const manifestPath = path.join(await tempDir(), "squad.json");
  await fs.writeFile(manifestPath, JSON.stringify(SQUAD));
  return { manifestPath, manifest: result.manifest };
}

const stepCard = (id: string, run: number, step: string) => ({
  id,
  status: "done",
  metadata: { automation: { idempotencyKey: workflowCardKey("squad-alpha", "ship-change", run, step) } },
});
const board: ClawCommandRunner = async (args) =>
  args[0] === "workboard" && args[1] === "list"
    ? {
        code: 0,
        stdout: JSON.stringify({
          cards: [
            stepCard("c-plan-1", 1, "plan"),
            stepCard("c-build-2", 2, "build"),
            stepCard("c-plan-2", 2, "plan"),
            stepCard("c-review-2", 2, "review"),
            { id: "c-loose", status: "done" },
          ],
        }),
        stderr: "",
      }
    : { code: 1, stdout: "", stderr: `unexpected ${args.join(" ")}` };
const boardDown: ClawCommandRunner = async () => ({ code: 1, stdout: "", stderr: "gateway down" });

const ledgerRun = (overrides: Partial<LedgerRun>): LedgerRun => ({
  cardId: "c-build-2",
  member: "vale",
  boardId: "squad-alpha",
  status: "completed",
  model: "acme/big",
  startedAt: 1_000,
  completedAt: 66_000,
  durationMs: 65_000,
  tokens: 1_500,
  inputTokens: 1_000,
  outputTokens: 500,
  toolCalls: 4,
  sampledAt: 70_000,
  ...overrides,
});

async function seeded(): Promise<Ledger> {
  const ledger = openLedger(path.join(await tempDir(), "ledger.sqlite"));
  ledger.recordRun(ledgerRun({ cardId: "c-plan-1", member: "atlas", model: "acme/small", durationMs: 10_000, tokens: 400, inputTokens: 300, outputTokens: 100, toolCalls: 1 }));
  ledger.recordRun(ledgerRun({ cardId: "c-plan-2", member: "atlas", model: "acme/small", durationMs: 20_000, tokens: 800, inputTokens: 500, outputTokens: 300, toolCalls: 1 }));
  ledger.recordRun(ledgerRun({}));
  ledger.recordReviewOutcome({ cardId: "c-build-2", squad: "squad-alpha", member: "vale", decision: "sent-back", note: "Shorter", at: 70_000 });
  ledger.recordReviewOutcome({ cardId: "c-build-2", squad: "squad-alpha", member: "vale", decision: "accepted", at: 90_000 });
  return ledger;
}

async function cliWith(runClawCommand: ClawCommandRunner = board, ledger?: Ledger) {
  const store = ledger ?? (await seeded());
  const { manifestPath, manifest } = await squadOnDisk();
  const json: unknown[] = [];
  const text: string[] = [];
  const cli = cliHarness({
    writeJson: (value) => json.push(value),
    writeText: (value) => text.push(value),
    ledger: store,
    registry: createStaticRegistry([{ id: "squad-alpha", path: manifestPath, manifest }]),
    runClawCommand,
    runReport: readRunReport,
  });
  return { cli, json, text, ledger: store };
}

const CARD_MARKDOWN = [
  "# Card c-build-2",
  "",
  "- Member: vale",
  "- Squad: squad-alpha",
  "- Workflow: ship-change run 2, step build",
  "- Outcome: completed",
  "- Review: sent back 1x, then accepted",
  "- Time: 1m 5s",
  "- Tokens: 1,500 (1,000 in, 500 out)",
  "- Cost: n/a",
  "- Tool calls: 4",
  "",
  "| Model | Runs | Tokens | Input | Output |",
  "| --- | --- | --- | --- | --- |",
  "| acme/big | 1 | 1,500 | 1,000 | 500 |",
].join("\n");

describe("clawsquads ledger record", () => {
  it("prints the newest run of a workflow, step by step, with totals", async () => {
    const { cli, json, ledger } = await cliWith();
    await cli.run("clawsquads ledger record", { squad: "squad-alpha", workflow: "ship-change", json: true });
    expect(json[0]).toMatchObject({
      squad: "squad-alpha",
      workflow: "ship-change",
      run: 2,
      steps: [
        { cardId: "c-plan-2", member: "atlas", link: { workflow: "ship-change", run: 2, step: "plan" }, firstPass: true },
        { cardId: "c-build-2", member: "vale", sentBack: 1, accepted: true, firstPass: false },
      ],
      pendingSteps: ["review"],
      totals: { tasks: 2, firstPass: 1, sentBack: 1, tokens: 2_300, durationMs: 85_000, toolCalls: 5 },
      byMember: [
        { member: "vale", tokens: 1_500 },
        { member: "atlas", tokens: 800 },
      ],
    });
    ledger.close();
  });

  it("--run picks an older run, and refuses a run number that is not one", async () => {
    const { cli, json, ledger } = await cliWith();
    await cli.run("clawsquads ledger record", { squad: "squad-alpha", workflow: "ship-change", run: "1", json: true });
    expect(json[0]).toMatchObject({ run: 1, steps: [{ cardId: "c-plan-1" }], pendingSteps: ["build", "review"], totals: { tasks: 1, tokens: 400 } });
    await expect(cli.run("clawsquads ledger record", { squad: "squad-alpha", workflow: "ship-change", run: "0", json: true })).rejects.toThrow(
      "ledger record: --run must be a positive whole number, got 0",
    );
    await expect(cli.run("clawsquads ledger record", { squad: "squad-alpha", workflow: "ship-change", run: "99", json: true })).rejects.toThrow(
      "ledger record: ship-change run 99 is not on the board",
    );
    ledger.close();
  });

  it("refuses a workflow the squad does not have, and a workflow with no run on the board", async () => {
    const { cli, ledger } = await cliWith();
    await expect(cli.run("clawsquads ledger record", { squad: "squad-alpha", workflow: "nope", json: true })).rejects.toThrow(
      "ledger record: squad-alpha has no workflow nope",
    );
    const empty = await cliWith(async () => ({ code: 0, stdout: JSON.stringify({ cards: [] }), stderr: "" }), ledger);
    await expect(empty.cli.run("clawsquads ledger record", { squad: "squad-alpha", workflow: "ship-change", json: true })).rejects.toThrow(
      "ledger record: ship-change has no run on the board",
    );
    ledger.close();
  });

  it("--html writes the run as a report page, and needs a workflow without a card", async () => {
    const { cli, json, text, ledger } = await cliWith();
    const target = path.join(await tempDir(), "run.html");
    await cli.run("clawsquads ledger record", { squad: "squad-alpha", workflow: "ship-change", html: target });
    const page = await fs.readFile(target, "utf8");
    expect(page.startsWith("<!doctype html>")).toBe(true);
    expect(page).toContain("<h1>ship-change run 2</h1>");
    expect(page).toContain("<b>2 of 3</b>steps recorded");
    expect(page).toContain("Not recorded yet: Review it.");
    expect(cli.logs).toEqual([`Wrote ${target}`]);
    expect([json, text]).toEqual([[], []]);
    await fs.writeFile(target, "existing content");
    await expect(cli.run("clawsquads ledger record", { squad: "squad-alpha", workflow: "ship-change", html: target })).rejects.toThrow("already exists");
    expect(await fs.readFile(target, "utf8")).toBe("existing content");
    const refusal = "ledger record: --html writes a workflow run: pass --workflow <id> without --card";
    await expect(cli.run("clawsquads ledger record", { card: "c-build-2", html: target })).rejects.toThrow(refusal);
    await expect(cli.run("clawsquads ledger record", { squad: "squad-alpha", card: "c-build-2", workflow: "ship-change", html: target })).rejects.toThrow(refusal);
    await expect(cli.run("clawsquads ledger record", { squad: "squad-alpha", html: target })).rejects.toThrow(refusal);
    ledger.close();
  });

  it("--card --md prints one card's record as Markdown, with its workflow step", async () => {
    const { cli, text, json, ledger } = await cliWith();
    await cli.run("clawsquads ledger record", { card: "c-build-2", md: true });
    expect(text).toEqual([CARD_MARKDOWN]);
    expect(json).toEqual([]);
    ledger.close();
  });

  it("with neither --json nor --md it logs the same record line by line", async () => {
    const { cli, text, ledger } = await cliWith();
    await cli.run("clawsquads ledger record", { card: "c-build-2" });
    expect(cli.logs).toEqual(CARD_MARKDOWN.split("\n"));
    expect(text).toEqual([]);
    ledger.close();
  });

  it("a card's record still prints when the board cannot be read, and says the link is missing", async () => {
    const { cli, json, ledger } = await cliWith(boardDown);
    await cli.run("clawsquads ledger record", { card: "c-build-2", json: true });
    expect(json[0]).toMatchObject({ cardId: "c-build-2", tokens: 1_500, sentBack: 1 });
    expect(json[0]).not.toHaveProperty("link");
    expect(cli.logs).toEqual([expect.stringContaining("ledger record: workflow link not read: ")]);
    ledger.close();
  });

  it("refuses a card with no recorded run, and a call that names neither a card nor a workflow", async () => {
    const { cli, ledger } = await cliWith();
    await expect(cli.run("clawsquads ledger record", { card: "nope", json: true })).rejects.toThrow("ledger record: no run is recorded for card nope");
    await expect(cli.run("clawsquads ledger record", { json: true })).rejects.toThrow("ledger record needs --card <id> or --workflow <id>");
    ledger.close();
  });

  it("an unavailable store prints ok:false and exits 1", async () => {
    const file = path.join(await tempDir(), "not-a-database.sqlite");
    await fs.writeFile(file, "garbage bytes, not a sqlite file");
    const broken = openLedger(file, { logger: { error: () => {} } });
    const { cli, json } = await cliWith(board, broken);
    await cli.run("clawsquads ledger record", { card: "c-build-2", json: true });
    expect(json[0]).toMatchObject({ ok: false });
    expect(process.exitCode).toBe(1);
    broken.close();
  });
});
