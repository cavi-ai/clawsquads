// Squad manifest: the single declarative file an operator writes to describe a team.
//
// Three tiers, deliberately distinct:
//   - coordinator / specialists  → first-class agents. Own a private workspace, an agent entry, and identity.
//   - ephemerals → spawn profiles. A tool allowlist adds a backing workspace. Private memory
//                  keeps notes for the profile's owner across otherwise independent sessions.
//
// Everything the provisioner does is derived from this file, so the manifest is the only thing an
// operator edits to change squad shape.
import path from "node:path";
import { z } from "zod";
import { AGENT_ROLES, isRoleRef, parseRoleRef } from "./role-source.js";
import { SQUAD_VERSION_DEFAULT, SQUAD_VERSION_PATTERN } from "./squad-version.js";
import { isStockRef, resolveStockTemplate } from "../templates/stock-templates.js";
import { isBundledPortrait } from "../templates/bundled-portraits.js";
import { findDuplicateStepIds } from "./step-ids.js";
import { AVATAR_MAX_CHARS, PRIVATE_MEMORY_TOOLS, PROFILE_THINKING_LEVELS } from "../tab-rules/edit-model.js";
import { failureText } from "../values.js";
import {
  ephemeralRuntimeSchema,
  memberRuntimeSchema,
  memberVoiceSchema,
  openShellPolicyConfigSchema,
} from "./runtime-schema.js";

export {
  ACP_ID_RE,
  EPHEMERAL_RUNTIME_TYPES,
  MEMBER_RUNTIME_TYPES,
  OPENSHELL_BINARY_PATH_RE,
  OPENSHELL_HOST_RE,
  OPENSHELL_LANDLOCK_MODES,
  OPENSHELL_NETWORK_PRESETS,
  VOICE_AUTO_MODES,
  VOICE_PROVIDER_RE,
  acpRuntimeConfigSchema,
  ephemeralRuntimeSchema,
  memberRuntimeSchema,
  memberRuntimeTypeSchema,
  memberVoiceSchema,
  openShellEndpointSchema,
  openShellPolicyConfigSchema,
  type EphemeralRuntimeType,
  type MemberRuntimeType,
  type OpenShellLandlockMode,
  type OpenShellNetworkPreset,
  type SquadAcpRuntimeConfig,
  type SquadMemberRuntime,
  type SquadMemberVoice,
  type SquadOpenShellEndpoint,
  type SquadOpenShellPolicyConfig,
} from "./runtime-schema.js";

const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

const squadIdSchema = z
  .string()
  .min(1)
  .max(48)
  .regex(ID_PATTERN, "ids use lower-kebab: a-z, 0-9, dashes, no leading dash");

const roleSchema = z.string().min(1).max(120);

export const sharedWithTargetSchema = z
  .string()
  .min(1)
  .max(48)
  .refine((value) => value === "*" || ID_PATTERN.test(value), 'sharedWith entries must be "*" or a lower-kebab squad id');

export const PROFILE_PERSONA_MAX = 16_384;
const PERSONA_CONTROL_CHAR_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/;
export const profilePersonaSchema = z
  .string()
  .min(1)
  .max(PROFILE_PERSONA_MAX)
  .refine((value) => value.trim().length > 0, "persona must contain text")
  .refine((value) => !PERSONA_CONTROL_CHAR_RE.test(value), "persona must not contain control characters");

export const PROFILE_EFFORT_LEVELS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export const profileEffortSchema = z.enum(PROFILE_EFFORT_LEVELS);
export type ProfileEffort = z.infer<typeof profileEffortSchema>;
export { PRIVATE_MEMORY_TOOLS, PROFILE_THINKING_LEVELS };
export const profileThinkingSchema = z.enum(PROFILE_THINKING_LEVELS);
export type ThinkingLevel = z.infer<typeof profileThinkingSchema>;

export function effortToThinking(effort: ProfileEffort): ThinkingLevel {
  return effort === "none" ? "off" : effort;
}

export function thinkingToEffort(thinking: ThinkingLevel): ProfileEffort {
  return thinking === "off" ? "none" : thinking;
}

/** Squad-wide tab UI settings: which skin to render, which dashboards to offer, and where. */
const squadUiSettingsSchema = z
  .object({
    skin: z.string().min(1).max(64).optional(),
    dashboards: z.array(z.string().min(1).max(64)).max(16).optional(),
    skinsDir: z.string().min(1).optional(),
    dashboardsDir: z.string().min(1).optional(),
    /** How the tab marks a card reaching done: a silent banner, a banner plus an 8-bit fanfare, or
     * nothing at all. Absent means "banner". */
    victory: z.enum(["banner", "chiptune", "silent"]).optional(),
    /** Optional naming theme id (e.g. "hip-hop", "cyberpunk", "studio") used when suggesting personal names. */
    namingTheme: z.string().min(1).max(80).optional(),
  })
  .strict();

