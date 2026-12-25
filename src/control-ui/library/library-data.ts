// The read-only snapshot behind the LIBRARY view: every scope's facts, the shared directory's
// top-level entries, the squad's slice of the wiki vault, and the orbital layout that draws them.
// The wiki reader is injected — this module never imports wiki-vault.ts directly — so the snapshot
// still builds (with `wiki.ok === false`) when the vault is absent, unreadable, or slow.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import type { Dirent, Stats } from "node:fs";
import { readFile as fsReadFile, readdir as fsReaddir, stat as fsStat } from "node:fs/promises";
import path from "node:path";
import { FsSafeError } from "openclaw/plugin-sdk/security-runtime";

import { resolveClipExtensionDir } from "../../clip/extension-dir.js";
import { clipSummary, readClipNote, type ClipSummary } from "../../clip/note.js";
import { CLIP_READER_MAX_BYTES } from "../../clip/storage.js";
import { outputNames } from "../../workflow/artifacts.js";
import { memberFolder } from "../../host/member/member-folder.js";
import { factId } from "../../memory/fact-file.js";
import { parseFacts } from "../../memory/fact-format.js";
import { factsFilePath } from "../../memory/paths.js";
import type { MemoryScope } from "../../memory/types.js";
import { resolveMemberScope, resolveSquadMemoryDir } from "../../squad/squad-memory.js";
import { listFirstClassMembers, type SquadManifest } from "../../manifest/squad-manifest.js";
import { resolveMemoryAdapterId } from "../../memory/adapters/index.js";
import { configuredObsidianVault, OBSIDIAN_VAULT_ADAPTER_ID, obsidianVaultSource, type ObsidianVaultSource } from "../../memory/adapters/obsidian-vault-adapter.js";
import type { LiveSource } from "../data/live-data.js";
import { layoutLibrarySpace, type LibrarySpace } from "./library-space.js";
import { readObsidianLibrary } from "./obsidian-library.js";
import type { Failure } from "../../values.js";

export type WikiPageKind = "source" | "entity" | "concept" | "synthesis" | "report";
/** One wiki page in the squad's slice. `path` is relative to the configured wiki root. */
export type LibraryPage = {
  id: string;
  path: string;
  vaultAgentId?: string;
  title: string;
  kind: WikiPageKind;
  agentIds: string[];
  sourceIds: string[];
  links: string[];
  tags?: string[];
  updatedAt?: string;
  status?: string;
  provenance?: string;
};
export type LibraryWiki = {
  vaultPath: string;
  scope: "global" | "agent";
  mode: string;
  pages: LibraryPage[];
  total: number;
  shown: number;
  skipped: number;
  agents: Record<string, number>;
};
export type LibraryFact = { id: string; text: string; tags: string[]; source?: string; createdAt?: string; updatedAt?: string; adopted: boolean };
export type LibraryScope = { label: string; scope: MemoryScope; facts: LibraryFact[]; error?: string };
export type LibrarySharedFile = { name: string; path: string; kind: "file" | "dir"; bytes: number; mtime: string; hidden: boolean; clip?: ClipSummary };
/** The newest clip notes one snapshot lists. */
export const LIBRARY_CLIPS_MAX = 500;
export type LibrarySnapshot = {
  at: number;
  squad: string;
  memoryAdapter?: string;
  vaultPath?: string;
  /** Where this install keeps the ClawClip browser extension, when it ships one. */
  clipExtensionDir?: string;
  tags?: Array<{ tag: string; count: number }>;
  backlinks?: Record<string, string[]>;
  memory: { dir: string; scopes: LibraryScope[] };
  shared: { dir: string; files: LibrarySharedFile[]; clips: { shown: number; total: number }; reason?: string };
  wiki: LiveSource<LibraryWiki>;
  space: LibrarySpace;
};

export type WikiReader = (agentIds: string[]) => Promise<LiveSource<LibraryWiki>>;

type ReadFileFn = (p: string, enc: "utf8") => Promise<string>;
type ReaddirFn = typeof fsReaddir;
type StatFn = typeof fsStat;

export type BuildLibraryOptions = {
  manifest: SquadManifest;
  obsidian?: ObsidianVaultSource | null;
  /** Operator override for the memory tree; same meaning as panel-data's memoryDir. */
  memoryDir?: string;
  /** Injected; the controller wires wiki-vault.ts here so this module never imports it. */
  readWiki: WikiReader;
  now?: () => number;
  fs?: { readFile?: ReadFileFn; readdir?: ReaddirFn; stat?: StatFn };
};

export const LIBRARY_TTL_MS = 60_000;

