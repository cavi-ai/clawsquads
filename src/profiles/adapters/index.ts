// Built-in profile adapters: `clawsquads` (default canonical v1), `capability-v1`, `agent-sessions`, and `cavi-producer`.
import { createHash } from "node:crypto";
import { expandProfileTools, parsePortableProfile, splitAllowlistToProviders, type PortableProfile } from "../profile-bundle.js";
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

export const CAVI_PRODUCER_MAX_TOOLS = 33;
const CAVI_PRODUCER_ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
const CAVI_PRODUCER_TOOL_RE = /^[a-z][a-z0-9_]{0,63}$/;
const CAVI_PRODUCER_SKILL_RE = /^specialists\/[a-z][a-z0-9-]{0,31}\/SKILL\.md$/;

function isCaviProducerShape(raw: unknown): raw is Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  if (obj.version !== 1 || typeof obj.id !== "string" || typeof obj.brief !== "string") return false;
  if ("providers" in obj || "host" in obj || "files" in obj) return false;
  if (!Array.isArray(obj.tools) || obj.tools.length === 0) return false;
  if (!obj.tools.every((t) => typeof t === "string" && !t.includes("__") && !t.includes("*") && CAVI_PRODUCER_TOOL_RE.test(t))) {
    return false;
  }
  return Array.isArray(obj.skills) && obj.skills.some((s) => typeof s === "string" && CAVI_PRODUCER_SKILL_RE.test(s));
}

export const caviProducerProfileAdapter: ProfileAdapter = {
  id: "cavi-producer",
  label: "CAVI Producer Specialist Profile (v1)",
  description: "CAVI Producer specialist JSON with <=33 Ableton tools, optional extra MCP servers, and specialist SKILL.md paths.",
  fileExtensions: [".json"],
  detect: isCaviProducerShape,
  fromExternal(raw: unknown) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, errors: ["cavi-producer profile must be a JSON object"] };
    }
    const obj = raw as Record<string, unknown>;
    const errors: string[] = [];
    if (obj.version !== 1) errors.push("cavi-producer profile requires version: 1");
    if (typeof obj.id !== "string" || !CAVI_PRODUCER_ID_RE.test(obj.id)) {
      errors.push("cavi-producer profile requires a valid lower-kebab id (max 32 chars)");
    }
    if (typeof obj.brief !== "string" || !obj.brief.trim()) {
      errors.push("cavi-producer profile requires a non-empty brief");
    }
    if (!Array.isArray(obj.tools) || obj.tools.length === 0) {
      errors.push("cavi-producer profile requires a non-empty tools array");
    }
    const baseTools = Array.isArray(obj.tools)
      ? obj.tools.filter((t): t is string => typeof t === "string")
      : [];
    if (Array.isArray(obj.tools) && baseTools.length !== obj.tools.length) {
      errors.push("cavi-producer tools must be strings");
    }
    for (const tool of baseTools) {
      if (!CAVI_PRODUCER_TOOL_RE.test(tool) || tool.includes("__")) {
        errors.push(`invalid cavi-producer tool name: ${tool}`);
      }
    }
    if (new Set(baseTools).size !== baseTools.length) {
      errors.push("cavi-producer tools must not contain duplicates");
    }
    const providers: Record<string, string[]> = Object.create(null);
    if (baseTools.length) providers.ableton = [...baseTools];
    let totalTools = baseTools.length;
    if (obj.servers !== undefined) {
      if (!obj.servers || typeof obj.servers !== "object" || Array.isArray(obj.servers)) {
        errors.push("cavi-producer servers must be an object mapping server ids to tool arrays");
      } else {
        for (const [server, list] of Object.entries(obj.servers as Record<string, unknown>)) {
          if (!CAVI_PRODUCER_ID_RE.test(server)) errors.push(`invalid cavi-producer server id: ${server}`);
          if (!Array.isArray(list) || list.length === 0) {
            errors.push(`cavi-producer server ${server} requires a non-empty tool array`);
            continue;
          }
          const names: string[] = [];
          for (const item of list) {
            if (typeof item !== "string" || !CAVI_PRODUCER_TOOL_RE.test(item) || item.includes("__")) {
              errors.push(`invalid tool in cavi-producer server ${server}: ${String(item)}`);
              continue;
            }
            if (baseTools.includes(item)) {
              errors.push(`cavi-producer tool ${item} appears in both tools and server ${server}`);
            }
            names.push(item);
          }
          if (new Set(names).size !== names.length) {
            errors.push(`cavi-producer server ${server} repeats a tool`);
          }
          totalTools += names.length;
          (providers[server] ??= []).push(...names);
        }
      }
    }
    if (totalTools > CAVI_PRODUCER_MAX_TOOLS) {
      errors.push(`cavi-producer profile lists ${totalTools} tools; limit is ${CAVI_PRODUCER_MAX_TOOLS}`);
    }
    const skills = Array.isArray(obj.skills)
      ? obj.skills.filter((s): s is string => typeof s === "string" && s.length > 0)
      : [];
    if (!Array.isArray(obj.skills) || skills.length === 0 || skills.length !== obj.skills.length) {
      errors.push("cavi-producer profile requires a non-empty skills array");
    }
    if (errors.length) return { ok: false, errors };
    return parsePortableProfile({
      version: 1,
      id: slugId(obj.id as string),
      brief: obj.brief,
      providers,
      skills,
    });
  },
  toExternal(profile: PortableProfile) {
    const expanded = expandProfileTools(profile);
    if (expanded.deny?.length) {
      throw new Error(`Profile "${profile.id}" has tool denials that cavi-producer format cannot represent.`);
    }
    const split = splitAllowlistToProviders(expanded.allow);
    const providers: Record<string, string[]> = Object.create(null);
    for (const [server, tools] of Object.entries(split.providers ?? {})) {
      providers[server] = Object.keys(tools);
    }
    const abletonKey = Object.hasOwn(providers, "ableton")
      ? "ableton"
      : Object.hasOwn(providers, "ableton-mcp")
        ? "ableton-mcp"
        : undefined;
    const tools = abletonKey ? [...providers[abletonKey]!] : [...(split.host_tools ?? [])];
    const servers: Record<string, string[]> = Object.create(null);
    for (const [server, list] of Object.entries(providers)) {
      if (server === abletonKey || !list.length) continue;
      servers[server] = [...list];
    }
    const total = tools.length + Object.values(servers).reduce((sum, list) => sum + list.length, 0);
    if (total === 0) throw new Error(`Profile "${profile.id}" has no tools to export in cavi-producer format.`);
    if (total > CAVI_PRODUCER_MAX_TOOLS) {
      throw new Error(`Profile "${profile.id}" lists ${total} tools; cavi-producer limit is ${CAVI_PRODUCER_MAX_TOOLS}.`);
    }
    const output = {
      version: 1,
      id: profile.id,
      brief: profile.brief ?? profile.role ?? `Specialist profile ${profile.id}`,
      skills: profile.skills?.length ? [...profile.skills] : [`specialists/${profile.id}/SKILL.md`],
      tools,
      ...(Object.keys(servers).length ? { servers } : {}),
    };
    const validated = caviProducerProfileAdapter.fromExternal(output);
    if (!validated.ok) throw new Error(`Profile "${profile.id}": ${validated.errors.join("; ")}`);
    return output;
  },
};

