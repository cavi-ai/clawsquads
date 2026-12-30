// Lean director/orchestrator tool profiles and unbounded-director detection.
//
// Coordinators and domain leads that delegate work to scoped ephemerals should NOT carry a full
// MCP tool catalog in every prompt. `squad-config-patch.ts` auto-appends `MEMBER_GRANTED_TOOLS`
// (plus `COORDINATOR_DASHBOARD_TOOLS` and, unless disabled, `COORDINATOR_GRANTED_TOOLS` for
// coordinators), so the manifest `tools.allow` list stays limited to core orchestration tools.
import type { SquadCoordinator, SquadFirstClassMember, SquadManifest, SquadSpecialist } from "../manifest/squad-manifest.js";

/**
 * Canonical lean tool allowlist for coordinators and domain directors that delegate execution to
 * scoped specialists or ephemerals. Provisioning (`squad-config-patch.ts`) automatically appends
 * `MEMBER_GRANTED_TOOLS` and coordinator grants on top of this list.
 */
export const DIRECTOR_ORCHESTRATOR_TOOLS = [
  "read",
  "write",
  "edit",
  "memory_search",
  "memory_get",
  "sessions_spawn",
  "agents_wait",
  "sessions_list",
  "sessions_history",
] as const;

export type DirectorOrchestratorTool = (typeof DIRECTOR_ORCHESTRATOR_TOOLS)[number];

export type DirectorProfileId =
  | "media-director"
  | "music-director"
  | "visual-director"
  | "engineering-lead";

export type DirectorProfile = {
  id: DirectorProfileId;
  role: string;
  domain: string;
  purpose: string;
  tools: { allow: readonly string[] };
};

const DIRECTOR_ROLE_RE = /\b(?:director|lead|producer|orchestrator|coordinator|architect)\b/i;

/**
 * Domain director presets ready to copy into squad manifests or proposals. Each preset stays on
 * the lean orchestration tool surface, adding only minimal read-only inspection tools where a
 * director must evaluate deliverables directly (for example `view_image` for visual review).
 */
export const DOMAIN_DIRECTOR_PRESETS: Readonly<Record<DirectorProfileId, DirectorProfile>> = {
  "media-director": {
    id: "media-director",
    role: "media director",
    domain: "media",
    purpose: "Coordinates creative brief, audio, voice, visual, caption, and release lanes without carrying generation MCP schemas.",
    tools: { allow: [...DIRECTOR_ORCHESTRATOR_TOOLS] },
  },
  "music-director": {
    id: "music-director",
    role: "music director",
    domain: "audio",
    purpose: "Directs composition, stems, voice, and mix-review lanes and records approved sonic continuity decisions.",
    tools: { allow: [...DIRECTOR_ORCHESTRATOR_TOOLS] },
  },
  "visual-director": {
    id: "visual-director",
    role: "visual director",
    domain: "visual",
    purpose: "Directs storyboard, scene, pacing, and caption lanes and inspects rendered frames before approval.",
    tools: { allow: [...DIRECTOR_ORCHESTRATOR_TOOLS, "view_image"] },
  },
  "engineering-lead": {
    id: "engineering-lead",
    role: "engineering lead",
    domain: "engineering",
    purpose: "Coordinates audit, build, UI craft, hygiene, and review lanes while leaving repo execution tools to scoped workers.",
    tools: { allow: [...DIRECTOR_ORCHESTRATOR_TOOLS] },
  },
};

export function getDirectorProfile(id: DirectorProfileId): DirectorProfile {
  return DOMAIN_DIRECTOR_PRESETS[id];
}

export function listDirectorProfiles(): DirectorProfile[] {
  return Object.values(DOMAIN_DIRECTOR_PRESETS);
}

/** True when a member role or domain labels a directing/orchestrating role. */
export function isDirectorRole(roleOrDomain?: string): boolean {
  return typeof roleOrDomain === "string" && DIRECTOR_ROLE_RE.test(roleOrDomain);
}

type SpecialistLike = (SquadCoordinator | SquadSpecialist | SquadFirstClassMember) & {
  domain?: string;
  delegates?: string[];
};

const HEAVY_EXECUTION_TOOLS = new Set([
  "exec",
  "process",
  "music_generate",
  "video_generate",
  "image_generate",
  "code_execution",
]);

/**
 * True when a managed coordinator or director declares an explicit `tools.allow` that still pulls
 * in MCP wildcards (`*__*`) or heavy execution tools directly while the squad declares ephemerals.
 */
export function isOverbroadDirectorAllowlist(manifest: SquadManifest, member: SpecialistLike): boolean {
  if (!manifest.ephemerals.length) return false;
  const allow = member.tools?.allow;
  if (!Array.isArray(allow) || !allow.length) return false;
  const isDirector =
    member.id === manifest.coordinator.id ||
    isDirectorRole(member.role) ||
    Boolean(member.domain && isDirectorRole(member.domain)) ||
    Boolean(Array.isArray(member.delegates) && member.delegates.length > 0);
  if (!isDirector) return false;
  return allow.some((entry) => {
    const trimmed = entry.trim().toLowerCase();
    return trimmed.includes("__*") || HEAVY_EXECUTION_TOOLS.has(trimmed);
  });
}

/**
 * True when a coordinator — or a specialist with a director/domain-lead role or delegates —
 * omits `tools.allow` while the squad declares ephemeral profiles. Without an explicit allowlist,
 * the lead can inherit broad host and MCP tool schemas on every turn instead of delegating to
 * scoped lanes.
 */
export function isUnboundedDirector(manifest: SquadManifest, member: SpecialistLike): boolean {
  if (!manifest.ephemerals.length) return false;
  if (Array.isArray(member.tools?.allow) && member.tools.allow.length > 0) return false;
  if (member.id === manifest.coordinator.id) return true;
  if (isDirectorRole(member.role)) return true;
  if (member.domain && isDirectorRole(member.domain)) return true;
  if (Array.isArray(member.delegates) && member.delegates.length > 0) return true;
  return false;
}
