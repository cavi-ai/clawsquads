// Writes a clip and its media under <sharedDir>/clips; every file lands by temp file then rename.

import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { FsSafeError } from "openclaw/plugin-sdk/security-runtime";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { memberFolder, type MemberFolder } from "../host/member/member-folder.js";
import { listFirstClassMembers, type SquadManifest } from "../manifest/squad-manifest.js";
import { createKeyedMutex } from "../util/concurrency.js";
import { clipHasher, slugify, type Clip } from "./markdown.js";
import { buildClipDocument, readClipNote } from "./note.js";
import { canonicalizeClipUrl, isClipLibrarian } from "./sanitize-and-route.js";
import { failureText, type Failure } from "../values.js";

export type WriteClipResult = { path: string; relPath: string; existing: boolean; mediaSaved: number };
export type ClipAssign = (manifest: SquadManifest, member: string, task: string, notes: string, idempotencyKey: string, reconcile: boolean) => Promise<{ ok: true; cardId: string } | Failure>;
export const CLIP_READER_MAX_BYTES = 4 * 1024 * 1024;
/** The url and content hash of each clip file, by file name, so a save does not read every clip to find a duplicate. */
const CLIP_INDEX_PATH = "clips/.index.json";
const pendingWrites = createKeyedMutex();
const assigning = new Set<string>();

type SharedRoot = MemberFolder;
type ClipKey = { url: string; hash: string };
type ConfirmedClip = ClipKey & { media: string[] };
type IndexedClip = ClipKey & { stamp: string };
type ClipFileStat = Awaited<ReturnType<SharedRoot["stat"]>>;
/** A file under clips/ that is not a clip; it matches no save. */
const NOT_A_CLIP: ConfirmedClip = { url: "", hash: "", media: [] };

/** Only a note this writer saved carries a hash; any other note under clips/ matches no save. */
function clipKeyOf(document: string): ConfirmedClip | null {
  const note = readClipNote(document);
  return note?.hash ? { url: note.source, hash: note.hash, media: note.media ?? [] } : null;
}

function clipStamp(stat: ClipFileStat): string {
  return [stat.exactIdentity?.dev ?? stat.dev, stat.exactIdentity?.ino ?? stat.ino, stat.mtimeMs, stat.size, stat.nlink].join(":");
}

// A guarded stat after writing and a later directory listing round nanoseconds differently.
function sameClipStamp(previous: string | undefined, current: string): boolean {
  if (previous === current) return true;
  if (!previous) return false;
  const first = previous.split(":");
  const next = current.split(":");
  return first.length === next.length && next.every((part, i) => i === 2
    ? Math.abs(Number(part) - Number(first[i])) <= 0.0005
    : part === first[i]);
}

async function readClipKey(shared: SharedRoot, name: string): Promise<ConfirmedClip | undefined> {
  const document = await shared.readText(`clips/${name}`, { maxBytes: CLIP_READER_MAX_BYTES }).catch(() => undefined);
  return document === undefined ? undefined : clipKeyOf(document) ?? NOT_A_CLIP;
}

/** Reuses the header only while the corresponding clip file is unchanged. */
async function loadClipIndex(shared: SharedRoot, files: Array<ClipFileStat & { name: string }>): Promise<{ clips: Map<string, IndexedClip>; changed: boolean }> {
  const clips = new Map<string, IndexedClip>();
  let changed = false;
  try {
    const stored = (JSON.parse(await shared.readText(CLIP_INDEX_PATH, { maxBytes: CLIP_READER_MAX_BYTES })) as { clips?: unknown }).clips;
    for (const [name, key] of Object.entries(stored && typeof stored === "object" ? stored : {})) {
      const { url, hash, stamp } = (key ?? {}) as Partial<IndexedClip>;
      if (typeof url === "string" && typeof hash === "string" && typeof stamp === "string") clips.set(name, { url, hash, stamp });
    }
  } catch {
    // No index yet, or one that does not parse: every clip file is read below and the index is written again.
    changed = true;
  }
  const present = new Set(files.map((file) => file.name));
  for (const name of [...clips.keys()]) {
    if (present.has(name)) continue;
    clips.delete(name);
    changed = true;
  }
  for (const file of files) {
    const stamp = clipStamp(file);
    if (sameClipStamp(clips.get(file.name)?.stamp, stamp)) continue;
    const key = await readClipKey(shared, file.name);
    if (key) clips.set(file.name, { url: key.url, hash: key.hash, stamp });
    else clips.delete(file.name);
    changed = true;
  }
  return { clips, changed };
}

