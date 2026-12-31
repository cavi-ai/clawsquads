// Vendor-neutral portable profile bundle (v1): round-trips scoped worker/ephemeral/member
// definitions between ClawSquads manifests and external capability-profile formats.
import { z } from "zod";
import {
  listFirstClassMembers,
  profileEffortSchema,
  profilePersonaSchema,
  profileThinkingSchema,
  squadEphemeralSchema,
  thinkingToEffort,
  type SquadEphemeral,
  type SquadFirstClassMember,
  type SquadManifest,
} from "../manifest/squad-manifest.js";

const ID_RE = /^[a-z0-9][a-z0-9-]*$/;

const providerToolsSchema = z.union([
  z.array(z.string().min(1)),
  z.record(z.string().min(1), z.record(z.string(), z.unknown())),
]);

const toolsSchema = z.union([
  z.array(z.string().min(1)),
  z
    .object({
      allow: z.array(z.string().min(1)).optional(),
      deny: z.array(z.string().min(1)).optional(),
    })
    .strict(),
]);

export const portableProfileSchema = z
  .object({
    version: z.literal(1),
    id: z.string().min(1).max(48).regex(ID_RE, "ids use lower-kebab: a-z, 0-9, dashes, no leading dash"),
    identity: squadEphemeralSchema.shape.identity.unwrap().pick({ name: true }).optional(),
    brief: z.string().min(1).max(500).optional(),
    role: z.string().min(1).max(120).optional(),
    owner: z.string().min(1).max(48).regex(ID_RE, "ids use lower-kebab: a-z, 0-9, dashes, no leading dash").optional(),
    domain: z.string().min(1).max(48).regex(ID_RE, "domains use lower-kebab: a-z, 0-9, dashes, no leading dash").optional(),
    model: z.string().min(1).max(200).optional(),
    thinking: profileThinkingSchema.optional(),
    effort: profileEffortSchema.optional(),
    persona: profilePersonaSchema.optional(),
    providers: z.record(z.string().min(1), providerToolsSchema).optional(),
    servers: z.record(z.string().min(1), z.array(z.string().min(1))).optional(),
    hostTools: z.array(z.string().min(1)).optional(),
    tools: toolsSchema.optional(),
    skills: z.array(z.string().min(1).max(300)).max(32).optional(),
    runTimeoutSeconds: z.number().int().nonnegative().optional(),
    sandbox: z
      .object({
        enabled: z.boolean().optional(),
        backend: z.enum(["docker", "openshell"]).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type PortableProfile = z.infer<typeof portableProfileSchema>;

export type PortableProfileBundle = {
  version: 1;
  squadId: string;
  profiles: PortableProfile[];
};

export function parsePortableProfile(
  raw: unknown,
): { ok: true; profile: PortableProfile } | { ok: false; errors: string[] } {
  const parsed = portableProfileSchema.safeParse(raw);
  if (parsed.success) return { ok: true, profile: parsed.data };
  return {
    ok: false,
    errors: parsed.error.issues.map((issue) =>
      issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message,
    ),
  };
}

/** Selects a single profile from either a portable profile file or an exported bundle. */
export function selectPortableProfile(raw: unknown, id?: string, parse = parsePortableProfile): ReturnType<typeof parsePortableProfile> {
  if (raw && typeof raw === "object" && "profiles" in raw) {
    if (!("version" in raw) || raw.version !== 1 || !Array.isArray(raw.profiles)) {
      return { ok: false, errors: ["expected a version 1 portable profile bundle"] };
    }
    if (!id && raw.profiles.length === 1) return parse(raw.profiles[0]);
    if (!id) return { ok: false, errors: ["use --profile-id <id> to select a profile from the bundle"] };
    const matches = raw.profiles.map((item: unknown) => ({ item, parsed: parse(item) })).filter(({ item, parsed }) =>
      (item && typeof item === "object" && "id" in item && item.id === id) || (parsed.ok && parsed.profile.id === id),
    );
    if (matches.length !== 1) return { ok: false, errors: [`expected one bundle profile named ${JSON.stringify(id)}`] };
    return matches[0]!.parsed;
  }
  const result = parse(raw);
  if (result.ok && id && result.profile.id !== id) {
    return { ok: false, errors: [`file does not contain profile ${JSON.stringify(id)}`] };
  }
  return result;
}

function mcpToolName(server: string, tool: string): string {
  return tool.startsWith("mcp__") ? tool : `mcp__${server}__${tool}`;
}

/** Expands `providers`, `servers`, `hostTools`, and `tools` into a sorted allow/deny pair. */
export function expandProfileTools(profile: PortableProfile): { allow: string[]; deny?: string[] } {
  const allowSet = new Set<string>();
  if (profile.providers) {
    for (const [server, entry] of Object.entries(profile.providers)) {
      const names = Array.isArray(entry) ? entry : Object.keys(entry);
      for (const tool of names) allowSet.add(mcpToolName(server, tool));
    }
  }
  if (profile.servers) {
    for (const [server, names] of Object.entries(profile.servers)) {
      for (const tool of names) allowSet.add(mcpToolName(server, tool));
    }
  }
  for (const tool of profile.hostTools ?? []) allowSet.add(tool);
  let deny: string[] | undefined;
  if (Array.isArray(profile.tools)) {
    for (const tool of profile.tools) allowSet.add(tool);
  } else if (profile.tools) {
    for (const tool of profile.tools.allow ?? []) allowSet.add(tool);
    if (profile.tools.deny?.length) deny = [...new Set(profile.tools.deny)].sort();
  }
  const allow = [...allowSet].sort();
  return deny ? { allow, deny } : { allow };
}

/** Converts a portable profile into a `SquadEphemeral` manifest entry. */
export function portableProfileToEphemeral(profile: PortableProfile): SquadEphemeral {
  const { allow, deny } = expandProfileTools(profile);
  const tools =
    allow.length || deny?.length
      ? {
          ...(allow.length ? { allow } : {}),
          ...(deny?.length ? { deny } : {}),
        }
      : undefined;
  return {
    id: profile.id,
    ...(profile.role ? { role: profile.role } : {}),
    ...(profile.owner ? { owner: profile.owner } : {}),
    ...(profile.domain ? { domain: profile.domain } : {}),
    ...(profile.identity?.name ? { identity: { name: profile.identity.name } } : {}),
    purpose: (profile.brief ?? profile.role ?? `Scoped ${profile.id} profile`).slice(0, 280),
    ...(profile.model ? { model: profile.model } : {}),
    ...(profile.thinking ? { thinking: profile.thinking } : {}),
    ...(profile.effort ? { effort: profile.effort } : {}),
    ...(profile.persona ? { persona: profile.persona } : {}),
    ...(tools ? { tools } : {}),
    ...(profile.skills?.length ? { skills: [...profile.skills] } : {}),
    ...(profile.runTimeoutSeconds !== undefined ? { runTimeoutSeconds: profile.runTimeoutSeconds } : {}),
  };
}

/** Converts a portable profile into a specialist manifest entry (validated by `parseSquadManifest`). */
export function portableProfileToSpecialist(profile: PortableProfile) {
  const { allow, deny } = expandProfileTools(profile);
  const effort = profile.effort ?? (profile.thinking ? thinkingToEffort(profile.thinking) : undefined);
  const tools =
    allow.length || deny?.length
      ? {
          ...(allow.length ? { allow } : {}),
          ...(deny?.length ? { deny } : {}),
        }
      : undefined;
  return {
    id: profile.id,
    role: profile.role ?? profile.id,
    domain: profile.domain ?? profile.id,
    ...(profile.model ? { model: profile.model } : {}),
    ...(effort ? { effort } : {}),
    ...(profile.persona ? { persona: profile.persona } : {}),
    ...(tools ? { tools } : {}),
    ...(profile.skills?.length ? { skills: [...profile.skills] } : {}),
  };
}

/**
 * Splits a flat tool allowlist into capability-style `providers` (`mcp__<server>__<tool>` or
 * `<server>__<tool>` -> `{ [server]: { [tool]: {} } }`) and `hostTools` (everything else).
 */
export function splitAllowlistToProviders(allow: readonly string[]): {
  providers?: Record<string, Record<string, Record<string, never>>>;
  hostTools?: string[];
} {
  const providers: Record<string, Record<string, Record<string, never>>> = Object.create(null);
  const hostTools: string[] = [];
  for (const entry of [...new Set(allow)].sort()) {
    const name = /^mcp__/i.test(entry) ? entry.slice(5) : entry;
    const match = /^([a-z0-9][a-z0-9_-]*?)__(.+)$/i.exec(name);
    if (match) {
      const server = match[1]!;
      const tool = match[2]!;
      (providers[server] ??= Object.create(null))[tool] = {};
    } else {
      hostTools.push(entry);
    }
  }
  return {
    ...(Object.keys(providers).length ? { providers } : {}),
    ...(hostTools.length ? { hostTools } : {}),
  };
}

function sandboxSummary(
  sandbox: SquadManifest["sandbox"] | undefined,
): PortableProfile["sandbox"] | undefined {
  if (!sandbox) return undefined;
  return {
    enabled: sandbox.enabled,
    ...(sandbox.backend ? { backend: sandbox.backend } : {}),
  };
}

export function ephemeralToPortableProfile(
  ephemeral: SquadEphemeral,
  sandbox?: SquadManifest["sandbox"],
): PortableProfile {
  const split = ephemeral.tools?.allow?.length ? splitAllowlistToProviders(ephemeral.tools.allow) : {};
  const deny = ephemeral.tools?.deny?.length ? [...ephemeral.tools.deny] : undefined;
  const effort = ephemeral.effort ?? (ephemeral.thinking ? thinkingToEffort(ephemeral.thinking) : undefined);
  const sb = sandboxSummary(sandbox);
  return {
    version: 1,
    id: ephemeral.id,
    brief: ephemeral.purpose,
    ...(ephemeral.role ? { role: ephemeral.role } : {}),
    ...(ephemeral.owner ? { owner: ephemeral.owner } : {}),
    ...(ephemeral.domain ? { domain: ephemeral.domain } : {}),
    ...(ephemeral.identity?.name ? { identity: { name: ephemeral.identity.name } } : {}),
    ...(ephemeral.model ? { model: ephemeral.model } : {}),
    ...(ephemeral.thinking ? { thinking: ephemeral.thinking } : {}),
    ...(effort ? { effort } : {}),
    ...(ephemeral.persona ? { persona: ephemeral.persona } : {}),
    ...split,
    ...(deny ? { tools: { deny } } : {}),
    ...(ephemeral.skills?.length ? { skills: [...ephemeral.skills] } : {}),
    ...(ephemeral.runTimeoutSeconds !== undefined ? { runTimeoutSeconds: ephemeral.runTimeoutSeconds } : {}),
    ...(sb ? { sandbox: sb } : {}),
  };
}

export function memberToPortableProfile(
  member: SquadFirstClassMember,
  sandbox?: SquadManifest["sandbox"],
): PortableProfile {
  const split = member.tools?.allow?.length ? splitAllowlistToProviders(member.tools.allow) : {};
  const deny = member.tools?.deny?.length ? [...member.tools.deny] : undefined;
  const sb = sandboxSummary(sandbox);
  return {
    version: 1,
    id: member.id,
    ...(member.role ? { brief: `${member.tier}: ${member.role}`, role: member.role } : {}),
    ...(member.domain ? { domain: member.domain } : {}),
    ...(member.model ? { model: member.model } : {}),
    ...(member.effort ? { effort: member.effort } : {}),
    ...(member.persona ? { persona: member.persona } : {}),
    ...split,
    ...(deny ? { tools: { deny } } : {}),
    ...(member.skills?.length ? { skills: [...member.skills] } : {}),
    ...(sb ? { sandbox: sb } : {}),
  };
}

export function exportSquadProfiles(manifest: SquadManifest): PortableProfileBundle {
  const profiles: PortableProfile[] = [
    ...listFirstClassMembers(manifest).map((m) => memberToPortableProfile(m, manifest.sandbox)),
    ...manifest.ephemerals.map((e) => ephemeralToPortableProfile(e, manifest.sandbox)),
  ];
  return { version: 1, squadId: manifest.id, profiles };
}
