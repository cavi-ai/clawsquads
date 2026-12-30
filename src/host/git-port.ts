// The git commands a project that isolates work needs: a branch and a worktree for each card,
// what the branch changed, and its merge back into the branch it left.
// A card's member writes every file in its worktree, so no command here takes a hook, a file-monitor
// command or a git directory from that folder.
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import type { HostReply } from "./host-port.js";
import { fail, failureText, type Failure } from "../values.js";
import { defaultExec, type ProbeExec } from "./run-readiness.js";

export type GitCheckout = {
  /** The branch checked out there. */
  branch: string;
  /** The top folder of that checkout. */
  root: string;
  /** The folder asked about, relative to `root`; empty at the top. */
  prefix: string;
};

export type GitDiff = { files: string[]; patch: string; truncated: boolean };

/** One file's patch; `cut`: the patch stops at a line because the file's patch is longer than was asked for. */
export type GitFileDiff = { file: string; patch: string; cut: boolean };

/** A card's branch: the project repository that made it, the branch it left and the worktree its member writes. */
export type CardBranchRef = { repo: string; branch: string; base: string; worktree: string };
/** The two commits a comparison reads: where the base and the card's branch were. */
export type CardRevision = { base: string; head: string };

/** `worktree`: the worktree cannot be used. `changed`: the branch is not what was reviewed. `merge`: git refused. */
export type CardMerge =
  | { ok: true; value: { commit: string; leftover?: string } }
  | (Failure & { kind: "refused"; reason: "worktree" | "changed" | "merge" });

/** Everything git does for one card. A call that works in the worktree takes its git directory from the project's
 * repository and is refused when the worktree is not on the card's branch. */
export type CardBranch = {
  /** The commit a review would read: the head of the branch while the worktree is on it with nothing uncommitted. */
  settledHead(): Promise<string | undefined>;
  isClean(): Promise<HostReply<boolean>>;
  /** Commits what the member left uncommitted and names the commit the branch is at; `committed` is false when nothing was left.
   * Refused when the member left a git repository of its own in the worktree. */
  commitPending(input: { message: string; author: string }): Promise<HostReply<{ committed: boolean; head: string }>>;
  /** The commits the base and the branch are at. */
  revision(): Promise<HostReply<CardRevision>>;
  /** What the branch changed since it left the base, with the patch cut at `maxChars`; `head` reads that commit in place of the branch. */
  diff(input: { head?: string; maxChars: number }): Promise<HostReply<GitDiff>>;
  /** The files the branch changed since it left the base; a renamed file is listed under both names. */
  changedFiles(revision?: CardRevision): Promise<HostReply<string[]>>;
  /** What the branch changed, one patch per file for the first `maxFiles`; `more` counts the rest. */
  fileDiffs(input: { revision?: CardRevision; maxFiles: number; maxBytesPerFile: number }): Promise<HostReply<{ files: GitFileDiff[]; more: number }>>;
  /** Merges the branch into the base, which must be the branch checked out in the project, then removes the worktree.
   * A conflict leaves the base as it was. `leftover`: why the worktree is still there after the merge. */
  merge(input: { reviewedHead?: string; message: string }): Promise<CardMerge>;
  /** Throws the worktree away with everything in it and deletes the branch, merged or not.
   * Refused when the folder exists and is not this card's worktree. */
  discard(): Promise<HostReply<undefined>>;
  /** Removes the worktree, and the branch when it is merged. */
  remove(): Promise<HostReply<{ branchRemoved: boolean }>>;
};

export type GitPort = {
  /** The checkout `dir` is in. Refused when `dir` is not in a git repository or is on no branch. */
  checkout(dir: string): Promise<HostReply<GitCheckout>>;
  /** A new branch from `base`, checked out in a new worktree in the worktrees folder of `folder`. */
  addCard(input: { repo: string; folder: string; branch: string; base: string }): Promise<HostReply<CardBranchRef>>;
  card(ref: CardBranchRef): CardBranch;
};

type GitWorktree = { repo: string; dir: string };
type WorktreeGit = (args: string[]) => Promise<HostReply<string>>;

/** The folder inside a project that holds its cards' worktrees. */
export const WORKTREES_DIR = ".worktrees";
const GIT_TIMEOUT_MS = 30_000;
const GIT_MAX_BUFFER = 16 * 1024 * 1024;
/** On every call: no hook and no file-monitor command runs, whatever a repository's config names. */
const NO_REPOSITORY_COMMANDS = ["-c", `core.hooksPath=${os.devNull}`, "-c", "core.fsmonitor=false"];
const STATUS = ["status", "--porcelain=v1", "--untracked-files=all"];
const NO_FOLLOW = fsConstants.O_NOFOLLOW ?? 0;

