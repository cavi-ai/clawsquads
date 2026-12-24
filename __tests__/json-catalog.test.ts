import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { loadJsonCatalog } from "../src/json-catalog.js";
import { resolvePackageDir } from "../src/package-dir.js";

const roots: string[] = [];
const entrySchema = z.object({ id: z.string().min(1), label: z.string() }).strict();
const io = { readDir: (dir: string) => fs.readdir(dir), readFile: (file: string) => fs.readFile(file, "utf8") };

async function tempRoot(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-catalog-")));
  roots.push(root);
  return root;
}

async function folder(root: string, name: string, files: Record<string, string>): Promise<string> {
  const dir = path.join(root, name);
  await fs.mkdir(dir, { recursive: true });
  for (const [file, text] of Object.entries(files)) await fs.writeFile(path.join(dir, file), text);
  return dir;
}

afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

describe("loadJsonCatalog", () => {
  it("lists the shipped entries, lets the user folder replace one by id, and records what it skips", async () => {
    const root = await tempRoot();
    const shippedDir = await folder(root, "shipped", {
      "a.json": JSON.stringify({ id: "a", label: "Shipped A" }),
      "b.json": JSON.stringify({ id: "b", label: "Shipped B" }),
      "notes.txt": "not a catalog entry",
    });
    const userDir = await folder(root, "user", {
      "a.json": JSON.stringify({ id: "a", label: "User A" }),
      "broken.json": "{ not json",
      "wrong.json": JSON.stringify({ id: "c" }),
    });

    const { entries, shipped, skipped } = await loadJsonCatalog(entrySchema, { shippedDir, userDir, ...io });

    expect(entries).toEqual([{ id: "a", label: "User A" }, { id: "b", label: "Shipped B" }]);
    expect(shipped).toEqual([{ id: "a", label: "Shipped A" }, { id: "b", label: "Shipped B" }]);
    expect(skipped.map((skip) => path.basename(skip.file)).sort()).toEqual(["broken.json", "wrong.json"]);
    expect(skipped.find((skip) => skip.file.endsWith("wrong.json"))?.reason).toContain("label");
  });

  it("adds nothing for a user folder that does not exist", async () => {
    const root = await tempRoot();
    const shippedDir = await folder(root, "shipped", { "a.json": JSON.stringify({ id: "a", label: "A" }) });

    const result = await loadJsonCatalog(entrySchema, { shippedDir, userDir: path.join(root, "absent"), ...io });

    expect(result).toEqual({ entries: [{ id: "a", label: "A" }], shipped: [{ id: "a", label: "A" }], skipped: [] });
  });

  it.skipIf(process.getuid?.() === 0)("records a user folder it is not allowed to list", async () => {
    const root = await tempRoot();
    const shippedDir = await folder(root, "shipped", { "a.json": JSON.stringify({ id: "a", label: "A" }) });
    const userDir = await folder(root, "user", { "a.json": JSON.stringify({ id: "a", label: "User A" }) });
    await fs.chmod(userDir, 0o000);
    try {
      const { entries, skipped } = await loadJsonCatalog(entrySchema, { shippedDir, userDir, ...io });

      expect(entries).toEqual([{ id: "a", label: "A" }]);
      expect(skipped).toEqual([{ file: userDir, reason: expect.stringContaining("EACCES") }]);
    } finally {
      await fs.chmod(userDir, 0o700);
    }
  });
});

describe("resolvePackageDir", () => {
  it("finds the folder beside the package.json, past a nested package that lacks it", async () => {
    const root = await tempRoot();
    await fs.writeFile(path.join(root, "package.json"), "{}");
    await fs.mkdir(path.join(root, "skins"));
    const nested = path.join(root, "node_modules", "dep", "lib");
    await fs.mkdir(nested, { recursive: true });
    await fs.writeFile(path.join(root, "node_modules", "dep", "package.json"), "{}");

    expect(resolvePackageDir("skins", nested)).toBe(path.join(root, "skins"));
    expect(() => resolvePackageDir("no-such-folder", nested)).toThrow("Could not locate the clawsquads package root to resolve no-such-folder.");
  });

  it("finds this plugin's own shipped folders from its source tree", () => {
    for (const name of ["skins", "dashboards", "presets", "templates", "skills-operator"]) {
      expect(path.basename(resolvePackageDir(name))).toBe(name);
    }
  });
});
