// The set of squads this install serves: one folder per squad under the squads home, plus any
// manifest the plugin config or the environment still names outside it. Nothing here is "the"
// manifest — every consumer asks for the squad of a specific caller (a member id, a profile id, a
// squad id), so several squads work at once without one being active.
//
// Reads are lazy and cached: the home's directory listing is re-read when the home's mtime changes
// or after `invalidate()`, and each manifest is re-read when its own mtime or size changes, exactly
// as the single-manifest reader did.
import { readdirSync, statSync } from "node:fs";
import path from "node:path";

import { createManifestReader, type ManifestReader, type ManifestStat } from "../manifest/squad-manifest-cache.js";
import type { SquadManifestLogger, SquadManifestProblem } from "../manifest/squad-manifest-file-sync.js";
import { listFirstClassMembers, type SquadManifest } from "../manifest/squad-manifest.js";
import { backingAgentId, hasEphemeralBacking } from "../profiles/ephemeral/ephemeral-backing.js";
import type { DoctorContext } from "./squad-method.js";
import { fail, type Failure } from "../values.js";

export const SQUAD_MANIFEST_FILE_NAME = "squad.json";

/** What keeps a squad from loading: the reader's finding, or an id another squad already holds. */
export type SquadProblem = SquadManifestProblem | { kind: "duplicate"; errors: string[]; settings: string[] };

export type SquadEntry = {
  /** The manifest's id, or the folder name when the manifest does not parse. */
  id: string;
  path: string;
  manifest: SquadManifest | null;
  parseError?: string;
  /** Set beside `parseError` when the cause is known. */
  problem?: SquadProblem;
  /** True for a manifest named by config or env rather than found under the home. */
  external: boolean;
};

export type SquadRegistry = {
  squadsDir: string;
  /** Every entry, parsed or not, sorted by id then path. */
  list(): SquadEntry[];
  /** The parsed entry with this id, or — when none parsed — the entry so its parseError can be inspected. */
  get(id: string): SquadEntry | undefined;
  /** The squad that uniquely claims this agent as coordinator or specialist. */
  byMember(agentId: string): SquadEntry | undefined;
  /** Every squad declaring an ephemeral profile with this id. */
  byEphemeral(profileId: string): SquadEntry[];
  /** Drop every cache; the next call re-reads the home and every manifest. */
  invalidate(): void;
};

/** What a caller-routed consumer needs: the caller's squad, and the ids to name when there is none. */
export type SquadRouter = {
  squadFor(agentId: string | undefined): SquadManifest | null;
  squadIds(): string[];
};

export type SquadRegistryDeps = {
  squadsDir: string;
  /** Manifests outside the home (config `manifestPath`, env). Blank or undefined entries are skipped. */
  extraManifestPaths?: () => (string | undefined)[];
  logger?: SquadManifestLogger;
  /** Injected in tests. Undefined means the path is absent. */
  stat?: (target: string) => ManifestStat | undefined;
  /** Injected in tests: the entry names of a directory. */
  readDir?: (dir: string) => string[];
};

type ReaderSlot = { reader: ManifestReader; lastWarning: string | undefined; lastProblem: SquadManifestProblem | undefined };

function defaultStat(target: string): ManifestStat | undefined {
  try {
    const stat = statSync(target);
    return { mtimeMs: stat.mtimeMs, size: stat.size };
  } catch {
    // No such file.
    return undefined;
  }
}

function defaultReadDir(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    // No such folder.
    return [];
  }
}

type Candidate = { path: string; external: boolean; folder?: string };

