// Adapter wrapping any external OpenClaw CanonicalMemoryCorpusProvider alongside scoped local
// storage so third-party memory plugins speaking OpenClaw's canonical schema plug straight in.
import type {
  CanonicalMemoryCorpusProvider,
  CanonicalMemorySearchResult,
  MemoryAdapter,
  MemoryAdapterContext,
} from "../memory-adapter.js";
import { SquadMemoryStore } from "../sqlite-memory-store.js";
import type { MemoryFact, MemoryScope, MemoryStore, RecallHit, RecallQuery } from "../types.js";

export function mergeCanonicalRecall(localHits: readonly RecallHit[], remoteHits: readonly CanonicalMemorySearchResult[], limit: number, scope: MemoryScope = {}): RecallHit[] {
  const seen = new Set(localHits.map((hit) => hit.fact.id));
  const merged = [...localHits];
  for (const hit of remoteHits) {
    const id = hit.id ?? hit.path;
    if (seen.has(id)) continue;
    seen.add(id);
    const now = hit.updatedAt ?? new Date().toISOString();
    merged.push({
      fact: { id, text: hit.snippet, scope, source: hit.source ?? hit.sourcePath ?? hit.corpus, createdAt: now, updatedAt: now },
      score: -hit.score,
    });
  }
  return merged.slice(0, limit);
}

export function wrapCanonicalCorpusStore(
  local: MemoryStore,
  provider?: CanonicalMemoryCorpusProvider,
): MemoryStore {
  if (!provider) return local;
  return {
    remember: (input) => local.remember(input),
    forget: (id, options) => local.forget(id, options),
    close: () => local.close(),
    async get(id: string): Promise<MemoryFact | undefined> {
      const localFact = await local.get(id);
      if (localFact) return localFact;
      const remote = await provider.get({ lookup: id });
      if (!remote) return undefined;
      const now = remote.updatedAt ?? new Date().toISOString();
      return {
        id: remote.id ?? id,
        text: remote.content,
        scope: {},
        source: remote.sourcePath ?? remote.corpus,
        createdAt: now,
        updatedAt: now,
      };
    },
    async recall(query: RecallQuery): Promise<readonly RecallHit[]> {
      const limit = query.limit && query.limit > 0 ? Math.floor(query.limit) : 20;
      const [localHits, remoteHits] = await Promise.all([
        local.recall(query),
        provider.search({ query: query.query, maxResults: limit }).catch(() => []),
      ]);
      return mergeCanonicalRecall(localHits, remoteHits, limit);
    },
  };
}

export const openclawCanonicalMemoryAdapter: MemoryAdapter = {
  id: "openclaw-canonical",
  label: "OpenClaw Canonical Corpus",
  description: "Bridges external plugins implementing OpenClaw's canonical memory search/get schema with scoped local fallback.",
  capabilities: {
    writable: true,
    scoped: true,
    fts: true,
    canonicalCorpus: true,
    knowledgeVault: false,
  },
  createStore(ctx: MemoryAdapterContext): MemoryStore {
    const local = new SquadMemoryStore({ baseDir: ctx.baseDir });
    return wrapCanonicalCorpusStore(local, ctx.canonicalProvider);
  },
};