export const clawsquadsProfileAdapter: ProfileAdapter = {
  id: "clawsquads",
  label: "ClawSquads Canonical Profile (v1)",
  description: "Lean vendor-neutral portable profile format used across ClawSquads manifests.",
  fileExtensions: [".json"],
  detect(raw: unknown): boolean {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
    if (isCaviProducerShape(raw)) return false;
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
      version: 1, id: slugId(obj.id), identity: obj.identity, brief: obj.brief, role: obj.role, model: obj.model,
      domain: obj.domain, thinking: obj.thinking, effort: obj.effort, persona: obj.persona,
      tools: obj.tools, sandbox: obj.sandbox, runTimeoutSeconds: obj.runTimeoutSeconds,
      ...(Object.keys(servers).length ? { servers } : {}),
      ...(hostTools.length ? { hostTools } : {}),
      ...(skills.length ? { skills } : {}),
    });
  },
  toExternal(profile: PortableProfile) {
    const { providers: sourceProviders, servers, hostTools: nativeTools, host_tools: capabilityTools, ...fields } = profile;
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
    const hostTools = [...new Set([...(nativeTools ?? []), ...(capabilityTools ?? [])])];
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
  [clawsquadsProfileAdapter, capabilityV1ProfileAdapter, agentSessionsProfileAdapter, caviProducerProfileAdapter],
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
    : { ok: false, errors: ["could not detect a supported profile format (expected clawsquads, capability-v1, agent-sessions, or cavi-producer)"] };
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
