// The advisory write lock is what keeps a squad's memory intact when several members write at
// once. It had no tests at all, which meant the one mechanism protecting concurrent writes was
// entirely unverified.

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { atomicWrite, factId, viaTempFile, withWriteLock } from "../src/memory/fact-file.js";
import { SquadMemoryStore } from "../src/memory/index.js";

const roots: string[] = [];
const stores: SquadMemoryStore[] = [];

async function tempRoot(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-lock-")));
  roots.push(root);
  return root;
}

afterEach(async () => {
  while (stores.length) {
    stores.pop()?.close();
  }
  while (roots.length) {
    const root = roots.pop();
    if (root) {
      await fs.rm(root, { recursive: true, force: true });
    }
  }
});

describe("withWriteLock", () => {
  it("runs one holder at a time", async () => {
    const file = path.join(await tempRoot(), "facts.md");
    const order: string[] = [];
    let concurrent = 0;
    let peak = 0;

    const holder = (name: string) =>
      withWriteLock(file, async () => {
        concurrent += 1;
        peak = Math.max(peak, concurrent);
        order.push(`${name}:enter`);
        await new Promise((resolve) => setTimeout(resolve, 20));
        order.push(`${name}:exit`);
        concurrent -= 1;
      });

    await Promise.all([holder("a"), holder("b"), holder("c")]);

    expect(peak).toBe(1);
    // Nobody may enter before the previous holder has left.
    for (let index = 0; index < order.length; index += 2) {
      expect(order[index]!.endsWith(":enter")).toBe(true);
      expect(order[index + 1]).toBe(`${order[index]!.split(":")[0]}:exit`);
    }
  });

  it("releases the lock when the body throws", async () => {
    const file = path.join(await tempRoot(), "facts.md");
    await expect(
      withWriteLock(file, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    // A leaked lock would make this hang until the stale timeout instead of returning promptly.
    await expect(withWriteLock(file, async () => "second")).resolves.toBe("second");
    await expect(fs.stat(`${file}.lock`)).rejects.toThrow();
  });

  it("removes its lock file afterwards", async () => {
    const file = path.join(await tempRoot(), "facts.md");
    await withWriteLock(file, async () => undefined);
    await expect(fs.stat(`${file}.lock`)).rejects.toThrow();
  });

  it("breaks a stale lock left behind by a crashed writer", async () => {
    const file = path.join(await tempRoot(), "facts.md");
    const lockPath = `${file}.lock`;
    await fs.mkdir(path.dirname(lockPath), { recursive: true });
    // Older than the staleness threshold, as if the writer died a minute ago.
    const old = new Date(Date.now() - 120_000);
    await fs.writeFile(lockPath, JSON.stringify({ pid: 2_147_483_647, createdAt: old.toISOString() }));
    await fs.utimes(lockPath, old, old);

    await expect(withWriteLock(file, async () => "recovered")).resolves.toBe("recovered");
  });

  it("serialises writes to the same file without losing content", async () => {
    const file = path.join(await tempRoot(), "facts.md");
    const writes = ["alpha", "beta", "gamma", "delta"].map((word) =>
      withWriteLock(file, async () => {
        const existing = await fs.readFile(file, "utf8").catch(() => "");
        await atomicWrite(file, `${existing}${word}\n`);
      }),
    );
    await Promise.all(writes);

    const lines = (await fs.readFile(file, "utf8")).trim().split("\n").sort();
    expect(lines).toEqual(["alpha", "beta", "delta", "gamma"]);
  });
});

describe("concurrent remember", () => {
  it("keeps every fact when members write the same scope at once", async () => {
    const baseDir = path.join(await tempRoot(), "memory");
    const store = new SquadMemoryStore({ baseDir });
    stores.push(store);

    const texts = Array.from({ length: 8 }, (_, index) => `concurrent fact number ${index}`);
    await Promise.all(texts.map((text) => store.remember({ text, scope: {} })));

    const raw = await fs.readFile(path.join(baseDir, "shared.md"), "utf8");
    for (const text of texts) {
      expect(raw).toContain(text);
    }
    expect(raw.match(/^- /gm)).toHaveLength(texts.length);
  });

  it("still collapses the same fact stored concurrently into one", async () => {
    const baseDir = path.join(await tempRoot(), "memory");
    const store = new SquadMemoryStore({ baseDir });
    stores.push(store);

    await Promise.all(
      Array.from({ length: 5 }, () => store.remember({ text: "the one fact", scope: {} })),
    );

    const raw = await fs.readFile(path.join(baseDir, "shared.md"), "utf8");
    expect(raw.match(/^- /gm)).toHaveLength(1);
  });
});

describe("atomicWrite", () => {
  it("keeps a temporary file the writer did not create", async () => {
    const dir = await tempRoot();
    let occupied = "";
    await expect(viaTempFile(path.join(dir, "fact.md"), "new content", async () => {
      throw new Error("A failed exclusive write must not publish.");
    }, {
      ops: {
        writeFile: async (tmp, content, options) => {
          occupied = String(tmp);
          await fs.writeFile(occupied, "existing content");
          await fs.writeFile(tmp, content, options);
        },
        rm: fs.rm,
      },
    })).rejects.toMatchObject({ code: "EEXIST" });
    expect(await fs.readFile(occupied, "utf8")).toBe("existing content");
  });

  it("replaces the file, leaves no temp file, and applies the requested permissions", async () => {
    const dir = path.join(await tempRoot(), "policies");
    const file = path.join(dir, "policy.yaml");

    await atomicWrite(file, "first\n", { mode: 0o600, dirMode: 0o700 });
    await atomicWrite(file, "second\n", { mode: 0o600, dirMode: 0o700 });

    expect(await fs.readFile(file, "utf8")).toBe("second\n");
    expect(await fs.readdir(dir)).toEqual(["policy.yaml"]);
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    expect((await fs.stat(dir)).mode & 0o777).toBe(0o700);
  });
});

describe("factId", () => {
  it("is stable for the same text and scope", () => {
    expect(factId("a fact", { domain: "delivery" })).toBe(factId("a fact", { domain: "delivery" }));
  });

  it("ignores surrounding whitespace, so a reformat is not a new fact", () => {
    expect(factId("  a fact  ", {})).toBe(factId("a fact", {}));
  });

  it("separates the same text in different scopes", () => {
    const squad = factId("a fact", {});
    const domain = factId("a fact", { domain: "delivery" });
    const member = factId("a fact", { domain: "delivery", member: "member-two" });
    expect(new Set([squad, domain, member]).size).toBe(3);
  });
});