/** Opens the shared folder on disk, creating it on first use. */
async function openSharedFolder(dir: string): Promise<MemberFolder> {
  await fs.mkdir(dir, { recursive: true });
  return memberFolder(dir);
}

/** Serialize the extension and panel writers for a shared root. */
export async function writeClip(sharedDir: string, clip: Clip, now: Date, openRoot: (dir: string) => Promise<MemberFolder> = openSharedFolder): Promise<WriteClipResult> {
  const sharedPath = path.resolve(sharedDir);
  const shared = await openRoot(sharedPath);
  return pendingWrites.runExclusive(shared.rootReal, () => writeClipInRoot(shared, clip, now));
}

async function writeClipInRoot(shared: SharedRoot, clip: Clip, now: Date, prepareIngest?: (hash: string, existing: boolean) => Promise<void>): Promise<WriteClipResult> {
  await shared.mkdir("clips");
  const entries = await shared.list("clips", { withFileTypes: true });
  const hashFor = clipHasher(clip);
  const hash = hashFor();
  const url = canonicalizeClipUrl(clip.url);
  const media = clip.media.map((item) => item.url.trim());
  const hashesByUrl = new Map<string, Set<string>>();
  const matches = (key: ClipKey) => {
    if (canonicalizeClipUrl(key.url) !== url) return false;
    let hashes = hashesByUrl.get(key.url);
    if (!hashes) {
      hashes = new Set([key.url === clip.url ? hash : hashFor(key.url)]);
      if (media.length) hashes.add(hashFor(key.url, undefined, "legacy"));
      if (clip.legacyText) {
        hashes.add(hashFor(key.url, clip.legacyText));
        if (media.length) hashes.add(hashFor(key.url, clip.legacyText, "legacy"));
      }
      hashesByUrl.set(key.url, hashes);
    }
    return hashes.has(key.hash);
  };
  const files = entries.filter((entry) => entry.isFile && !entry.isSymbolicLink && entry.name.endsWith(".md"));
  const index = await loadClipIndex(shared, files);
  // The index only makes the next save faster, so a save never fails on it.
  const saveIndex = () => shared.write(CLIP_INDEX_PATH, `${JSON.stringify({ clips: Object.fromEntries(index.clips) })}\n`).catch(() => undefined);
  for (const [name, key] of index.clips) {
    if (!matches(key)) continue;
    // Older hashes omit media. Confirm the saved URL list before deduplicating either format.
    const current = await readClipKey(shared, name);
    if (current && matches(current)) {
      if (current.media.length !== media.length || current.media.some((link, i) => link !== media[i])) continue;
      await prepareIngest?.(current.hash, true);
      if (index.changed) await saveIndex();
      const relPath = `clips/${name}`;
      return { path: path.join(shared.rootDir, relPath), relPath, existing: true, mediaSaved: 0 };
    }
    index.clips.delete(name);
    index.changed = true;
  }

  const stem = `${now.toISOString().slice(0, 10)}-${slugify(clip.title)}`;
  const used = new Set(entries.map((entry) => entry.name));
  let slug = stem;
  for (let n = 2; used.has(`${slug}.md`); n += 1) slug = `${stem}-${n}`;

  const relPath = `clips/${slug}.md`;
  const document = buildClipDocument(clip, now.toISOString(), hash, `media/${slug}`);
  if (Buffer.byteLength(document) > CLIP_READER_MAX_BYTES) throw new Error("clip document is larger than 4 MB");
  for (const file of clip.files) {
    const mediaDir = `clips/media/${slug}`;
    const target = path.posix.join(mediaDir, file.name);
    if (path.posix.dirname(target) !== mediaDir) throw new Error(`invalid clip attachment name: ${file.name}`);
    await shared.write(target, file.data, { mkdir: true });
  }
  await prepareIngest?.(hash, false);
  await shared.write(relPath, document, { overwrite: false });
  const savedFile = await shared.stat(relPath).catch(() => undefined);
  if (savedFile) index.clips.set(`${slug}.md`, { url: clip.url, hash, stamp: clipStamp(savedFile) });
  await saveIndex();
  return { path: path.join(shared.rootDir, relPath), relPath, existing: false, mediaSaved: clip.files.length };
}

