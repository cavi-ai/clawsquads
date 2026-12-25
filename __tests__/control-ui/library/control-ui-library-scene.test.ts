import { describe, expect, it } from "vitest";

import { LIBRARY_APP_SOURCE } from "../../../src/control-ui/library/library-app.js";
import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { extractFunction } from "../../helpers/runtime-source.js";

type Call = unknown[];
type Node = { id: string; kind: string; label: string; owner: string | null; r: number; count: number; memberId?: string; itemKind?: string; slot?: { radius: number; angle: number; speed: number; ring: number }; orbit: { radius: number }; item?: { title: string } };
type Scene = { nodes: Node[]; byId: Record<string, Node>; planets: Node[]; counts: { members: number; pages: number; facts: number; files: number }; moons: number };
type Box = { id: string; x: number; y: number; w: number; h: number };
type Runtime = {
  libraryOrbitRadii: (n: number) => number[];
  libraryMoonSlots: (count: number, ownerR: number) => Array<{ radius: number; ring: number }>;
  librarySceneBuild: (sun: string, planets: Array<{ memberId: string; label: string }>, items: unknown[]) => Scene;
  libraryItems: (snapshot: unknown) => unknown[];
  libraryPlanets: (snapshot: unknown) => Array<{ memberId: string; label: string }>;
  libraryPlace: (scene: Scene, cam: Record<string, number>, t: number) => Record<string, { x: number; y: number; r: number; depth: number }>;
  libraryFitCamera: (cam: Record<string, number>, w: number, h: number, maxRadius: number) => void;
  libraryLabelPlan: (scene: Scene, pos: Record<string, { x: number; y: number; r: number; depth: number }>, ask: Record<string, unknown>, measure: (s: string) => number, w: number, h: number) => { placed: Box[]; obstacles: Box[] };
  libraryPlaceLabels: (cands: Array<{ id: string; x: number; y: number; r: number; w: number; h: number }>, obstacles: Box[], w: number, h: number) => Box[];
  libraryMatchMap: (scene: Scene, query: string) => Record<string, boolean>;
  libraryNodeListMarkup: (scene: Scene) => string;
  libraryCanvasLabel: (scene: Scene) => string;
  librarySunLabel: () => string;
  libraryBackingSize: (w: number, h: number, dpr: number) => { w: number; h: number };
  libraryPlanetDiameter: (ratio: number) => number;
  renderLibrary: () => string;
  libraryScene: () => Scene | null;
  drawSpace: (now: number) => void;
};

const snapshot = {
  space: {
    bodies: [
      { id: "sun", kind: "sun", label: "x", ref: {} },
      { id: "member:atlas", kind: "planet", label: "atlas", ref: { member: "atlas" } },
      { id: "member:brick", kind: "planet", label: "brick", ref: { member: "brick" } },
    ],
    edges: [{ from: "page:a.md", to: "page:b.md", kind: "link" }],
  },
  wiki: {
    ok: true,
    data: {
      shown: 2,
      total: 2,
      pages: [
        { path: "a.md", title: "Alpha", kind: "entity", agentIds: ["atlas"], updatedAt: "2026-01-02T00:00:00Z" },
        { path: "b.md", title: "Beta", kind: "concept", agentIds: ["atlas", "brick"], updatedAt: "2026-01-01T00:00:00Z" },
      ],
    },
  },
  memory: {
    scopes: [
      { label: "squad", facts: [{ id: "f1", text: "Shared fact" }] },
      { label: "brick", facts: [{ id: "f2", text: "Brick fact" }] },
      { label: "research/atlas", facts: [{ id: "f3", text: "Atlas fact" }] },
    ],
  },
  shared: { files: [{ name: "LIBRARY.md", kind: "file", bytes: 10, mtime: "2026-01-01T00:00:00Z", hidden: false }] },
};
const emptySnapshot = { ...snapshot, wiki: { ok: true, data: { shown: 0, total: 0, pages: [] } }, memory: { scopes: [{ label: "squad", facts: [] }] }, shared: { files: [] } };
const members = [
  { id: "atlas", displayName: "Atlas", identity: { emoji: "🧭" } },
  { id: "brick", displayName: "Brick", identity: { emoji: "🧱" } },
];

