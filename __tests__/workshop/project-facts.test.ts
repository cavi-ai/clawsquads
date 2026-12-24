import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { readProjectsFacts } from "../../src/workshop/project-facts.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

async function folder(files: Record<string, string>): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-facts-"));
  roots.push(root);
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(root, name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text);
  }
  return root;
}

describe("readProjectsFacts", () => {
  it("reads the test command, CI files and docs folder of a Node project", async () => {
    const root = await folder({
      "package.json": JSON.stringify({ scripts: { test: "vitest run" } }),
      "pnpm-lock.yaml": "",
      ".github/workflows/ci.yml": "on: push",
      ".github/workflows/notes.txt": "",
      ".gitlab-ci.yml": "stages: []",
      "docs/index.md": "# Docs",
    });
    expect(await readProjectsFacts([{ id: "app", path: root }])).toEqual([
      {
        id: "app",
        path: root,
        testCommand: "pnpm test",
        testSource: path.join(root, "package.json"),
        ciFiles: [".github/workflows/ci.yml", ".gitlab-ci.yml"],
        docsDir: "docs",
      },
    ]);
  });

  it("uses npm when no lockfile names another runner", async () => {
    const root = await folder({ "package.json": JSON.stringify({ scripts: { test: "node --test" } }) });
    expect((await readProjectsFacts([{ id: "app", path: root }]))[0]!.testCommand).toBe("npm test");
  });

  it("ignores npm's placeholder test script and unreadable package.json", async () => {
    const placeholder = await folder({ "package.json": JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }) });
    const broken = await folder({ "package.json": "{ not json" });
    expect(await readProjectsFacts([{ id: "a", path: placeholder }, { id: "b", path: broken }])).toEqual([
      { id: "a", path: placeholder, ciFiles: [] },
      { id: "b", path: broken, ciFiles: [] },
    ]);
  });

  it.each([
    ["Cargo.toml", "[package]", "cargo test"],
    ["go.mod", "module example", "go test ./..."],
    ["pytest.ini", "[pytest]", "pytest"],
    ["pyproject.toml", "[tool.pytest.ini_options]", "pytest"],
    ["Makefile", "build:\n\ttrue\ntest:\n\ttrue\n", "make test"],
  ])("reads the test command from %s", async (name, text, command) => {
    const root = await folder({ [name]: text });
    expect(await readProjectsFacts([{ id: "app", path: root }])).toEqual([
      { id: "app", path: root, testCommand: command, testSource: path.join(root, name), ciFiles: [] },
    ]);
  });

  it("finds no test command in a pyproject or Makefile that declares none", async () => {
    const root = await folder({ "pyproject.toml": "[project]\nname = 'x'\n", Makefile: "build:\n\ttrue\n" });
    expect(await readProjectsFacts([{ id: "app", path: root }])).toEqual([{ id: "app", path: root, ciFiles: [] }]);
  });

  it("records a read error for a folder that does not exist", async () => {
    const missing = path.join(os.tmpdir(), "clawsquads-facts-missing", "nowhere");
    expect(await readProjectsFacts([{ id: "gone", path: missing }])).toEqual([
      { id: "gone", path: missing, ciFiles: [], readErrors: [expect.stringContaining("ENOENT")] },
    ]);
  });

  it("reads a folder once when two projects name it", async () => {
    const root = await folder({ "Cargo.toml": "[package]" });
    const listed: string[] = [];
    const facts = await readProjectsFacts(
      [
        { id: "one", path: root },
        { id: "two", path: root },
      ],
      {
        readFile: (file) => fs.readFile(file, "utf8"),
        readdir: (dir) => {
          listed.push(dir);
          return fs.readdir(dir);
        },
      },
    );
    expect(facts.map((entry) => [entry.id, entry.testCommand])).toEqual([
      ["one", "cargo test"],
      ["two", "cargo test"],
    ]);
    expect(listed).toEqual([root]);
  });
});