export type ClipRoutingHint = { squadId: string; leadId: string; domain?: string };

export async function saveClip(
  manifest: SquadManifest,
  clip: Clip,
  now: Date,
  assign: ClipAssign,
  onWritten?: (manifest: SquadManifest) => void,
  routingHint?: ClipRoutingHint,
): Promise<WriteClipResult & { card: { id: string; member: string } | null; cardReason?: string }> {
  const shared = await openSharedFolder(path.resolve(manifest.sharedDir));
  let pending: { marker: string; key: string; reconcile: boolean } | undefined;
  // Persist intent before publishing the note. The clip index is disposable and may be rebuilt.
  const prepare = async (hash: string, existing: boolean) => {
    const digest = createHash("sha256").update(JSON.stringify([manifest.id, hash])).digest("hex");
    const key = `clawsquads:clip:${digest}`;
    if (assigning.has(key)) return;
    const marker = `clips/.ingest/${digest}`;
    let reconcile = existing;
    try {
      if (existing) {
        const stat = await shared.stat(marker);
        if (!stat.isFile || stat.isSymbolicLink || stat.nlink !== 1) return;
      } else {
        await shared.write(marker, "pending\n", { mkdir: true, overwrite: false });
      }
    } catch (error) {
      if (error instanceof FsSafeError && existing && error.code === "not-found") return;
      if (!(error instanceof FsSafeError && !existing && error.code === "already-exists")) throw error;
      reconcile = true;
    }
    pending = { marker, key, reconcile };
  };
  const written = await pendingWrites.runExclusive(shared.rootReal, async () => {
    const result = await writeClipInRoot(shared, clip, now, clip.ingest ? prepare : undefined);
    if (pending) assigning.add(pending.key);
    return result;
  });
  try {
    if (!written.existing) onWritten?.(manifest);
    if (!pending) return { ...written, card: null };
    const member = (listFirstClassMembers(manifest).find(isClipLibrarian) ?? manifest.coordinator).id;
    const mounted = `${manifest.sharedMount.replace(/\/+$/, "")}/${written.relPath}`;
    const noteLines = [`Clip saved at ${mounted}`, `Source: ${clip.url}`];
    if (clip.sourceKind) noteLines.push(`Source kind: ${clip.sourceKind}`);
    if (routingHint) {
      noteLines.push(
        `Suggested domain lead: ${routingHint.squadId}/${routingHint.leadId}${routingHint.domain ? ` (${routingHint.domain})` : ""}`,
      );
    }
    const result = await assign(manifest, member, `Ingest clip: ${clip.title}`, noteLines.join("\n"), pending.key, pending.reconcile);
    if (!result.ok) return { ...written, card: null, cardReason: failureText(result) };
    // An unremovable marker is safe: the next attempt checks Workboard for this exact key.
    await shared.remove(pending.marker).catch(() => undefined);
    return { ...written, card: { id: result.cardId, member } };
  } catch (error) {
    return { ...written, card: null, cardReason: formatErrorMessage(error) };
  } finally {
    if (pending) assigning.delete(pending.key);
  }
}
