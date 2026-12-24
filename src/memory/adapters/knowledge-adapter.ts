// Default memory adapter: integrates with OpenClaw Knowledge / memory-wiki vault metadata when
// configured, backed by scoped SquadMemoryStore (canonical markdown + SQLite/FTS5 index).
import { resolveWikiVault } from "../../library/wiki-vault.js";
import type { MemoryAdapter, MemoryAdapterContext } from "../memory-adapter.js";
import { SquadMemoryStore } from "../sqlite-memory-store.js";
import type { MemoryStore } from "../types.js";

export function resolveKnowledgeCorpus(hostConfig: unknown): { corpus: string; vaultPath?: string } {
  const resolved = resolveWikiVault(hostConfig);
  if (resolved.ok) {
    return { corpus: "knowledge", vaultPath: resolved.vaultPath };
  }
  return { corpus: "clawsquads" };
}

export const knowledgeMemoryAdapter: MemoryAdapter = {
  id: "knowledge",
  label: "OpenClaw Knowledge",
  description: "Default memory adapter integrating OpenClaw Knowledge / memory-wiki vault metadata with scoped markdown + SQLite/FTS5 storage in canonical corpus shape.",
  capabilities: {
    writable: true,
    scoped: true,
    fts: true,
    canonicalCorpus: true,
    knowledgeVault: true,
  },
  createStore(ctx: MemoryAdapterContext): MemoryStore {
    return new SquadMemoryStore({ baseDir: ctx.baseDir });
  },
};
