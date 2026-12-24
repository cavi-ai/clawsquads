import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createWorkshopStore, DISCARDED_MAX, resolveWorkshopDir } from "../../src/workshop/workshop-store.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});
async function dir(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-workshop-store-"));
  roots.push(root);
  return path.join(root, "workshop");
}

describe("the Workshop's discarded suggestions", () => {
  it("keeps them per squad, across store instances, each id once", async () => {
    const at = await dir();
    const store = createWorkshopStore(at);
    expect(await store.discarded("crew")).toEqual([]);
    expect(await store.discard("crew", "skill-slot:ship")).toBe(true);
    expect(await store.discard("crew", "repeat-draft")).toBe(true);
    expect(await store.discard("crew", "skill-slot:ship")).toBe(true);
    expect(await createWorkshopStore(at).discarded("crew")).toEqual(["repeat-draft", "skill-slot:ship"]);
    expect(await store.discarded("other")).toEqual([]);
  });

  it("keeps the newest ids when the list is full", async () => {
    const at = await dir();
    await fs.mkdir(at, { recursive: true });
    const full = Array.from({ length: DISCARDED_MAX }, (_, index) => `old-${index}`);
    await fs.writeFile(path.join(at, "crew.json"), JSON.stringify({ discarded: full }));
    const store = createWorkshopStore(at);
    expect(await store.discard("crew", "newest")).toBe(true);
    const kept = await store.discarded("crew");
    expect(kept).toHaveLength(DISCARDED_MAX);
    expect(kept[0]).toBe("old-1");
    expect(kept.at(-1)).toBe("newest");
  });

  it("refuses an id it does not keep and reads a broken file as none", async () => {
    const at = await dir();
    const store = createWorkshopStore(at);
    expect(await store.discard("../crew", "skill-slot:ship")).toBe(false);
    expect(await store.discard("crew", "")).toBe(false);
    expect(await store.discard("crew", "x".repeat(201))).toBe(false);
    await fs.mkdir(at, { recursive: true });
    await fs.writeFile(path.join(at, "crew.json"), "{ not json");
    expect(await store.discarded("crew")).toEqual([]);
    await fs.writeFile(path.join(at, "crew.json"), JSON.stringify({ discarded: ["kept", 7, null] }));
    expect(await store.discarded("crew")).toEqual(["kept"]);
  });

  it("never rewrites a saved list it cannot read", async () => {
    const at = await dir();
    const store = createWorkshopStore(at);
    await fs.mkdir(at, { recursive: true });
    const file = path.join(at, "crew.json");
    for (const saved of ["{ not json", JSON.stringify({ discarded: ["kept", 7] }), JSON.stringify({ other: true })]) {
      await fs.writeFile(file, saved);
      expect(await store.discard("crew", "skill-slot:ship")).toBe(false);
      expect(await fs.readFile(file, "utf8")).toBe(saved);
    }
  });

  it("lives beside the ledger", () => {
    expect(resolveWorkshopDir({ ledgerPath: path.join("/var", "state", "ledger.sqlite") })).toBe(path.join("/var", "state", "workshop"));
  });
});
