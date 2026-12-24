// Built-in profile adapters: `clawsquads` (default canonical v1), `capability-v1`, and `agent-sessions`.
import { createHash } from "node:crypto";
import { parsePortableProfile, type PortableProfile } from "../profile-bundle.js";
import {
  createProfileAdapterRegistry,
  DEFAULT_PROFILE_ADAPTER_ID,
  type LaunchHost,
  type ProfileAdapter,
  type ProfileAdapterDescriptor,
  type ProfileAdapterRegistry,
  type ProfileImportResult,
} from "../profile-adapter.js";

export { DEFAULT_PROFILE_ADAPTER_ID };

const LAUNCH_HOSTS = new Set<LaunchHost>(["claude", "codex", "agy", "opencode", "pi"]);

function slugId(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || "imported-profile";
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function canonicalStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function extractToolNames(profile: PortableProfile): string[] {
  if (!profile.tools) return [];
  return Array.isArray(profile.tools) ? profile.tools : (profile.tools.allow ?? []);
}

export const clawsquadsProfileAdapter: ProfileAdapter = {
  id: "clawsquads",
  label: "ClawSquads Canonical Profile (v1)",
  description: "Lean vendor-neutral portable profile format used across ClawSquads manifests.",
  fileExtensions: [".json"],
  detect(raw: unknown): boolean {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
    const obj = raw as Record<string, unknown>;
    return obj.version === 1 && typeof obj.id === "string" && !("providers" in obj) && !("host" in obj && ("files" in obj || "profile" in obj));
  },
  fromExternal(raw: unknown) {
    return parsePortableProfile(raw);
  },
  toExternal(profile: PortableProfile) {
    return profile;
  },
};

export const capabilityV1ProfileAdapter: ProfileAdapter = {
  id: "capability-v1",
  label: "Declarative Capability Profile (v1)",
  description: "Lightweight declarative profile with providers, host_tools, and skills.",
  fileExtensions: [".json"],
  detect(raw: unknown): boolean {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
    const obj = raw as Record<string, unknown>;
    return obj.version === 1 && typeof obj.id === "string" && ("providers" in obj || "host_tools" in obj);
  },
  fromExternal(raw: unknown) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, errors: ["capability-v1 profile must be a JSON object"] };
    }
    const obj = raw as Record<string, unknown>;
    if (obj.version !== 1 || typeof obj.id !== "string") {
      return { ok: false, errors: ["capability-v1 profile requires version: 1 and string id"] };
    }
    const servers: Record<string, string[]> = Object.create(null);
    if (obj.providers && typeof obj.providers === "object" && !Array.isArray(obj.providers)) {
      for (const [provider, tools] of Object.entries(obj.providers as Record<string, unknown>)) {
        const names = Array.isArray(tools)
          ? tools.filter((t): t is string => typeof t === "string" && t.length > 0)
          : tools && typeof tools === "object"
            ? Object.keys(tools as Record<string, unknown>)
            : [];
        if (names.length) {
          servers[provider] = names;
        }
      }
    }
    const hostTools = Array.isArray(obj.host_tools)
      ? obj.host_tools.filter((t): t is string => typeof t === "string" && t.length > 0)
      : [];
    const skills = Array.isArray(obj.skills)
      ? obj.skills.filter((s): s is string => typeof s === "string" && s.length > 0)
      : [];
    return parsePortableProfile({
      version: 1, id: slugId(obj.id), brief: obj.brief, role: obj.role, model: obj.model,
      domain: obj.domain, thinking: obj.thinking, effort: obj.effort, persona: obj.persona,
      tools: obj.tools, sandbox: obj.sandbox, runTimeoutSeconds: obj.runTimeoutSeconds,
      ...(Object.keys(servers).length ? { servers } : {}),
      ...(hostTools.length ? { hostTools } : {}),
      ...(skills.length ? { skills } : {}),
    });
  },
  toExternal(profile: PortableProfile) {
    const { providers: sourceProviders, servers, hostTools: nativeTools, host_tools: legacyTools, ...fields } = profile;
    const providers: Record<string, Record<string, Record<string, never>>> = Object.create(null);
    for (const [server, tools] of Object.entries(sourceProviders ?? {})) {
      const names = Array.isArray(tools) ? tools : Object.keys(tools);
      providers[server] = Object.fromEntries(names.map((name) => [name, {}]));
    }
    if (servers) {
      for (const [server, tools] of Object.entries(servers)) {
        providers[server] = { ...providers[server], ...Object.fromEntries(tools.map((t) => [t, {}])) };
      }
    } else {
      for (const tool of extractToolNames(profile)) {
        const normalized = tool.startsWith("mcp__") ? tool.slice(5) : tool;
        const sep = normalized.indexOf("__");
        if (sep > 0) {
          const server = normalized.slice(0, sep);
          const name = normalized.slice(sep + 2);
          providers[server] ??= Object.create(null);
          providers[server][name] = {};
        }
      }
    }
    const hostTools = [...new Set([...(nativeTools ?? []), ...(legacyTools ?? [])])];
    return {
      ...fields,
      providers,
      ...(hostTools.length ? { host_tools: hostTools } : {}),
    };
  },
};

