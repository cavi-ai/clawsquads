// Runtime execution schemas shared by squad manifests: ACP member/ephemeral runtime blocks,
// OpenShell network/landlock policy config, and vendor-agnostic voice settings.
import path from "node:path";
import { z } from "zod";

export const RUNTIME_CONTROL_CHAR_RE = /[\x00-\x1f\x7f-\x9f]/;

export const MEMBER_RUNTIME_TYPES = ["native", "acp"] as const;
export const memberRuntimeTypeSchema = z.enum(MEMBER_RUNTIME_TYPES);
export type MemberRuntimeType = z.infer<typeof memberRuntimeTypeSchema>;

export const EPHEMERAL_RUNTIME_TYPES = ["subagent", "acp"] as const;
export const ephemeralRuntimeSchema = z.enum(EPHEMERAL_RUNTIME_TYPES);
export type EphemeralRuntimeType = z.infer<typeof ephemeralRuntimeSchema>;

export const ACP_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

/** Vendor-agnostic ACP runtime configuration for a standing squad member. */
export const acpRuntimeConfigSchema = z
  .object({
    /** Generic ACP agent id (e.g. "antigravity", "claude-code", "codex", "opencode"). */
    agent: z
      .string()
      .refine((value) => !RUNTIME_CONTROL_CHAR_RE.test(value), "agent must not contain control characters")
      .trim()
      .min(1, "ACP agent id is required")
      .max(64)
      .regex(ACP_ID_RE, "agent must start with a letter or digit and use only letters, digits, dots, dashes, or underscores"),
    /** Optional ACP backend id (inherits host `acp.backend` when omitted). */
    backend: z
      .string()
      .refine((value) => !RUNTIME_CONTROL_CHAR_RE.test(value), "backend must not contain control characters")
      .trim()
      .min(1)
      .max(64)
      .regex(ACP_ID_RE, "backend must start with a letter or digit and use only letters, digits, dots, dashes, or underscores")
      .optional(),
    /** Optional model identifier passed to the ACP agent. */
    model: z
      .string()
      .refine((value) => !RUNTIME_CONTROL_CHAR_RE.test(value), "model must not contain control characters")
      .trim()
      .min(1)
      .max(160)
      .optional(),
    /** Optional absolute working directory for the ACP session. */
    cwd: z
      .string()
      .refine((value) => !RUNTIME_CONTROL_CHAR_RE.test(value), "cwd must not contain control characters")
      .trim()
      .min(1)
      .max(1024)
      .refine((value) => path.isAbsolute(value), "ACP working directory must be an absolute path")
      .optional(),
    /** Enable native Swarm directory/tool sync (`<sharedDir>/swarms/`) for this member. */
    swarm: z.boolean().optional(),
  })
  .strict();
export type SquadAcpRuntimeConfig = z.infer<typeof acpRuntimeConfigSchema>;

/** Optional runtime selector on a standing squad member. */
export const memberRuntimeSchema = z
  .object({
    type: memberRuntimeTypeSchema,
    acp: acpRuntimeConfigSchema.optional(),
  })
  .strict()
  .superRefine((runtime, ctx) => {
    if (runtime.type === "acp" && !runtime.acp) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["acp"],
        message: "ACP runtime requires an acp.agent configuration",
      });
    }
    if (runtime.type === "native" && runtime.acp !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["acp"],
        message: "acp settings are only valid when runtime.type is \"acp\"",
      });
    }
  });
export type SquadMemberRuntime = z.infer<typeof memberRuntimeSchema>;

export const VOICE_AUTO_MODES = ["off", "always", "inbound", "tagged"] as const;
export const VOICE_PROVIDER_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

export const OPENSHELL_NETWORK_PRESETS = ["github", "npm", "pypi"] as const;
export type OpenShellNetworkPreset = (typeof OPENSHELL_NETWORK_PRESETS)[number];
export const OPENSHELL_LANDLOCK_MODES = ["best_effort", "hard_requirement"] as const;
export type OpenShellLandlockMode = (typeof OPENSHELL_LANDLOCK_MODES)[number];
export const OPENSHELL_HOST_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9.-]{0,251}[a-zA-Z0-9])?$/;
export const OPENSHELL_BINARY_PATH_RE = /^(?!.*\/\.{1,2}(?:\/|$))\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+$/;

export const openShellEndpointSchema = z
  .object({
    host: z.string().trim().regex(OPENSHELL_HOST_RE, "host must be a valid hostname or IPv4 address"),
    binaries: z.array(z.string().max(4096).regex(OPENSHELL_BINARY_PATH_RE, "use an absolute executable path in the sandbox")).min(1).max(16),
    port: z.number().int().min(1).max(65535).default(443),
    protocol: z.enum(["rest", "websocket"]).default("rest"),
    access: z.enum(["read-only", "read-write"]).default("read-only"),
  })
  .strict();
export type SquadOpenShellEndpoint = z.infer<typeof openShellEndpointSchema>;

export const openShellPolicyConfigSchema = z
  .object({
    presets: z.array(z.enum(OPENSHELL_NETWORK_PRESETS)).max(8).optional(),
    allowEndpoints: z.array(openShellEndpointSchema).max(32).optional(),
    landlock: z.enum(OPENSHELL_LANDLOCK_MODES).optional(),
  })
  .strict();
export type SquadOpenShellPolicyConfig = z.infer<typeof openShellPolicyConfigSchema>;

/** Vendor-agnostic custom voice configuration stored on a standing squad member. */
export const memberVoiceSchema = z
  .object({
    /** Provider-specific voice identifier (e.g. "alloy", a voice UUID, or a local voice id). */
    voiceId: z
      .string()
      .trim()
      .min(1, "voiceId is required")
      .max(160)
      .refine((value) => !RUNTIME_CONTROL_CHAR_RE.test(value), "voiceId must not contain control characters"),
    /** Optional OpenClaw speech provider id (e.g. "openai", "elevenlabs", "google", "edge", "tts-local-cli", or a custom provider). */
    provider: z
      .string()
      .trim()
      .regex(VOICE_PROVIDER_RE, "provider must start with a letter or digit and use only letters, digits, dashes, or underscores")
      .optional(),
    /** Optional human-friendly display label shown on member cards. */
    label: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .refine((value) => !RUNTIME_CONTROL_CHAR_RE.test(value), "label must not contain control characters")
      .optional(),
    /** Optional provider speech model id (e.g. "eleven_v3", "gpt-4o-mini-tts"). */
    modelId: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .refine((value) => !RUNTIME_CONTROL_CHAR_RE.test(value), "modelId must not contain control characters")
      .optional(),
    /** Optional automatic speech setting synced to native OpenClaw TTS. */
    auto: z.enum(VOICE_AUTO_MODES).optional(),
  })
  .strict();
export type SquadMemberVoice = z.infer<typeof memberVoiceSchema>;
