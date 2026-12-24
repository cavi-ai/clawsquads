// Path rules for Swarm run directories: strict run ids, traversal and secret-path rejection, and
// screenshot paths jailed to the run directory (plus any approved artifact directory).
import fs from "node:fs";
import path from "node:path";
import { fail, type Failure } from "../values.js";

export const SWARM_DIR_NAME = "swarms";
export const SWARM_IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp", ".gif"] as const;

const RUN_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const URL_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
const SECRET_SEGMENT_RE =
  /^(\.ssh|\.gnupg|\.aws|\.kube|\.docker|\.git|\.npmrc|\.netrc|\.env(\..*)?|id_(rsa|dsa|ecdsa|ed25519)(\..*)?|credentials(\..*)?|secrets?(\..*)?|.*\.(pem|key|p12|pfx))$/i;

export type PathCheck = { ok: true; path: string } | Failure;

export function isSafeRunId(value: unknown): value is string {
  return typeof value === "string" && RUN_ID_RE.test(value);
}

export function hasControlChars(value: string): boolean {
  return CONTROL_CHAR_RE.test(value);
}

export function hasParentSegment(value: string): boolean {
  return value.split(/[\\/]/).some((segment) => segment === "..");
}

export function hasSecretSegment(value: string): boolean {
  return value.split(/[\\/]/).some((segment) => segment.length > 0 && SECRET_SEGMENT_RE.test(segment));
}

export function isInside(base: string, target: string): boolean {
  const rel = path.relative(base, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function swarmRunsRoot(sharedDir: string): string {
  return path.join(path.resolve(sharedDir), SWARM_DIR_NAME);
}

export function resolveSwarmRunDir(sharedDir: string, runId: unknown): PathCheck {
  if (!isSafeRunId(runId)) {
    return fail(`invalid run id ${JSON.stringify(runId)}: use lowercase letters, digits, "-" or "_" (max 64 chars, no dots or slashes)`);
  }
  const root = swarmRunsRoot(sharedDir);
  const dir = path.join(root, runId);
  return isInside(root, dir) ? { ok: true, path: dir } : fail("run id escapes the swarms directory");
}

/** The CLI accepts a run id or the exact path to that run inside the selected squad. */
export function resolveSwarmRunReference(sharedDir: string, raw: string): PathCheck {
  const value = raw.trim();
  if (!value) return fail("run directory is empty");
  if (hasControlChars(value)) return fail("run directory contains control characters or a null byte");
  if (hasParentSegment(value)) return fail("run directory must not contain a '..' segment");
  if (isSafeRunId(value)) return resolveSwarmRunDir(sharedDir, value);
  const candidate = resolveSwarmRunDir(sharedDir, path.basename(value));
  return candidate.ok && candidate.path === path.resolve(value)
    ? candidate
    : fail("run directory must be inside this squad's swarms directory");
}

/** `realpath` of the deepest existing ancestor, with the not-yet-existing tail re-attached lexically. */
function realOrSelf(target: string): string {
  try {
    return fs.realpathSync(target);
  } catch {
    // Not on disk (or unreadable): resolve what exists and keep the rest as written.
    const parent = path.dirname(target);
    return parent === target ? target : path.join(realOrSelf(parent), path.basename(target));
  }
}

/**
 * Checks one board-reported screenshot path. Relative paths resolve against the run directory.
 * Anything outside `roots`, with a `..` segment, a null byte, a URL scheme, a secret-looking
 * segment, a non-image extension, or a symlink leading outside `roots` is refused.
 */
export function checkArtifactPath(raw: string, runDir: string, roots: readonly string[]): PathCheck {
  const value = raw.trim();
  if (!value) return fail("empty path");
  if (hasControlChars(value)) return fail("path contains control characters or a null byte");
  if (value.startsWith("~") || URL_SCHEME_RE.test(value) || value.includes("://")) return fail("path must be a local file path");
  if (hasParentSegment(value)) return fail("path must not contain a '..' segment");
  if (hasSecretSegment(value)) return fail("path points at a secret-looking file");
  const ext = path.extname(value).toLowerCase();
  if (!(SWARM_IMAGE_EXTENSIONS as readonly string[]).includes(ext)) return fail(`unsupported image type ${JSON.stringify(ext)}`);
  const resolved = path.isAbsolute(value) ? path.normalize(value) : path.resolve(runDir, value);
  const allowed = roots.map((root) => path.resolve(root));
  if (!allowed.some((root) => isInside(root, resolved))) return fail("path is outside the run directory and approved artifact directories");
  const real = realOrSelf(resolved);
  if (!allowed.some((root) => isInside(realOrSelf(root), real))) return fail("path resolves outside the run directory and approved artifact directories");
  return { ok: true, path: isInside(path.resolve(runDir), resolved) ? path.relative(path.resolve(runDir), resolved) : resolved };
}