/**
 * A domain is a routing key, not prose: specialists that share one share a memory scope, and that scope
 * is a directory name. Same lower-kebab shape as an id so the two can never disagree about what is
 * a legal path segment.
 */
const domainSchema = z
  .string()
  .min(1)
  .max(48)
  .regex(ID_PATTERN, "domains use lower-kebab: a-z, 0-9, dashes, no leading dash");

/** Reference from a consumer squad to a specialist owned by another home squad. */
export const squadSharedRefSchema = z
  .object({
    id: squadIdSchema,
    homeSquad: squadIdSchema,
    role: roleSchema.optional(),
    domain: domainSchema.optional(),
  })
  .strict();

const AVATAR_DATA_URI_PATTERN = /^data:image\/(png|jpeg|gif|webp|svg\+xml);base64,/;

/** True if any path segment (either separator) is exactly "..". */
function hasParentSegment(value: string): boolean {
  return value.split(/[\\/]/).some((segment) => segment === "..");
}

/**
 * Cosmetic identity for a first-class member: name, emoji, avatar, theme. None of it is read here —
 * `avatar` is a data URI, a bundled portrait, or a path resolved against the manifest directory.
 * A `..` segment is refused before anything can walk out of that directory.
 */
export const memberIdentitySchema = z
  .object({
    /** Display name shown in the tab. */
    name: z.string().min(1).max(80).optional(),
    /** A single emoji (or short glyph) shown next to the member. */
    emoji: z.string().min(1).max(16).optional(),
    /** A data URI, bundled portrait, or path resolved against the manifest's directory. */
    avatar: z.string().min(1).max(AVATAR_MAX_CHARS).optional(),
    /** The host identity theme (`agents.entries.<id>.identity.theme`); not the tab skin. */
    theme: z.string().min(1).max(80).optional(),
  })
  .strict()
  .superRefine((identity, ctx) => {
    if (identity.avatar === undefined) return;
    if (AVATAR_DATA_URI_PATTERN.test(identity.avatar)) return;
    if (hasParentSegment(identity.avatar)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["avatar"],
        message: 'avatar path must not contain a ".." segment',
      });
    }
  });

/** Profile identity is cosmetic. Its tool policy determines whether it has a backing workspace. */
const ephemeralIdentitySchema = z
  .object({
    name: z.string().min(1).max(80).optional(),
    emoji: z.string().min(1).max(16).optional(),
    avatar: z.string().refine(isBundledPortrait, "expected a bundled portrait").optional(),
  })
  .strict();

/**
 * A first-class squad member: one configured agent with a private workspace. `role` is
 * model-visible squad context, not an access boundary; isolation comes from the workspace and the
 * sandbox mount set.
 */
/** A standing member's tool loadout: the shape an ephemeral's `tools` has, with a non-empty `allow`. */
export const squadMemberToolsSchema = z
  .object({
    allow: z.array(z.string().min(1)).min(1, "tools.allow must list at least one tool").optional(),
    deny: z.array(z.string().min(1)).optional(),
  })
  .strict();
export type SquadMemberTools = z.infer<typeof squadMemberToolsSchema>;

