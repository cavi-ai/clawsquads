import { describe, expect, it } from "vitest";

import { layoutLibrarySpace } from "../../../src/control-ui/library/library-space.js";
import type { LibraryPage } from "../../../src/control-ui/library/library-data.js";
import { instantiatePreset, loadPreset } from "../../../src/templates/presets.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";

const INSTALL = { squadId: "squad-x", sharedDir: "/s/shared", privateRoot: "/s/private" };

async function marketingGrowth(): Promise<SquadManifest> {
  const r = parseSquadManifest(instantiatePreset(await loadPreset("marketing-growth"), INSTALL));
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r.manifest;
}

function squad(specialists: Array<{ id: string; domain?: string }>): SquadManifest {
  const r = parseSquadManifest({
    schemaVersion: 1, id: "s", sharedDir: "/s/shared", privateRoot: "/s/private",
    coordinator: { id: "atlas" }, specialists,
  });
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r.manifest;
}

function page(over: Partial<LibraryPage> & { id: string; path: string; title: string }): LibraryPage {
  return { kind: "source", agentIds: [], sourceIds: [], links: [], ...over };
}

const bodyById = (bodies: ReturnType<typeof layoutLibrarySpace>["bodies"]) => Object.fromEntries(bodies.map((b) => [b.id, b]));

describe("layoutLibrarySpace: no facts, no pages (marketing-growth preset)", () => {
  it("places the sun, one planet per member, one ring per domain, and the station", async () => {
    const manifest = await marketingGrowth();
    const space = layoutLibrarySpace({ manifest, scopes: [], pages: [], sharedFiles: 0 });
    const byId = bodyById(space.bodies);

    expect(Object.keys(byId).sort()).toEqual(
      ["domain:strategy", "domain:analytics", "domain:copy", "member:squad-x-strategist", "member:squad-x-lead", "member:squad-x-analyst", "member:squad-x-copywriter", "shared", "sun"].sort(),
    );

    expect(byId.sun).toMatchObject({ kind: "sun", size: 1, count: 0, orbit: { radius: 0, inclination: 0, phase: 0, speed: 0 } });

    expect(byId["member:squad-x-lead"]).toMatchObject({ kind: "planet", size: 1, count: 0, orbit: { radius: 1.0, inclination: 0, phase: 0, speed: 0.12 } });
    expect(byId["member:squad-x-strategist"]).toMatchObject({ kind: "planet", orbit: { radius: 2.0, inclination: 0.35, phase: 0, speed: 0.06 } });
    expect(byId["member:squad-x-copywriter"]).toMatchObject({ kind: "planet", orbit: { radius: 2.0, inclination: 0.7, phase: (2 * Math.PI) / 3, speed: 0.06 } });
    expect(byId["member:squad-x-analyst"]).toMatchObject({ kind: "planet", orbit: { radius: 2.0, inclination: 3 * 0.35, phase: (4 * Math.PI) / 3, speed: 0.06 } });

    expect(byId["domain:strategy"]).toMatchObject({ kind: "ring", size: 1, orbit: { radius: 2.0, inclination: 0.35, phase: 0, speed: 0 } });
    expect(byId["domain:copy"]).toMatchObject({ kind: "ring", size: 1, orbit: { radius: 2.0, inclination: 0.7, phase: 0, speed: 0 } });
    expect(byId["domain:analytics"]).toMatchObject({ kind: "ring", size: 1, orbit: { radius: 2.0, inclination: 3 * 0.35, phase: 0, speed: 0 } });

    expect(byId.shared).toMatchObject({ kind: "station", size: 1, orbit: { radius: 1.5, inclination: -0.4, phase: Math.PI, speed: 0.08 } });

    expect(space.edges).toEqual(
      expect.arrayContaining([
        { from: "member:squad-x-strategist", to: "domain:strategy", kind: "domain" },
        { from: "member:squad-x-copywriter", to: "domain:copy", kind: "domain" },
        { from: "member:squad-x-analyst", to: "domain:analytics", kind: "domain" },
      ]),
    );
    expect(space.edges).toHaveLength(3);
  });

  it("is deterministic", async () => {
    const manifest = await marketingGrowth();
    const input = { manifest, scopes: [], pages: [], sharedFiles: 0 };
    expect(layoutLibrarySpace(input)).toEqual(layoutLibrarySpace(input));
  });
});

describe("layoutLibrarySpace: pages", () => {
  it("lays out moons on their owning planet, a comet with a source edge, and drops an edge to a missing target", () => {
    const manifest = squad([{ id: "vale", domain: "delivery" }]);
    const newest = "2026-09-10T00:00:00.000Z";
    const moon1 = page({ id: "moon1", path: "sources/moon1.md", title: "Moon One", agentIds: ["atlas"], updatedAt: newest });
    const moon2 = page({ id: "moon2", path: "sources/moon2.md", title: "Moon Two", agentIds: ["atlas"], updatedAt: "2026-08-20T00:00:00.000Z", links: ["ghost"] });
    const comet = page({ id: "sum1", path: "synthesis/sum.md", title: "Summary", kind: "synthesis", agentIds: [], sourceIds: ["moon1"] });
    const pages = [moon1, moon2, comet];

    const space = layoutLibrarySpace({ manifest, scopes: [], pages, sharedFiles: 0 });
    const byId = bodyById(space.bodies);

    expect(byId["page:sources/moon1.md"]).toMatchObject({
      kind: "moon", size: 1, count: 1, brightness: 1.0,
      orbit: { parent: "member:atlas", radius: 0.35, inclination: 0.5, phase: 0, speed: 0.6 },
    });
    expect(byId["page:sources/moon2.md"]).toMatchObject({
      kind: "moon", size: 1, count: 1, brightness: 0.6,
      orbit: { parent: "member:atlas", radius: 0.35, inclination: 0.5, phase: Math.PI, speed: 0.6 },
    });
    expect(byId["page:synthesis/sum.md"]).toMatchObject({
      kind: "comet", size: 2, count: 1, brightness: 0.8,
      orbit: { radius: 3.0, inclination: 0.9, phase: 0, speed: 0.05 },
    });

    expect(byId["member:atlas"]).toMatchObject({ size: 1 + 0 + 2, count: 0 + 2 });
    expect(byId["member:vale"]).toMatchObject({ size: 1, count: 0 });

    expect(space.edges).toContainEqual({ from: "page:synthesis/sum.md", to: "page:sources/moon1.md", kind: "source" });
    expect(space.edges.filter((e) => e.from === "page:sources/moon2.md")).toHaveLength(0);
  });
});
