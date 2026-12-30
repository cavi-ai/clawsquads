// Materializes declared SKILL.md files into a member or backing-agent workspace under
// `skills/<slug>/SKILL.md`, refusing path traversal and collisions with `clawsquads-member`.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { resolveRequiredHomeDir, resolveStateDir } from "openclaw/plugin-sdk/state-paths";
import { resolveConfigDir, resolveUserPath } from "openclaw/plugin-sdk/text-utility-runtime";
import { realpathSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { memberFolder } from "../host/member/member-folder.js";
import { MEMBER_SKILL_NAME, skillFrontmatterName } from "./member/member-skill-paths.js";
import { profilePersonaSchema } from "../manifest/squad-manifest.js";

const SKILL_TOOL_REF_RE = /`((?:(?:mcp__)?[a-z0-9][a-z0-9_-]*?__[a-z][a-z0-9_]*|[a-z][a-z0-9]*(?:_[a-z0-9]+)+))(?:\s*\([^`]*\))?`/gu;
const FENCE_LINE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const DATA_FENCE_LANGUAGES = new Set(["json", "json5", "yaml", "yml", "toml", "env", "ini", "csv", "sql", "css", "html", "xml"]);
const CALL_SYNTAX_RE = /`([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\s*\([^`]*\)`/gu;

const FIELD_SUFFIX_RE = /_(?:key|id|ids|path|dir|url|uri|name|title|label|value|count|total|tokens|rate|size|limit|ms|sec|seconds|pct|percent|ratio|flag|slug|hash|sha|ref|tag|tags|text|body|note|notes|reason|error|errors|timestamp|date|time|at)$/i;

const NATIVE_TOOL_REFS = new Set(["session_status", "conversations_send"]);

const KNOWN_TOOL_PREFIXES = new Set([
  "squad", "workboard", "sessions", "memory", "github", "git", "web", "x",
  "file", "dir", "codex", "wiki", "lcm", "browser", "video", "image", "audio",
  "music", "sandbox", "exec", "shell", "bash", "run", "apply", "deep", "talk", "node",
  "view", "agents", "get", "list", "set", "create", "update", "delete", "remove",
  "read", "write", "edit", "search", "fetch", "send", "post", "check", "verify", "validate",
  "inspect", "analyze", "render", "export", "import", "publish", "dispatch", "tool", "code",
  "decision", "firecrawl", "tavily", "ats", "mcp", "cron", "gateway", "openclaw", "lobster",
  "canvas", "screen", "mobile", "computer", "pdf", "tts", "stt", "transcribe", "generate",
  "compose", "mix", "master", "workflow", "card", "board", "profile", "skill", "channel",
  "message", "notify", "alert", "http", "curl", "ssh", "docker", "openshell", "k8s",
  "kubectl", "db", "sql", "query", "graph", "trace", "audit", "lint", "test", "build",
  "deploy", "release", "pr", "issue", "branch", "commit", "diff", "patch",
]);

function isExplicitToolReference(name: string, callSyntaxRefs: ReadonlySet<string>): boolean {
  if (name.includes("__")) return true;
  if (callSyntaxRefs.has(name)) return true;
  if (NATIVE_TOOL_REFS.has(name)) return true;
  if (FIELD_SUFFIX_RE.test(name)) return false;
  const idx = name.indexOf("_");
  if (idx <= 0) return false;
  return KNOWN_TOOL_PREFIXES.has(name.slice(0, idx).toLowerCase());
}

function omitDataFences(markdown: string): string {
  let open: { marker: string; isData: boolean } | undefined;
  return markdown.split(/\r\n?|\n/).map((line) => {
    const fence = FENCE_LINE_RE.exec(line);
    const marker = fence?.[1];
    const info = fence?.[2] ?? "";
    if (open) {
      const { marker: opening, isData } = open;
      if (marker && marker[0] === opening[0] && marker.length >= opening.length && /^[ \t]*$/.test(info)) {
        open = undefined;
      }
      return isData ? "" : line;
    }
    if (!marker || (marker[0] === "`" && info.includes("`"))) return line;
    const [language = ""] = info.trim().toLowerCase().split(/[ \t]+/, 1);
    open = { marker, isData: DATA_FENCE_LANGUAGES.has(language) };
    return open.isData ? "" : line;
  }).join("\n");
}

function normalizeMcpName(raw: string): string {
  const lowered = raw.trim().toLowerCase();
  if (lowered.startsWith("mcp__")) {
    const rest = lowered.slice(5);
    if (rest.includes("__")) return rest;
  }
  return lowered;
}

function matchesPattern(toolName: string, pattern: string): boolean {
  const name = normalizeMcpName(toolName);
  const pat = normalizeMcpName(pattern);
  if (!name || !pat) return false;
  if (pat === "*" || name === pat) return true;
  if (!pat.includes("*")) return false;
  const escaped = pat.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`).test(name);
}

/**
 * Checks backticked tool names in a SKILL.md against a profile's `tools.allow`.
 * Strips data/config fenced blocks, matches MCP `__` namespaced refs, explicit call syntax
 * (`snake_case(...)`), and bare `snake_case` names under known tool/action/plugin prefixes.
 * Returns sorted drifted tool names not permitted by `allowedTools`.
 */
export function findSkillToolDrift(skillMarkdown: string, allowedTools: readonly string[]): string[] {
  if (!allowedTools.length) return [];
  const scanned = omitDataFences(skillMarkdown);
  const callSyntaxRefs = new Set<string>();
  for (const match of scanned.matchAll(CALL_SYNTAX_RE)) {
    callSyntaxRefs.add(match[1]!);
  }
  const referenced = new Set<string>();
  for (const match of scanned.matchAll(SKILL_TOOL_REF_RE)) {
    const ref = match[1]!;
    if (isExplicitToolReference(ref, callSyntaxRefs)) {
      referenced.add(ref);
    }
  }
  const suffixes = allowedTools.flatMap((entry) => {
    const idx = entry.lastIndexOf("__");
    if (idx < 0 || idx + 2 >= entry.length) return [];
    const suffix = entry.slice(idx + 2);
    return suffix.includes("*") ? [] : [suffix];
  });
  const drifted: string[] = [];
  for (const ref of referenced) {
    const covered =
      allowedTools.some((pattern) => matchesPattern(ref, pattern)) ||
      suffixes.some((suffix) => matchesPattern(ref, suffix));
    if (!covered) drifted.push(ref);
  }
  return drifted.sort();
}

export const PROFILE_PERSONA_FILE = "PERSONA.md";
export const PROFILE_PERSONA_MARKER = "<!-- clawsquads-managed: persona -->";

export type MaterializePersonaOutcome =
  | { state: "created" | "updated" | "removed" | "unchanged"; target: string }
  | { state: "refused"; target: string; reason: string };

export type MaterializeSkillsResult = {
  written: string[];
  unchanged: string[];
  skipped: Array<{ ref: string; reason: string }>;
};

const VALID_SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;
const SKILL_MAX_BYTES = 1024 * 1024;
const PERSONA_MAX_BYTES = 64 * 1024;

function normalizeSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Copies each declared skill ref (`SKILL.md` file or directory containing `SKILL.md`) into
 * `<workspaceDir>/skills/<slug>/SKILL.md`.
 *
 * Relative refs require `options.baseDir`. Never overwrites `clawsquads-member`, never writes
 * outside `<workspaceDir>/skills`, and reports unchanged/skipped entries instead of throwing.
 */
export async function materializeProfileSkills(
  workspaceDir: string,
  skills: readonly string[],
  options: { baseDir?: string } = {},
): Promise<MaterializeSkillsResult> {
  const written: string[] = [];
  const unchanged: string[] = [];
  const skipped: Array<{ ref: string; reason: string }> = [];
  for (const rawRef of skills) {
    const ref = rawRef.trim();
    if (!ref) continue;

    if (!path.isAbsolute(ref) && !options.baseDir) {
      skipped.push({ ref, reason: "relative skill path requires baseDir" });
      continue;
    }
    const absoluteRef = path.isAbsolute(ref);
    const resolved = absoluteRef ? path.resolve(ref) : path.resolve(options.baseDir!, ref);
    if (!absoluteRef) {
      const relative = path.relative(options.baseDir!, resolved);
      if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        skipped.push({ ref, reason: "relative skill path escapes its base directory" });
        continue;
      }
    }

    let skillFile: string;
    try {
      const stat = await fs.lstat(resolved);
      if (stat.isDirectory()) {
        skillFile = path.join(resolved, "SKILL.md");
      } else if (stat.isFile()) {
        if (path.basename(resolved) !== "SKILL.md") {
          skipped.push({ ref, reason: "skill file must be named SKILL.md" });
          continue;
        }
        skillFile = resolved;
      } else {
        skipped.push({ ref, reason: "skill path is not a regular file or directory" });
        continue;
      }
    } catch {
      skipped.push({ ref, reason: "skill path not found or unreadable" });
      continue;
    }

    let contents: string;
    try {
      const sourceDir = absoluteRef ? path.dirname(resolved) : options.baseDir!;
      const source = await memberFolder(sourceDir, { maxBytes: SKILL_MAX_BYTES });
      contents = await source.readText(path.relative(sourceDir, skillFile));
    } catch (error) {
      skipped.push({
        ref,
        reason: `could not read SKILL.md: ${formatErrorMessage(error)}`,
      });
      continue;
    }

    const frontmatterSlug = skillFrontmatterName(contents);
    const slug = frontmatterSlug ? frontmatterSlug.trim() : normalizeSlug(path.basename(path.dirname(skillFile)));
    if (!slug || !VALID_SLUG_RE.test(slug)) {
      skipped.push({ ref, reason: `invalid skill slug ${JSON.stringify(slug)}` });
      continue;
    }
    if (slug === MEMBER_SKILL_NAME) {
      skipped.push({ ref, reason: `refusing to overwrite plugin-owned skill "${MEMBER_SKILL_NAME}"` });
      continue;
    }

    const target = path.join("skills", slug, "SKILL.md");
    try {
      const workspace = await memberFolder(workspaceDir, { maxBytes: SKILL_MAX_BYTES });
      const existing = await workspace.readText(target).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "not-found" || error.code === "ENOENT") return undefined;
        throw error;
      });
      if (existing === contents) {
        unchanged.push(slug);
        continue;
      }
      await workspace.write(target, contents, { mkdir: true, mutationSymlinks: "reject" });
      written.push(slug);
    } catch (error) {
      skipped.push({
        ref,
        reason: `could not materialize SKILL.md: ${formatErrorMessage(error)}`,
      });
    }
  }

  return {
    written,
    unchanged,
    skipped,
  };
}

export const RUNTIME_SKILL_DEFAULT_MAX_PER_CHARS = 12_000;
export const RUNTIME_SKILL_DEFAULT_MAX_TOTAL_CHARS = 24_000;

export type ResolvedRuntimeSkill = {
  ref: string;
  slug: string;
  filePath: string;
  content: string;
  truncated: boolean;
  driftedTools: string[];
};

export type ResolveRuntimeSkillsResult = {
  resolved: ResolvedRuntimeSkill[];
  missing: Array<{ ref: string; reason: string }>;
};

export type ResolveRuntimeSkillsOptions = {
  baseDir?: string;
  searchDirs?: readonly string[];
  allowedTools?: readonly string[];
  maxPerSkillChars?: number;
  maxTotalChars?: number;
};

export type HostSkillSearchDirOptions = {
  manifest?: { sharedDir?: string };
  manifestDir?: string;
  ownerWs?: string;
  callerWs?: string;
  coordWs?: string;
  env?: NodeJS.ProcessEnv;
  includeHostDefaults?: boolean;
};

function expandSkillPath(raw: string, env: NodeJS.ProcessEnv, home: string, stateDir: string): string {
  const expanded = raw.replace(/\$\{([A-Z0-9_]+)\}/g, (whole, key: string) => {
    if (key === "HOME") return env.HOME || home;
    if (key === "OPENCLAW_STATE_DIR") return stateDir;
    const val = env[key];
    return typeof val === "string" && val.trim() ? val : whole;
  });
  return resolveUserPath(expanded, env);
}

function canonicalStateDir(dir: string): string {
  try {
    return realpathSync.native(dir);
  } catch {
    return dir;
  }
}

function usesDefaultStateDir(env: NodeJS.ProcessEnv, stateDir: string): boolean {
  const defaultStateDir = resolveStateDir({ ...env, OPENCLAW_STATE_DIR: undefined, OPENCLAW_PROFILE: undefined });
  if (!env.OPENCLAW_STATE_DIR?.trim()) return path.relative(defaultStateDir, stateDir) === "";
  // OpenClaw treats an explicit alias of the default state directory as the default.
  return path.relative(canonicalStateDir(defaultStateDir), canonicalStateDir(stateDir)) === "";
}

function readExtraSkillDirs(hostConfig: unknown): string[] {
  if (!hostConfig || typeof hostConfig !== "object" || Array.isArray(hostConfig)) return [];
  const skills = (hostConfig as { skills?: unknown }).skills;
  if (!skills || typeof skills !== "object" || Array.isArray(skills)) return [];
  const load = (skills as { load?: unknown }).load;
  if (!load || typeof load !== "object" || Array.isArray(load)) return [];
  const extraDirs = (load as { extraDirs?: unknown }).extraDirs;
  if (!Array.isArray(extraDirs)) return [];
  return extraDirs
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/**
 * Collects ordered, deduplicated skill search roots across squad workspaces, manifest dirs,
 * configured OpenClaw `skills.load.extraDirs`, and standard OpenClaw host skill directories.
 */
export function collectHostSkillSearchDirs(
  hostConfig: unknown,
  options: HostSkillSearchDirOptions = {},
): string[] {
  const env = options.env ?? process.env;
  const home = resolveRequiredHomeDir({ ...env, OPENCLAW_HOME: undefined });
  const stateDir = resolveStateDir(env);
  const out: string[] = [];
  const push = (value: string | undefined) => {
    if (!value) return;
    const trimmed = value.trim();
    if (!trimmed) return;
    out.push(expandSkillPath(trimmed, env, home, stateDir));
  };

  push(options.ownerWs);
  push(options.coordWs);
  if (options.manifestDir) {
    push(path.join(options.manifestDir, "skills"));
    push(path.join(options.manifestDir, "specialists"));
    push(options.manifestDir);
  }
  push(options.manifest?.sharedDir);
  for (const extra of readExtraSkillDirs(hostConfig)) push(extra);
  if (options.includeHostDefaults !== false) {
    push(path.join(resolveConfigDir(env), "skills"));
    push(path.join(stateDir, "workspace", "skills"));
    push(path.join(stateDir, ".agents", "skills"));
    if (usesDefaultStateDir(env, stateDir)) push(path.join(home, ".agents", "skills"));
  }
  push(options.callerWs);
  return [...new Set(out)];
}

/** Keep profile skills consistent between doctor and every caller of a lane. */
export function hostRuntimeSkillLookup(hostConfig: unknown, options: HostSkillSearchDirOptions) {
  return {
    baseDir: options.ownerWs?.trim() || options.coordWs?.trim() || options.manifestDir,
    searchDirs: collectHostSkillSearchDirs(hostConfig, options),
  };
}

/** True when a skill ref names an explicit path rather than a bare slug. */
export function isExplicitSkillPath(ref: string): boolean {
  const trimmed = ref.trim();
  return path.isAbsolute(trimmed) || trimmed.includes("/") || trimmed.includes("\\") || trimmed.endsWith("SKILL.md");
}

async function readSafeSkillFile(
  rootDir: string,
  relPath: string,
): Promise<string> {
  const folder = await memberFolder(rootDir, { maxBytes: SKILL_MAX_BYTES });
  return folder.readText(relPath);
}

async function* scanSkillRoot(dir: string) {
  const folder = await memberFolder(dir, { maxBytes: SKILL_MAX_BYTES }).catch(() => undefined);
  if (!folder) return;
  for (const subdir of [".", "skills"]) {
    const entries = await folder.list(subdir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory) continue;
      const rel = path.join(subdir, entry.name, "SKILL.md");
      let content: string;
      try {
        content = await folder.readText(rel);
      } catch {
        continue;
      }
      const frontmatter = skillFrontmatterName(content)?.trim().toLowerCase();
      yield { names: [entry.name.toLowerCase(), frontmatter], root: dir, rel };
    }
  }
}

/** Resume a single ordered scan on each miss. Keep only requested aliases for this call. */
function fallbackSkillLookup(skills: readonly string[], dirs: readonly string[]) {
  const wanted = new Set(skills.map(ref => ref.trim()).filter(ref => VALID_SLUG_RE.test(ref)));
  const matches = new Map<string, { root: string; rel: string }>();
  async function* candidates() {
    for (const dir of new Set(dirs)) if (dir) yield* scanSkillRoot(dir);
  }
  const scan = candidates();
  return async (slug: string) => {
    while (!matches.has(slug)) {
      const next = await scan.next();
      if (next.done) break;
      for (const name of next.value.names) {
        if (name && wanted.delete(name)) matches.set(name, next.value);
      }
    }
    return matches.get(slug);
  };
}

function truncateSkillContent(content: string, budget: number): string {
  if (content.length <= budget) return content;
  const marker = "\n[truncated]";
  return budget > marker.length
    ? content.slice(0, budget - marker.length).trimEnd() + marker
    : content.slice(0, budget);
}

async function resolveRelativeExplicitSkill(
  ref: string,
  rawRoots: readonly string[],
): Promise<{ skillFile: string; contents: string } | { reason: string }> {
  const roots = [...new Set(rawRoots.filter(Boolean))];
  if (!roots.length) return { reason: "relative skill path requires baseDir" };
  const initialRel = path.relative(roots[0]!, path.resolve(roots[0]!, ref));
  if (initialRel === ".." || initialRel.startsWith(`..${path.sep}`) || path.isAbsolute(initialRel)) {
    return { reason: "relative skill path escapes its base directory" };
  }
  const normalized = ref.replace(/^\.\//, "");
  const candidates = normalized.startsWith("skills/") ? [ref, normalized.slice("skills/".length)] : [ref];
  let lastError: string | undefined;
  for (const root of roots) {
    for (const candRel of candidates) {
      const target = path.resolve(root, candRel);
      const rel = path.relative(root, target);
      if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) continue;
      let skillFile: string;
      try {
        const st = await fs.lstat(target);
        if (st.isDirectory()) {
          skillFile = path.join(target, "SKILL.md");
        } else if (st.isFile()) {
          if (path.basename(target) !== "SKILL.md") {
            return { reason: "skill file must be named SKILL.md" };
          }
          skillFile = target;
        } else {
          return { reason: "skill path is not a regular file or directory" };
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") continue;
        lastError = `skill path not found or unreadable (${formatErrorMessage(error)})`;
        continue;
      }
      try {
        const contents = await readSafeSkillFile(root, path.relative(root, skillFile));
        return { skillFile, contents };
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "not-found") continue;
        lastError = `skill path not found or unreadable (${formatErrorMessage(error)})`;
      }
    }
  }
  return { reason: lastError ?? "skill path not found in configured skill directories" };
}

/**
 * Resolves and reads declared profile `skills[]` safely without creating a backing workspace.
 * - Explicit paths (absolute, containing `/`, or ending in `SKILL.md`) are checked directly
 *   (relative paths cannot escape `options.baseDir`).
 * - Bare slugs search `options.searchDirs` (`<dir>/<slug>/SKILL.md` or `<dir>/skills/<slug>/SKILL.md`).
 * Computes tool drift against `options.allowedTools` and enforces per-skill and total char budgets.
 */
export async function resolveRuntimeProfileSkills(
  skills: readonly string[],
  options: ResolveRuntimeSkillsOptions = {},
): Promise<ResolveRuntimeSkillsResult> {
  const maxPer = options.maxPerSkillChars ?? RUNTIME_SKILL_DEFAULT_MAX_PER_CHARS;
  const maxTotal = options.maxTotalChars ?? RUNTIME_SKILL_DEFAULT_MAX_TOTAL_CHARS;
  const resolved: ResolvedRuntimeSkill[] = [];
  const missing: Array<{ ref: string; reason: string }> = [];
  let remainingTotal = maxTotal;
  const fallback = fallbackSkillLookup(skills, options.searchDirs ?? []);

  for (const rawRef of skills) {
    const ref = rawRef.trim();
    if (!ref) continue;

    let skillFile: string | undefined;
    let contents: string | undefined;
    let failure: string | undefined;

    if (isExplicitSkillPath(ref)) {
      if (!path.isAbsolute(ref)) {
        const found = await resolveRelativeExplicitSkill(ref, [
          ...(options.baseDir ? [options.baseDir] : []),
          ...(options.searchDirs ?? []),
        ]);
        if ("contents" in found) {
          skillFile = found.skillFile;
          contents = found.contents;
        } else {
          missing.push({ ref, reason: found.reason });
          continue;
        }
      } else {
        const target = path.resolve(ref);
        try {
          const st = await fs.lstat(target);
          if (st.isDirectory()) {
            skillFile = path.join(target, "SKILL.md");
          } else if (st.isFile()) {
            if (path.basename(target) !== "SKILL.md") {
              missing.push({ ref, reason: "skill file must be named SKILL.md" });
              continue;
            }
            skillFile = target;
          } else {
            missing.push({ ref, reason: "skill path is not a regular file or directory" });
            continue;
          }
          const sourceDir = path.dirname(skillFile);
          contents = await readSafeSkillFile(sourceDir, path.relative(sourceDir, skillFile));
        } catch (error) {
          failure = `skill path not found or unreadable (${formatErrorMessage(error)})`;
        }
      }
    } else if (VALID_SLUG_RE.test(ref)) {
      const dirs = options.searchDirs ?? [];
      for (const dir of dirs) {
        if (!dir) continue;
        const candidates = [
          { root: dir, rel: path.join(ref, "SKILL.md") },
          { root: dir, rel: path.join("skills", ref, "SKILL.md") },
        ];
        for (const candidate of candidates) {
          try {
            contents = await readSafeSkillFile(candidate.root, candidate.rel);
            skillFile = path.join(candidate.root, candidate.rel);
            break;
          } catch {
            // Keep searching remaining dirs.
          }
        }
        if (contents !== undefined) break;
      }
      if (contents === undefined) {
        const found = await fallback(ref);
        if (found) {
          try {
            contents = await readSafeSkillFile(found.root, found.rel);
            skillFile = path.join(found.root, found.rel);
          } catch {
            // The file became unreadable after the scan.
          }
        }
      }
      if (contents === undefined) {
        failure = `no SKILL.md found for slug "${ref}" in configured skill directories`;
      }
    } else {
      failure = `invalid skill reference ${JSON.stringify(ref)}`;
    }

    if (contents === undefined || !skillFile) {
      missing.push({ ref, reason: failure ?? "skill not found" });
      continue;
    }

    const frontmatterSlug = skillFrontmatterName(contents);
    const slug = frontmatterSlug ? frontmatterSlug.trim() : normalizeSlug(path.basename(path.dirname(skillFile)));
    const driftedTools = options.allowedTools?.length ? findSkillToolDrift(contents, options.allowedTools) : [];
    const budget = Math.max(0, Math.min(maxPer, remainingTotal));
    const body = contents.trimEnd();
    const content = truncateSkillContent(body, budget);
    remainingTotal -= content.length;
    resolved.push({ ref, slug: slug || ref, filePath: skillFile, content, truncated: body.length > budget, driftedTools });
  }

  return { resolved, missing };
}

/** Formats verified runtime skills for bounded inlining inside a spawned lane task prompt. */
export function formatInlineRuntimeSkills(resolved: readonly ResolvedRuntimeSkill[]): string {
  const heading = "## Bound Skills";
  const sections: string[] = [];
  let remaining = RUNTIME_SKILL_DEFAULT_MAX_TOTAL_CHARS - heading.length;
  for (const skill of resolved) {
    if (remaining <= 0) break;
    const source = `\n\n### Skill: ${skill.slug}\nSource: ${skill.ref}`;
    const truncated = skill.truncated || source.length + 2 + skill.content.length > remaining;
    const header = `${source}${truncated ? " (truncated)" : ""}\n\n`;
    if (header.length > remaining) continue;
    const section = header + truncateSkillContent(skill.content, remaining - header.length);
    sections.push(section);
    remaining -= section.length;
  }
  return sections.length ? heading + sections.join("") : "";
}

/**
 * Writes a plugin-managed `PERSONA.md` into `workspaceDir`. Refuses empty/control-char text,
 * symlinks, hardlinks, escapes, and any existing `PERSONA.md` that lacks the managed marker.
 */
export async function materializeProfilePersona(
  workspaceDir: string,
  persona?: string,
): Promise<MaterializePersonaOutcome> {
  const target = path.join(workspaceDir, PROFILE_PERSONA_FILE);
  if (persona !== undefined && !profilePersonaSchema.safeParse(persona).success) {
    return { state: "refused", target, reason: "persona must contain valid, bounded Markdown text" };
  }
  const contents = persona === undefined ? undefined : `${PROFILE_PERSONA_MARKER}\n${persona.trimEnd()}\n`;
  try {
    const workspace = await memberFolder(workspaceDir, { maxBytes: PERSONA_MAX_BYTES });
    const existing = await workspace.readText(PROFILE_PERSONA_FILE).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "not-found" || error.code === "ENOENT") return undefined;
      throw error;
    });
    if (existing === undefined) {
      if (contents === undefined) return { state: "unchanged", target };
      await workspace.write(PROFILE_PERSONA_FILE, contents, { overwrite: false, mutationSymlinks: "reject" });
      return { state: "created", target };
    }
    if (!existing.startsWith(PROFILE_PERSONA_MARKER + "\n")) {
      if (contents === undefined) return { state: "unchanged", target };
      return { state: "refused", target, reason: `${target} is not managed by clawsquads; left untouched` };
    }
    if (contents === undefined) {
      await workspace.remove(PROFILE_PERSONA_FILE, { mutationSymlinks: "reject" });
      return { state: "removed", target };
    }
    if (existing === contents) {
      return { state: "unchanged", target };
    }
    await workspace.write(PROFILE_PERSONA_FILE, contents, { mkdir: true, mutationSymlinks: "reject" });
    return { state: "updated", target };
  } catch (error) {
    return {
      state: "refused",
      target,
      reason: `could not materialize ${PROFILE_PERSONA_FILE}: ${formatErrorMessage(error)}`,
    };
  }
}
