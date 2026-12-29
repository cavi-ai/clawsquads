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
import {
  isSharedWithSquad,
  listFirstClassMembers,
  listSharedMembers,
  type SquadManifest,
  type SquadWorkflowStep,
} from "../manifest/squad-manifest.js";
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
  /** Home squad plus every authorized consumer squad referencing this agent via `sharedMembers`. */
  servingSquads(agentId: string): string[];
  /** Drop every cache; the next call re-reads the home and every manifest. */
  invalidate(): void;
};

/** What a caller-routed consumer needs: the caller's squad, and the ids to name when there is none. */
export type SquadRouter = {
  squadFor(agentId: string | undefined): SquadManifest | null;
  squadIds(): string[];
  /** Optional lookups for cross-squad shared service authorization and session resolution. */
  squadForId?(squadId: string): SquadManifest | null;
  isAuthorizedConsumer?(targetAgentId: string, consumerSquadId: string): boolean;
  servingSquads?(agentId: string): string[];
};

/** Cross-squad member catalog entry passed to doctor rules alongside `DoctorContext`. */
export type SharedMemberCatalogEntry = { homeSquad: string; sharedWith?: string[] };
export type SharedMemberDoctorContext = {
  sharedMemberCatalog?: Record<string, SharedMemberCatalogEntry>;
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
  let listing: { homeStat: ManifestStat | undefined; extras: string; folders: string; dirStats: string; candidates: Candidate[] } | undefined;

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
    const homeUnchanged =
      listing !== undefined &&
      listing.extras === extras &&
      listing.homeStat?.mtimeMs === homeStat?.mtimeMs &&
      listing.homeStat?.size === homeStat?.size;
    const foldersList = homeUnchanged ? listing!.folders.split("\0").filter(Boolean) : readDir(squadsDir).sort();
    const folders = foldersList.join("\0");
    const dirStats = foldersList
      .map((folder) => {
        const s = stat(path.join(squadsDir, folder));
        return `${folder}:${s?.mtimeMs ?? -1}:${s?.size ?? -1}`;
      })
      .join("\0");
    if (homeUnchanged && listing!.dirStats === dirStats) {
      return listing!.candidates;
    }
    const seen = new Set<string>();
    const found: Candidate[] = [];
    for (const folder of foldersList) {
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
    listing = { homeStat, extras, folders, dirStats, candidates: found };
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
    servingSquads: (agentId) => servingSquadsFor(parsed().map((entry) => entry.manifest!), agentId),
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
    squadForId: (squadId) => registry.get(squadId)?.manifest ?? null,
    isAuthorizedConsumer: (targetAgentId, consumerSquadId) => isAuthorizedConsumer(registry, targetAgentId, consumerSquadId),
    servingSquads: (agentId) => registry.servingSquads(agentId),
  };
}