function fakeCanvas(width: number, height: number) {
  const calls: Call[] = [];
  const ctx: unknown = new Proxy(
    {},
    {
      get(_t, key) {
        if (key === "measureText") return (s: string) => ({ width: String(s).length * 7 });
        if (key === "createRadialGradient") return () => ({ addColorStop() {} });
        return (...args: unknown[]) => { calls.push([String(key), ...args]); };
      },
      set(_t, key, value) { calls.push(["set", String(key), value]); return true; },
    },
  );
  const canvas = { width: 0, height: 0, style: {}, getBoundingClientRect: () => ({ width, height, left: 0, top: 0 }), getContext: () => ctx };
  return { canvas, calls };
}

function load(opts: { state?: Record<string, unknown>; motion?: boolean; dpr?: number; canvas?: unknown; members?: Array<{ id: string; displayName: string; identity?: { emoji: string } }> } = {}) {
  const crew = opts.members ?? members;
  const state: Record<string, unknown> = { view: "#library", library: snapshot, ...opts.state };
  const frames: unknown[] = [];
  const doc = {
    hidden: false,
    body: {},
    documentElement: {},
    addEventListener() {},
    getElementById: (id: string) => (id === "lib-space" ? opts.canvas ?? null : null),
  };
  const names = ["state", "SNAPSHOT", "document", "window", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "findMember", "displayNameOf", "journeyMotionOn", "viewHead", "inferenceMarkupFor", "ageWords", "ago", "degradedNote"];
  const names2 = Object.keys({} as Record<string, never>);
  const body =
    extractFunction(PANEL_APP_SOURCE, "esc") +
    "\n" + extractFunction(PANEL_APP_SOURCE, "errorsMarkup") +
    "\n" + LIBRARY_APP_SOURCE +
    "\nreturn { " + ["libraryOrbitRadii", "libraryMoonSlots", "librarySceneBuild", "libraryItems", "libraryPlanets", "libraryPlace", "libraryFitCamera", "libraryLabelPlan", "libraryPlaceLabels", "libraryMatchMap", "libraryNodeListMarkup", "libraryCanvasLabel", "librarySunLabel", "libraryBackingSize", "libraryPlanetDiameter", "renderLibrary", "libraryScene", "drawSpace"].join(", ") + " };";
  void names2;
  const values = [
    state,
    { members: crew },
    doc,
    { devicePixelRatio: opts.dpr ?? 1 },
    () => ({ getPropertyValue: () => "", fontFamily: "Test Sans" }),
    (fn: unknown) => { frames.push(fn); return frames.length; },
    () => {},
    (id: string) => crew.find((m) => m.id === id),
    (id: string) => crew.find((m) => m.id === id)?.displayName ?? id,
    () => opts.motion ?? true,
    () => "<h2>Library</h2>",
    () => "",
    () => "just now",
    () => "",
  ];
  const api = new Function(...names, body)(...values) as Runtime;
  return { api, state, frames };
}

const rt = () => load().api;
const sceneOf = (api: Runtime, snap: unknown = snapshot) => api.librarySceneBuild("Shared folder", api.libraryPlanets(snap), api.libraryItems(snap));

describe("orbit radii", () => {
  it("gives every member its own ring, evenly spaced and increasing, and keeps the outermost within 5.4", () => {
    const api = rt();
    expect(api.libraryOrbitRadii(1)).toEqual([1.8]);
    const four = api.libraryOrbitRadii(4);
    expect(four).toHaveLength(4);
    for (let i = 1; i < four.length; i++) expect(four[i]! - four[i - 1]!).toBeCloseTo(0.8, 5);
    const twelve = api.libraryOrbitRadii(12);
    expect(new Set(twelve).size).toBe(12);
    expect(Math.max(...twelve)).toBeLessThanOrEqual(5.4 + 1e-9);
  });
});

