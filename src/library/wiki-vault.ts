// Reads the memory-wiki extension's compiled vault directly off disk. Never the `wiki` CLI and
// never a `wiki.*` gateway method — both trigger a bridge import + compile on the live vault on
// every call (verified 2026-09-10). This module is the plugin's only touchpoint with the vault,
// and it only ever reads.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Dirent } from "node:fs";

import { resolveStateDir } from "../../api.js";
import { expandHome, fail, type Failure } from "../values.js";

export type WikiPageKind = "source" | "entity" | "concept" | "synthesis" | "report";

/** One wiki page in the squad's slice. `path` is vault-relative, posix separators. */
export type WikiPage = {
  id: string;
  path: string;
  title: string;
  kind: WikiPageKind;
  agentIds: string[];
  sourceIds: string[];
  links: string[];
  updatedAt?: string;
  status?: string;
  provenance?: string;
};

export type WikiVaultLocation =
  | { ok: true; vaultPath: string; scope: "global" | "agent"; mode: string }
  | Failure;

export type WikiFs = {
  readdir: typeof fs.readdir;
  readFile: (p: string, enc: "utf8") => Promise<string>;
  stat: typeof fs.stat;
  realpath: typeof fs.realpath;
};

export type WikiSlice = {
  pages: WikiPage[];
  total: number;
  shown: number;
  skipped: number;
  agents: Record<string, number>;
};

export type ReadWikiSliceOptions = { agentIds: string[]; cap?: number; fs?: Partial<WikiFs> };

const WIKI_PAGE_KINDS: readonly WikiPageKind[] = ["source", "entity", "concept", "synthesis", "report"];
// Sections readWikiSlice walks — reports/ is a generated dashboard folder, never a squad's own page.
const WIKI_FOLDERS = ["sources", "entities", "concepts", "syntheses"] as const;
const FOLDER_KIND: Record<string, WikiPageKind> = {
  sources: "source",
  entities: "entity",
  concepts: "concept",
  syntheses: "synthesis",
  reports: "report",
};
const DEFAULT_VAULT_MODE = "isolated";
const DEFAULT_VAULT_SCOPE: "global" | "agent" = "global";
const DEFAULT_CAP = 400;

const REAL_FS: WikiFs = {
  readdir: fs.readdir,
  readFile: (p, enc) => fs.readFile(p, enc),
  stat: fs.stat,
  realpath: fs.realpath,
};

function resolveFs(overrides?: Partial<WikiFs>): WikiFs {
  return { ...REAL_FS, ...overrides };
}


function expandEnvVars(inputPath: string, env: NodeJS.ProcessEnv): string {
  return inputPath.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, name: string) => {
    const value = env[name];
    return typeof value === "string" && value.length > 0 ? value : match;
  });
}

function isWikiPageKind(value: string): value is WikiPageKind {
  return (WIKI_PAGE_KINDS as readonly string[]).includes(value);
}

/** Reads plugins.entries["memory-wiki"] out of the host config object (api.config). Disabled or
 * absent → fail("memory-wiki is not enabled"). Mirrors memory-wiki's own defaults
 * for path/scope/mode; `${VAR}` expands with opts.env (default process.env); `~` expands with
 * opts.homedir (default os.homedir()); the default path uses opts.stateDir (default
 * resolveStateDir() from "../api.js", same as src/config.ts does). */
export function resolveWikiVault(
  hostConfig: unknown,
  opts?: { stateDir?: string; homedir?: string; env?: NodeJS.ProcessEnv },
): WikiVaultLocation {
  const host = hostConfig as
    | { plugins?: { entries?: Record<string, { enabled?: boolean; config?: unknown } | undefined> } }
    | null
    | undefined;
  const entry = host?.plugins?.entries?.["memory-wiki"];
  if (!entry || entry.enabled === false) {
    return fail("memory-wiki is not enabled");
  }
  const raw = (entry.config ?? {}) as {
    vaultMode?: unknown;
    vault?: { scope?: unknown; path?: unknown };
  };
  const homedir = opts?.homedir ?? os.homedir();
  const env = opts?.env ?? process.env;
  const scope: "global" | "agent" = raw.vault?.scope === "agent" ? "agent" : DEFAULT_VAULT_SCOPE;
  const mode = typeof raw.vaultMode === "string" ? raw.vaultMode : DEFAULT_VAULT_MODE;
  const explicitPath = typeof raw.vault?.path === "string" ? expandEnvVars(raw.vault.path, env) : undefined;
  const vaultPath =
    explicitPath ??
    path.join(opts?.stateDir ?? resolveStateDir(), "wiki", ...(scope === "agent" ? [] : ["main"]));
  return { ok: true, vaultPath: expandHome(vaultPath, homedir), scope, mode };
}