export function createSquadRegistry(deps: SquadRegistryDeps): SquadRegistry {
  const squadsDir = path.resolve(deps.squadsDir);
  const stat = deps.stat ?? defaultStat;
  const readDir = deps.readDir ?? defaultReadDir;
  const readers = new Map<string, ReaderSlot>();
  let listing: { homeStat: ManifestStat | undefined; extras: string; candidates: Candidate[] } | undefined;

  const readerFor = (manifestPath: string) => {
    let entry = readers.get(manifestPath);
    if (!entry) {
      const slot: ReaderSlot = { reader: undefined as unknown as ManifestReader, lastWarning: undefined, lastProblem: undefined };
      slot.reader = createManifestReader({
        getPath: () => manifestPath,
        stat,
        logger: {
          warn: (message, problem) => {
            slot.lastWarning = message;
            slot.lastProblem = problem;
            deps.logger?.warn(message, problem);
          },
        },
      });
      entry = slot;
      readers.set(manifestPath, entry);
    }
    return entry;
  };

  const candidates = (): Candidate[] => {
    const homeStat = stat(squadsDir);
    const extraPaths = (deps.extraManifestPaths?.() ?? [])
      .map((candidate) => candidate?.trim())
      .filter((candidate): candidate is string => Boolean(candidate))
      .map((candidate) => path.resolve(candidate));
    const extras = extraPaths.join("\0");
    const fresh =
      listing !== undefined &&
      listing.extras === extras &&
      listing.homeStat?.mtimeMs === homeStat?.mtimeMs &&
      listing.homeStat?.size === homeStat?.size;
    if (fresh) {
      return listing!.candidates;
    }
    const seen = new Set<string>();
    const found: Candidate[] = [];
    for (const folder of readDir(squadsDir).sort()) {
      const manifestPath = path.join(squadsDir, folder, SQUAD_MANIFEST_FILE_NAME);
      if (stat(manifestPath) === undefined) continue;
      seen.add(manifestPath);
      found.push({ path: manifestPath, external: false, folder });
    }
    for (const manifestPath of extraPaths) {
      if (seen.has(manifestPath)) continue;
      seen.add(manifestPath);
      found.push({ path: manifestPath, external: true });
    }
    listing = { homeStat, extras, candidates: found };
    return found;
  };

  const list = (): SquadEntry[] => {
    const entries: SquadEntry[] = [];
    const taken = new Map<string, string>();
    for (const candidate of candidates()) {
      const slot = readerFor(candidate.path);
      // `lastWarning` is set only when the reader actually re-parses (see readerFor's logger), so a
      // cache hit here — the common case on a second `list()` call — leaves the prior warning
      // intact rather than wiping it back to the generic fallback below.
      const manifest = slot.reader.get();
      const id = manifest?.id ?? candidate.folder ?? path.basename(path.dirname(candidate.path));
      const first = taken.get(id);
      if (manifest && first !== undefined) {
        entries.push({ id, path: candidate.path, manifest: null, external: candidate.external, parseError: `duplicate squad id ${JSON.stringify(id)} (already at ${first})`, problem: { kind: "duplicate", errors: [], settings: [] } });
        continue;
      }
      if (manifest) taken.set(id, candidate.path);
      entries.push({
        id,
        path: candidate.path,
        manifest,
        external: candidate.external,
        ...(manifest ? {} : { parseError: slot.lastWarning ?? `could not read ${candidate.path}`, ...(slot.lastProblem ? { problem: slot.lastProblem } : {}) }),
      });
    }
    return entries.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  };

  const parsed = () => list().filter((entry) => entry.manifest !== null);

  return {
    squadsDir,
    list,
    get: (id) =>
      parsed().find((entry) => entry.id === id) ?? list().find((entry) => entry.id === id),
    byMember: (agentId) => {
      const entries = parsed();
      const claim = findNativeAgentClaim(entries.map((entry) => entry.manifest!), agentId);
      if (!claim || claim === "ambiguous" || !("tier" in claim.member)) return undefined;
      return entries.find((entry) => entry.manifest === claim.manifest);
    },
    byEphemeral: (profileId) =>
      parsed().filter((entry) => entry.manifest!.ephemerals.some((ephemeral) => ephemeral.id === profileId)),
    invalidate: () => {
      listing = undefined;
      for (const slot of readers.values()) slot.reader.invalidate();
    },
  };
}

export function routerFor(registry: SquadRegistry): SquadRouter {
  return {
    squadFor: (agentId) => (agentId ? (registry.byMember(agentId)?.manifest ?? null) : null),
    squadIds: () => registry.list().filter((entry) => entry.manifest !== null).map((entry) => entry.id),
  };
}

/** The one sentence every caller-routed tool says to an agent that belongs to no squad. */
export function notAMemberMessage(agentId: string | undefined, squadIds: string[]): string {
  const who = agentId ? `Agent ${JSON.stringify(agentId)}` : "This caller";
  const squads = squadIds.length ? `Squads on this host: ${squadIds.join(", ")}.` : "No squad exists on this host yet.";
  if (!agentId) return `The host did not say which agent is calling, so this caller is not a member of any squad as far as this tool can tell. If the tool takes an agentId parameter, call it again with your own agent id. ${squads}`;
  return `${who} is not a member of any squad, so this tool has nothing to return; do not call it again. ${squads} Only the operator creates or changes a squad (the ClawSquads tab or \`openclaw clawsquads\`); never run those commands yourself. To suggest a squad, call squad_plan_context, then squad_propose.`;
}

