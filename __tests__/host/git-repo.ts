import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

/** A repository with one commit on main, its own identity and no signing; `made` collects it for removal. */
export function makeRepo(made: string[]): string {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "clawsquads-git-")));
  made.push(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "Operator");
  git(repo, "config", "user.email", "operator@example.test");
  git(repo, "config", "commit.gpgsign", "false");
  fs.mkdirSync(path.join(repo, "app"));
  fs.writeFileSync(path.join(repo, "app", "notes.txt"), "one\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "start");
  return repo;
}

export function removeAll(made: string[]): void {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
}
