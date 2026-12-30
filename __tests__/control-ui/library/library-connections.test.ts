import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";

import { loadTab } from "../../helpers/tab-script.js";

function makeLibrarySnapshot(overrides: Record<string, unknown> = {}) {
  return {
    at: 1000,
    squad: "career-ops",
    memoryAdapter: "knowledge",
    tags: [{ tag: "research", count: 1 }],
    backlinks: {},
    memory: {
      dir: "/data/memory/career-ops",
      scopes: [
        {
          label: "squad",
          scope: {},
          facts: [
            { id: "f1", text: "Fact one", tags: ["research"], adopted: true },
            { id: "f2", text: "Fact two", tags: [], adopted: true },
            { id: "f3", text: "Fact three", tags: [], adopted: true },
          ],
        },
      ],
    },
    shared: {
      dir: "/data/shared/career-ops",
      files: [
        {
          name: "clips/guide.md",
          path: "/data/shared/career-ops/clips/guide.md",
          kind: "file",
          bytes: 120,
          mtime: "2026-12-29T00:00:00.000Z",
          hidden: false,
          clip: { source: "https://example.com", title: "Guide", tags: ["research"], saved: true },
        },
      ],
      clips: { shown: 1, total: 1 },
    },
    wiki: { ok: false, reason: "memory-wiki plugin is not enabled" },
    space: { bodies: [] },
    ...overrides,
  };
}

type LibraryTab = ReturnType<typeof loadTab> & {
  renderLibrary: () => string;
  libraryConnectionsModel: (snapshot: unknown) => Array<{
    id: string;
    name: string;
    status: string;
    statusLabel: string;
    path: string;
    countLabel: string;
    action: { label: string; attrs: string } | null;
  }>;
};

function loadLibraryTab(library: Record<string, unknown>, stateOverrides: Record<string, unknown> = {}): LibraryTab {
  return loadTab({
    SNAPSHOT: {
      nonce: "n1",
      configured: true,
      squad: { id: "career-ops", name: "Career Ops" },
      manifest: { id: "career-ops", coordinator: { id: "margaret" }, specialists: [], ephemerals: [] },
      members: [{ id: "margaret", tier: "coordinator", identity: { name: "Margaret" } }],
      ephemerals: [],
    },
    state: {
      library,
      libraryMap: true,
      libraryType: "all",
      libraryQuery: "",
      libraryRaw: false,
      libraryConnectionsOpen: false,
      live: { knowledge: { enabled: false, memorySlot: null, store: null, missing: [] } },
      inference: { library: { vaultPath: "/data/wiki", source: "default", enabled: false, exists: false, scope: "global" } },
      ...stateOverrides,
    },
  }) as unknown as LibraryTab;
}

