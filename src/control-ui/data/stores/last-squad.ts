import fs from "node:fs/promises";

import { atomicWrite } from "../../../memory/fact-file.js";

/** The squad the operator last picked in the tab's switcher. The host builds the plugin frame's
 * `src` from the descriptor path alone (no `?squad=`, no hash) and sandboxes the frame without
 * `allow-same-origin`, so neither the URL nor localStorage survives a page reload: the pick lives
 * in a file in the plugin's own state dir. A missing or unreadable file means "no pick". */
export type LastSquadStore = {
  read: () => Promise<string | null>;
  write: (id: string) => Promise<void>;
};

export function createLastSquadStore(filePath: string): LastSquadStore {
  return {
    async read() {
      try {
        const parsed = JSON.parse(await fs.readFile(filePath, "utf8")) as { squad?: unknown };
        return typeof parsed.squad === "string" && parsed.squad !== "" ? parsed.squad : null;
      } catch {
        // No saved pick, or an unreadable one.
        return null;
      }
    },
    async write(id) {
      try {
        await atomicWrite(filePath, `${JSON.stringify({ squad: id })}\n`);
      } catch {
        // Best effort: a pick that cannot be saved only costs the next reload its memory.
      }
    },
  };
}
