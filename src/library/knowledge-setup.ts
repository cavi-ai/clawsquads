// Plans the squad library on OpenClaw's Knowledge plugin: which host config keys change, and what
// refuses. Pure: it reads a host config document and returns changes; nothing here writes.

import { listFirstClassMembers, type SquadManifest } from "../manifest/squad-manifest.js";

export type LibraryMode = "team" | "own";

export type LibraryStores = Record<string, { label?: string; agents?: string[] } | undefined>;

export type HostLibraryConfig = {
  plugins?: {
    slots?: { memory?: string };
    entries?: {
      knowledge?: {
        enabled?: boolean;
        config?: { stores?: LibraryStores };
      };
    };
  };
};

export const KNOWLEDGE_PLUGIN_ID = "knowledge";
export const PATH_ENABLED = "plugins.entries.knowledge.enabled";
export const PATH_MEMORY_SLOT = "plugins.slots.memory";
const STORES_PATH = "plugins.entries.knowledge.config.stores";
const STORE_KEY_RE = /^[a-z][a-z0-9-]{0,47}$/;
// Knowledge's shared store schema is narrower than the squad manifest.
const STORE_AGENT_RE = /^[a-z][a-z0-9_-]{0,63}$/;
const STORE_AGENT_LIMIT = 100;
const STORE_LABEL_LIMIT = 80;

export type LibraryChange = { path: string; before: unknown; after: unknown };
export type LibraryRefusal = {
  code: "member-in-other-store" | "memory-slot-taken" | "gateway-busy" | "config-changed" | "invalid-store-member" | "store-full" | "invalid-guide" | "missing-board";
  message: string;
};

export type LibraryPlan = {
  squadId: string;
  mode: LibraryMode;
  storeKey?: string;
  members: string[];
  changes: LibraryChange[];
  refusals: LibraryRefusal[];
};

