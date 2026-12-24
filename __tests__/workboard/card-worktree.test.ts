import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cliGitPort } from "../../src/host/git-port.js";
import { openLedger, type Ledger } from "../../src/ledger/store.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { buildSquadCardSpec, type SquadCardSpec } from "../../src/workboard/card-spec.js";
import { discardCardBranch } from "../../src/workboard/branch-review.js";
import { cardBranchName, createCardInWorktree } from "../../src/workboard/card-worktree.js";
import { createSquadCard } from "../../src/workboard/workboard-runner.js";
import { git, makeRepo, removeAll } from "../host/git-repo.js";

const dirs: string[] = [];
const ledgers: Ledger[] = [];

afterEach(() => {
  for (const ledger of ledgers.splice(0)) ledger.close();
  removeAll(dirs);
});

function squad(projects: unknown[]): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "alpha",
    sharedDir: "/s/shared",
    privateRoot: "/s/private",
    coordinator: { id: "atlas", role: "planner" },
    specialists: [{ id: "ana", role: "builder", domain: "delivery" }],
    ephemerals: [],
    projects,
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

function tempLedger(): Ledger {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clawsquads-ledger-"));
  dirs.push(dir);
  const ledger = openLedger(path.join(dir, "ledger.sqlite"));
  ledgers.push(ledger);
  return ledger;
}

/** Workboard's side of card creation: answers with a card id and keeps the workspace it was asked for. */
function workboard(cardId: string | null) {
  const workspaces: string[] = [];
  const notes: (string | undefined)[] = [];
  const run: ClawCommandRunner = async (args) => {
    const params = JSON.parse(args[args.indexOf("--params") + 1] ?? "{}") as { notes?: string; workspace?: { path?: string } };
    if (params.workspace?.path) workspaces.push(params.workspace.path);
    notes.push(params.notes);
    return cardId ? { code: 0, stdout: JSON.stringify({ card: { id: cardId } }), stderr: "" } : { code: 1, stdout: "", stderr: "workboard is off" };
  };
  return { run, workspaces, notes };
}

function cardFor(manifest: SquadManifest, workspacePath: string, idempotencyKey?: string): SquadCardSpec {
  const built = buildSquadCardSpec({ manifest, member: "ana", task: "Add a second note", workspace: { kind: "dir", path: workspacePath }, idempotencyKey });
  if (!built.ok) throw new Error(built.errors.join("; "));
  return built.spec;
}

