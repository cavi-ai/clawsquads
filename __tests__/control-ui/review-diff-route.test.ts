import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { PANEL_PATH, registerControlUiPanel } from "../../src/control-ui/register.js";
import { cliGitPort } from "../../src/host/git-port.js";
import type { LedgerCardBranch } from "../../src/ledger/ports/card-branches.js";
import { openLedger, type Ledger } from "../../src/ledger/store.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { createStaticRegistry } from "../helpers/static-registry.js";
import { makeRepo, removeAll } from "../host/git-repo.js";

type Route = { path: string; handler: (req: unknown, res: unknown) => Promise<unknown> };

const dirs: string[] = [];
const ledgers: Ledger[] = [];
afterEach(() => {
  for (const ledger of ledgers.splice(0)) ledger.close();
  removeAll(dirs);
});

const BRANCH = "squad/member-two/notes";

async function panel() {
  const repo = makeRepo(dirs);
  const worktree = path.join(repo, ".worktrees", "member-two-notes");
  const git = cliGitPort();
  await git.addCard({ repo, folder: repo, branch: BRANCH, base: "main" });
  fs.writeFileSync(path.join(worktree, "app", "notes.txt"), "one\ntwo\n");
  await git.card({ repo, branch: BRANCH, base: "main", worktree }).commitPending({ message: "Add a second note", author: "member-two <member-two@alpha.squad>" });
  const ledger = openLedger(":memory:");
  ledgers.push(ledger);
  const row = (patch: Partial<LedgerCardBranch>): LedgerCardBranch => ({
    cardId: "c1", squad: "squad-alpha", project: "web", member: "member-two", title: "Add a note", repo, branch: BRANCH, base: "main", worktree,
    state: "open", comments: [], files: [], createdAt: 1, updatedAt: 1, ...patch,
  });
  ledger.saveCardBranch(row({}));
  ledger.saveCardBranch(row({ cardId: "theirs", squad: "squad-beta" }));
  ledger.saveCardBranch(row({ cardId: "landed", state: "merged" }));
  ledger.saveCardBranch(row({ cardId: "gone", state: "discarded" }));
  const parsed = parseSquadManifest({
    schemaVersion: 1, id: "squad-alpha", name: "Alpha Squad", sharedDir: "/srv/squads/alpha/shared", privateRoot: "/srv/squads/alpha/private",
    coordinator: { id: "member-one", role: "planner" }, specialists: [{ id: "member-two", domain: "delivery" }],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  const calls: string[][] = [];
  const run: ClawCommandRunner = async (args) => {
    calls.push(args);
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  const routes: Route[] = [];
  const api = {
    registerHttpRoute: (route: Route) => routes.push(route),
    on: () => {},
    session: { controls: { registerControlUiDescriptor: () => {} } },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  } as unknown as OpenClawPluginApi;
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "panel-diff-"));
  dirs.push(state);
  registerControlUiPanel(api, {
    registry: createStaticRegistry([{ id: "squad-alpha", path: "/srv/squads/squad-alpha/squad.json", manifest: parsed.manifest }]),
    run, ledger, lastSquadPath: path.join(state, "panel-last-squad.json"), workflowProposalsDir: path.join(state, "workflow-proposals"), prewarm: false,
  });
  const get = routes.find((route) => route.path === PANEL_PATH)!;
  const read = async (cardId: string, headers: Record<string, string> = {}) => {
    const res = { status: 0, body: "" };
    const io = {
      writeHead(status: number) { res.status = status; return this; },
      end(chunk?: string) { res.body = chunk ?? ""; return this; },
    };
    await get.handler({ url: `${PANEL_PATH}?diff=${cardId}&squad=squad-alpha`, method: "GET", headers }, io);
    return { status: res.status, body: res.body ? JSON.parse(res.body) : undefined };
  };
  return { read, calls, worktree };
}

describe("?diff=<card id>", () => {
  it("answers what the card's branch changed, file by file, without asking the host", async () => {
    const { read, calls, worktree } = await panel();

    const answer = await read("c1");

    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({
      ok: true,
      diff: {
        revision: expect.stringMatching(/^[a-f0-9]+\/[a-f0-9]+$/),
        cardId: "c1", base: "main", branch: BRANCH, more: 0, fileMaxBytes: 32_768, uncommitted: false,
        files: [{ file: "app/notes.txt", cut: false, patch: expect.stringContaining("+two") }],
      },
    });
    expect(JSON.stringify(answer.body)).not.toContain(worktree);
    expect(calls).toEqual([]);
  });

  it("refuses a cross-site request without the page's read token", async () => {
    const { read } = await panel();
    expect((await read("c1", { origin: "null" })).status).toBe(401);
  });

  it("answers 404 for a card of another squad, a merged or discarded branch and a card with no branch", async () => {
    const { read } = await panel();
    for (const cardId of ["theirs", "landed", "gone", "nobody"]) {
      expect(await read(cardId)).toEqual({ status: 404, body: { ok: false, errors: [`card ${cardId} has no branch waiting on squad squad-alpha`] } });
    }
  });
});
