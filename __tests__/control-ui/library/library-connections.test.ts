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
    expect(html).not.toContain("Where the squad's memory lives");
    expect(html).not.toContain("libclip-grid");
    expect(html).toContain("Local folder");
    expect(html).toContain("Knowledge: off");
    expect(html).toContain("Wiki: not created yet");
    expect(html).toContain("0 pages · 3 facts · 1 clips · 0 files · 1 tags");
    expect(document.querySelector('[data-lib-clip-toggle="1"]')?.textContent).toBe("Quick clip");
    expect(document.querySelector('[data-lib-connections="1"]')?.textContent).toBe("Connections (2/4)");
    expect(document.querySelector(".lib-connections")).toBeNull();
    expect(document.querySelector(".lib-clip-panel")).toBeNull();
  });

  it("hides stale snapshot.vaultPath pill when Wiki is not connected", () => {
    const tab = loadLibraryTab(makeLibrarySnapshot({ vaultPath: "/Volumes/MIRZA/.openclaw/teams/development" }));
    const html = tab.renderLibrary();
    const { document } = parseHTML(html);

    expect(html).toContain("Wiki: not created yet");
    expect(document.querySelector(".lib-vault-pill")).toBeNull();
    expect(document.querySelector(".lib-status-bar")?.textContent).not.toContain("/Volumes/MIRZA/.openclaw/teams/development");
  });

  it("keeps the setup panel when the library is genuinely empty with squad-scoped setup first", () => {
    const empty = makeLibrarySnapshot({
      tags: [],
      memory: { dir: "/data/memory/career-ops", scopes: [{ label: "squad", scope: {}, facts: [] }] },
      shared: { dir: "/data/shared/career-ops", files: [], clips: { shown: 0, total: 0 } },
    });
    const tab = loadLibraryTab(empty);
    const html = tab.renderLibrary();

    expect(html).toContain("Give the squad a library");
    expect(html).toContain("Configure squad memory");
    expect(html).toContain("Set up host Knowledge");
    expect(html).toContain("Use host wiki folder");
    expect(html).not.toContain("Adapter: OpenClaw Knowledge");
    expect(html).toContain("Knowledge: off");
  });

  it("separates This squad from read-only Host-wide OpenClaw services with a closed Advanced config disclosure", () => {
    const tab = loadLibraryTab(makeLibrarySnapshot(), {
      libraryConnectionsOpen: true,
    });
    const html = tab.renderLibrary();
    const { document } = parseHTML(html);

    expect(document.querySelectorAll(".lib-conn-row")).toHaveLength(4);
    const squadSection = document.querySelector('[data-conn-section="squad"]');
    const hostSection = document.querySelector('[data-conn-section="host"]');
    expect(squadSection).not.toBeNull();
    expect(hostSection).not.toBeNull();
    expect(squadSection?.querySelector('[data-goto="/node=squad"]')?.textContent).toBe("Squad memory settings");
    expect(squadSection?.querySelector('[data-conn-id="memory"]')?.textContent).toContain("/data/memory/career-ops");
    expect(squadSection?.querySelector('[data-conn-id="memory"]')?.textContent).toContain("3 facts");
    expect(squadSection?.querySelector('[data-conn-id="shared"]')?.textContent).toContain("/data/shared/career-ops");
    expect(squadSection?.querySelector('[data-conn-id="shared"]')?.textContent).toContain("1 clip · 0 files");
    expect(document.querySelectorAll('.lib-connections [data-copy]').length).toBeGreaterThanOrEqual(2);

    // Host rows are read-only outside the closed Advanced disclosure.
    expect(hostSection?.textContent).toContain("Host-wide OpenClaw services");
    expect(hostSection?.querySelector(".lib-scope-badge.host")?.textContent).toBe("Host-wide");
    expect(hostSection?.querySelector('[data-conn-id="knowledge"] [data-libsetup-choice]')).toBeNull();
    expect(hostSection?.querySelector('[data-conn-id="wiki"] [data-libsetup-choice]')).toBeNull();
    expect(hostSection?.querySelector('[data-conn-id="knowledge"]')?.textContent).toContain("Off on host");
    expect(hostSection?.querySelector('[data-conn-id="wiki"]')?.textContent).toContain("Not created yet");
    const adv = hostSection?.querySelector("details.lib-host-advanced");
    expect(adv).not.toBeNull();
    expect(adv?.hasAttribute("open")).toBe(false);
    expect(adv?.querySelector(".lib-host-warning")?.textContent).toContain("ALL squads and agents on this host");
    expect(adv?.querySelector('[data-libsetup-choice="knowledge"]')?.textContent).toBe("Configure host Knowledge");
    expect(adv?.querySelector('[data-libsetup-choice="wiki"]')?.textContent).toBe("Configure host memory-wiki");
  });

  it("opens the Advanced disclosure when a host-wide configurator is explicitly chosen", () => {
    const tab = loadLibraryTab(makeLibrarySnapshot(), {
      libraryConnectionsOpen: true,
      libSetup: { choice: "knowledge", mode: null, switchMemory: false, plan: null, planning: false, busy: false, done: false, errors: null },
    });
    const html = tab.renderLibrary();
    const { document } = parseHTML(html);
    const adv = document.querySelector("details.lib-host-advanced");
    expect(adv?.hasAttribute("open")).toBe(true);
    expect(adv?.querySelector(".lib-conn-setup")?.textContent).toContain("Configure host-wide Knowledge");
    expect(adv?.querySelector(".lib-conn-setup")?.textContent).toContain("One shared library for the team");
  });

  it("renders Quick clip panel only when state.libClipOpen is true", () => {
    const closed = parseHTML(loadLibraryTab(makeLibrarySnapshot()).renderLibrary()).document;
    expect(closed.querySelector(".lib-clip-panel")).toBeNull();

    const open = parseHTML(loadLibraryTab(makeLibrarySnapshot(), { libClipOpen: true }).renderLibrary()).document;
    expect(open.querySelector(".lib-clip-panel")).not.toBeNull();
    expect(open.querySelector('[data-lib-clip-toggle="1"]')?.getAttribute("aria-expanded")).toBe("true");
    expect(open.querySelector(".lib-clip-panel [data-clip-submit]")?.textContent).toBe("Clip to library");
  });

  it("shows OpenClaw Knowledge and Wiki as connected with host vault path when both are enabled", () => {
    const tab = loadLibraryTab(makeLibrarySnapshot(), {
      live: { knowledge: { enabled: true, memorySlot: "knowledge", store: { key: "k", label: "Career Ops Library", members: ["margaret"] }, missing: [] } },
      inference: { library: { vaultPath: "/data/wiki", source: "config", enabled: true, exists: true, scope: "global" } },
    });
    const html = tab.renderLibrary();
    const { document } = parseHTML(html);

    expect(html).toContain("OpenClaw Knowledge · Connected: Career Ops Library");
    expect(html).toContain("Wiki · Connected");
    expect(document.querySelector(".lib-vault-pill")?.textContent).toBe("/data/wiki");
    expect(document.querySelector('[data-lib-connections="1"]')?.textContent).toBe("Connections (4/4)");
  });

  it("shows Obsidian Vault connected status and omits Host-wide section when using obsidian-vault", () => {
    const obsidian = makeLibrarySnapshot({
      memoryAdapter: "obsidian-vault",
      vaultPath: "/Users/test/Vault",
      wiki: { ok: true, data: { vaultPath: "/Users/test/Vault", scope: "global", mode: "obsidian", pages: [{ id: "p1", path: "home.md", title: "Home", kind: "source", agentIds: [], sourceIds: [], links: [] }], total: 1, shown: 1, skipped: 0, agents: {} } },
    });
    const tab = loadLibraryTab(obsidian, { libraryConnectionsOpen: true });
    const html = tab.renderLibrary();
    const { document } = parseHTML(html);

    expect(html).toContain("Obsidian Vault · Connected");
    expect(document.querySelector(".lib-vault-pill")?.textContent).toBe("/Users/test/Vault");
    expect(document.querySelector('[data-conn-section="host"]')).toBeNull();
    expect(document.querySelector('[data-conn-id="knowledge"]')).toBeNull();
    expect(document.querySelector('[data-conn-id="obsidian"]')?.textContent).toContain("/Users/test/Vault");
    expect(document.querySelector('[data-conn-id="obsidian"] [data-goto="/node=squad"]')?.textContent).toBe("Squad settings");
    expect(document.querySelector('[data-lib-connections="1"]')?.textContent).toBe("Connections (3/3)");
  });
});
