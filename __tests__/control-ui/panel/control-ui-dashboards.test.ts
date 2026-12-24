import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  DATA_SOURCES,
  dashboardSchema,
  listDashboards,
  resolveDashboard,
  resolveDashboardsShippedDir,
  selectEnabledDashboards,
  type Dashboard,
  type DashboardSnapshot,
} from "../../../src/control-ui/panel/dashboards.js";
import type { LiveData } from "../../../src/control-ui/data/live-data.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";

const roots: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-dashboards-")));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  while (roots.length) {
    const dir = roots.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

const fsReadDir = (dir: string) => fs.readdir(dir);
const fsReadFile = (file: string) => fs.readFile(file, "utf8");

const fixtureSnapshot: DashboardSnapshot = {
  members: [{ id: "atlas" }, { id: "vale" }],
  ephemerals: [{ id: "scout" }],
  scopes: [
    { label: "squad", factCount: 3 },
    { label: "delivery", factCount: 5 },
  ],
};

const NOW = 100_000_000;

function okLiveData(): LiveData {
  return {
    at: NOW,
    gateway: {
      ok: true,
      data: {
        atlas: { known: true, workspaceMatches: true },
        vale: { known: false, workspaceMatches: false },
      },
      ms: 1,
    },
    cards: {
      ok: true,
      data: {
        boardId: "squad-alpha",
        byMember: {
          atlas: {
            counts: { done: 3, in_progress: 1 },
            current: { id: "c1", title: "Ship it", status: "in_progress", priority: "normal", updatedAt: NOW - 17 * 60_000, stranded: false },
            stranded: 0,
            lastEventAt: NOW - 17 * 60_000,
          },
          vale: { counts: { done: 1 }, stranded: 0 },
        },
      },
      ms: 2,
    },
    usage: {
      ok: true,
      data: {
        atlas: { tokens30d: 1200, cost30d: 1.5, missingCostEntries: 0, lastActivityAt: NOW - 5 * 60_000 },
        vale: { tokens30d: 300, cost30d: 0.2, missingCostEntries: 0 },
      },
      ms: 3,
    },
    ledger: {
      ok: true,
      data: {
        runs: 6,
        sampledNow: 0,
        errors: [],
        summary: {
          members: [
            {
              member: "atlas", runs: 4, completed: 3, failed: 1, tokens: 4000, tokensPerRun: 1000,
              cost: 2, costPerRun: 0.5, missingCost: 0, medianDurationMs: 5000, toolCallsPerRun: 2,
              latestStamp: { id: "s1", at: NOW - 60_000, skills: 3 },
            },
            {
              member: "vale", runs: 2, completed: 1, failed: 1, tokens: 800, tokensPerRun: 400,
              cost: null, costPerRun: null, missingCost: 1, medianDurationMs: 3000, toolCallsPerRun: 1,
            },
          ],
          totals: { runs: 6, completed: 4, failed: 2, tokens: 4800, cost: null, missingCost: 1 },
        },
        stamps: {
          atlas: [
            { stampId: "s0", at: NOW - 2 * 86_400_000, skillsDigest: "d0", runs: 2, completed: 2, successRate: 100, tokensPerRun: 1100, costPerRun: 0.55, medianDurationMs: 4500 },
            { stampId: "s1", at: NOW - 60_000, skillsDigest: "d1", runs: 2, completed: 1, successRate: 50, tokensPerRun: 900, costPerRun: 0.45, medianDurationMs: 5500 },
          ],
          vale: [],
        },
      },
      ms: 4,
    },
  };
}

describe("shipped dashboards", () => {
  it("all shipped dashboards validate against the schema", async () => {
    const shippedDir = resolveDashboardsShippedDir();
    const names = (await fs.readdir(shippedDir)).filter((n) => n.endsWith(".json"));
    expect(names.sort()).toEqual(["cost.json", "overview.json", "throughput.json", "voices.json"]);
    for (const name of names) {
      const raw = await fs.readFile(path.join(shippedDir, name), "utf8");
      const result = dashboardSchema.safeParse(JSON.parse(raw));
      expect(result.success).toBe(true);
    }
  });

  it("lists all shipped dashboards through listDashboards", async () => {
    const { dashboards, skipped } = await listDashboards({ shippedDir: resolveDashboardsShippedDir(), readDir: fsReadDir, readFile: fsReadFile });
    expect(skipped).toEqual([]);
    expect(dashboards.map((d) => d.id).sort()).toEqual(["cost", "overview", "throughput", "voices"]);
  });

  it("every tile of every shipped dashboard resolves against a fixture snapshot + live, with no note starting with \"unknown\"", async () => {
    const { dashboards } = await listDashboards({ shippedDir: resolveDashboardsShippedDir(), readDir: fsReadDir, readFile: fsReadFile });
    const live = okLiveData();
    for (const dashboard of dashboards) {
      const resolved = resolveDashboard(dashboard, fixtureSnapshot, live);
      expect(resolved.tiles).toHaveLength(dashboard.tiles.length);
      for (const tile of resolved.tiles) {
        expect(tile.note?.startsWith("unknown")).not.toBe(true);
      }
    }
  });
});

