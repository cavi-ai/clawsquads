// Pure model behind the JOURNEY view: Workboard cards become worlds of nodes, members become heroes.
export type JourneyCard = {
  id: string;
  title: string;
  status: string;
  priority?: string;
  labels?: string[];
  agentId?: string;
  parents?: string[];
  createdAt?: number;
  updatedAt?: number;
  /** Held for the operator's approval: a step ahead, never an enemy. */
  awaitingApproval?: boolean;
  /** The workflow run this card is a step of, and the name its world shows. One run is one world. */
  run?: string;
  runName?: string;
};
export type JourneyNodeKind = "level" | "boss" | "enemy";
export type JourneyNodeState = "cleared" | "active" | "blocked" | "ahead";
export type JourneyNode = {
  id: string;
  title: string;
  kind: JourneyNodeKind;
  state: JourneyNodeState;
  status: string;
  priority: string;
  labels: string[];
  agentId: string;
  updatedAt: number;
  worldId: string;
  /** Position along the whole journey, worlds in order. */
  index: number;
  /** 1-based position among nodes of the same kind, and how many of that kind exist. */
  seq: number;
  ofKind: number;
};
export type JourneyWorld = { id: string; name: string; nodes: JourneyNode[] };
export type JourneyHero = { memberId: string; nodeId: string | null; mode: "active" | "blocked" | "cleared" | "camp" };
export type JourneyTotals = {
  levelsCleared: number;
  levelsTotal: number;
  bossesDefeated: number;
  bossesTotal: number;
  enemiesOpen: number;
  cleared: number;
  total: number;
  percent: number;
};
export type Journey = { worlds: JourneyWorld[]; heroes: JourneyHero[]; totals: JourneyTotals };
export type JourneyEvent = {
  type: "level-clear" | "boss-defeated" | "enemy-appeared" | "enemy-defeated";
  cardId: string;
  title: string;
  memberId?: string;
};

type RawWorld = { id: string; name: string; cards: JourneyCard[] };

