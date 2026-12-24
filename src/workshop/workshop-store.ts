// The suggestions an operator discarded, per squad, so they stay out of the Workshop.
import path from "node:path";

import type { ClawsquadsPluginConfig } from "../config.js";
import { readJsonState } from "../fs-probe.js";
import { resolveLedgerPath } from "../ledger/store.js";
import { atomicWrite, withWriteLock } from "../memory/fact-file.js";

/** The newest ids kept per squad; older ones drop off. */
export const DISCARDED_MAX = 200;
const ITEM_ID_MAX = 200;
const SQUAD_ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;

export type WorkshopStore = {
  /** Oldest first. A missing or unparseable file reads as none. */
  discarded: (squadId: string) => Promise<string[]>;
  /** Records one suggestion id; false when the squad id or the item id is not one this store keeps,
   * or when the saved list cannot be read: that file is left as it is. */
  discard: (squadId: string, itemId: string) => Promise<boolean>;
};

/** `workshop/` beside the ledger, like the pending workflow proposals. */
export function resolveWorkshopDir(config: Pick<ClawsquadsPluginConfig, "ledgerPath">): string {
  return path.join(path.dirname(resolveLedgerPath({ ledgerPath: config.ledgerPath })), "workshop");
}

export function createWorkshopStore(dir: string): WorkshopStore {
  const fileFor = (squadId: string): string | undefined =>
    SQUAD_ID_RE.test(squadId) ? path.join(dir, `${squadId}.json`) : undefined;

  /** Nothing when the file is there but is not a list this store wrote: a rewrite would lose it. */
  const read = async (file: string, mode: "list" | "write"): Promise<string[] | undefined> => {
    const saved = await readJsonState(file);
    if (saved.state === "missing") return [];
    const discarded = saved.state === "ok" ? (saved.value as { discarded?: unknown } | null)?.discarded : undefined;
    if (!Array.isArray(discarded)) return mode === "list" ? [] : undefined;
    const ids = discarded.filter((id): id is string => typeof id === "string");
    return mode === "write" && ids.length !== discarded.length ? undefined : ids;
  };

  return {
    async discarded(squadId) {
      const file = fileFor(squadId);
      return file ? ((await read(file, "list")) ?? []) : [];
    },
    async discard(squadId, itemId) {
      const file = fileFor(squadId);
      if (!file || !itemId || itemId.length > ITEM_ID_MAX) return false;
      return withWriteLock(file, async () => {
        const saved = await read(file, "write");
        if (!saved) return false;
        const kept = saved.filter((id) => id !== itemId);
        await atomicWrite(file, `${JSON.stringify({ discarded: [...kept, itemId].slice(-DISCARDED_MAX) }, null, 2)}\n`);
        return true;
      });
    },
  };
}