describe("scene layout", () => {
  it("puts each member on a planet, shows display names, and gives items to their owner or the sun", () => {
    const api = rt();
    const scene = sceneOf(api);
    expect(scene.planets.map((p) => p.label)).toEqual(["Atlas", "Brick"]);
    expect(scene.counts).toEqual({ members: 2, pages: 2, facts: 3, files: 1, clips: 0 });
    const ownerOf = (id: string) => scene.byId[id]!.owner;
    expect(ownerOf("page:a.md")).toBe("member:atlas");
    expect(ownerOf("page:b.md")).toBe("sun");
    expect(ownerOf("file:LIBRARY.md")).toBe("sun");
    expect(scene.nodes.filter((n) => n.kind === "moon" && n.itemKind === "fact").map((n) => n.owner).sort()).toEqual(["member:atlas", "member:brick", "sun"]);
    expect(scene.planets.map((p) => p.orbit.radius)).toEqual(api.libraryOrbitRadii(2));
  });

  it("keeps every moon clear of its owner's disc and puts more than eight on further rings", () => {
    const api = rt();
    const slots = api.libraryMoonSlots(21, 28);
    expect(slots).toHaveLength(21);
    expect(new Set(slots.map((s) => s.ring))).toEqual(new Set([0, 1, 2]));
    for (const s of slots) expect(s.radius * 0.62).toBeGreaterThan(28 + 6);
  });

  it("places each moon around its owner's screen position, never on top of the planet", () => {
    const api = rt();
    const scene = sceneOf(api);
    const cam: Record<string, number> = { yaw: 0.5, pitch: 0.85, zoom: 1 };
    api.libraryFitCamera(cam, 1200, 620, 3.4);
    const pos = api.libraryPlace(scene, cam, 3);
    for (const n of scene.nodes) {
      if (n.kind !== "moon") continue;
      const o = pos[n.owner!]!;
      const p = pos[n.id]!;
      const dx = (p.x - o.x) / n.slot!.radius;
      const dy = (p.y - o.y) / (n.slot!.radius * 0.62);
      expect(Math.hypot(dx, dy)).toBeCloseTo(1, 5);
      expect(Math.hypot(p.x - o.x, p.y - o.y)).toBeGreaterThan(o.r + p.r);
    }
    for (const p of scene.planets) {
      const diameter = pos[p.id]!.r * 2;
      expect(diameter).toBeGreaterThanOrEqual(44);
      expect(diameter).toBeLessThanOrEqual(56);
    }
  });

  it("fills the canvas width with the outermost ring when the canvas is wide", () => {
    const api = rt();
    const cam: Record<string, number> = { yaw: 0, pitch: 0.85, zoom: 1 };
    api.libraryFitCamera(cam, 1900, 620, 4.2);
    expect(cam.sx).toBeGreaterThan(2);
    const narrow: Record<string, number> = { yaw: 0, pitch: 0.85, zoom: 1 };
    api.libraryFitCamera(narrow, 700, 620, 4.2);
    expect(narrow.sx).toBe(1);
    expect(narrow.unit! * 4.2 * 1.1).toBeLessThanOrEqual(700 / 2 - 80 + 1e-6);
  });
});

describe("labels", () => {
  it("keeps every placed label apart from the others and from the obstacles, and drops one with no room", () => {
    const api = rt();
    const cands = [
      { id: "a", x: 100, y: 100, r: 20, w: 80, h: 17 },
      { id: "b", x: 110, y: 100, r: 20, w: 80, h: 17 },
      { id: "c", x: 105, y: 104, r: 8, w: 80, h: 17 },
      { id: "d", x: 100, y: 108, r: 8, w: 80, h: 17 },
    ];
    const obstacles = cands.map((c) => ({ id: c.id, x: c.x - c.r, y: c.y - c.r, w: 2 * c.r, h: 2 * c.r }));
    const placed = api.libraryPlaceLabels(cands, obstacles, 400, 300);
    expect(placed.length).toBeGreaterThan(1);
    const hit = (p: Box, q: Box) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) expect(hit(placed[i]!, placed[j]!)).toBe(false);
      for (const o of obstacles) if (o.id !== placed[i]!.id) expect(hit(placed[i]!, o)).toBe(false);
    }
    const soft = api.libraryPlaceLabels([{ id: "s", x: 100, y: 100, r: 10, w: 60, h: 17 }], [
      { id: "m1", x: 80, y: 112, w: 40, h: 45, soft: true }, { id: "m2", x: 80, y: 45, w: 40, h: 50, soft: true },
      { id: "m3", x: 120, y: 90, w: 40, h: 20, soft: true }, { id: "m4", x: 40, y: 90, w: 40, h: 20, soft: true },
    ], 400, 300);
    expect(soft).toHaveLength(1);
    const tight = api.libraryPlaceLabels([{ id: "x", x: 40, y: 10, r: 4, w: 60, h: 17 }], [{ id: "wall", x: 0, y: 0, w: 80, h: 40 }], 80, 40);
    expect(tight).toEqual([]);
  });
});

