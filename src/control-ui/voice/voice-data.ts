import { listFirstClassMembers, VOICE_PROVIDER_RE, type SquadManifest, type SquadMemberVoice } from "../../manifest/squad-manifest.js";
import { NATIVE_TTS_PROVIDERS, type NativeVoiceSetup, type NativeVoiceStatus } from "../../host/native-voice-setup.js";
import { recordOrEmpty, type Failure } from "../../values.js";

export type VoiceData =
  | {
      ok: true;
      capturedAt: string;
      providers: string[];
      members: Record<string, SquadMemberVoice | null>;
      nativeTts: Record<string, NativeVoiceStatus>;
      recoveryCommands: Record<string, string>;
    }
  | Failure;

function addProvider(into: Set<string>, value: unknown): void {
  if (typeof value !== "string") return;
  const trimmed = value.trim();
  if (VOICE_PROVIDER_RE.test(trimmed)) into.add(trimmed);
}

/** Deduplicated list of built-in, host-configured, and manifest-declared OpenClaw TTS provider ids. */
export function collectKnownVoiceProviders(manifest: SquadManifest, hostConfig?: unknown): string[] {
  const providers = new Set<string>(NATIVE_TTS_PROVIDERS);
  const root = recordOrEmpty(hostConfig);

  for (const source of [recordOrEmpty(root.tts), recordOrEmpty(recordOrEmpty(root.messages).tts)]) {
    addProvider(providers, source.provider);
    for (const key of Object.keys(recordOrEmpty(source.providers))) {
      addProvider(providers, key);
    }
  }

  for (const entry of Object.values(recordOrEmpty(recordOrEmpty(root.agents).entries))) {
    const tts = recordOrEmpty(recordOrEmpty(entry).tts);
    addProvider(providers, tts.provider);
    for (const key of Object.keys(recordOrEmpty(tts.providers))) {
      addProvider(providers, key);
    }
  }

  for (const member of listFirstClassMembers(manifest)) {
    addProvider(providers, member.voice?.provider);
  }

  return [...providers];
}

export async function loadVoiceData(
  manifest: SquadManifest,
  native?: NativeVoiceSetup,
  options?: { profile?: string; hostConfig?: unknown },
): Promise<VoiceData> {
  const profile = options?.profile?.trim() || "default";
  const standing = listFirstClassMembers(manifest);
  const members: Record<string, SquadMemberVoice | null> = {};
  const declaredByMember: Record<string, SquadMemberVoice | undefined> = {};
  const ids: string[] = [];

  for (const member of standing) {
    ids.push(member.id);
    members[member.id] = member.voice ?? null;
    declaredByMember[member.id] = member.voice;
  }

  const nativeTts = native ? await native.statuses(ids, declaredByMember) : {};
  const profileArg = profile === "default" ? "" : ` --profile ${profile}`;
  const recoveryCommands = Object.fromEntries(
    ids.map((id) => [id, `openclaw${profileArg} clawsquads voice recover --member ${id}`]),
  );

  return {
    ok: true,
    capturedAt: new Date().toISOString(),
    providers: collectKnownVoiceProviders(manifest, options?.hostConfig),
    members,
    nativeTts,
    recoveryCommands,
  };
}
