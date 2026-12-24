// Name/emoji from a workspace `IDENTITY.md`. The plugin SDK exports `resolveAgentAvatar` (which reads
// this file for the avatar) but no reader for the file's other fields, so the plugin parses it with
// the host's own line format (`src/agents/identity-file.ts` parseIdentityMarkdown / parseIdentityLine /
// IDENTITY_PLACEHOLDER_VALUES, host `bb812693`). The file must sit inside the agent's workspace and
// stay under the host's size cap; anything else is "no identity". Parsed results are cached per path
// and revalidated by stat, so a snapshot over many members re-reads only a file that changed.
import fs from "node:fs";
import path from "node:path";

const IDENTITY_FILENAME = "IDENTITY.md";
/** The host's cap (`MAX_IDENTITY_FILE_BYTES`): room for a 2 MiB avatar as a data URL plus fields. */
const MAX_IDENTITY_FILE_BYTES = 4 * 1024 * 1024;

export type WorkspaceIdentity = { name?: string; emoji?: string };

const PLACEHOLDER_VALUES = new Set([
  "not set yet",
  "pick something you like",
  "ai? robot? familiar? ghost in the machine? something weirder?",
  "how do you come across? sharp? warm? chaotic? calm?",
  "your signature - pick one that feels right",
  "workspace-relative path, http(s) url, or data uri",
]);

function stripDecoration(value: string): string {
  return value.replace(/^[*_`\s]+|[*_`\s]+$/g, "").trim();
}

function normalizePlaceholder(value: string): string {
  let normalized = value.trim();
  normalized = stripDecoration(normalized);
  if (normalized.startsWith("(") && normalized.endsWith(")")) normalized = normalized.slice(1, -1).trim();
  normalized = normalized.replace(/[–—]/g, "-");
  return normalized.replace(/\s+/g, " ").toLowerCase();
}

/** The `name` / `emoji` fields of an IDENTITY.md body, last occurrence wins (as in the host). */
export function parseIdentityNameEmoji(content: string): WorkspaceIdentity {
  const out: WorkspaceIdentity = {};
  for (const line of content.split(/\r?\n/)) {
    const cleaned = line.trim().replace(/^\s*-\s*/, "");
    const colon = cleaned.indexOf(":");
    if (colon === -1) continue;
    const label = cleaned.slice(0, colon).replace(/[*_`]/g, "").toLowerCase();
    if (label !== "name" && label !== "emoji") continue;
    const value = stripDecoration(cleaned.slice(colon + 1));
    if (!value || PLACEHOLDER_VALUES.has(normalizePlaceholder(value))) continue;
    out[label] = value;
  }
  return out;
}

function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

type CacheEntry = { key: string; identity: WorkspaceIdentity | undefined };
const cache = new Map<string, CacheEntry>();

/** `workspaceDir/IDENTITY.md` name/emoji, or `undefined` when absent, unreadable, oversized or outside the workspace. */
export function readWorkspaceIdentity(workspaceDir: string): WorkspaceIdentity | undefined {
  try {
    const root = fs.realpathSync(workspaceDir);
    const file = fs.realpathSync(path.join(root, IDENTITY_FILENAME));
    if (!isInside(root, file)) return undefined;
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_IDENTITY_FILE_BYTES) return undefined;
    const key = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    const hit = cache.get(file);
    if (hit && hit.key === key) return hit.identity;
    const parsed = parseIdentityNameEmoji(fs.readFileSync(file, "utf8"));
    const identity = parsed.name || parsed.emoji ? parsed : undefined;
    cache.set(file, { key, identity });
    return identity;
  } catch {
    // No readable identity file: the member has no host identity.
    return undefined;
  }
}
