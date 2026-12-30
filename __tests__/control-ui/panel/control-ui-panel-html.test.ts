import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { LIBRARY_APP_SOURCE } from "../../../src/control-ui/library/library-app.js";
import { planLibrary } from "../../../src/library/knowledge-setup.js";
import type { CatalogAgent } from "../../../src/control-ui/data/catalog.js";
import type { LiveData } from "../../../src/control-ui/data/live-data.js";
import { memberMatrix } from "../../../src/control-ui/data/views/member-matrix.js";
import { readSwarmOverview } from "../../../src/control-ui/data/views/swarm-data.js";
import { savedManifestDigest } from "../../../src/manifest/manifest-write.js";
import { exportSquadSwarmBundle } from "../../../src/swarm/swarm-sync.js";
import { applyMemberConfigPatch } from "../../../src/squad/squad-config-patch.js";
import { resolveSquadPolicy } from "../../../src/squad/lifecycle/squad-provisioning.js";
import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { renderPanelHtml, serializeSnapshotForScript } from "../../../src/control-ui/panel/panel-html.js";
import { PANEL_STYLE } from "../../../src/control-ui/panel/panel-style.js";
import { squadListItems, type PanelSnapshot } from "../../../src/control-ui/panel/panel-data.js";
import { createSquadRegistry } from "../../../src/squad/squad-registry.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";

// The brief's inline fixture omits `manifest` (added to PanelSnapshot after the brief was
// written); it is required by the current type, so this builds a minimal one via the real parser.
function manifest(): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1, id: "squad-alpha", sharedDir: "/s/shared", privateRoot: "/s/private",
    coordinator: { id: "atlas" },
  });
  if (!result.ok) throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
  return result.manifest;
}

function snapshot(role = "planner", teamName = "Alpha"): PanelSnapshot {
  return {
    configured: true, manifestPath: "/s/squad.json", manifest: manifest(),
    squads: [{ id: "squad-alpha", name: "Alpha" }], squadsDir: "/s", presets: [],
    team: { name: teamName },
    squad: { id: "squad-alpha", name: "Alpha", sharedDir: "/s/shared", sharedMount: "/squad", sharedState: "present", sandboxEnabled: true },
    members: [{ id: "atlas", tier: "coordinator", role, source: "agent", workspaceState: "missing", provisioned: false }],
    ephemerals: [], domains: [], scopes: [{ label: "squad", factCount: 0 }], memoryDir: "/s/private/.memory",
    graph: { width: 400, height: 300, nodes: [{ id: "atlas", kind: "coordinator", x: 10, y: 10, w: 180, h: 84 }], edges: [], domains: [] },
    archetypes: [],
    skins: [{ id: "arcade", label: "Arcade" }],
    skin: {
      id: "arcade", label: "Arcade",
      tokens: {
        bg: "#07061a", bg2: "#0f0c33", ink: "#f4f1ff", dim: "#9a94c9", gold: "#ffd23f", hot: "#ff2e88",
        cyan: "#29e6ff", lime: "#6cff5c", red: "#ff3b3b", orange: "#ff9b2e", shadow: "#000", tile: "#171449", tile2: "#241e6b",
      },
      font: '"Courier New", "Lucida Console", Menlo, monospace',
      flags: { pixelate: true, scanlines: true },
    },
    skinsSkipped: [],
    dashboards: [{ id: "overview", label: "Overview" }],
    dashboardsEnabled: [{ id: "overview", label: "Overview" }],
    dashboardsSkipped: [],
    workboard: { boardId: "squad-alpha", path: "/workboard/squad-alpha" }, installed: false,
  };
}

describe("serializeSnapshotForScript", () => {
  it("escapes characters that could close the script tag or break a JS string", () => {
    const out = serializeSnapshotForScript(snapshot("</script><b>x</b> & \u2028"));
    expect(out).not.toContain("</script>");
    expect(out).toContain("\\u003c/script\\u003e");
    expect(out).toContain("\\u0026");
    expect(out).toContain("\\u2028");
    expect(JSON.parse(out).members[0].role).toBe("</script><b>x</b> & \u2028");
  });
});

