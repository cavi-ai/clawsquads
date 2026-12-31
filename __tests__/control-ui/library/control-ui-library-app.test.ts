import { describe, expect, it, vi } from "vitest";

import { loadTab, tabFn } from "../../helpers/tab-script.js";

type SpaceBody = { id: string; kind: string; label: string; ref?: Record<string, unknown>; size: number };
type SpaceHelpers = {
  bodyPosition: (body: unknown, t: number, byId: Record<string, unknown>) => { x: number; y: number; z: number };
  projectPoint: (p: { x: number; y: number; z: number }, cam: { yaw: number; pitch: number; zoom: number; w: number; h: number }) => { sx: number; sy: number; depth: number; scale: number };
};

/** The tab script's pure orbital-space math and ordering helpers — none of them close over
 * SNAPSHOT/state/DOM. */
function loadSpaceHelpers(): SpaceHelpers {
  const body =
    "return { bodyPosition: bodyPosition, projectPoint: projectPoint };";
  return tabFn(body)() as SpaceHelpers;
}

type ListHelpers = {
  libraryItems: (snapshot: unknown) => Array<{ kind: string; key: string; title: string; owner: string; ref: unknown }>;
  filterLibraryItems: (items: unknown[], type: string, query: string) => Array<{ key: string }>;
  groupLibraryItems: (items: unknown[]) => Array<{ owner: string; label: string; items: Array<{ key: string }> }>;
  renderMarkdown: (text: string) => string;
  libraryReaderMarkup: (item: unknown, snapshot: unknown, doc: unknown, send?: unknown) => string;
  libraryRowMarkup: (item: unknown, selectedKey: string | null) => string;
  libraryShownItems: (items: unknown[], showRaw: boolean) => Array<{ key: string }>;
  libraryListGroups: (items: unknown[], type: string, query: string, showRaw: boolean) => Array<{ owner: string; label: string; raw?: boolean; items: Array<{ key: string }> }>;
};

/** Evaluates the LIBRARY list + reader exactly as they appear in the runtime sources. */
function loadListHelpers(): ListHelpers {
  const body =
    "return { libraryItems: libraryItems, filterLibraryItems: filterLibraryItems, groupLibraryItems: groupLibraryItems, renderMarkdown: renderMarkdown, libraryReaderMarkup: libraryReaderMarkup, libraryRowMarkup: libraryRowMarkup, libraryShownItems: libraryShownItems, libraryListGroups: libraryListGroups };";
  const names: Record<string, string> = { "orion-lead": "Orion Lead" };
  return tabFn("displayNameOf", body)((id: string) => names[id] ?? id) as ListHelpers;
}

type AgoIsoHelpers = { agoIso: (iso: string) => string };
function loadAgoIsoHelper(): AgoIsoHelpers {
  return tabFn("return { agoIso: agoIso };")() as AgoIsoHelpers;
}

type CountersHelpers = { libraryCounters: (snapshot: unknown) => { facts: number; factsByScope: Array<{ label: string; n: number }>; pagesByKind: Record<string, number>; shown: number; total: number; files: number } };
function loadCountersHelper(): CountersHelpers {
  return tabFn("return { libraryCounters: libraryCounters };")() as CountersHelpers;
}

it("keeps the Library snapshot until a write invalidates it and coalesces pending reads", async () => {
  const cached = { squad: "squad", at: 1 };
  const state = { view: "#library", libraryMap: false, library: null as typeof cached | null };
  const requests: Array<(snapshot: typeof cached) => void> = [];
  const fetch = vi.fn(() => new Promise((resolve) => {
    requests.push((snapshot) => resolve({ ok: true, json: async () => snapshot }));
  }));
  const source = "function render() { libraryAfterRender(); }\nreturn { render, libraryReloadNow };";
  const ui = tabFn("state", "SNAPSHOT", "location", "squadQuery", "fetch", source)(
    state, { readToken: "read" }, { pathname: "/panel" }, () => "&squad=squad", fetch,
  ) as { render: () => void; libraryReloadNow: () => void };

  ui.render();
  ui.render();
  expect(fetch).toHaveBeenCalledTimes(1);
  requests[0](cached);
  await vi.waitFor(() => expect(state.library).toBe(cached));
  ui.render();
  state.view = "#fight";
  ui.render();
  state.view = "#library";
  ui.render();
  expect(fetch).toHaveBeenCalledTimes(1);

  ui.libraryReloadNow();
  ui.libraryReloadNow();
  ui.libraryReloadNow();
  expect(fetch).toHaveBeenCalledTimes(2);
  requests[1]({ ...cached, at: 2 });
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
  expect(state.library).toBe(cached);
  const fresh = { ...cached, at: 3 };
  requests[2](fresh);
  await vi.waitFor(() => expect(state.library).toBe(fresh));
  ui.render();
  expect(fetch).toHaveBeenCalledTimes(3);
});