const squadMemberBaseSchema = z.object({
  id: squadIdSchema,
  role: roleSchema.optional(),
  model: z.string().min(1).optional(),
  /**
   * Where the agent comes from: `agent` (`up` creates a host agent with `agents add` and seeds its
   * workspace), `template` (`up` runs `templates add` on `template`; the host picks the workspace),
   * or `host` (an agent the roster already has; the squad attaches it and never creates or removes it).
   */
  source: z.enum(["agent", "template", "host"]).default("agent"),
  /** A Template source for `source: "template"`: a package directory (absolute or relative to the
   * manifest), a ClawHub reference such as `@publisher/slug`, or a host role such as `role:researcher`. */
  template: z.string().min(1).optional(),
  /** Extra absolute host roots this member alone may mount. */
  extraSharedRoots: z.array(z.string()).optional(),
  /** Cosmetic only: name, emoji, avatar, theme. Never an access boundary. */
  identity: memberIdentitySchema.optional(),
  /** Optional vendor-agnostic custom voice configuration (not inherited by ephemerals). */
  voice: memberVoiceSchema.optional(),
  /** Grants the `lobster` tool (spec slice 5). Unset defaults to "on" for the coordinator, "off"
   * for a specialist — see squad-config-patch.ts's buildMemberConfigPatch. */
  lobster: z.boolean().optional(),
  /** The member's own tool loadout. `allow` narrows what the host offers it; `deny` removes tools. */
  tools: squadMemberToolsSchema.optional(),
  /** Skill refs (`SKILL.md` file or directory) materialized into the member workspace on `up`. */
  skills: z.array(z.string().min(1).max(300)).max(32).optional(),
  /** Operating persona and guardrails in Markdown, materialized as `PERSONA.md` on `up`. */
  persona: profilePersonaSchema.optional(),
  /** Portable reasoning effort level; preserved alongside host-specific thinking levels. */
  effort: profileEffortSchema.optional(),
  /** Optional declarative OpenShell network/landlock policy additions for this member. */
  openshellPolicy: openShellPolicyConfigSchema.optional(),
  /** Tokens this member may use in the last 24 hours or 7 days; at or over it, squad_assign gives it no new card. */
  budget: z.object({ tokens: z.number().int().positive(), period: z.enum(["day", "week"]) }).strict().optional(),
  /** Optional runtime selector ("native" default, or "acp" for an ACP-backed member). */
  runtime: memberRuntimeSchema.optional(),
  /** Consumer squad IDs allowed to reference this member as a shared cross-squad service, or ["*"]. */
  sharedWith: z.array(sharedWithTargetSchema).max(64).optional(),
});

export const squadCoordinatorSchema = squadMemberBaseSchema.strict();

export const squadSpecialistSchema = squadMemberBaseSchema
  .extend({
    /** Domain this specialist owns. Model-visible routing context, and its shared memory scope. */
    domain: domainSchema.optional(),
    /** Explicit specialist targets for native sessions_spawn. */
    delegates: z.array(squadIdSchema).min(1).max(31).optional(),
  })
  .strict();

/** A short-lived run. An explicit tool allowlist gives it a separate, reusable backing workspace. */
export const squadEphemeralSchema = z
  .object({
    id: squadIdSchema,
    role: roleSchema.optional(),
    /** What this profile is for. Surfaced to the spawning agent so it can pick the right one. */
    purpose: z.string().min(1).max(280),
    /** The standing member permitted to spawn this profile. */
    owner: squadIdSchema.optional(),
    /** Optional domain boundary; specialists may only spawn profiles matching their domain (or unscoped ones). */
    domain: domainSchema.optional(),
    /** Search the backing workspace's native memory files across runs, scoped to this owner. */
    memory: z.literal("private").optional(),
    model: z.string().min(1).optional(),
    thinking: profileThinkingSchema.optional(),
    /** Portable reasoning effort level; maps to `thinking` when `thinking` is omitted. */
    effort: profileEffortSchema.optional(),
    /** Operating persona and guardrails in Markdown; materialized on backed ephemerals. */
    persona: profilePersonaSchema.optional(),
    /** Tool policy for the spawned run. Omitted means the spawn seam's own default applies. */
    tools: z
      .object({
        allow: z.array(z.string().min(1)).optional(),
        deny: z.array(z.string().min(1)).optional(),
      })
      .strict()
      .optional(),
    /** Skills this profile should have loaded. Separates the agent from the skills it operates. */
    skills: z.array(z.string().min(1)).optional(),
    /** Absolute host roots this profile may mount, beyond the squad shared root. */
    sharedRoots: z.array(z.string()).optional(),
    /** Run timeout for the spawned profile, in seconds. */
    runTimeoutSeconds: z.number().int().nonnegative().optional(),
    /** Cosmetic only: an emoji or bundled portrait. */
    identity: ephemeralIdentitySchema.optional(),
    /** Optional declarative OpenShell network/landlock policy additions for this ephemeral profile. */
    openshellPolicy: openShellPolicyConfigSchema.optional(),
    /** Optional spawn runtime ("subagent" default, or "acp" when ACP execution is explicitly permitted). */
    runtime: ephemeralRuntimeSchema.optional(),
    /** Isolation mode: "runtime" (default, zero persistent backing agent) or "backing" (persistent *-eph-* agent). */
    isolation: z.enum(["runtime", "backing"]).optional(),
  })
  .strict();


