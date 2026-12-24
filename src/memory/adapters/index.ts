// Default memory adapter registry (`knowledge` first/default, plus `sqlite-markdown` and `openclaw-canonical`).
import type { SquadManifest } from "../../manifest/squad-manifest.js";
import {
  createMemoryAdapterRegistry,
  DEFAULT_MEMORY_ADAPTER_ID,
  type MemoryAdapter,
  type MemoryAdapterDescriptor,
  type MemoryAdapterRegistry,
} from "../memory-adapter.js";
import { knowledgeMemoryAdapter } from "./knowledge-adapter.js";
import { obsidianVaultMemoryAdapter } from "./obsidian-vault-adapter.js";
import { openclawCanonicalMemoryAdapter } from "./openclaw-canonical-adapter.js";
import { sqliteMarkdownMemoryAdapter } from "./sqlite-markdown-adapter.js";

export { DEFAULT_MEMORY_ADAPTER_ID };
export { factHitToCanonicalSearchResult, factToCanonicalGetResult } from "./canonical-format.js";
export { knowledgeMemoryAdapter, resolveKnowledgeCorpus } from "./knowledge-adapter.js";
export {
  obsidianVaultMemoryAdapter,
  parseObsidianNoteMeta,
  readObsidianNote,
  scanObsidianVault,
  searchObsidianVault,
  type ObsidianVaultNote,
} from "./obsidian-vault-adapter.js";
export { openclawCanonicalMemoryAdapter, wrapCanonicalCorpusStore } from "./openclaw-canonical-adapter.js";
export { sqliteMarkdownMemoryAdapter } from "./sqlite-markdown-adapter.js";

export const defaultMemoryAdapterRegistry: MemoryAdapterRegistry = createMemoryAdapterRegistry(
  [knowledgeMemoryAdapter, obsidianVaultMemoryAdapter, sqliteMarkdownMemoryAdapter, openclawCanonicalMemoryAdapter],
  DEFAULT_MEMORY_ADAPTER_ID,
);

export function registerMemoryAdapter(adapter: MemoryAdapter): void {
  defaultMemoryAdapterRegistry.register(adapter);
}

export function listMemoryAdapters(): MemoryAdapterDescriptor[] {
  return defaultMemoryAdapterRegistry.list();
}

export function resolveMemoryAdapterId(manifest: Pick<SquadManifest, "memory">, explicit?: string): string {
  return (explicit?.trim() || manifest.memory?.adapter?.trim() || DEFAULT_MEMORY_ADAPTER_ID).toLowerCase();
}

export function resolveMemoryAdapter(
  manifest: Pick<SquadManifest, "memory">,
  registry: MemoryAdapterRegistry = defaultMemoryAdapterRegistry,
  explicit?: string,
): MemoryAdapter {
  const id = resolveMemoryAdapterId(manifest, explicit);
  return registry.get(id) ?? registry.get(DEFAULT_MEMORY_ADAPTER_ID) ?? knowledgeMemoryAdapter;
}
