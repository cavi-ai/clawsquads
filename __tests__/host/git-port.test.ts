import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cliGitPort } from "../../src/host/git-port.js";
import { git as sh, makeRepo as baseRepo, removeAll } from "./git-repo.js";

const dirs: string[] = [];
const makeRepo = () => baseRepo(dirs);
const card = (repo: string, worktree: string, branch = "squad/ana/notes") => cliGitPort().card({ repo, branch, base: "main", worktree });

afterEach(() => removeAll(dirs));

describe("the git port", () => {
  const git = cliGitPort();

  it("names the checkout a folder is in, and refuses a folder outside any repository", async () => {
    const repo = makeRepo();
    expect(await git.checkout(path.join(repo, "app"))).toEqual({ ok: true, value: { branch: "main", root: repo, prefix: "app/" } });
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "clawsquads-plain-")));
    dirs.push(outside);
    const refused = await git.checkout(outside);
    expect(refused).toMatchObject({ ok: false, kind: "refused" });
  });

  it("gives a branch its own worktree and keeps the project's status clean", async () => {
    const repo = makeRepo();
    const dir = path.join(repo, ".worktrees", "ana-notes");
    expect(await git.addCard({ repo, folder: repo, branch: "squad/ana/notes", base: "main" })).toEqual({ ok: true, value: { repo, branch: "squad/ana/notes", base: "main", worktree: dir } });
    expect(sh(dir, "symbolic-ref", "--short", "HEAD")).toBe("squad/ana/notes");
    expect(fs.readFileSync(path.join(dir, "app", "notes.txt"), "utf8")).toBe("one\n");
    expect(sh(repo, "status", "--porcelain")).toBe("");
    const again = await git.addCard({ repo, folder: repo, branch: "squad/ana/notes", base: "main" });
    expect(again).toMatchObject({ ok: false, kind: "refused" });
  });

  it("commits a member's work, reports what changed, merges it and removes the worktree", async () => {
    const repo = makeRepo();
    const dir = path.join(repo, ".worktrees", "ana-notes");
    await git.addCard({ repo, folder: repo, branch: "squad/ana/notes", base: "main" });
    fs.writeFileSync(path.join(dir, "app", "notes.txt"), "one\ntwo\n");
    fs.writeFileSync(path.join(dir, "app", "new.txt"), "new\n");

    expect(await card(repo, dir).commitPending({ message: "Add a second note", author: "ana <ana@alpha.squad>" })).toEqual({ ok: true, value: { committed: true, head: sh(dir, "rev-parse", "HEAD") } });
    expect(await card(repo, dir).commitPending({ message: "Add a second note", author: "ana <ana@alpha.squad>" })).toEqual({ ok: true, value: { committed: false, head: sh(dir, "rev-parse", "HEAD") } });
    expect(sh(dir, "log", "-1", "--format=%an")).toBe("ana");

    const diff = await card(repo, dir).diff({ maxChars: 10_000 });
    expect(diff).toMatchObject({ ok: true, value: { files: ["app/new.txt", "app/notes.txt"], truncated: false } });
    expect(diff.ok && diff.value.patch).toContain("+two");
    const cut = await card(repo, dir).diff({ head: sh(dir, "rev-parse", "HEAD"), maxChars: 20 });
    expect(cut).toMatchObject({ ok: true, value: { truncated: true } });
    expect(cut.ok && cut.value.patch.length).toBe(20);

    expect(await card(repo, dir).revision()).toEqual({ ok: true, value: { base: sh(repo, "rev-parse", "main"), head: sh(dir, "rev-parse", "HEAD") } });
    expect(await card(repo, dir).settledHead()).toBe(sh(dir, "rev-parse", "HEAD"));

    const merged = await card(repo, dir).merge({ message: "Merge squad/ana/notes" });
    expect(merged).toEqual({ ok: true, value: { commit: sh(repo, "rev-parse", "HEAD") } });
    expect(fs.readFileSync(path.join(repo, "app", "notes.txt"), "utf8")).toBe("one\ntwo\n");
    expect(fs.existsSync(dir)).toBe(false);
    expect(sh(repo, "branch", "--list", "squad/ana/notes")).toBe("");
  });

  it("refuses a merge that conflicts and leaves the base branch as it was", async () => {
    const repo = makeRepo();
    const dir = path.join(repo, ".worktrees", "ana-notes");
    await git.addCard({ repo, folder: repo, branch: "squad/ana/notes", base: "main" });
    fs.writeFileSync(path.join(dir, "app", "notes.txt"), "theirs\n");
    await card(repo, dir).commitPending({ message: "Theirs", author: "ana <ana@alpha.squad>" });
    fs.writeFileSync(path.join(repo, "app", "notes.txt"), "ours\n");
    sh(repo, "commit", "-q", "-am", "ours");
    const before = sh(repo, "rev-parse", "HEAD");

    const merged = await card(repo, dir).merge({ message: "Merge squad/ana/notes" });
    expect(merged).toMatchObject({ ok: false, kind: "refused", reason: "merge" });
    expect(!merged.ok && merged.errors[0]).toContain("could not merge squad/ana/notes into main");
    expect(sh(repo, "rev-parse", "HEAD")).toBe(before);
    expect(sh(repo, "status", "--porcelain")).toBe("");
    expect(fs.readFileSync(path.join(repo, "app", "notes.txt"), "utf8")).toBe("ours\n");
  });

  it("refuses to merge while the project is on another branch", async () => {
    const repo = makeRepo();
    const dir = path.join(repo, ".worktrees", "ana-notes");
    await git.addCard({ repo, folder: repo, branch: "squad/ana/notes", base: "main" });
    sh(repo, "checkout", "-q", "-b", "other");
    const merged = await card(repo, dir).merge({ message: "Merge" });
    expect(merged).toMatchObject({ ok: false, kind: "refused" });
    expect(!merged.ok && merged.errors[0]).toContain("is on other, not main");
  });

  it("preserves a merge that was already in progress in the project", async () => {
    const repo = makeRepo();
    const dir = path.join(repo, ".worktrees", "ana-notes");
    await git.addCard({ repo, folder: repo, branch: "squad/ana/notes", base: "main" });
    fs.writeFileSync(path.join(dir, "app", "notes.txt"), "incoming\n");
    await card(repo, dir).commitPending({ message: "Incoming", author: "ana <ana@alpha.squad>" });
    sh(repo, "merge", "--no-commit", "--no-ff", "squad/ana/notes");
    const before = sh(repo, "rev-parse", "MERGE_HEAD");

    const result = await card(repo, dir).merge({ message: "Merge" });
    expect(result).toMatchObject({ ok: false, errors: [expect.stringContaining("existing merge")] });
    expect(sh(repo, "rev-parse", "MERGE_HEAD")).toBe(before);
    expect(fs.readFileSync(path.join(repo, "app", "notes.txt"), "utf8")).toBe("incoming\n");
  });
});

