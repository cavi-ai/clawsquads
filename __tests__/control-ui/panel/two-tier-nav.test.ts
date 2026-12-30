import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";

import { renderPanelHtml } from "../../../src/control-ui/panel/panel-html.js";
import { workshopMarkup } from "../../../src/control-ui/data/views/workshop-view.js";
import { workshopItems } from "../../../src/workshop/workshop-items.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";
import type { PanelSnapshot } from "../../../src/control-ui/panel/panel-data.js";
import { loadTab } from "../../helpers/tab-script.js";

function loadConfiguredTab(snapshot: PanelSnapshot, overrides: Record<string, unknown> = {}) {
  const location = {
    pathname: "/plugins/clawsquads/panel", search: "", hash: "",
    href: "http://gateway.test/plugins/clawsquads/panel", origin: "http://gateway.test",
    reload() {}, assign() {}, replace() {},
  };
  const history = {
    replaceState(_s: unknown, _t: string, url?: string) {
      if (typeof url === "string") {
        const idx = url.indexOf("#");
        location.hash = idx >= 0 ? url.slice(idx) : "";
      }
    },
    pushState() {}, back() {},
  };
  const tab = loadTab({ SNAPSHOT: snapshot, location, history, ...overrides });
  tab.document.body.innerHTML = parseHTML(renderPanelHtml(snapshot)).document.body.innerHTML;
  return tab;
}

function makeManifest(extra: Record<string, unknown> = {}): SquadManifest {
  const res = parseSquadManifest({
    schemaVersion: 1,
    id: "media",
    name: "Media",
    sharedDir: "/s/shared",
    privateRoot: "/s/private",
    coordinator: { id: "atlas", role: "producer" },
    specialists: [
      { id: "nova", role: "video", domain: "video", sharedWith: ["dev", "*"] },
      { id: "sora", role: "audio", domain: "audio" },
    ],
    sharedMembers: [
      { id: "scout", homeSquad: "shared-services", role: "research", domain: "research" },
    ],
    ephemerals: [
      { id: "cut-clip", purpose: "Cut short clips", owner: "nova" },
      { id: "mix-audio", purpose: "Mix audio tracks", owner: "sora" },
    ],
    ...extra,
  });
  if (!res.ok) throw new Error(res.errors.join("; "));
  return res.manifest;
}

function makeSnapshot(over: Record<string, unknown> = {}): PanelSnapshot {
  const manifest = makeManifest();
  return {
    configured: true,
    manifestPath: "/s/squad.json",
    manifest,
    squads: [{ id: "media", name: "Media" }],
    squadsDir: "/s",
    presets: [],
    team: { name: "Media" },
    squad: { id: "media", name: "Media", sharedDir: "/s/shared", sharedMount: "/squad", sharedState: "present", sandboxEnabled: true },
    members: [
      { id: "atlas", tier: "coordinator", role: "producer", source: "agent", workspaceState: "present", provisioned: true, displayName: "Atlas" },
      { id: "nova", tier: "specialist", role: "video", source: "agent", workspaceState: "present", provisioned: true, displayName: "Nova" },
      { id: "sora", tier: "specialist", role: "audio", source: "agent", workspaceState: "present", provisioned: true, displayName: "Sora" },
    ],
    ephemerals: [],
    domains: [],
    scopes: [{ label: "squad", factCount: 0 }],
    memoryDir: "/s/private/.memory",
    graph: { width: 400, height: 300, nodes: [], edges: [], domains: [] },
    archetypes: [],
    skins: [{ id: "openclaw", label: "OpenClaw Native" }],
    skin: {
      id: "openclaw",
      label: "OpenClaw Native",
      tokens: {
        bg: "#0e1015", bg2: "#13151b", ink: "#f4f4f5", dim: "#8b8b94", gold: "#ff5c5c", hot: "#ff7070",
        cyan: "#14b8a6", lime: "#22c55e", red: "#f87171", orange: "#f59e0b", shadow: "#000000", tile: "#191c24", tile2: "#1f2330",
      },
      font: '"Instrument Sans", sans-serif',
      flags: { pixelate: false, scanlines: false },
    },
    skinsSkipped: [],
    dashboards: [{ id: "overview", label: "Overview" }],
    dashboardsEnabled: [{ id: "overview", label: "Overview" }],
    dashboardsSkipped: [],
    workboard: { boardId: "media", path: "/workboard/media" },
    installed: true,
    ...over,
  };
}