function gitFailure(error: unknown): string {
  const stderr = (error as { stderr?: unknown } | null)?.stderr;
  const text = typeof stderr === "string" && stderr.trim() ? stderr : formatErrorMessage(error);
  return text.trim().split("\n").slice(-3).join(" ").slice(0, 400);
}

const refused = (error: string) => ({ ...fail(error), kind: "refused" as const });
const FILE_DIFF = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames"];

/** `text` up to the last whole line that fits in `maxBytes`. */
function cutAtLine(text: string, maxBytes: number): { patch: string; cut: boolean } {
  if (Buffer.byteLength(text) <= maxBytes) return { patch: text, cut: false };
  const kept: string[] = [];
  let used = 0;
  for (const line of text.split("\n")) {
    used += Buffer.byteLength(line) + 1;
    if (used > maxBytes) break;
    kept.push(line);
  }
  return { patch: kept.join("\n"), cut: true };
}

/** The first bytes of a regular file at `file`; empty for a link, a folder or anything else. */
async function readPointer(file: string): Promise<string> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, fsConstants.O_RDONLY | NO_FOLLOW | (fsConstants.O_NONBLOCK ?? 0));
    if (!(await handle.stat()).isFile()) return "";
    const { bytesRead, buffer } = await handle.read(Buffer.alloc(4096), 0, 4096, 0);
    return buffer.subarray(0, bytesRead).toString("utf8").trim();
  } catch {
    // Missing or unreadable: there is no pointer to compare.
    return "";
  } finally {
    await handle?.close();
  }
}

type GitRunner = (args: string[], trim?: boolean) => Promise<HostReply<string>>;
type DirGit = (dir: string, args: string[], trim?: boolean) => Promise<HostReply<string>>;

async function commonDirOf(git: DirGit, repo: string): Promise<HostReply<string>> {
  const common = await git(repo, ["rev-parse", "--git-common-dir"]);
  if (!common.ok) return common;
  return { ok: true, value: path.resolve(repo, common.value) };
}

const headOfBranch = (git: DirGit, repo: string, branch: string) =>
  git(repo, ["rev-parse", "--verify", `refs/heads/${branch}`]);

async function listChangedFiles(git: DirGit, repo: string, compared: string): Promise<HostReply<string[]>> {
  const names = await git(repo, [...FILE_DIFF, "--name-only", "-z", compared, "--"], false);
  return names.ok ? { ok: true, value: names.value.split("\0").filter(Boolean) } : names;
}

/** The real path of the worktree at `dir` and the git directory the project's repository keeps for it. */
async function keptForWorktree(git: DirGit, { repo, dir }: GitWorktree): Promise<HostReply<{ workTree: string; gitDir: string }>> {
  const common = await commonDirOf(git, repo);
  if (!common.ok) return common;
  const workTree = await fs.realpath(dir).catch(() => undefined);
  if (!workTree) return refused(`${dir} is missing`);
  const admin = path.join(common.value, "worktrees");
  for (const id of await fs.readdir(admin).catch(() => [] as string[])) {
    const gitDir = path.join(admin, id);
    const entry = (await fs.readFile(path.join(gitDir, "gitdir"), "utf8").catch(() => "")).trim();
    if (entry && (await fs.realpath(path.dirname(entry)).catch(() => undefined)) === workTree) {
      return { ok: true, value: { workTree, gitDir } };
    }
  }
  return refused(`${dir} is not a worktree of ${repo}`);
}

/** Runs git in a card's worktree with the git directory the project's repository keeps for it,
 * never the one the worktree's own `.git` entry names. */
async function openWorktreeGit(run: GitRunner, git: DirGit, worktree: GitWorktree): Promise<HostReply<WorktreeGit>> {
  const kept = await keptForWorktree(git, worktree);
  if (!kept.ok) return kept;
  const { workTree, gitDir } = kept.value;
  const pointer = await readPointer(path.join(workTree, ".git"));
  const named = pointer.startsWith("gitdir: ") ? await fs.realpath(path.resolve(workTree, pointer.slice("gitdir: ".length))).catch(() => undefined) : undefined;
  if (!named || named !== (await fs.realpath(gitDir).catch(() => undefined))) {
    return refused(`${worktree.dir} no longer has the git entry of its worktree`);
  }
  return { ok: true, value: (args) => run(["-C", workTree, "--git-dir", gitDir, "--work-tree", workTree, ...args]) };
}

