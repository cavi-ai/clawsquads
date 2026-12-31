import fs from "node:fs/promises";
import { statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createManifestReader } from "../../src/manifest/squad-manifest-cache.js";
import { manifestJson } from "../helpers/manifest-fixtures.js";

const roots: string[] = [];
async function tempDir(): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-cache-")));
  roots.push(dir);
  return dir;
}
afterEach(async () => {
  while (roots.length) { const d = roots.pop(); if (d) await fs.rm(d, { recursive: true, force: true }); }
});

describe("createManifestReader", () => {
  it("re-reads after an in-place edit that changes mtime", async () => {
    const dir = await tempDir();
    const file = path.join(dir, "squad.json");
    await fs.writeFile(file, manifestJson("Alpha"));
    const reader = createManifestReader({ getPath: () => file });
    expect(reader.get()?.name).toBe("Alpha");

    await fs.writeFile(file, manifestJson("Alpha v2"));
    const later = new Date(Date.now() + 5_000);
    await fs.utimes(file, later, later); // coarse mtime resolution: force a visible bump
    expect(reader.get()?.name).toBe("Alpha v2");
  });

  it("re-reads when the path changes", async () => {
    const dir = await tempDir();
    const a = path.join(dir, "a.json"); const b = path.join(dir, "b.json");
    await fs.writeFile(a, manifestJson("A")); await fs.writeFile(b, manifestJson("B"));
    let current = a;
    const reader = createManifestReader({ getPath: () => current });
    expect(reader.get()?.name).toBe("A");
    current = b;
    expect(reader.get()?.name).toBe("B");
  });

  it("does not re-read when nothing changed, and re-reads after invalidate()", async () => {
    const dir = await tempDir();
    const file = path.join(dir, "squad.json");
    await fs.writeFile(file, manifestJson("Alpha"));
    let stats = 0;
    const reader = createManifestReader({
      getPath: () => file,
      stat: (p) => { stats += 1; const s = statSync(p); return { mtimeMs: s.mtimeMs, size: s.size }; }, // `import { statSync } from "node:fs"` at the top: this package is ESM, no require()
    });
    reader.get(); reader.get();
    expect(stats).toBe(2); // stat runs per get; the read does not
    await fs.writeFile(file, manifestJson("Alpha v3"));
    reader.invalidate();
    expect(reader.get()?.name).toBe("Alpha v3");
  });

  it("returns null and caches the miss for an absent path until it appears", async () => {
    const dir = await tempDir();
    const file = path.join(dir, "missing.json");
    const reader = createManifestReader({ getPath: () => file });
    expect(reader.get()).toBeNull();
    await fs.writeFile(file, manifestJson("Now"));
    expect(reader.get()?.name).toBe("Now");
  });

  it("returns null when no path is configured", () => {
    expect(createManifestReader({ getPath: () => undefined }).get()).toBeNull();
  });

  it("re-reads when inode changes even with identical mtimeMs and size", async () => {
    const dir = await tempDir();
    const file = path.join(dir, "squad.json");
    await fs.writeFile(file, manifestJson("Alpha1"));
    let ino = 100;
    const fixed = statSync(file);
    const reader = createManifestReader({
      getPath: () => file,
      stat: () => ({ mtimeMs: fixed.mtimeMs, size: fixed.size, ino }),
    });
    expect(reader.get()?.name).toBe("Alpha1");
    await fs.writeFile(file, manifestJson("Alpha2"));
    ino = 101;
    expect(reader.get()?.name).toBe("Alpha2");
  });
});
