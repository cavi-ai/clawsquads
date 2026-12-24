// Pluggable memory adapter contract following OpenClaw's canonical memory corpus schema.
// Default adapter is `knowledge` (OpenClaw Knowledge / memory-wiki vault integration backed by
// scoped squad storage); operators and OSS plugins can register or select custom adapters.
import type { OpenClawPluginApi } from "../../api.js";
import type { SquadManifest } from "../manifest/squad-manifest.js";
import type { MemoryStore } from "./types.js";

export type CanonicalMemoryCorpusProvider = Parameters<OpenClawPluginApi["registerMemoryCorpusSupplement"]>[0];
export type CanonicalMemorySearchResult = Awaited<ReturnType<CanonicalMemoryCorpusProvider["search"]>>[number];
export type CanonicalMemoryGetResult = NonNullable<Awaited<ReturnType<CanonicalMemoryCorpusProvider["get"]>>>;

export const DEFAULT_MEMORY_ADAPTER_ID = "knowledge";

export type MemoryAdapterCapabilities = {
  writable: boolean;
  scoped: boolean;
  fts: boolean;
  canonicalCorpus: boolean;
  knowledgeVault: boolean;
};

export type MemoryAdapterDescriptor = {
  id: string;
  label: string;
  description: string;
  isDefault?: boolean;
  capabilities: MemoryAdapterCapabilities;
};

export type MemoryAdapterContext = {
  manifest: SquadManifest;
  baseDir: string;
  hostConfig?: unknown;
  /** A corpus already scoped to squad-wide records that every member of this squad can read. */
  canonicalProvider?: CanonicalMemoryCorpusProvider;
};

export interface MemoryAdapter {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly capabilities: MemoryAdapterCapabilities;
  createStore(ctx: MemoryAdapterContext): MemoryStore;
}

const ADAPTER_ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;

export type MemoryAdapterRegistry = {
  register(adapter: MemoryAdapter): void;
  get(id: string): MemoryAdapter | undefined;
  has(id: string): boolean;
  list(): MemoryAdapterDescriptor[];
};

export function createMemoryAdapterRegistry(
  initial: readonly MemoryAdapter[] = [],
  defaultId: string = DEFAULT_MEMORY_ADAPTER_ID,
): MemoryAdapterRegistry {
  const adapters = new Map<string, MemoryAdapter>();

  const register = (adapter: MemoryAdapter): void => {
    const id = adapter.id.trim().toLowerCase();
    if (!ADAPTER_ID_RE.test(id)) {
      throw new Error(`Invalid memory adapter id: ${JSON.stringify(adapter.id)}`);
    }
    adapters.set(id, adapter);
  };

  for (const adapter of initial) {
    register(adapter);
  }

  return {
    register,
    get(id: string): MemoryAdapter | undefined {
      return adapters.get(id.trim().toLowerCase());
    },
    has(id: string): boolean {
      return adapters.has(id.trim().toLowerCase());
    },
    list(): MemoryAdapterDescriptor[] {
      return [...adapters.values()].map((adapter) => ({
        id: adapter.id,
        label: adapter.label,
        description: adapter.description,
        isDefault: adapter.id === defaultId,
        capabilities: { ...adapter.capabilities },
      }));
    },
  };
}