describe("renderPanelHtml", () => {
  it.runIf(process.env.CLAWSQUADS_BROWSER === "1")("uses the selected host coordinator in hybrid creation in Chrome", async ({ onTestFinished }) => {
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    onTestFinished(() => browser.close(), 30_000);
    const page = await browser.newPage({ viewport: { width: 1160, height: 780 } });
    page.setDefaultTimeout(5_000);
    await page.setContent(renderPanelHtml({ ...snapshot(), installed: true, presets: [{
      name: "starter-squad", displayName: "Starter Squad", description: "Starter squad",
      coordinator: { id: "lead" }, specialists: [], ephemerals: [],
    }] }));
    await page.evaluate(() => {
      const panel = window as unknown as { state: { view: string; catalog: unknown }; render(): void };
      panel.state.catalog = {
        roles: [], domains: [], skills: { ok: true, data: [] }, models: { ok: true, data: [] },
        agents: { ok: true, data: [{ id: "editor", name: "Editor", workspace: "/s/private/editor" }] },
      };
      panel.state.view = "#create";
      panel.render();
    });
    const create = page.locator("#view-create");
    await create.locator('[data-f="preset"]').selectOption("starter-squad");
    await create.locator('[data-f="member"][value="editor"]').check();
    expect(await create.locator('[data-f="coordinator"][value="editor"]').isChecked()).toBe(false);
    await create.locator('[data-f="coordinator"][value="editor"]').check();
    const createPayload = await page.evaluate(() => {
      const panel = window as unknown as { createDraft(): object; createArgs(draft: object): object };
      return panel.createArgs({ ...panel.createDraft(), id: "hybrid" });
    });
    expect(createPayload).toMatchObject({ preset: "starter-squad", coordinator: "editor" });
  }, 20_000);

  it.runIf(process.env.CLAWSQUADS_BROWSER === "1")("shows the host-wide memory switch and inline setup failures in Chrome", async ({ onTestFinished }) => {
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    const page = await browser.newPage({ viewport: { width: 1160, height: 780 } });
    onTestFinished(async () => { await page.close(); await browser.close(); }, 30_000);
    page.setDefaultTimeout(5_000);
    await page.setContent(renderPanelHtml({ ...snapshot(), installed: true }));
    await page.locator('.views a[href="#library"]').click();
    await page.getByText("The library could not load.", { exact: true }).waitFor();
    const setup = page.locator("#view-library .libsetup");
    const hostConfig = { plugins: { slots: { memory: "memory-core" } } };
    const showPlan = async (switchMemory: boolean) => {
      const plan = planLibrary({ manifest: manifest(), hostConfig, mode: "team", switchMemory });
      await page.evaluate(({ plan, switchMemory }) => {
        const panel = window as unknown as {
          state: { live: unknown; inference: unknown };
          libSetupState(): object;
          render(): void;
        };
        panel.state.live = { knowledge: { enabled: false } };
        panel.state.inference = { library: { exists: false } };
        Object.assign(panel.libSetupState(), { choice: "knowledge", mode: "team", switchMemory, plan });
        panel.render();
      }, { plan: { changes: plan.changes, refusals: plan.refusals.map(r => r.message) }, switchMemory });
    };
    await showPlan(false);
    const submit = setup.getByRole("button", { name: "Set up", exact: true });
    expect(await submit.isDisabled()).toBe(true);
    if (process.env.CLAWSQUADS_CAPTURE_DIR) await setup.screenshot({ path: path.join(process.env.CLAWSQUADS_CAPTURE_DIR, "library-switch.png") });
    expect(await setup.getByRole("checkbox", { name: /all agents on this host/i }).count()).toBe(1);
    await showPlan(true);
    expect(await submit.isEnabled()).toBe(true);
    // This standalone page has no gateway. The real POST must leave the refusal on the form.
    await submit.click();
    await setup.getByText(/could not reach the gateway/i).waitFor();
    const retry = setup.getByRole("button", { name: "Retry setup" });
    expect(await retry.isEnabled()).toBe(true);
    if (process.env.CLAWSQUADS_CAPTURE_DIR) await setup.screenshot({ path: path.join(process.env.CLAWSQUADS_CAPTURE_DIR, "library-error.png") });
    await page.evaluate(() => {
      const panel = window as unknown as { state: { live: unknown }; clearErrors(): void; render(): void };
      panel.state.live = { knowledge: { enabled: true, missing: [] } };
      panel.clearErrors();
      panel.render();
    });
    await setup.getByText(/could not reach the gateway/i).waitFor();
    expect(await retry.isEnabled()).toBe(true);
    expect(await setup.getByRole("checkbox").count()).toBe(0);
    if (process.env.CLAWSQUADS_CAPTURE_DIR) await setup.screenshot({ path: path.join(process.env.CLAWSQUADS_CAPTURE_DIR, "library-retry.png") });
    await retry.click();
    await page.waitForFunction(() => (window as unknown as { state: { errorsAt: string } }).state.errorsAt === "libsetup");
    expect(await retry.isEnabled()).toBe(true);
  }, 20_000);

  it.runIf(process.env.CLAWSQUADS_BROWSER === "1")("updates member health, Swarm Sync eligibility and Guard retries in Chrome", async ({ onTestFinished }) => {
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    const page = await browser.newPage({ viewport: { width: 1160, height: 780 } });
    onTestFinished(async () => { await page.close(); await browser.close(); }, 30_000);
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const squad = manifest();
    const displayName = "R&D · Europe";
    squad.coordinator.identity = { name: displayName };
    const config = {
      agents: { entries: { atlas: {} }, defaults: { model: "local/planner", sandbox: { backend: "openshell" } } },
      plugins: { entries: { openshell: { enabled: true } } },
    };
    applyMemberConfigPatch(config, resolveSquadPolicy(squad, config).patch);
    await page.setContent(renderPanelHtml({ ...snapshot(), installed: true }));
    const denial = { at: Date.now(), member: "atlas", sandbox: "sb-atlas", binary: "/usr/bin/curl",
      port: 443, reason: "transparent_tcp_policy_denied", allowable: true };
    const showHealth = async (state: "unreachable" | "ready", requestAcp = false) => {
      const live: LiveData = {
        at: denial.at,
        gateway: { ok: true, ms: 1, data: { atlas: { known: true, workspaceMatches: true, model: "local/planner" } } },
        cards: { ok: true, ms: 1, data: { boardId: squad.id, byMember: {}, list: [], finished: [] } },
        usage: { ok: true, ms: 1, data: {} },
        knowledge: { enabled: false, memorySlot: null, store: null, missing: [], isolated: false },
        runs: { ok: true, ms: 1, data: { atlas: { sandboxed: true, backend: "openshell",
          openshell: { enabled: true, state, binds: 0 } } } },
        guard: { ok: true, ms: 1, data: { sandboxes: 1, events: [
          { ...denial, host: "files.example.com", denialId: "files", retry: "available" },
          { ...denial, host: "assets.example.com", denialId: "assets", retry: "queued" },
          { ...denial, host: "archive.example.com", denialId: "archive" },
        ] } },
      };
      const requested = structuredClone(squad);
      if (requestAcp) requested.coordinator.runtime = { type: "acp", acp: { agent: "codex", model: "code-large" } };
      live.matrix = memberMatrix(requested, config, live);
      expect(live.matrix.readiness.rows[0]).toMatchObject({ state: requestAcp ? "Review" : "Matches" });
      await page.evaluate((data) => {
        const panel = window as unknown as { state: { live: LiveData; catalog: unknown }; render(): void };
        panel.state.live = data;
        panel.state.catalog = {
          roles: [], domains: [],
          agents: { ok: true, data: [
            { id: "atlas", name: "Atlas", inSquad: "squad-alpha", model: "local/planner", workspace: "/s/private/atlas" },
            { id: "editor", name: "Editor", model: "local/writer", workspace: "/s/private/editor" },
          ] satisfies CatalogAgent[] },
          models: { ok: true, data: [{ key: "local/planner", local: true, available: true }] },
          skills: { ok: true, data: [] },
        };
        panel.render();
      }, live);
    };
    await showHealth("unreachable");
    await page.locator('.views a[href="#select"]').click();
    const members = page.locator("#view-select");
    await members.getByText("Check setup", { exact: true }).waitFor();
    await members.getByRole("table", { name: "Member matrix" })
      .getByRole("button", { name: displayName, exact: true }).waitFor({ timeout: 2_000 });
    if (process.env.CLAWSQUADS_CAPTURE_DIR) await page.screenshot({ path: path.join(process.env.CLAWSQUADS_CAPTURE_DIR, "members.png") });
    await page.evaluate(() => { location.hash = "#create"; });
    const create = page.locator("#view-create");
    await create.getByRole("heading", { name: "New squad" }).waitFor();
    expect(await create.locator(".mname").allTextContents()).toEqual(["Atlas", "Editor"]);
    expect(await create.locator(".mrow.off").textContent()).toContain("in squad-alpha");
    const geometry = await create.evaluate(view => {
      const box = (selector: string) => view.querySelector(selector)!.getBoundingClientRect();
      const top = ["[data-ask-agent]", '[data-f="name"]', '[data-f="backend"]'].map(box);
      return {
        rows: top.map(rect => [rect.top, rect.height]),
        ends: [box('[data-f="backend"]').right, box('[data-f="modelRouting"]').right, box(".mrow").right],
        arrows: Array.from(view.querySelectorAll("select"), el => getComputedStyle(el).backgroundPosition),
        centered: Array.from(view.querySelectorAll(".mrow"), row => {
          const controls = Array.from(row.querySelectorAll("input"), el => el.getBoundingClientRect());
          return controls.map(rect => rect.top + rect.height / 2);
        }),
      };
    });
    expect(new Set(geometry.rows.map(([y, h]) => y + h)).size).toBe(1);
    expect(new Set(geometry.rows.map(([y]) => y)).size).toBe(1);
    expect(new Set(geometry.ends).size).toBe(1);
    expect(new Set(geometry.arrows)).toEqual(new Set(["calc(100% - 19px) 50%, calc(100% - 13px) 50%"]));
    for (const centers of geometry.centered) expect(centers[0]).toEqual(centers[1]);
    if (process.env.CLAWSQUADS_CAPTURE_DIR) await page.screenshot({ path: path.join(process.env.CLAWSQUADS_CAPTURE_DIR, "roster.png") });
    expect(await create.locator('[data-f="backend"]').count()).toBe(1);
    expect(await create.locator('[data-f="backend"]').inputValue()).toBe("openshell");
    await create.locator('[data-f="backend"]').selectOption("docker");
    await showHealth("unreachable");
    expect(await create.locator('[data-f="backend"]').inputValue()).toBe("docker");
    await page.setViewportSize({ width: 390, height: 844 });
    await create.locator(".form > details > summary").filter({ hasText: "Advanced" }).click();
    expect(await create.evaluate(view => view.scrollWidth <= view.clientWidth)).toBe(true);
    const edges = await create.locator('.create-options :is(select, input[data-f="name"], details > summary, .mrow)').evaluateAll(nodes =>
      nodes.map(node => { const box = node.getBoundingClientRect(); return [box.left, box.right]; }));
    for (const edge of edges) expect(edge).toEqual(edges[0]);
    if (process.env.CLAWSQUADS_CAPTURE_DIR) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ fullPage: true, path: path.join(process.env.CLAWSQUADS_CAPTURE_DIR, "roster-mobile.png") });
    }
    await page.setViewportSize({ width: 1160, height: 780 });
    await page.locator('.views a[href="#select"]').click();
    await members.waitFor();
    expect(await page.locator("#view-cabinet").innerHTML()).toBe("");
    const originalCard = await members.locator(".pill.warn").first().elementHandle();
    await page.locator('.views a[href="#cabinet"]').click();
    await page.locator("#view-cabinet").getByRole("heading", { name: "Board", exact: true }).waitFor();
    await showHealth("ready");
    expect(await originalCard!.evaluate(node => node.isConnected)).toBe(true);
    await page.locator('.views a[href="#select"]').click();
    await members.getByText("Ready", { exact: true }).waitFor();
    await showHealth("ready", true);
    await members.getByText("Check setup", { exact: true }).waitFor();
    await members.locator(".readiness > summary").click();
    await members.getByText(/Requested ACP codex, OpenClaw has the native runtime/).waitFor();
    if (process.env.CLAWSQUADS_CAPTURE_DIR) await members.locator(".readiness").screenshot({
      path: path.join(process.env.CLAWSQUADS_CAPTURE_DIR, "acp.png"),
    });
    await showHealth("ready");

    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-browser-")));
    onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
    const workflow = { id: "release", name: "Release prep", goal: "Prepare release notes",
      steps: [{ id: "draft", title: "Draft release notes", runner: "atlas" }] };
    const team = { ...squad, sharedDir: path.join(root, "shared"), privateRoot: path.join(root, "private"), workflows: [workflow] };
    const runId = "release-01";
    const overview = page.locator("#swarm-overview-root");
    const sync = overview.getByRole("button", { name: "Sync Swarm", exact: true });
    const showSwarm = async (phase: "empty" | "eligible" | "stale") => {
      const data = await readSwarmOverview(team, runId);
      await page.evaluate(({ manifest, digest, data }) => {
        const panel = window as unknown as {
          SNAPSHOT: Extract<PanelSnapshot, { configured: true }>;
          state: { swarm: unknown }; render(): void;
        };
        panel.SNAPSHOT.manifest = manifest;
        panel.SNAPSHOT.manifestDigest = digest;
        panel.SNAPSHOT.squad.sharedDir = manifest.sharedDir;
        panel.state.swarm = { squad: manifest.id, digest, data };
        panel.render();
      }, { manifest: team, digest: savedManifestDigest(team), data });
      if (phase === "empty") {
        await page.locator('.views a[href="#workflows"]').click();
        await page.locator('#view-workflows .sub-pill[data-subtab="workflows:swarm"]').click();
      }
      await sync.waitFor();
      expect(await sync.isEnabled()).toBe(phase === "eligible");
      expect(await overview.getByRole("button", { name: "Export as Swarm" }).isEnabled()).toBe(true);
      if (phase === "empty") await overview.getByText("No Swarm runs yet.", { exact: false }).waitFor();
      else await overview.getByRole("heading", { name: "Prepare release notes" }).waitFor();
      if (phase === "stale") await overview.getByText(/does not match the saved revision/).waitFor();
      if (process.env.CLAWSQUADS_CAPTURE_DIR) await overview.screenshot({
        path: path.join(process.env.CLAWSQUADS_CAPTURE_DIR, `swarm-${phase}.png`),
      });
    };
    await showSwarm("empty");
    const exported = await exportSquadSwarmBundle(team, workflow, { runId });
    if (!exported.ok) throw new Error(exported.errors.join("; "));
    await showSwarm("eligible");
    workflow.steps[0]!.title = "Draft and review release notes";
    await showSwarm("stale");
    await page.locator('.views a[href="#fight"]').click();
    await page.locator("#view-fight .guard-line").click();
    await page.setViewportSize({ width: 390, height: 844 });
    const drawer = page.locator("#drawer");
    await drawer.getByText("Retry approved").waitFor();
    const once = drawer.getByRole("button", { name: "Allow once", exact: true });
    expect(await once.getAttribute("data-guard-denial")).toBe("files");
    expect(await drawer.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    expect(errors).toEqual([]);
    if (process.env.CLAWSQUADS_CAPTURE_DIR) await page.screenshot({ path: path.join(process.env.CLAWSQUADS_CAPTURE_DIR, "guard.png") });
    await page.evaluate(() => {
      const panel = window as unknown as { SNAPSHOT: Extract<PanelSnapshot, { configured: true }>; render(): void };
      panel.SNAPSHOT.squad.id = "second";
      panel.render();
    });
    expect(await members.innerHTML()).toBe("");
    expect(await create.innerHTML()).toBe("");
    expect(errors).toEqual([]);
  }, 60_000);

  it("embeds style, snapshot and runtime, and references no external resource", () => {
    const html = renderPanelHtml(snapshot());
    expect(html).toContain('<script type="application/json" id="snapshot">');
    expect(html).toContain("<style>");
    expect(html).toContain(PANEL_APP_SOURCE.slice(0, 40));
    expect(html).not.toMatch(/(src|href)=["']https?:/);
    expect(html).toContain('id="view-fight"'); expect(html).toContain('id="view-select"'); expect(html).toContain('id="view-cabinet"'); expect(html).toContain('id="view-results"');
  });

  it("uses the 6-tab Two-Tier primary nav while keeping all 10 view sections and graph styles", () => {
    const html = renderPanelHtml({ configured: true, team: { name: "T" }, squads: [] } as never);
    expect(html).toContain(
      '<nav class="views"><a href="#fight">Squad</a><a href="#cabinet">Board</a><a href="#workflows">Workflows</a><a href="#results">Results</a><a href="#select">Members</a><a href="#library">Library</a><a class="nav-create" href="#create">+ New squad</a>',
    );
    expect(html).toContain('<section class="view" id="view-workflows" hidden></section>');
    expect(html).toContain('<section class="view" id="view-workshop" hidden></section>');
    expect(html).toContain('<section class="view" id="view-records" hidden></section>');
    expect(html).toContain('<section class="view" id="view-journey" hidden></section>');
    expect(PANEL_APP_SOURCE).toContain('"#select", "#workflows", "#workshop", "#cabinet"');
    expect(PANEL_STYLE).toMatch(/#view-workflows \.node rect \{[^}]*fill: var\(--tile2\)/);
    expect(PANEL_STYLE).toMatch(/#view-workflows \.edge \{[^}]*stroke: color-mix\(in srgb, var\(--dim\) 70%, var\(--ink\)\)/);
    expect(PANEL_STYLE).not.toMatch(/#view-cabinet \.(node|edge)\b/);
  });

  it("adds the LIBRARY nav link, view section, and runtime to the configured shell", () => {
    const html = renderPanelHtml(snapshot());
    expect(html).toContain('href="#library"');
    expect(html).toContain('id="view-library"');
    expect(html).toContain(LIBRARY_APP_SOURCE.slice(0, 40));
  });

  it("carries LIBRARY_APP_SOURCE on the unconfigured shell too, but no library nav or section", () => {
    const html = renderPanelHtml({ configured: false, reason: "no squad manifest configured", squads: [], squadsDir: "/s", presets: [] });
    expect(html).toContain(LIBRARY_APP_SOURCE.slice(0, 40));
    expect(html).not.toContain('href="#library"');
    expect(html).not.toContain('id="view-library"');
  });

  it("carries the squad switcher in the marquee", () => {
    const html = renderPanelHtml(snapshot());
    expect(html).toContain('<select id="squad-switch"');
  });

  it("renders the unconfigured state with the config key and the CREATE runtime shell", () => {
    // Task 10: the unconfigured page now carries the same runtime as the configured one (nav,
    // one view-create section, the drawer, the embedded snapshot, PANEL_APP_SOURCE) so the tab can
    // offer "New squad" with nothing configured yet — this replaces the earlier "no runtime" shape.
    const html = renderPanelHtml({ configured: false, reason: "no squad manifest configured", squads: [], squadsDir: "/s", presets: [] });
    expect(html).not.toContain('class="panel unopened"');
    expect(html).toContain('id="snapshot"');
    expect(html).toContain('id="view-create"');
    expect(html).toContain('<a href="#create">Create</a>');
    expect(html).toContain(PANEL_APP_SOURCE.slice(0, 40));
  });

  it("says in plain words which squad does not open and keeps the file path and the reader's output behind a disclosure", async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-unopened-")));
    try {
      const body = { id: "media", sharedDir: "/s/shared", privateRoot: "/s/private", coordinator: { id: "lead" } };
      await fs.mkdir(path.join(root, "media"));
      await fs.writeFile(path.join(root, "media", "squad.json"), JSON.stringify({ version: 1, ...body }));
      await fs.mkdir(path.join(root, "alpha"));
      await fs.writeFile(path.join(root, "alpha", "squad.json"), JSON.stringify({ schemaVersion: 1, ...body, id: "alpha", name: "Alpha Squad" }));
      const squads = squadListItems(createSquadRegistry({ squadsDir: root }).list());
      const html = renderPanelHtml({ configured: false, reason: "no squad manifest configured", squads, squadsDir: root, presets: [] });
      const notice = html.slice(html.indexOf('<section class="panel unopened">'), html.indexOf('<section class="view" id="view-create">'));
      expect(notice).toContain("<h2>1 squad can't be opened</h2>");
      expect(notice).toContain("ClawSquads can't use its squad file as it is. Fix a file and its squad opens here again.");
      expect(notice).toContain('<span class="unopened-name">media</span><span class="chip err">2 settings don&#39;t match</span><span class="unopened-settings"><code>schemaVersion</code><code>version</code></span>');
      const shown = notice.replace(/<details[\s\S]*?<\/details>/g, "");
      expect(shown).not.toContain("squad.json");
      expect(shown).not.toContain("Invalid input");
      expect(shown).not.toContain("clawsquads init");
      expect(notice).toContain(`<details class="unopened-tech"><summary>Technical details</summary><div class="unopened-file"><code>${path.join(root, "media", "squad.json")}</code>`);
      expect(notice).toContain("<li>schemaVersion: Invalid input: expected 1</li><li>version: Invalid input: expected string, received number</li>");
      expect(notice).toContain('<a class="btn ghost sm" href="?squad=alpha">Alpha Squad</a>');
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("names a squad id nothing answers to", () => {
    const html = renderPanelHtml({ configured: false, reason: 'unknown squad "nope"', unknownSquad: "nope", squads: [], squadsDir: "/s", presets: [] });
    expect(html).toContain("<h2>There is no squad named &quot;nope&quot; here</h2>");
  });

  it("renders manifest parse errors as text", () => {
    const html = renderPanelHtml({ configured: false, reason: "manifest invalid", errors: ["specialists.0.id: <bad>"], squads: [], squadsDir: "/s", presets: [] });
    expect(html).toContain("specialists.0.id: &lt;bad&gt;");
  });

  it("shows the team name, escaped, as the frame title and never as markup", () => {
    const html = renderPanelHtml(snapshot("planner", "<script>Evil</script>"));
    expect(html).toContain("&lt;script&gt;Evil&lt;/script&gt;");
    expect(html).not.toContain("<script>Evil</script>");
    expect(html).toMatch(/<title>&lt;script&gt;Evil&lt;\/script&gt;<\/title>/);
  });
});

describe("PANEL_APP_SOURCE", () => {
  it("is syntactically valid JavaScript", () => {
    expect(() => new Function(PANEL_APP_SOURCE)).not.toThrow();
  });
  it("is syntactically valid concatenated with LIBRARY_APP_SOURCE, as the shell embeds them", () => {
    expect(() => new Function(PANEL_APP_SOURCE + LIBRARY_APP_SOURCE)).not.toThrow();
  });
  it("uses the documented hash routes and the live endpoint", () => {
    expect(PANEL_APP_SOURCE).toContain('"#fight"'); expect(PANEL_APP_SOURCE).toContain('"#select"'); expect(PANEL_APP_SOURCE).toContain('"#cabinet"'); expect(PANEL_APP_SOURCE).toContain('"#results"'); expect(PANEL_APP_SOURCE).toContain('"#library"');
    // Task 9 splits the literal to thread squadQuery() between the flag and the token.
    expect(PANEL_APP_SOURCE).toContain('"?live=1" + squadQuery()');
  });

  it("skips absent view sections before clearing or hiding them on the unconfigured shell", () => {
    const section = PANEL_APP_SOURCE.indexOf('var sec = document.getElementById("view-" + v.slice(1));');
    const guard = PANEL_APP_SOURCE.indexOf("if (!sec) continue;", section);
    expect(section).toBeGreaterThan(-1);
    expect(guard).toBeGreaterThan(section);
    expect(guard).toBeLessThan(PANEL_APP_SOURCE.indexOf("sec.hidden", section));
    expect(guard).toBeLessThan(PANEL_APP_SOURCE.indexOf("sec.textContent", section));
  });

  it("carries the edit model's functions and posts to the manifest endpoint as text/plain", () => {
    expect(PANEL_APP_SOURCE).toContain("function formForMember");
    expect(PANEL_APP_SOURCE).toContain("function formForEphemeral");
    expect(PANEL_APP_SOURCE).toContain("function formForSquad");
    expect(PANEL_APP_SOURCE).toContain("function formForArchetype");
    expect(PANEL_APP_SOURCE).toContain("function buildProposedManifest");
    expect(PANEL_APP_SOURCE).toContain("/plugins/clawsquads/panel/manifest");
    expect(PANEL_APP_SOURCE).toContain("text/plain");
  });

  it("carries the SQUAD stage's one action strip and no MOVES <select> (D6: ADD, SETTINGS, DISPATCH BOARD — ASSIGN TASK left the strip, WORK replaced it)", () => {
    expect(PANEL_APP_SOURCE).not.toContain("data-moves");
    expect(PANEL_APP_SOURCE).not.toContain('aria-label="Moves"');
    expect(PANEL_APP_SOURCE).toContain("function stripFor");
    expect(PANEL_APP_SOURCE).toContain('target: "/add=*"');
    expect(PANEL_APP_SOURCE).toContain('attr: "move", target: "dispatch"');
    expect(PANEL_APP_SOURCE).toContain('target: "/node=squad"');
    expect(PANEL_APP_SOURCE).toContain("DISPATCH BOARD");
    expect(PANEL_APP_SOURCE).toContain('label: "SETTINGS"');
  });

  it("gives the SQUAD view a WORK form that posts an assign action, not the drawer", () => {
    expect(PANEL_APP_SOURCE).toContain("function giveWork");
    expect(PANEL_APP_SOURCE).toContain('data-work="task"');
    expect(PANEL_APP_SOURCE).toContain("data-work-pick");
    expect(PANEL_APP_SOURCE).not.toContain('data-work="member"');
    expect(PANEL_APP_SOURCE).toContain("data-give-work");
  });

  it("posts the action route with the current nonce and never references an external resource", () => {
    expect(PANEL_APP_SOURCE).toContain("/plugins/clawsquads/panel/action");
    expect(PANEL_APP_SOURCE).toContain('{ action: "dispatch", args: { confirm: true } }');
    expect(PANEL_APP_SOURCE).not.toMatch(/https?:\/\//);
  });
});

// Two typography tiers — DISPLAY (Pixelify Sans, only the squad name, view titles, the JOURNEY HUD and
// the victory banner) and CONTENT (Nunito, everything else, in sentence case).
describe("PANEL_STYLE typography tiers", () => {
  it("keeps every font-size in PANEL_STYLE at or above the 12px floor", () => {
    const sizes = [...PANEL_STYLE.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1]));
    expect(sizes.length).toBeGreaterThan(30);
    for (const size of sizes) expect(size).toBeGreaterThanOrEqual(12);
  });

  it("keeps the LIBRARY canvas label font at or above the 12px floor", () => {
    const sizes = [...LIBRARY_APP_SOURCE.matchAll(/\.font = "(\d+(?:\.\d+)?)px /g), ...LIBRARY_APP_SOURCE.matchAll(/Math\.max\((\d+), Math\.round\(rad/g)].map((m) => Number(m[1]));
    expect(sizes.length).toBeGreaterThan(2);
    for (const size of sizes) expect(size).toBeGreaterThanOrEqual(12);
  });

  it("defaults body to the CONTENT tier: system sans, normal case, no letter-spacing", () => {
    const bodyRule = PANEL_STYLE.match(/\nbody \{([^}]*)\}/);
    expect(bodyRule).not.toBeNull();
    const decl = bodyRule![1];
    expect(decl).toContain("font-family: var(--font-content)");
    expect(decl).toContain("text-transform: none");
    expect(decl).toContain("letter-spacing: 0;");
    expect(PANEL_STYLE).toMatch(/--font-content:\s*"Nunito", -apple-system/);
  });

  // The DISPLAY tier's casing is skin-driven (skin `shape.caseStyle`): Campfire reads as sentence
  // case, arcade and crt may still shout, but only in the two display places.
  it("keeps the DISPLAY tier to the JOURNEY percent and the victory banner, weight 500, no shadow", () => {
    const groupMatch = PANEL_STYLE.match(/\.jpct,[\s\S]*?\{\n([\s\S]*?)\n\}/);
    expect(groupMatch).not.toBeNull();
    for (const selector of [".jpct", "#victory .v-title"]) expect(groupMatch![0]).toContain(selector);
    for (const selector of ["nav.views a", ".marquee", ".vhead h1", ".home-head", ".jhud .pill", "#victory .v-sub"]) expect(groupMatch![0]).not.toContain(selector);
    expect(groupMatch![1]).toContain("font-family: var(--font-display)");
    expect(groupMatch![1]).toContain("font-weight: 500");
    expect(groupMatch![1]).toContain("text-shadow: none");
    expect(groupMatch![1]).toContain("text-transform: var(--case-transform)");
    expect(PANEL_STYLE).toMatch(/--case-transform:\s*none;/);
    expect(PANEL_STYLE).toMatch(/--font-display:\s*"Instrument Sans"/);
  });

  it("uses no Courier New in the root defaults and sets buttons in the CONTENT face", () => {
    const root = PANEL_STYLE.match(/:root \{[\s\S]*?\n\}/)![0];
    expect(root).not.toContain("Courier New");
    expect(PANEL_STYLE).toMatch(/button\.btn \{[^}]*font-family: var\(--font-content\)/);
    expect(PANEL_STYLE).toMatch(/\.btn \{[^}]*font-size: 15px/);
  });

  it("sets the squad name and view titles in the content font, and the display font nowhere but the JOURNEY percent and victory banner", () => {
    expect(PANEL_STYLE).toMatch(/\.home-head \.hh-name \{[^}]*font-family: var\(--font-content\)[^}]*font-size: 34px[^}]*font-weight: 900[^}]*letter-spacing: -0\.01em[^}]*text-shadow: none/);
    expect(PANEL_STYLE).toMatch(/\.vhead h1 \{[^}]*font-family: var\(--font-content\)[^}]*font-weight: 800[^}]*font-size: 24px/);
    const rules = [...PANEL_STYLE.matchAll(/([^{}\n][^{}]*)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1]!.trim(), body: m[2]! }));
    const displayRules = rules.filter((r) => /var\(--font-display\)/.test(r.body));
    expect(displayRules.length).toBeGreaterThan(0);
    for (const r of displayRules) expect(r.selector).toMatch(/\.jpct|#victory \.v-title/);
    for (const r of displayRules.filter((d) => /font-size:/.test(d.body))) expect(Number(/font-size: (\d+)px/.exec(r.body)![1])).toBeGreaterThanOrEqual(20);
  });

  it("applies the display face and the case transform only in the two display places", () => {
    const rules = [...PANEL_STYLE.matchAll(/([^{}\n][^{}]*)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1]!.trim(), body: m[2]! }));
    const allowed = /\.jpct|#victory \.v-title/;
    const offenders = rules.filter((r) => (/var\(--font-display\)|var\(--case-transform\)|text-transform:\s*uppercase/.test(r.body)) && !allowed.test(r.selector));
    expect(offenders.map((r) => r.selector)).toEqual([]);
  });

  it("spaces the home column: hint 10px under the bar, chips 10px under the hint, Right now 28px under that, and no reserved block for an idle progress bar", () => {
    expect(PANEL_STYLE).toMatch(/\.cmd-note \{ margin: 10px 0 0;/);
    expect(PANEL_STYLE).toMatch(/\.hint-chips \{[^}]*margin-top: 10px;/);
    expect(PANEL_STYLE).toMatch(/\.rn \{ margin-top: 28px; \}/);
    expect(PANEL_STYLE).toMatch(/\.cmd-under \.prog:not\(\.on\) \{ display: none; \}/);
  });

  it("hides the shared marquee title and old switcher on every view", () => {
    expect(PANEL_STYLE).toMatch(/\n\.marquee \.small, \.marquee \.big, #squad-switch \{ display: none; \}/);
    expect(PANEL_STYLE).not.toContain("html.home .marquee");
  });

  it("sets the top bar's freshness line and version in the content font, 12px, dim, no uppercase", () => {
    expect(PANEL_STYLE).toMatch(/\.views \.upd \{[^}]*font-family: var\(--font-content\)[^}]*text-transform: none[^}]*color: var\(--dim\); font-size: 12px/);
    expect(PANEL_STYLE).toMatch(/\.views \.ver \{[^}]*font-family: var\(--font-content\)[^}]*text-transform: none[^}]*color: var\(--dim\); font-size: 12px/);
  });

  it("bundles Nunito and Pixelify Sans as data-URL font faces at the start of the stylesheet", () => {
    const html = renderPanelHtml(snapshot());
    expect(html).toMatch(/@font-face \{ font-family: "Nunito";[^}]*src: url\(data:font\/woff2;base64,/);
    expect(html).toMatch(/@font-face \{ font-family: "Pixelify Sans";[^}]*src: url\(data:font\/woff2;base64,/);
    expect(PANEL_STYLE.startsWith("@font-face")).toBe(true);
  });

  it("gives soft, hairline skins one panel surface: tile fill, hairline border, token radius, no coloured outline", () => {
    expect(PANEL_STYLE).toMatch(/html\.soft \.panel[\s\S]*?\{\s*background: var\(--tile\); border: 1px solid var\(--border-subtle\); border-radius: var\(--radius\);/);
    expect(PANEL_STYLE).toMatch(/html\.soft \.btn \{[^}]*background: var\(--accent-fill\); color: var\(--on-accent\); border: none;/);
    expect(PANEL_STYLE).toMatch(/html\.soft \.views a\.on \{[^}]*border-bottom-color: var\(--gold\)/);
    expect(renderPanelHtml(snapshot())).toMatch(/<html lang="en" class="soft(?: openclaw-native)?">/);
  });
});

describe("PANEL_STYLE BOARD layout", () => {
  it("lays the BOARD's stat tiles in one row of five, three across at or under 900px, with 28px numbers", () => {
    expect(PANEL_STYLE).toMatch(/#view-cabinet \.bstats \{[^}]*grid-template-columns: repeat\(5, minmax\(0, 1fr\)\)/);
    expect(PANEL_STYLE).toMatch(/@media \(max-width: 900px\) \{ #view-cabinet \.bstats \{[^}]*repeat\(3, minmax\(0, 1fr\)\)/);
    expect(PANEL_STYLE).toMatch(/#view-cabinet \.btile b \{[^}]*font-size: 28px[^}]*font-weight: 900[^}]*color: var\(--ink\)/);
    expect(PANEL_STYLE).toMatch(/#view-cabinet \.btile small \{[^}]*font-size: 13px[^}]*color: var\(--dim\)/);
    expect(PANEL_STYLE).not.toContain("board-top");
  });

  it("centres the content in a 1360px wrapper with 24px side padding, 16px at or under 800px", () => {
    expect(PANEL_STYLE).toMatch(/\.wrap \{ width: 100%; max-width: 1360px; margin: 0 auto; padding: 24px 24px 56px; \}/);
    expect(PANEL_STYLE).toMatch(/@media \(max-width: 800px\) \{ \.wrap \{ padding: 16px 16px 40px; \} \}/);
  });

  it("sizes the body at 15px, nav items at 13px in 40px targets, and view headings at 24px", () => {
    expect(PANEL_STYLE.match(/\nbody \{([^}]*)\}/)![1]).toContain("font-size: 15px");
    expect(PANEL_STYLE).toMatch(/\.views \{[^}]*font-size: 13px/);
    expect(PANEL_STYLE).toMatch(/\.views a \{[^}]*min-height: 40px/);
    expect(PANEL_STYLE).toMatch(/\.vhead h1 \{[^}]*font-size: 24px/);
  });
});

describe("version stamp", () => {
  it("shows the running build in the nav, with the full facts on hover", () => {
    const html = renderPanelHtml(snapshot(), { name: "clawsquads", version: "0.2.0", commit: "75ab7237", dirty: false, builtAt: "2026-10-05T17:00:00.000Z" });
    expect(html).toContain('<span class="ver" title="clawsquads 0.2.0, commit 75ab7237, built 2026-10-05T17:00:00.000Z">v0.2.0 (75ab7237)</span>');
  });
});

describe("creature avatars and Members section copy", () => {
  it("keeps :has(> svg.creature) bounded with inline-flex and no !important overrides that hide coordinator rings or circular badges", () => {
    const rule = PANEL_STYLE.match(/:is\(\.face, \.wface\):has\(> svg\.creature\)\s*\{([^}]*)\}/);
    expect(rule).not.toBeNull();
    const decl = rule![1]!;
    expect(decl).toContain("display: inline-flex;");
    expect(decl).toContain("align-items: center;");
    expect(decl).toContain("justify-content: center;");
    expect(decl).toContain("flex-shrink: 0;");
    expect(decl).toContain("padding: 0;");
    expect(decl).not.toMatch(/padding:\s*[\d.]+%/);
    expect(decl).toContain("overflow: hidden;");
    expect(decl).toContain("box-sizing: border-box;");
    expect(decl).not.toContain("!important");

    const svgRule = PANEL_STYLE.match(/:is\(\.face, \.wface\) > svg\.creature\s*\{([^}]*)\}/);
    expect(svgRule).not.toBeNull();
    expect(svgRule![1]).toContain("min-width: 0;");
    expect(svgRule![1]).toContain("min-height: 0;");
    expect(svgRule![1]).toContain("max-width: 100%;");
    expect(svgRule![1]).toContain("max-height: 100%;");

    for (const sel of [".frow .face.avatar.sm", ".guard-row .face.avatar.sm", "#view-results .fin-row .face.avatar.sm, #view-results .rt-table .face.avatar.sm"]) {
      expect(PANEL_STYLE).toContain(`${sel} { width: 32px; height: 32px; max-width: 32px; max-height: 32px; overflow: hidden;`);
    }

    expect(PANEL_STYLE).toContain(
      ".card.coordinator .face.avatar:has(> svg.creature), .tile.coordinator .face.avatar:has(> svg.creature) { background: var(--tile2); box-shadow: 0 0 0 2px var(--gold); }",
    );
  });

  it("keeps the roster on Members: Squad draws no member grid", () => {
    expect(PANEL_APP_SOURCE).not.toContain("function renderMemberCards");
    expect(PANEL_APP_SOURCE).not.toContain("<h2>The crew");
  });
});
