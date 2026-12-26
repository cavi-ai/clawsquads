// The tab's journey rules evaluated beside the server's, and the squad the journey tests share.
import { type JourneyCard, buildJourney, diffJourney } from "../../src/tab-rules/journey.js";
import { loadTab } from "./tab-script.js";

export const card = (id: string, extra: Partial<JourneyCard> = {}): JourneyCard => ({ id, title: "T-" + id, status: "ready", priority: "normal", createdAt: 0, updatedAt: 0, ...extra });

export const members = [{ id: "atlas" }, { id: "vale" }];

export const node = (j: ReturnType<typeof buildJourney>, id: string) => j.worlds.flatMap((w) => w.nodes).find((n) => n.id === id)!;

/** The tab script's JOURNEY view, with the few page helpers it calls stubbed at their real shape. */
export function loadRuntime(opts: { cards?: unknown; members?: unknown[]; gateway?: unknown; window?: unknown; document?: Record<string, unknown>; render?: () => void; playSfx?: (kind: string) => boolean; loadAvatars?: (root: unknown) => void } = {}) {
  const document = { addEventListener: () => {}, querySelectorAll: () => [] as unknown[], ...opts.document };
  const state = {
    live: { cards: opts.cards, gateway: opts.gateway ?? { ok: false, reason: "x" } },
    journeyHeroPos: {} as Record<string, unknown>,
    journeySeenBlocked: {} as Record<string, boolean>,
    journeyScroll: {},
    view: "#journey",
  };
  const snapshot = { members: opts.members ?? [{ id: "atlas", identity: { name: "Atlas", emoji: "A1" } }, { id: "vale" }] };
  const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
  const api = loadTab({
    state,
    SNAPSHOT: snapshot,
    document,
    buildJourney,
    diffJourney,
    esc,
    faceMarkup: (m: { identity?: { emoji?: string }; id: string }) => m.identity?.emoji ?? m.id.slice(0, 1).toUpperCase(),
    findMember: (id: string) => (snapshot.members as { id: string }[]).find((m) => m.id === id) ?? null,
    progressMarkup: (id: string) => "<progress " + id + ">",
    window: opts.window,
    render: opts.render ?? (() => {}),
    playSfx: opts.playSfx ?? (() => false),
    loadAvatars: opts.loadAvatars ?? (() => {}),
  });
  const listeners: Record<string, (ev: unknown) => void> = { keydown: api.onJourneyKeydown, focusin: api.onJourneyFocusin, click: api.onJourneyClick };
  return { api, state, listeners, document };
}

export const okCards = (list: unknown[]) => ({ ok: true, data: { list } });
