// Server-side layout for "How the squad is wired". Positions are a pure function of the manifest: the
// coordinator on top, specialists in domain order, scoped profiles under their owner and a shared pool
// last. Rows wrap inside a fixed width, and the page only draws what it is given.
import { listSharedMembers, type SquadManifest } from "../../manifest/squad-manifest.js";

export type GraphNode = { id: string; kind: "coordinator" | "specialist" | "shared" | "ephemeral"; x: number; y: number; w: number; h: number };
/** Shared profiles have no single caller. A scoped spawn always names its owner. */
export type GraphEdge = { kind: "assign" | "delegate" | "spawn" | "shared"; from?: string; to: string[]; d: string };
/** One run of same-domain specialists inside a row; its label sits in the band above the cards. */
export type GraphDomain = { id: string; x: number; y: number; w: number; h: number };
export type GraphCaption = { x: number; y: number; text: string; anchor: "start" | "middle" | "end" };
export type SquadGraph = { width: number; height: number; nodes: GraphNode[]; edges: GraphEdge[]; domains: GraphDomain[]; captions: GraphCaption[] };

type Sizes = { maxWidth: number; side: number; coordW: number; nodeW: number; ephW: number; gap: number };
const WIDE: Sizes = { maxWidth: 1000, side: 36, coordW: 250, nodeW: 220, ephW: 172, gap: 16 };
const TABLET: Sizes = { maxWidth: 640, side: 24, coordW: 288, nodeW: 288, ephW: 288, gap: 16 };
const COMPACT: Sizes = { maxWidth: 380, side: 20, coordW: 220, nodeW: 164, ephW: 164, gap: 12 };
const NODE_H = 84, EPH_H = 66, TOP = 12, TRUNK = 40, DROP = 18, LABEL_BAND = 22, ROW_GAP = 14, POOL_GAP = 12, TIER_GAP = 34, BRACKET = 10, BOTTOM = 12, CORNER = 8;

type Point = [number, number];
type Member = { id: string; domain?: string; isShared?: true };

/** An orthogonal polyline as an SVG path with rounded corners. */
function route(points: Point[]): string {
  const pts = points.filter((p, i) => i === 0 || p[0] !== points[i - 1]![0] || p[1] !== points[i - 1]![1]);
  let d = `M${pts[0]![0]} ${pts[0]![1]}`;
  for (let i = 1; i < pts.length; i += 1) {
    const [x, y] = pts[i]!;
    const prev = pts[i - 1]!;
    const next = pts[i + 1];
    if (!next) {
      d += ` L${x} ${y}`;
      break;
    }
    const r = Math.min(CORNER, (Math.abs(x - prev[0]) + Math.abs(y - prev[1])) / 2, (Math.abs(next[0] - x) + Math.abs(next[1] - y)) / 2);
    d += ` L${x - Math.sign(x - prev[0]) * r} ${y - Math.sign(y - prev[1]) * r} Q${x} ${y} ${x + Math.sign(next[0] - x) * r} ${y + Math.sign(next[1] - y) * r}`;
  }
  return d;
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += size) rows.push(items.slice(i, i + size));
  return rows;
}