describe("planet labels", () => {
  it("places a member's label outside the cloud of its own 58 item dots", () => {
    const api = rt();
    const facts = Array.from({ length: 58 }, (_, i) => ({ id: "f" + i, text: "Fact " + i }));
    const snap = { ...emptySnapshot, memory: { scopes: [{ label: "squad", facts: [] }, { label: "atlas", facts }] } };
    const scene = sceneOf(api, snap);
    const cam: Record<string, number> = { yaw: 0.5, pitch: 0.85, zoom: 1 };
    api.libraryFitCamera(cam, 1200, 620, 3.4);
    const pos = api.libraryPlace(scene, cam, 3);
    const plan = api.libraryLabelPlan(scene, pos, { query: "", match: {} }, (s) => s.length * 7, 1200, 620);
    const label = plan.placed.find((b) => b.id === "member:atlas");
    expect(label).toBeDefined();
    const moons = scene.nodes.filter((n) => n.kind === "moon" && n.owner === "member:atlas");
    expect(moons).toHaveLength(58);
    for (const m of moons) {
      const p = pos[m.id]!;
      const hit = label!.x < p.x + p.r && p.x - p.r < label!.x + label!.w && label!.y < p.y + p.r && p.y - p.r < label!.y + label!.h;
      expect(hit).toBe(false);
    }
  });
});

describe("search", () => {
  it("dims every node and moon that does not match, and keeps a match and its owner bright", () => {
    const api = rt();
    const scene = sceneOf(api);
    expect(Object.values(api.libraryMatchMap(scene, "")).every(Boolean)).toBe(true);
    const lit = api.libraryMatchMap(scene, "alpha");
    expect(lit["page:a.md"]).toBe(true);
    expect(lit["member:atlas"]).toBe(true);
    expect(lit["sun"]).toBe(true);
    expect(lit["page:b.md"]).toBe(false);
    expect(lit["member:brick"]).toBe(false);
    expect(lit["file:LIBRARY.md"]).toBe(false);
  });

  it("draws non-matches at reduced opacity and everything at full opacity with no query", () => {
    const frame = (query: string) => {
      const { canvas, calls } = fakeCanvas(900, 600);
      const { api } = load({ canvas, state: { libraryQuery: query } });
      api.drawSpace(0);
      return calls.filter((c) => c[0] === "set" && c[1] === "globalAlpha").map((c) => c[2]);
    };
    expect(frame("")).not.toContain(0.2);
    expect(frame("alpha")).toContain(0.2);
  });
});

