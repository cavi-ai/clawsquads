// The seam between a squad manifest and the scoped fact store: where a squad's memory lives, and
// which scope a given caller is allowed to write to.
//
// Scope is derived from the manifest, never taken on trust from the caller. An agent that says it
// is `member-two` gets `member-two`'s scope because the manifest says so; there is no way to name a
// scope that the manifest does not describe.

import path from "node:path";

import type { MemoryScope } from "../memory/types.js";
import { listFirstClassMembers, type SquadManifest } from "../manifest/squad-manifest.js";
import { fail, type Failure } from "../values.js";

/** Memory tree location when the operator sets none. See resolveSquadMemoryDir. */
export const DEFAULT_MEMORY_DIR_NAME = ".memory";

/**
 * Where this squad's memory tree lives.
 *
 * The default sits beside the private workspaces rather than inside the shared directory, and that
 * is the entire privacy argument: `sharedDir` is mounted read-write into every member's sandbox, so
 * a memory tree placed there would let any member read every other member's file directly and make
 * the scope boundary decorative. `privateRoot` holds `<privateRoot>/<memberId>` and each member
 * mounts only its own, so `<privateRoot>/.memory` is reachable from the host — where these tools
 * run — and from no member's sandbox. A leading dot cannot collide with a member id, which is
 * lower-kebab and cannot start with one.
 *
 * An operator override holds every squad this install serves, so it gets one subdirectory per
 * squad id rather than one shared tree — several squads writing into the same directory would mix
 * their facts together.
 */
export function resolveSquadMemoryDir(
  manifest: SquadManifest,
  configuredDir?: string,
): string {
  const configured = configuredDir?.trim();
  if (configured) {
    return path.join(path.resolve(configured), manifest.id);
  }
  return path.join(manifest.privateRoot, DEFAULT_MEMORY_DIR_NAME);
}

export type ScopeResolution =
  | { ok: true; scope: MemoryScope; label: string }
  | Failure;

function describe(scope: MemoryScope): string {
  if (scope.member !== undefined) {
    return scope.domain !== undefined ? `${scope.domain}/${scope.member}` : scope.member;
  }
  return scope.domain !== undefined ? scope.domain : "squad";
}

/**
 * The scope a caller owns. A specialist that declares a domain files its facts under that domain, so its
 * domain peers can reach shared domain knowledge without reaching the member's own. The coordinator, and
 * any specialist with no domain, gets a member scope directly under the squad.
 */
export function resolveMemberScope(manifest: SquadManifest, agentId: string): ScopeResolution {
  const id = agentId.trim();
  if (!id) {
    return fail("no agent id was supplied");
  }

  const member = listFirstClassMembers(manifest).find((entry) => entry.id === id);
  if (member) {
    const scope: MemoryScope = {
      ...(member.domain ? { domain: member.domain } : {}),
      member: member.id,
    };
    return { ok: true, scope, label: describe(scope) };
  }

  // A backing workspace can keep private notes. It never owns a standing member's squad facts.
  if (manifest.ephemerals.some((ephemeral) => ephemeral.id === id)) {
    return fail(
      `${JSON.stringify(id)} is an ephemeral profile with no memory scope in the squad fact store. ` +
        "Store squad facts from the standing member that spawned it.",
    );
  }

  const known = listFirstClassMembers(manifest).map((entry) => entry.id);
  return fail(`${JSON.stringify(id)} is not a member of squad ${manifest.id}. Members: ${known.join(", ")}.`);
}

/**
 * Every scope a member may delete from: its own, its domain's, and the squad's. Domain- and
 * squad-shared facts are collectively owned, so any member that can write them can retract them;
 * another member's own scope is never in the list.
 */
export function writableScopes(manifest: SquadManifest, agentId: string): MemoryScope[] {
  const resolved = resolveMemberScope(manifest, agentId);
  if (!resolved.ok) {
    return [];
  }
  const { domain } = resolved.scope;
  return [resolved.scope, ...(domain !== undefined ? [{ domain }] : []), {}];
}

export type SquadScopeRequest = {
  /** The calling agent's own id. Resolved through the manifest. */
  agent?: string;
  /** Write to the squad-shared scope instead of the caller's own. */
  shared?: boolean;
  /** Write to the caller's domain-shared scope instead of its own member scope. */
  domainShared?: boolean;
};

/**
 * Turn a tool call into a scope.
 *
 * `shared` widens to the whole squad. `domainShared` widens to the caller's domain, and is refused
 * for a member that has none — silently writing such a fact to the squad scope would broadcast
 * something the caller asked to keep inside a domain.
 */
export function resolveScopeRequest(
  manifest: SquadManifest,
  request: SquadScopeRequest,
): ScopeResolution {
  if (request.shared) {
    return { ok: true, scope: {}, label: "squad" };
  }
  if (!request.agent) {
    return fail(
      "no agent id was supplied. Pass your own agent id as agentId, or set shared:true to use the " +
        "squad-wide scope.",
    );
  }

  const resolved = resolveMemberScope(manifest, request.agent);
  if (!resolved.ok) {
    return resolved;
  }
  if (!request.domainShared) {
    return resolved;
  }

  const { domain } = resolved.scope;
  if (domain === undefined) {
    return fail(
      `${JSON.stringify(request.agent)} declares no domain, so it has no domain-shared scope. ` +
        `Use your own scope, or shared:true for the whole squad.`,
    );
  }
  return { ok: true, scope: { domain }, label: domain };
}
