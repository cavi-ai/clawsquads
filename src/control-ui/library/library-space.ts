// Server-side layout for the LIBRARY view's orbital diagram. Bodies and their orbits are a pure
// function of the manifest plus the already-built memory scopes and wiki pages — no randomness, no
// clock — so the page only draws what it is given, exactly like graph-layout.ts does for FIGHT.
import type { MemoryScope } from "../../memory/types.js";
import { listFirstClassMembers, type SquadFirstClassMember, type SquadManifest } from "../../manifest/squad-manifest.js";
import { resolveMemberScope } from "../../squad/squad-memory.js";
import type { LibraryPage, LibraryScope } from "./library-data.js";

export type SpaceBodyKind = "sun" | "planet" | "ring" | "moon" | "station" | "comet";
export type SpaceBody = {
  id: string;
  kind: SpaceBodyKind;
  label: string;
  ref: { scope?: MemoryScope; member?: string; domain?: string; page?: string; shared?: true };
  size: number;
  orbit: { radius: number; inclination: number; phase: number; speed: number; parent?: string };
  brightness: number;
  count: number;
};
export type SpaceEdge = { from: string; to: string; kind: "source" | "link" | "domain" };
export type LibrarySpace = { bodies: SpaceBody[]; edges: SpaceEdge[] };

const TWO_PI = Math.PI * 2;
const DAY_MS = 24 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * DAY_MS;
const THIRTY_DAYS_MS = 30 * DAY_MS;

function scopeKey(scope: MemoryScope): string {
  return `${scope.domain ?? ""}\x00${scope.member ?? ""}`;
}

function factsCount(scopes: LibraryScope[], scope: MemoryScope): number {
  const key = scopeKey(scope);
  return scopes.find((s) => scopeKey(s.scope) === key)?.facts.length ?? 0;
}

/** Domains in first-seen order across the manifest's specialists, matching graph-layout's own order. */
function domainOrder(manifest: SquadManifest): string[] {
  const order: string[] = [];
  for (const specialist of manifest.specialists) {
    if (specialist.domain && !order.includes(specialist.domain)) order.push(specialist.domain);
  }
  return order;
}

/** A sourceIds/links entry may name a page by its frontmatter id, its full path, or its path
 * without the ".md" extension — resolve all three against the pages that made it into this space. */
function findPage(pages: LibraryPage[], from: LibraryPage, ref: string): LibraryPage | undefined {
  const qualified = from.vaultAgentId ? `${from.vaultAgentId}/${ref}` : ref;
  const bare = qualified.replace(/\.md$/, "");
  return pages.find((p) => p.vaultAgentId === from.vaultAgentId && (p.id === ref || p.path.replace(/\.md$/, "") === bare));
}

function recencyBrightness(page: LibraryPage, newest: number | undefined): number {
  if (!page.updatedAt || newest === undefined) return 0.3;
  const t = Date.parse(page.updatedAt);
  if (Number.isNaN(t)) return 0.3;
  const age = newest - t;
  if (age <= SEVEN_DAYS_MS) return 1.0;
  if (age <= THIRTY_DAYS_MS) return 0.6;
  return 0.3;
}

export type LayoutLibrarySpaceInput = {
  manifest: SquadManifest;
  scopes: LibraryScope[];
  pages: LibraryPage[];
  sharedFiles: number;
};

