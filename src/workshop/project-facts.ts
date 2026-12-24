// What a project folder says about itself: how its tests run, where its CI is defined, whether it
// keeps docs. Read from the folder's own files; a folder that cannot be read has no facts.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import fs from "node:fs/promises";
import path from "node:path";

import type { SquadProject } from "../manifest/squad-manifest.js";

export type ProjectFacts = {
  id: string;
  path: string;
  /** The command that runs the project's tests, when the folder declares one. */
  testCommand?: string;
  /** The file that declares the test command. */
  testSource?: string;
  /** CI definitions, relative to the project folder. */
  ciFiles: string[];
  /** The docs folder, relative to the project folder. */
  docsDir?: string;
  /** Project entries that could not be read. */
  readErrors?: string[];
};

export type ProjectFactsFs = {
  readFile: (file: string) => Promise<string>;
  readdir: (dir: string) => Promise<string[]>;
};

const nodeFs: ProjectFactsFs = {
  readFile: (file) => fs.readFile(file, "utf8"),
  readdir: (dir) => fs.readdir(dir),
};

const CI_DIRS = [".github/workflows", ".forgejo/workflows", ".gitea/workflows"];
const CI_ROOT_FILES = [".gitlab-ci.yml", "azure-pipelines.yml"];
const NPM_PLACEHOLDER = /no test specified/i;

type FolderFacts = Omit<ProjectFacts, "id">;
type ReadText = (name: string) => Promise<string | undefined>;

function packageTestScript(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  try {
    const script = (JSON.parse(text) as { scripts?: { test?: unknown } } | null)?.scripts?.test;
    return typeof script === "string" && script.trim() !== "" && !NPM_PLACEHOLDER.test(script) ? script : undefined;
  } catch {
    // No package.json, or one that does not parse: no test command is known.
    return undefined;
  }
}

async function testCommand(entries: ReadonlySet<string>, read: ReadText): Promise<{ command: string; source: string } | undefined> {
  if (entries.has("package.json") && packageTestScript(await read("package.json"))) {
    const runner = entries.has("pnpm-lock.yaml")
      ? "pnpm"
      : entries.has("yarn.lock")
        ? "yarn"
        : entries.has("bun.lock") || entries.has("bun.lockb")
          ? "bun run"
          : "npm";
    return { command: `${runner} test`, source: "package.json" };
  }
  if (entries.has("Cargo.toml")) return { command: "cargo test", source: "Cargo.toml" };
  if (entries.has("go.mod")) return { command: "go test ./...", source: "go.mod" };
  if (entries.has("pytest.ini")) return { command: "pytest", source: "pytest.ini" };
  if (entries.has("pyproject.toml") && /\[tool\.pytest/.test((await read("pyproject.toml")) ?? "")) {
    return { command: "pytest", source: "pyproject.toml" };
  }
  if (entries.has("Makefile") && /^test\s*:/m.test((await read("Makefile")) ?? "")) {
    return { command: "make test", source: "Makefile" };
  }
  return undefined;
}

async function readFolderFacts(root: string, ops: ProjectFactsFs): Promise<FolderFacts> {
  const readErrors: string[] = [];
  const describe = (error: unknown): string => formatErrorMessage(error);
  const list = async (dir: string): Promise<string[]> => {
    try {
      return await ops.readdir(dir);
    } catch (error) {
      if (dir === root || (error as NodeJS.ErrnoException)?.code !== "ENOENT") readErrors.push(describe(error));
      return [];
    }
  };
  const read: ReadText = async (name) => {
    try {
      return await ops.readFile(path.join(root, name));
    } catch (error) {
      readErrors.push(describe(error));
      return undefined;
    }
  };
  const entries = new Set(await list(root));
  const test = await testCommand(entries, read);
  const ciFiles: string[] = [];
  for (const dir of CI_DIRS) {
    if (!entries.has(dir.split("/")[0]!)) continue;
    for (const name of (await list(path.join(root, dir))).sort()) {
      if (/\.ya?ml$/i.test(name)) ciFiles.push(`${dir}/${name}`);
    }
  }
  for (const name of CI_ROOT_FILES) {
    if (entries.has(name)) ciFiles.push(name);
  }
  return {
    path: root,
    ...(test ? { testCommand: test.command, testSource: path.join(root, test.source) } : {}),
    ciFiles,
    ...(entries.has("docs") ? { docsDir: "docs" } : {}),
    ...(readErrors.length ? { readErrors } : {}),
  };
}

/** The facts of each project's folder; a folder several projects name is read once. */
export async function readProjectsFacts(projects: readonly SquadProject[], ops: ProjectFactsFs = nodeFs): Promise<ProjectFacts[]> {
  const byPath = new Map<string, Promise<FolderFacts>>();
  return Promise.all(
    projects.map(async (project) => {
      let facts = byPath.get(project.path);
      if (!facts) {
        facts = readFolderFacts(project.path, ops);
        byPath.set(project.path, facts);
      }
      return { id: project.id, ...(await facts) };
    }),
  );
}