// Keep the underlying object available to the scan proposal's safe field projection.
const checkedEphemeralSchema = squadEphemeralSchema.superRefine((profile, ctx) => {
  if (profile.isolation === "backing" && !profile.tools?.allow?.length) {
    ctx.addIssue({ code: "custom", path: ["tools", "allow"], message: "Backing isolation requires a non-empty tools.allow." });
  }
  if (profile.isolation === "runtime" && (profile.memory === "private" || profile.openshellPolicy !== undefined)) {
    ctx.addIssue({ code: "custom", path: ["isolation"], message: "Private memory and OpenShell policies require backing isolation." });
  }
  if (profile.memory !== "private") return;
  if (!profile.owner) {
    ctx.addIssue({ code: "custom", path: ["owner"], message: "Private memory needs one standing member as owner." });
  }
  if (PRIVATE_MEMORY_TOOLS.some((tool) => !profile.tools?.allow?.includes(tool) || profile.tools.deny?.includes(tool))) {
    ctx.addIssue({
      code: "custom", path: ["tools", "allow"],
      message: `Private memory needs explicit permission for ${PRIVATE_MEMORY_TOOLS.join(", ")}.`,
    });
  }
});

/** Mirrors card-spec.ts's SQUAD_CARD_PRIORITIES. Duplicated rather than imported: card-spec.ts
 * itself imports from this module, and importing it back here would make the two files a cycle. */
const WORKFLOW_STEP_PRIORITIES = ["low", "normal", "high", "urgent"] as const;

/**
 * One node in a squad workflow graph. `runner` names who does it — well-formedness only; whether
 * it names a real member (host or squad) is a doctor concern, exactly as host-member-missing
 * already works for other member references. `needs` are dangling-checked and cycle-checked the
 * same way, in squad-method.ts — this schema only owns the shape.
 */
export const squadWorkflowStepSchema = z
  .object({
    id: squadIdSchema,
    title: z.string().min(1).max(120),
    runner: squadIdSchema,
    needs: z.array(squadIdSchema).optional(),
    notes: z.string().min(1).max(2000).optional(),
    priority: z.enum(WORKFLOW_STEP_PRIORITIES).optional(),
    /** Optional human-in-the-loop approval gate emitted before this step in Lobster pipelines. */
    approval: z.object({ prompt: z.string().min(1).max(300) }).strict().optional(),
    /** Optional ephemeral profile id the runner should spawn (`eph:<id>`) for scoped tool work. */
    ephemeral: squadIdSchema.optional(),
    /** The runner consults its own private notes and keeps execution. Omit to delegate the work. */
    ephemeralMode: z.literal("context").optional(),
    /** Artifact paths consumed by this step (e.g. under `/squad`). */
    inputs: z.array(z.string().min(1).max(240)).max(16).optional(),
    /** Artifact paths produced by this step. */
    outputs: z.array(z.string().min(1).max(240)).max(16).optional(),
    /** Verification condition checked before marking this step complete. */
    check: z.string().min(1).max(1000).optional(),
  })
  .strict();

/** Both an edited manifest and a pending proposal must bind a context request to the runner's own notes. */
export function workflowContextError(step: SquadWorkflowStep, profiles: readonly SquadEphemeral[]): string | undefined {
  if (step.ephemeralMode !== "context") return;
  const profile = profiles.find((entry) => entry.id === step.ephemeral);
  if (profile?.memory !== "private" || profile.owner !== step.runner) {
    return "Context requires a private memory profile owned by this runner.";
  }
}

/**
 * A workflow: the graph engineering a specialist proposes and the operator approves. Steps are ordered
 * for display only — `needs` is what determines execution order, computed by squad-workflow.ts.
 */
export const squadWorkflowSchema = z
  .object({
    id: squadIdSchema,
    name: z.string().min(1).max(120).optional(),
    /** The operator's sentence describing what this workflow is for. */
    goal: z.string().min(1).max(2000).optional(),
    /** Id of a `projects` entry this workflow is scoped to; absent means squad-wide. */
    project: squadIdSchema.optional(),
    /** Optional workflow engine adapter id (runtime default: `"lobster"`). */
    engine: squadIdSchema.optional(),
    steps: z.array(squadWorkflowStepSchema).max(32),
  })
  .strict()
  .superRefine((workflow, ctx) => {
    for (const id of findDuplicateStepIds(workflow.steps)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["steps"],
        message: `step id ${JSON.stringify(id)} is used more than once`,
      });
    }
  });