describe("selectEnabledDashboards", () => {
  function manifestWith(ui?: { dashboards?: string[] }): SquadManifest {
    const r = parseSquadManifest({
      schemaVersion: 1, id: "squad-alpha", sharedDir: "/s/shared", privateRoot: "/priv",
      coordinator: { id: "atlas" },
      ...(ui ? { ui } : {}),
    });
    if (!r.ok) throw new Error(r.errors.join("; "));
    return r.manifest;
  }
  const known: Dashboard[] = ["overview", "cost", "throughput"].map((id) => ({
    id, label: id, tiles: [{ kind: "number", title: "n", source: "squad.memberCount" }],
  }));

  it("defaults to overview alone when the manifest names none", () => {
    expect(selectEnabledDashboards(manifestWith(), known).map((d) => d.id)).toEqual(["overview"]);
  });

  it("keeps the manifest's order and drops an id no known dashboard carries", () => {
    const enabled = selectEnabledDashboards(manifestWith({ dashboards: ["cost", "nope", "overview"] }), known);
    expect(enabled.map((d) => d.id)).toEqual(["cost", "overview"]);
  });
});

describe("DATA_SOURCES", () => {
  it("squad.memberCount and squad.ephemeralCount count the snapshot's own lists", () => {
    expect(DATA_SOURCES["squad.memberCount"](fixtureSnapshot, okLiveData())).toEqual({ value: 2 });
    expect(DATA_SOURCES["squad.ephemeralCount"](fixtureSnapshot, okLiveData())).toEqual({ value: 1 });
  });

  it("roster.gatewayKnown reports n of N known", () => {
    expect(DATA_SOURCES["roster.gatewayKnown"](fixtureSnapshot, okLiveData())).toEqual({ value: "1/2" });
  });

  it("roster.gatewayKnown degrades to a note naming the block and reason when the gateway block is not ok", () => {
    const live = okLiveData();
    live.gateway = { ok: false, reason: "agents list timed out", ms: 5 };
    expect(DATA_SOURCES["roster.gatewayKnown"](fixtureSnapshot, live)).toEqual({ note: "gateway unavailable: agents list timed out" });
  });

  it("cards.byStatus totals counts across members", () => {
    const result = DATA_SOURCES["cards.byStatus"](fixtureSnapshot, okLiveData());
    expect(result.series).toEqual(expect.arrayContaining([{ label: "done", value: 4 }, { label: "in_progress", value: 1 }]));
  });

  it("cards.inFlightByMember and cards.doneByMember split by the workboard-done statuses", () => {
    const live = okLiveData();
    expect(DATA_SOURCES["cards.inFlightByMember"](fixtureSnapshot, live).series).toEqual([{ label: "atlas", value: 1 }, { label: "vale", value: 0 }]);
    expect(DATA_SOURCES["cards.doneByMember"](fixtureSnapshot, live).series).toEqual([{ label: "atlas", value: 3 }, { label: "vale", value: 1 }]);
  });

  it("cards.current rows only the members with a current card", () => {
    const result = DATA_SOURCES["cards.current"](fixtureSnapshot, okLiveData());
    expect(result.rows).toEqual([{ member: "atlas", title: "Ship it", status: "in_progress", age: "17m" }]);
  });

  it("a not-ok cards block degrades every cards.* source to a note", () => {
    const live = okLiveData();
    live.cards = { ok: false, reason: "workboard disabled", ms: 1 };
    expect(DATA_SOURCES["cards.byStatus"](fixtureSnapshot, live)).toEqual({ note: "cards unavailable: workboard disabled" });
    expect(DATA_SOURCES["cards.inFlightByMember"](fixtureSnapshot, live)).toEqual({ note: "cards unavailable: workboard disabled" });
    expect(DATA_SOURCES["cards.doneByMember"](fixtureSnapshot, live)).toEqual({ note: "cards unavailable: workboard disabled" });
    expect(DATA_SOURCES["cards.current"](fixtureSnapshot, live)).toEqual({ note: "cards unavailable: workboard disabled" });
  });

  it("usage.tokensByMember and usage.costByMember read per-member usage", () => {
    const live = okLiveData();
    expect(DATA_SOURCES["usage.tokensByMember"](fixtureSnapshot, live).series).toEqual([{ label: "atlas", value: 1200 }, { label: "vale", value: 300 }]);
    expect(DATA_SOURCES["usage.costByMember"](fixtureSnapshot, live)).toEqual({ series: [{ label: "atlas", value: 1.5 }, { label: "vale", value: 0.2 }] });
  });

  it("usage.costByMember notes missing cost entries without failing the whole tile", () => {
    const live = okLiveData();
    live.usage = { ok: true, data: { atlas: { tokens30d: 10, cost30d: null, missingCostEntries: 2 }, vale: { tokens30d: 5, cost30d: 1, missingCostEntries: 0 } }, ms: 1 };
    const result = DATA_SOURCES["usage.costByMember"](fixtureSnapshot, live);
    expect(result.series).toEqual([{ label: "atlas", value: 0 }, { label: "vale", value: 1 }]);
    expect(result.note).toBe("one or more members have missing cost entries");
  });

  it("usage.lastActivityByMember reports an age or a dash", () => {
    const result = DATA_SOURCES["usage.lastActivityByMember"](fixtureSnapshot, okLiveData());
    expect(result.rows).toEqual([{ member: "atlas", lastActivity: "5m" }, { member: "vale", lastActivity: "—" }]);
  });

  it("a not-ok usage block degrades every usage.* source to a note", () => {
    const live = okLiveData();
    live.usage = { ok: false, reason: "sessions.usage timed out", ms: 1 };
    expect(DATA_SOURCES["usage.tokensByMember"](fixtureSnapshot, live)).toEqual({ note: "usage unavailable: sessions.usage timed out" });
    expect(DATA_SOURCES["usage.costByMember"](fixtureSnapshot, live)).toEqual({ note: "usage unavailable: sessions.usage timed out" });
    expect(DATA_SOURCES["usage.lastActivityByMember"](fixtureSnapshot, live)).toEqual({ note: "usage unavailable: sessions.usage timed out" });
  });

  it("memory.factsByScope reads the snapshot's own scope counts, with no live dependency", () => {
    expect(DATA_SOURCES["memory.factsByScope"](fixtureSnapshot, okLiveData())).toEqual({
      series: [{ label: "squad", value: 3 }, { label: "delivery", value: 5 }],
    });
  });

  it("ledger.runsByMember, tokensPerRunByMember and successRateByMember read the summary per member", () => {
    const live = okLiveData();
    expect(DATA_SOURCES["ledger.runsByMember"](fixtureSnapshot, live).series).toEqual([{ label: "atlas", value: 4 }, { label: "vale", value: 2 }]);
    expect(DATA_SOURCES["ledger.tokensPerRunByMember"](fixtureSnapshot, live).series).toEqual([{ label: "atlas", value: 1000 }, { label: "vale", value: 400 }]);
    expect(DATA_SOURCES["ledger.successRateByMember"](fixtureSnapshot, live).series).toEqual([{ label: "atlas", value: 75 }, { label: "vale", value: 50 }]);
  });

  it("ledger.costPerRunByMember notes missing cost entries without failing the whole tile", () => {
    const result = DATA_SOURCES["ledger.costPerRunByMember"](fixtureSnapshot, okLiveData());
    expect(result.series).toEqual([{ label: "atlas", value: 0.5 }, { label: "vale", value: 0 }]);
    expect(result.note).toBe("one or more members have missing cost entries");
  });

  it("ledger.stampTimeline lists every member's stamps newest first", () => {
    const result = DATA_SOURCES["ledger.stampTimeline"](fixtureSnapshot, okLiveData());
    expect(result.rows).toEqual([
      { member: "atlas", runs: 2, successRate: 50, tokensPerRun: 900, age: "1m" },
      { member: "atlas", runs: 2, successRate: 100, tokensPerRun: 1100, age: "2d" },
    ]);
  });

  it("a missing or not-ok ledger block degrades every ledger.* source to a note", () => {
    const live = okLiveData();
    delete live.ledger;
    for (const name of ["ledger.runsByMember", "ledger.tokensPerRunByMember", "ledger.costPerRunByMember", "ledger.successRateByMember", "ledger.stampTimeline"] as const) {
      expect(DATA_SOURCES[name](fixtureSnapshot, live)).toEqual({ note: "ledger unavailable" });
    }
    live.ledger = { ok: false, reason: "ledger sample timed out", ms: 1 };
    expect(DATA_SOURCES["ledger.runsByMember"](fixtureSnapshot, live)).toEqual({ note: "ledger unavailable: ledger sample timed out" });
  });
});