/** Both smaller layouts keep pairs together. The middle size uses the extra room for labels. */
export function layoutSquadGraph(manifest: SquadManifest, opts: { compact?: boolean; tablet?: boolean } = {}): SquadGraph {
  const s = opts.compact ? COMPACT : opts.tablet ? TABLET : WIDE;
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const domains: GraphDomain[] = [];
  const captions: GraphCaption[] = [];

  // Specialists in domain order (domains as first seen), undomained ones last.
  const byDomain = new Map<string, Member[]>();
  const loose: Member[] = [];
  for (const specialist of manifest.specialists) {
    if (!specialist.domain) loose.push({ id: specialist.id });
    else byDomain.set(specialist.domain, [...(byDomain.get(specialist.domain) ?? []), { id: specialist.id, domain: specialist.domain }]);
  }
  for (const shared of listSharedMembers(manifest)) {
    const entry: Member = { id: shared.id, ...(shared.domain ? { domain: shared.domain } : {}), isShared: true };
    if (!shared.domain) loose.push(entry);
    else byDomain.set(shared.domain, [...(byDomain.get(shared.domain) ?? []), entry]);
  }
  const standing = [...[...byDomain.values()].flat(), ...loose];
  const columns = (w: number) => Math.max(1, Math.floor((s.maxWidth - 2 * s.side + s.gap) / (w + s.gap)));
  const span = (count: number, w: number) => count * w + (count - 1) * s.gap;
  const standingRows = chunk(standing, columns(s.nodeW));
  const coordId = manifest.coordinator.id;
  const profiles = new Map<string | undefined, Member[]>();
  for (const profile of manifest.ephemerals) {
    const group = profiles.get(profile.owner) ?? [];
    group.push(profile);
    profiles.set(profile.owner, group);
  }
  const pools = [coordId, undefined].flatMap((owner) => {
    const group = profiles.get(owner);
    return group ? [{ owner, rows: chunk(group, columns(s.ephW)) }] : [];
  });
  const blockW = (rows: Member[][], w: number) => (rows.length ? span(Math.max(...rows.map((row) => row.length)), w) : 0);

  const width = 2 * Math.ceil((Math.max(s.coordW, blockW(standingRows, s.nodeW), ...pools.map((pool) => blockW(pool.rows, s.ephW))) + 2 * s.side) / 2);
  const cx = width / 2;
  const coordBottom = TOP + NODE_H;
  const coordRight = cx + s.coordW / 2;
  const railR = width - Math.round(s.side / 2);
  nodes.push({ id: coordId, kind: "coordinator", x: cx - s.coordW / 2, y: TOP, w: s.coordW, h: NODE_H });

  /** A bracket groups siblings. Each profile connects to the caller, never to a preceding profile. */
  const placeProfiles = (rows: Member[][], owner: string | undefined, x0: number, w: number, shelfY: number, lead: string): number => {
    const x1 = x0 + blockW(rows, w);
    for (const [r, row] of rows.entries()) {
      for (const [i, member] of row.entries()) {
        nodes.push({ id: member.id, kind: "ephemeral", x: x0 + i * (w + s.gap), y: shelfY + DROP + r * (EPH_H + POOL_GAP), w, h: EPH_H });
      }
    }
    const bracket = route([[x0, shelfY + BRACKET], [x0, shelfY], [x1, shelfY], [x1, shelfY + BRACKET]]);
    edges.push({ kind: "spawn", ...(owner ? { from: owner } : {}), to: rows.flat().map((e) => e.id), d: lead + " " + bracket });
    return shelfY + DROP + rows.length * EPH_H + (rows.length - 1) * POOL_GAP;
  };

  /** Standing specialists: each card gets its own route from the coordinator, down the trunk and, for a
   * row after the first, by a rail on the left. */
  const placeStanding = (firstBus: number): number => {
    const band = standing.some((member) => member.domain) ? LABEL_BAND : 0;
    const x0 = Math.round(cx - blockW(standingRows, s.nodeW) / 2);
    const railL = x0 - Math.round(s.side / 2);
    const routes: string[] = [];
    const sharedRoutes: string[] = [];
    const ownedIds: string[] = [];
    const sharedIds: string[] = [];
    const positions = new Map(standingRows.flatMap((row, r) => row.map((m, i) => [m.id, { r, i, x: x0 + i * (s.nodeW + s.gap) + s.nodeW / 2 }] as const)));
    const delegates = manifest.specialists.flatMap((m) => (m.delegates ?? []).map((id) => {
      const a = positions.get(m.id)!;
      const b = positions.get(id)!;
      return { from: m.id, to: id, a, b, adjacent: a.r === b.r && Math.abs(a.i - b.i) === 1 };
    }));
    const rowBottoms: number[] = [];
    let busY = firstBus;
    let bottom = firstBus;
    for (const [r, row] of standingRows.entries()) {
      const cardY = busY + DROP + band;
      for (const [i, member] of row.entries()) {
        const x = x0 + i * (s.nodeW + s.gap);
        const c = x + s.nodeW / 2;
        nodes.push({ id: member.id, kind: member.isShared ? "shared" : "specialist", x, y: cardY, w: s.nodeW, h: NODE_H });
        const d = r === 0
          ? route([[cx, coordBottom], [cx, firstBus], [c, firstBus], [c, cardY]])
          : route([[cx, coordBottom], [cx, firstBus], [railL, firstBus], [railL, busY], [c, busY], [c, cardY]]);
        if (member.isShared) {
          sharedRoutes.push(d);
          sharedIds.push(member.id);
        } else {
          routes.push(d);
          ownedIds.push(member.id);
        }
        const run = domains[domains.length - 1];
        if (member.domain && i > 0 && row[i - 1]!.domain === member.domain && run) run.w = x + s.nodeW - run.x;
        else if (member.domain) domains.push({ id: member.domain, x, y: cardY - band, w: s.nodeW, h: band + NODE_H });
      }
      const base = cardY + NODE_H;
      rowBottoms.push(base);
      // Keep the band below the cards clear for delegation arrows before placing owned profiles.
      const links = delegates.filter(({ a, b }) => a.r === r || b.r === r);
      const adjacent = links.some((link) => link.adjacent);
      const distant = links.some((link) => !link.adjacent);
      bottom = base + (distant ? 54 : adjacent ? 40 : 0);
      const shelfY = base + (distant ? 86 : 48);
      for (const member of row) {
        const group = profiles.get(member.id);
        if (!group) continue;
        const c = positions.get(member.id)!.x;
        captions.push({ x: c - 8, y: shelfY - 12, text: "Spawns", anchor: "end" });
        const lead = route([[c, base], [c, shelfY]]);
        bottom = Math.max(bottom, placeProfiles(chunk(group, 1), member.id, c - s.nodeW / 2, s.nodeW, shelfY, lead));
      }
      busY = bottom + ROW_GAP;
    }
    if (sharedIds.length) {
      edges.unshift({ kind: "shared", from: coordId, to: sharedIds, d: sharedRoutes.join(" ") });
    }
    if (ownedIds.length) {
      edges.unshift({ kind: "assign", from: coordId, to: ownedIds, d: routes.join(" ") });
    }
    // Local pairs share a short, labelled U below their cards. Wrapped links run around the
    // outside of the grid so they cannot cut through a specialist or its profiles.
    for (const { from, to, a, b, adjacent } of delegates) {
      const turn = a.r === b.r ? Math.sign(b.x - a.x) : 1;
      const offset = Math.round(s.nodeW / 4);
      const x = a.x + turn * offset;
      const tx = b.x + (a.r === b.r ? -turn : 1) * offset;
      const y = rowBottoms[a.r]!;
      const ty = rowBottoms[b.r]!;
      const drop = adjacent ? 20 : 52;
      const points: Point[] = [[x, y], [x, y + drop]];
      if (a.r !== b.r) points.push([width - 4, y + drop], [width - 4, ty + drop]);
      points.push([tx, ty + drop], [tx, ty + 2]);
      const arrow = `M${tx - 4} ${ty + 8} L${tx} ${ty + 2} L${tx + 4} ${ty + 8}`;
      edges.push({ kind: "delegate", from, to: [to], d: route(points) + " " + arrow });
      if (adjacent) captions.push({ x: (x + tx) / 2, y: y + 36, text: "Delegates", anchor: "middle" });
    }
    return bottom;
  };

  let bottom = coordBottom;
  if (standingRows.length) {
    captions.push({ x: cx + 10, y: coordBottom + 24, text: "Assigns cards", anchor: "start" });
    bottom = placeStanding(coordBottom + TRUNK);
  }
  for (const { owner, rows } of pools) {
    const x0 = cx - blockW(rows, s.ephW) / 2;
    const text = owner ? "Coordinator only" : "Spawns on demand";
    const trunk = bottom === coordBottom;
    const shelfY = bottom + (trunk ? TRUNK : TIER_GAP);
    captions.push(trunk ? { x: cx + 10, y: coordBottom + 24, text, anchor: "start" } : { x: railR - 10, y: shelfY - 8, text, anchor: "end" });
    const lead = trunk
      ? route([[cx, coordBottom], [cx, shelfY]])
      : route([[coordRight, TOP + NODE_H / 2], [railR, TOP + NODE_H / 2], [railR, shelfY], [width - x0, shelfY]]);
    bottom = placeProfiles(rows, owner, x0, s.ephW, shelfY, lead);
  }
  return normalizeGraphBounds({ width, height: bottom + BOTTOM, nodes, edges, domains, captions });
}