/** A repo or project folder a workflow can be scoped to. `path` is host-absolute (checked in the manifest superRefine). */
export const squadProjectSchema = z
  .object({
    id: squadIdSchema,
    name: z.string().min(1).max(120).optional(),
    path: z.string().min(1).max(2000),
    /** `worktree`: each card in the project runs in its own git worktree on its own branch, reviewed before it merges. */
    isolate: z.enum(["worktree"]).optional(),
  })
  .strict();

/** Opt-in workflow audit configuration. Default is manual-only (zero background token spend). */
export const squadAuditSettingsSchema = z
  .object({
    enabled: z.boolean().default(false),
    schedule: z.enum(["manual", "after-run", "daily", "weekly"]).default("manual"),
    auditorModel: z.string().min(1).max(160).optional(),
    maxAuditsPerDay: z.number().int().min(1).max(20).default(3),
  })
  .strict();

export type SquadAuditSettings = z.infer<typeof squadAuditSettingsSchema>;

export const MODEL_ROUTING = ["current", "prefer-local", "local-only"] as const;
export const modelRoutingSchema = z.enum(MODEL_ROUTING);
export type ModelRouting = z.infer<typeof modelRoutingSchema>;

export const squadManifestSchema = z
  .object({
    /** Manifest shape version. Bumped only when the on-disk contract changes. */
    schemaVersion: z.literal(1),
    /** The squad's own version. Member Template packages are built with it and ledger stamps record it. */
    version: z.string().regex(SQUAD_VERSION_PATTERN, 'must be three numbers like "1.2.0"').default(SQUAD_VERSION_DEFAULT),
    id: squadIdSchema,
    modelRouting: modelRoutingSchema.optional(),
    /** What the members may use together in a rolling period; `warnAt` is the percent of it at which the tab warns. */
    budget: z.object({ tokens: z.number().int().positive(), period: z.enum(["day", "week", "month"]), warnAt: z.number().int().min(1).max(99).optional() }).strict().optional(),
    name: z.string().min(1).max(120).optional(),
    /**
     * Absolute host directory every first-class member mounts read-write. Members never mount each
     * other's private workspace, so this is the squad's only shared filesystem surface.
     */
    sharedDir: z.string().min(1),
    /**
     * Absolute host directory that holds `<privateRoot>/<memberId>`. Kept separate from sharedDir
     * so a shared root can never contain a private workspace.
     */
    privateRoot: z.string().min(1),
    /** Container path the shared directory is mounted at. */
    sharedMount: z.string().min(1).default("/squad"),
    coordinator: squadCoordinatorSchema,
    specialists: z.array(squadSpecialistSchema).max(32).default([]),
    /**
     * Cross-squad service references to standing members owned by another home squad. `.optional()`,
     * never `.default([])`, so manifests without shared refs are never modified on write-back.
     */
    sharedMembers: z.array(squadSharedRefSchema).max(32).optional(),
    ephemerals: z.array(checkedEphemeralSchema).max(64).default([]),
    /**
     * Workflow graphs a specialist has proposed and the operator approved: structural squad shape, next
     * to specialists and ephemerals, not cosmetics. `.optional()`, never `.default([])` — a defaulted
     * empty array would materialise `"workflows": []` into every manifest the tab writes back,
     * even one that never had the key. Read with `listWorkflows`, not `manifest.workflows ?? []`.
     */
    workflows: z.array(squadWorkflowSchema).max(16).optional(),
    /**
     * Repos or project folders workflows can be scoped to (`workflow.project`). `.optional()`, never
     * defaulted, for the same reason as `workflows`. Read with `listProjects`.
     */
    projects: z.array(squadProjectSchema).max(32).optional(),
    sandbox: z
      .object({
        /** Squad members are sandboxed by default; the mount set is the privacy boundary. */
        enabled: z.boolean().default(true),
        /** Absent follows the gateway's own sandbox backend. */
        backend: z.enum(["docker", "openshell"]).optional(),
        image: z.string().min(1).optional(),
        network: z.string().min(1).optional(),
        openshellPolicy: openShellPolicyConfigSchema.optional(),
      })
      .strict()
      .default({ enabled: true }),
    /** Tab UI settings: skin and dashboards. Optional — absent means the tab's own defaults. */
    ui: squadUiSettingsSchema.optional(),
    /** Opt-in workflow audit settings. Absent means manual on-demand grading only. */
    audit: squadAuditSettingsSchema.optional(),
    /** Optional default workflow engine adapter id for this squad (runtime default: `"lobster"`). */
    workflowEngine: squadIdSchema.optional(),
    /** Optional pluggable board adapter settings (auto-resolves to `"internal"` on OpenShell or when Workboard is disabled, else `"openclaw"`). */
    board: z
      .object({
        adapter: squadIdSchema.optional(),
      })
      .strict()
      .optional(),
    /** Optional pluggable memory adapter settings (runtime default: `"knowledge"`). */
    memory: z
      .object({
        adapter: squadIdSchema.optional(),
        vaultPath: z.string().min(1).max(1024).optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((manifest, ctx) => {
    // One id namespace across every tier: an ephemeral profile that shadows a real agent id would
    // make a spawn ambiguous between "use this profile" and "target that agent".
    const seen = new Map<string, string>();
    const claim = (id: string, tier: string, path: (string | number)[]) => {
      const existing = seen.get(id);
      if (existing) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path,
          message: `id ${JSON.stringify(id)} is already used by ${existing}`,
        });
        return;
      }
      seen.set(id, tier);
    };

    // `template` names where a template member comes from, and only a template member has one.
    const checkTemplate = (member: { source: string; template?: string }, at: (string | number)[]) => {
      if (member.source === "template" && !member.template) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [...at, "template"], message: 'source "template" needs a template' });
      } else if (member.source !== "template" && member.template !== undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [...at, "template"], message: 'template is only valid with source "template"' });
      } else if (member.template !== undefined && isRoleRef(member.template) && !parseRoleRef(member.template)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [...at, "template"],
          message: `unknown role; expected ${AGENT_ROLES.map((role) => `role:${role}`).join(", ")}`,
        });
      } else if (member.template !== undefined && isStockRef(member.template)) {
        const stock = resolveStockTemplate(member.template);
        if (!stock.ok) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [...at, "template"], message: failureText(stock) });
      }
    };
    checkTemplate(manifest.coordinator, ["coordinator"]);
    manifest.specialists.forEach((specialist, index) => checkTemplate(specialist, ["specialists", index]));

    claim(manifest.coordinator.id, "coordinator", ["coordinator", "id"]);
    manifest.specialists.forEach((specialist, index) => claim(specialist.id, "a specialist", ["specialists", index, "id"]));
    manifest.ephemerals.forEach((ephemeral, index) =>
      claim(ephemeral.id, "an ephemeral", ["ephemerals", index, "id"]),
    );
    manifest.sharedMembers?.forEach((ref, index) => {
      claim(ref.id, "a shared member", ["sharedMembers", index, "id"]);
      if (ref.homeSquad === manifest.id) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["sharedMembers", index, "homeSquad"],
          message: `shared member ${JSON.stringify(ref.id)} cannot reference its own squad ${JSON.stringify(manifest.id)} as homeSquad`,
        });
      }
    });

    const specialists = new Map(manifest.specialists.map((member, index) => [member.id, { member, index }]));
    const visiting = new Set<string>();
    const visited = new Set<string>();
    function visit(id: string) {
      if (visited.has(id)) return;
      const { member, index } = specialists.get(id)!;
      visiting.add(id);
      const path = ["specialists", index, "delegates"];
      if (member.delegates && member.source === "host") {
        ctx.addIssue({ code: "custom", path, message: "Manage an attached specialist's delegation in OpenClaw." });
      }
      if (member.delegates && (member.tools?.deny?.includes("sessions_spawn") ||
          (member.tools?.allow && !member.tools.allow.includes("sessions_spawn")))) {
        ctx.addIssue({ code: "custom", path, message: "A delegating specialist must allow sessions_spawn." });
      }
      member.delegates?.forEach((target, i, targets) => {
        if (!specialists.has(target) || targets.indexOf(target) !== i) {
          ctx.addIssue({ code: "custom", path: [...path, i], message: "Name each target specialist once." });
        } else if (visiting.has(target)) {
          ctx.addIssue({ code: "custom", path: [...path, i], message: "Specialist delegation cannot form a cycle." });
        } else visit(target);
      });
      visiting.delete(id);
      visited.add(id);
    }
    specialists.forEach((_, id) => visit(id));
    const standing = new Map(listFirstClassMembers(manifest).map((member) => [member.id, member]));
    manifest.ephemerals.forEach((profile, index) => {
      const owner = profile.owner ? standing.get(profile.owner) : undefined;
      if (profile.owner && (!owner || owner.tools?.deny?.includes("sessions_spawn") ||
          (owner.tools?.allow && !owner.tools.allow.includes("sessions_spawn")))) {
        ctx.addIssue({ code: "custom", path: ["ephemerals", index, "owner"], message: "Choose a standing member with sessions_spawn." });
      }
      if (owner && ephemeralSpawnIssue(profile, owner)) {
        ctx.addIssue({ code: "custom", path: ["ephemerals", index, "domain"], message: "Choose a domain the profile's owner can use." });
      }
      manifest.workflows?.forEach((workflow, w) => workflow.steps.forEach((step, s) => {
        if (step.ephemeral !== profile.id && !(profile.owner && step.runner === profile.id)) return;
        const issue = ephemeralSpawnIssue(profile, standing.get(step.runner));
        if (issue) ctx.addIssue({ code: "custom", path: ["workflows", w, "steps", s, "runner"], message: issue });
      }));
    });

    // Every host and container path is documented as absolute. `init` and presets resolve theirs
    // against cwd at creation time, but a hand-written manifest bypasses that — so a relative value
    // would silently resolve against process.cwd() at provision time, landing workspaces or mount
    // allowlist entries somewhere the operator never named. Refuse it here instead.
    const requireAbsolute = (value: string, label: string, at: (string | number)[]) => {
      if (!path.isAbsolute(value)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: at,
          message: `${label} must be an absolute path`,
        });
      }
    };

    requireAbsolute(manifest.sharedDir, "sharedDir", ["sharedDir"]);
    requireAbsolute(manifest.privateRoot, "privateRoot", ["privateRoot"]);
    requireAbsolute(manifest.sharedMount, "sharedMount", ["sharedMount"]);
    manifest.coordinator.extraSharedRoots?.forEach((root, index) =>
      requireAbsolute(root, "extraSharedRoots entry", ["coordinator", "extraSharedRoots", index]),
    );
    manifest.specialists.forEach((specialist, specialistIndex) =>
      specialist.extraSharedRoots?.forEach((root, index) =>
        requireAbsolute(root, "extraSharedRoots entry", ["specialists", specialistIndex, "extraSharedRoots", index]),
      ),
    );
    manifest.ephemerals.forEach((ephemeral, ephemeralIndex) =>
      ephemeral.sharedRoots?.forEach((root, index) =>
        requireAbsolute(root, "sharedRoots entry", ["ephemerals", ephemeralIndex, "sharedRoots", index]),
      ),
    );

    if (manifest.projects) {
      for (const id of findDuplicateStepIds(manifest.projects)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["projects"],
          message: `project id ${JSON.stringify(id)} is used more than once`,
        });
      }
      manifest.projects.forEach((project, index) =>
        requireAbsolute(project.path, "project path", ["projects", index, "path"]),
      );
    }
    const projectIds = new Set((manifest.projects ?? []).map((project) => project.id));
    manifest.workflows?.forEach((workflow, index) => {
      workflow.steps.forEach((step, i) => {
        const error = workflowContextError(step, manifest.ephemerals);
        if (error) ctx.addIssue({ code: "custom", path: ["workflows", index, "steps", i, "ephemeralMode"], message: error });
      });
      if (workflow.project !== undefined && !projectIds.has(workflow.project)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["workflows", index, "project"],
          message: `workflow ${JSON.stringify(workflow.id)} names project ${JSON.stringify(workflow.project)}, which is not in projects`,
        });
      }
    });

    // Workflow ids share a namespace with each other, not with member/ephemeral ids: a workflow is
    // not addressable as a spawn or dispatch target, so it cannot shadow one.
    if (manifest.workflows) {
      for (const id of findDuplicateStepIds(manifest.workflows)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["workflows"],
          message: `workflow id ${JSON.stringify(id)} is used more than once`,
        });
      }
    }
  });