const SQUAD_WORK_SESSION_RE = /(?:^|:)clawsquads:([a-z0-9][a-z0-9-]*):(?:card|wf):/i;
const WORKBOARD_CARD_SESSION_RE = /(?:^|:)subagent:workboard-([a-z0-9][a-z0-9._-]*)$/i;
const NATIVE_WORKBOARD_CARD_RE = /(?:^|:)subagent:workboard-([a-z0-9][a-z0-9_-]*)-([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i;

export function isWorkboardSessionKey(sessionKey: string | undefined): boolean {
  return Boolean(sessionKey && WORKBOARD_CARD_SESSION_RE.test(sessionKey));
}

function nativeWorkboardBoardSegment(sessionKey: string): string | undefined {
  return NATIVE_WORKBOARD_CARD_RE.exec(sessionKey)?.[1]?.toLowerCase();
}

function encodeWorkboardBoardId(id: string): string {
  return id.replace(/[^a-z0-9_-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
}

/** Verify native card scope against the persisted board because the key's board segment is lossy. */
export function lookupNativeWorkboardBoard(
  sessionKey: string | undefined,
  lookup?: (sessionKey: string, cardId: string) => Promise<string | null>,
): Promise<string | null> | undefined {
  if (!sessionKey || !lookup) return undefined;
  const match = NATIVE_WORKBOARD_CARD_RE.exec(sessionKey.toLowerCase());
  if (!match) return undefined;
  const [, segment, cardId] = match;
  return lookup(sessionKey, cardId!).then((board) => board && encodeWorkboardBoardId(board) === segment ? board : null);
}

/**
 * Parses the active squad/board id from a work session key or active ephemeral lane:
 * - workflow step (`[agent:<id>:]clawsquads:<squadId>:wf:<workflowId>[:…]`)
 * - active ephemeral lane (`activeLane.squadId`)
 * - internal board card (`agent:<id>:clawsquads:<squadId>:card:<cardId>`)
 * - OpenClaw Workboard card (`agent:<id>:subagent:workboard-<boardId>-<cardId>`)
 *
 * Native card UUIDs delimit the board ID. Non-UUID card keys use the longest known board prefix.
 */
export function sessionSquadId(
  sessionKey: string | undefined,
  knownSquadIds?: readonly string[],
  activeLane?: { squadId: string },
): string | undefined {
  if (activeLane?.squadId) return activeLane.squadId;
  if (!sessionKey) return undefined;
  const internal = SQUAD_WORK_SESSION_RE.exec(sessionKey);
  if (internal) return internal[1]!.toLowerCase();
  const wb = WORKBOARD_CARD_SESSION_RE.exec(sessionKey);
  if (!wb) return undefined;
  const nativeBoard = nativeWorkboardBoardSegment(sessionKey);
  if (nativeBoard) {
    if (!knownSquadIds) return nativeBoard;
    const matches = knownSquadIds.filter((id) => encodeWorkboardBoardId(id) === nativeBoard);
    return matches.length === 1 && matches[0] === nativeBoard ? nativeBoard : undefined;
  }
  const rest = wb[1]!.toLowerCase();
  if (knownSquadIds?.length) {
    let best: string | undefined;
    for (const id of knownSquadIds) {
      const lower = id.toLowerCase();
      if (rest.startsWith(`${lower}-`) && (!best || lower.length > best.length)) best = id;
    }
    return best;
  }
  const cardMarker = /^([a-z0-9][a-z0-9._-]*?)-card-[a-z0-9._-]+$/.exec(rest);
  if (cardMarker) return cardMarker[1];
  const firstDash = rest.indexOf("-");
  return firstDash > 0 ? rest.slice(0, firstDash) : undefined;
}

/**
 * Resolves the active squad id from a session key, probing hyphen boundaries from longest to
 * shortest against `squadForId` when `knownSquadIds` is omitted.
 */
export function resolveSessionSquadId(
  sessionKey: string | undefined,
  squadForId?: (squadId: string) => SquadManifest | null | undefined,
  knownSquadIds?: readonly string[],
  activeLane?: { squadId: string },
): string | undefined {
  if (activeLane?.squadId) return activeLane.squadId;
  if (!sessionKey) return undefined;
  const internal = SQUAD_WORK_SESSION_RE.exec(sessionKey);
  if (internal) return internal[1]!.toLowerCase();
  const nativeBoard = nativeWorkboardBoardSegment(sessionKey);
  if (nativeBoard) {
    if (knownSquadIds) return sessionSquadId(sessionKey, knownSquadIds);
    return !squadForId || squadForId(nativeBoard) ? nativeBoard : undefined;
  }
  if (knownSquadIds?.length) return sessionSquadId(sessionKey, knownSquadIds);
  const wb = WORKBOARD_CARD_SESSION_RE.exec(sessionKey);
  if (!wb) return undefined;
  const rest = wb[1]!.toLowerCase();
  if (squadForId) {
    for (let i = rest.length - 1; i > 0; i -= 1) {
      if (rest[i] !== "-") continue;
      const candidate = rest.slice(0, i);
      if (squadForId(candidate)) return candidate;
    }
    return undefined;
  }
  return sessionSquadId(sessionKey);
}

/** True when `consumerSquadId` is the agent's home squad or is authorized by its home `sharedWith` list. */
export function isAuthorizedConsumerInManifests(
  manifests: readonly SquadManifest[],
  targetAgentId: string,
  consumerSquadId: string,
): boolean {
  const claim = findNativeAgentClaim(manifests, targetAgentId);
  if (!claim || claim === "ambiguous" || !("tier" in claim.member)) return false;
  if (claim.manifest.id === consumerSquadId) return true;
  return isSharedWithSquad(claim.member, consumerSquadId);
}

/** True when `consumerSquadId` is the agent's home squad or is authorized by its home `sharedWith` list. */
export function isAuthorizedConsumer(
  registry: SquadRegistry,
  targetAgentId: string,
  consumerSquadId: string,
): boolean {
  const home = registry.byMember(targetAgentId)?.manifest;
  if (!home) return false;
  if (home.id === consumerSquadId) return true;
  const member = listFirstClassMembers(home).find((entry) => entry.id === targetAgentId);
  return isSharedWithSquad(member, consumerSquadId);
}

/** True when `consumer` declares a `sharedMembers` ref to `agentId` matching `home` AND `home` authorizes it. */
export function isAuthorizedSharedRef(
  home: SquadManifest | null | undefined,
  consumer: SquadManifest | null | undefined,
  agentId: string,
): boolean {
  if (!home || !consumer || home.id === consumer.id) return false;
  const ref = listSharedMembers(consumer).find((entry) => entry.id === agentId);
  if (!ref || ref.homeSquad !== home.id) return false;
  const member = listFirstClassMembers(home).find((entry) => entry.id === agentId);
  return isSharedWithSquad(member, consumer.id);
}

/** A missing or revoked consumer must never turn a service session into a home session. */
export function memberSessionSquad(
  home: SquadManifest,
  agentId: string,
  sessionKey: string | undefined,
  lookup: {
    squadForId?: (id: string) => SquadManifest | null | undefined;
    squadIds?: () => string[];
    isAuthorizedConsumer?: (agentId: string, squadId: string) => boolean;
  },
  nativeBoard?: string | null,
): SquadManifest | null {
  if (!sessionKey) return home;
  const workboard = isWorkboardSessionKey(sessionKey);
  const id = nativeBoard === undefined
    ? resolveSessionSquadId(sessionKey, lookup.squadForId, workboard ? lookup.squadIds?.() : undefined)
    : nativeBoard;
  if (!id) return workboard ? null : home;
  if (id === home.id) return home;
  const consumer = lookup.squadForId?.(id);
  if (!consumer || !isAuthorizedSharedRef(home, consumer, agentId) ||
      lookup.isAuthorizedConsumer?.(agentId, id) === false) return null;
  return consumer;
}

export function authorizedSharedHome(
  registry: Pick<SquadRegistry, "byMember"> | undefined,
  consumer: SquadManifest,
  agentId: string,
): SquadManifest | undefined {
  if (!listSharedMembers(consumer).some((ref) => ref.id === agentId)) return;
  const home = registry?.byMember(agentId)?.manifest;
  return home && isAuthorizedSharedRef(home, consumer, agentId) ? home : undefined;
}

export function authorizedSharedIds(registry: Pick<SquadRegistry, "byMember">, consumer: SquadManifest): string[] {
  return listSharedMembers(consumer).filter((ref) => authorizedSharedHome(registry, consumer, ref.id)).map((ref) => ref.id);
}

/** A shared runner's spawn labels resolve in its home squad. */
export function sharedWorkflowProfileError(manifest: SquadManifest, step: SquadWorkflowStep): string | undefined {
  if (step.ephemeral && listSharedMembers(manifest).some((ref) => ref.id === step.runner)) {
    return `step ${JSON.stringify(step.id)} ephemeral: use a member of squad ${manifest.id} to run profile ${JSON.stringify(step.ephemeral)}`;
  }
}

/** Home squad id plus every consumer squad id authorized to reference `agentId` via `sharedMembers`. */
export function servingSquadsFor(manifests: readonly SquadManifest[], agentId: string): string[] {
  const claim = findNativeAgentClaim(manifests, agentId);
  const home = claim && claim !== "ambiguous" && "tier" in claim.member ? claim.manifest : undefined;
  const ids = new Set<string>();
  if (home) ids.add(home.id);
  for (const manifest of manifests) {
    if (home && manifest.id !== home.id && isAuthorizedSharedRef(home, manifest, agentId)) {
      ids.add(manifest.id);
    }
  }
  return [...ids];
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
): Pick<DoctorContext, "squadsDir" | "otherSquadIds" | "otherSquadMembers" | "registeredTemplates"> & SharedMemberDoctorContext {
  const entries = registry.list();
  const current = entries.find((entry) => entry.id === squadId && entry.manifest)?.manifest;
  const others = entries.filter((entry) => entry.manifest !== null && entry.id !== squadId);
  const otherSquadMembers: Record<string, string> = Object.create(null);
  const sharedMemberCatalog: Record<string, SharedMemberCatalogEntry> = Object.create(null);
  for (const entry of others) {
    for (const id of nativeAgentIds(entry.manifest!)) otherSquadMembers[id] = entry.id;
    for (const member of listFirstClassMembers(entry.manifest!)) {
      sharedMemberCatalog[member.id] = {
        homeSquad: entry.id,
        ...(member.sharedWith ? { sharedWith: [...member.sharedWith] } : {}),
      };
    }
  }
  const registeredTemplates = Object.fromEntries(current ? listFirstClassMembers(current)
    .flatMap((member) => member.source === "template" && member.template ? [[member.id, member.template]] : []) : []);
  return { squadsDir: registry.squadsDir, otherSquadIds: others.map((entry) => entry.id), otherSquadMembers, registeredTemplates, sharedMemberCatalog };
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
