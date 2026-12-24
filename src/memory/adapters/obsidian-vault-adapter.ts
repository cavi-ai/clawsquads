// Obsidian Vault shared-context memory adapter: scans markdown notes, YAML frontmatter tags, and
// `[[wikilinks]]`, rejecting path traversal, and emits OpenClaw canonical search/get records.
import path from "node:path";
import { createHash } from "node:crypto";
import { memberFolder, type MemberFolder } from "../../host/member/member-folder.js";
import { createSingleFlight } from "../../util/concurrency.js";
import { extractWikilinks, frontmatterTags, parseFrontmatter } from "../../library/wiki-vault.js";
import type { SquadManifest } from "../../manifest/squad-manifest.js";
import type { CanonicalMemoryGetResult, CanonicalMemorySearchResult, MemoryAdapter, MemoryAdapterContext } from "../memory-adapter.js";
import { SquadMemoryStore } from "../sqlite-memory-store.js";
import type { MemoryStore } from "../types.js";

export type ObsidianVaultNote = {
  /** Vault-relative POSIX path (e.g. `notes/overview.md`). */
  path: string;
  title: string;
  tags: string[];
  links: string[];
  content: string;
  mtime: string;
};

export const OBSIDIAN_VAULT_ADAPTER_ID = "obsidian-vault";
const MAX_NOTE_BYTES = 512 * 1024;
const MAX_INDEX_BYTES = 32 * 1024 * 1024;
const MAX_INDEX_FILES = 5000;
const READ_BATCH = 8;

export function configuredObsidianVault(manifest: Pick<SquadManifest, "memory">): string | undefined {
  const vaultPath = manifest.memory?.vaultPath;
  return manifest.memory?.adapter === OBSIDIAN_VAULT_ADAPTER_ID && vaultPath && path.isAbsolute(vaultPath) ? vaultPath : undefined;
}

export function parseObsidianNoteMeta(raw: string, fallbackTitle: string): { title: string; tags: string[]; links: string[] } {
  const text = raw.replace(/\r\n/g, "\n");
  const { data } = parseFrontmatter(text);
  const named = typeof data.title === "string" ? data.title.trim() : "";
  const heading = named ? undefined : /^#\s+(.+)$/m.exec(text);
  return { title: named || heading?.[1]?.trim() || fallbackTitle, tags: frontmatterTags(data.tags).sort(), links: extractWikilinks(text) };
}

const visibleSegment = (name: string) => !!name && !name.startsWith(".") && name !== "node_modules";

function vaultNotePath(relPath: string): boolean {
  return !path.isAbsolute(relPath) && !relPath.includes("\\") && !relPath.includes("\0") &&
    relPath.split("/").every(visibleSegment) && /\.md$/i.test(relPath);
}

type FileStat = Awaited<ReturnType<MemberFolder["stat"]>>;
type NoteFile = { path: string; stamp: string; mtimeMs: number };
type IndexedNote = { note: ObsidianVaultNote; text: string; title: string; tags: string[]; bytes: number; root: string; stamp: string; statStamp: string };
export type ObsidianVaultSource = { vault: MemberFolder; files: NoteFile[]; revision: string };

const reads = createSingleFlight();
const index = new Map<string, IndexedNote>();
let indexBytes = 0;

function fileStamp(stat: FileStat, mtime = stat.mtimeMs): string {
  return [stat.exactIdentity?.dev ?? stat.dev, stat.exactIdentity?.ino ?? stat.ino, mtime, stat.size, stat.nlink, stat.mode, stat.uid, stat.gid].join(":");
}

function readable(stat: FileStat): boolean {
  return stat.isFile && !stat.isSymbolicLink && stat.nlink === 1 && stat.size <= MAX_NOTE_BYTES;
}

function forget(key: string) {
  const previous = index.get(key);
  if (previous) indexBytes -= previous.bytes;
  index.delete(key);
}

function copyNote({ note }: IndexedNote): ObsidianVaultNote {
  return { ...note, tags: [...note.tags], links: [...note.links] };
}

