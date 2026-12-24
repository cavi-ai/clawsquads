// Dashboards for the ClawSquads control-UI tab's CABINET tray: a dashboard is data — one JSON file
// naming a label and a small list of tiles — shipped under <packageRoot>/dashboards and optionally
// overridden per-squad from a user directory, same layout rule as skins.ts. A tile names a
// "source" (one of DATA_SOURCES below) and the server resolves it against the current snapshot and
// live data on every `?live=1` poll; the runtime (panel-app.ts) only renders the resolved tiles.
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

import { WORKBOARD_DONE_STATUSES, type LiveData } from "../data/live-data.js";
import { loadJsonCatalog, type JsonCatalogDeps, type JsonCatalogSkip } from "../../json-catalog.js";
import type { SquadManifest } from "../../manifest/squad-manifest.js";
import { resolvePackageDir } from "../../package-dir.js";
import type { VoiceData } from "../voice/voice-data.js";
import { failureText } from "../../values.js";

const DATA_SOURCE_NAMES = [
  "voices.assignments",
  "squad.memberCount",
  "squad.ephemeralCount",
  "roster.gatewayKnown",
  "cards.byStatus",
  "cards.inFlightByMember",
  "cards.doneByMember",
  "cards.current",
  "usage.tokensByMember",
  "usage.costByMember",
  "usage.lastActivityByMember",
  "memory.factsByScope",
  "ledger.tokensPerRunByMember",
  "ledger.costPerRunByMember",
  "ledger.successRateByMember",
  "ledger.runsByMember",
  "ledger.stampTimeline",
] as const;

export type DataSourceName = (typeof DATA_SOURCE_NAMES)[number];

const tileSchema = z
  .object({
    kind: z.enum(["number", "bars", "table", "spark"]),
    title: z.string().min(1).max(40),
    source: z.enum(DATA_SOURCE_NAMES),
    unit: z.string().min(1).max(12).optional(),
    limit: z.number().int().min(1).max(50).optional(),
  })
  .strict();

export const dashboardSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/, "ids use lower-kebab: a-z, 0-9, dashes, max 32 chars"),
    label: z.string().min(1).max(40),
    tiles: z.array(tileSchema).min(1).max(12),
  })
  .strict();

export type Dashboard = z.infer<typeof dashboardSchema>;
export type DashboardTile = Dashboard["tiles"][number];
export type DashboardSkip = JsonCatalogSkip;

export type TileSeriesPoint = { label: string; value: number };
export type TileData = {
  kind: DashboardTile["kind"];
  title: string;
  unit?: string;
  value?: number | string;
  series?: TileSeriesPoint[];
  rows?: Array<Record<string, string | number>>;
  note?: string;
};

/** The subset of the panel snapshot a resolver needs — satisfied structurally by the real
 * PanelSnapshot (panel-data.ts) and by a minimal test fixture alike. */
export type DashboardSnapshot = {
  voices?: VoiceData;
  members: ReadonlyArray<{ id: string }>;
  ephemerals: ReadonlyArray<{ id: string }>;
  scopes: ReadonlyArray<{ label: string; factCount: number }>;
};

export type ResolvedDashboard = { id: string; label: string; tiles: TileData[] };

type SourceResult = Pick<TileData, "value" | "series" | "rows" | "note">;
type DataSource = (snapshot: DashboardSnapshot, live: LiveData) => SourceResult;

/** "5m", "2h", "3d" — a duration since `live.at`, for a table row's age column. */
function formatAge(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}

/** Pure resolvers: snapshot + live data in, the resolved value/series/rows/note out. A live block
 * that is not `ok` degrades to a note naming the block and the reason, never a thrown error. */
