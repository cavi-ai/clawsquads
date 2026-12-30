// Ephemeral profile schema and shared profile primitives, extracted from squad-manifest.ts
// to keep both modules concise and well within the file-size budget.
import { z } from "zod";
import { ephemeralIdentitySchema } from "./presentation-schema.js";
import { ephemeralRuntimeSchema, openShellPolicyConfigSchema } from "./runtime-schema.js";
import { toolArgRuleSchema } from "./tool-policy-schema.js";
import { PRIVATE_MEMORY_TOOLS, PROFILE_THINKING_LEVELS } from "../tab-rules/edit-model.js";
import { exactLaneModel, laneModelKey } from "./lane-model-key.js";

export const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

export const squadIdSchema = z
  .string()
  .min(1)
  .max(48)
  .regex(ID_PATTERN, "ids use lower-kebab: a-z, 0-9, dashes, no leading dash");

export const roleSchema = z.string().min(1).max(120);

/**
 * A domain is a routing key, not prose: specialists that share one share a memory scope, and that scope
 * is a directory name. Same lower-kebab shape as an id so the two can never disagree about what is
 * a legal path segment.
 */
export const domainSchema = z
  .string()
  .min(1)
  .max(48)
  .regex(ID_PATTERN, "domains use lower-kebab: a-z, 0-9, dashes, no leading dash");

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
export const profileThinkingSchema = z.enum(PROFILE_THINKING_LEVELS);
export type ThinkingLevel = z.infer<typeof profileThinkingSchema>;

export function effortToThinking(effort: ProfileEffort): ThinkingLevel {
  return effort === "none" ? "off" : effort;
}

export function thinkingToEffort(thinking: ThinkingLevel): ProfileEffort {
  return thinking === "off" ? "none" : thinking;
}

/** A short-lived run. Tool policies enforce at runtime by default; backing isolation requires `isolation: "backing"`, `memory: "private"`, or `openshellPolicy`. */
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
    /** Optional allowlist of exact models a caller may choose per spawn (`params.model`). */
    allowedModels: z.array(z.string().min(1).max(200)).min(1).max(16).optional(),
    thinking: profileThinkingSchema.optional(),
    /** Portable reasoning effort level; maps to `thinking` when `thinking` is omitted. */
    effort: profileEffortSchema.optional(),
    /** Operating persona and guardrails in Markdown; materialized on backed ephemerals. */
    persona: profilePersonaSchema.optional(),
    /** Tool policy for the spawned run (name lists plus optional argument-level rules). */
    tools: z
      .object({
        allow: z.array(z.string().min(1)).optional(),
        deny: z.array(z.string().min(1)).optional(),
        rules: z.array(toolArgRuleSchema).max(64).optional(),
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

export type SquadEphemeral = z.infer<typeof squadEphemeralSchema>;

/** Unique ordered models permitted for a profile (`model` first when declared, then `allowedModels`). */
export function profilePermittedModels(profile: { model?: string; allowedModels?: readonly string[] }): string[] {
  if (!profile.allowedModels?.length) return profile.model ? [profile.model] : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...(profile.model ? [profile.model] : []), ...profile.allowedModels]) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = exactLaneModel(trimmed) ? laneModelKey(trimmed) : trimmed;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

// Keep the underlying object available to the scan proposal's safe field projection.
export const checkedEphemeralSchema = squadEphemeralSchema.superRefine((profile, ctx) => {
  if (profile.allowedModels) {
    const seen = new Set<string>();
    profile.allowedModels.forEach((entry, index) => {
      const trimmed = entry.trim();
      if (!trimmed) {
        ctx.addIssue({ code: "custom", path: ["allowedModels", index], message: "allowedModels entries must not be blank." });
        return;
      }
      const key = exactLaneModel(trimmed) ? laneModelKey(trimmed) : trimmed;
      if (seen.has(key)) {
        ctx.addIssue({ code: "custom", path: ["allowedModels", index], message: `Duplicate allowedModels entry ${JSON.stringify(entry)}.` });
        return;
      }
      seen.add(key);
    });
  }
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