describe("libraryCounters", () => {
  const snapshot = {
    memory: {
      dir: "/m",
      scopes: [
        { label: "squad", scope: {}, facts: [{ text: "a", tags: [], adopted: true }, { text: "b", tags: [], adopted: true }] },
        { label: "atlas", scope: { member: "atlas" }, facts: [{ text: "c", tags: [], adopted: true }] },
      ],
    },
    shared: { dir: "/shared", files: [{ name: "f.md", path: "/shared/f.md", kind: "file", bytes: 10, mtime: "2026-01-01T00:00:00.000Z", hidden: false }] },
    wiki: {
      ok: true,
      ms: 1,
      data: {
        vaultPath: "/v", scope: "global", mode: "full",
        pages: [
          { id: "p1", path: "sources/p1.md", title: "P1", kind: "source", agentIds: [], sourceIds: [], links: [] },
          { id: "p2", path: "sources/p2.md", title: "P2", kind: "source", agentIds: [], sourceIds: [], links: [] },
          { id: "p3", path: "entities/p3.md", title: "P3", kind: "entity", agentIds: [], sourceIds: [], links: [] },
        ],
        total: 5, shown: 3, skipped: 2, agents: {},
      },
    },
  };

  it("sums facts across scopes, counts pages by kind, and carries the wiki's shown/total (cap reached)", () => {
    const { libraryCounters } = loadCountersHelper();
    const counters = libraryCounters(snapshot);
    expect(counters.facts).toBe(3);
    expect(counters.factsByScope).toEqual([{ label: "squad", n: 2 }, { label: "atlas", n: 1 }]);
    expect(counters.pagesByKind).toEqual({ source: 2, entity: 1 });
    expect(counters.shown).toBe(3);
    expect(counters.total).toBe(5);
    expect(counters.files).toBe(1);
  });

  it("is all zeros for a null snapshot", () => {
    const { libraryCounters } = loadCountersHelper();
    expect(libraryCounters(null)).toEqual({ facts: 0, factsByScope: [], pagesByKind: {}, shown: 0, total: 0, files: 0 });
  });

  it("renders a Forget fact button with the fact id in the library reader", () => {
    const { libraryItems, libraryReaderMarkup } = loadListHelpers();
    const snap = {
      memory: {
        dir: "/m",
        scopes: [
          { label: "squad", scope: {}, facts: [{ id: "deadbeef1234", text: "Durable note", tags: [], adopted: false }] },
          { label: "squad", scope: { domain: "squad" }, facts: [{ id: "domain-note", text: "Domain note", tags: ["domain"], adopted: false }] },
        ],
      },
    };
    const [item, domainItem] = libraryItems(snap);
    const html = libraryReaderMarkup(item, snap, null);
    expect(html).toContain('data-lib-forget="deadbeef1234"');
    expect(html).toContain("Forget fact");
    expect(html).toContain("Durable note");
    expect(html).not.toContain("Domain note");
    expect(libraryReaderMarkup(domainItem, snap, null)).toContain('data-lib-forget="domain-note"');
  });
});

