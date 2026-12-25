import { describe, expect, it, vi } from "vitest";

import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { renderPanelHtml } from "../../../src/control-ui/panel/panel-html.js";
import { workshopMarkup } from "../../../src/control-ui/data/views/workshop-view.js";
import { workshopItems } from "../../../src/workshop/workshop-items.js";
import { PANEL_STYLE } from "../../../src/control-ui/panel/panel-style.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";
import type { PanelSnapshot } from "../../../src/control-ui/panel/panel-data.js";
import { extractFunction, makeFn } from "../../helpers/runtime-source.js";

const fns = (names: string[]) => names.map((n) => extractFunction(PANEL_APP_SOURCE, n)).join("\n");

function makeManifest(extra: Record<string, unknown> = {}): SquadManifest {
  const res = parseSquadManifest({
    schemaVersion: 1,
    id: "media",
    name: "Media",
    sharedDir: "/s/shared",
    privateRoot: "/s/private",
    coordinator: { id: "machine", role: "producer" },
    specialists: [
      { id: "pac", role: "video", domain: "video", sharedWith: ["dev", "*"] },
      { id: "butcher", role: "audio", domain: "audio" },
    ],
    sharedMembers: [
      { id: "scout", homeSquad: "shared-services", role: "research", domain: "research" },
    ],
    ephemerals: [
      { id: "cut-clip", purpose: "Cut short clips", owner: "pac" },
      { id: "mix-audio", purpose: "Mix audio tracks", owner: "butcher" },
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
      { id: "machine", tier: "coordinator", role: "producer", source: "agent", workspaceState: "present", provisioned: true, displayName: "Machine" },
      { id: "pac", tier: "specialist", role: "video", source: "agent", workspaceState: "present", provisioned: true, displayName: "Pac" },
      { id: "butcher", tier: "specialist", role: "audio", source: "agent", workspaceState: "present", provisioned: true, displayName: "Butcher" },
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
      { id: "change", member: "pac", skillName: "captions", action: "updated", updatedAt: Date.now() },
    ] });
    const items = workshopItems(makeManifest(), { suggestions: [], proposals: [{
      submittedAt: "2026-01-01T00:00:00Z",
      workflow: { id: "edit", steps: Array.from({ length: 12 }, (_, i) => ({ id: `edit-${i}`, title: `Edit scene ${i}`, runner: "pac" })) },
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
      "view-fight", "view-journey", "view-select", "view-workflows", "view-workshop",
      "view-cabinet", "view-results", "view-records", "view-library", "view-create",
    ]) {
      expect(html).toContain(`id="${id}"`);
    }
    expect(html).toContain('class="upd" id="upd"');
    expect(html).toContain('class="ver"');
  });

  it("maps secondary routes onto their parent primary tab", () => {
    const primaryNavView = makeFn("", fns(["primaryNavView"]) + "\nreturn primaryNavView;")() as (v: string) => string;
    expect(primaryNavView("#workshop")).toBe("#workflows");
    expect(primaryNavView("#records")).toBe("#results");
    expect(primaryNavView("#journey")).toBe("#cabinet");
    expect(primaryNavView("#create")).toBe("#create");
    expect(primaryNavView("#fight")).toBe("#fight");
    expect(primaryNavView("#library")).toBe("#library");
  });

  it("defines crisp Tier-2 CSS for OpenClaw Native and Campfire with >= 12px font sizes", () => {
    for (const token of [".tier2-bar", ".pill-subtabs", ".sub-pill", ".views a.nav-create", "html.soft.host-light .tier2-bar"]) {
      expect(PANEL_STYLE).toContain(token);
    }
    const sizes = [...PANEL_STYLE.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1]));
    for (const size of sizes) expect(size).toBeGreaterThanOrEqual(12);
    expect(PANEL_APP_SOURCE).not.toMatch(/https?:\/\//);
  });
});

