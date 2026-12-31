import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { mutateConfigFile } from "openclaw/plugin-sdk/config-mutation";
import { parseJsonOutput } from "../cli/cli-output.js";
import { atomicWrite } from "../memory/fact-file.js";
import { memberVoiceSchema, VOICE_AUTO_MODES, type SquadMemberVoice } from "../manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";
import { createGatewayRpcCaller, gatewayConfigLease, type GatewayRpcCaller } from "../runners/gateway-rpc.js";

export const NATIVE_TTS_PROVIDERS = ["openai", "elevenlabs", "google", "microsoft"] as const;

type ObjectValue = Record<string, unknown>;
const object = (value: unknown): ObjectValue =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as ObjectValue) : {};

const digest = (value: unknown) =>
  createHash("sha256")
    .update(
      JSON.stringify(value, (_key, entry) =>
        entry && typeof entry === "object" && !Array.isArray(entry)
          ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b)))
          : entry,
      ),
    )
    .digest("hex");

type SavedSetup = {
  previous: ObjectValue | null;
  applied: ObjectValue;
  state: "prepared" | "configured" | "failed" | "restored";
};

type Preview = {
  member: string;
  voice: SquadMemberVoice;
  before: ObjectValue | null;
  desired: ObjectValue;
  expires: number;
  baseHash: string;
};

export type NativeVoicePreview = {
  digest: string;
  memberId: string;
  provider: string;
  voiceId: string;
  modelId?: string;
  auto: string | null;
  runtime: "not_checked";
  overrides: "not_checked";
};

export type NativeVoiceStatus = {
  configuration: "synced" | "drift" | "different" | "not_configured" | "unavailable";
  runtime: "not_checked";
  overrides: "not_checked";
  provider: string | null;
  voiceId: string | null;
  modelId: string | null;
  auto: string | null;
  canRestore: boolean;
};

function canonicalProvider(provider: string): string {
  const id = provider.toLowerCase();
  return id === "edge" ? "microsoft" : id;
}

function providerFields(provider: string): { voice: string; model?: string } {
  switch (provider) {
    case "openai": return { voice: "voice", model: "model" };
    case "google": return { voice: "voiceName", model: "model" };
    case "microsoft": return { voice: "voice" };
    default: return { voice: "voiceId", model: "modelId" };
  }
}

/** Merge a declared voice into the fields read by the gateway's speech provider. */
export function buildNativeVoiceTtsConfig(
  voiceInput: SquadMemberVoice,
  previous: ObjectValue | null,
): ObjectValue {
  const voice = memberVoiceSchema.parse(voiceInput);
  if (!voice.provider) {
    throw new Error("TTS provider is required for native OpenClaw TTS sync");
  }
  const provider = canonicalProvider(voice.provider);
  if (provider === "tts-local-cli") {
    throw new Error("The local CLI provider sets its voice through command arguments");
  }
  const fields = providerFields(provider);
  if (voice.modelId && !fields.model) {
    throw new Error("The selected TTS provider does not use a model ID");
  }
  if (JSON.stringify(previous).includes("__OPENCLAW_REDACTED__")) {
    throw new Error("protected TTS fields cannot be replaced from a redacted snapshot");
  }
  if (
    previous?.auto !== undefined &&
    !(VOICE_AUTO_MODES as readonly string[]).includes(String(previous.auto))
  ) {
    throw new Error("unsupported automatic speech setting");
  }
  const previousProviders = object(previous?.providers);
  const existingProvider = object(previousProviders[provider]);
  const nextProvider: ObjectValue = {
    ...existingProvider,
    [fields.voice]: voice.voiceId,
    ...(voice.modelId && fields.model ? { [fields.model]: voice.modelId } : {}),
  };
  return {
    ...previous,
    ...(voice.auto ? { auto: voice.auto } : previous === null ? { auto: "off" } : {}),
    provider,
    providers: {
      ...previousProviders,
      [provider]: nextProvider,
    },
  };
}

