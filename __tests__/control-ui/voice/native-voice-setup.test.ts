import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildNativeVoiceTtsConfig,
  NativeVoiceSetup,
} from "../../../src/host/native-voice-setup.js";

const roots: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "native-voice-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  while (roots.length) {
    const dir = roots.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("buildNativeVoiceTtsConfig", () => {
  it.each([
    ["openai", "openai", "voice", "model"],
    ["google", "google", "voiceName", "model"],
    ["edge", "microsoft", "voice", undefined],
  ])("uses the gateway's native field names for %s", (provider, canonical, voiceKey, modelKey) => {
    const config = buildNativeVoiceTtsConfig(
      { provider, voiceId: "test-voice", ...(modelKey ? { modelId: "test-model" } : {}) },
      { auto: "inbound", providers: { [canonical]: { outputFormat: "mp3" } } },
    );
    expect(config).toEqual({
      auto: "inbound",
      provider: canonical,
      providers: { [canonical]: { outputFormat: "mp3", [voiceKey]: "test-voice", ...(modelKey ? { [modelKey]: "test-model" } : {}) } },
    });
  });

  it("keeps an existing inherited auto mode and refuses voice IDs the local CLI cannot use", () => {
    expect(buildNativeVoiceTtsConfig({ voiceId: "alloy", provider: "openai" }, { enabled: true })).not.toHaveProperty("auto");
    expect(() => buildNativeVoiceTtsConfig({ voiceId: "test", provider: "tts-local-cli" }, null)).toThrow(/command arguments/);
  });

  it("merges provider voiceId and modelId while preserving unrelated providers and top-level keys", () => {
    const next = buildNativeVoiceTtsConfig(
      { voiceId: "21m00Tcm4TlvDq8ikWAM", provider: "elevenlabs", modelId: "eleven_v3", auto: "inbound" },
      {
        auto: "off",
        mode: "final",
        providers: {
          openai: { apiKey: "openai-secret", voiceId: "alloy" },
          elevenlabs: { apiKey: "eleven-secret", stability: 0.5 },
        },
      },
    );
    expect(next).toEqual({
      auto: "inbound",
      mode: "final",
      provider: "elevenlabs",
      providers: {
        openai: { apiKey: "openai-secret", voiceId: "alloy" },
        elevenlabs: { apiKey: "eleven-secret", stability: 0.5, voiceId: "21m00Tcm4TlvDq8ikWAM", modelId: "eleven_v3" },
      },
    });
  });

  it("defaults auto to off when unset and supports custom provider ids", () => {
    const next = buildNativeVoiceTtsConfig(
      { voiceId: "custom-voice-42", provider: "local-speech_v2" },
      null,
    );
    expect(next).toEqual({
      auto: "off",
      provider: "local-speech_v2",
      providers: {
        "local-speech_v2": { voiceId: "custom-voice-42" },
      },
    });
  });

  it("refuses redacted snapshots and missing provider", () => {
    expect(() =>
      buildNativeVoiceTtsConfig(
        { voiceId: "alloy", provider: "openai" },
        { providers: { openai: { apiKey: "__OPENCLAW_REDACTED__" } } },
      ),
    ).toThrow(/redacted/);
    expect(() =>
      buildNativeVoiceTtsConfig({ voiceId: "alloy" }, null),
    ).toThrow(/provider is required/);
  });

  it("refuses unsupported existing auto modes", () => {
    expect(() =>
      buildNativeVoiceTtsConfig(
        { voiceId: "alloy", provider: "openai" },
        { auto: "invalid-mode" },
      ),
    ).toThrow(/automatic speech/);
  });
});