const TRAY_PAD = 6;
const PATH_X_PAD = 8;

function shiftPathX(d: string, dx: number): string {
  return d.replace(/([MLQ])(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)(?:\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?))?/g, (_, cmd: string, x1: string, y1: string, x2?: string, y2?: string) => {
    const sx1 = Number(x1) + dx;
    if (x2 !== undefined && y2 !== undefined) return `${cmd}${sx1} ${y1} ${Number(x2) + dx} ${y2}`;
    return `${cmd}${sx1} ${y1}`;
  });
}

/** Guarantees every node, domain tray, and edge stays inside [0, width] x [0, height] so wide rows never clip at the left edge. */
function normalizeGraphBounds(graph: SquadGraph): SquadGraph {
  let minX = 0;
  let maxX = graph.width;
  let maxY = graph.height;
  for (const node of graph.nodes) {
    minX = Math.min(minX, node.x - PATH_X_PAD);
    maxX = Math.max(maxX, node.x + node.w + PATH_X_PAD);
    maxY = Math.max(maxY, node.y + node.h + BOTTOM);
  }
  for (const domain of graph.domains) {
    minX = Math.min(minX, domain.x - TRAY_PAD);
    maxX = Math.max(maxX, domain.x + domain.w + TRAY_PAD);
    maxY = Math.max(maxY, domain.y + domain.h + TRAY_PAD);
  }
  if (minX >= 0 && maxX <= graph.width && maxY <= graph.height) return graph;
  const dx = minX < 0 ? Math.ceil(-minX) : 0;
  return {
    width: Math.max(graph.width + dx, Math.ceil(maxX + dx)),
    height: Math.max(graph.height, Math.ceil(maxY)),
    nodes: dx ? graph.nodes.map((n) => ({ ...n, x: n.x + dx })) : graph.nodes,
    domains: dx ? graph.domains.map((d) => ({ ...d, x: d.x + dx })) : graph.domains,
    captions: dx ? graph.captions.map((c) => ({ ...c, x: c.x + dx })) : graph.captions,
    edges: dx ? graph.edges.map((e) => ({ ...e, d: shiftPathX(e.d, dx) })) : graph.edges,
  };
}

// Node-row text fitting. Badge rows ("MEM DELIVERY/VALE · 0 · GATEWAY KO") and the node-name label
// are built in the tab's graphMarkup() from live gateway/Workboard/memory data the snapshot never
// carries, so only the fitting primitives are shared; the tab runs these same two functions.
export { fitRow, maxRowChars } from "../../tab-rules/graph-layout.js";