/** A missing scope file is `facts: []`, not an error — same rule panel-data's countScopeFacts
 * follows. Any other read error (a directory sitting where the file should be, a permission
 * denial) is surfaced instead of hidden, since it is not "no memory yet". */
async function readScopeFacts(memoryDir: string, scope: MemoryScope, readFileFn: ReadFileFn): Promise<{ facts: LibraryFact[]; error?: string }> {
  let raw: string;
  try {
    raw = await readFileFn(factsFilePath(memoryDir, scope), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return { facts: [] };
    return { facts: [], error: formatErrorMessage(error) };
  }
  const facts: LibraryFact[] = parseFacts(raw).map((f) => ({
    id: f.id ?? factId(f.text, scope),
    text: f.text,
    tags: f.tags ? [...f.tags] : [],
    ...(f.source !== undefined ? { source: f.source } : {}),
    ...(f.createdAt !== undefined ? { createdAt: f.createdAt } : {}),
    ...(f.updatedAt !== undefined ? { updatedAt: f.updatedAt } : {}),
    adopted: f.adopted,
  }));
  return { facts };
}

/** Squad scope, then each domain, then each member scope (coordinator and specialists alike) — the same order
 * panel-data's countScopes produces, so the two never disagree about what a squad's scopes are. */
async function buildScopes(manifest: SquadManifest, memoryDir: string, readFileFn: ReadFileFn): Promise<LibraryScope[]> {
  const scopes: LibraryScope[] = [];
  const squad = await readScopeFacts(memoryDir, {}, readFileFn);
  scopes.push({ label: "squad", scope: {}, facts: squad.facts, ...(squad.error ? { error: squad.error } : {}) });

  const members = listFirstClassMembers(manifest);
  const domains = [...new Set(members.map((m) => m.domain).filter((d): d is string => Boolean(d)))];
  for (const domain of domains) {
    const r = await readScopeFacts(memoryDir, { domain }, readFileFn);
    scopes.push({ label: domain, scope: { domain }, facts: r.facts, ...(r.error ? { error: r.error } : {}) });
  }

  for (const member of members) {
    const resolved = resolveMemberScope(manifest, member.id);
    if (!resolved.ok) continue;
    const r = await readScopeFacts(memoryDir, resolved.scope, readFileFn);
    scopes.push({ label: resolved.label, scope: resolved.scope, facts: r.facts, ...(r.error ? { error: r.error } : {}) });
  }
  return scopes;
}

/** Top-level entries and the clip notes from the shared directory. A missing or unreadable
 * directory degrades to `files: []` plus a reason, the same shape `wiki` degrades to. */
async function buildSharedFiles(
  dir: string,
  outputs: ReadonlySet<string>,
  fns: { readdir: ReaddirFn; stat: StatFn },
): Promise<{ files: LibrarySharedFile[]; clips: { shown: number; total: number }; reason?: string }> {
  const clips = { shown: 0, total: 0 };
  let entries: Dirent[];
  try {
    entries = (await fns.readdir(dir, { withFileTypes: true })) as Dirent[];
  } catch (error) {
    return { files: [], clips, reason: formatErrorMessage(error) };
  }

  const files: LibrarySharedFile[] = [];
  // Only fetch metadata here. The scoped reader loads bytes when the operator opens a file.
  for (let offset = 0; offset < entries.length; offset += 8) {
    await Promise.all(entries.slice(offset, offset + 8).map(async (entry) => {
      if (entry.isSymbolicLink()) return;
      const name = entry.name;
      const full = path.join(dir, name);
      let st: Stats;
      try {
        st = await fns.stat(full);
      } catch {
        return;
      }
      files.push({
        name,
        path: full,
        kind: st.isDirectory() ? "dir" : "file",
        bytes: st.size,
        mtime: st.mtime.toISOString(),
        hidden: name.startsWith("."),
      });
    }));
  }

  // The Markdown notes under <sharedDir>/clips/, newest first, each with what its front matter says of the clip.
  try {
    const shared = await openSharedRoot(dir);
    const clipEntries = entries.some((entry) => entry.name === "clips" && entry.isDirectory())
      ? await shared.list("clips", { withFileTypes: true })
      : [];
    const notes = clipEntries
      .filter((entry) => entry.isFile && !entry.isSymbolicLink && !entry.name.startsWith(".") && entry.name.endsWith(".md"))
      .sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
    const latest = notes.slice(0, LIBRARY_CLIPS_MAX);
    clips.total = notes.length;
    clips.shown = latest.length;
    for (let offset = 0; offset < latest.length; offset += 8) {
      await Promise.all(latest.slice(offset, offset + 8).map(async (entry) => {
        const relative = `clips/${entry.name}`;
        // A note that cannot be read still lists; opening it gives the reason.
        const note = await shared.readText(relative, { maxBytes: CLIP_READER_MAX_BYTES }).then(readClipNote, () => undefined);
        files.push({
          name: relative,
          path: path.join(dir, relative),
          kind: "file",
          bytes: entry.size,
          mtime: new Date(entry.mtimeMs).toISOString(),
          hidden: false,
          ...(note ? { clip: clipSummary(note) } : {}),
        });
      }));
    }
  } catch {
    // No clips/ directory is normal for a squad nobody has clipped to.
  }

  const folders = new Set([...outputs].filter((name) => name.includes("/") && !name.startsWith("clips/")).map((name) => path.posix.dirname(name)));
  if (folders.size) {
    const shared = await openSharedRoot(dir);
    for (const folder of folders) {
      // Undelivered folders are expected. Never traverse a tree to discover unrelated files.
      const children = await shared.list(folder, { withFileTypes: true }).catch(() => []);
      for (const child of children) {
        const name = folder + "/" + child.name;
        if (!child.isFile || child.isSymbolicLink || !outputs.has(name)) continue;
        files.push({ name, path: path.join(dir, name), kind: "file", bytes: child.size, mtime: new Date(child.mtimeMs).toISOString(), hidden: false });
      }
    }
  }
  files.sort((a, b) => (a.hidden === b.hidden ? a.name.localeCompare(b.name) : a.hidden ? 1 : -1));
  return { files, clips };
}

/** Assemble the LIBRARY snapshot. Read-only, like buildPanelSnapshot: it reads files and calls the
 * injected wiki reader, it never writes. */
export async function buildLibrarySnapshot(o: BuildLibraryOptions): Promise<LibrarySnapshot> {
  const manifest = o.manifest;
  const now = o.now ?? Date.now;
  const readFileFn: ReadFileFn = o.fs?.readFile ?? ((p, enc) => fsReadFile(p, enc));
  const readdirFn = o.fs?.readdir ?? fsReaddir;
  const statFn = o.fs?.stat ?? fsStat;

  const memoryDir = resolveSquadMemoryDir(manifest, o.memoryDir);
  const agentIds = listFirstClassMembers(manifest).map((m) => m.id);
  const memoryAdapter = resolveMemoryAdapterId(manifest);
  const [scopes, shared, wiki] = await Promise.all([
    buildScopes(manifest, memoryDir, readFileFn),
    buildSharedFiles(manifest.sharedDir, outputNames(manifest), { readdir: readdirFn, stat: statFn }),
    memoryAdapter === OBSIDIAN_VAULT_ADAPTER_ID ? readObsidianLibrary(manifest, now, o.obsidian) : o.readWiki(agentIds),
  ]);
  const tagCounts = new Map<string, number>();
  for (const scope of scopes) {
    for (const fact of scope.facts) {
      for (const tag of fact.tags) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
    }
  }
  for (const file of shared.files) {
    for (const tag of file.clip?.tags ?? []) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
  }
  const backlinks: Record<string, string[]> = {};
  if (wiki.ok) {
    const byTarget = new Map<string, string>();
    const targetKey = (page: LibraryPage, target: string) => `${page.vaultAgentId ?? ""}\0${target.toLowerCase()}`;
    for (const page of wiki.data.pages) {
      for (const tag of page.tags ?? []) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
      const localPath = page.vaultAgentId ? page.path.slice(page.vaultAgentId.length + 1) : page.path;
      byTarget.set(targetKey(page, page.title), page.path);
      byTarget.set(targetKey(page, localPath), page.path);
      byTarget.set(targetKey(page, localPath.replace(/\.md$/i, "")), page.path);
      byTarget.set(targetKey(page, localPath.replace(/\.md$/i, "").split("/").pop() ?? ""), page.path);
    }
    for (const page of wiki.data.pages) {
      for (const link of page.links) {
        const resolved = byTarget.get(targetKey(page, link));
        if (!resolved || resolved === page.path) continue;
        backlinks[resolved] ??= [];
        if (!backlinks[resolved]!.includes(page.path)) backlinks[resolved]!.push(page.path);
      }
    }
  }
  const tags = [...tagCounts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
    .slice(0, 24);
  const vaultPath = wiki.ok ? wiki.data.vaultPath : undefined;
  const clipExtensionDir = resolveClipExtensionDir();

  const space = layoutLibrarySpace({
    manifest,
    scopes,
    pages: wiki.ok ? wiki.data.pages : [],
    sharedFiles: shared.files.length,
  });

  return {
    at: now(),
    squad: manifest.id,
    memoryAdapter,
    ...(vaultPath ? { vaultPath } : {}),
    ...(clipExtensionDir ? { clipExtensionDir } : {}),
    tags,
    backlinks,
    memory: { dir: memoryDir, scopes },
    shared: { dir: manifest.sharedDir, files: shared.files, clips: shared.clips, ...(shared.reason !== undefined ? { reason: shared.reason } : {}) },
    wiki,
    space,
  };
}

/** Concurrent readers share the listing and build. The TTL cannot outlive a vault revision. */
export function createLibraryCache(
  ttlMs: number,
  build: (m: SquadManifest, obsidian?: ObsidianVaultSource | null) => Promise<LibrarySnapshot>,
  now: () => number = Date.now,
): ((m: SquadManifest) => Promise<LibrarySnapshot>) & { expire: (m: SquadManifest) => void } {
  type Entry = { at: number; pending: Promise<LibrarySnapshot>; vault?: string; revision?: string };
  const entries = new Map<string, Entry>();
  const get = (manifest: SquadManifest): Promise<LibrarySnapshot> => {
    const vault = configuredObsidianVault(manifest);
    const hit = entries.get(manifest.id);
    if (hit && hit.vault === vault && (hit.at === Infinity || (!vault && now() - hit.at < ttlMs))) return hit.pending;
    const listing = vault ? obsidianVaultSource(vault).catch(() => null) : Promise.resolve(undefined);
    const pending = listing.then(async (source) => {
      entry.revision = source?.revision;
      if (source && hit?.vault === vault && hit?.revision === source.revision && now() - hit.at < ttlMs) {
        entry.at = hit.at;
        return hit.pending;
      }
      const value = await build(manifest, source);
      entry.at = now();
      return value;
    });
    const entry: Entry = { at: Infinity, pending, vault };
    entries.set(manifest.id, entry);
    void pending.catch(() => { if (entries.get(manifest.id) === entry) entries.delete(manifest.id); });
    return pending;
  };
  return Object.assign(get, {
    expire: (manifest: SquadManifest): void => {
      entries.delete(manifest.id);
    },
  });
}

/** A clip note comes back as its text without the front matter, with `clip` holding what the front matter says. */
export type SharedFileRead = { ok: true; name: string; body: string; clip?: ClipSummary } | (Failure & { name: string });

/** The largest shared file the LIBRARY reader will show. */
export const SHARED_FILE_MAX_BYTES = 256 * 1024;

function openSharedRoot(sharedDir: string) {
  return memberFolder(sharedDir, { maxBytes: SHARED_FILE_MAX_BYTES });
}

/** One file directly inside the squad's shared dir or under `clips/` (ClawClip), as text, for the
 * LIBRARY reader. Only a plain name, clip or declared output resolves. Symlinks and traversal are
 * refused, realpath stays strictly inside `sharedDir`, and a file that is too large or carries a NUL
 * byte in its first 8 KB (not text) comes back with the reason. */
export async function readSharedFile(sharedDir: string, name: string, manifest?: SquadManifest): Promise<SharedFileRead> {
  const parts = name.split("/");
  const isTopLevel = parts.length === 1 && name !== "." && name !== "..";
  const isClip = parts.length === 2 && parts[0] === "clips" && parts[1].endsWith(".md") && !parts[1].startsWith(".");
  const declared = manifest && manifest.sharedDir === sharedDir && outputNames(manifest).has(name);
  if (!name || name.includes("\\") || name.includes("\0") || (!isTopLevel && !isClip && !declared)) {
    return { ok: false, name, errors: ["only a file directly inside the shared dir can be opened"] };
  }
  let bytes: Buffer;
  try {
    const shared = await openSharedRoot(sharedDir);
    bytes = await shared.readBytes(name, isClip ? { maxBytes: CLIP_READER_MAX_BYTES } : undefined);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    let reason = `${name} could not be read from the shared dir`;
    if (code === "ENOENT" || code === "not-found") reason = `${name} does not exist in the shared dir`;
    if (error instanceof FsSafeError) {
      if (error.code === "not-file" || error.code === "symlink") reason = `${name} is not a file`;
      if (error.code === "too-large") reason = `${name} is larger than ${isClip ? "4 MB" : "256 KB"}`;
    }
    return { ok: false, name, errors: [reason] };
  }
  if (bytes.subarray(0, 8192).includes(0)) return { ok: false, name, errors: [`${name} is not a text file`] };
  const body = bytes.toString("utf8");
  const note = isClip ? readClipNote(body) : undefined;
  return note ? { ok: true, name, body: note.body, clip: clipSummary(note) } : { ok: true, name, body };
}