describe("Two-Tier Workspace navigation shell", () => {
  it.runIf(process.env.CLAWSQUADS_BROWSER === "1")("preserves keyboard focus and an open Workshop diff in Chrome", async ({ onTestFinished }) => {
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    onTestFinished(() => browser.close(), 20_000);
    const page = await browser.newPage({ viewport: { width: 1160, height: 780 } });
    page.setDefaultTimeout(5_000);
    const snapshot = makeSnapshot({ installed: true, readOnly: true, skillChanges: [
      { id: "change", member: "nova", skillName: "captions", action: "updated", updatedAt: Date.now() },
    ] });
    const items = workshopItems(makeManifest(), { suggestions: [], proposals: [{
      submittedAt: "2026-01-01T00:00:00Z",
      workflow: { id: "edit", steps: Array.from({ length: 12 }, (_, i) => ({ id: `edit-${i}`, title: `Edit scene ${i}`, runner: "nova" })) },
    }] });
    await page.setContent(renderPanelHtml(snapshot));
    await page.evaluate((html) => {
      const panel = window as unknown as { go(view: string): void; state: { workshop: object } };
      panel.state.workshop = { squad: "media", html };
      panel.go("#cabinet");
    }, workshopMarkup(items, [], "propose"));
    const kanban = page.getByRole("tab", { name: "Kanban" });
    const dashboards = page.getByRole("tab", { name: "Dashboards" });
    await kanban.focus();
    await page.keyboard.press("ArrowRight");
    expect(await dashboards.getAttribute("aria-selected")).toBe("true");
    await page.keyboard.press("Enter");
    expect(await dashboards.evaluate((el) => document.activeElement === el)).toBe(true);
    await page.evaluate(() => (window as unknown as { render(): void }).render());
    expect(await dashboards.evaluate((el) => document.activeElement === el)).toBe(true);

    await page.locator('.views [href="#workflows"]').click();
    await page.getByRole("tab", { name: /Workshop/ }).click();
    const diff = page.locator(".ws-raw-diff");
    await diff.locator("summary").click();
    const scroll = await diff.locator("pre").evaluate((el) => { el.scrollTop = 80; return el.scrollTop; });
    expect(scroll).toBeGreaterThan(0);
    await page.locator("[data-skill-open]").click();
    expect(await diff.getAttribute("open")).not.toBeNull();
    expect(await diff.locator("pre").evaluate((el) => el.scrollTop)).toBe(scroll);
  }, 20_000);

  it("renders exactly 6 primary tabs + right-aligned New squad CTA while keeping all 10 view sections", () => {
    const html = renderPanelHtml(makeSnapshot());
    const navMatch = html.match(/<nav class="views">([\s\S]*?)<\/nav>/);
    expect(navMatch).not.toBeNull();
    const links = [...navMatch![1]!.matchAll(/<a([^>]*)>([^<]+)<\/a>/g)].map((m) => ({
      href: /href="([^"]+)"/.exec(m[1]!)?.[1],
      cls: /class="([^"]+)"/.exec(m[1]!)?.[1] ?? "",
      label: m[2],
    }));
    expect(links).toEqual([
      { href: "#fight", cls: "", label: "Squad" },
      { href: "#cabinet", cls: "", label: "Board" },
      { href: "#workflows", cls: "", label: "Workflows" },
      { href: "#results", cls: "", label: "Results" },
      { href: "#select", cls: "", label: "Members" },
      { href: "#library", cls: "", label: "Library" },
      { href: "#create", cls: "nav-create", label: "+ New squad" },
    ]);
    for (const id of [
      "view-fight", "view-select", "view-workflows", "view-workshop",
      "view-cabinet", "view-results", "view-records", "view-library", "view-create",
    ]) {
      expect(html).toContain(`id="${id}"`);
    }
    expect(html).not.toContain('id="view-journey"');
    expect(html).toContain('class="upd" id="upd"');
    expect(html).toContain('class="ver"');
  });

  it("maps secondary routes onto their parent primary tab", () => {
    const tab = loadTab({ SNAPSHOT: makeSnapshot() });
    expect(tab.primaryNavView("#workshop")).toBe("#workflows");
    expect(tab.primaryNavView("#records")).toBe("#results");
    expect(tab.primaryNavView("#create")).toBe("#create");
    expect(tab.primaryNavView("#fight")).toBe("#fight");
    expect(tab.primaryNavView("#library")).toBe("#library");
  });
});