export const DATA_SOURCES: Record<DataSourceName, DataSource> = {
  "voices.assignments": (snapshot) => {
    const voices = snapshot.voices;
    if (!voices?.ok) return { note: voices ? failureText(voices) : "Voice status unavailable" };
    return {
      rows: snapshot.members.map((member) => {
        const row = voices.members[member.id];
        const native = voices.nativeTts?.[member.id];
        return {
          Member: member.id,
          "Voice ID": row?.voiceId ?? "Unset",
          Label: row?.label ?? "—",
          Provider: row?.provider ?? native?.provider ?? "—",
          Model: row?.modelId ?? native?.modelId ?? "—",
          Auto: row?.auto ?? native?.auto ?? "off",
          "Native TTS": native?.configuration ?? "not_checked",
        };
      }),
    };
  },
  "squad.memberCount": (snapshot) => ({ value: snapshot.members.length }),
  "squad.ephemeralCount": (snapshot) => ({ value: snapshot.ephemerals.length }),

  "roster.gatewayKnown": (snapshot, live) => {
    const gateway = live.gateway;
    if (!gateway.ok) return { note: `gateway unavailable: ${gateway.reason}` };
    const total = snapshot.members.length;
    const known = snapshot.members.filter((m) => gateway.data[m.id]?.known).length;
    return { value: `${known}/${total}` };
  },

  "cards.byStatus": (_snapshot, live) => {
    const cards = live.cards;
    if (!cards.ok) return { note: `cards unavailable: ${cards.reason}` };
    const totals: Record<string, number> = {};
    for (const entry of Object.values(cards.data.byMember)) {
      for (const [status, count] of Object.entries(entry.counts)) totals[status] = (totals[status] ?? 0) + count;
    }
    return { series: Object.entries(totals).map(([label, value]) => ({ label, value })) };
  },

  "cards.inFlightByMember": (snapshot, live) => {
    const cards = live.cards;
    if (!cards.ok) return { note: `cards unavailable: ${cards.reason}` };
    const series = snapshot.members.map((m) => {
      const entry = cards.data.byMember[m.id];
      const value = entry
        ? Object.entries(entry.counts).reduce((sum, [status, count]) => sum + ((WORKBOARD_DONE_STATUSES as readonly string[]).includes(status) ? 0 : count), 0)
        : 0;
      return { label: m.id, value };
    });
    return { series };
  },

  "cards.doneByMember": (snapshot, live) => {
    const cards = live.cards;
    if (!cards.ok) return { note: `cards unavailable: ${cards.reason}` };
    const series = snapshot.members.map((m) => {
      const entry = cards.data.byMember[m.id];
      const value = entry ? WORKBOARD_DONE_STATUSES.reduce((sum, status) => sum + (entry.counts[status] ?? 0), 0) : 0;
      return { label: m.id, value };
    });
    return { series };
  },

  "cards.current": (snapshot, live) => {
    const cards = live.cards;
    if (!cards.ok) return { note: `cards unavailable: ${cards.reason}` };
    const rows: Array<Record<string, string | number>> = [];
    for (const m of snapshot.members) {
      const current = cards.data.byMember[m.id]?.current;
      if (current) rows.push({ member: m.id, title: current.title, status: current.status, age: formatAge(live.at - current.updatedAt) });
    }
    return { rows };
  },

  "usage.tokensByMember": (snapshot, live) => {
    const usage = live.usage;
    if (!usage.ok) return { note: `usage unavailable: ${usage.reason}` };
    const series = snapshot.members.map((m) => ({ label: m.id, value: usage.data[m.id]?.tokens30d ?? 0 }));
    return { series };
  },

  "usage.costByMember": (snapshot, live) => {
    const usage = live.usage;
    if (!usage.ok) return { note: `usage unavailable: ${usage.reason}` };
    let anyMissing = false;
    const series = snapshot.members.map((m) => {
      const u = usage.data[m.id];
      if (u && u.cost30d === null) anyMissing = true;
      return { label: m.id, value: u && u.cost30d !== null ? u.cost30d : 0 };
    });
    return anyMissing ? { series, note: "one or more members have missing cost entries" } : { series };
  },

  "usage.lastActivityByMember": (snapshot, live) => {
    const usage = live.usage;
    if (!usage.ok) return { note: `usage unavailable: ${usage.reason}` };
    const rows = snapshot.members.map((m) => {
      const u = usage.data[m.id];
      return { member: m.id, lastActivity: u?.lastActivityAt ? formatAge(live.at - u.lastActivityAt) : "—" };
    });
    return { rows };
  },

  "memory.factsByScope": (snapshot) => ({
    series: snapshot.scopes.map((s) => ({ label: s.label, value: s.factCount })),
  }),

  "ledger.runsByMember": (snapshot, live) => {
    const ledger = live.ledger;
    if (!ledger) return { note: "ledger unavailable" };
    if (!ledger.ok) return { note: `ledger unavailable: ${ledger.reason}` };
    const series = snapshot.members.map((m) => {
      const ms = ledger.data.summary.members.find((x) => x.member === m.id);
      return { label: m.id, value: ms?.runs ?? 0 };
    });
    return { series };
  },

  "ledger.tokensPerRunByMember": (snapshot, live) => {
    const ledger = live.ledger;
    if (!ledger) return { note: "ledger unavailable" };
    if (!ledger.ok) return { note: `ledger unavailable: ${ledger.reason}` };
    const series = snapshot.members.map((m) => {
      const ms = ledger.data.summary.members.find((x) => x.member === m.id);
      return { label: m.id, value: ms ? Math.round(ms.tokensPerRun) : 0 };
    });
    return { series };
  },

  "ledger.costPerRunByMember": (snapshot, live) => {
    const ledger = live.ledger;
    if (!ledger) return { note: "ledger unavailable" };
    if (!ledger.ok) return { note: `ledger unavailable: ${ledger.reason}` };
    let anyMissing = false;
    const series = snapshot.members.map((m) => {
      const ms = ledger.data.summary.members.find((x) => x.member === m.id);
      if (ms && ms.costPerRun === null) anyMissing = true;
      return { label: m.id, value: ms && ms.costPerRun !== null ? ms.costPerRun : 0 };
    });
    return anyMissing ? { series, note: "one or more members have missing cost entries" } : { series };
  },

  "ledger.successRateByMember": (snapshot, live) => {
    const ledger = live.ledger;
    if (!ledger) return { note: "ledger unavailable" };
    if (!ledger.ok) return { note: `ledger unavailable: ${ledger.reason}` };
    const series = snapshot.members.map((m) => {
      const ms = ledger.data.summary.members.find((x) => x.member === m.id);
      const rate = ms && ms.runs > 0 ? (ms.completed / ms.runs) * 100 : 0;
      return { label: m.id, value: Math.round(rate) };
    });
    return { series };
  },

  "ledger.stampTimeline": (_snapshot, live) => {
    const ledger = live.ledger;
    if (!ledger) return { note: "ledger unavailable" };
    if (!ledger.ok) return { note: `ledger unavailable: ${ledger.reason}` };
    const entries: Array<{ at: number; row: Record<string, string | number> }> = [];
    for (const [member, stamps] of Object.entries(ledger.data.stamps)) {
      for (const stamp of stamps) {
        entries.push({
          at: stamp.at,
          row: {
            member,
            runs: stamp.runs,
            successRate: Math.round(stamp.successRate),
            tokensPerRun: Math.round(stamp.tokensPerRun),
            age: formatAge(live.at - stamp.at),
          },
        });
      }
    }
    entries.sort((a, b) => b.at - a.at);
    return { rows: entries.map((e) => e.row) };
  },
};

