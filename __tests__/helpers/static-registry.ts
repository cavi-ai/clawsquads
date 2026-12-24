import { listFirstClassMembers, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import type { SquadEntry, SquadRegistry } from "../../src/squad/squad-registry.js";

type Seed = { id: string; path: string; manifest: SquadManifest | null; parseError?: string };

/** An in-memory registry for tests: fixed entries, no filesystem. */
export function createStaticRegistry(seeds: Seed[], squadsDir = "/srv/squads"): SquadRegistry & { invalidations: number } {
  const entries: SquadEntry[] = seeds
    .map((seed) => ({ ...seed, external: false }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const parsed = () => entries.filter((entry) => entry.manifest !== null);
  const registry = {
    squadsDir,
    invalidations: 0,
    list: () => entries,
    // Mirrors the real registry: the parsed entry when there is one, else the unparsed entry (so
    // its parseError is still reachable) rather than `undefined` for a squad that exists but does
    // not parse.
    get: (id: string) => parsed().find((entry) => entry.id === id) ?? entries.find((entry) => entry.id === id),
    byMember: (agentId: string) => parsed().find((entry) => listFirstClassMembers(entry.manifest!).some((m) => m.id === agentId)),
    byEphemeral: (profileId: string) => parsed().filter((entry) => entry.manifest!.ephemerals.some((e) => e.id === profileId)),
    invalidate() {
      registry.invalidations += 1;
    },
  };
  return registry;
}