/** Keeps the worktrees folder out of the project's own status, in the checkout's private exclude file. */
async function ignoreWorktreesDir(git: DirGit, repo: string): Promise<HostReply<undefined>> {
  const common = await commonDirOf(git, repo);
  if (!common.ok) return common;
  const info = path.join(common.value, "info");
  const line = `${WORKTREES_DIR}/`;
  try {
    await fs.mkdir(info, { recursive: true });
    if ((await fs.realpath(info)) !== path.join(await fs.realpath(common.value), "info")) return refused(`${info} is a link`);
    const handle = await fs.open(path.join(info, "exclude"), fsConstants.O_RDWR | fsConstants.O_CREAT | fsConstants.O_APPEND | NO_FOLLOW | (fsConstants.O_NONBLOCK ?? 0), 0o644);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1) return refused(`${info}/exclude must be a regular file with one link`);
      const current = await handle.readFile("utf8");
      if (!current.split("\n").includes(line)) await handle.appendFile(`${current && !current.endsWith("\n") ? "\n" : ""}${line}\n`);
    } finally {
      await handle.close();
    }
    return { ok: true, value: undefined };
  } catch (error) {
    return refused(formatErrorMessage(error));
  }
}

/** Commits everything in the worktree. Refused when the member left a git repository of its own in it. */
async function commitInWorktree(inside: WorktreeGit, message: string, author: string): Promise<HostReply<{ committed: boolean }>> {
  const untracked = await inside(["ls-files", "--others", "--exclude-standard", "-z"]);
  if (!untracked.ok) return untracked;
  // Git lists an embedded repository as a directory even without --directory.
  const embedded = untracked.value.split("\0").filter((file) => file.endsWith("/"));
  if (embedded.length) return refused(`the worktree holds a git repository of its own at ${embedded.join(", ")}; remove it before the review`);
  const staged = await inside(["add", "-A"]);
  if (!staged.ok) return staged;
  // A git repository inside the worktree is the member's own: staging it records a link to commits
  // the project does not have, and git would run that repository's commands to look inside it.
  const changes = await inside(["diff", "--cached", "--raw", "-z", "--no-renames", "--ignore-submodules=dirty", "HEAD", "--"]);
  if (!changes.ok) return changes;
  const entries = changes.value.split("\0");
  const nested = entries.flatMap((meta, index) => index % 2 === 0 && meta.split(" ")[1] === "160000" ? [entries[index + 1]] : []);
  if (nested.length) return refused(`the worktree holds a git repository of its own at ${nested.join(", ")}; remove it before the review`);
  if (!changes.value) return { ok: true, value: { committed: false } };
  const committed = await inside(["-c", "diff.ignoreSubmodules=all", "commit", "-m", message, "--author", author]);
  return committed.ok ? { ok: true, value: { committed: true } } : committed;
}

/** Merges a card branch into its base branch while it is at `expectedHead`. */
async function mergeBranchIntoBase(git: DirGit, repo: string, branch: string, base: string, expectedHead: string, message: string): Promise<HostReply<{ commit: string }>> {
  const on = await git(repo, ["symbolic-ref", "--short", "HEAD"]);
  if (!on.ok) return on;
  if (on.value !== base) return refused(`${repo} is on ${on.value}, not ${base}; check out ${base} to merge ${branch}`);
  const ongoing = await git(repo, ["rev-parse", "--verify", "MERGE_HEAD"]);
  if (ongoing.ok) return refused("Finish the project's existing merge before merging a card branch.");
  const pending = await git(repo, [...STATUS, "--ignore-submodules=none"]);
  if (!pending.ok) return pending;
  if (pending.value) return refused("The project checkout has local changes. Clear them before merging a card branch.");
  const head = await git(repo, ["rev-parse", "--verify", `refs/heads/${branch}`]);
  if (!head.ok) return head;
  if (expectedHead && head.value !== expectedHead) {
    return refused("The card branch changed after it was reviewed. Review the current commit before merging.");
  }
  const merged = await git(repo, ["merge", "--no-autostash", "--no-ff", "-m", message, head.value]);
  if (!merged.ok) {
    const inProgress = await git(repo, ["rev-parse", "--verify", "MERGE_HEAD"]);
    const aborted = inProgress.ok && inProgress.value === head.value ? await git(repo, ["merge", "--abort"]) : undefined;
    const cleanup = aborted && !aborted.ok ? ` The merge could not be aborted: ${failureText(aborted)}` : "";
    return refused(`could not merge ${branch} into ${base}: ${failureText(merged)}${cleanup}`);
  }
  const commit = await git(repo, ["rev-parse", "HEAD"]);
  return commit.ok ? { ok: true, value: { commit: commit.value } } : commit;
}