/** Agent scope: `<vault.path>/<agentId>` (agent id normalised the way memory-wiki does — trim and
 * lowercase; that is all config.ts's own resolution path does before it lands in a path.join). Global
 * scope: vaultPath unchanged. */
export function vaultPathForAgent(location: Extract<WikiVaultLocation, { ok: true }>, agentId: string): string {
  if (location.scope === "global") return location.vaultPath;
  return path.join(location.vaultPath, agentId.trim().toLowerCase());
}

export function parseFrontmatter(raw: string): { data: Record<string, string | string[]>; body: string } {
  const text = raw.replace(/\r\n/g, "\n");
  if (!text.startsWith("---\n")) return { data: {}, body: text };
  const lines = text.split("\n");
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i] === "---") {
      end = i;
      break;
    }
  }
  if (end === -1) return { data: {}, body: text };

  const data: Record<string, string | string[]> = {};
  const fmLines = lines.slice(1, end);
  for (let i = 0; i < fmLines.length; i++) {
    const line = fmLines[i] ?? "";
    const match = /^([A-Za-z0-9_]+):\s?(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1]!;
    const rest = (match[2] ?? "").trim();
    if (rest === "[]") {
      data[key] = [];
      continue;
    }
    if (rest !== "") {
      data[key] = unquote(rest);
      continue;
    }
    let j = i + 1;
    const indented: string[] = [];
    while (j < fmLines.length && /^\s+\S/.test(fmLines[j] ?? "")) {
      indented.push(fmLines[j]!);
      j++;
    }
    if (indented.length > 0 && /^\s*-\s?/.test(indented[0]!)) {
      data[key] = indented.filter((l) => /^\s*-\s?/.test(l)).map((l) => unquote(l.replace(/^\s*-\s?/, "")));
    }
    // else: an indented mapping — the whole block is skipped, key left unset.
    i = j - 1;
  }
  return { data, body: lines.slice(end + 1).join("\n") };
}

function unquote(value: string): string {
  let v = value.trim();
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(v);
      if (typeof parsed === "string") return parsed;
    } catch {
      // Not a JSON string: the quotes come off below and the text stays as written.
    }
  }
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    v = v.slice(1, -1);
  }
  return v.replace(/\\"/g, '"');
}

/** A front-matter value as a list: a block list, an inline `[a, b]` list, or the one value. */
export function frontmatterList(value: string | string[] | undefined): string[] {
  if (value === undefined) return [];
  if (Array.isArray(value)) return value.map((item) => item.trim()).filter(Boolean);
  const text = value.trim();
  if (text.startsWith("[[") && text.endsWith("]]")) return [text];
  if (!text.startsWith("[") || !text.endsWith("]")) return text ? [text] : [];
  try {
    const parsed: unknown = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean);
  } catch {
    // Not JSON: an unquoted inline list, split below.
  }
  return text.slice(1, -1).split(",").map(unquote).filter(Boolean);
}

/** The tags of a front-matter value, without the leading `#`: a list, or one line split on commas and spaces. */
export function frontmatterTags(value: string | string[] | undefined): string[] {
  const items = typeof value === "string" && !value.trim().startsWith("[")
    ? value.split(/[,\s]+/)
    : frontmatterList(value);
  const tags = new Set<string>();
  for (const item of items) {
    const tag = unquote(item).replace(/^#/, "");
    if (tag) tags.add(tag);
  }
  return [...tags];
}

export function extractWikilinks(body: string): string[] {
  const seen = new Set<string>();
  const links: string[] = [];
  const re = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(body))) {
    const target = match[1]!.trim();
    if (target && !seen.has(target)) {
      seen.add(target);
      links.push(target);
    }
  }
  return links;
}

