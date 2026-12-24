// Serves squad memory facts to the host's own `memory_search`/`memory_get` tools through a memory
// corpus supplement, so a squad's facts show up next to the host's other memory sources instead of
// living behind a second, squad-only search surface (`squad_memory_recall`) nothing else reaches.
//
// Scope-checked the same way the squad's own memory tools are: an agent id resolves to member,
// domain, and squad scopes through the manifest (`resolveMemberScope`/`writableScopes`), never
// taken on trust from the tool call. No agent id, or an agent id that is not a squad member, gets
// nothing back.
//
import { resolveMemberScope, writableScopes } from "../squad/squad-memory.js";
import type { SquadManifest } from "../manifest/squad-manifest.js";
import { factHitToCanonicalSearchResult, factToCanonicalGetResult } from "./adapters/canonical-format.js";
import { configuredObsidianVault, readObsidianNote, searchObsidianVault } from "./adapters/obsidian-vault-adapter.js";
import type { CanonicalMemoryCorpusProvider } from "./memory-adapter.js";
import type { MemoryFact, MemoryScope, MemoryStore } from "./types.js";

const CORPUS = "clawsquads";

export type SquadMemoryCorpusSupplementDeps = {
  /** The caller's squad, by the agent id the host reports for the tool call. */
  squadForMember: (agentId: string) => SquadManifest | null;
  /** The same per-squad store resolver `registerSquadMemoryTools` uses — never a second handle. */
  storeFor: (manifest: SquadManifest) => MemoryStore;
};

function sameScope(a: MemoryScope, b: MemoryScope): boolean {
  return a.domain === b.domain && a.member === b.member;
}

function inScope(fact: MemoryFact, scopes: readonly MemoryScope[]): boolean {
  return scopes.some((scope) => sameScope(scope, fact.scope));
}

/** `lookup` is either this supplement's own `squad/<squadId>/<factId>` path or a bare fact id. A
 * path naming a different squad never resolves — a member's `get` must not become a cross-squad
 * read by guessing another squad's id. */
function parseLookup(lookup: string, squadId: string): string | undefined {
  const trimmed = lookup.trim();
  const ownPrefix = `squad/${squadId}/`;
  if (trimmed.startsWith(ownPrefix)) {
    return trimmed.slice(ownPrefix.length) || undefined;
  }
  if (trimmed.startsWith("squad/")) {
    return undefined;
  }
  return trimmed || undefined;
}

export function createSquadMemoryCorpusSupplement(
  deps: SquadMemoryCorpusSupplementDeps,
): CanonicalMemoryCorpusProvider {
  return {
    async search({ query, maxResults = 8, agentId }) {
      if (!agentId) {
        return [];
      }
      const manifest = deps.squadForMember(agentId);
      if (!manifest) {
        return [];
      }
      const resolved = resolveMemberScope(manifest, agentId);
      if (!resolved.ok) {
        return [];
      }
      // One call: a member's own scope already reads its domain's shared facts and the squad's
      // (scopeFilter ORs both in), so there is nothing a second, wider call would add — and the
      // wider {} scope means something else entirely to `recall` (the operator's unrestricted view).
      const store = deps.storeFor(manifest);
      const vault = configuredObsidianVault(manifest);
      const [hits, notes] = await Promise.all([
        store.recall({ query, scope: resolved.scope, limit: maxResults }),
        vault ? searchObsidianVault(vault, query, maxResults).catch(() => []) : [],
      ]);
      // Ascending: RecallHit.score is an FTS5 rank, where lower is the better match.
      const facts = hits
        .slice()
        .sort((a, b) => a.score - b.score)
        .slice(0, maxResults)
        .map((hit) => factHitToCanonicalSearchResult(CORPUS, manifest, hit));
      if (!notes.length) return facts;
      return [...facts, ...notes.map((note) => ({ ...note, path: `squad/${manifest.id}/obsidian/${note.path}` }))]
        .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
        .slice(0, maxResults);
    },
    async get({ lookup, agentId }) {
      if (!agentId) {
        return null;
      }
      const manifest = deps.squadForMember(agentId);
      if (!manifest) {
        return null;
      }
      const prefix = `squad/${manifest.id}/obsidian/`;
      if (lookup.startsWith(prefix)) {
        const vault = configuredObsidianVault(manifest);
        if (!vault || !resolveMemberScope(manifest, agentId).ok) return null;
        const note = await readObsidianNote(vault, lookup.slice(prefix.length)).catch(() => undefined);
        return note ? { ...note, path: prefix + note.path } : null;
      }
      const factId = parseLookup(lookup, manifest.id);
      if (!factId) {
        return null;
      }
      const store = deps.storeFor(manifest);
      const fact = await store.get(factId);
      if (!fact) {
        return null;
      }
      if (!inScope(fact, writableScopes(manifest, agentId))) {
        return null;
      }
      return factToCanonicalGetResult(CORPUS, manifest, fact);
    },
  };
}