function journeyCompareCards(a: JourneyCard, b: JourneyCard): number {
  const ac = a.createdAt || 0;
  const bc = b.createdAt || 0;
  if (ac !== bc) return ac - bc;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function journeyNodeState(status: string, held?: boolean): JourneyNodeState {
  if (status === "done") return "cleared";
  if (status === "running" || status === "review") return "active";
  if (status === "blocked" && !held) return "blocked";
  return "ahead";
}

function journeyHasBugLabel(card: JourneyCard): boolean {
  const labels = card.labels || [];
  return labels.includes("bug");
}

/** One run's cards with every step after the steps it needs; ties keep the given order. */
function journeyRunOrder(cards: JourneyCard[]): JourneyCard[] {
  const inRun = new Set(cards.map((card) => card.id));
  const placed = new Set<string>();
  const out: JourneyCard[] = [];
  while (out.length < cards.length) {
    const open = cards.filter((card) => !placed.has(card.id));
    const next = open.find((card) => (card.parents || []).every((id) => !inRun.has(id) || placed.has(id) || id === card.id)) ?? open[0]!;
    placed.add(next.id);
    out.push(next);
  }
  return out;
}

/** The last step of an ordered run that no other step needs. */
function journeyRunBoss(ordered: JourneyCard[]): JourneyCard {
  const needed = new Set<string>();
  for (const card of ordered) for (const id of card.parents || []) if (id !== card.id) needed.add(id);
  for (let i = ordered.length - 1; i >= 0; i--) if (!needed.has(ordered[i]!.id)) return ordered[i]!;
  return ordered[ordered.length - 1]!;
}

/** Cards and members in; worlds of ordered nodes, one hero per member and totals out. Worlds after
 * the open road follow their first card: a boss world its boss, a run world its first step. */
export function buildJourney(input: { cards: JourneyCard[]; members: { id: string }[] }): Journey {
  const cards = input?.cards || [];
  const members = input?.members || [];
  const byId = new Map<string, JourneyCard>();
  for (const card of cards) if (!card.run) byId.set(card.id, card);

  const isBoss = new Set<string>();
  const runBoss = new Set<string>();
  for (const card of cards) {
    if (card.run) continue;
    for (const parentId of card.parents || []) {
      if (byId.has(parentId) && parentId !== card.id) isBoss.add(parentId);
    }
  }

  const bossOf = (card: JourneyCard): JourneyCard | null => {
    let best: JourneyCard | null = null;
    for (const parentId of card.parents || []) {
      const parent = byId.get(parentId);
      if (!parent || parent.id === card.id) continue;
      if (best === null || journeyCompareCards(parent, best) < 0) best = parent;
    }
    return best;
  };

  const kindOf = (card: JourneyCard): JourneyNodeKind => {
    if (isBoss.has(card.id) || runBoss.has(card.id)) return "boss";
    if (!card.awaitingApproval && (card.status === "blocked" || journeyHasBugLabel(card))) return "enemy";
    return "level";
  };

  const sorted = [...cards].sort(journeyCompareCards);
  const children = new Map<string, JourneyCard[]>();
  const openRoad: JourneyCard[] = [];
  const runs = new Map<string, JourneyCard[]>();
  for (const card of sorted) {
    if (card.run) {
      const list = runs.get(card.run) ?? [];
      list.push(card);
      runs.set(card.run, list);
      continue;
    }
    if (isBoss.has(card.id)) continue;
    const boss = bossOf(card);
    if (!boss) openRoad.push(card);
    else {
      const list = children.get(boss.id) ?? [];
      list.push(card);
      children.set(boss.id, list);
    }
  }

  const later: (RawWorld & { anchor: JourneyCard })[] = [];
  for (const card of sorted) {
    if (!isBoss.has(card.id)) continue;
    later.push({ anchor: card, id: "world-" + card.id, name: card.title || card.id, cards: [...(children.get(card.id) ?? []), card] });
  }
  for (const [run, runCards] of runs) {
    const ordered = journeyRunOrder(runCards);
    runBoss.add(journeyRunBoss(ordered).id);
    later.push({ anchor: runCards[0]!, id: "run-" + run, name: ordered.find((card) => card.runName)?.runName ?? run, cards: ordered });
  }
  later.sort((a, b) => journeyCompareCards(a.anchor, b.anchor));
  const rawWorlds: RawWorld[] = [];
  if (openRoad.length) rawWorlds.push({ id: "open-road", name: "Open road", cards: openRoad });
  for (const world of later) rawWorlds.push({ id: world.id, name: world.name, cards: world.cards });

  const kindSeq: Record<JourneyNodeKind, number> = { level: 0, boss: 0, enemy: 0 };
  const kindTotal: Record<JourneyNodeKind, number> = { level: 0, boss: 0, enemy: 0 };
  const worlds: JourneyWorld[] = [];
  const nodeList: JourneyNode[] = [];
  for (const rw of rawWorlds) {
    const nodes: JourneyNode[] = [];
    for (const c of rw.cards) {
      const kind = kindOf(c);
      kindTotal[kind] += 1;
      kindSeq[kind] += 1;
      const node: JourneyNode = {
        id: c.id,
        title: c.title || c.id,
        kind,
        state: journeyNodeState(c.status, c.awaitingApproval),
        status: c.status,
        priority: c.priority || "",
        labels: [...(c.labels || [])],
        agentId: c.agentId || "",
        updatedAt: c.updatedAt || 0,
        worldId: rw.id,
        index: nodeList.length,
        seq: kindSeq[kind],
        ofKind: 0,
      };
      nodes.push(node);
      nodeList.push(node);
    }
    worlds.push({ id: rw.id, name: rw.name, nodes });
  }
  for (const node of nodeList) node.ofKind = kindTotal[node.kind];

  const newer = (a: JourneyNode, b: JourneyNode | null): boolean =>
    b === null || a.updatedAt > b.updatedAt || (a.updatedAt === b.updatedAt && a.id > b.id);

  const heroes: JourneyHero[] = members.map((member) => {
    let active: JourneyNode | null = null;
    let blocked: JourneyNode | null = null;
    let cleared: JourneyNode | null = null;
    for (const nd of nodeList) {
      if (nd.agentId !== member.id) continue;
      if (nd.state === "active" && newer(nd, active)) active = nd;
      if (nd.state === "blocked" && newer(nd, blocked)) blocked = nd;
      if (nd.state === "cleared" && newer(nd, cleared)) cleared = nd;
    }
    if (active) return { memberId: member.id, nodeId: active.id, mode: "active" };
    if (blocked) return { memberId: member.id, nodeId: blocked.id, mode: "blocked" };
    if (cleared) return { memberId: member.id, nodeId: cleared.id, mode: "cleared" };
    return { memberId: member.id, nodeId: null, mode: "camp" };
  });

  const totals: JourneyTotals = {
    levelsCleared: 0,
    levelsTotal: 0,
    bossesDefeated: 0,
    bossesTotal: 0,
    enemiesOpen: 0,
    cleared: 0,
    total: nodeList.length,
    percent: 0,
  };
  for (const t of nodeList) {
    const done = t.state === "cleared";
    if (done) totals.cleared += 1;
    if (t.kind === "level") {
      totals.levelsTotal += 1;
      if (done) totals.levelsCleared += 1;
    }
    if (t.kind === "boss") {
      totals.bossesTotal += 1;
      if (done) totals.bossesDefeated += 1;
    }
    if (t.kind === "enemy" && !done) totals.enemiesOpen += 1;
  }
  totals.percent = totals.total ? Math.round((100 * totals.cleared) / totals.total) : 0;
  return { worlds, heroes, totals };
}

function journeyNodeMap(journey: Journey): Map<string, JourneyNode> {
  const map = new Map<string, JourneyNode>();
  for (const world of journey.worlds || []) {
    for (const node of world.nodes) map.set(node.id, node);
  }
  return map;
}

/** Events for cards whose state changed between two builds; none without a previous build. */
export function diffJourney(prev: Journey | null | undefined, next: Journey): JourneyEvent[] {
  const events: JourneyEvent[] = [];
  if (!prev || !next) return events;
  const before = journeyNodeMap(prev);
  const after = journeyNodeMap(next);
  for (const [id, now] of after) {
    const was = before.get(id);
    let type: JourneyEvent["type"] | null = null;
    if (now.state === "cleared" && was && was.state !== "cleared") {
      type = now.kind === "boss" ? "boss-defeated" : now.kind === "enemy" || was.kind === "enemy" ? "enemy-defeated" : "level-clear";
    } else if (now.kind === "enemy" && now.state !== "cleared" && !(was && was.kind === "enemy" && was.state !== "cleared")) {
      type = "enemy-appeared";
    }
    if (type) {
      events.push({ type, cardId: id, title: now.title, ...(now.agentId ? { memberId: now.agentId } : {}) });
    }
  }
  return events;
}

export const JOURNEY_RULES = {
  functions: [journeyCompareCards, journeyNodeState, journeyHasBugLabel, journeyRunOrder, journeyRunBoss, buildJourney, journeyNodeMap, diffJourney],
};
