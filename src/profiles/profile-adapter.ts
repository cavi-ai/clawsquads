// Vendor-neutral canonical profile adapter contract & registry.
import type { PortableProfile } from "./profile-bundle.js";

export const DEFAULT_PROFILE_ADAPTER_ID = "clawsquads";

export type LaunchHost = "claude" | "codex" | "agy" | "opencode" | "pi";

export type CanonicalProfile = PortableProfile & {
  launchHost?: LaunchHost;
  launchFiles?: Record<string, string>;
  fingerprint?: string;
};

export type ProfileAdapterDescriptor = {
  id: string;
  label: string;
  description: string;
  isDefault: boolean;
  fileExtensions: string[];
};

export type ProfileImportResult =
  | { ok: true; adapterId: string; profile: PortableProfile }
  | { ok: false; errors: string[] };

export type ProfileAdapter = {
  id: string;
  label: string;
  description: string;
  fileExtensions: string[];
  detect(raw: unknown): boolean;
  fromExternal(raw: unknown): { ok: true; profile: PortableProfile } | { ok: false; errors: string[] };
  toExternal(profile: PortableProfile, options?: { host?: LaunchHost }): unknown;
};

export type ProfileAdapterRegistry = {
  register(adapter: ProfileAdapter): void;
  get(id: string): ProfileAdapter | undefined;
  list(): ProfileAdapterDescriptor[];
  all(): ProfileAdapter[];
};

export function createProfileAdapterRegistry(
  initial: readonly ProfileAdapter[] = [],
  defaultId: string = DEFAULT_PROFILE_ADAPTER_ID,
): ProfileAdapterRegistry {
  const byId = new Map<string, ProfileAdapter>();
  const register = (adapter: ProfileAdapter): void => {
    const key = adapter.id.trim().toLowerCase();
    if (!key) throw new Error("Profile adapter id must not be empty.");
    byId.set(key, adapter);
  };
  for (const adapter of initial) register(adapter);
  return {
    register,
    get: (id) => byId.get(id.trim().toLowerCase()),
    list: () =>
      [...byId.values()].map((adapter) => ({
        id: adapter.id,
        label: adapter.label,
        description: adapter.description,
        isDefault: adapter.id.toLowerCase() === defaultId.toLowerCase(),
        fileExtensions: [...adapter.fileExtensions],
      })),
    all: () => [...byId.values()],
  };
}