async function discardCardWorktree(run: GitRunner, git: DirGit, { repo, branch, worktree: dir }: CardBranchRef): Promise<HostReply<undefined>> {
  if (!branch.startsWith("squad/") || path.basename(path.dirname(dir)) !== WORKTREES_DIR) return refused(`${dir} is not a card worktree`);
  const stat = (file: string) => fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  const entry = await stat(dir);
  if (entry) {
    if (!entry.isDirectory()) return refused(`${dir} is not a folder`);
    const kept = await keptForWorktree(git, { repo, dir });
    if (!kept.ok) return kept;
    const { workTree, gitDir } = kept.value;
    if (path.basename(path.dirname(workTree)) !== WORKTREES_DIR) return refused(`${dir} is not a card worktree`);
    const current = await run(["--git-dir", gitDir, "symbolic-ref", "HEAD"]);
    if (!current.ok || current.value !== `refs/heads/${branch}`) return refused(`${dir} is not on its recorded branch`);
    if (await stat(path.join(gitDir, "locked"))) return refused(`${dir} is locked; unlock the worktree before discarding it`);
    // `--force` skips git's own look for uncommitted work, which reads the worktree's `.git` entry.
    const removed = await git(repo, ["worktree", "remove", "--force", "--", workTree]);
    if (!removed.ok) {
      const pointer = await readPointer(path.join(workTree, ".git"));
      const named = pointer.startsWith("gitdir: ") ? await fs.realpath(path.resolve(workTree, pointer.slice("gitdir: ".length))).catch(() => undefined) : undefined;
      if (named && named === await fs.realpath(gitDir)) return removed;
      // This folder and its registered branch were already verified. Remove the replaced
      // entry with the folder, then ask Git to remove only this worktree's registration.
      await fs.rm(workTree, { recursive: true, force: true });
      const forgotten = await git(repo, ["worktree", "remove", "--force", "--", workTree]);
      if (!forgotten.ok) return forgotten;
    }
  }
  const exists = await git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
  if (!exists.ok) return { ok: true, value: undefined };
  if (!entry) {
    // A missing directory leaves stale worktree admin metadata that blocks `branch -D`.
    await git(repo, ["worktree", "prune"]);
  }
  const deleted = await git(repo, ["branch", "-D", branch]);
  return deleted.ok ? { ok: true, value: undefined } : deleted;
}