function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (const char of text) {
    hash ^= char.codePointAt(0)!;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** "squad-<id>", shortened with a hash suffix when the id would overflow the 48-character key rule. */
export function libraryStoreKey(squadId: string): string {
  const slug = squadId.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
  const key = `squad-${slug}`;
  if (key.length <= 48 && STORE_KEY_RE.test(key)) return key;
  return `${key.slice(0, 39).replace(/-+$/, "")}-${fnv1a(squadId)}`;
}

export function libraryMembers(manifest: SquadManifest): string[] {
  return listFirstClassMembers(manifest).map((member) => member.id);
}

function storesOf(host: HostLibraryConfig) {
  return host.plugins?.entries?.knowledge?.config?.stores ?? {};
}

export function planLibrary(input: {
  manifest: SquadManifest;
  hostConfig: HostLibraryConfig;
  mode: LibraryMode;
  switchMemory?: boolean;
}): LibraryPlan {
  const { manifest, hostConfig, mode } = input;
  const members = libraryMembers(manifest);
  const stores = storesOf(hostConfig);
  const ownKey = libraryStoreKey(manifest.id);
  const changes: LibraryChange[] = [];
  const refusals: LibraryRefusal[] = [];

  for (const member of members) {
    for (const [key, store] of Object.entries(stores)) {
      if (mode === "team" && key === ownKey) continue;
      if (store?.agents?.includes(member)) {
        refusals.push({
          code: "member-in-other-store",
          message:
            mode === "team"
              ? `member ${member} is already listed in store ${key}; an agent belongs to at most one store`
              : `member ${member} is listed in store ${key}, so it does not keep an isolated store`,
        });
      }
    }
  }

  const currentEnabled = hostConfig.plugins?.entries?.knowledge?.enabled;
  if (currentEnabled !== true) changes.push({ path: PATH_ENABLED, before: currentEnabled, after: true });

  const slot = hostConfig.plugins?.slots?.memory;
  if (slot !== KNOWLEDGE_PLUGIN_ID) {
    if (slot !== undefined && input.switchMemory !== true) {
      refusals.push({
        code: "memory-slot-taken",
        message: `the memory slot is ${slot}; pass --switch-memory to replace it with ${KNOWLEDGE_PLUGIN_ID}`,
      });
    } else {
      changes.push({ path: PATH_MEMORY_SLOT, before: slot, after: KNOWLEDGE_PLUGIN_ID });
    }
  }

  if (mode === "team") {
    const before = stores[ownKey];
    const agents = [...new Set([...(before?.agents ?? []), ...members])];
    const invalid = members.filter(member => !STORE_AGENT_RE.test(member));
    if (invalid.length) {
      refusals.push({
        code: "invalid-store-member",
        message: `Shared Knowledge stores require member IDs starting with a letter. Check ${invalid.join(", ")}.`,
      });
    }
    if (agents.length > STORE_AGENT_LIMIT) {
      refusals.push({
        code: "store-full",
        message: `Store ${ownKey} would have ${agents.length} agents. Knowledge allows at most ${STORE_AGENT_LIMIT}.`,
      });
    }
    const label = `${manifest.name ?? manifest.id} library`;
    const after = { label: before?.label ?? (label.length <= STORE_LABEL_LIMIT ? label : `${manifest.id} library`), agents };
    const same =
      before !== undefined &&
      before.label === after.label &&
      before.agents?.length === agents.length &&
      agents.every((agent, index) => before.agents?.[index] === agent);
    if (!same) changes.push({ path: `${STORES_PATH}.${ownKey}`, before, after });
  }

  return {
    squadId: manifest.id,
    mode,
    ...(mode === "team" ? { storeKey: ownKey } : {}),
    members,
    changes,
    refusals,
  };
}

/** True when a change swaps the plugin generation (enable or memory slot), not just the store list. */
export function planSwapsPlugin(plan: LibraryPlan): boolean {
  return plan.changes.some((change) => change.path === PATH_ENABLED || change.path === PATH_MEMORY_SLOT);
}

/** Writes the plan's changes into a config draft, creating the intermediate objects. */
export function applyLibraryChanges(draft: Record<string, unknown>, changes: readonly LibraryChange[]): void {
  for (const change of changes) {
    const segments = change.path.split(".");
    let cursor = draft;
    for (const segment of segments.slice(0, -1)) {
      const next = cursor[segment];
      if (typeof next !== "object" || next === null || Array.isArray(next)) cursor[segment] = {};
      cursor = cursor[segment] as Record<string, unknown>;
    }
    cursor[segments[segments.length - 1]!] = change.after;
  }
}

export type LibraryStatus = {
  squadId: string;
  knowledgeEnabled: boolean;
  memorySlot?: string;
  storeKey: string;
  storePresent: boolean;
  storeMembers: string[];
  missingMembers: string[];
};

export function libraryStatus(manifest: SquadManifest, hostConfig: HostLibraryConfig): LibraryStatus {
  const storeKey = libraryStoreKey(manifest.id);
  const store = storesOf(hostConfig)[storeKey];
  const storeMembers = store?.agents ?? [];
  const memorySlot = hostConfig.plugins?.slots?.memory;
  return {
    squadId: manifest.id,
    knowledgeEnabled:
      memorySlot === KNOWLEDGE_PLUGIN_ID && hostConfig.plugins?.entries?.knowledge?.enabled !== false,
    ...(memorySlot !== undefined ? { memorySlot } : {}),
    storeKey,
    storePresent: store !== undefined,
    storeMembers,
    missingMembers: libraryMembers(manifest).filter((member) => !storeMembers.includes(member)),
  };
}

export function formatLibraryPlan(plan: LibraryPlan): string[] {
  const lines = [
    plan.mode === "team"
      ? `library for ${plan.squadId}: one shared store "${plan.storeKey}" for ${plan.members.join(", ")}`
      : `library for ${plan.squadId}: each standing agent keeps its own isolated store (${plan.members.join(", ")}; ephemerals excluded)`,
  ];
  for (const change of plan.changes) {
    lines.push(`  set ${change.path}: ${JSON.stringify(change.before) ?? "(unset)"} -> ${JSON.stringify(change.after)}`);
  }
  if (!plan.changes.length) lines.push("  host config already matches; nothing to change");
  for (const refusal of plan.refusals) lines.push(`  refused: ${refusal.message}`);
  return lines;
}
