// A squad memory store in a temp folder; the suite closes `stores` and removes `roots` after each test.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SquadMemoryStore } from "../../src/memory/index.js";

export const roots: string[] = [];

export const stores: SquadMemoryStore[] = [];

export async function tempRoot(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-memory-")));
  roots.push(root);
  return root;
}

export async function newStore(): Promise<{ store: SquadMemoryStore; baseDir: string }> {
  const baseDir = path.join(await tempRoot(), "memory");
  const store = new SquadMemoryStore({ baseDir });
  stores.push(store);
  return { store, baseDir };
}