function readStringField(record: ObjectValue, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function extractVoiceDetails(current: ObjectValue | null): {
  provider: string | null;
  voiceId: string | null;
  modelId: string | null;
  auto: string | null;
} {
  if (!current) {
    return { provider: null, voiceId: null, modelId: null, auto: null };
  }
  const configuredProvider = readStringField(current, "provider");
  const provider = configuredProvider ? canonicalProvider(configuredProvider) : null;
  const providerBlock = provider ? object(object(current.providers)[provider]) : {};
  const fields = provider && provider !== "tts-local-cli" ? providerFields(provider) : null;
  const voiceKeys = provider === "google" ? ["voiceName", "voice"] : fields ? [fields.voice] : [];
  return {
    provider,
    voiceId: readStringField(providerBlock, ...voiceKeys),
    modelId: fields?.model ? readStringField(providerBlock, fields.model) : null,
    auto: readStringField(current, "auto"),
  };
}

function matchesDeclaredVoice(
  current: ReturnType<typeof extractVoiceDetails>,
  declared: SquadMemberVoice,
): boolean {
  if (!declared.provider) return false;
  if (current.provider !== canonicalProvider(declared.provider)) return false;
  if (current.voiceId !== declared.voiceId) return false;
  if (declared.modelId && current.modelId !== declared.modelId) return false;
  if (declared.auto && current.auto !== declared.auto) return false;
  return true;
}

const unavailable: NativeVoiceStatus = {
  configuration: "unavailable",
  runtime: "not_checked",
  overrides: "not_checked",
  provider: null,
  voiceId: null,
  modelId: null,
  auto: null,
  canRestore: false,
};

function describeStatus(current: ObjectValue | null, saved?: SavedSetup, declared?: SquadMemberVoice): NativeVoiceStatus {
  const details = extractVoiceDetails(current);
  const canRestore = Boolean(saved && saved.state !== "restored" && digest(saved.applied) === digest(current));
  let configuration: NativeVoiceStatus["configuration"] = "different";
  if (current === null) configuration = "not_configured";
  else if (declared && matchesDeclaredVoice(details, declared)) configuration = "synced";
  else if (canRestore && saved?.state === "configured") configuration = declared ? "drift" : "synced";
  return { configuration, runtime: "not_checked", overrides: "not_checked", ...details, canRestore };
}

export class NativeVoiceSetup {
  private previews = new Map<string, Preview>();
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    readonly run: ClawCommandRunner,
    readonly statePath: string,
    readonly profile: string = "default",
    readonly mutateConfig?: typeof mutateConfigFile,
    readonly readEntries?: () => Promise<Record<string, unknown>>,
    private readonly gateway: GatewayRpcCaller = createGatewayRpcCaller({ run }),
  ) {}

  private key(member: string): string {
    return `${this.profile}:${member}`;
  }

  private async readConfig(key: string): Promise<ObjectValue> {
    const result = await this.run(["config", "get", key, "--json"]);
    if (result.code !== 0 || Buffer.byteLength(result.stdout) > 2 * 1024 * 1024) {
      throw new Error("native TTS configuration unavailable");
    }
    const parsed = parseJsonOutput(result.stdout);
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      object(parsed).ok === false
    ) {
      throw new Error("native agent configuration is invalid");
    }
    return object(parsed);
  }

  private async current(member: string): Promise<ObjectValue | null> {
    const { tts } = await this.readConfig(`agents.entries.${member}`);
    return tts === undefined ? null : object(tts);
  }

  private snapshotTts(config: ObjectValue, member: string): ObjectValue | null {
    const entries = object(object(config.agents).entries);
    if (!Object.hasOwn(entries, member)) {
      throw new Error("native agent configuration unavailable");
    }
    const tts = object(entries[member]).tts;
    return tts === undefined ? null : object(tts);
  }

  private async patch(member: string, tts: ObjectValue | null, baseHash: string): Promise<ObjectValue | null> {
    const result = await this.gateway<{ ok: boolean; config?: ObjectValue }>("config.patch", {
      baseHash,
      raw: JSON.stringify({ agents: { entries: { [member]: { tts } } } }),
      replacePaths: [`agents.entries.${member}.tts`],
    }, { fallbackToCli: false }).catch(() => { throw new Error("gateway refused TTS configuration change"); });
    // Verify the persisted document, even if the running configuration has not reloaded yet.
    if (!result?.ok) throw new Error("gateway did not confirm TTS configuration change");
    return result.config ? this.snapshotTts(result.config, member) : this.current(member);
  }

  private async saved(): Promise<Record<string, SavedSetup>> {
    try {
      const stat = await fs.lstat(this.statePath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) {
        throw new Error("invalid native TTS recovery state");
      }
      const parsed = JSON.parse(await fs.readFile(this.statePath, "utf8"));
      return object(parsed) as Record<string, SavedSetup>;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw error;
    }
  }

  private async save(records: Record<string, SavedSetup>): Promise<void> {
    const dir = path.dirname(this.statePath);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    if ((await fs.lstat(dir)).isSymbolicLink()) {
      throw new Error("invalid native TTS recovery directory");
    }
    await atomicWrite(this.statePath, JSON.stringify(records), { mode: 0o600 });
  }

  private exclusive<T>(action: () => Promise<T>): Promise<T> {
    const next = this.tail.then(action);
    this.tail = next.catch(() => {});
    return next;
  }

  async preview(member: string, voiceInput: SquadMemberVoice): Promise<NativeVoicePreview> {
    const voice = memberVoiceSchema.parse(voiceInput);
    const snapshot = await gatewayConfigLease(this.gateway);
    const before = this.snapshotTts(snapshot.config, member);
    const desired = buildNativeVoiceTtsConfig(voice, before);
    const token = digest({
      member,
      voice,
      before,
      desired,
      baseHash: snapshot.hash,
    });
    for (const [key, value] of this.previews) {
      if (value.expires < Date.now()) this.previews.delete(key);
    }
    if (this.previews.size >= 64) {
      throw new Error("too many pending TTS previews");
    }
    this.previews.set(token, {
      member,
      voice,
      before,
      desired,
      expires: Date.now() + 300_000,
      baseHash: snapshot.hash,
    });
    const details = extractVoiceDetails(desired);
    return {
      digest: token,
      memberId: member,
      provider: details.provider!,
      voiceId: voice.voiceId,
      ...(details.modelId ? { modelId: details.modelId } : {}),
      auto: details.auto,
      runtime: "not_checked",
      overrides: "not_checked",
    };
  }

  async apply(member: string, voiceInput: SquadMemberVoice, token: string): Promise<NativeVoiceStatus> {
    return this.exclusive(async () => {
      const voice = memberVoiceSchema.parse(voiceInput);
      const preview = this.previews.get(token);
      this.previews.delete(token);
      if (!preview || preview.member !== member || preview.expires < Date.now()) {
        throw new Error("preview expired; preview again");
      }
      if (digest(voice) !== digest(preview.voice)) {
        throw new Error("voice or TTS configuration changed; preview again");
      }
      const snapshot = await gatewayConfigLease(this.gateway);
      const current = this.snapshotTts(snapshot.config, member);
      if (snapshot.hash !== preview.baseHash || digest(current) !== digest(preview.before)) {
        throw new Error("voice or TTS configuration changed; preview again");
      }
      const records = await this.saved();
      const key = this.key(member);
      const prior = records[key];
      const previous =
        prior && digest(prior.applied) === digest(current) ? prior.previous : preview.before;
      records[key] = { previous, applied: preview.desired, state: "prepared" };
      await this.save(records);
      try {
        const persisted = await this.patch(member, preview.desired, preview.baseHash);
        if (digest(persisted) !== digest(preview.desired)) {
          throw new Error("TTS configuration was not applied");
        }
        records[key].state = "configured";
        await this.save(records);
      } catch (error) {
        const stillApplied = prior && await this.current(member).then(
          (tts) => digest(tts) === digest(prior.applied),
          () => false,
        );
        if (stillApplied) records[key] = prior;
        else records[key].state = "failed";
        await this.save(records);
        throw error;
      }
      return describeStatus(preview.desired, records[key], voice);
    });
  }

  async restore(member: string, declared?: SquadMemberVoice): Promise<NativeVoiceStatus> {
    return this.exclusive(async () => {
      const records = await this.saved();
      const key = this.key(member);
      const saved = records[key];
      const snapshot = await gatewayConfigLease(this.gateway);
      if (!saved || digest(this.snapshotTts(snapshot.config, member)) !== digest(saved.applied)) {
        throw new Error("TTS configuration changed; review it before restoring");
      }
      const persisted = await this.patch(member, saved.previous, snapshot.hash);
      if (digest(persisted) !== digest(saved.previous)) {
        throw new Error("previous TTS configuration was not restored");
      }
      saved.state = "restored";
      await this.save(records);
      return describeStatus(saved.previous, saved, declared);
    });
  }

  async statuses(
    members: string[],
    declaredByMember: Record<string, SquadMemberVoice | undefined> = {},
  ): Promise<Record<string, NativeVoiceStatus>> {
    if (!members.length) return {};
    try {
      const [entries, records] = await Promise.all([
        this.readEntries ? this.readEntries() : this.readConfig("agents.entries"),
        this.saved(),
      ]);
      return Object.fromEntries(members.map((member) => {
        if (!Object.hasOwn(entries, member)) return [member, unavailable];
        const { tts } = object(entries[member]);
        return [member, describeStatus(tts === undefined ? null : object(tts), records[this.key(member)], declaredByMember[member])];
      }));
    } catch {
      // The host voice config could not be read: every member reads as unavailable.
      return Object.fromEntries(members.map((member) => [member, unavailable]));
    }
  }

  async restoreOffline(member: string): Promise<NativeVoiceStatus> {
    return this.exclusive(async () => {
      const records = await this.saved();
      const saved = records[this.key(member)];
      if (!saved || digest(await this.current(member)) !== digest(saved.applied)) {
        throw new Error("TTS configuration changed; review it before recovery");
      }
      const mutate =
        this.mutateConfig ?? (await import("openclaw/plugin-sdk/config-mutation")).mutateConfigFile;
      await mutate({
        base: "source",
        writeOptions: {
          // The recorded TTS subtree is the entire removal intent; other write guards remain active.
          allowConfigSizeDrop: true,
          ...(saved.previous === null
            ? { unsetPaths: [["agents", "entries", member, "tts"]] }
            : {}),
        },
        mutate: (draft) => {
          const entry = object(object(object(draft).agents).entries)[member];
          const currentTts = object(entry).tts === undefined ? null : object(object(entry).tts);
          if (!entry || digest(currentTts) !== digest(saved.applied)) {
            throw new Error("TTS configuration changed; recovery was refused");
          }
          if (saved.previous === null) delete object(entry).tts;
          else object(entry).tts = saved.previous;
        },
      });
      if (digest(await this.current(member)) !== digest(saved.previous)) {
        throw new Error(
          "offline recovery requires exclusive state ownership and an accepted config change",
        );
      }
      saved.state = "restored";
      await this.save(records);
      return this.status(member);
    });
  }

  async status(member: string, declared?: SquadMemberVoice): Promise<NativeVoiceStatus> {
    try {
      const [current, records] = await Promise.all([this.current(member), this.saved()]);
      return describeStatus(current, records[this.key(member)], declared);
    } catch {
      // The host voice config could not be read.
      return unavailable;
    }
  }
}