describe("bodyPosition", () => {
  it("the sun (radius 0) sits at the origin", () => {
    const { bodyPosition } = loadSpaceHelpers();
    const sun = { orbit: { radius: 0, inclination: 0, phase: 0, speed: 0 } };
    expect(bodyPosition(sun, 0, {})).toEqual({ x: 0, y: 0, z: 0 });
  });

  it("radius 1, phase 0, no inclination → x = 1", () => {
    const { bodyPosition } = loadSpaceHelpers();
    const b = { orbit: { radius: 1, inclination: 0, phase: 0, speed: 0 } };
    const pos = bodyPosition(b, 0, {});
    expect(pos.x).toBeCloseTo(1);
    expect(pos.y).toBeCloseTo(0);
    expect(pos.z).toBeCloseTo(0);
  });

  it("adds the parent's own position for a body that orbits one", () => {
    const { bodyPosition } = loadSpaceHelpers();
    const byId = { "member:atlas": { orbit: { radius: 2, inclination: 0, phase: 0, speed: 0 } } };
    const moon = { orbit: { radius: 0, inclination: 0, phase: 0, speed: 0, parent: "member:atlas" } };
    const pos = bodyPosition(moon, 0, byId);
    expect(pos.x).toBeCloseTo(2);
    expect(pos.y).toBeCloseTo(0);
    expect(pos.z).toBeCloseTo(0);
  });

  it("an inclination of PI/2 sends the orbit-plane offset fully into y", () => {
    const { bodyPosition } = loadSpaceHelpers();
    const b = { orbit: { radius: 1, inclination: Math.PI / 2, phase: Math.PI / 2, speed: 0 } };
    const pos = bodyPosition(b, 0, {});
    expect(pos.x).toBeCloseTo(0);
    expect(pos.y).toBeCloseTo(1);
    expect(pos.z).toBeCloseTo(0);
  });
});

describe("projectPoint", () => {
  const cam = { yaw: 0, pitch: 0, zoom: 1, w: 100, h: 100 };

  it("the origin projects to the canvas center", () => {
    const { projectPoint } = loadSpaceHelpers();
    const p = projectPoint({ x: 0, y: 0, z: 0 }, cam);
    expect(p.sx).toBeCloseTo(50);
    expect(p.sy).toBeCloseTo(50);
  });

  it("a farther point (larger z) has a smaller scale", () => {
    const { projectPoint } = loadSpaceHelpers();
    const near = projectPoint({ x: 0, y: 0, z: 0 }, cam);
    const far = projectPoint({ x: 0, y: 0, z: 5 }, cam);
    expect(far.scale).toBeLessThan(near.scale);
  });

  it("a yaw of PI flips x", () => {
    const { projectPoint } = loadSpaceHelpers();
    const straight = projectPoint({ x: 1, y: 0, z: 0 }, cam);
    const flipped = projectPoint({ x: 1, y: 0, z: 0 }, { ...cam, yaw: Math.PI });
    expect(flipped.sx - 50).toBeCloseTo(-(straight.sx - 50));
  });
});


describe("agoIso", () => {
  it('is "—" for an unparsable timestamp', () => {
    const { agoIso } = loadAgoIsoHelper();
    expect(agoIso("garbage")).toBe("—");
  });
});

