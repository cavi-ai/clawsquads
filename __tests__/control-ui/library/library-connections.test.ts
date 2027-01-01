import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";

import { loadTab } from "../../helpers/tab-script.js";

function makeLibrarySnapshot(overrides: Record<string, unknown> = {}) {
  return {
    at: 1000,
    squad: "alpha-squad",
    memoryAdapter: "knowledge",
    tags: [{ tag: "research", count: 1 }],
    backlinks: {},
    memory: {
      dir: "/data/memory/alpha-squad",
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
      dir: "/data/shared/alpha-squad",
      files: [
        {
          name: "clips/guide.md",
          path: "/data/shared/alpha-squad/clips/guide.md",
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
      squad: { id: "alpha-squad", name: "Alpha Squad" },
      manifest: { id: "alpha-squad", coordinator: { id: "lead" }, specialists: [], ephemerals: [] },
      members: [{ id: "lead", tier: "coordinator", identity: { name: "Lead" } }],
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
    const tab = loadLibraryTab(makeLibrarySnapshot({ vaultPath: "/data/stale/vault" }));
    const html = tab.renderLibrary();
    const { document } = parseHTML(html);

    expect(html).toContain("Wiki: not created yet");
    expect(document.querySelector(".lib-vault-pill")).toBeNull();
    expect(document.querySelector(".lib-status-bar")?.textContent).not.toContain("/data/stale/vault");
  });

  it("keeps the setup panel when the library is genuinely empty with squad-scoped setup first", () => {
    const empty = makeLibrarySnapshot({
      tags: [],
      memory: { dir: "/data/memory/alpha-squad", scopes: [{ label: "squad", scope: {}, facts: [] }] },
      shared: { dir: "/data/shared/alpha-squad", files: [], clips: { shown: 0, total: 0 } },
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
    expect(squadSection?.querySelector('[data-conn-id="memory"]')?.textContent).toContain("/data/memory/alpha-squad");
    expect(squadSection?.querySelector('[data-conn-id="memory"]')?.textContent).toContain("3 facts");
    expect(squadSection?.querySelector('[data-conn-id="shared"]')?.textContent).toContain("/data/shared/alpha-squad");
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

  it("does not treat a shared directory as a saved file", () => {
    const tab = loadLibraryTab(makeLibrarySnapshot({
      memory: { scopes: [] },
      shared: { files: [{ name: "notes", kind: "dir", hidden: false }] },
    }), { libraryConnectionsOpen: true });
    const { document } = parseHTML(tab.renderLibrary());

    expect(document.querySelector(".libsetup h2")?.textContent).toBe("Give the squad a library");
    expect(document.querySelector('[data-conn-id="shared"]')?.textContent).toContain("0 clips · 0 files");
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
    expect(adv?.querySelector(".lib-conn-setup")?.textContent).toContain("One shared library for standing agents");
    expect(adv?.querySelector(".lib-conn-setup")?.textContent).toContain("One library per standing agent");
    expect(adv?.querySelector(".lib-conn-setup")?.textContent).toContain("ephemeral profiles do not get Knowledge stores");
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
    const tab = loadLibraryTab(makeLibrarySnapshot({
      wiki: { ok: true, data: { vaultPath: "/data/wiki", scope: "global", pages: [], total: 0 } },
    }), {
      live: { knowledge: { enabled: true, memorySlot: "knowledge", store: { key: "k", label: "Alpha Squad Library", members: ["lead"] }, missing: [] } },
      inference: { library: { vaultPath: "/data/wiki", source: "config", enabled: true, exists: true, scope: "global" } },
    });
    const html = tab.renderLibrary();
    const { document } = parseHTML(html);

    expect(html).toContain("OpenClaw Knowledge · Connected: Alpha Squad Library");
    expect(html).toContain("Wiki · Connected");
    expect(document.querySelector(".lib-vault-pill")?.textContent).toBe("/data/wiki");
    expect(document.querySelector('[data-lib-connections="1"]')?.textContent).toBe("Connections (4/4)");
  });

  it.each([
    { store: { key: "k", label: "Team Library", members: ["lead"] }, missing: ["editor"], isolated: false, label: "Partial squad access" },
    { store: { key: "k", label: "Team Library", members: [] }, missing: ["lead"], isolated: false, label: "No squad access" },
    { store: null, missing: ["lead"], isolated: false, label: "No squad store" },
    { store: null, missing: ["lead"], isolated: true, label: "Individual libraries" },
  ])("shows $label and keeps Knowledge configuration under Advanced", ({ label, ...knowledge }) => {
    const tab = loadLibraryTab(makeLibrarySnapshot(), {
      live: { knowledge: { enabled: true, memorySlot: "knowledge", ...knowledge } },
      libraryConnectionsOpen: true,
    });
    const { document } = parseHTML(tab.renderLibrary());

    expect(document.querySelector(".lib-status-bar")?.textContent).toContain("OpenClaw Knowledge · " + label);
    expect(document.querySelector('[data-conn-id="knowledge"]')?.textContent).toContain(label);
    expect(document.querySelector('.lib-host-advanced [data-libsetup-choice="knowledge"]')).not.toBeNull();
    expect(document.querySelector('[data-lib-connections="1"]')?.textContent).toBe("Connections (2/4)");
  });

  it("shows Wiki as unavailable when the configured vault cannot be read", () => {
    const tab = loadLibraryTab(makeLibrarySnapshot({ wiki: { ok: false, reason: "No member vaults could be read" } }), {
      inference: { library: { vaultPath: "/data/wiki", source: "config", enabled: true, exists: true, scope: "agent" } },
      libraryConnectionsOpen: true,
    });
    const { document } = parseHTML(tab.renderLibrary());

    expect(document.querySelector(".lib-status-bar")?.textContent).toContain("Wiki: unavailable");
    expect(document.querySelector('[data-conn-id="wiki"]')?.textContent).toContain("No member vaults could be read");
    expect(document.querySelector(".lib-vault-pill")).toBeNull();
    expect(document.querySelector('[data-lib-connections="1"]')?.textContent).toBe("Connections (2/4)");
  });

  it("mounts one Wiki path editor in Advanced", () => {
    const tab = loadLibraryTab(makeLibrarySnapshot(), {
      libraryConnectionsOpen: true,
      libSetup: { choice: "wiki", inConnections: true },
      infer: { editing: { libraryPath: true }, values: { libraryPath: "/data/new-vault" } },
    });
    const { document } = parseHTML(tab.renderLibrary());

    expect(document.querySelectorAll('[data-f="libraryPath"]')).toHaveLength(1);
    expect(document.querySelector('.lib-host-advanced .lib-conn-setup [data-f="libraryPath"]')?.getAttribute("value")).toBe("/data/new-vault");
  });

  it("keeps Knowledge preview and retry in Advanced after collapsing Connections during setup", async () => {
    const tab = loadLibraryTab(makeLibrarySnapshot());
    const root = tab.document.createElement("div") as HTMLElement;
    tab.document.body.append(root);
    tab.render = () => { root.innerHTML = tab.renderLibrary(); };
    tab.render();
    const plan = { changes: [], refusals: [], review: { target: "alpha-squad", changes: "configure" } };
    const result = Promise.withResolvers<{ ok: boolean; errors: string[] }>();
    tab.post = async (_path: string, body: { args: { confirm: boolean } }) => body.args.confirm ? result.promise : { ok: true, plan };
    const click = (selector: string) => root.querySelector<HTMLElement>(selector)!.click();
    const toggle = '.lib-status-bar [data-lib-connections]';

    click(toggle);
    click('.lib-host-advanced [data-libsetup-choice="knowledge"]');
    root.querySelector('[data-libsetup-mode="team"]')!.dispatchEvent(new tab.Event("change", { bubbles: true }));
    await new Promise<void>((resolve) => setImmediate(resolve));
    const previewStayedInline = !!root.querySelector(".lib-host-advanced .lib-conn-setup [data-libsetup-run]");
    const run = tab.libSetupRun();
    click('.lib-connections [data-lib-connections]');
    expect(root.querySelector(".lib-connections")).toBeNull();
    tab.state.live.knowledge = { enabled: true, store: { label: "Team Library", members: ["lead"] }, missing: [], isolated: false };
    result.resolve({ ok: false, errors: ["Guide card delivery failed"] });
    await run;
    click(toggle);

    expect(previewStayedInline).toBe(true);
    expect(root.querySelector(".libsetup")).toBeNull();
    expect(root.querySelector(".lib-host-advanced[open] .lib-conn-setup")?.textContent).toContain("Guide card delivery failed");
    expect(root.querySelector(".lib-conn-setup [data-libsetup-run]")?.textContent).toBe("Retry setup");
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

  it("explains that Knowledge stores apply only to standing agents and exclude ephemerals", () => {
    const shared = loadLibraryTab(makeLibrarySnapshot(), {
      libraryConnectionsOpen: true,
      live: { knowledge: { enabled: true, memorySlot: "knowledge", store: { key: "k", label: "Crew Library", members: ["lead", "builder"] }, missing: [] } },
      libSetup: { choice: "knowledge", mode: "team", switchMemory: false, plan: { changes: [{ path: "plugins.entries.knowledge.config.stores.squad-alpha", after: { label: "Alpha Library", agents: ["lead", "builder"] } }], refusals: [] }, planning: false, busy: false, done: false, errors: null },
    });
    const sharedHtml = shared.renderLibrary();
    expect(sharedHtml).toContain("Crew Library · 2 standing agents (ephemerals excluded)");
    expect(sharedHtml).toContain("Crew Library · 2 standing agents");
    expect(sharedHtml).toContain("Create the library “Alpha Library” for 2 standing agents.");

    const isolated = loadLibraryTab(makeLibrarySnapshot(), {
      libraryConnectionsOpen: true,
      live: { knowledge: { enabled: true, memorySlot: "knowledge", store: null, isolated: true, missing: [] } },
    });
    const isolatedDoc = parseHTML(isolated.renderLibrary()).document;
    expect(isolatedDoc.querySelector('[data-conn-id="knowledge"]')?.textContent).toContain(
      "Each standing agent (coordinator and specialists) has its own Knowledge store; ephemeral profiles do not.",
    );
  });
});