export type SquadCoordinator = z.infer<typeof squadCoordinatorSchema>;
export type SquadSpecialist = z.infer<typeof squadSpecialistSchema>;
export type SquadSharedRef = z.infer<typeof squadSharedRefSchema>;
export type SquadEphemeral = z.infer<typeof squadEphemeralSchema>;
export type SquadManifest = z.infer<typeof squadManifestSchema>;

/** Only creation chooses a new backend. Reading an existing manifest must honor its host settings. */
export function newSquadSandbox(
  requested: Partial<SquadManifest["sandbox"]> = {},
  choice?: "openshell" | "docker" | "off",
): SquadManifest["sandbox"] {
  if (choice === "off" || (!choice && requested.enabled === false)) return { enabled: false };
  const backend = choice ?? requested.backend ?? "openshell";
  if (backend === "docker") {
    return { enabled: true, backend, ...(requested.image && { image: requested.image }), ...(requested.network && { network: requested.network }) };
  }
  return { enabled: true, backend, ...(requested.openshellPolicy && { openshellPolicy: requested.openshellPolicy }) };
}
export type SquadMemberIdentity = z.infer<typeof memberIdentitySchema>;
export type SquadUiSettings = z.infer<typeof squadUiSettingsSchema>;
export type SquadWorkflowStep = z.infer<typeof squadWorkflowStepSchema>;
export type SquadWorkflow = z.infer<typeof squadWorkflowSchema>;
export type SquadProject = z.infer<typeof squadProjectSchema>;