describe("NativeVoiceSetup", () => {
  it.each([
    { existing: true, voice: { voiceId: "21m00Tcm4TlvDq8ikWAM", provider: "elevenlabs", modelId: "eleven_v3" } },
    { existing: false, voice: { voiceId: "alloy", provider: "openai", auto: "tagged" as const } },
  ])("previews, applies, detects drift, and restores TTS (existing: $existing)", async ({ existing, voice }) => {
    const root = await tempDir();
    let tts: Record<string, unknown> | undefined = existing
      ? {
          auto: "off",
          mode: "final",
          providers: { existing: { apiKey: "secret-value" } },
        }
      : undefined;
    const before = structuredClone(tts);
    let rejectPatch = false;
    const manager = new NativeVoiceSetup(
      async (args) => {
        if (args[0] === "gateway" && args[2] === "config.get") {
          return {
            code: 0,
            stderr: "",
            stdout: JSON.stringify({
              hash: "lease-1",
              config: { agents: { entries: { "member-one": { tts } } } },
            }),
          };
        }
        if (args[0] === "gateway" && args[2] === "config.patch") {
          const params = JSON.parse(args[args.indexOf("--params") + 1]);
          expect(params.baseHash).toBe("lease-1");
          expect(params.replacePaths).toEqual(["agents.entries.member-one.tts"]);
          if (rejectPatch) return { code: 1, stdout: "", stderr: "configuration changed" };
          const next = JSON.parse(params.raw).agents.entries["member-one"].tts;
          tts = next === null ? undefined : next;
          return { code: 0, stderr: "", stdout: JSON.stringify({ ok: true, config: { agents: { entries: { "member-one": { tts } } } } }) };
        }
        if (args[1] === "get") {
          return {
            code: 0,
            stderr: "",
            stdout: JSON.stringify({ model: "keep-agent-model", tts }),
          };
        }
        return { code: 1, stdout: "", stderr: "unsupported" };
      },
      path.join(root, "voice-setups.json"),
      "default",
    );

    const initialStatus = await manager.status("member-one", voice);
    expect(initialStatus.configuration).toBe(existing ? "different" : "not_configured");

    const preview = await manager.preview("member-one", voice);
    expect(JSON.stringify(preview)).not.toContain("secret-value");
    expect(preview.provider).toBe(voice.provider);
    expect(preview.voiceId).toBe(voice.voiceId);

    // Concurrent config change invalidates preview digest
    tts = { auto: "off", provider: "edge" };
    await expect(manager.apply("member-one", voice, preview.digest)).rejects.toThrow(/changed/);
    tts = structuredClone(before);

    // Changed voice input also invalidates preview
    const mismatchPreview = await manager.preview("member-one", voice);
    await expect(
      manager.apply("member-one", { ...voice, voiceId: "other-voice" }, mismatchPreview.digest),
    ).rejects.toThrow(/changed/);

    const fresh = await manager.preview("member-one", voice);
    const appliedStatus = await manager.apply("member-one", voice, fresh.digest);
    expect(appliedStatus.configuration).toBe("synced");
    expect(appliedStatus.provider).toBe(voice.provider);
    expect(appliedStatus.voiceId).toBe(voice.voiceId);
    expect(appliedStatus.canRestore).toBe(true);
    expect(tts?.provider).toBe(voice.provider);
    if (existing) {
      expect(tts?.mode).toBe("final");
      expect(tts?.providers).toMatchObject({ existing: { apiKey: "secret-value" } });
      expect(await readFile(path.join(root, "voice-setups.json"), "utf8")).toContain("final");
    }

    // Declared voice changed in manifest → drift
    const drifted = await manager.status("member-one", { ...voice, voiceId: "new-voice-id" });
    expect(drifted.configuration).toBe("drift");
    expect(drifted.canRestore).toBe(true);

    const replacement = { ...voice, voiceId: "replacement" };
    const next = await manager.preview("member-one", replacement);
    rejectPatch = true;
    await expect(manager.apply("member-one", replacement, next.digest)).rejects.toThrow(/refused/);
    expect((await manager.status("member-one", voice)).canRestore).toBe(true);
    rejectPatch = false;

    const restored = await manager.restore("member-one", voice);
    expect(tts).toEqual(before);
    expect(restored.canRestore).toBe(false);
    expect(restored.configuration).toBe(existing ? "different" : "not_configured");
  });

  it("reads the member roster once and compares the fields used by each provider", async () => {
    const root = await tempDir();
    const calls: string[][] = [];
    const manager = new NativeVoiceSetup(async (args) => {
      calls.push(args);
      return { code: 0, stderr: "", stdout: JSON.stringify({
        lead: { tts: { provider: "openai", providers: { openai: { voice: "coral", voiceId: "alloy" } } } },
        reviewer: { tts: { provider: "google", providers: { google: { voiceName: "Kore", model: "model-a" } } } },
      }) };
    }, path.join(root, "voice-setups.json"));
    const states = await manager.statuses(["lead", "reviewer", "missing"], {
      lead: { provider: "openai", voiceId: "alloy" },
      reviewer: { provider: "google", voiceId: "Kore", modelId: "model-a" },
    });
    expect(calls).toEqual([["config", "get", "agents.entries", "--json"]]);
    expect(states.lead).toMatchObject({ configuration: "different", voiceId: "coral" });
    expect(states.reviewer).toMatchObject({ configuration: "synced", voiceId: "Kore" });
    expect(states.missing?.configuration).toBe("unavailable");
  });

  it("compares the member roster it is handed and starts no CLI process", async () => {
    const root = await tempDir();
    const calls: string[][] = [];
    const manager = new NativeVoiceSetup(
      async (args) => {
        calls.push(args);
        return { code: 1, stderr: "no CLI in this test", stdout: "" };
      },
      path.join(root, "voice-setups.json"),
      "default",
      undefined,
      async () => ({ reviewer: { tts: { provider: "google", providers: { google: { voiceName: "Kore", model: "model-a" } } } } }),
    );
    const states = await manager.statuses(["reviewer", "missing"], { reviewer: { provider: "google", voiceId: "Kore", modelId: "model-a" } });
    expect(calls).toEqual([]);
    expect(states.reviewer).toMatchObject({ configuration: "synced", voiceId: "Kore" });
    expect(states.missing?.configuration).toBe("unavailable");
  });

  it("restores offline via mutateConfig without any external voice server", async () => {
    const root = await tempDir();
    const statePath = path.join(root, "voice-setups.json");
    const applied = {
      auto: "off",
      provider: "openai",
      providers: { openai: { voiceId: "alloy" } },
    };
    let tts: Record<string, unknown> | undefined = structuredClone(applied);
    await writeFile(
      statePath,
      JSON.stringify({
        "prod:member-one": { previous: null, applied, state: "configured" },
      }),
      "utf8",
    );

    const manager = new NativeVoiceSetup(
      async (args) => {
        if (args[1] === "get") {
          return { code: 0, stderr: "", stdout: JSON.stringify({ tts }) };
        }
        return { code: 1, stdout: "", stderr: "unexpected" };
      },
      statePath,
      "prod",
      async ({ mutate, writeOptions }) => {
        expect(writeOptions?.allowConfigSizeDrop).toBe(true);
        expect(writeOptions?.unsetPaths).toEqual([["agents", "entries", "member-one", "tts"]]);
        const draft: Record<string, unknown> = {
          agents: { entries: { "member-one": { tts: structuredClone(tts) } } },
        };
        mutate(draft);
        const entry = ((draft.agents as Record<string, unknown>).entries as Record<string, Record<string, unknown>>)["member-one"]!;
        tts = entry.tts as Record<string, unknown> | undefined;
        return {} as never;
      },
    );

    const result = await manager.restoreOffline("member-one");
    expect(tts).toBeUndefined();
    expect(result.configuration).toBe("not_configured");
    expect(result.canRestore).toBe(false);
  });
});