describe("resolveDashboard", () => {
  it("carries the tile's declared kind, title and unit alongside the resolved data", () => {
    const dashboard: Dashboard = {
      id: "mini",
      label: "Mini",
      tiles: [{ kind: "number", title: "Standing", source: "squad.memberCount", unit: "members" }],
    };
    const resolved = resolveDashboard(dashboard, fixtureSnapshot, okLiveData());
    expect(resolved).toEqual({ id: "mini", label: "Mini", tiles: [{ kind: "number", title: "Standing", unit: "members", value: 2 }] });
  });

  it("applies the tile's limit to truncate series and rows", () => {
    const dashboard: Dashboard = {
      id: "mini",
      label: "Mini",
      tiles: [{ kind: "bars", title: "Tokens", source: "usage.tokensByMember", limit: 1 }],
    };
    const resolved = resolveDashboard(dashboard, fixtureSnapshot, okLiveData());
    expect(resolved.tiles[0]?.series).toEqual([{ label: "atlas", value: 1200 }]);
  });

  it("resolves voices.assignments with vendor-agnostic columns and native TTS status", () => {
    const withVoices: DashboardSnapshot = {
      ...fixtureSnapshot,
      voices: {
        ok: true,
        capturedAt: new Date(NOW).toISOString(),
        providers: ["openai", "elevenlabs"],
        members: {
          atlas: { voiceId: "21m00Tcm4TlvDq8ikWAM", label: "Rachel", provider: "elevenlabs", modelId: "eleven_v3", auto: "inbound" },
          vale: null,
        },
        nativeTts: {
          atlas: { configuration: "synced", runtime: "not_checked", overrides: "not_checked", provider: "elevenlabs", voiceId: "21m00Tcm4TlvDq8ikWAM", modelId: "eleven_v3", auto: "inbound", canRestore: true },
          vale: { configuration: "not_configured", runtime: "not_checked", overrides: "not_checked", provider: null, voiceId: null, modelId: null, auto: null, canRestore: false },
        },
        recoveryCommands: { atlas: "openclaw clawsquads voice recover --member atlas", vale: "openclaw clawsquads voice recover --member vale" },
      },
    };
    const result = DATA_SOURCES["voices.assignments"](withVoices, okLiveData());
    expect(result.rows).toEqual([
      { Member: "atlas", "Voice ID": "21m00Tcm4TlvDq8ikWAM", Label: "Rachel", Provider: "elevenlabs", Model: "eleven_v3", Auto: "inbound", "Native TTS": "synced" },
      { Member: "vale", "Voice ID": "Unset", Label: "—", Provider: "—", Model: "—", Auto: "off", "Native TTS": "not_configured" },
    ]);
  });
});