export type AgentSessionsProfile = {
  version: 1;
  format: "clawsquads-agent-sessions";
  id: string;
  host: LaunchHost;
  profile: PortableProfile;
  fingerprint: string;
};

export const agentSessionsProfileAdapter: ProfileAdapter = {
  id: "agent-sessions",
  label: "Agent Sessions Profile Metadata",
  description: "Exchanges portable profile metadata and imports names from existing Agent Sessions pins.",
  fileExtensions: [".json"],
  detect(raw: unknown): boolean {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
    const obj = raw as Record<string, unknown>;
    return obj.format === "clawsquads-agent-sessions" ||
      (obj.version === 1 && typeof obj.cwd === "string" && typeof obj.host === "string" && Array.isArray(obj.files));
  },
  fromExternal(raw: unknown) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, errors: ["agent-sessions profile must be a JSON object"] };
    }
    const obj = raw as Record<string, unknown>;
    if (typeof obj.host !== "string" || !LAUNCH_HOSTS.has(obj.host as LaunchHost)) {
      return { ok: false, errors: ["agent-sessions profile requires a valid host (claude, codex, agy, opencode, pi)"] };
    }
    if (obj.format === "clawsquads-agent-sessions") {
      const { fingerprint, ...metadata } = obj;
      const parsed = parsePortableProfile(metadata.profile);
      if (metadata.version !== 1 || !parsed.ok || metadata.id !== parsed.profile.id ||
          fingerprint !== sha256Hex(canonicalStringify(metadata))) {
        return { ok: false, errors: ["invalid Agent Sessions profile metadata"] };
      }
      return parsed;
    }
    const { id, ...pin } = obj;
    if (pin.version !== 1 || typeof pin.name !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(pin.name) ||
        typeof pin.cwd !== "string" || !Array.isArray(pin.files) || !pin.files.length) {
      return { ok: false, errors: ["expected an Agent Sessions pin from profile create"] };
    }
    // Agent Sessions hashes compact sorted JSON with non-ASCII characters escaped.
    const wire = canonicalStringify(pin).replace(/[^\x00-\x7f]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
    if (id !== sha256Hex(wire)) return { ok: false, errors: ["Agent Sessions pin fingerprint does not match"] };
    return parsePortableProfile({ version: 1, id: slugId(pin.name) });
  },
  toExternal(profile: PortableProfile, options?: { host?: LaunchHost }): AgentSessionsProfile {
    const host: LaunchHost = options?.host && LAUNCH_HOSTS.has(options.host) ? options.host : "claude";
    const body = {
      version: 1 as const, format: "clawsquads-agent-sessions" as const, id: profile.id, host, profile,
    };
    return { ...body, fingerprint: sha256Hex(canonicalStringify(body)) };
  },
};

export const defaultProfileAdapterRegistry: ProfileAdapterRegistry = createProfileAdapterRegistry(
  [clawsquadsProfileAdapter, capabilityV1ProfileAdapter, agentSessionsProfileAdapter],
  DEFAULT_PROFILE_ADAPTER_ID,
);

export function registerProfileAdapter(adapter: ProfileAdapter): void {
  defaultProfileAdapterRegistry.register(adapter);
}

export function listProfileAdapters(): ProfileAdapterDescriptor[] {
  return defaultProfileAdapterRegistry.list();
}

export function importProfileViaAdapter(
  raw: unknown,
  format: string = "auto",
  registry: ProfileAdapterRegistry = defaultProfileAdapterRegistry,
): ProfileImportResult {
  const normalized = format.trim().toLowerCase();
  if (normalized && normalized !== "auto") {
    const adapter = registry.get(normalized);
    if (!adapter) return { ok: false, errors: [`unknown profile adapter ${JSON.stringify(format)}`] };
    const result = adapter.fromExternal(raw);
    return result.ok ? { ok: true, adapterId: adapter.id, profile: result.profile } : result;
  }
  for (const adapter of registry.all()) {
    if (!adapter.detect(raw)) continue;
    const result = adapter.fromExternal(raw);
    if (result.ok) return { ok: true, adapterId: adapter.id, profile: result.profile };
    return result;
  }
  const fallback = clawsquadsProfileAdapter.fromExternal(raw);
  return fallback.ok
    ? { ok: true, adapterId: clawsquadsProfileAdapter.id, profile: fallback.profile }
    : { ok: false, errors: ["could not detect a supported profile format (expected clawsquads, capability-v1, or agent-sessions)"] };
}

export function exportProfileViaAdapter(
  profile: PortableProfile,
  format: string = DEFAULT_PROFILE_ADAPTER_ID,
  options?: { host?: LaunchHost },
  registry: ProfileAdapterRegistry = defaultProfileAdapterRegistry,
): { ok: true; adapterId: string; output: unknown } | { ok: false; errors: string[] } {
  const adapter = registry.get(format);
  if (!adapter) return { ok: false, errors: [`unknown profile adapter ${JSON.stringify(format)}`] };
  return { ok: true, adapterId: adapter.id, output: adapter.toExternal(profile, options) };
}
