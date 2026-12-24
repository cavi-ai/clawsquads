// Where a scope's facts live on disk. The base directory is injected by the caller — this module
// reads no env vars and assumes no checkout layout, so a squad's memory tree is wherever the
// operator pointed it.
//
//   {}                 <base>/shared.md
//   { member }         <base>/members/<member>.md
//   { domain }         <base>/domains/<domain>/shared.md
//   { domain, member } <base>/domains/<domain>/members/<member>.md
//
// The domainless member path is what makes this fit a squad: the coordinator owns no domain, and a specialist
// may not declare one, so a member file cannot be required to sit under a domain directory.

import { join } from "node:path";

import type { MemoryScope } from "./types.js";

/** Same lower-kebab shape squad ids and domains use, so a scope segment is always a safe filename. */
const SEGMENT_RE = /^[a-z0-9][a-z0-9-]*$/;

export function assertValidScopeSegment(value: string, kind: "domain" | "member"): void {
  if (!SEGMENT_RE.test(value)) {
    throw new Error(
      `invalid ${kind} ${JSON.stringify(value)}: must be lower-kebab (${String(SEGMENT_RE)})`,
    );
  }
}

/** Canonical markdown file for a scope. Throws on a segment that is not a safe filename. */
export function factsFilePath(baseDir: string, scope: MemoryScope = {}): string {
  if (scope.member !== undefined) {
    assertValidScopeSegment(scope.member, "member");
    if (scope.domain === undefined) {
      return join(baseDir, "members", `${scope.member}.md`);
    }
    assertValidScopeSegment(scope.domain, "domain");
    return join(baseDir, "domains", scope.domain, "members", `${scope.member}.md`);
  }
  if (scope.domain !== undefined) {
    assertValidScopeSegment(scope.domain, "domain");
    return join(baseDir, "domains", scope.domain, "shared.md");
  }
  return join(baseDir, "shared.md");
}

/** Derived, rebuildable search index. A dotfile, because it is never the source of truth. */
export function indexPath(baseDir: string): string {
  return join(baseDir, ".index.sqlite");
}
