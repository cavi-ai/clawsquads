// Writes dist/build-info.json after `tsc`: the package version plus the commit the dist was built
// from, so an installed copy can say exactly which build it is.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runtimeDigest } from "./verify-package.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));

function git(args) {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return undefined;
  }
}

const sha = git(["rev-parse", "--short=8", "HEAD"]);
const status = git(["status", "--porcelain", "--untracked-files=all"]);
const info = {
  name: pkg.name,
  version: pkg.version,
  commit: sha ?? "unknown",
  dirty: status !== "",
  runtimeDigest: runtimeDigest(path.join(root, "dist")),
  builtAt: new Date().toISOString(),
};

mkdirSync(path.join(root, "dist"), { recursive: true });
writeFileSync(path.join(root, "dist", "build-info.json"), JSON.stringify(info, null, 2) + "\n");
console.log(`build-info: ${info.name} ${info.version} (${info.commit}${info.dirty ? ", dirty" : ""})`);