function pageFromFrontmatter(relPath: string, data: Record<string, string | string[]>, body: string): WikiPage {
  const segments = relPath.split("/");
  const folder = segments[0]!;
  const stem = segments[segments.length - 1]!.replace(/\.md$/, "");
  const heading = /^#\s+(.+)$/m.exec(body)?.[1]?.trim();
  const id = typeof data.id === "string" && data.id ? data.id : relPath.replace(/\.md$/, "");
  const title = typeof data.title === "string" && data.title ? data.title : (heading ?? stem);
  const kind =
    typeof data.pageType === "string" && isWikiPageKind(data.pageType)
      ? data.pageType
      : (FOLDER_KIND[folder] ?? "source");
  const agentIds = frontmatterList(data.bridgeAgentIds);
  const sourceIds = frontmatterList(data.sourceIds);
  const updatedAt = typeof data.updatedAt === "string" ? data.updatedAt : undefined;
  const status = typeof data.status === "string" ? data.status : undefined;
  const provenance =
    typeof data.provenanceLabel === "string"
      ? data.provenanceLabel
      : typeof data.sourcePath === "string"
        ? data.sourcePath
        : undefined;
  return {
    id,
    path: relPath,
    title,
    kind,
    agentIds,
    sourceIds,
    links: extractWikilinks(body),
    ...(updatedAt ? { updatedAt } : {}),
    ...(status ? { status } : {}),
    ...(provenance ? { provenance } : {}),
  };
}

/** Loads and parses one page; null means the caller should count it as skipped (unreadable, or a
 * frontmatter block opened with `---` but never closed). */
async function loadPage(fsImpl: WikiFs, vaultPath: string, relPath: string): Promise<WikiPage | null> {
  let raw: string;
  try {
    raw = (await fsImpl.readFile(path.join(vaultPath, ...relPath.split("/")), "utf8")).replace(/\r\n/g, "\n");
  } catch {
    // Missing or unreadable page.
    return null;
  }
  if (raw.startsWith("---\n")) {
    const lines = raw.split("\n");
    let closed = false;
    for (let i = 1; i < lines.length; i++) {
      if (lines[i] === "---") {
        closed = true;
        break;
      }
    }
    if (!closed) return null;
  }
  const { data, body } = parseFrontmatter(raw);
  return pageFromFrontmatter(relPath, data, body);
}

async function collectMarkdownFiles(fsImpl: WikiFs, dir: string, base: string): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await fsImpl.readdir(dir, { withFileTypes: true });
  } catch {
    // No such folder.
    return [];
  }
  const out: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const rel = `${base}/${entry.name}`;
    if (entry.isDirectory()) {
      out.push(...(await collectMarkdownFiles(fsImpl, path.join(dir, entry.name), rel)));
    } else if (entry.isFile() && entry.name.endsWith(".md") && entry.name !== "index.md") {
      out.push(rel);
    }
  }
  return out;
}

/** Walks sources/, entities/, concepts/, syntheses/ (recursively; reports/ excluded; hidden entries and
 * non-.md files skipped; every `index.md` skipped), parses each page, keeps a page when
 * agentIds ∩ opts.agentIds ≠ ∅, then ONE extra pass keeps any page whose sourceIds or links name a
 * kept page (by id, or by path with/without ".md"). Sorts kept pages by updatedAt desc (missing last,
 * then by path), `total` = kept count, `shown` = after `cap` (default 400), `skipped` = pages whose
 * frontmatter or file could not be read. `agents` counts kept pages per agent id before the cap.
 * A missing vault dir → throws Error("vault not found: <path>") — the caller wraps it into a LiveSource. */
