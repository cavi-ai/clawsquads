import { z } from "zod";
import { manifestReadDigest } from "../../manifest/squad-manifest-file.js";
import {
  listFirstClassMembers,
  memberVoiceSchema,
  parseSquadManifest,
  type SquadManifest,
  type SquadMemberVoice,
} from "../../manifest/squad-manifest.js";
import type { writeManifestAtomic } from "../../manifest/manifest-write.js";
import type { PanelActionResult } from "../panel/panel-actions.js";
import type { NativeVoiceSetup } from "../../host/native-voice-setup.js";

export const VOICE_ACTIONS = new Set([
  "voice-set",
  "voice-clear",
  "voice-tts-preview",
  "voice-tts-apply",
  "voice-tts-restore",
]);

const argsSchema = z
  .object({
    memberId: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
    voiceId: z.string().optional(),
    provider: z.string().optional(),
    label: z.string().optional(),
    modelId: z.string().optional(),
    auto: z.string().optional(),
    digest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict();

export const isVoiceAction = (action: unknown): boolean => VOICE_ACTIONS.has(String(action));

export type VoiceActionDeps = {
  manifest: SquadManifest;
  manifestPath: string;
  writeManifest: typeof writeManifestAtomic;
  native?: NativeVoiceSetup;
};

function cleanOptional(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : undefined;
}

function updateMemberVoice(
  manifest: SquadManifest,
  memberId: string,
  voice: SquadMemberVoice | undefined,
): SquadManifest {
  const next = structuredClone(manifest) as Record<string, unknown>;
  const coordinator = next.coordinator as Record<string, unknown>;
  if (coordinator.id === memberId) {
    if (voice) coordinator.voice = voice;
    else delete coordinator.voice;
    return next as SquadManifest;
  }
  const specialists = next.specialists as Array<Record<string, unknown>>;
  const target = specialists.find((entry) => entry.id === memberId);
  if (!target) {
    throw new Error("Voice edits require a standing member of this squad");
  }
  if (voice) target.voice = voice;
  else delete target.voice;
  return next as SquadManifest;
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message && error.message.length <= 240 && !error.message.includes("\n")) {
    return error.message;
  }
  return fallback;
}

export async function runVoiceAction(
  deps: VoiceActionDeps,
  action: unknown,
  args: unknown,
): Promise<PanelActionResult> {
  const parsed = argsSchema.safeParse(args);
  if (!parsed.success || !isVoiceAction(action)) {
    return { ok: false, errors: ["Invalid voice action"] };
  }
  const memberId = parsed.data.memberId;
  const member = listFirstClassMembers(deps.manifest).find((entry) => entry.id === memberId);
  if (!member) {
    return { ok: false, errors: ["Voice edits require a standing member of this squad"] };
  }

  try {
    if (action === "voice-set") {
      const candidate = {
        voiceId: (parsed.data.voiceId ?? "").trim(),
        ...(cleanOptional(parsed.data.provider) ? { provider: cleanOptional(parsed.data.provider) } : {}),
        ...(cleanOptional(parsed.data.label) ? { label: cleanOptional(parsed.data.label) } : {}),
        ...(cleanOptional(parsed.data.modelId) ? { modelId: cleanOptional(parsed.data.modelId) } : {}),
        ...(cleanOptional(parsed.data.auto) ? { auto: cleanOptional(parsed.data.auto) } : {}),
      };
      const voiceParsed = memberVoiceSchema.safeParse(candidate);
      if (!voiceParsed.success) {
        return {
          ok: false,
          errors: voiceParsed.error.issues.map((issue) =>
            issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message,
          ),
        };
      }
      const validated = parseSquadManifest(updateMemberVoice(deps.manifest, memberId, voiceParsed.data));
      if (!validated.ok) {
        return { ok: false, errors: validated.errors };
      }
      await deps.writeManifest(deps.manifestPath, validated.manifest, { actor: "tab", baseDigest: manifestReadDigest(deps.manifest) });
      return { ok: true, voice: voiceParsed.data };
    }

    if (action === "voice-clear") {
      const validated = parseSquadManifest(updateMemberVoice(deps.manifest, memberId, undefined));
      if (!validated.ok) {
        return { ok: false, errors: validated.errors };
      }
      await deps.writeManifest(deps.manifestPath, validated.manifest, { actor: "tab", baseDigest: manifestReadDigest(deps.manifest) });
      return { ok: true };
    }

    if (!deps.native) {
      return { ok: false, errors: ["Native OpenClaw TTS setup is unavailable"] };
    }

    if (action === "voice-tts-preview") {
      if (!member.voice?.voiceId) {
        return { ok: false, errors: ["Save a custom voice ID before previewing native TTS sync"] };
      }
      if (!member.voice.provider) {
        return { ok: false, errors: ["Save a TTS provider before previewing native TTS sync"] };
      }
      return { ok: true, nativePreview: await deps.native.preview(memberId, member.voice) };
    }

    if (action === "voice-tts-apply") {
      if (!parsed.data.digest) {
        return { ok: false, errors: ["Preview native TTS setup before applying it"] };
      }
      if (!member.voice?.voiceId || !member.voice.provider) {
        return { ok: false, errors: ["Save a custom voice ID and provider before applying native TTS sync"] };
      }
      return { ok: true, nativeStatus: await deps.native.apply(memberId, member.voice, parsed.data.digest) };
    }

    if (action === "voice-tts-restore") {
      return { ok: true, nativeStatus: await deps.native.restore(memberId, member.voice) };
    }

    return { ok: false, errors: ["Invalid voice action"] };
  } catch (error) {
    return {
      ok: false,
      errors: [errorMessage(error, "Voice edit refused. Check the voice ID, provider, and native TTS configuration.")],
    };
  }
}