function createCardBranch(run: GitRunner, git: DirGit, ref: CardBranchRef): CardBranch {
  const { repo, branch, base, worktree: dir } = ref;
  const onBranch = async (): Promise<HostReply<WorktreeGit>> => {
    const inside = await openWorktreeGit(run, git, { repo, dir });
    if (!inside.ok) return refused(`The card worktree cannot be used: ${failureText(inside)}`);
    const current = await inside.value(["symbolic-ref", "--short", "HEAD"]);
    if (!current.ok) return refused(`The card worktree cannot be used: ${failureText(current)}`);
    if (current.value !== branch) return refused(`The card worktree is on ${current.value}, not its recorded branch ${branch}.`);
    return inside;
  };
  const status = (inside: WorktreeGit) => inside([...STATUS, "--ignore-submodules=dirty"]);
  const range = ({ base: from, head }: CardRevision) => `${from}...${head}`;
  const revision = async (head?: string): Promise<HostReply<CardRevision>> => {
    const [from, to] = await Promise.all([headOfBranch(git, repo, base), head ? Promise.resolve({ ok: true as const, value: head }) : headOfBranch(git, repo, branch)]);
    if (!from.ok) return from;
    return to.ok ? { ok: true, value: { base: from.value, head: to.value } } : to;
  };
  const remove = async (): Promise<HostReply<{ branchRemoved: boolean }>> => {
    const inside = await onBranch();
    if (!inside.ok) return inside;
    const removed = await git(repo, ["worktree", "remove", "--", dir]);
    if (!removed.ok) return removed;
    const deleted = await git(repo, ["branch", "-d", branch]);
    return { ok: true, value: { branchRemoved: deleted.ok } };
  };

  return {
    async settledHead() {
      const inside = await onBranch();
      if (!inside.ok) return undefined;
      const head = await headOfBranch(git, repo, branch);
      const pending = await status(inside.value);
      return head.ok && pending.ok && !pending.value ? head.value : undefined;
    },
    async isClean() {
      const inside = await onBranch();
      if (!inside.ok) return inside;
      const pending = await status(inside.value);
      return pending.ok ? { ok: true, value: !pending.value } : pending;
    },
    async commitPending({ message, author }) {
      const inside = await onBranch();
      if (!inside.ok) return inside;
      const committed = await commitInWorktree(inside.value, message, author);
      if (!committed.ok) return refused(`could not commit the member's work: ${failureText(committed)}`);
      const head = await headOfBranch(git, repo, branch);
      return head.ok ? { ok: true, value: { committed: committed.value.committed, head: head.value } } : head;
    },
    revision,
    async diff({ head, maxChars }) {
      const at = await revision(head);
      if (!at.ok) return at;
      const compared = range(at.value);
      const names = await listChangedFiles(git, repo, compared);
      if (!names.ok) return names;
      const patch = await git(repo, [...FILE_DIFF, compared, "--"], false);
      if (!patch.ok) return patch;
      return { ok: true, value: { files: names.value, patch: patch.value.slice(0, maxChars), truncated: patch.value.length > maxChars } };
    },
    async changedFiles(at) {
      if (at) return listChangedFiles(git, repo, range(at));
      const current = await revision();
      return current.ok ? listChangedFiles(git, repo, range(current.value)) : current;
    },
    async fileDiffs({ revision: at, maxFiles, maxBytesPerFile }) {
      const current = at ? { ok: true as const, value: at } : await revision();
      if (!current.ok) return current;
      const compared = range(current.value);
      const names = await listChangedFiles(git, repo, compared);
      if (!names.ok) return names;
      const files: GitFileDiff[] = [];
      for (const file of names.value.slice(0, maxFiles)) {
        const patch = await git(repo, [...FILE_DIFF, compared, "--", `:(top,literal)${file}`], false);
        if (!patch.ok) return patch;
        files.push({ file, ...cutAtLine(patch.value, maxBytesPerFile) });
      }
      return { ok: true, value: { files, more: Math.max(0, names.value.length - maxFiles) } };
    },
    async merge({ reviewedHead, message }) {
      const inside = await onBranch();
      if (!inside.ok) return { ...refused(failureText(inside)), reason: "worktree" };
      const pending = await status(inside.value);
      const head = await headOfBranch(git, repo, branch);
      if (!pending.ok || pending.value || !head.ok || (reviewedHead && head.value !== reviewedHead)) {
        return { ...refused("The card branch has changed. Review its current work before merging."), reason: "changed" };
      }
      const merged = await mergeBranchIntoBase(git, repo, branch, base, head.value, message);
      if (!merged.ok) return { ...refused(failureText(merged)), reason: "merge" };
      const removed = await remove();
      return { ok: true, value: { commit: merged.value.commit, ...(removed.ok ? {} : { leftover: failureText(removed) }) } };
    },
    discard: () => discardCardWorktree(run, git, ref),
    remove,
  };
}

export function cliGitPort(exec: ProbeExec = defaultExec): GitPort {
  const run: GitRunner = async (args, trim = true) => {
    try {
      const { stdout } = await exec("git", [...NO_REPOSITORY_COMMANDS, ...args], { timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER });
      return { ok: true, value: trim ? stdout.trim() : stdout };
    } catch (error) {
      return refused(gitFailure(error));
    }
  };
  const git: DirGit = (dir, args, trim = true) => run(["-C", dir, ...args], trim);
  return {
    async checkout(dir) {
      const branch = await git(dir, ["symbolic-ref", "--short", "HEAD"]);
      if (!branch.ok) return refused(`${dir} is not a git checkout on a branch: ${failureText(branch)}`);
      const root = await git(dir, ["rev-parse", "--show-toplevel"]);
      if (!root.ok) return root;
      const prefix = await git(dir, ["rev-parse", "--show-prefix"]);
      if (!prefix.ok) return prefix;
      return { ok: true, value: { branch: branch.value, root: root.value, prefix: prefix.value } };
    },
    async addCard({ repo, folder, branch, base }) {
      const ignored = await ignoreWorktreesDir(git, repo);
      if (!ignored.ok) return ignored;
      const dir = path.join(folder, WORKTREES_DIR, branch.replace(/^squad\//, "").replace(/\//g, "-"));
      const added = await git(repo, ["worktree", "add", "-b", branch, dir, base]);
      return added.ok ? { ok: true, value: { repo, branch, base, worktree: await fs.realpath(dir).catch(() => dir) } } : added;
    },
    card: (ref) => createCardBranch(run, git, ref),
  };
}
