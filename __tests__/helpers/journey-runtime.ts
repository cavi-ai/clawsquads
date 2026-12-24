// The tab's journey rules evaluated beside the server's, and the squad the journey tests share.
import { expect } from "vitest";
import { PANEL_APP_SOURCE } from "../../src/control-ui/panel/panel-app.js";
import { type JourneyCard, buildJourney, diffJourney } from "../../src/tab-rules/journey.js";
import { extractFunction } from "./runtime-source.js";

export const card = (id: string, extra: Partial<JourneyCard> = {}): JourneyCard => ({ id, title: "T-" + id, status: "ready", priority: "normal", createdAt: 0, updatedAt: 0, ...extra });

export const members = [{ id: "atlas" }, { id: "vale" }];

export const node = (j: ReturnType<typeof buildJourney>, id: string) => j.worlds.flatMap((w) => w.nodes).find((n) => n.id === id)!;

/** The runtime's JOURNEY block, evaluated with the few page helpers it calls stubbed at their real shape. */
export function loadRuntime(opts: { cards?: unknown; members?: unknown[]; gateway?: unknown; window?: unknown; document?: Record<string, unknown>; render?: () => void; playSfx?: (kind: string) => boolean; loadAvatars?: (root: unknown) => void } = {}) {
  const start = PANEL_APP_SOURCE.indexOf("// JOURNEY view");
  const end = PANEL_APP_SOURCE.indexOf("// CREATE view");
  expect(start).toBeGreaterThan(-1);
  const guardFns = ["guardBadgeMarkup", "guardChipMarkup"].map((n) => extractFunction(PANEL_APP_SOURCE, n)).join("\n");
  const body = extractFunction(PANEL_APP_SOURCE, "humanizeId") + "\n" + extractFunction(PANEL_APP_SOURCE, "ageWords") + "\n" + extractFunction(PANEL_APP_SOURCE, "squadTitle") + "\n" + guardFns + "\n" + PANEL_APP_SOURCE.slice(start, end);
  const listeners: Record<string, (ev: unknown) => void> = {};
  const document = { addEventListener: (type: string, fn: (ev: unknown) => void) => { listeners[type] = fn; }, querySelectorAll: () => [] as unknown[], ...opts.document };
  const state = {
    live: { cards: opts.cards, gateway: opts.gateway ?? { ok: false, reason: "x" } },
    journeyHeroPos: {} as Record<string, unknown>,
    journeySeenBlocked: {} as Record<string, boolean>,
    journeyScroll: {},
    view: "#journey",
  };
  const snapshot = { members: opts.members ?? [{ id: "atlas", identity: { name: "Atlas", emoji: "A1" } }, { id: "vale" }] };
  const factory = new Function(
    "state", "SNAPSHOT", "document", "buildJourney", "diffJourney", "esc", "faceMarkup", "findMember", "progressMarkup", "window", "render", "playSfx", "loadAvatars",
    body +
      "\nreturn { renderJourney: renderJourney, journeyBanner: journeyBanner, journeyNodeLabel: journeyNodeLabel, journeyArt: journeyArt, journeyGlyph: journeyGlyph, journeyReplayOrder: journeyReplayOrder, journeyHeroTargets: journeyHeroTargets, onJourneyKeydown: onJourneyKeydown," +
      " journeyNodeXs: journeyNodeXs, journeyHeroLeft: journeyHeroLeft, journeyNodeY: journeyNodeY, journeyFlank: journeyFlank, journeyWrapLabel: journeyWrapLabel, journeyWhoRows: journeyWhoRows, journeyFocusNode: journeyFocusNode, onJourneyClick: onJourneyClick," +
      " journeyMoments: journeyMoments, journeyMotionOn: journeyMotionOn, journeyConfetti: journeyConfetti, journeyWalkPoints: journeyWalkPoints, journeyCampWidth: journeyCampWidth, journeyCampSlot: journeyCampSlot, JOURNEY_SIZE: JOURNEY_SIZE," +
      " journeyStance: journeyStance, journeyHeroClass: journeyHeroClass, journeyStandTop: journeyStandTop, journeyRoadY: journeyRoadY, journeyFoeHealth: journeyFoeHealth, journeyLogRows: journeyLogRows, journeyBattleBeat: journeyBattleBeat," +
      " journeyBattleNews: journeyBattleNews, journeyHeroStats: journeyHeroStats, journeyBossInPlay: journeyBossInPlay, journeySegment: journeySegment, journeyHudSet: journeyHudSet," +
      " journeyTheaterScale: journeyTheaterScale, journeyCameraPick: journeyCameraPick, journeyCutNews: journeyCutNews, journeyCutIntro: journeyCutIntro, journeyCutMarkup: journeyCutMarkup, journeyCutTakes: journeyCutTakes," +
      " journeyEdgeSide: journeyEdgeSide, journeyEdgeFights: journeyEdgeFights, journeyEdgeMarks: journeyEdgeMarks, journeyEdgesMarkup: journeyEdgesMarkup, journeyEdgesSync: journeyEdgesSync, journeyImpact: journeyImpact, journeyCutShow: journeyCutShow };",
  );
  const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
  const api = factory(state, snapshot, document, buildJourney, diffJourney, esc, (m: { identity?: { emoji?: string }; id: string }) => m.identity?.emoji ?? m.id.slice(0, 1).toUpperCase(), (id: string) => (snapshot.members as { id: string }[]).find((m) => m.id === id) ?? null, (id: string) => "<progress " + id + ">", opts.window, opts.render ?? (() => {}), opts.playSfx ?? (() => false), opts.loadAvatars ?? (() => {})) as Record<string, (...a: any[]) => any>;
  return { api, state, listeners, document };
}

export const okCards = (list: unknown[]) => ({ ok: true, data: { list } });
