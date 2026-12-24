// Plugin config. Deliberately tiny: the squad manifest owns squad shape, so plugin config only
// needs to say which manifest to use.
import path from "node:path";

import { resolveStateDir } from "../api.js";
import { asRecord, trimmedString } from "./values.js";

export const CLAWSQUADS_PLUGIN_ID = "clawsquads";

export const WORKSHOP_MODES = ["propose", "auto"] as const;
export type WorkshopMode = (typeof WORKSHOP_MODES)[number];

export type ClawsquadsPluginConfig = {
  /** Path to the squad manifest this install manages. */
  manifestPath?: string;
  /**
   * Where this squad's memory tree lives. Defaults to `<privateRoot>/.memory`, which is on the
   * host and inside no member's sandbox mount.
   */
  memoryDir?: string;
  /**
   * Path to the ledger's SQLite file. Defaults to `<state dir>/clawsquads/ledger.sqlite` — see
   * `resolveLedgerPath` in `src/ledger/store.ts`.
   */
  ledgerPath?: string;
  /**
   * The squads home: every `<squadsDir>/<id>/squad.json` is a squad this install serves. Defaults
   * to `<state dir>/squads`.
   */
  squadsDir?: string;
  /**
   * In `propose` mode only coordinators can save workflows directly. In `auto` mode all standing
   * members can. Removing an approval still requires the operator.
   */
  workshop?: { mode?: WorkshopMode };
};

function workshopMode(value: unknown): WorkshopMode | undefined {
  const mode = asRecord(value)?.mode;
  return WORKSHOP_MODES.find((known) => known === mode);
}

export function resolveClawsquadsPluginConfig(raw: unknown): ClawsquadsPluginConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const record = raw as Record<string, unknown>;
  return {
    ...(trimmedString(record.manifestPath)
      ? { manifestPath: trimmedString(record.manifestPath)! }
      : {}),
    ...(trimmedString(record.memoryDir) ? { memoryDir: trimmedString(record.memoryDir)! } : {}),
    ...(trimmedString(record.ledgerPath) ? { ledgerPath: trimmedString(record.ledgerPath)! } : {}),
    ...(trimmedString(record.squadsDir) ? { squadsDir: trimmedString(record.squadsDir)! } : {}),
    ...(workshopMode(record.workshop) ? { workshop: { mode: workshopMode(record.workshop)! } } : {}),
  };
}

/** `propose` unless the config says `auto`. */
export function resolveWorkshopMode(config: Pick<ClawsquadsPluginConfig, "workshop">): WorkshopMode {
  return config.workshop?.mode ?? "propose";
}

/** The squads home, absolute. */
export function resolveSquadsDir(config: Pick<ClawsquadsPluginConfig, "squadsDir">): string {
  return path.resolve(config.squadsDir ?? path.join(resolveStateDir(), "squads"));
}