describe("Two-Tier sub-tab bar and live badges", () => {
  function loadTier2(snapshot: Record<string, unknown>, state: Record<string, unknown>) {
    const body =
      fns(["esc", "squadTitle", "teamCheckModel", "staffingChecksModel", "sharedServicesCount", "tier2BadgeCount", "renderTier2Bar"]) +
      "\nreturn { renderTier2Bar, tier2BadgeCount, sharedServicesCount };";
    return makeFn("state", "SNAPSHOT", body)(state, snapshot) as {
      renderTier2Bar: (group: string) => string;
      tier2BadgeCount: (group: string, id: string) => { count: number; tone: string };
      sharedServicesCount: () => number;
    };
  }

  it("renders accessible role=tablist sub-tabs with active state and badge counts for all 4 groups", () => {
    const snap = makeSnapshot({
      workflowProposals: [{ proposalId: "p1", workflow: { id: "wf-a", steps: [] } }],
      skillChanges: [
        { member: "pac", skillName: "captions", action: "updated", updatedAt: "2026-12-01T00:00:00Z" },
        { member: "pac", skillName: "captions", action: "updated", updatedAt: "2026-12-02T00:00:00Z" },
        { member: "butcher", skillName: "mix", action: "created", updatedAt: "2026-12-02T00:00:00Z" },
      ],
      doctor: [
        { code: "model-invalid", severity: "error", message: "Bad model", path: "coordinator.model" },
        { code: "board-sync", severity: "warning", message: "Ignored in badge", path: "" },
      ],
    });
    const api = loadTier2(snap, {
      view: "#workflows",
      workflowsSubtab: "swarm",
      boardSubtab: "dashboards",
      membersSubtab: "shared",
      swarm: { squad: "media", data: { runs: [{ runId: "r1" }, { runId: "r2" }] } },
    });

    const wfBar = api.renderTier2Bar("workflows");
    expect(wfBar).toContain('role="tablist"');
    expect(wfBar).toContain('role="tab" aria-selected="true" class="sub-pill on" data-subtab="workflows:swarm"');
    expect(wfBar).toContain("Workflow DAG");
    expect(wfBar).toContain('Swarm Runs<span class="sub-count accent">2</span>');
    // 1 proposal + 2 unique member/skill groups
    expect(wfBar).toContain('Workshop<span class="sub-count warn">3</span>');

    const resBar = api.renderTier2Bar("results");
    expect(resBar).toContain("Overview");
    expect(resBar).toContain("Run Records");

    const boardApi = loadTier2(snap, { view: "#cabinet", boardSubtab: "dashboards" });
    const boardBar = boardApi.renderTier2Bar("board");
    expect(boardBar).toContain('aria-selected="true" class="sub-pill on" data-subtab="board:dashboards"');
    expect(boardBar).toContain("Kanban");
    expect(boardBar).toContain("Journey");

    const memBar = api.renderTier2Bar("members");
    expect(api.sharedServicesCount()).toBe(2); // 1 inbound + 1 outbound (pac)
    expect(memBar).toContain('Shared Services<span class="sub-count shared">2</span>');
    // 1 doctor error + 1 broad-lead-tools (machine) + 1 model-assignment (2 unset ephemerals)
    expect(memBar).toContain('Staffing &amp; Health<span class="sub-count accent">3</span>');
    expect(memBar).toContain("Media · 3 owned · 1 shared");
  });
});