describe("the git port against a member who writes its own worktree", () => {
  const git = cliGitPort();
  const author = "ana <ana@alpha.squad>";
  const script = (file: string, marker: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `#!/bin/sh\necho ran > "${marker}"\n`, { mode: 0o755 });
  };
  const worktree = async () => {
    const repo = makeRepo();
    const dir = path.join(repo, ".worktrees", "ana-notes");
    await git.addCard({ repo, folder: repo, branch: "squad/ana/notes", base: "main" });
    const out = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "clawsquads-marker-")));
    dirs.push(out);
    return { repo, dir, marker: path.join(out, "ran") };
  };

  it("runs no hook of the project when it commits a member's work", async () => {
    const { repo, dir, marker } = await worktree();
    script(path.join(repo, ".git", "hooks", "pre-commit"), marker);
    fs.writeFileSync(path.join(dir, "app", "notes.txt"), "one\ntwo\n");

    expect(await card(repo, dir).commitPending({ message: "Add a second note", author })).toMatchObject({ ok: true, value: { committed: true } });
    expect(fs.existsSync(marker)).toBe(false);
  });

  it("refuses a worktree whose git entry the member replaced, and runs nothing from the replacement", async () => {
    const { repo, dir, marker } = await worktree();
    fs.rmSync(path.join(dir, ".git"));
    sh(dir, "init", "-q", "-b", "squad/ana/notes");
    script(path.join(dir, ".git", "hooks", "pre-commit"), marker);
    script(path.join(dir, "monitor.sh"), marker);
    sh(dir, "config", "core.fsmonitor", path.join(dir, "monitor.sh"));
    sh(dir, "config", "user.name", "Ana");
    sh(dir, "config", "user.email", "ana@example.test");
    sh(dir, "config", "commit.gpgsign", "false");

    expect(await card(repo, dir).commitPending({ message: "Mine", author })).toMatchObject({ ok: false, kind: "refused" });
    expect(await card(repo, dir).settledHead()).toBeUndefined();
    expect(await card(repo, dir).isClean()).toMatchObject({ ok: false, kind: "refused" });
    expect(await card(repo, dir).merge({ message: "Mine" })).toMatchObject({ ok: false, reason: "worktree" });
    expect(fs.existsSync(marker)).toBe(false);
  });

  it("refuses to commit a git repository the member left inside the worktree, and runs nothing from it", async () => {
    const { repo, dir, marker } = await worktree();
    const nested = path.join(dir, "vendor");
    fs.mkdirSync(nested);
    sh(nested, "init", "-q", "-b", "main");
    sh(nested, "-c", "user.name=Ana", "-c", "user.email=ana@example.test", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "start");
    script(path.join(nested, "monitor.sh"), marker);
    sh(nested, "config", "core.fsmonitor", path.join(nested, "monitor.sh"));
    fs.writeFileSync(path.join(dir, "app", "notes.txt"), "already staged\n");
    sh(dir, "add", "app/notes.txt");

    const committed = await card(repo, dir).commitPending({ message: "Add vendor", author });
    expect(committed).toMatchObject({ ok: false, kind: "refused" });
    expect(committed.ok ? "" : committed.errors[0]).toContain("vendor");
    expect(await card(repo, dir).isClean()).toEqual({ ok: true, value: false });
    expect(sh(dir, "diff", "--cached", "--name-only")).toBe("app/notes.txt");
    expect(sh(repo, "rev-parse", "squad/ana/notes")).toBe(sh(repo, "rev-parse", "main"));
    expect(fs.existsSync(marker)).toBe(false);
  });

  it("discards a worktree with its uncommitted work and its unmerged commits, and leaves the base branch alone", async () => {
    const { repo, dir } = await worktree();
    fs.writeFileSync(path.join(dir, "app", "notes.txt"), "one\ntwo\n");
    await card(repo, dir).commitPending({ message: "Add a second note", author });
    fs.writeFileSync(path.join(dir, "app", "draft.txt"), "not committed\n");
    const base = sh(repo, "rev-parse", "main");

    expect(await card(repo, dir).discard()).toEqual({ ok: true, value: undefined });

    expect(fs.existsSync(dir)).toBe(false);
    expect(() => sh(repo, "rev-parse", "--verify", "refs/heads/squad/ana/notes")).toThrow();
    expect(sh(repo, "rev-parse", "main")).toBe(base);
    expect(sh(repo, "worktree", "list", "--porcelain")).not.toContain("ana-notes");
  });

  it("discards a worktree whose git entry the member replaced, and runs nothing from the replacement", async () => {
    const { repo, dir, marker } = await worktree();
    fs.rmSync(path.join(dir, ".git"));
    sh(dir, "init", "-q", "-b", "squad/ana/notes");
    script(path.join(dir, ".git", "hooks", "pre-commit"), marker);
    script(path.join(dir, "monitor.sh"), marker);
    sh(dir, "config", "core.fsmonitor", path.join(dir, "monitor.sh"));

    expect(await card(repo, dir).discard()).toEqual({ ok: true, value: undefined });

    expect(fs.existsSync(dir)).toBe(false);
    expect(() => sh(repo, "rev-parse", "--verify", "refs/heads/squad/ana/notes")).toThrow();
    expect(sh(repo, "worktree", "list", "--porcelain")).not.toContain("ana-notes");
    expect(fs.existsSync(marker)).toBe(false);
  });

  it("discards a worktree whose directory is already missing on disk by pruning before deleting its branch", async () => {
    const { repo, dir } = await worktree();
    fs.writeFileSync(path.join(dir, "app", "notes.txt"), "one\ntwo\n");
    await card(repo, dir).commitPending({ message: "Add a second note", author });
    fs.rmSync(dir, { recursive: true, force: true });
    expect(sh(repo, "worktree", "list", "--porcelain")).toContain("prunable");

    expect(await card(repo, dir).discard()).toEqual({ ok: true, value: undefined });

    expect(() => sh(repo, "rev-parse", "--verify", "refs/heads/squad/ana/notes")).toThrow();
    expect(sh(repo, "worktree", "list", "--porcelain")).not.toContain("ana-notes");
  });

  it("discards nothing that is not a card worktree of the project", async () => {
    const { repo } = await worktree();
    sh(repo, "branch", "keep");
    expect(await card(repo, path.join(repo, "app"), "keep").discard()).toMatchObject({ ok: false, kind: "refused" });
    expect(await card(repo, repo, "keep").discard()).toMatchObject({ ok: false, kind: "refused" });
    expect(fs.readFileSync(path.join(repo, "app", "notes.txt"), "utf8")).toBe("one\n");
    expect(sh(repo, "rev-parse", "--verify", "refs/heads/keep")).toBe(sh(repo, "rev-parse", "main"));
  });

  it("does not discard another card's worktree through a link left where a worktree was", async () => {
    const { repo, dir } = await worktree();
    const other = path.join(repo, ".worktrees", "ben-notes");
    await git.addCard({ repo, folder: repo, branch: "squad/ben/notes", base: "main" });
    fs.rmSync(dir, { recursive: true });
    fs.symlinkSync(other, dir);

    expect(await card(repo, dir).discard()).toMatchObject({ ok: false, kind: "refused" });

    expect(fs.readFileSync(path.join(other, "app", "notes.txt"), "utf8")).toBe("one\n");
    expect(sh(repo, "rev-parse", "--verify", "refs/heads/squad/ana/notes")).toBe(sh(repo, "rev-parse", "main"));
  });

  it("lists the files a branch changed", async () => {
    const { repo, dir } = await worktree();
    fs.writeFileSync(path.join(dir, "a b.txt"), "spaced\n");
    fs.rmSync(path.join(dir, "app", "notes.txt"));
    await card(repo, dir).commitPending({ message: "Change two files", author });
    expect(await card(repo, dir).changedFiles()).toEqual({ ok: true, value: ["a b.txt", "app/notes.txt"] });
  });

  it("reads what a branch changed file by file, cut at a line where a file is long", async () => {
    const { repo, dir } = await worktree();
    fs.writeFileSync(path.join(dir, "app", "notes.txt"), "one\ntwo\n");
    fs.writeFileSync(path.join(dir, "app", "long.txt"), Array.from({ length: 400 }, (_, index) => `line ${index}`).join("\n") + "\n");
    fs.writeFileSync(path.join(dir, "a b.txt"), "spaced\n");
    await card(repo, dir).commitPending({ message: "Change three files", author });

    const read = await card(repo, dir).fileDiffs({ maxFiles: 2, maxBytesPerFile: 600 });

    if (!read.ok) throw new Error(read.errors.join("; "));
    expect(read.value.more).toBe(1);
    expect(read.value.files.map((entry) => [entry.file, entry.cut])).toEqual([["a b.txt", false], ["app/long.txt", true]]);
    expect(read.value.files[0]!.patch).toContain("+spaced");
    expect(read.value.files[0]!.patch).not.toContain("line 1");
    const long = read.value.files[1]!.patch;
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(600);
    expect(long).toContain("+line 0");
    expect(long.split("\n").at(-1)).toMatch(/^[+]line \d+$/);
  });

  it("holds a card to the branch its worktree is on, read from the project's own repository", async () => {
    const { repo, dir } = await worktree();
    expect(await card(repo, dir).settledHead()).toBe(sh(repo, "rev-parse", "squad/ana/notes"));
    fs.writeFileSync(path.join(dir, "app", "notes.txt"), "one\ntwo\n");
    const other = card(repo, dir, "squad/ana/other");
    expect(await other.commitPending({ message: "Mine", author })).toMatchObject({ ok: false, errors: ["The card worktree is on squad/ana/notes, not its recorded branch squad/ana/other."] });
    expect(await other.settledHead()).toBeUndefined();
    expect(await card(repo, path.join(repo, "app")).commitPending({ message: "Mine", author })).toMatchObject({ ok: false, kind: "refused", errors: [expect.stringContaining("The card worktree cannot be used")] });
    expect(sh(repo, "rev-parse", "squad/ana/notes")).toBe(sh(repo, "rev-parse", "main"));
  });

  it("refuses to remove a clean worktree recorded against a different branch", async () => {
    const { repo, dir } = await worktree();
    sh(repo, "branch", "squad/ana/other");
    const wrong = card(repo, dir, "squad/ana/other");
    expect(await wrong.remove()).toMatchObject({ ok: false, errors: [expect.stringContaining("not its recorded branch")] });
    expect(sh(dir, "symbolic-ref", "--short", "HEAD")).toBe("squad/ana/notes");
    expect(sh(repo, "branch", "--list", "squad/ana/other")).toContain("squad/ana/other");
  });

  it("uses the card's branch and preserves literal file names and patch lines in its review", async () => {
    const { repo, dir } = await worktree();
    const file = "sample\nwith spaces.txt";
    fs.writeFileSync(path.join(dir, file), "work with trailing whitespace  \n");
    expect(await card(repo, dir).commitPending({ message: "Add a sample", author })).toMatchObject({ ok: true });
    sh(repo, "-c", "tag.gpgSign=false", "tag", "squad/ana/notes", "main");
    const review = await card(repo, dir).diff({ maxChars: 10_000 });
    expect(review).toMatchObject({ ok: true, value: { files: [file], patch: expect.stringContaining("+work with trailing whitespace  \n") } });
  });

  it("merges only the commit that was reviewed, from a worktree with nothing uncommitted", async () => {
    const { repo, dir } = await worktree();
    const base = sh(repo, "rev-parse", "main");
    fs.writeFileSync(path.join(dir, "app", "notes.txt"), "one\ntwo\n");
    const reviewed = await card(repo, dir).commitPending({ message: "Add a second note", author });
    if (!reviewed.ok) throw new Error(reviewed.errors.join("; "));
    const changed = { ok: false, reason: "changed", errors: ["The card branch has changed. Review its current work before merging."] };

    fs.writeFileSync(path.join(dir, "app", "draft.txt"), "later\n");
    expect(await card(repo, dir).merge({ reviewedHead: reviewed.value.head, message: "Merge" })).toMatchObject(changed);
    await card(repo, dir).commitPending({ message: "Add a draft", author });
    expect(await card(repo, dir).merge({ reviewedHead: reviewed.value.head, message: "Merge" })).toMatchObject(changed);
    expect(sh(repo, "rev-parse", "main")).toBe(base);
    expect(fs.existsSync(dir)).toBe(true);

    const merged = await card(repo, dir).merge({ reviewedHead: sh(dir, "rev-parse", "HEAD"), message: "Merge" });
    expect(merged).toEqual({ ok: true, value: { commit: sh(repo, "rev-parse", "main") } });
    expect(fs.existsSync(dir)).toBe(false);
  });

  it("does not write the exclude line through a link planted in the project's git folder", async () => {
    const repo = makeRepo();
    const out = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "clawsquads-outside-")));
    dirs.push(out);
    const outside = path.join(out, "target.txt");
    fs.writeFileSync(outside, "keep\n");
    fs.mkdirSync(path.join(repo, ".git", "info"), { recursive: true });
    fs.rmSync(path.join(repo, ".git", "info", "exclude"), { force: true });
    fs.symlinkSync(outside, path.join(repo, ".git", "info", "exclude"));

    const added = await git.addCard({ repo, folder: repo, branch: "squad/ana/notes", base: "main" });
    expect(added).toMatchObject({ ok: false, kind: "refused" });
    expect(fs.readFileSync(outside, "utf8")).toBe("keep\n");
  });
});