/** `manifest.workflows` is optional and never defaulted, so every caller reads it through here
 * instead of repeating `?? []` at each site. */
export function listWorkflows(manifest: SquadManifest): SquadWorkflow[] {
  return manifest.workflows ?? [];
}

/** `manifest.projects` is optional and never defaulted; read it through here. */
export function listProjects(manifest: SquadManifest): SquadProject[] {
  return manifest.projects ?? [];
}

/** A first-class member: coordinator or specialist. Ephemerals and shared service refs are excluded. */
export type SquadFirstClassMember = SquadCoordinator & Pick<SquadSpecialist, "domain" | "delegates"> & { tier: "coordinator" | "specialist" };

/** A roster entry for read/UI/routing views: owned first-class members plus cross-squad shared service refs. */
export type SquadRosterMember =
  | (SquadFirstClassMember & { shared?: false; homeSquad?: undefined })
  | (SquadSharedRef & { tier: "specialist"; shared: true });

export type SquadHostBoundary = "host-attached" | "fully-managed";

/** Reusing any host member does not confer authority over the host's identities or model routes. */
export function squadHostBoundary(squad: {
  coordinator: { source?: string };
  specialists: readonly { source?: string }[];
}): SquadHostBoundary {
  return squad.coordinator.source === "host" || squad.specialists.some((member) => member.source === "host")
    ? "host-attached"
    : "fully-managed";
}