/** A native agent id can belong to one standing member or one backed profile, even before up. */
export function nativeAgentClaims(manifest: SquadManifest) {
  return [...listFirstClassMembers(manifest), ...manifest.ephemerals.filter(hasEphemeralBacking)].map((member) => ({
    agentId: "tier" in member ? member.id : backingAgentId(manifest.id, member.id),
    member,
  }));
}

export function nativeAgentIds(manifest: SquadManifest): string[] {
  return nativeAgentClaims(manifest).map(({ agentId }) => agentId);
}

type NativeMember = ReturnType<typeof nativeAgentClaims>[number]["member"];
// A registry edit replaces the manifest. Index each revision once, including intra-squad aliases.
const claimIndexes = new WeakMap<SquadManifest, Map<string, NativeMember | null>>();

export function findNativeAgentClaim(manifests: readonly SquadManifest[], agentId: string) {
  let match: { manifest: SquadManifest; member: NativeMember } | undefined;
  for (const manifest of manifests) {
    let index = claimIndexes.get(manifest);
    if (!index) {
      index = new Map();
      for (const claim of nativeAgentClaims(manifest)) {
        index.set(claim.agentId, index.has(claim.agentId) ? null : claim.member);
      }
      claimIndexes.set(manifest, index);
    }
    const member = index.get(agentId);
    if (member === undefined) continue;
    if (!member || match) return "ambiguous" as const;
    match = { manifest, member };
  }
  return match;
}

export function assertUniqueAgentClaims(manifest: SquadManifest, registry: SquadRegistry): void {
  const { otherSquadMembers } = doctorContextFrom(registry, manifest.id);
  const seen = new Set<string>();
  for (const id of nativeAgentIds(manifest)) {
    const owner = otherSquadMembers?.[id];
    if (owner || seen.has(id)) {
      throw new Error(`OpenClaw agent ${id} is already claimed by squad ${owner ?? manifest.id}. Choose a unique member or profile id.`);
    }
    seen.add(id);
  }
}

/** The registry's half of a doctor context for one squad: the home, and every other squad's id and agents. */
export function doctorContextFrom(
  registry: SquadRegistry,
  squadId: string,
): Pick<DoctorContext, "squadsDir" | "otherSquadIds" | "otherSquadMembers" | "registeredTemplates"> {
  const entries = registry.list();
  const current = entries.find((entry) => entry.id === squadId && entry.manifest)?.manifest;
  const others = entries.filter((entry) => entry.manifest !== null && entry.id !== squadId);
  const otherSquadMembers: Record<string, string> = Object.create(null);
  for (const entry of others) {
    for (const id of nativeAgentIds(entry.manifest!)) otherSquadMembers[id] = entry.id;
  }
  const registeredTemplates = Object.fromEntries(current ? listFirstClassMembers(current)
    .flatMap((member) => member.source === "template" && member.template ? [[member.id, member.template]] : []) : []);
  return { squadsDir: registry.squadsDir, otherSquadIds: others.map((entry) => entry.id), otherSquadMembers, registeredTemplates };
}

/** The caller of a tool that acts for it: the host must name it, and a claimed id may only agree. */
export function resolveNamedCaller(
  ctxAgentId: string | undefined,
  claimed: string | undefined,
): { ok: true; agentId: string } | Failure {
  if (!ctxAgentId) {
    return fail("the host did not identify you, and an agent id you pass yourself does not stand in for it.");
  }
  const caller = resolveCaller(ctxAgentId, claimed);
  return caller.ok ? { ok: true, agentId: ctxAgentId } : caller;
}

/** `ctx.agentId` is the caller; a claimed id may only agree with it. */
export function resolveCaller(
  ctxAgentId: string | undefined,
  claimed: string | undefined,
): { ok: true; agentId: string | undefined } | Failure {
  if (ctxAgentId && claimed && ctxAgentId !== claimed) {
    return fail(`you are ${JSON.stringify(ctxAgentId)}, not ${JSON.stringify(claimed)}; drop the agent id or pass your own.`);
  }
  return { ok: true, agentId: ctxAgentId ?? claimed };
}