describe("Two-Tier sub-tab bar and live badges", () => {
  it("renders accessible role=tablist sub-tabs with active state and badge counts for all 4 groups", () => {
    const invalidProposal = {
      proposalId: "p2",
      workflow: { id: "wf-b", steps: [{ id: "edit", title: "Edit", runner: "gone" }] },
      errors: ["Unknown runner gone"],
    };
    const snap = makeSnapshot({
      workflowProposals: [
        { proposalId: "p1", workflow: { id: "wf-a", steps: [{ id: "edit", title: "Edit", runner: "nova" }] }, errors: [] },
        invalidProposal,
      ],
      skillChanges: [
        { member: "nova", skillName: "captions", action: "updated", updatedAt: "2026-12-01T00:00:00Z" },
        { member: "nova", skillName: "captions", action: "updated", updatedAt: "2026-12-02T00:00:00Z" },
        { member: "sora", skillName: "mix", action: "created", updatedAt: "2026-12-02T00:00:00Z" },
      ],
      doctor: [
        { code: "model-invalid", severity: "error", message: "Bad model", path: "coordinator.model" },
        { code: "board-sync", severity: "warning", message: "Ignored in badge", path: "" },
      ],
    });
    const tab = loadTab({ SNAPSHOT: snap });
    Object.assign(tab.state, {
      view: "#workflows",
      workflowsSubtab: "swarm",
      boardSubtab: "dashboards",
      membersSubtab: "shared",
      swarm: { squad: "media", data: { runs: [{ runId: "r1" }, { runId: "r2" }] } },
    });

    const wfBar = tab.renderTier2Bar("workflows");
    expect(wfBar).toContain('role="tablist"');
    expect(wfBar).toContain('role="tab" aria-selected="true" class="sub-pill on" data-subtab="workflows:swarm"');
    expect(wfBar).toContain("Workflow DAG");
    expect(wfBar).toContain('Swarm Runs<span class="sub-count accent">2</span>');
    expect(wfBar).toContain('Workshop<span class="sub-count warn">2</span>');

    const singleProposalTab = loadTab({ SNAPSHOT: makeSnapshot({ workflowProposals: [invalidProposal] }) });
    singleProposalTab.state.view = "#workshop";
    expect(singleProposalTab.renderTier2Bar("workflows")).toContain('Workshop<span class="sub-count warn">1</span>');

    const noProposalTab = loadTab({ SNAPSHOT: makeSnapshot({ workflowProposals: [], skillChanges: snap.skillChanges }) });
    noProposalTab.state.view = "#workshop";
    expect(noProposalTab.tier2BadgeCount("workflows", "workshop")).toEqual({ count: 0, tone: "" });

    const loadedHtml = workshopMarkup(
      workshopItems(makeManifest(), { suggestions: [], proposals: [{ submittedAt: "2026-01-01T00:00:00Z", workflow: { id: "w1", steps: [{ id: "s1", title: "Step", runner: "nova" }] } }] }),
      [],
      "propose",
      [{ id: "sq-1", kind: "idle-member", title: "Idle", why: ["No runs"], evidence: [] }],
    );
    const loadedWsTab = loadTab({ SNAPSHOT: makeSnapshot({ workflowProposals: [] }) });
    loadedWsTab.state.view = "#workflows";
    loadedWsTab.state.workshop = { squad: "media", html: loadedHtml, error: "" };
    expect(loadedWsTab.tier2BadgeCount("workflows", "workshop")).toEqual({ count: 2, tone: "warn" });

    const resBar = tab.renderTier2Bar("results");
    expect(resBar).toContain("Overview");
    expect(resBar).toContain("Run Records");

    tab.state.view = "#cabinet";
    tab.state.boardSubtab = "dashboards";
    const boardBar = tab.renderTier2Bar("board");
    expect(boardBar).toContain('aria-selected="true" class="sub-pill on" data-subtab="board:dashboards"');
    expect(boardBar).toContain("Kanban");
    expect(boardBar).not.toContain("Journey");

    const memBar = tab.renderTier2Bar("members");
    expect(tab.sharedServicesCount()).toBe(2);
    expect(memBar).toContain('Shared Services<span class="sub-count shared">2</span>');
    expect(memBar).toContain('Staffing &amp; Health<span class="sub-count accent">1</span>');
    expect(memBar).toContain("Media · 3 owned · 1 shared");
  });
});