/** Coordinator first, then specialists in declared order. The only list that maps onto owned agent entries. */
export function listFirstClassMembers(manifest: SquadManifest): SquadFirstClassMember[] {
  return [
    { ...manifest.coordinator, tier: "coordinator" as const },
    ...manifest.specialists.map((specialist) => ({ ...specialist, tier: "specialist" as const })),
  ];
}

/** `manifest.sharedMembers` is optional and never defaulted; read it through here. */
export function listSharedMembers(manifest: SquadManifest): SquadSharedRef[] {
  return manifest.sharedMembers ?? [];
}

/** Owned first-class members followed by cross-squad shared service references for read/UI/routing views. */
export function listRosterMembers(manifest: SquadManifest): SquadRosterMember[] {
  return [
    ...listFirstClassMembers(manifest),
    ...(manifest.sharedMembers ?? []).map((ref) => ({ ...ref, tier: "specialist" as const, shared: true as const })),
  ];
}

/** True when a home-owned member explicitly authorizes `consumerSquadId` (or `"*"`) to reference it. */
export function isSharedWithSquad(
  member: { sharedWith?: readonly string[] } | undefined,
  consumerSquadId: string,
): boolean {
  if (!member?.sharedWith?.length) return false;
  return member.sharedWith.includes("*") || member.sharedWith.includes(consumerSquadId);
}

export function ephemeralSpawnIssue(
  profile: Pick<SquadEphemeral, "id" | "owner" | "domain">,
  caller?: Pick<SquadFirstClassMember, "id" | "tier" | "domain">,
): string | undefined {
  if (profile.owner && profile.owner !== caller?.id) return `Only ${profile.owner} can spawn ${profile.id}.`;
  if (profile.domain && caller?.tier !== "coordinator" && profile.domain !== caller?.domain) {
    return `${profile.id} requires a coordinator or specialist in the ${profile.domain} domain.`;
  }
}

export type SquadManifestParse =
  | { ok: true; manifest: SquadManifest }
  | { ok: false; errors: string[]; settings: string[] };

/** Parses unknown manifest input into a squad, collecting every problem in one pass. `settings` names each setting a problem is about. */
export function parseSquadManifest(input: unknown): SquadManifestParse {
  const result = squadManifestSchema.safeParse(input);
  if (result.success) {
    return { ok: true, manifest: result.data };
  }
  return {
    ok: false,
    errors: result.error.issues.map((issue) =>
      issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message,
    ),
    settings: [...new Set(result.error.issues.filter((issue) => issue.path.length).map((issue) => issue.path.join(".")))],
  };
}
