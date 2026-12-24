// The squad side of a ledger stamp: the version, digest and revision of the manifest on disk, all
// from one read of it, as the manifest history names them.
import { readManifestRevision } from "../manifest/squad-history.js";
import { parseSquadManifest } from "../manifest/squad-manifest.js";
import type { SquadStamp } from "./ledger-types.js";

/** Undefined when the manifest is not there, cannot be read or does not validate: the stamp then carries no squad. */
export async function readSquadStamp(manifestPath: string): Promise<{ squad: SquadStamp; changedAt: number } | undefined> {
  try {
    const current = await readManifestRevision(manifestPath);
    if (!current) return undefined;
    const checked = parseSquadManifest(JSON.parse(current.text));
    return checked.ok
      ? { squad: { version: checked.manifest.version, digest: current.digest, rev: current.rev }, changedAt: Date.parse(current.at) }
      : undefined;
  } catch {
    // An unreadable manifest stamps without a squad.
    return undefined;
  }
}
