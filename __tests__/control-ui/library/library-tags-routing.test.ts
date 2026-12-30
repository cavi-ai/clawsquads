import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";

import { loadTab, type TabScope } from "../../helpers/tab-script.js";

const library = {
  wiki: {
    ok: true,
    data: {
      shown: 2, total: 2,
      pages: [
        { path: "audio.md", title: "Audio notes", kind: "concept", agentIds: [], tags: ["research"], updatedAt: "2026-01-02T00:00:00Z" },
        { path: "misc.md", title: "Misc", kind: "concept", agentIds: [], tags: ["other"], updatedAt: "2026-01-01T00:00:00Z" },
      ],
    },
  },
  memory: {
    scopes: [{ label: "squad", facts: [{ id: "f1", text: "Mixing uses -14 LUFS", tags: ["research"] }, { id: "f2", text: "Untagged fact" }] }],
  },
  shared: {
    files: [
      { name: "clips/2026-01-01-a.md", kind: "file", bytes: 10, mtime: "2026-01-01T00:00:00Z", hidden: false, clip: { title: "Loudness guide", source: "https://site.test/a", tags: ["research"] } },
      { name: "clips/2026-01-01-b.md", kind: "file", bytes: 10, mtime: "2026-01-01T00:00:00Z", hidden: false, clip: { title: "Unrelated clip", source: "https://site.test/b", tags: ["cooking"] } },
      { name: "LIBRARY.md", kind: "file", bytes: 10, mtime: "2026-01-01T00:00:00Z", hidden: false },
    ],
  },
  tags: [{ tag: "research", count: 3 }],
};

function libraryTab(state: Record<string, unknown> = {}): TabScope {
  const tab = loadTab({
    SNAPSHOT: { configured: true, nonce: "n", readToken: "t", squad: { id: "alpha", name: "Alpha" }, manifest: { id: "alpha" }, members: [], ephemerals: [], squads: [] },
  });
  Object.assign(tab.state, { view: "#library", library, ...state });
  return tab;
}

function rows(html: string) {
  const { document } = parseHTML("<div>" + html + "</div>");
  return [...document.querySelectorAll(".lib-list [data-lib-item]")].map((row) => [row.getAttribute("data-kind"), row.querySelector(".lib-title")?.textContent]);
}

describe("library tags", () => {
  it("gives every row a tag list, empty for a plain file", () => {
    const tab = libraryTab();
    const items = tab.libraryItems(library) as Array<{ kind: string; title: string; tags: string[] }>;
    expect(items.map((item) => [item.kind, item.title, item.tags])).toEqual([
      ["page", "Audio notes", ["research"]],
      ["page", "Misc", ["other"]],
      ["fact", "Mixing uses -14 LUFS", ["research"]],
      ["fact", "Untagged fact", []],
      ["clip", "Loudness guide", ["research"]],
      ["clip", "Unrelated clip", ["cooking"]],
      ["file", "LIBRARY.md", []],
    ]);
  });

  it("filters pages, facts and clips by one tag alike", () => {
    const tagged = rows(libraryTab({ libraryTag: "research" }).renderLibrary());
    expect(tagged.sort()).toEqual([["clip", "Loudness guide"], ["fact", "Mixing uses -14 LUFS"], ["page", "Audio notes"]]);
    expect(rows(libraryTab({ libraryTag: "cooking" }).renderLibrary())).toEqual([["clip", "Unrelated clip"]]);
    expect(rows(libraryTab().renderLibrary())).toHaveLength(7);
  });
});

describe("library defaults", () => {
  it("opens on the list and reader, and shows the map only once it is turned on", () => {
    const tab = libraryTab();
    expect(tab.libraryMapOn()).toBe(false);
    expect(tab.renderLibrary()).not.toContain('id="lib-space"');
    tab.state.libraryMap = true;
    expect(tab.libraryMapOn()).toBe(true);
    expect(tab.renderLibrary()).toContain('id="lib-space"');
  });
});

describe("librarySelect", () => {
  it("keeps the workflow pick and job in the hash it writes", () => {
    const tab = libraryTab({ wf: "pipeline", jobRef: "j1.scan" });
    const written: string[] = [];
    tab.history = { replaceState: (_s: unknown, _t: string, url: string) => { written.push(url); tab.location.hash = url; } };
    tab.renderLibraryRail = () => {};
    tab.librarySelect("member:atlas");
    expect(written).toEqual(["#library/lib=member%3Aatlas&wf=pipeline&job=j1.scan"]);
    expect(tab.state).toMatchObject({ view: "#library", libraryNode: "member:atlas", wf: "pipeline", jobRef: "j1.scan" });
  });
});
