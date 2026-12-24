import { readJsonState } from "../../../fs-probe.js";
import { atomicWrite } from "../../../memory/fact-file.js";
import { buildJourney, type JourneyCard } from "../../../tab-rules/journey.js";

/** A boss the squad beat. It stays on the shelf after its card leaves the board. */
export type Trophy = { id: string; title: string; at: number; agentId?: string };
export type CampState = { seenAt?: number; trophies: Trophy[] };

/** What the camp remembers per squad between page loads: when the operator last had it in view and
 * the trophies it holds. The frame has no storage of its own, so this is a file in the plugin's state dir. */
export type CampStore = {
  read: (squadId: string) => Promise<CampState>;
  /** Records that the squad's tab was in view at at; saved at most once a minute. */
  seen: (squadId: string, at: number) => Promise<void>;
  /** Adds the trophies not on the shelf yet and returns the shelf, oldest first. */
  award: (squadId: string, won: Trophy[]) => Promise<Trophy[]>;
  /** The shelf with the trophies just won added, oldest first; saves nothing. */
  shelf: (squadId: string, won: Trophy[]) => Promise<Trophy[]>;
};

const SEEN_SAVE_GAP_MS = 60_000;

/** The beaten bosses among these cards: a done card that other cards depend on. */
export function trophiesWon(cards: JourneyCard[]): Trophy[] {
  const out: Trophy[] = [];
  for (const world of buildJourney({ cards, members: [] }).worlds) {
    for (const node of world.nodes) {
      if (node.kind !== "boss" || node.state !== "cleared") continue;
      out.push({ id: node.id, title: node.title, at: node.updatedAt, ...(node.agentId ? { agentId: node.agentId } : {}) });
    }
  }
  return out;
}

function byWon(a: Trophy, b: Trophy): number {
  return a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function parseTrophy(value: unknown): Trophy | null {
  if (!value || typeof value !== "object") return null;
  const t = value as Record<string, unknown>;
  if (typeof t.id !== "string" || t.id === "" || typeof t.title !== "string" || typeof t.at !== "number") return null;
  return { id: t.id, title: t.title, at: t.at, ...(typeof t.agentId === "string" && t.agentId !== "" ? { agentId: t.agentId } : {}) };
}

/** The camps in a saved file; nothing when the content is not a camp file. */
function parseCamp(saved: unknown): Map<string, CampState> | undefined {
  const squads = saved && typeof saved === "object" ? (saved as { squads?: unknown }).squads : undefined;
  if (!squads || typeof squads !== "object" || Array.isArray(squads)) return undefined;
  const out = new Map<string, CampState>();
  for (const [id, value] of Object.entries(squads as Record<string, unknown>)) {
    if (!value || typeof value !== "object") continue;
    const raw = value as { seenAt?: unknown; trophies?: unknown };
    const trophies = (Array.isArray(raw.trophies) ? raw.trophies : []).map(parseTrophy).filter((t): t is Trophy => t !== null);
    out.set(id, { ...(typeof raw.seenAt === "number" ? { seenAt: raw.seenAt } : {}), trophies: trophies.sort(byWon) });
  }
  return out;
}

/** `onUnreadable` hears, once, why a camp file that exists was not loaded. That file is never saved over. */
export function createCampStore(filePath: string, onUnreadable?: (reason: string) => void): CampStore {
  let loaded: Map<string, CampState> | undefined;
  let reported = false;
  let saving: Promise<void> = Promise.resolve();
  const load = async (): Promise<Map<string, CampState> | undefined> => {
    if (loaded) return loaded;
    const saved = await readJsonState(filePath);
    if (saved.state === "missing") return (loaded ??= new Map<string, CampState>());
    const camps = saved.state === "ok" ? parseCamp(saved.value) : undefined;
    if (camps) return (loaded ??= camps);
    if (!reported) onUnreadable?.(saved.state === "unreadable" ? saved.reason : `${filePath} is not a camp file`);
    reported = true;
    return undefined;
  };
  const camp = (all: Map<string, CampState>, squadId: string): CampState => {
    let state = all.get(squadId);
    if (!state) {
      state = { trophies: [] };
      all.set(squadId, state);
    }
    return state;
  };
  const save = (all: Map<string, CampState>): Promise<void> => {
    saving = saving.then(async () => {
      try {
        await atomicWrite(filePath, JSON.stringify({ squads: Object.fromEntries(all) }) + "\n");
      } catch {
        // Best effort: what could not be saved is kept in memory until the gateway stops.
      }
    });
    return saving;
  };
  return {
    async read(squadId) {
      const state = (await load())?.get(squadId);
      return state ? { ...(state.seenAt !== undefined ? { seenAt: state.seenAt } : {}), trophies: [...state.trophies] } : { trophies: [] };
    },
    async seen(squadId, at) {
      const all = await load();
      if (!all) return;
      const state = camp(all, squadId);
      if (state.seenAt !== undefined && at - state.seenAt < SEEN_SAVE_GAP_MS) return;
      state.seenAt = at;
      await save(all);
    },
    async award(squadId, won) {
      const all = await load();
      if (!all) return [...won].sort(byWon);
      const state = camp(all, squadId);
      const held = new Set(state.trophies.map((t) => t.id));
      const fresh = won.filter((t) => !held.has(t.id));
      if (fresh.length) {
        state.trophies = [...state.trophies, ...fresh].sort(byWon);
        await save(all);
      }
      return [...state.trophies];
    },
    async shelf(squadId, won) {
      const held = (await load())?.get(squadId)?.trophies ?? [];
      const ids = new Set(held.map((t) => t.id));
      return [...held, ...won.filter((t) => !ids.has(t.id))].sort(byWon);
    },
  };
}
