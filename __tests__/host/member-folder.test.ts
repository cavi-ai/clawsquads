import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { memberFolder, type MemberFolder } from "../../src/host/member/member-folder.js";
import { memoryMemberFolder } from "../../src/host/member/member-folder-memory.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

async function folders() {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-member-folder-")));
  roots.push(home);
  const shared = path.join(home, "shared");
  const outside = path.join(home, "outside");
  await fs.mkdir(shared);
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, "secret.txt"), "host secret");
  return { shared, outside };
}

describe("memberFolder", () => {
  it("writes, reads and lists inside the folder", async () => {
    const { shared } = await folders();
    const folder = await memberFolder(shared);
    await folder.write("notes/a.txt", "hello", { mkdir: true });
    expect(await folder.readText("notes/a.txt")).toBe("hello");
    expect(await folder.list("notes")).toEqual(["a.txt"]);
    expect(await fs.readFile(path.join(shared, "notes", "a.txt"), "utf8")).toBe("hello");
  });

  it("refuses a write through a symlinked directory and leaves the outside folder as it was", async () => {
    const { shared, outside } = await folders();
    await fs.symlink(outside, path.join(shared, "a"));
    const folder = await memberFolder(shared);
    await expect(folder.write("a/b.txt", "planted", { mkdir: true })).rejects.toThrow();
    expect(await fs.readdir(outside)).toEqual(["secret.txt"]);
  });

  it("refuses to read or overwrite a file that is a symlink or a hardlink to a host file", async () => {
    const { shared, outside } = await folders();
    await fs.symlink(path.join(outside, "secret.txt"), path.join(shared, "link.txt"));
    await fs.link(path.join(outside, "secret.txt"), path.join(shared, "hard.txt"));
    const folder = await memberFolder(shared);
    await expect(folder.readText("link.txt")).rejects.toThrow();
    await expect(folder.readText("hard.txt")).rejects.toThrow();
    await expect(folder.write("link.txt", "planted")).rejects.toThrow();
    expect(await fs.readFile(path.join(outside, "secret.txt"), "utf8")).toBe("host secret");
  });

  it("caps one read at the size the caller names", async () => {
    const { shared } = await folders();
    await fs.writeFile(path.join(shared, "big.txt"), "x".repeat(64));
    await expect((await memberFolder(shared, { maxBytes: 16 })).readText("big.txt")).rejects.toThrow();
    expect(await (await memberFolder(shared, { maxBytes: 128 })).readText("big.txt")).toHaveLength(64);
  });
});

/** One call's outcome: its value, or the error code the folder refuses with. */
async function outcome(run: () => Promise<unknown>): Promise<unknown> {
  try {
    const value = await run();
    return { value: Buffer.isBuffer(value) ? value.toString("utf8") : value };
  } catch (error) {
    return { code: (error as { code?: unknown }).code ?? String(error) };
  }
}

/** The calls the plugin makes on a member folder, in one fixed order. */
async function exercise(folder: MemberFolder): Promise<unknown[]> {
  const kinds = async (dir: string) =>
    (await folder.list(dir, { withFileTypes: true }))
      .map((entry) => ({ name: entry.name, isFile: entry.isFile, isDirectory: entry.isDirectory, isSymbolicLink: entry.isSymbolicLink }))
      .sort((a, b) => a.name.localeCompare(b.name));
  const kindOf = async (file: string) => {
    const found = await folder.stat(file);
    return { isFile: found.isFile, isDirectory: found.isDirectory, isSymbolicLink: found.isSymbolicLink, ...(found.isFile ? { size: found.size } : {}) };
  };
  const steps: Array<() => Promise<unknown>> = [
    () => folder.write("a.txt", "one"),
    () => folder.readText("a.txt"),
    () => folder.write("deep/b.txt", "x"),
    () => folder.write("deep/b.txt", "x", { mkdir: true }),
    () => folder.write("deep/more/c.bin", Buffer.from([1, 2, 3]), { mkdir: true }),
    async () => (await folder.list("deep")).sort(),
    () => kinds("deep"),
    () => kinds("."),
    () => folder.write("a.txt", "two", { overwrite: false }),
    () => folder.readText("a.txt"),
    () => folder.write("a.txt", "three"),
    () => folder.readText("a.txt"),
    () => folder.readText("missing.txt"),
    () => folder.readBytes("a.txt", { maxBytes: 2 }),
    () => folder.readBytes("deep/more/c.bin"),
    () => folder.readText("deep"),
    () => folder.mkdir("x/y"),
    () => folder.mkdir("x/y"),
    () => folder.mkdir("a.txt"),
    async () => (await folder.list("x")).sort(),
    () => folder.list("nope"),
    () => folder.list("a.txt"),
    () => folder.write("deep", "over a folder"),
    () => folder.write("a.txt/inside.txt", "under a file", { mkdir: true }),
    () => folder.write("../escape.txt", "x"),
    () => folder.readText("/etc/hosts"),
    () => folder.remove("a.txt"),
    () => folder.readText("a.txt"),
    () => folder.remove("a.txt"),
    () => folder.remove("deep"),
    async () => (await folder.list(".")).sort(),
    () => folder.write("fresh/d.txt", "x", { mkdir: false }),
    () => folder.readText("../escape.txt"),
    () => folder.mkdir("../up"),
    () => folder.list(".."),
    () => folder.remove("../escape.txt"),
    () => folder.remove("x"),
    () => folder.write("deep/b.txt", "kept", { overwrite: false, mkdir: true }),
    () => kindOf("deep/b.txt"),
    () => kindOf("x"),
    () => kindOf("nope"),
    () => kindOf("../escape.txt"),
    () => kindOf("/etc/hosts"),
  ];
  const results: unknown[] = [];
  for (const step of steps) results.push(await outcome(step));
  return results;
}

describe("memoryMemberFolder", () => {
  it("round-trips write, read and list without a disk", async () => {
    const folder = memoryMemberFolder("/squad/shared", { "notes/a.md": "alpha" });
    await folder.write("notes/b.md", "beta");
    expect(await folder.readText("notes/a.md")).toBe("alpha");
    expect((await folder.list("notes")).sort()).toEqual(["a.md", "b.md"]);
    expect(folder.rootDir).toBe("/squad/shared");
    expect([...folder.files.keys()].sort()).toEqual(["notes/a.md", "notes/b.md"]);
  });

  it("answers every call the way the guarded folder on disk does", async () => {
    const { shared } = await folders();
    const onDisk = await exercise(await memberFolder(shared));
    const inMemory = await exercise(memoryMemberFolder(shared));
    expect(inMemory).toEqual(onDisk);
    expect(onDisk[1]).toEqual({ value: "one" });
    expect(onDisk[12]).toEqual({ code: "not-found" });
    expect(onDisk.slice(-5)).toEqual([
      { value: { isFile: true, isDirectory: false, isSymbolicLink: false, size: 1 } },
      { value: { isFile: false, isDirectory: true, isSymbolicLink: false } },
      { code: "not-found" },
      { code: "invalid-path" },
      { code: "invalid-path" },
    ]);
  });

  it("caps a read at the folder's limit", async () => {
    const folder = memoryMemberFolder("/squad/shared", { "big.txt": "x".repeat(64) }, { maxBytes: 16 });
    await expect(folder.readText("big.txt")).rejects.toMatchObject({ code: "too-large" });
    expect(await folder.readText("big.txt", { maxBytes: 128 })).toHaveLength(64);
  });
});