describe("Library connection status and Connections panel", () => {
  it("hides the empty-state setup panel and shows truthful pills when items already exist", () => {
    const tab = loadLibraryTab(makeLibrarySnapshot());
    const html = tab.renderLibrary();
    const { document } = parseHTML(html);

    expect(html).not.toContain("Give the squad a library");
    expect(html).not.toContain("Adapter: OpenClaw Knowledge");
    expect(html).toContain("Local folder");
    expect(html).toContain("Knowledge: off");
    expect(html).toContain("Wiki: not set up");
    expect(html).toContain("0 pages · 3 facts · 1 clips · 0 files · 1 tags");
    expect(document.querySelector('[data-lib-connections="1"]')?.textContent).toBe("Connections (2/4)");
    expect(document.querySelector(".lib-connections")).toBeNull();
  });

  it("keeps the setup panel when the library is genuinely empty without mislabeling Knowledge as active", () => {
    const empty = makeLibrarySnapshot({
      tags: [],
      memory: { dir: "/data/memory/career-ops", scopes: [{ label: "squad", scope: {}, facts: [] }] },
      shared: { dir: "/data/shared/career-ops", files: [], clips: { shown: 0, total: 0 } },
    });
    const tab = loadLibraryTab(empty);
    const html = tab.renderLibrary();

    expect(html).toContain("Give the squad a library");
    expect(html).toContain("Set up on Knowledge");
    expect(html).toContain("Use a wiki folder");
    expect(html).not.toContain("Adapter: OpenClaw Knowledge");
    expect(html).toContain("Knowledge: off");
  });

  it("renders all 4 sources with paths, copy buttons, counts, and inline setup inside Connections", () => {
    const tab = loadLibraryTab(makeLibrarySnapshot(), {
      libraryConnectionsOpen: true,
      libSetup: { choice: "knowledge", mode: null, switchMemory: false, plan: null, planning: false, busy: false, done: false, errors: null },
    });
    const html = tab.renderLibrary();
    const { document } = parseHTML(html);

    expect(document.querySelectorAll(".lib-conn-row")).toHaveLength(4);
    expect(document.querySelector('[data-conn-id="memory"]')?.textContent).toContain("/data/memory/career-ops");
    expect(document.querySelector('[data-conn-id="memory"]')?.textContent).toContain("3 facts");
    expect(document.querySelector('[data-conn-id="shared"]')?.textContent).toContain("/data/shared/career-ops");
    expect(document.querySelector('[data-conn-id="shared"]')?.textContent).toContain("1 clip · 0 files");
    expect(document.querySelector('[data-conn-id="knowledge"] [data-libsetup-choice="knowledge"]')?.textContent).toBe("Set up on Knowledge");
    expect(document.querySelector('[data-conn-id="wiki"] [data-libsetup-choice="wiki"]')?.textContent).toBe("Use a wiki folder");
    expect(document.querySelectorAll('.lib-connections [data-copy]').length).toBeGreaterThanOrEqual(2);
    expect(document.querySelector(".lib-conn-setup")?.textContent).toContain("Set up OpenClaw Knowledge");
    expect(document.querySelector(".lib-conn-setup")?.textContent).toContain("One shared library for the team");
  });

  it("shows OpenClaw Knowledge as connected with store label when enabled", () => {
    const tab = loadLibraryTab(makeLibrarySnapshot(), {
      live: { knowledge: { enabled: true, memorySlot: "knowledge", store: { key: "k", label: "Career Ops Library", members: ["margaret"] }, missing: [] } },
      inference: { library: { vaultPath: "/data/wiki", source: "config", enabled: true, exists: true, scope: "global" } },
    });
    const html = tab.renderLibrary();
    const { document } = parseHTML(html);

    expect(html).toContain("OpenClaw Knowledge · Connected: Career Ops Library");
    expect(html).toContain("Wiki · Connected");
    expect(document.querySelector('[data-lib-connections="1"]')?.textContent).toBe("Connections (4/4)");
  });

  it("shows Obsidian Vault connected status and omits OpenClaw Knowledge when using obsidian-vault", () => {
    const obsidian = makeLibrarySnapshot({
      memoryAdapter: "obsidian-vault",
      vaultPath: "/Users/test/Vault",
      wiki: { ok: true, data: { vaultPath: "/Users/test/Vault", scope: "global", mode: "obsidian", pages: [{ id: "p1", path: "home.md", title: "Home", kind: "source", agentIds: [], sourceIds: [], links: [] }], total: 1, shown: 1, skipped: 0, agents: {} } },
    });
    const tab = loadLibraryTab(obsidian, { libraryConnectionsOpen: true });
    const html = tab.renderLibrary();
    const { document } = parseHTML(html);

    expect(html).toContain("Obsidian Vault · Connected");
    expect(document.querySelector('[data-conn-id="knowledge"]')).toBeNull();
    expect(document.querySelector('[data-conn-id="obsidian"]')?.textContent).toContain("/Users/test/Vault");
    expect(document.querySelector('[data-conn-id="obsidian"] [data-goto="/node=squad"]')?.textContent).toBe("Squad settings");
    expect(document.querySelector('[data-lib-connections="1"]')?.textContent).toBe("Connections (3/3)");
  });
});