describe("Shared Services, Staffing & Health, Dashboards, and Squad Home", () => {
  it("updates the open shared member's home editor link when live authorization changes", async () => {
    let authorizedSharedMembers = ["scout"];
    const tab = loadConfiguredTab(makeSnapshot({ authorizedSharedMembers }));
    const fetch = tab.fetch;
    tab.fetch = (url: string) => new URL(url, tab.location.origin).searchParams.has("live")
      ? Promise.resolve(Response.json({
        at: Date.now(),
        gateway: { ok: true, data: { scout: { known: true, model: "provider/research" } } },
        cards: { ok: false },
        usage: { ok: false },
        authorizedSharedMembers,
      }))
      : fetch(url);
    tab.location.hash = "#select/node=scout";
    await tab.poll();
    const drawer = tab.document.getElementById("drawer")!;
    expect(drawer.textContent).toContain("shared-services");
    expect(drawer.textContent).toContain("provider/research");
    expect(drawer.querySelector("[data-f], [data-save]")).toBeNull();
    const link = drawer.querySelector("a")!;
    const destination = new URL(link.getAttribute("href")!, "https://gateway.test/plugins/clawsquads/panel?squad=media");
    const home = loadConfiguredTab(makeSnapshot({
      manifest: makeManifest({ id: destination.searchParams.get("squad"),
        specialists: [{ id: "scout", model: "provider/research", sharedWith: ["media"] }], sharedMembers: [], ephemerals: [] }),
      members: [{ id: "scout", tier: "specialist", source: "agent", provisioned: true }],
    }));
    home.location.hash = destination.hash;
    home.parseHash();
    expect(home.SNAPSHOT.manifest.id).toBe("shared-services");
    expect(home.state.node).toBe("scout");
    expect(home.renderDrawer()).toContain('data-f="model"');
    await tab.poll();
    expect(drawer.querySelector("a")).toBe(link);

    authorizedSharedMembers = [];
    await tab.poll();
    expect(drawer.textContent).toContain("Authorization required");
    expect(drawer.textContent).not.toContain("provider/research");
    expect(drawer.querySelector("a")).toBeNull();

    authorizedSharedMembers = ["scout"];
    await tab.poll();
    expect(drawer.textContent).toContain("provider/research");
    expect(drawer.querySelector("a")?.getAttribute("href")).toBe(link.getAttribute("href"));
  });

  it("shows the current primary and sends only deliberate changes from the picker", () => {
    const snapshot = makeSnapshot();
    snapshot.manifest.coordinator.model = "provider/old";
    const tab = loadTab({ SNAPSHOT: snapshot });
    tab.state.node = "atlas";
    tab.state.catalog = { models: { ok: true, data: ["provider/current", "provider/old"].map((key) => ({ key, name: key, available: true })) } };
    tab.state.live = {
      gateway: { ok: true, data: { atlas: { known: true, model: "provider/current" } } },
      cards: { ok: false }, usage: { ok: false },
    };
    const drawer = tab.document.getElementById("drawer")!;
    drawer.innerHTML = tab.renderDrawer();
    const picker = drawer.querySelector('[data-f="model"]') as HTMLSelectElement;
    expect(picker.value).toBe("provider/current");
    expect(tab.readForm()).not.toHaveProperty("model");
    expect(tab.currentForm().fields.model).toBe("provider/old");
    (picker.querySelector('[value="provider/old"]') as HTMLOptionElement).selected = true;
    expect(tab.currentForm().editModel).toBe("provider/old");
    (picker.querySelector('[value=""]') as HTMLOptionElement).selected = true;
    expect(tab.currentForm().editModel).toBe("");
  });

  it("counts effective gateway and catalog models and shows the selected host model", () => {
    const snapshot = makeSnapshot({ manifest: makeManifest({ coordinator: { id: "atlas", source: "host", role: "lead" }, ephemerals: [] }) });
    snapshot.members[0]!.source = "host";
    const tab = loadTab({ SNAPSHOT: snapshot });
    tab.state.catalog = { agents: { ok: true, data: [{ id: "nova", model: "provider/catalog" }] } };
    tab.state.live = {
      gateway: { ok: true, data: { atlas: { known: true, model: "provider/host" } } },
      cards: { ok: false }, usage: { ok: false },
    };
    const section = tab.document.createElement("section");
    section.innerHTML = tab.renderSelect();
    const models = section.querySelectorAll(".rs-kpi")[1]!;
    expect(models.querySelector(".rs-kpi-label")!.textContent).toBe("Models assigned");
    expect(models.querySelector(".rs-kpi-val")!.textContent).toBe("2/3");
    tab.state.node = "atlas";
    section.innerHTML = tab.renderDrawer();
    expect(section.innerHTML).toContain("Model</span><span>provider/host");
    expect(section.querySelector('[data-f="model"]')).toBeNull();
  });

  it("renders inbound sharedMembers and outbound sharedWith members safely", () => {
    const rawManifest = {
      ...makeManifest(),
      sharedMembers: [{ id: "scout", homeSquad: "ops<x>", role: "research", domain: "research" }, { id: "revoked", homeSquad: "ops" }],
    };
    const tab = loadTab({ SNAPSHOT: makeSnapshot({ manifest: rawManifest, authorizedSharedMembers: ["scout"] }) });
    tab.state.live = {
      gateway: { ok: true, data: { scout: { known: true } } },
      cards: {
        ok: true,
        data: {
          byMember: { scout: { counts: { running: 1, done: 2 } } },
          list: [
            { id: "c1", agentId: "scout", status: "running", updatedAt: 1 },
            { id: "c2", agentId: "scout", status: "done", updatedAt: 2 },
            { id: "c3", agentId: "scout", status: "done", updatedAt: 3 },
          ],
        },
      },
      usage: { ok: false },
    };
    const html = tab.renderSharedServicesView();
    expect(html).toContain("Attached from other squads");
    expect(html).toMatch(/<b>scout<\/b>[^]*?>Authorized</i);
    expect(html).toMatch(/<b>revoked<\/b>[^]*?>Authorization required</);
    expect(html).toContain("Shared · from ops&lt;x&gt;");
    expect(html).not.toContain("ops<x>");
    expect(html).toContain("3 cards");
    expect(html).toContain("Shared with other squads");
    expect(html).toContain("All squads (*)");
    expect(html).toContain('<span class="shared-chip out">dev</span>');

    const emptyTab = loadTab({ SNAPSHOT: makeSnapshot({ manifest: makeManifest({ sharedMembers: undefined, specialists: [{ id: "sora", role: "audio" }], ephemerals: [] }) }) });
    expect(emptyTab.renderSharedServicesView()).toContain("No cross-squad services are attached or shared from this squad yet");
  });

  it("renders Staffing & Health with summary tiles, doctor findings, staffing checks, and sync", () => {
    const snap = makeSnapshot({
      manifest: makeManifest({
        ephemerals: [
          { id: "cut", purpose: "Cut audio", model: "openai/gpt-5.4-mini" },
          { id: "mix", purpose: "Mix audio", model: "openai/gpt-5.4-mini" },
        ],
      }),
      doctor: [
        { code: "model-invalid", severity: "error", message: "Missing model", path: "coordinator.model" },
        { code: "hint", severity: "warning", message: "Optional note", path: "" },
        { code: "board-sync", severity: "warning", message: "Board needs sync", path: "" },
      ],
    });
    const tab = loadTab({ SNAPSHOT: snap });
    tab.state.live = { idleMembers: [{ memberId: "sora", title: "Idle member", detail: "No runs in 14d." }] };
    const html = tab.renderStaffingHealthView();
    expect(html).toContain("Staffing &amp; Health");
    expect(html).toContain("<b>1</b><small>Problem</small>");
    expect(html).toContain("<b>1</b><small>Doctor note</small>");
    expect(html).toContain("<b>2</b><small>Staffing checks</small>");
    expect(html).toContain("Missing model");
    expect(html).toContain("Optional note");
    expect(html).not.toContain("Narrow atlas");
    expect(html).toContain("Review shared model across 2 ephemerals");
    expect(html).toContain("Idle member");
    expect(html).toContain("Board needs sync");
    expect(html).toContain("Reconcile");

    // Unscoped ephemerals with omitted models stay neutral in KPI tiles and produce zero staffing nags.
    const unscopedSnap = makeSnapshot({
      manifest: makeManifest({
        ephemerals: [
          { id: "cut", purpose: "Cut audio" },
          { id: "mix", purpose: "Mix audio" },
        ],
      }),
    });
    const unscopedTab = loadTab({ SNAPSHOT: unscopedSnap });
    expect(unscopedTab.staffingChecksModel(unscopedSnap, [])).toEqual([]);
    const selectHtml = unscopedTab.renderSelect();
    expect(selectHtml).toContain("Inherits host default");
    expect(selectHtml).toContain("Optional");
    expect(selectHtml).not.toContain("rs-bad");
    expect(selectHtml).not.toContain("All scoped");
  });

  it("expands a single dashboard on the Dashboards sub-tab instead of collapsing it in details", () => {
    const tab = loadTab({ SNAPSHOT: makeSnapshot({ dashboardsEnabled: [{ id: "overview", label: "Overview" }] }) });
    tab.state.dashboardTab = "overview";
    tab.state.live = { dashboards: [{ id: "overview", tiles: [{ kind: "number", title: "Done", value: "4" }] }] };
    expect(tab.renderDashboards("", false)).toContain('<details class="panel dashboards"');
    const expanded = tab.renderDashboards("<designer/>", true);
    expect(expanded).toContain('<section class="panel dashboards"><h2>Dashboards · <span class="dim">Overview</span></h2>');
    expect(expanded).not.toContain("<details");
    expect(expanded).toContain("<designer/>");
  });

  it("renders lightweight Workshop link on Squad Home and mounts Tier-2 + Skill changes in Workshop", () => {
    const emptyTab = loadTab({ SNAPSHOT: makeSnapshot({ skillChanges: [] }) });
    expect(emptyTab.renderSkillChangesHomeLink()).toBe("");
    expect(emptyTab.renderSquad()).not.toContain("sc-home-link");

    const tab = loadTab({
      SNAPSHOT: makeSnapshot({
        skillChanges: [
          { member: "nova", skillName: "captions", action: "updated", updatedAt: Date.now() },
          { member: "nova", skillName: "captions", action: "updated", updatedAt: Date.now() },
          { member: "sora", skillName: "mix", action: "created", updatedAt: Date.now() },
        ],
      }),
    });
    const squadHtml = tab.renderSquad();
    expect(squadHtml).toContain('<div class="sc-home-bar"><a class="sc-home-link" href="#workshop">2 skills changed · Review in Workshop →</a></div>');
    expect(squadHtml).not.toContain("data-skill-open");

    const wsEl = tab.document.createElement("section");
    tab.state.view = "#workshop";
    tab.state.workshop = { squad: "media", html: "<p>Loaded</p>", error: "" };
    tab.renderWorkshopInto(wsEl);
    expect(wsEl.querySelector('.ws-header [role="tablist"]')).not.toBeNull();
    expect(wsEl.querySelector('.ws-header [data-subtab="workflows:workshop"]')?.getAttribute("aria-selected")).toBe("true");
    const skillBlock = wsEl.querySelector(".ws-skill-changes") as HTMLElement;
    expect(skillBlock.hidden).toBe(false);
    expect(skillBlock.innerHTML).toContain("data-skill-open");
  });

  it("mounts #swarm-overview-root only when workflowsSubtab is swarm and removes stale root on DAG", () => {
    const tab = loadConfiguredTab(makeSnapshot({ manifestDigest: "d1" }));
    const wfView = tab.document.getElementById("view-workflows")!;
    const stale = tab.document.createElement("section");
    stale.id = "swarm-overview-root";
    wfView.appendChild(stale);

    tab.state.view = "#workflows";
    tab.state.workflowsSubtab = "dag";
    tab.state.swarm = { squad: "media", digest: "d1", loading: false, data: { runs: [] } };
    tab.mountSwarmOverview();
    expect(tab.document.getElementById("swarm-overview-root")).toBeNull();

    tab.state.workflowsSubtab = "swarm";
    tab.mountSwarmOverview();
    expect(wfView.querySelector("#swarm-overview-root")).not.toBeNull();
  });

  it("handles real DOM [data-subtab] and primary nav clicks across workflows, results, board, and members", () => {
    const tab = loadConfiguredTab(makeSnapshot());
    const click = (selector: string, root: ParentNode = tab.document) => {
      const el = root.querySelector(selector);
      expect(el).not.toBeNull();
      el!.dispatchEvent(new tab.Event("click", { bubbles: true, cancelable: true }));
    };

    const bar = tab.document.createElement("div");
    tab.document.body.appendChild(bar);
    bar.innerHTML =
      tab.renderTier2Bar("workflows") +
      tab.renderTier2Bar("results") +
      tab.renderTier2Bar("board") +
      tab.renderTier2Bar("members");

    click('[data-subtab="workflows:swarm"]', bar);
    expect(tab.state.workflowsSubtab).toBe("swarm");
    expect(tab.state.view).toBe("#workflows");

    click('[data-subtab="workflows:workshop"]', bar);
    expect(tab.state.view).toBe("#workshop");

    click('.views a[href="#workflows"]');
    expect(tab.state.workflowsSubtab).toBe("dag");
    expect(tab.state.view).toBe("#workflows");

    click('[data-subtab="results:records"]', bar);
    expect(tab.state.view).toBe("#records");
    click('[data-subtab="results:overview"]', bar);
    expect(tab.state.view).toBe("#results");

    click('[data-subtab="board:dashboards"]', bar);
    expect(tab.state.boardSubtab).toBe("dashboards");
    expect(tab.state.view).toBe("#cabinet");

    click('[data-subtab="board:kanban"]', bar);
    expect(tab.state.boardSubtab).toBe("kanban");
    expect(tab.state.view).toBe("#cabinet");

    click('[data-subtab="members:shared"]', bar);
    expect(tab.state.membersSubtab).toBe("shared");
    expect(tab.state.view).toBe("#select");

    click('[data-subtab="members:staffing"]', bar);
    expect(tab.state.membersSubtab).toBe("staffing");
    expect(tab.document.querySelector('#view-select [data-subtab="members:staffing"]')?.getAttribute("aria-selected")).toBe("true");
  });
});