describe("LIBRARY list + reader", () => {
  const h = loadListHelpers();
  const snapshot = {
    wiki: {
      ok: true,
      data: {
        pages: [
          { path: "sources/a.md", title: "Alpha notes", kind: "source", agentIds: ["vale"], updatedAt: "2026-09-20T00:00:00Z" },
          { path: "concepts/b.md", title: "Shared concept", kind: "concept", agentIds: [], updatedAt: "2026-09-21T00:00:00Z" },
        ],
      },
    },
    memory: { scopes: [{ label: "squad", facts: [{ id: "f1", text: "release train leaves Thursday", tags: ["ops"], updatedAt: "2026-09-19T00:00:00Z" }] }] },
    shared: { files: [{ name: "plan.md", kind: "file", hidden: false, bytes: 12, mtime: "2026-09-18T00:00:00Z" }, { name: "sub", kind: "dir", hidden: false, bytes: 0, mtime: "" }, { name: ".git", kind: "file", hidden: true, bytes: 1, mtime: "" }] },
  };

  it("lists every page, fact, and shared file, owned by its agent, the squad, or the shared dir", () => {
    const items = h.libraryItems(snapshot);
    expect(items.map((i) => [i.kind, i.title, i.owner])).toEqual([
      ["page", "Alpha notes", "vale"],
      ["page", "Shared concept", "squad"],
      ["fact", "release train leaves Thursday", "squad"],
      ["file", "plan.md", "shared"],
    ]);
  });

  it("filters by type and by text, and groups squad first, then shared, then members", () => {
    const items = h.libraryItems(snapshot);
    expect(h.filterLibraryItems(items, "page", "").map((i) => i.key)).toEqual(["page:sources/a.md", "page:concepts/b.md"]);
    expect(h.filterLibraryItems(items, "all", "THURSDAY").map((i) => i.key)).toEqual(["fact:squad:f1"]);
    const groups = h.groupLibraryItems(items);
    expect(groups.map((g) => g.label)).toEqual(["Squad", "Shared files", "vale"]);
    expect(groups[0]!.items.map((i) => i.key)).toEqual(["page:concepts/b.md", "fact:squad:f1"]);
  });

  it("heads a member's group with the member's name, not the id", () => {
    const items = h.libraryItems({ wiki: { ok: true, data: { pages: [{ path: "a.md", title: "A", kind: "entity", agentIds: ["orion-lead"], updatedAt: "2026-01-01T00:00:00Z" }] } } });
    const groups = h.groupLibraryItems(items);
    expect(groups.map((g) => g.label)).toEqual(["Orion Lead"]);
    expect(groups[0]!.owner).toBe("orion-lead");
  });

  const rawSnapshot = {
    wiki: {
      ok: true,
      data: {
        pages: [
          { path: "sources/bridge-journal.md", title: "Memory Bridge (orion-lead): event journal", kind: "source", agentIds: ["orion-lead"], updatedAt: "2026-09-20T00:00:00Z" },
          { path: "sources/clip.md", title: "Clipped article", kind: "source", agentIds: [], updatedAt: "2026-09-19T00:00:00Z" },
          { path: "concepts/idea.md", title: "Memory Bridge (x): kept", kind: "concept", agentIds: ["orion-lead"], updatedAt: "2026-09-18T00:00:00Z" },
        ],
      },
    },
    memory: { scopes: [{ label: "squad", facts: [{ id: "f1", text: "a fact", updatedAt: "2026-09-17T00:00:00Z" }] }] },
    shared: { files: [{ name: "plan.md", kind: "file", hidden: false, bytes: 12, mtime: "2026-09-16T00:00:00Z" }] },
  };

  it("marks a source page with agentIds raw and strips its Memory Bridge title prefix; nothing else is raw", () => {
    const items = h.libraryItems(rawSnapshot) as Array<{ key: string; title: string; raw: boolean }>;
    const byKey = Object.fromEntries(items.map((i) => [i.key, i]));
    expect(byKey["page:sources/bridge-journal.md"]).toMatchObject({ raw: true, title: "event journal" });
    expect(byKey["page:sources/clip.md"]).toMatchObject({ raw: false, title: "Clipped article" });
    expect(byKey["page:concepts/idea.md"]).toMatchObject({ raw: false, title: "Memory Bridge (x): kept" });
    expect(byKey["fact:squad:f1"]!.raw).toBe(false);
    expect(byKey["file:plan.md"]!.raw).toBe(false);
  });

  it("leaves raw rows out of the list unless asked, then puts them last under 'Raw memory · <name>'", () => {
    const items = h.libraryItems(rawSnapshot);
    expect(h.libraryShownItems(items, false).map((i) => i.key)).not.toContain("page:sources/bridge-journal.md");
    expect(h.libraryShownItems(items, true)).toHaveLength(items.length);
    const hidden = h.libraryListGroups(items, "all", "", false);
    expect(hidden.flatMap((g) => g.items.map((i) => i.key))).not.toContain("page:sources/bridge-journal.md");
    const shown = h.libraryListGroups(items, "all", "", true);
    const last = shown[shown.length - 1]!;
    expect(last).toMatchObject({ label: "Raw memory · Orion Lead", owner: "orion-lead", raw: true });
    expect(last.items.map((i) => i.key)).toEqual(["page:sources/bridge-journal.md"]);
    expect(shown.slice(0, -1).every((g) => !g.raw)).toBe(true);
    expect(h.libraryRowMarkup(h.libraryItems(rawSnapshot)[0], null)).toContain('class="lib-row raw"');
    expect(h.libraryRowMarkup(h.libraryItems(rawSnapshot)[1], null)).toContain('class="lib-row"');
  });

  it("renders markdown with headings, lists, code, and wiki links, and escapes everything first", () => {
    const tick = String.fromCharCode(96);
    const html = h.renderMarkdown(
      ["---", "title: x", "---", "# Heading", "", "Some **bold** and *em* and " + tick + "code" + tick + " [[Shared concept]].", "", "- one", "- two", "", tick.repeat(3), "<script>alert(1)</script>", tick.repeat(3), "<img src=x onerror=alert(1)>"].join("\n"),
    );
    expect(html).not.toContain("title: x");
    expect(html).toContain("<h3>Heading</h3>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<em>em</em>");
    expect(html).toContain("<code>code</code>");
    expect(html).toContain('data-lib-open-title="Shared concept"');
    expect(html).toContain("<ul><li>one</li><li>two</li></ul>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
  });

  it("drops HTML comments (wiki markers) instead of showing them as text, even across lines", () => {
    const html = h.renderMarkdown(["## Notes", "<!-- openclaw:human:start --> <!-- openclaw:human:end -->", "", "<!-- openclaw:wiki:related:start -->", "- No related pages yet.", "<!--", "multi", "-->", "kept"].join("\n"));
    expect(html).not.toContain("openclaw:");
    expect(html).not.toContain("&lt;!--");
    expect(html).not.toContain("multi");
    expect(html).toContain("<li>No related pages yet.</li>");
    expect(html).toContain("<p>kept</p>");
  });

  it("keeps HTML comments inside fenced code, avoids sentinel collisions, and preserves non-YAML rules", () => {
    const fence = "`".repeat(3);
    const html = h.renderMarkdown(["---", "hello", "---", "", "@@CS_TOK_0@@ and \u00000\u0000 with [[Target]].", "", fence + "html", "<!-- keep me -->", fence, "", "<!-- drop me", fence + "html", "hidden", "-->", "Visible prose"].join("\n"));
    expect(html).toContain("<p>--- hello ---</p>");
    expect(html).toContain("@@CS_TOK_0@@");
    expect(html).toContain("\u00000\u0000");
    expect(html).toContain('data-lib-open-title="Target"');
    expect(html).toContain("&lt;!-- keep me --&gt;");
    expect(html).not.toContain("drop me");
    expect(html).not.toContain("hidden");
    expect(html).toContain("<p>Visible prose</p>");
  });

  it("keeps inline-code and unclosed HTML comment tokens intact and matches 4-backtick fences", () => {
    const f3 = "`".repeat(3);
    const f4 = "`".repeat(4);
    const inlineHtml = h.renderMarkdown(["Use `<!--` to start a comment.", "", "## Next", "Body.", "", "Use `<!--` and `-->` for comments.", "", "before <!-- literal"].join("\n"));
    expect(inlineHtml).toContain("<code>&lt;!--</code>");
    expect(inlineHtml).toContain("<h4>Next</h4>");
    expect(inlineHtml).toContain("<p>Body.</p>");
    expect(inlineHtml).toContain("<code>&lt;!--</code> and <code>--&gt;</code>");
    expect(inlineHtml).toContain("<p>before &lt;!-- literal</p>");
    const nested = h.renderMarkdown([f4 + "markdown", f3 + "html", "<!-- keep -->", f3, f4, "", "<!-- drop -->"].join("\n"));
    expect(nested).toContain(`<pre class="lib-code">${f3}html\n&lt;!-- keep --&gt;\n${f3}</pre>`);
    expect(nested).not.toContain("drop");
    for (const fence of [f3, "~~~"]) {
      const afterProse = h.renderMarkdown(["Literal backtick `", fence + "text", "`", "<!-- keep -->", fence].join("\n"));
      expect(afterProse).toContain('<pre class="lib-code">`\n&lt;!-- keep --&gt;</pre>');
    }
  });

  it("reader: a hint with nothing open, a fact in full, a loading and an error line, a page rendered", () => {
    const items = h.libraryItems(snapshot);
    const page = items[0];
    const fact = items[2];
    expect(h.libraryReaderMarkup(null, snapshot, null)).toContain("Pick a page, fact, or file");
    expect(h.libraryReaderMarkup(fact, snapshot, null)).toContain("release train leaves Thursday");
    expect(h.libraryReaderMarkup(fact, snapshot, null)).toContain('data-lib-tag="ops"');
    expect(h.libraryReaderMarkup(fact, snapshot, null)).toContain("#ops");
    expect(h.libraryReaderMarkup(page, snapshot, { key: "page:sources/a.md", loading: true })).toContain("Opening…");
    expect(h.libraryReaderMarkup(page, snapshot, { key: "page:sources/a.md", error: "not in vault" })).toContain("Could not open: not in vault");
    expect(h.libraryReaderMarkup(page, snapshot, { key: "page:sources/a.md", body: "# Hi" })).toContain("<h3>Hi</h3>");
    expect(h.libraryReaderMarkup(page, snapshot, { key: "page:other.md", body: "# Hi" })).toContain("Opening…");
  });

  it("rows are buttons carrying their key, and the open one is marked", () => {
    const items = h.libraryItems(snapshot);
    const row = h.libraryRowMarkup(items[0], "page:sources/a.md");
    expect(row).toContain('<button type="button" class="lib-row raw sel" data-lib-item="page:sources/a.md" data-kind="page" aria-current="true">');
    expect(h.libraryRowMarkup(items[1], "page:sources/a.md")).not.toContain("aria-current");
  });

  it("lists a clip as its own row type, under its title, searchable by site and tag", () => {
    const withClips = {
      shared: {
        files: [
          { name: "clips/2026-12-22-demo.md", kind: "file", bytes: 900, mtime: "2026-12-22T12:00:00.000Z", hidden: false, clip: { title: "Demo Clip", source: "https://example.com/guide", created: "2026-12-22T12:00:00.000Z", tags: ["research", "audio"], saved: true } },
          { name: "clips/untitled.md", kind: "file", bytes: 40, mtime: "2026-12-21T12:00:00.000Z", hidden: false, clip: { title: "", source: "https://news.example.org/a", created: "", tags: [], saved: false } },
          { name: "notes.txt", kind: "file", bytes: 12, mtime: "2026-12-20T12:00:00.000Z", hidden: false },
        ],
      },
    };
    const items = h.libraryItems(withClips) as Array<{ kind: string; key: string; title: string; sub: string; ref: string }>;
    expect(items.map((item) => [item.kind, item.title, item.sub])).toEqual([
      ["clip", "Demo Clip", "example.com · research · audio"],
      ["clip", "clips/untitled.md", "news.example.org"],
      ["file", "notes.txt", "12 bytes"],
    ]);
    expect(items[0]).toMatchObject({ key: "file:clips/2026-12-22-demo.md", ref: "clips/2026-12-22-demo.md" });
    expect(h.filterLibraryItems(items, "clip", "").map((item) => item.key)).toEqual(["file:clips/2026-12-22-demo.md", "file:clips/untitled.md"]);
    expect(h.filterLibraryItems(items, "all", "audio").map((item) => item.key)).toEqual(["file:clips/2026-12-22-demo.md"]);
    expect(h.filterLibraryItems(items, "all", "news.example").map((item) => item.key)).toEqual(["file:clips/untitled.md"]);
    expect(h.libraryRowMarkup(items[0], null)).toContain('<span class="lib-kind">clip</span><span class="lib-title">Demo Clip</span>');
  });

  it("renders a clip's selection as a block quote and an image as its text and address", () => {
    const html = h.renderMarkdown("> picked line\n> same paragraph\n>\n> second **paragraph**\n\nBody.\n\n![Chain](https://example.com/chain.png)\n\n![](media/x/a.png)");
    expect(html).toBe(
      "<blockquote><p>picked line same paragraph</p><p>second <strong>paragraph</strong></p></blockquote>" +
      "<p>Body.</p>" +
      '<p>Chain <span class="dim">(https://example.com/chain.png)</span></p>' +
      '<p>Image <span class="dim">(media/x/a.png)</span></p>',
    );
    expect(h.renderMarkdown("a > b")).toBe("<p>a &gt; b</p>");
    const wikilink = h.renderMarkdown("See [[target*bold*|*label*]] and **strong**.");
    expect(wikilink).toContain('data-lib-open-title="target*bold*"');
    expect(wikilink).toContain("><em>label</em></button>");
    expect(wikilink).toContain("<strong>strong</strong>");
  });

  it("renders a clip under the meta bar the server read, offers Send only for a note the squad did not save, and keeps <pre> for non-markdown files", () => {
    const clipItem = { key: "file:clips/2026-12-22-demo.md", kind: "clip", title: "Demo Clip", owner: "shared", ref: "clips/2026-12-22-demo.md" };
    const meta = { title: "Demo Clip", source: "https://example.com/guide", created: "2026-12-22T12:00:00.000Z", tags: ["research", "audio"], saved: true };
    const send = { to: "Sage", busy: false, sending: false, error: "", result: null };
    const html = h.libraryReaderMarkup(clipItem, snapshot, { key: clipItem.key, body: "## Summary\n\n- Cited point", clip: meta }, send);
    expect(html).toContain("<h3>Demo Clip</h3>");
    expect(html).toContain('data-copy="https://example.com/guide"');
    expect(html).toContain("Copy source URL");
    expect(html).toContain("Clipped 2026-12-22");
    expect(html).toContain(">research</span>");
    expect(html).toContain("<h4>Summary</h4>");
    expect(html).toContain("<li>Cited point</li>");
    expect(html).not.toContain("data-clip-send");

    const clipperNote = { ...meta, created: "2026-12-20", saved: false };
    const offered = h.libraryReaderMarkup(clipItem, snapshot, { key: clipItem.key, body: "Body", clip: clipperNote }, send);
    expect(offered).toContain('<button type="button" class="btn sm" data-clip-send="1">Send to Sage</button>');
    expect(offered).toContain("Clipped 2026-12-20");
    const sent = h.libraryReaderMarkup(clipItem, snapshot, { key: clipItem.key, body: "Body", clip: clipperNote }, { ...send, result: { existing: false, card: { id: "c1", member: "orion-lead" } } });
    expect(sent).toContain("Saved as a squad clip, assigned to Orion Lead");
    const failed = h.libraryReaderMarkup(clipItem, snapshot, { key: clipItem.key, body: "Body", clip: clipperNote }, { ...send, busy: true, sending: true, error: "" });
    expect(failed).toContain('data-clip-send="1" disabled>Sending…</button>');

    const page = { key: "page:Clippings/a.md", kind: "page", title: "A", owner: "squad", ref: "Clippings/a.md" };
    expect(h.libraryReaderMarkup(page, snapshot, { key: page.key, body: "Body", clip: clipperNote }, send)).toContain("Send to Sage");

    const plain = h.libraryReaderMarkup({ ...clipItem, kind: "file" }, snapshot, { key: clipItem.key, body: "# Notes" }, send);
    expect(plain).not.toContain("lib-meta-bar");
    expect(plain).toContain("<h3>Notes</h3>");

    const txtItem = { key: "file:notes.txt", kind: "file", title: "notes.txt", owner: "shared", ref: "notes.txt" };
    const txtHtml = h.libraryReaderMarkup(txtItem, snapshot, { key: txtItem.key, body: "# Not markdown" });
    expect(txtHtml).toContain('<pre class="lib-code"># Not markdown</pre>');
  });

  it("renders ClawClip onboarding details and quick-clip form targeting the librarian when open", () => {
    const body =
      "return { libClipDrawerMarkup: libClipDrawerMarkup };";
    const closed = tabFn("state", "SNAPSHOT", "displayNameOf", body)(
      { libClipOpen: false },
      { squad: { id: "lab" }, members: [], manifest: { coordinator: { id: "lab-lead" } } },
      (id: string) => id,
    ) as { libClipDrawerMarkup: () => string };
    expect(closed.libClipDrawerMarkup()).toBe("");
    const fn = tabFn("state", "SNAPSHOT", "displayNameOf", body)(
      { libClipOpen: true, libClip: { url: "", title: "", tags: "", markdown: "", ingest: true, busy: false, result: { relPath: "clips/a.md", fileKey: "file:clips/a.md", card: { id: "c1", member: "lab-librarian" } }, error: "" } },
      { squad: { id: "lab" }, members: [{ id: "lab-lead", role: "director" }, { id: "lab-librarian", role: "Librarian" }], manifest: { coordinator: { id: "lab-lead" } } },
      (id: string) => (id === "lab-librarian" ? "Sage" : id),
    ) as { libClipDrawerMarkup: () => string };
    const html = fn.libClipDrawerMarkup();
    expect(html).toContain("ClawClip &amp; quick clip");
    expect(html).toContain("/plugins/clawsquads/clip");
    expect(html).toContain("Assign ingest card to Sage");
    expect(html).toContain('data-clip-sample="1"');
    expect(html).toContain('data-clip-open="file:clips/a.md"');
    expect(html).toContain("clips/a.md");
    expect(html).toContain("Load <code>clawclip/</code> unpacked");
  });

  it("names the installed extension folder in the ClawClip setup", () => {
    const body =
      "return { libClipDrawerMarkup: libClipDrawerMarkup };";
    const fn = tabFn("state", "SNAPSHOT", "displayNameOf", body)(
      { libClipOpen: true, library: { clipExtensionDir: "/opt/openclaw/extensions/clawsquads/clawclip" } },
      { squad: { id: "lab" }, members: [], manifest: { coordinator: { id: "lab-lead" } } },
      (id: string) => id,
    ) as { libClipDrawerMarkup: () => string };
    const html = fn.libClipDrawerMarkup();
    expect(html).toContain("Load the extension folder unpacked");
    expect(html).toContain('<span>Extension folder</span><code title="/opt/openclaw/extensions/clawsquads/clawclip">/opt/openclaw/extensions/clawsquads/clawclip</code><button type="button" class="btn ghost sm" data-copy="/opt/openclaw/extensions/clawsquads/clawclip">Copy</button>');
  });

  it("finds a newly saved clip before the library snapshot includes it", () => {
    const saved = { fileKey: "file:clips/a.md", relPath: "clips/a.md" };
    const selectItem = tabFn("state", "return librarySelectedItem;")({ librarySel: saved.fileKey, libClip: { result: saved } });
    expect(selectItem([])).toMatchObject({ key: saved.fileKey, kind: "clip", ref: saved.relPath });
  });

  it("does not hijack '/' inside Library inputs/textareas, while '/' outside inputs focuses search", () => {
    const scope = loadTab({ state: { view: "#library" } });
    const doc = scope.document as unknown as Document;
    const view = doc.createElement("section");
    view.id = "view-library";
    const search = doc.createElement("input");
    search.setAttribute("data-lib-search", "1");
    const focusSpy = vi.spyOn(search, "focus");
    const urlInput = doc.createElement("input");
    urlInput.setAttribute("data-clip-field", "url");
    const mdArea = doc.createElement("textarea");
    mdArea.setAttribute("data-clip-field", "markdown");
    const pathInput = doc.createElement("input");
    pathInput.setAttribute("data-f", "libraryPath");
    view.append(search, urlInput, mdArea, pathInput);
    doc.body.append(view);
    for (const el of [urlInput, mdArea, pathInput]) {
      const ev = new scope.Event("keydown", { bubbles: true, cancelable: true }) as unknown as KeyboardEvent;
      Object.defineProperty(ev, "key", { value: "/" });
      el.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(false);
      expect(focusSpy).not.toHaveBeenCalled();
    }
    const ev = new scope.Event("keydown", { bubbles: true, cancelable: true }) as unknown as KeyboardEvent;
    Object.defineProperty(ev, "key", { value: "/" });
    doc.body.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(focusSpy).toHaveBeenCalledTimes(1);
  });
});

