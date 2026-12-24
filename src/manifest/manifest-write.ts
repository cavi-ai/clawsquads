// The tab edits a declaration, never a provisioned thing. Everything provisioning derives from —
// the roots, the mount, and the identity of a member that already has a package and a workspace —
// is refused here with the CLI that owns that change, so a click can never orphan a workspace.
import fs from "node:fs/promises";
import path from "node:path";
import { viaTempFile } from "../memory/fact-file.js";
import { createManifestText, manifestDigest, writeManifestText, type ManifestChange, type ManifestWriteOps } from "./squad-history.js";
import { listFirstClassMembers, parseSquadManifest, type SquadManifest } from "./squad-manifest.js";
import type { Skin } from "./skins.js";

export type ManifestEditResult = { ok: true; manifest: SquadManifest } | { ok: false; errors: string[] };

/**
 * `knownSkinIds` and `knownDashboardIds` are the skin and dashboard lists resolved for the current
 * manifest (shipped + user, each), supplied by the write path (register.ts) so this stays pure.
 * Omitted entirely — as every pre-skins/pre-dashboards call site does — each skips its check;
 * passed, an unknown `ui.skin` or `ui.dashboards` entry is refused naming every id it would have
 * accepted.
 */
export function applyManifestEdit(
  current: SquadManifest,
  proposed: unknown,
  provisionedIds: readonly string[],
  knownSkinIds?: readonly string[],
  knownDashboardIds?: readonly string[],
): ManifestEditResult {
  const parsed = parseSquadManifest(proposed);
  if (!parsed.ok) return { ok: false, errors: parsed.errors };
  const next = parsed.manifest;
  const errors: string[] = [];
  for (const key of ["sharedDir", "privateRoot", "sharedMount"] as const) {
    if (path.resolve(next[key]) !== path.resolve(current[key])) errors.push(`${key} cannot be changed from the tab`);
  }
  if (next.id !== current.id) errors.push("id cannot be changed from the tab");
  const nextIds = new Set(listFirstClassMembers(next).map((m) => m.id));
  for (const id of listFirstClassMembers(current).map((m) => m.id)) {
    if (provisionedIds.includes(id) && !nextIds.has(id)) errors.push(`${JSON.stringify(id)} is provisioned; remove it with clawsquads remove, not from the tab`);
  }
  if (knownSkinIds && next.ui?.skin !== undefined && !knownSkinIds.includes(next.ui.skin)) {
    errors.push(`ui.skin must be one of: ${knownSkinIds.join(", ")}`);
  }
  if (knownDashboardIds && next.ui?.dashboards?.some((id) => !knownDashboardIds.includes(id))) {
    errors.push(`ui.dashboards must be one of: ${knownDashboardIds.join(", ")}`);
  }
  return errors.length ? { ok: false, errors } : { ok: true, manifest: next };
}

export function formatManifest(manifest: SquadManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

type FsOps = ManifestWriteOps;

/** Replaces the manifest through the history-keeping writer; `change` names who changed it. */
export async function writeManifestAtomic(manifestPath: string, manifest: SquadManifest, change: ManifestChange = {}, ops: FsOps = fs): Promise<void> {
  await writeManifestText(manifestPath, formatManifest(manifest), change, ops);
}

/** The digest of the text `writeManifestAtomic` and `createManifestAtomic` put on disk for this manifest. */
export function savedManifestDigest(manifest: SquadManifest): string {
  return manifestDigest(formatManifest(manifest));
}

/** Creates the manifest with its first history entry; throws `ManifestExistsError` when one is already there. */
export async function createManifestAtomic(manifestPath: string, manifest: SquadManifest, change: ManifestChange = {}): Promise<void> {
  await createManifestText(manifestPath, formatManifest(manifest), change);
}

type SkinFsOps = FsOps & { mkdir: typeof fs.mkdir; readFile?: typeof fs.readFile };

/**
 * Writes one custom skin into `skinsDir` (resolveSkinsUserDir's directory) as `<id>.json` —
 * through the temp-file step writeManifestAtomic uses, creating the directory first since a
 * squad's user skins directory may not exist yet. The caller (register.ts)
 * validates the draft with `skinSchema` BEFORE calling this; this function never validates, and
 * writes nothing if `ops.writeFile` throws.
 */
export async function writeSkinAtomic(skinsDir: string, skin: Skin, ops: SkinFsOps = fs): Promise<() => Promise<void>> {
  await ops.mkdir(skinsDir, { recursive: true });
  const target = path.join(skinsDir, `${skin.id}.json`);
  const read = () => (ops.readFile ?? fs.readFile)(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  const write = (contents: Buffer) => viaTempFile(target, contents, (tmp) => ops.rename(tmp, target), { ops });
  const previous = await read();
  const draft = Buffer.from(`${JSON.stringify(skin, null, 2)}\n`);
  await write(draft);
  return async () => {
    if (!(await read())?.equals(draft)) return;
    if (previous) await write(previous);
    else await ops.rm(target, { force: true });
  };
}