describe("a card in a project that isolates work", () => {
  it("runs in its own worktree on its own branch, and the ledger keeps the branch", async () => {
    const repo = makeRepo(dirs);
    const manifest = squad([{ id: "web", path: repo, isolate: "worktree" }]);
    const ledger = tempLedger();
    const board = workboard("card-1");
    const spec = cardFor(manifest, path.join(repo, "app"));

    const created = await createCardInWorktree({ run: board.run, create: createSquadCard, git: cliGitPort(), ledger, now: () => 5 }, manifest, spec);

    expect(created).toEqual({ ok: true, cardId: "card-1" });
    const [row] = ledger.listCardBranches({ squad: "alpha" });
    expect(row).toMatchObject({ cardId: "card-1", project: "web", member: "ana", title: "Add a second note", repo, base: "main", state: "open", createdAt: 5 });
    expect(row?.branch).toMatch(/^squad\/ana\/add-a-second-note-[0-9a-f]{8}$/);
    expect(row?.worktree.startsWith(path.join(repo, ".worktrees") + path.sep)).toBe(true);
    expect(board.workspaces).toEqual([path.join(row!.worktree, "app")]);
    expect(board.notes).toEqual([
      `This card runs in its own git worktree on branch ${row!.branch}. Stay on this branch: do not switch branches, merge, rebase or push. Leave your changes in this folder. They are committed for you after you complete the card, and a reviewer reads the diff against main.`,
    ]);
    expect(git(row!.worktree, "symbolic-ref", "--short", "HEAD")).toBe(row!.branch);
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  it("leaves a card in a project without isolation in the project folder", async () => {
    const repo = makeRepo(dirs);
    const manifest = squad([{ id: "web", path: repo }]);
    const ledger = tempLedger();
    const board = workboard("card-1");

    const created = await createCardInWorktree({ run: board.run, create: createSquadCard, git: cliGitPort(), ledger }, manifest, cardFor(manifest, repo));

    expect(created).toEqual({ ok: true, cardId: "card-1" });
    expect(board.workspaces).toEqual([repo]);
    expect(ledger.listCardBranches()).toEqual([]);
    expect(fs.existsSync(path.join(repo, ".worktrees"))).toBe(false);
  });

  it("removes the worktree and the branch when Workboard refuses the card", async () => {
    const repo = makeRepo(dirs);
    const manifest = squad([{ id: "web", path: repo, isolate: "worktree" }]);
    const ledger = tempLedger();

    const created = await createCardInWorktree({ run: workboard(null).run, create: createSquadCard, git: cliGitPort(), ledger }, manifest, cardFor(manifest, repo));

    expect(created.ok).toBe(false);
    expect(git(repo, "worktree", "list").split("\n")).toHaveLength(1);
    expect(git(repo, "branch", "--list", "squad/*")).toBe("");
    expect(ledger.listCardBranches()).toEqual([]);
  });

  it("reuses the worktree when a workflow step's card is created again", async () => {
    const repo = makeRepo(dirs);
    const manifest = squad([{ id: "web", path: repo, isolate: "worktree" }]);
    const ledger = tempLedger();
    const board = workboard("card-1");
    const spec = cardFor(manifest, repo, "alpha:ship:1:build");
    const deps = { run: board.run, create: createSquadCard, git: cliGitPort(), ledger };

    const [first, again] = await Promise.all([
      createCardInWorktree(deps, manifest, spec),
      createCardInWorktree(deps, manifest, spec),
    ]);

    expect(first).toEqual({ ok: true, cardId: "card-1" });
    expect(again).toEqual({ ok: true, cardId: "card-1" });
    expect(cardBranchName(spec)).toBe(cardBranchName(spec));
    expect(board.workspaces[1]).toBe(board.workspaces[0]);
    expect(ledger.listCardBranches()).toHaveLength(1);
    expect(git(repo, "worktree", "list").split("\n")).toHaveLength(2);
  });

  it("gives a step's card a new worktree when the branch of its earlier card was discarded", async () => {
    const repo = makeRepo(dirs);
    const manifest = squad([{ id: "web", path: repo, isolate: "worktree" }]);
    const ledger = tempLedger();
    const gitPort = cliGitPort();
    const spec = cardFor(manifest, repo, "alpha:ship:1:build");
    await createCardInWorktree({ run: workboard("card-1").run, create: createSquadCard, git: gitPort, ledger }, manifest, spec);
    const first = ledger.listCardBranches()[0]!;
    expect(await discardCardBranch({ git: gitPort, ledger }, first)).toMatchObject({ ok: true });
    expect(fs.existsSync(first.worktree)).toBe(false);

    const archived = await createCardInWorktree({ run: workboard("card-1").run, create: createSquadCard, git: gitPort, ledger }, manifest, spec);
    expect(archived).toMatchObject({ ok: false, errors: [expect.stringContaining("discarded")] });
    expect(fs.existsSync(first.worktree)).toBe(false);
    expect(ledger.listCardBranches()[0]!.state).toBe("discarded");

    const board = workboard("card-2");
    const deps = { run: board.run, create: createSquadCard, git: gitPort, ledger };
    const again = await createCardInWorktree(deps, manifest, spec);
    await createCardInWorktree(deps, manifest, spec);

    expect(again).toEqual({ ok: true, cardId: "card-2" });
    expect(fs.existsSync(board.workspaces[0]!)).toBe(true);
    expect(board.workspaces[1]).toBe(board.workspaces[0]);
    expect(ledger.listCardBranches().map((row) => [row.cardId, row.state])).toEqual([["card-1", "discarded"], ["card-2", "open"]]);
  });

  it("refuses a card whose workspace is inside another card's worktree", async () => {
    const repo = makeRepo(dirs);
    const manifest = squad([{ id: "web", path: repo, isolate: "worktree" }]);
    const ledger = tempLedger();
    const first = await createCardInWorktree({ run: workboard("card-1").run, create: createSquadCard, git: cliGitPort(), ledger }, manifest, cardFor(manifest, repo));
    expect(first.ok).toBe(true);
    const inside = ledger.listCardBranches({ cardId: "card-1" })[0]!.worktree;

    const second = await createCardInWorktree({ run: workboard("card-2").run, create: createSquadCard, git: cliGitPort(), ledger }, manifest, cardFor(manifest, inside));

    expect(second).toMatchObject({ ok: false });
    expect(second.ok ? "" : second.errors[0]).toContain("another card's worktree");
    // Where file names ignore case, the same folder under another spelling is refused too.
    const respelled = inside.replace(`${path.sep}.worktrees${path.sep}`, `${path.sep}.WORKTREES${path.sep}`);
    if (fs.existsSync(respelled)) {
      const third = await createCardInWorktree({ run: workboard("card-3").run, create: createSquadCard, git: cliGitPort(), ledger }, manifest, cardFor(manifest, respelled));
      expect(third.ok ? "" : third.errors[0]).toContain("another card's worktree");
    }
    expect(ledger.listCardBranches({ squad: "alpha" })).toHaveLength(1);
  });

  it("refuses the card when the project is not a git checkout or the ledger is unavailable", async () => {
    const plain = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "clawsquads-plain-")));
    dirs.push(plain);
    const manifest = squad([{ id: "web", path: plain, isolate: "worktree" }]);
    const board = workboard("card-1");

    const noRepo = await createCardInWorktree({ run: board.run, create: createSquadCard, git: cliGitPort(), ledger: tempLedger() }, manifest, cardFor(manifest, plain));
    expect(noRepo).toMatchObject({ ok: false });
    expect(!noRepo.ok && noRepo.errors[0]).toContain("project web");

    const noLedger = await createCardInWorktree({ run: board.run, create: createSquadCard, git: cliGitPort() }, manifest, cardFor(manifest, plain));
    expect(!noLedger.ok && noLedger.errors[0]).toContain("ledger that tracks branches is unavailable");
    expect(board.workspaces).toEqual([]);
  });
});
