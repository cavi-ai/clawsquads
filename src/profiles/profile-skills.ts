// Materializes declared SKILL.md files into a member or backing-agent workspace under
// `skills/<slug>/SKILL.md`, refusing path traversal and collisions with `clawsquads-member`.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import fs from "node:fs/promises";
import path from "node:path";
import { memberFolder } from "../host/member/member-folder.js";
import { MEMBER_SKILL_NAME, skillFrontmatterName } from "./member/member-skill.js";
import { profilePersonaSchema } from "../manifest/squad-manifest.js";

const SKILL_TOOL_REF_RE = /`((?:(?:mcp__)?[a-z0-9][a-z0-9_-]*?__[a-z][a-z0-9_]*|[a-z][a-z0-9]*(?:_[a-z0-9]+)+))`/gu;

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
 * Checks backticked snake_case tool names in a SKILL.md against a profile's `tools.allow`.
 * Matches exact names, `mcp__<server>__<tool>`, `<server>__<tool>`, wildcards, and bare suffixes
 * after `__`. Returns sorted drifted tool names not permitted by `allowedTools`.
 */
export function findSkillToolDrift(skillMarkdown: string, allowedTools: readonly string[]): string[] {
  if (!allowedTools.length) return [];
  const referenced = new Set<string>();
  for (const match of skillMarkdown.matchAll(SKILL_TOOL_REF_RE)) {
    referenced.add(match[1]!);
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

  return { written, unchanged, skipped };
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