async function readIndexed(vault: MemberFolder, file: NoteFile): Promise<IndexedNote | undefined> {
  const key = path.join(vault.rootReal, file.path);
  const cached = index.get(key);
  if (cached?.root === vault.rootReal && (cached.stamp === file.stamp || cached.statStamp === file.stamp)) return cached;
  const result = await reads.run(`note:${key}\0${file.stamp}`, async () => {
    try {
      const content = await vault.readText(file.path);
      // Don't publish under a stamp observed before a concurrent replacement.
      const stat = await vault.stat(file.path);
      // fs-safe converts nanoseconds separately in list and stat, differing by a fraction of a microsecond.
      if (!readable(stat) || Math.abs(stat.mtimeMs - file.mtimeMs) > 0.0005 || fileStamp(stat, file.mtimeMs) !== file.stamp) return;
      const fallback = path.posix.basename(file.path).replace(/\.md$/i, "");
      const note = { path: file.path, content, mtime: new Date(file.mtimeMs).toISOString(), ...parseObsidianNoteMeta(content, fallback) };
      const title = note.title.toLowerCase();
      const tags = note.tags.map((tag) => tag.toLowerCase());
      const text = [title, ...tags, file.path.toLowerCase(), content.toLowerCase()].join("\n");
      const bytes = 2 * (content.length + text.length + note.links.join("").length + title.length + tags.join("").length);
      const item = { note, title, tags, text, bytes, root: vault.rootReal, stamp: file.stamp, statStamp: fileStamp(stat) };
      forget(key);
      index.set(key, item);
      indexBytes += bytes;
      while (index.size > MAX_INDEX_FILES || indexBytes > MAX_INDEX_BYTES) forget(index.keys().next().value!);
      return item;
    } catch {
      // Vanished or inaccessible leaves cannot contribute to this result.
      return;
    }
  });
  return result.value;
}

export async function openObsidianVaultNote(vaultPath: string, relPath: string): Promise<ObsidianVaultNote | undefined> {
  if (!vaultNotePath(relPath)) throw new Error("Expected a vault-relative Markdown note path");
  const vault = await memberFolder(vaultPath, { maxBytes: MAX_NOTE_BYTES });
  const stat = await vault.stat(relPath).catch(() => undefined);
  if (!stat || !readable(stat)) return;
  const row = await readIndexed(vault, { path: relPath, stamp: fileStamp(stat), mtimeMs: stat.mtimeMs });
  return row && copyNote(row);
}

/** One guarded source listing for Library and native memory. No elapsed-time freshness assumption. */
export async function obsidianVaultSource(vaultPath: string): Promise<ObsidianVaultSource> {
  return (await reads.run("vault:" + path.resolve(vaultPath), () => listSource(vaultPath))).value;
}

async function listSource(vaultPath: string): Promise<ObsidianVaultSource> {
  const vault = await memberFolder(vaultPath, { maxBytes: MAX_NOTE_BYTES });
  const files: NoteFile[] = [];
  const revision = createHash("sha256").update(vault.rootReal);
  const walk = async (dir: string): Promise<void> => {
    const entries = await vault.list(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!visibleSegment(entry.name) || entry.isSymbolicLink) continue;
      const relative = path.posix.join(dir, entry.name);
      if (entry.isDirectory) {
        await walk(relative);
        continue;
      }
      if (!readable(entry) || !vaultNotePath(relative)) continue;
      const stamp = fileStamp(entry);
      files.push({ path: relative, mtimeMs: entry.mtimeMs, stamp });
      revision.update(JSON.stringify([relative, stamp]));
    }
  };
  await walk(".");
  const present = new Map(files.map((file) => [file.path, file.stamp]));
  for (const [key, row] of index) {
    if (row.root === vault.rootReal) {
      const current = present.get(row.note.path);
      if (current !== row.stamp && current !== row.statStamp) forget(key);
    }
  }
  return { vault, files, revision: revision.digest("hex") };
}

