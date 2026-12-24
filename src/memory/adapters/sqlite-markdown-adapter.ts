// Standalone local markdown + SQLite/FTS5 memory adapter emitting OpenClaw canonical records.
import type { MemoryAdapter, MemoryAdapterContext } from "../memory-adapter.js";
import { SquadMemoryStore } from "../sqlite-memory-store.js";
import type { MemoryStore } from "../types.js";

export const sqliteMarkdownMemoryAdapter: MemoryAdapter = {
  id: "sqlite-markdown",
  label: "Local Markdown + SQLite/FTS5",
  description: "Self-contained squad memory backed by human-readable markdown facts and a disposable SQLite/FTS5 index.",
  capabilities: {
    writable: true,
    scoped: true,
    fts: true,
    canonicalCorpus: true,
    knowledgeVault: false,
  },
  createStore(ctx: MemoryAdapterContext): MemoryStore {
    return new SquadMemoryStore({ baseDir: ctx.baseDir });
  },
};
