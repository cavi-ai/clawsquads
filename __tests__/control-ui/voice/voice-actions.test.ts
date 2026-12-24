import { describe, expect, it } from "vitest";
import { memberVoiceSchema, parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";
import { runVoiceAction } from "../../../src/control-ui/voice/voice-actions.js";
import { collectKnownVoiceProviders, loadVoiceData } from "../../../src/control-ui/voice/voice-data.js";
import { NativeVoiceSetup } from "../../../src/host/native-voice-setup.js";

function squadFixture(): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: "/tmp/squad-alpha/shared",
    privateRoot: "/tmp/squad-alpha/private",
    coordinator: {
      id: "member-one",
      role: "lead",
      voice: {
        voiceId: "21m00Tcm4TlvDq8ikWAM",
        provider: "elevenlabs",
        label: "Narrator",
        modelId: "eleven_v3",
        auto: "inbound",
      },
    },
    specialists: [
      { id: "member-two", role: "builder", domain: "code" },
    ],
    ephemerals: [
      { id: "scout", purpose: "Quick searches" },
    ],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

describe("memberVoiceSchema", () => {
  it("accepts vendor-agnostic voice IDs with optional provider, label, modelId, and auto", () => {
    expect(memberVoiceSchema.parse({ voiceId: "  alloy  " })).toEqual({ voiceId: "alloy" });
    expect(
      memberVoiceSchema.parse({
        voiceId: "custom-voice-99",
        provider: "my-tts_v2",
        label: "Warm",
        modelId: "model-x",
        auto: "always",
      }),
    ).toEqual({
      voiceId: "custom-voice-99",
      provider: "my-tts_v2",
      label: "Warm",
      modelId: "model-x",
      auto: "always",
    });
  });

  it("rejects empty voiceId, control chars, invalid provider ids, and unknown keys", () => {
    expect(memberVoiceSchema.safeParse({ voiceId: "   " }).success).toBe(false);
    expect(memberVoiceSchema.safeParse({ voiceId: "bad\nvoice" }).success).toBe(false);
    expect(memberVoiceSchema.safeParse({ voiceId: "ok", provider: "../bad" }).success).toBe(false);
    expect(memberVoiceSchema.safeParse({ voiceId: "ok", auto: "sometimes" }).success).toBe(false);
    expect(memberVoiceSchema.safeParse({ voiceId: "ok", extra: true }).success).toBe(false);
  });
});

describe("loadVoiceData", () => {
  it("returns ok with built-in, host, and manifest providers without any external voice server", async () => {
    const manifest = squadFixture();
    const providers = collectKnownVoiceProviders(manifest, {
      tts: { provider: "host-default", providers: { "custom-speech": {} } },
      agents: { entries: { "member-two": { tts: { provider: "agent-provider" } } } },
    });
    expect(providers).toContain("openai");
    expect(providers).toContain("elevenlabs");
    expect(providers).toContain("host-default");
    expect(providers).toContain("custom-speech");
    expect(providers).toContain("agent-provider");

    const data = await loadVoiceData(manifest, undefined, { profile: "studio" });
    expect(data.ok).toBe(true);
    if (!data.ok) return;
    expect(data.members["member-one"]?.voiceId).toBe("21m00Tcm4TlvDq8ikWAM");
    expect(data.members["member-two"]).toBeNull();
    expect(data.recoveryCommands["member-one"]).toBe(
      "openclaw --profile studio clawsquads voice recover --member member-one",
    );
  });

  it("omits --profile in recovery command for default profile", async () => {
    const data = await loadVoiceData(squadFixture(), undefined, { profile: "default" });
    expect(data.ok && data.recoveryCommands["member-one"]).toBe(
      "openclaw clawsquads voice recover --member member-one",
    );
  });
});

describe("runVoiceAction", () => {
  it("sets and clears custom voice IDs on standing members and refuses ephemerals or unknown members", async () => {
    let savedManifest = squadFixture();
    const writeManifest = async (_path: string, next: SquadManifest) => {
      savedManifest = next;
    };

    const badMember = await runVoiceAction(
      { manifest: savedManifest, manifestPath: "/tmp/squad.json", writeManifest },
      "voice-set",
      { memberId: "scout", voiceId: "alloy" },
    );
    expect(badMember.ok).toBe(false);

    const badVoice = await runVoiceAction(
      { manifest: savedManifest, manifestPath: "/tmp/squad.json", writeManifest },
      "voice-set",
      { memberId: "member-two", voiceId: "  ", provider: "openai" },
    );
    expect(badVoice.ok).toBe(false);

    const setResult = await runVoiceAction(
      { manifest: savedManifest, manifestPath: "/tmp/squad.json", writeManifest },
      "voice-set",
      { memberId: "member-two", voiceId: "alloy", provider: "openai", label: "Alloy", auto: "off" },
    );
    expect(setResult.ok).toBe(true);
    expect(savedManifest.specialists[0]?.voice).toEqual({
      voiceId: "alloy",
      provider: "openai",
      label: "Alloy",
      auto: "off",
    });

    const clearResult = await runVoiceAction(
      { manifest: savedManifest, manifestPath: "/tmp/squad.json", writeManifest },
      "voice-clear",
      { memberId: "member-two" },
    );
    expect(clearResult.ok).toBe(true);
    expect(savedManifest.specialists[0]?.voice).toBeUndefined();
  });

  it("refuses native TTS preview when member has no saved provider", async () => {
    const manifest = squadFixture();
    const native = new NativeVoiceSetup(
      async () => ({ code: 0, stderr: "", stdout: JSON.stringify({ hash: "h1", config: { agents: { entries: {} } } }) }),
      "/tmp/unused-voice-setups.json",
    );
    const res = await runVoiceAction(
      { manifest, manifestPath: "/tmp/squad.json", writeManifest: async () => {}, native },
      "voice-tts-preview",
      { memberId: "member-two" },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errors[0]).toMatch(/Save a custom voice ID/);
  });
});