export function layoutLibrarySpace(input: LayoutLibrarySpaceInput): LibrarySpace {
  const { manifest, scopes, pages, sharedFiles } = input;
  const bodies: SpaceBody[] = [];
  const edges: SpaceEdge[] = [];
  const edgeKeys = new Set<string>();
  const addEdge = (from: string, to: string, kind: SpaceEdge["kind"]) => {
    const key = `${from}\x00${to}\x00${kind}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push({ from, to, kind });
  };

  const squadFacts = factsCount(scopes, {});
  bodies.push({
    id: "sun",
    kind: "sun",
    label: manifest.name ?? manifest.id,
    ref: { scope: {} },
    size: 1 + squadFacts,
    count: squadFacts,
    orbit: { radius: 0, inclination: 0, phase: 0, speed: 0 },
    brightness: 1,
  });

  const domains = domainOrder(manifest);
  const domainInclination = new Map(domains.map((d, i) => [d, (i + 1) * 0.35]));

  const members = listFirstClassMembers(manifest);
  const coordinator = members.find((m) => m.tier === "coordinator")!;
  const specialists = members.filter((m) => m.tier === "specialist");

  // Every page's owning planet is the first standing-member agent id it names; a page with none is
  // a comet instead. A moon can only orbit one planet, so "pages behind this planet" and "this
  // planet's moons" are the same set.
  const standingIds = new Set(members.map((m) => m.id));
  const moonsByMember = new Map<string, LibraryPage[]>();
  const comets: LibraryPage[] = [];
  for (const page of pages) {
    const owner = page.agentIds.find((id) => standingIds.has(id));
    if (owner) {
      if (!moonsByMember.has(owner)) moonsByMember.set(owner, []);
      moonsByMember.get(owner)!.push(page);
    } else {
      comets.push(page);
    }
  }

  const addPlanet = (member: SquadFirstClassMember, radius: number, i: number, n: number, inclination: number) => {
    const resolved = resolveMemberScope(manifest, member.id);
    const scope = resolved.ok ? resolved.scope : {};
    const memberFacts = factsCount(scopes, scope);
    const pageCount = (moonsByMember.get(member.id) ?? []).length;
    bodies.push({
      id: `member:${member.id}`,
      kind: "planet",
      label: member.id,
      ref: { member: member.id, scope },
      size: 1 + memberFacts + pageCount,
      count: memberFacts + pageCount,
      orbit: { radius, inclination, phase: TWO_PI * (i / n), speed: 0.12 / radius },
      brightness: 1,
    });
  };

  addPlanet(coordinator, 1.0, 0, 1, 0);
  specialists.forEach((specialist, i) => {
    const inclination = specialist.domain ? domainInclination.get(specialist.domain)! : 0;
    addPlanet(specialist, 2.0, i, specialists.length, inclination);
  });

  for (const domain of domains) {
    const domainFacts = factsCount(scopes, { domain });
    bodies.push({
      id: `domain:${domain}`,
      kind: "ring",
      label: domain,
      ref: { domain, scope: { domain } },
      size: 1 + domainFacts,
      count: domainFacts,
      orbit: { radius: 2.0, inclination: domainInclination.get(domain)!, phase: 0, speed: 0 },
      brightness: 0.6,
    });
  }

  const updatedTimes = pages
    .map((p) => (p.updatedAt ? Date.parse(p.updatedAt) : NaN))
    .filter((t) => !Number.isNaN(t));
  const newest = updatedTimes.length ? Math.max(...updatedTimes) : undefined;

  for (const [memberId, memberMoons] of moonsByMember) {
    memberMoons.forEach((page, j) => {
      bodies.push({
        id: `page:${page.path}`,
        kind: "moon",
        label: page.title,
        ref: { page: page.path, member: memberId },
        size: 1,
        count: 1,
        orbit: { radius: 0.35, inclination: 0.5, phase: TWO_PI * (j / memberMoons.length), speed: 0.6, parent: `member:${memberId}` },
        brightness: recencyBrightness(page, newest),
      });
    });
  }

  comets.forEach((page, k) => {
    bodies.push({
      id: `page:${page.path}`,
      kind: "comet",
      label: page.title,
      ref: { page: page.path },
      size: 1 + page.sourceIds.length,
      count: page.sourceIds.length,
      orbit: { radius: 3.0, inclination: 0.9, phase: TWO_PI * (k / comets.length), speed: 0.05 },
      brightness: 0.8,
    });
  });

  bodies.push({
    id: "shared",
    kind: "station",
    label: "shared dir",
    ref: { shared: true },
    size: 1 + sharedFiles,
    count: sharedFiles,
    orbit: { radius: 1.5, inclination: -0.4, phase: Math.PI, speed: 0.08 },
    brightness: 0.9,
  });

  for (const specialist of specialists) {
    if (specialist.domain) addEdge(`member:${specialist.id}`, `domain:${specialist.domain}`, "domain");
  }

  const bodyIds = new Set(bodies.map((b) => b.id));
  for (const page of pages) {
    const fromId = `page:${page.path}`;
    for (const src of page.sourceIds) {
      const target = findPage(pages, page, src);
      if (!target) continue;
      const toId = `page:${target.path}`;
      if (!bodyIds.has(toId)) continue;
      addEdge(fromId, toId, "source");
    }
    for (const link of page.links) {
      const target = findPage(pages, page, link);
      if (!target) continue;
      const toId = `page:${target.path}`;
      if (!bodyIds.has(toId)) continue;
      addEdge(fromId, toId, "link");
    }
  }

  return { bodies, edges };
}
