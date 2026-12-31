import { describe, expect, it } from "vitest";

import { fitRow, layoutSquadGraph, maxRowChars } from "../../../src/control-ui/graph/graph-layout.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";
import { instantiatePreset } from "../../../src/templates/presets.js";
import { privateStudio } from "../../helpers/private-studio.js";

function squad(specialists: Array<{ id: string; domain?: string }>, ephemerals = 1): SquadManifest {
  const r = parseSquadManifest({
    schemaVersion: 1, id: "s", sharedDir: "/s/shared", privateRoot: "/s/private",
    coordinator: { id: "atlas" }, specialists,
    ephemerals: Array.from({ length: ephemerals }, (_, i) => ({ id: `eph-${i}`, purpose: "p" })),
  });
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r.manifest;
}

function overlaps(a: { x: number; y: number; w: number; h: number }, b: typeof a): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

describe("layoutSquadGraph", () => {
  it.each([
    { compact: false, tablet: false, width: 1000 },
    { compact: false, tablet: true, width: 640 },
    { compact: true, tablet: false, width: 380 },
  ])("aligns the Media Studio profiles and draws delegation pairs at $width px", async ({ compact, tablet, width }) => {
    const preset = await privateStudio();
    const parsed = parseSquadManifest(instantiatePreset(preset, { squadId: "studio", sharedDir: "/s/shared", privateRoot: "/s/private" }));
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const g = layoutSquadGraph(parsed.manifest, { compact, tablet });
    const nodes = Object.fromEntries(g.nodes.map((node) => [node.id, node]));
    expect(g.width).toBe(width);
    expect(g.nodes).toHaveLength(7);
    expect(g.edges).toHaveLength(5);
    expect(g.edges[0]).toMatchObject({
      kind: "assign", from: "studio-producer", to: ["studio-audio", "studio-mixer", "studio-video", "studio-editor"],
    });
    for (const [from, worker, notes] of [["studio-audio", "studio-mixer", "studio-sound-notes"], ["studio-video", "studio-editor", "studio-cut-notes"]] as const) {
      const owner = nodes[from]!;
      const target = nodes[worker]!;
      expect(nodes[notes]).toMatchObject({ kind: "ephemeral", x: owner.x, w: owner.w });
      expect(nodes[notes]!.y).toBeGreaterThan(owner.y + owner.h);
      expect(target.y).toBe(owner.y);
      expect(target.x).toBeGreaterThan(owner.x + owner.w);
      expect(g.edges.find((e) => e.kind === "spawn" && e.from === from)?.to).toEqual([notes]);
      const delegation = g.edges.find((e) => e.kind === "delegate" && e.from === from);
      expect(delegation?.to).toEqual([worker]);
      expect(delegation?.d).toContain(`L${target.x + target.w / 4} ${target.y + target.h + 2}`);
    }
    expect(g.captions.map((cap) => cap.text).sort()).toEqual(["Assigns cards", "Delegates", "Delegates", "Spawns", "Spawns"]);
    for (const node of g.nodes) {
      expect(g.nodes.some((other) => node !== other && overlaps(node, other))).toBe(false);
      expect(g.captions.some((cap) => overlaps(node, { x: cap.x, y: cap.y - 12, w: 1, h: 14 }))).toBe(false);
    }
  });

  it("keeps coordinator and specialist groups separate from shared profiles across wrapped rows", () => {
    const parsed = parseSquadManifest({
      schemaVersion: 1, id: "s", sharedDir: "/s/shared", privateRoot: "/s/private",
      coordinator: { id: "atlas" },
      specialists: [{ id: "vale", delegates: ["rue"] }, { id: "lee" }, { id: "rue" }],
      ephemerals: [
        { id: "summary", purpose: "Summarize", owner: "atlas" },
        { id: "draft", purpose: "Draft", owner: "vale" },
        { id: "review", purpose: "Review", owner: "vale" },
        { id: "proof", purpose: "Proofread" },
      ],
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const g = layoutSquadGraph(parsed.manifest, { compact: true });
    expect(g.edges.filter((e) => e.kind === "spawn").map((e) => [e.from, e.to])).toEqual([
      ["vale", ["draft", "review"]], ["atlas", ["summary"]], [undefined, ["proof"]],
    ]);
    expect(g.edges.find((e) => e.kind === "delegate")).toMatchObject({ from: "vale", to: ["rue"] });
    const nodes = Object.fromEntries(g.nodes.map((node) => [node.id, node]));
    expect(nodes.review!.y).toBeGreaterThan(nodes.draft!.y + nodes.draft!.h);
    expect(nodes.rue!.y).toBeGreaterThan(nodes.review!.y + nodes.review!.h);
    for (const node of g.nodes) expect(g.nodes.some((other) => node !== other && overlaps(node, other))).toBe(false);
  });

  it("places the coordinator on top, specialists in domain trays under it and the on-demand pool last, one connector per tier", () => {
    const g = layoutSquadGraph(squad([{ id: "vale", domain: "delivery" }, { id: "rue", domain: "review" }]));
    const byId = Object.fromEntries(g.nodes.map((n) => [n.id, n]));
    expect(byId.atlas.kind).toBe("coordinator");
    expect(byId.vale.y).toBeGreaterThan(byId.atlas.y + byId.atlas.h);
    expect(byId.rue.y).toBe(byId.vale.y);
    expect(byId["eph-0"].y).toBeGreaterThan(byId.vale.y + byId.vale.h);
    expect(g.domains.map((d) => d.id)).toEqual(["delivery", "review"]);
    expect(g.edges.map((e) => [e.kind, e.to])).toEqual([["assign", ["vale", "rue"]], ["spawn", ["eph-0"]]]);
    for (const e of g.edges) expect(e.d).toMatch(/^M\d/);
    expect(g.captions.map((c) => c.text)).toEqual(["Assigns cards", "Spawns on demand"]);
  });

  it("draws a coordinator with only on-demand profiles as one pool under one connector", () => {
    const g = layoutSquadGraph(squad([], 7));
    expect(g.edges.map((e) => [e.kind, e.to.length])).toEqual([["spawn", 7]]);
    expect(g.domains).toEqual([]);
    expect(g.captions.map((c) => c.text)).toEqual(["Spawns on demand"]);
  });

  it("draws no spawn connector or caption for a squad with no on-demand profiles", () => {
    const g = layoutSquadGraph(squad([{ id: "solo" }], 0));
    expect(g.edges.map((e) => [e.kind, e.to])).toEqual([["assign", ["solo"]]]);
    expect(g.captions.map((c) => c.text)).toEqual(["Assigns cards"]);
  });

  it("lays the same squad out for a narrow page: at most 380 wide, more rows, nothing overlapping", () => {
    const m = squad([{ id: "vale", domain: "delivery" }, { id: "rue", domain: "review" }], 7);
    const wide = layoutSquadGraph(m);
    const compact = layoutSquadGraph(m, { compact: true });
    const poolRows = (g: typeof wide) => new Set(g.nodes.filter((n) => n.kind === "ephemeral").map((n) => n.y)).size;
    expect(compact.width).toBeLessThanOrEqual(380);
    expect(compact.height).toBeGreaterThan(wide.height);
    expect(poolRows(compact)).toBeGreaterThan(poolRows(wide));
    for (const n of compact.nodes) {
      expect(n.x).toBeGreaterThanOrEqual(0);
      expect(n.x + n.w).toBeLessThanOrEqual(compact.width);
    }
    for (let i = 0; i < compact.nodes.length; i += 1)
      for (let j = i + 1; j < compact.nodes.length; j += 1)
        expect(overlaps(compact.nodes[i]!, compact.nodes[j]!)).toBe(false);
  });

  it("puts undomained specialists in no box, in declared order after the boxed ones", () => {
    const g = layoutSquadGraph(squad([{ id: "solo" }, { id: "vale", domain: "delivery" }]));
    const byId = Object.fromEntries(g.nodes.map((n) => [n.id, n]));
    expect(g.domains.map((d) => d.id)).toEqual(["delivery"]);
    expect(byId.solo.x).toBeGreaterThan(byId.vale.x);
  });

  it("keeps 32 specialists and 64 on-demand profiles inside the page width by wrapping rows, never overlapping", () => {
    const g = layoutSquadGraph(squad(Array.from({ length: 32 }, (_, i) => ({ id: `l${i}`, domain: `d${i % 4}` })), 64));
    for (let i = 0; i < g.nodes.length; i += 1)
      for (let j = i + 1; j < g.nodes.length; j += 1)
        expect(overlaps(g.nodes[i]!, g.nodes[j]!)).toBe(false);
    expect(g.width).toBeLessThanOrEqual(1000);
    for (const n of g.nodes) {
      expect(n.x).toBeGreaterThanOrEqual(0);
      expect(n.x + n.w).toBeLessThanOrEqual(g.width);
      expect(n.y + n.h).toBeLessThanOrEqual(g.height);
    }
    expect(new Set(g.nodes.filter((n) => n.kind === "specialist").map((n) => n.y)).size).toBeGreaterThan(1);
    expect(new Set(g.nodes.filter((n) => n.kind === "ephemeral").map((n) => n.y)).size).toBeGreaterThan(1);
    expect(g.edges.map((e) => [e.kind, e.to.length])).toEqual([["assign", 32], ["spawn", 64]]);
  });

  it("is deterministic", () => {
    const m = squad([{ id: "vale", domain: "delivery" }]);
    expect(layoutSquadGraph(m)).toEqual(layoutSquadGraph(m));
  });
});

describe("maxRowChars", () => {
  it("shrinks with a narrower box and a larger font", () => {
    const narrow = maxRowChars(160, 11);
    const wide = maxRowChars(180, 11);
    expect(narrow).toBeLessThan(wide);
    expect(maxRowChars(180, 15)).toBeLessThan(maxRowChars(180, 11));
  });

  it("never returns less than 1, even for a box narrower than the inset", () => {
    expect(maxRowChars(10, 11)).toBe(1);
    expect(maxRowChars(0, 11)).toBe(1);
  });
});

describe("fitRow", () => {
  it("returns text unchanged when it already fits", () => {
    expect(fitRow("GATEWAY OK", 20)).toBe("GATEWAY OK");
    expect(fitRow("", 5)).toBe("");
  });

  it("truncates with a trailing ellipsis, never exceeding maxChars", () => {
    const fitted = fitRow("MEM DELIVERY/VALE · 0 · GATEWAY KO", 20);
    expect(fitted.length).toBe(20);
    expect(fitted.endsWith("…")).toBe(true);
    expect(fitted).toBe("MEM DELIVERY/VALE ·…");
  });

  it("never returns a string longer than maxChars for any cap", () => {
    for (let cap = 0; cap <= 5; cap += 1) {
      expect(fitRow("LEADER · PLANNER · HOST · GATEWAY OK", cap).length).toBeLessThanOrEqual(cap);
    }
  });
});