describe("listDashboards", () => {
  it("a user dashboard overrides a shipped one by id", async () => {
    const userDir = await tempDir();
    const override: Dashboard = { id: "overview", label: "Overview (custom)", tiles: [{ kind: "number", title: "Standing", source: "squad.memberCount" }] };
    await fs.writeFile(path.join(userDir, "overview.json"), JSON.stringify(override));
    const { dashboards } = await listDashboards({ shippedDir: resolveDashboardsShippedDir(), userDir, readDir: fsReadDir, readFile: fsReadFile });
    const overview = dashboards.find((d) => d.id === "overview");
    expect(overview?.label).toBe("Overview (custom)");
    expect(dashboards.map((d) => d.id).sort()).toEqual(["cost", "overview", "throughput", "voices"]);
  });

  it("skips invalid JSON with a reason, keeping the rest", async () => {
    const userDir = await tempDir();
    await fs.writeFile(path.join(userDir, "broken.json"), "{ not json");
    const { dashboards, skipped } = await listDashboards({ shippedDir: resolveDashboardsShippedDir(), userDir, readDir: fsReadDir, readFile: fsReadFile });
    expect(dashboards.map((d) => d.id).sort()).toEqual(["cost", "overview", "throughput", "voices"]);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]?.file).toContain("broken.json");
  });

  it("skips a dashboard tile naming an unknown source, with the file named in the skip", async () => {
    const userDir = await tempDir();
    await fs.writeFile(
      path.join(userDir, "weird.json"),
      JSON.stringify({ id: "weird", label: "Weird", tiles: [{ kind: "number", title: "???", source: "not.a.real.source" }] }),
    );
    const { dashboards, skipped } = await listDashboards({ shippedDir: resolveDashboardsShippedDir(), userDir, readDir: fsReadDir, readFile: fsReadFile });
    expect(dashboards.find((d) => d.id === "weird")).toBeUndefined();
    expect(skipped).toHaveLength(1);
    expect(skipped[0]?.file).toContain("weird.json");
    expect(skipped[0]?.reason).toContain("source");
  });

  it("never throws when a directory is missing", async () => {
    const missing = path.join(await tempDir(), "does-not-exist");
    const { dashboards, skipped } = await listDashboards({ shippedDir: resolveDashboardsShippedDir(), userDir: missing, readDir: fsReadDir, readFile: fsReadFile });
    expect(dashboards.map((d) => d.id).sort()).toEqual(["cost", "overview", "throughput", "voices"]);
    expect(skipped).toEqual([]);
  });
});