async function* indexedNotes(source: ObsidianVaultSource, limit = Infinity, files = source.files) {
  let left = limit;
  for (let offset = 0; offset < files.length && left > 0;) {
    const batch = files.slice(offset, offset + Math.min(READ_BATCH, left));
    const notes = await Promise.all(batch.map((file) => readIndexed(source.vault, file)));
    for (const row of notes) {
      if (!row) continue;
      left--;
      yield row;
    }
    offset += batch.length;
  }
}

export async function scanObsidianVault(vaultPath: string | ObsidianVaultSource, limit = Infinity): Promise<ObsidianVaultNote[]> {
  const source = typeof vaultPath === "string" ? await obsidianVaultSource(vaultPath) : vaultPath;
  const notes: ObsidianVaultNote[] = [];
  for await (const row of indexedNotes(source, Math.floor(limit))) notes.push(copyNote(row));
  return notes;
}

export async function searchObsidianVault(
  vaultPath: string,
  query: string,
  maxResults: number = 10,
): Promise<CanonicalMemorySearchResult[]> {
  const q = query.trim().toLowerCase();
  if (!q || !(maxResults >= 1)) return [];
  const limit = Math.floor(maxResults);
  const source = await obsidianVaultSource(vaultPath);
  const terms = q.split(/\s+/).filter(Boolean);
  // Search cached rows first so a sequential scan larger than the memory bound cannot
  // evict every warm entry before it is visited. Library order stays alphabetical.
  const warm: NoteFile[] = [];
  const cold: NoteFile[] = [];
  for (const file of source.files) {
    const bucket = index.has(path.join(source.vault.rootReal, file.path)) ? warm : cold;
    bucket.push(file);
  }
  const scored: Array<{ note: ObsidianVaultNote; score: number }> = [];
  const compare = (a: typeof scored[number], b: typeof scored[number]) => b.score - a.score || a.note.path.localeCompare(b.note.path);
  for await (const { note, title, tags, text } of indexedNotes(source, Infinity, warm.concat(cold))) {
    if (!terms.every((term) => text.includes(term))) continue;
    const titleHits = terms.filter((t) => title.includes(t)).length;
    const tagHits = terms.filter((t) => tags.some((tag) => tag.includes(t))).length;
    const score = Math.min(1, 0.4 + titleHits * 0.25 + tagHits * 0.2);
    const candidate = { note, score };
    if (scored.length === limit && compare(candidate, scored[limit - 1]!) >= 0) continue;
    let low = 0;
    let high = scored.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (compare(candidate, scored[mid]!) < 0) high = mid;
      else low = mid + 1;
    }
    scored.splice(low, 0, candidate);
    if (scored.length > limit) scored.pop();
  }
  return scored.map(({ note, score }) => {
    const lines = note.content.split(/\r?\n/);
    const match = lines.find((line) => terms.some((term) => line.toLowerCase().includes(term)));
    return { path: note.path, startLine: 1, endLine: lines.length, score, snippet: (match ?? note.title).slice(0, 240), source: "obsidian-vault", corpus: "obsidian-vault" };
  });
}

export async function readObsidianNote(vaultPath: string, relPath: string): Promise<CanonicalMemoryGetResult | undefined> {
  const note = await openObsidianVaultNote(vaultPath, relPath);
  if (!note) return undefined;
  const { content } = note;
  const lineCount = Math.max(1, content.split(/\r?\n/).length);
  return {
    path: note.path,
    fromLine: 1,
    lineCount,
    content,
    corpus: "obsidian-vault",
  };
}

export const obsidianVaultMemoryAdapter: MemoryAdapter = {
  id: OBSIDIAN_VAULT_ADAPTER_ID,
  label: "Obsidian Vault",
  description: "Shared-context Obsidian markdown vault adapter supporting YAML tags, [[wikilinks]], and canonical search/get records.",
  capabilities: {
    writable: true,
    scoped: true,
    fts: true,
    canonicalCorpus: true,
    knowledgeVault: true,
  },
  createStore(ctx: MemoryAdapterContext): MemoryStore {
    return new SquadMemoryStore({ baseDir: ctx.baseDir });
  },
};