function applyLimit(result: SourceResult, limit: number | undefined): SourceResult {
  if (!limit) return result;
  if (result.series) return { ...result, series: result.series.slice(0, limit) };
  if (result.rows) return { ...result, rows: result.rows.slice(0, limit) };
  return result;
}

/** Resolves every tile of `dashboard` against `snapshot` and `live`. Never throws: a resolver never
 * does I/O and a degraded live block turns into a tile note instead of an exception. */
export function resolveDashboard(dashboard: Dashboard, snapshot: DashboardSnapshot, live: LiveData): ResolvedDashboard {
  const tiles: TileData[] = dashboard.tiles.map((tile) => {
    const data = applyLimit(DATA_SOURCES[tile.source](snapshot, live), tile.limit);
    return {
      kind: tile.kind,
      title: tile.title,
      ...(tile.unit ? { unit: tile.unit } : {}),
      ...data,
    };
  });
  return { id: dashboard.id, label: dashboard.label, tiles };
}

/** What the tray shows when the manifest's `ui.dashboards` is unset. */
export const DEFAULT_DASHBOARDS: readonly string[] = ["overview"];

/** The dashboards the manifest enables (`ui.dashboards`, else `overview`), in the manifest's order;
 * an id that resolves to no known dashboard is dropped, not an error. Both the `?live=1` resolver
 * and the snapshot's tray list go through here so the tab never shows a tab it cannot fill. */
export function selectEnabledDashboards(manifest: SquadManifest, dashboards: readonly Dashboard[]): Dashboard[] {
  const wanted = manifest.ui?.dashboards ?? DEFAULT_DASHBOARDS;
  return wanted
    .map((id) => dashboards.find((d) => d.id === id))
    .filter((d): d is Dashboard => d !== undefined);
}

/** <packageRoot>/dashboards, the folder of dashboards the plugin ships. */
export function resolveDashboardsShippedDir(startDir?: string): string {
  return resolvePackageDir("dashboards", startDir);
}

/** `ui.dashboardsDir` if the manifest names one, else `<privateRoot>/.clawsquads/dashboards` — may
 * not exist. */
export function resolveDashboardsUserDir(manifest: SquadManifest): string {
  return manifest.ui?.dashboardsDir ?? path.join(manifest.privateRoot, ".clawsquads", "dashboards");
}

export type ListDashboardsDeps = JsonCatalogDeps;

/** Lists every valid dashboard from the shipped dir, then the user dir (which overrides by id).
 * Never throws: a missing directory, invalid JSON, unknown tile source, or another schema failure
 * is recorded in `skipped` instead. */
export async function listDashboards(deps: ListDashboardsDeps): Promise<{ dashboards: Dashboard[]; skipped: DashboardSkip[] }> {
  const { entries, skipped } = await loadJsonCatalog(dashboardSchema, deps);
  return { dashboards: entries, skipped };
}

/** `listDashboards` wired to the real filesystem and this manifest's shipped/user directories. */
export async function listDashboardsForManifest(
  manifest: SquadManifest,
  io: { readDir?: (dir: string) => Promise<string[]>; readFile?: (path: string) => Promise<string> } = {},
): Promise<{ dashboards: Dashboard[]; skipped: DashboardSkip[] }> {
  return listDashboards({
    shippedDir: resolveDashboardsShippedDir(),
    userDir: resolveDashboardsUserDir(manifest),
    readDir: io.readDir ?? ((dir) => fs.readdir(dir)),
    readFile: io.readFile ?? ((file) => fs.readFile(file, "utf8")),
  });
}