describe("accessibility", () => {
  it("mirrors every node as a button in scene order and names the counts on the canvas", () => {
    const api = rt();
    const scene = sceneOf(api);
    const html = api.libraryNodeListMarkup(scene);
    const ids = [...html.matchAll(/data-lib-node="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toEqual(scene.nodes.map((n) => n.id));
    expect(html).toContain("Atlas, member");
    expect(html).not.toContain("member:atlas, member");
    expect(api.libraryCanvasLabel(scene)).toBe("Library map: 2 members, 2 pages, 3 facts, 0 clips, 1 file");
  });
});

describe("canvas drawing", () => {
  it("sizes the backing store by devicePixelRatio and draws in CSS pixels", () => {
    const { canvas, calls } = fakeCanvas(800, 500);
    const { api } = load({ canvas, dpr: 2 });
    api.drawSpace(0);
    expect(canvas.width).toBe(1600);
    expect(canvas.height).toBe(1000);
    expect(calls.find((c) => c[0] === "setTransform")).toEqual(["setTransform", 2, 0, 0, 2, 0, 0]);
    expect(rt().libraryBackingSize(800.4, 500.2, 1.5)).toEqual({ w: 1201, h: 750 });
  });

  it("labels planets by display name, never by id", () => {
    const { canvas, calls } = fakeCanvas(1200, 620);
    const { api } = load({ canvas });
    api.drawSpace(0);
    const texts = calls.filter((c) => c[0] === "fillText").map((c) => c[1]);
    expect(texts).toContain("Atlas");
    expect(texts).toContain("Brick");
    expect(texts).not.toContain("atlas");
    expect(texts).toContain("Shared folder");
  });

  it("shows moon labels only for a hovered moon once there are twelve or more", () => {
    const many = { ...snapshot, memory: { scopes: [{ label: "squad", facts: Array.from({ length: 14 }, (_v, i) => ({ id: "x" + i, text: "Fact number " + i })) }] } };
    const draw = (state: Record<string, unknown>) => {
      const { canvas, calls } = fakeCanvas(1200, 620);
      const { api } = load({ canvas, state: { library: many, ...state } });
      api.drawSpace(0);
      return calls.filter((c) => c[0] === "fillText").map((c) => String(c[1]));
    };
    expect(draw({}).filter((t) => t.startsWith("Fact number"))).toEqual([]);
    expect(draw({ libraryHover: "fact:squad:x3" }).filter((t) => t.startsWith("Fact number"))).toEqual(["Fact number 3"]);
    expect(draw({ library: snapshot }).filter((t) => t.startsWith("Shared fact"))).toEqual(["Shared fact"]);
  });

  it("marks a selected planet with a dashed orbit and draws a selected page's links as arcs", () => {
    const planet = fakeCanvas(1200, 620);
    load({ canvas: planet.canvas, state: { node: "member:atlas" } }).api.drawSpace(0);
    expect(planet.calls.filter((c) => c[0] === "setLineDash" && (c[1] as number[]).length === 2)).toHaveLength(1);
    const page = fakeCanvas(1200, 620);
    load({ canvas: page.canvas, state: { librarySel: "page:a.md" } }).api.drawSpace(0);
    expect(page.calls.filter((c) => c[0] === "quadraticCurveTo")).toHaveLength(1);
    const none = fakeCanvas(1200, 620);
    load({ canvas: none.canvas }).api.drawSpace(0);
    expect(none.calls.some((c) => c[0] === "quadraticCurveTo" || c[0] === "setLineDash")).toBe(false);
  });

  it("with motion off draws the same still frame whatever the time and schedules nothing", () => {
    const still = fakeCanvas(900, 600);
    const a = load({ canvas: still.canvas, motion: false });
    a.api.drawSpace(1000);
    const first = JSON.stringify(still.calls);
    still.calls.length = 0;
    a.api.drawSpace(9000);
    expect(JSON.stringify(still.calls)).toBe(first);
    expect(a.frames).toHaveLength(0);

    const live = fakeCanvas(900, 600);
    const b = load({ canvas: live.canvas, motion: true });
    b.api.drawSpace(1000);
    const f0 = JSON.stringify(live.calls);
    live.calls.length = 0;
    b.api.drawSpace(9000);
    expect(JSON.stringify(live.calls)).not.toBe(f0);
    expect(b.frames.length).toBe(2);
  });
});

describe("tab layout", () => {
  it("counts clips in the status line", () => {
    const clip = { name: "clips/2026-12-24-a.md", kind: "file", bytes: 10, mtime: "2026-01-01T00:00:00Z", hidden: false, clip: { title: "A", source: "https://site.test/a", tags: [] } };
    const library = { ...emptySnapshot, shared: { files: [clip, { ...clip, name: "clips/2026-12-24-b.md" }] } };
    expect(load({ state: { library } }).api.renderLibrary()).toMatch(/0 pages · 0 facts · 2 clips · 0 files · \d+ tags/);
  });

  it("opens on the map, under the chips and above the list, and shows only the list once Map is off", () => {
    const closed = load({ state: { libraryMap: false } }).api.renderLibrary();
    expect(closed).not.toContain('id="lib-space"');
    expect(closed).toContain('data-lib-map aria-pressed="false"');
    expect(closed).toContain('class="lib-grid"');
    const { api } = load();
    const html = api.renderLibrary();
    expect(html.indexOf('class="lib-strip"')).toBeLessThan(html.indexOf('class="lib-space-wrap"'));
    expect(html.indexOf('id="lib-space"')).toBeLessThan(html.indexOf('class="lib-grid"'));
    expect(html).toMatch(/id="lib-space"[\s\S]*data-lib-cam="out"[\s\S]*data-lib-cam="reset"[\s\S]*data-lib-cam="in"[\s\S]*data-lib-node="sun"/);
    expect(html).toContain('data-lib-map aria-pressed="true"');
    expect(html).toContain('aria-label="Library map: 2 members');
    expect(html).not.toContain("Nothing saved yet");
  });

  it("shows the canvas with the sun and member planets and one empty line when nothing is saved", () => {
    const { api } = load({ state: { library: emptySnapshot, libraryMap: true } });
    const html = api.renderLibrary();
    expect(html).toContain("Nothing saved yet. Facts the squad learns and files it shares show up here.");
    expect(html).not.toContain("Nothing in the library yet");
    expect(html).toContain('id="lib-space"');
    expect(html).toContain('data-lib-node="member:atlas"');
    expect(html).toContain('data-lib-node="sun"');
  });

  it("keeps the canvas when a type chip is chosen and hides it only when Map is switched off", () => {
    expect(load({ state: { libraryType: "fact", libraryMap: true } }).api.renderLibrary()).toContain('id="lib-space"');
    expect(load({ state: { libraryMap: false } }).api.renderLibrary()).not.toContain('id="lib-space"');
  });

  it("names the sun after the Knowledge library when Knowledge is set up, else Shared folder", () => {
    expect(load().api.librarySunLabel()).toBe("Shared folder");
    expect(load({ state: { live: { knowledge: { enabled: true, store: { label: "Rig library", members: ["atlas"] } } } } }).api.librarySunLabel()).toBe("Rig library");
    expect(load({ state: { live: { knowledge: { enabled: false, store: null } } } }).api.librarySunLabel()).toBe("Shared folder");
  });
});

describe("raw memory notes", () => {
  const orion = [{ id: "orion-lead", displayName: "Orion Lead", identity: { emoji: "🤖" } }];
  const titles = ["dreaming / 2026-12-01", "event journal", "MEMORY"];
  const rawOnly = {
    space: { bodies: [{ id: "member:orion-lead", kind: "planet", label: "orion-lead", ref: { member: "orion-lead" } }], edges: [] },
    wiki: {
      ok: true,
      data: {
        shown: 58,
        total: 58,
        pages: Array.from({ length: 58 }, (_v, i) => ({ path: "sources/bridge-" + i + ".md", title: "Memory Bridge (orion-lead): " + titles[i % 3] + " " + i, kind: "source", agentIds: ["orion-lead"], updatedAt: "2026-12-01T00:00:00Z" })),
      },
    },
    memory: { scopes: [{ label: "squad", facts: [] }] },
    shared: { files: [] },
  };
  const rows = (html: string) => [...html.matchAll(/data-lib-item="/g)].length;
  const moons = (scene: Scene) => scene.nodes.filter((n) => n.kind === "moon");

  it("hides 58 raw pages by default: no rows, zero counts, the hidden line with Show, the empty line, and a planet with no moons", () => {
    const { api } = load({ members: orion, state: { library: rawOnly, libraryMap: true } });
    const html = api.renderLibrary();
    expect(rows(html)).toBe(0);
    expect(html).toMatch(/data-lib-type="page"[^>]*>Pages <b>0<\/b>/);
    expect(html).toMatch(/data-lib-type="fact"[^>]*>Facts <b>0<\/b>/);
    expect(html).toContain("58 raw memory notes hidden");
    expect(html).toMatch(/data-lib-raw="1">Show</);
    expect(html).toContain("Nothing saved yet. Facts the squad learns and files it shares show up here.");
    expect(html.indexOf("data-lib-type")).toBeLessThan(html.indexOf("lib-rawline"));
    expect(html.indexOf("lib-rawline")).toBeLessThan(html.indexOf('class="lib-space-wrap"'));
    const scene = api.libraryScene()!;
    expect(scene.nodes.map((n) => n.id)).toEqual(["sun", "member:orion-lead"]);
    expect(moons(scene)).toHaveLength(0);
    expect(html).not.toContain("event journal");
  });

  it("with libraryRaw on, lists 58 rows under 'Raw memory · Orion Lead' and maps 58 moons of radius 3", () => {
    const { api, state } = load({ members: orion, state: { library: rawOnly } });
    api.libraryScene();
    state.libraryRaw = true;
    const html = api.renderLibrary();
    expect(rows(html)).toBe(58);
    expect(html).toContain("Raw memory · Orion Lead");
    expect(html).toContain("58 raw memory notes shown");
    expect(html).toMatch(/data-lib-raw="1">Hide</);
    expect(html).toContain('class="lib-row raw"');
    expect(html).toContain("event journal 1<");
    expect(html).not.toContain("Memory Bridge (");
    const scene = api.libraryScene()!;
    expect(moons(scene)).toHaveLength(58);
    expect(moons(scene).every((m) => m.r === 3)).toBe(true);
    expect(moons(scene).every((m) => m.owner === "member:orion-lead")).toBe(true);
  });

  it("draws raw moons dim at half opacity with no label, and a saved moon keeps radius 6", () => {
    const { canvas, calls } = fakeCanvas(1200, 620);
    const { api } = load({ canvas, members: orion, state: { library: rawOnly, libraryRaw: true } });
    api.drawSpace(0);
    expect(calls.filter((c) => c[0] === "fillText").map((c) => String(c[1])).some((t) => t.includes("event journal"))).toBe(false);
    expect(calls.filter((c) => c[0] === "set" && c[1] === "globalAlpha").map((c) => c[2])).toContain(0.5);
    expect(calls).toContainEqual(["set", "fillStyle", "#9a94c9"]);
    const few = { ...rawOnly, wiki: { ok: true, data: { shown: 3, total: 3, pages: rawOnly.wiki.data.pages.slice(0, 3) } }, memory: { scopes: [{ label: "squad", facts: [{ id: "f", text: "kept fact" }] }] } };
    const small = fakeCanvas(1200, 620);
    load({ canvas: small.canvas, members: orion, state: { library: few, libraryRaw: true } }).api.drawSpace(0);
    const texts = small.calls.filter((c) => c[0] === "fillText").map((c) => String(c[1]));
    expect(texts).toContain("kept fact");
    expect(texts.some((t) => t.includes("dreaming") || t.includes("event journal") || t.includes("MEMORY"))).toBe(false);
    const saved = load({ members: orion, state: { library: few } }).api.libraryScene()!;
    expect(moons(saved).map((m) => m.r)).toEqual([6]);
  });

  it("a squad with 4 facts, 3 files and 2 concept pages and no raw notes shows no raw line and the same nine rows", () => {
    const snap = {
      ...emptySnapshot,
      wiki: { ok: true, data: { shown: 2, total: 2, pages: [
        { path: "a.md", title: "Alpha", kind: "concept", agentIds: [], updatedAt: "2026-01-02T00:00:00Z" },
        { path: "b.md", title: "Beta", kind: "concept", agentIds: ["atlas"], updatedAt: "2026-01-01T00:00:00Z" },
      ] } },
      memory: { scopes: [{ label: "squad", facts: [1, 2, 3, 4].map((n) => ({ id: "f" + n, text: "Fact " + n })) }] },
      shared: { files: [1, 2, 3].map((n) => ({ name: "f" + n + ".md", kind: "file", bytes: n, mtime: "2026-01-01T00:00:00Z", hidden: false })) },
    };
    const html = load({ state: { library: snap } }).api.renderLibrary();
    expect(html.toLowerCase()).not.toContain("raw memory");
    expect(html).not.toContain("data-lib-raw");
    expect(html).not.toContain("Nothing saved yet");
    expect(rows(html)).toBe(9);
    expect([...html.matchAll(/class="lib-owner">([^<]+) <span/g)].map((m) => m[1])).toEqual(["Squad", "Shared files", "Atlas"]);
    expect(html).toMatch(/data-lib-type="page"[^>]*>Pages <b>2<\/b>/);
  });
});