export async function readWikiSlice(vaultPath: string, opts: ReadWikiSliceOptions): Promise<WikiSlice> {
  const fsImpl = resolveFs(opts.fs);
  try {
    await fsImpl.stat(vaultPath);
  } catch {
    throw new Error(`vault not found: ${vaultPath}`);
  }

  const allPages: WikiPage[] = [];
  let skipped = 0;
  for (const folder of WIKI_FOLDERS) {
    const relFiles = await collectMarkdownFiles(fsImpl, path.join(vaultPath, folder), folder);
    for (const relPath of relFiles) {
      const page = await loadPage(fsImpl, vaultPath, relPath);
      if (page === null) {
        skipped += 1;
        continue;
      }
      allPages.push(page);
    }
  }

  const kept = new Set<WikiPage>();
  for (const page of allPages) {
    if (page.agentIds.some((id) => opts.agentIds.includes(id))) kept.add(page);
  }
  const keptIds = new Set([...kept].map((p) => p.id));
  const keptPaths = new Set([...kept].flatMap((p) => [p.path, p.path.replace(/\.md$/, "")]));
  for (const page of allPages) {
    if (kept.has(page)) continue;
    const refs = [...page.sourceIds, ...page.links];
    if (refs.some((ref) => keptIds.has(ref) || keptPaths.has(ref) || keptPaths.has(`${ref}.md`))) {
      kept.add(page);
    }
  }

  const keptPages = [...kept].sort((a, b) => {
    if (a.updatedAt && b.updatedAt) {
      if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? 1 : -1;
    } else if (a.updatedAt || b.updatedAt) {
      return a.updatedAt ? -1 : 1;
    }
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  });

  const agents: Record<string, number> = {};
  for (const page of keptPages) {
    for (const id of page.agentIds) agents[id] = (agents[id] ?? 0) + 1;
  }

  const cap = opts.cap ?? DEFAULT_CAP;
  const pages = keptPages.slice(0, cap);
  return { pages, total: keptPages.length, shown: pages.length, skipped, agents };
}

/** Body of one page in the slice. `pagePath` is vault-relative. Refuses (ok:false) when: not a string,
 * absolute, contains "..", resolved realpath is outside the vault's realpath, not in the slice for
 * these agentIds (re-run readWikiSlice with cap: Infinity — correctness over speed here), or unreadable. */
export async function readWikiPageBody(
  vaultPath: string,
  pagePath: unknown,
  opts: ReadWikiSliceOptions,
): Promise<{ ok: true; body: string; page: WikiPage } | Failure> {
  if (typeof pagePath !== "string" || pagePath === "") {
    return fail("page path must be a non-empty string");
  }
  if (path.isAbsolute(pagePath)) {
    return fail("page path must be vault-relative");
  }
  if (pagePath.split(/[\\/]/).includes("..")) {
    return fail("page path must not contain ..");
  }

  const fsImpl = resolveFs(opts.fs);
  const vaultReal = await fsImpl.realpath(vaultPath).catch(() => null);
  if (!vaultReal) {
    return fail("vault not found");
  }
  const normalized = pagePath.replace(/\.md$/, "");
  const resolvedPath = pagePath.endsWith(".md") ? pagePath : `${pagePath}.md`;
  const target = path.join(vaultPath, ...resolvedPath.split("/"));
  const targetReal = await fsImpl.realpath(target).catch(() => null);
  if (!targetReal || (targetReal !== vaultReal && !targetReal.startsWith(vaultReal + path.sep))) {
    return fail("page path resolves outside the vault");
  }

  const slice = await readWikiSlice(vaultPath, { ...opts, cap: Infinity });
  const page = slice.pages.find((p) => p.path === pagePath || p.path === resolvedPath || p.path.replace(/\.md$/, "") === normalized);
  if (!page) {
    return fail("page is not in this squad's slice");
  }

  const pageTarget = path.join(vaultPath, ...page.path.split("/"));
  if (pageTarget !== target) {
    const pageReal = await fsImpl.realpath(pageTarget).catch(() => null);
    if (!pageReal || (pageReal !== vaultReal && !pageReal.startsWith(vaultReal + path.sep))) {
      return fail("page path resolves outside the vault");
    }
  }

  let raw: string;
  try {
    raw = await fsImpl.readFile(pageTarget, "utf8");
  } catch {
    return fail("page is unreadable");
  }
  return { ok: true, body: parseFrontmatter(raw).body, page };
}