describe("Shared Services, Staffing & Health, Dashboards, and Squad Home", () => {
  it("renders inbound sharedMembers and outbound sharedWith members safely", () => {
    const rawManifest = {
      ...makeManifest(),
      sharedMembers: [{ id: "scout", homeSquad: "ops<x>", role: "research", domain: "research" }, { id: "revoked", homeSquad: "ops" }],
    };
    const snap = makeSnapshot({ manifest: rawManifest, authorizedSharedMembers: ["scout"] });
    const body =
      "function memberLive() { return { c: { counts: { running: 1, done: 2 } } }; }\n" +
      "function gwStatus(id) { return id === 'scout' ? true : null; }\n" +
      "function displayNameOf(id) { return id === 'scout' ? 'Scout' : id === 'pac' ? 'Pac' : id; }\n" +
      fns(["esc", "renderSharedServicesView"]) +
      "\nreturn renderSharedServicesView;";
    const html = (makeFn("SNAPSHOT", body)(snap) as () => string)();
    expect(html).toContain("Attached from other squads");
    expect(html).toMatch(/<b>Scout<\/b>[^]*?>Authorized</);
    expect(html).toMatch(/<b>revoked<\/b>[^]*?>Authorization required</);
    expect(html).toContain("Shared · from ops&lt;x&gt;");
    expect(html).not.toContain("ops<x>");
    expect(html).toContain("3 cards");
    expect(html).toContain("Shared with other squads");
    expect(html).toContain("All squads (*)");
    expect(html).toContain('<span class="shared-chip out">dev</span>');

    const emptyHtml = (makeFn("SNAPSHOT", body)(makeSnapshot({ manifest: makeManifest({ sharedMembers: undefined, specialists: [{ id: "butcher", role: "audio" }], ephemerals: [] }) })) as () => string)();
    expect(emptyHtml).toContain("No cross-squad services are attached or shared from this squad yet");
  });

  it("renders Staffing & Health with summary tiles, doctor findings, staffing checks, and sync", () => {
    const snap = makeSnapshot({
      doctor: [
        { code: "model-invalid", severity: "error", message: "Missing model", path: "coordinator.model" },
        { code: "hint", severity: "warning", message: "Optional note", path: "" },
        { code: "board-sync", severity: "warning", message: "Board needs sync", path: "" },
      ],
    });
    const body =
      "function teamCheckLine(cls, f) { return '<div class=\"' + cls + '\">' + esc(f.message) + '</div>'; }\n" +
      "function progressMarkup() { return ''; }\n" +
      fns(["esc", "teamCheckModel", "syncFindings", "staffingChecksModel", "renderStaffingChecks", "renderSyncBlock", "renderStaffingHealthView"]) +
      "\nreturn renderStaffingHealthView;";
    const html = (makeFn("SNAPSHOT", "state", body)(snap, { live: { idleMembers: [{ memberId: "butcher", title: "Idle member", detail: "No runs in 14d." }] } }) as () => string)();
    expect(html).toContain("Staffing &amp; Health");
    expect(html).toContain("<b>1</b><small>Problem</small>");
    expect(html).toContain("<b>1</b><small>Doctor note</small>");
    expect(html).toContain("<b>3</b><small>Staffing checks</small>");
    expect(html).toContain("Missing model");
    expect(html).toContain("Optional note");
    expect(html).toContain("Narrow machine&#39;s tool allowlist");
    expect(html).toContain("Idle member");
    expect(html).toContain("Board needs sync");
    expect(html).toContain("Reconcile");
  });

  it("expands a single dashboard on the Dashboards sub-tab instead of collapsing it in details", () => {
    const body =
      "function progressMarkup() { return ''; } function statTileMarkup(v, l) { return '<b>' + v + ':' + l + '</b>'; }\n" +
      "function dashTileWords(t) { return { value: t.value, label: t.title }; } function renderTile() { return ''; }\n" +
      fns(["esc", "findResolvedDashboard", "renderDashboards"]) +
      "\nreturn renderDashboards;";
    const fn = makeFn("SNAPSHOT", "state", body)(
      { dashboardsEnabled: [{ id: "overview", label: "Overview" }] },
      { dashboardTab: "overview", live: { dashboards: [{ id: "overview", tiles: [{ kind: "number", title: "Done", value: "4" }] }] } },
    ) as (designer: string, expanded?: boolean) => string;
    expect(fn("", false)).toContain("<details class=\"panel dashboards\"");
    const expanded = fn("<designer/>", true);
    expect(expanded).toContain('<section class="panel dashboards"><h2>Dashboards · <span class="dim">Overview</span></h2>');
    expect(expanded).not.toContain("<details");
    expect(expanded).toContain("<designer/>");
  });

  it("replaces full Skill changes on Squad Home with a lightweight Workshop link and mounts Skill changes in Workshop", () => {
    const renderSquadBody = extractFunction(PANEL_APP_SOURCE, "renderSquad");
    expect(renderSquadBody).not.toContain("renderSkillChangesStrip()");
    expect(renderSquadBody).toContain("renderSkillChangesHomeLink()");

    const linkFn = makeFn("SNAPSHOT", fns(["esc", "renderSkillChangesHomeLink"]) + "\nreturn renderSkillChangesHomeLink;");
    expect((linkFn({ skillChanges: [] }) as () => string)()).toBe("");
    const linkHtml = (linkFn({
      skillChanges: [
        { member: "pac", skillName: "captions" },
        { member: "pac", skillName: "captions" },
        { member: "butcher", skillName: "mix" },
      ],
    }) as () => string)();
    expect(linkHtml).toBe('<div class="sc-home-bar"><a class="sc-home-link" href="#workshop">2 skills changed · Review in Workshop →</a></div>');

    expect(extractFunction(PANEL_APP_SOURCE, "renderWorkshopInto")).toContain('renderTier2Bar("workflows")');
  });

  it("mounts #swarm-overview-root only when workflowsSubtab is swarm and removes stale root on DAG", () => {
    const removed: string[] = [];
    const staleRoot = { id: "swarm-overview-root", parentNode: { removeChild: (n: { id: string }) => removed.push(n.id) } };
    const doc = {
      getElementById: (id: string) => (id === "view-workflows" ? { appendChild: vi.fn() } : id === "swarm-overview-root" ? staleRoot : null),
      querySelector: () => null,
    };
    const state = { view: "#workflows", workflowsSubtab: "dag", swarm: { squad: "media", digest: "d1", loading: false, data: { runs: [] } } };
    const snap = { configured: true, squad: { id: "media" }, manifestDigest: "d1" };
    const fn = makeFn(
      "document", "state", "SNAPSHOT", "swarmCloseModal", "ensureSwarm", "renderSwarmOverviewMarkup", "swarmSyncModal",
      fns(["swarmStateFor", "swarmUpdateBadge", "mountSwarmOverview"]) + "\nreturn mountSwarmOverview;",
    )(doc, state, snap, vi.fn(), vi.fn(), () => "<swarm/>", vi.fn()) as () => void;
    fn();
    expect(removed).toEqual(["swarm-overview-root"]);
  });

  it("handles [data-subtab] clicks across workflows, results, board, and members", () => {
    const listeners: Record<string, (ev: unknown) => void> = {};
    const doc = {
      addEventListener: (type: string, cb: (ev: unknown) => void) => { listeners[type] = cb; },
      querySelectorAll: () => [],
    };
    const state: Record<string, unknown> = { view: "#fight", boardSubtab: "kanban", workflowsSubtab: "dag", membersSubtab: "roster" };
    const go = vi.fn((href: string) => { state.view = href; });
    const render = vi.fn();
    const clickChunk = PANEL_APP_SOURCE.slice(
      PANEL_APP_SOURCE.indexOf('document.addEventListener("click", function (ev) {\n  var wfItem = ev.target.closest(".wf-menu button");'),
    );
    const handlerBody = clickChunk.slice(0, clickChunk.indexOf("\n});") + 3);
    makeFn("document", "state", "go", "render", "focusActiveSubtab", fns(["activateSubtab"]) + "\n" + handlerBody)(doc, state, go, render, vi.fn());

    const clickAttr = (attr: string, val: string) => {
      listeners.click!({
        preventDefault: vi.fn(),
        target: {
          closest: (sel: string) => {
            if (sel === "[data-subtab]" && attr === "data-subtab") return { getAttribute: () => val };
            if (sel === ".views a" && attr === "href") return { getAttribute: () => val };
            return null;
          },
        },
      });
    };

    clickAttr("data-subtab", "workflows:swarm");
    expect(state.workflowsSubtab).toBe("swarm");
    expect(go).toHaveBeenLastCalledWith("#workflows");

    clickAttr("data-subtab", "workflows:workshop");
    expect(go).toHaveBeenLastCalledWith("#workshop");

    clickAttr("href", "#workflows");
    expect(state.workflowsSubtab).toBe("dag");
    expect(go).toHaveBeenLastCalledWith("#workflows");

    clickAttr("data-subtab", "results:records");
    expect(go).toHaveBeenLastCalledWith("#records");
    clickAttr("data-subtab", "results:overview");
    expect(go).toHaveBeenLastCalledWith("#results");

    clickAttr("data-subtab", "board:dashboards");
    expect(state.boardSubtab).toBe("dashboards");
    expect(go).toHaveBeenLastCalledWith("#cabinet");

    clickAttr("data-subtab", "board:journey");
    expect(go).toHaveBeenLastCalledWith("#journey");

    clickAttr("href", "#cabinet");
    expect(state.boardSubtab).toBe("kanban");

    clickAttr("data-subtab", "members:shared");
    expect(state.membersSubtab).toBe("shared");
    expect(go).toHaveBeenLastCalledWith("#select");

    clickAttr("data-subtab", "members:staffing");
    expect(state.membersSubtab).toBe("staffing");
    expect(render).toHaveBeenCalledTimes(1);
  });
});
