import fs from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OpenClawPluginApi } from "../../../api.js";
import { createHostModelsCache } from "../../../src/control-ui/data/catalog.js";
import { runPanelAction } from "../../../src/control-ui/panel/panel-actions.js";
import { renderPanelHtml } from "../../../src/control-ui/panel/panel-html.js";
import { PANEL_PATH, registerControlUiPanel } from "../../../src/control-ui/register.js";
import type { RouteHandler } from "../../../src/control-ui/register/types.js";
import { openLedger } from "../../../src/ledger/store.js";
import { listManifestHistory } from "../../../src/manifest/squad-history.js";
import { loadCatalogModels } from "../../../src/host/catalog/host-catalog.js";
import { savedManifestDigest, writeManifestAtomic } from "../../../src/manifest/manifest-write.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";
import type { ClawCommandResult, ClawCommandRunner } from "../../../src/runners/claws-add-runner.js";
import { runSquadDoctor } from "../../../src/squad/health/squad-doctor.js";
import { createSquadRegistry } from "../../../src/squad/squad-registry.js";
import { harness, ok } from "../../helpers/panel-actions-harness.js";
import { loadTab } from "../../helpers/tab-script.js";

const tmpRoots: string[] = [];

function mediaSquad(overrides: Record<string, unknown> = {}): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "media-demo",
    sharedDir: "/srv/squads/media-demo/shared",
    privateRoot: "/srv/squads/media-demo/private",
    coordinator: { id: "media-lead", role: "media director", identity: { name: "Lead" } },
    specialists: [],
    ephemerals: [
      { id: "music", purpose: "Generate music and audio stems" },
      { id: "visuals", purpose: "Generate video scenes and storyboards" },
      { id: "release", purpose: "Release packet metadata and checklist", thinking: "low" },
    ],
    ...overrides,
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

const CATALOG_JSON = JSON.stringify({
  models: [
    { key: "alpha/reasoning-pro", name: "Reasoning Pro", available: true, local: false, input: "text+image", contextWindow: 200_000, tags: ["reasoning"] },
    { key: "beta/media-omni", name: "Media Omni", available: true, local: false, input: "text+image+audio+video", contextWindow: 500_000, tags: ["multimodal"] },
    { key: "gamma/fast-mini", name: "Fast Mini", available: true, local: false, input: "text", contextWindow: 128_000, tags: ["fast", "cheap"] },
    { key: "local/small-8b", name: "Small Local", available: true, local: true, input: "text", contextWindow: 32_000, tags: ["fast"] },
    { key: "delta/offline", name: "Offline", available: false, local: false, input: "text+audio+video" },
  ],
});

afterEach(async () => {
  while (tmpRoots.length) await fs.rm(tmpRoots.pop()!, { recursive: true, force: true });
});

function readModelCatalog(run: ClawCommandRunner) {
  const cache = createHostModelsCache(60_000, () => loadCatalogModels(run, Promise.resolve(undefined)));
  return async () => {
    const models = await cache.get();
    if (!models.ok) throw new Error(models.reason);
    return models.data;
  };
}

describe("runPanelAction: model-suggest and model-suggest-apply", () => {
  it("caches host catalog reads without triggering refresh subprocess storms", async () => {
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>(async () => ok(CATALOG_JSON));
    const squad = mediaSquad();
    const { deps } = harness({
      readModelCatalog: readModelCatalog(run),
      now: () => 1_000,
      readHostConfig: () => ({ agents: { defaults: { model: { primary: "alpha/reasoning-pro" }, subagents: { model: { primary: "alpha/reasoning-pro" } } } } }),
    }, squad);

    const first = await runPanelAction(deps, "model-suggest", {});
    const second = await runPanelAction(deps, "model-suggest", {});

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0]).not.toContain("--refresh");
    expect((first as { homogeneousDefault: boolean }).homogeneousDefault).toBe(true);
    expect((first as { suggestions: Array<{ label: string }> }).suggestions.every((s) => s.label.length > 0)).toBe(true);
  });

  it("coalesces concurrent model-suggest calls into one catalog read", async () => {
    const started = Promise.withResolvers<void>();
    const result = Promise.withResolvers<ClawCommandResult>();
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>(() => {
      started.resolve();
      return result.promise;
    });
    const { deps } = harness({ readModelCatalog: readModelCatalog(run) }, mediaSquad());

    const p1 = runPanelAction(deps, "model-suggest", {});
    const p2 = runPanelAction(deps, "model-suggest", {});
    await started.promise;
    result.resolve(ok(CATALOG_JSON));
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("rejects unavailable, unknown, duplicate, or host-attached updates without touching disk", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-model-suggest-"));
    tmpRoots.push(dir);
    const manifestPath = path.join(dir, "squad.json");
    const squad = mediaSquad({ coordinator: { id: "host-lead", role: "director", source: "host" } });
    await writeManifestAtomic(manifestPath, squad, { actor: "test" });
    const before = await fs.readFile(manifestPath, "utf8");

    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>(async () => ok(CATALOG_JSON));
    const { deps } = harness({ readModelCatalog: readModelCatalog(run), manifestPath, writeManifest: writeManifestAtomic }, squad);
    const baseDigest = savedManifestDigest(squad);
    const apply = (updates: Array<{ id: string; model: string }>) => runPanelAction(deps, "model-suggest-apply", { updates, baseDigest });

    expect((await apply([])).ok).toBe(false);
    expect((await apply([{ id: "music", model: "ghost/not-real" }])).ok).toBe(false);
    expect((await apply([{ id: "music", model: "delta/offline" }])).ok).toBe(false);
    expect((await apply([{ id: "host-lead", model: "alpha/reasoning-pro" }])).ok).toBe(false);
    expect((await apply([{ id: "missing", model: "gamma/fast-mini" }])).ok).toBe(false);
    // Partial valid + invalid batch must write nothing.
    expect((await apply([
        { id: "music", model: "beta/media-omni" },
        { id: "release", model: "delta/offline" },
    ])).ok).toBe(false);

    expect(await fs.readFile(manifestPath, "utf8")).toBe(before);
  });

  it("rejects remote models when modelRouting is local-only", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-model-local-"));
    tmpRoots.push(dir);
    const manifestPath = path.join(dir, "squad.json");
    const squad = mediaSquad({ modelRouting: "local-only" });
    await writeManifestAtomic(manifestPath, squad, { actor: "test" });

    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>(async () => ok(CATALOG_JSON));
    const { deps } = harness({ readModelCatalog: readModelCatalog(run), manifestPath, writeManifest: writeManifestAtomic }, squad);

    const refused = await runPanelAction(deps, "model-suggest-apply", {
      baseDigest: savedManifestDigest(squad),
      updates: [{ id: "release", model: "gamma/fast-mini" }],
    });
    expect(refused.ok).toBe(false);
    expect((refused as { errors: string[] }).errors[0]).toMatch(/local/i);
  });

  it("updates only the selected managed agent when a suggestion is accepted", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-model-agent-"));
    tmpRoots.push(dir);
    const manifestPath = path.join(dir, "squad.json");
    const squad = mediaSquad({ specialists: [{ id: "writer", source: "host", role: "writer" }] });
    await writeManifestAtomic(manifestPath, squad, { actor: "test" });
    const entries = { "media-lead": { model: "alpha/reasoning-pro" }, writer: { model: "beta/media-omni" } };
    const host = { agents: { entries } };
    const { deps } = harness({
      manifestPath, writeManifest: writeManifestAtomic, readHostConfig: () => host,
      mutateConfig: async ({ mutate }) => mutate(host),
      readModelCatalog: async () => JSON.parse(CATALOG_JSON).models,
    }, squad);
    const accept = (id: string) => runPanelAction(deps, "model-suggest-apply", {
      baseDigest: savedManifestDigest(squad), updates: [{ id, model: "gamma/fast-mini" }],
    });
    expect(await accept("writer")).toMatchObject({ ok: false });
    expect(await accept("media-lead")).toMatchObject({ ok: true });
    expect(entries.writer.model).toBe("beta/media-omni");
    expect(entries["media-lead"].model).toBe("gamma/fast-mini");
  });

  it("writes valid updates atomically against the reviewed manifest revision", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-model-apply-"));
    tmpRoots.push(dir);
    const manifestPath = path.join(dir, "squad.json");
    const squad = mediaSquad();
    await writeManifestAtomic(manifestPath, squad, { actor: "test" });

    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>(async () => ok(CATALOG_JSON));
    const { deps } = harness({
      readModelCatalog: readModelCatalog(run),
      manifestPath,
      writeManifest: writeManifestAtomic,
    }, squad);

    const res = await runPanelAction(deps, "model-suggest-apply", {
      baseDigest: savedManifestDigest(squad),
      updates: [
        { id: "music", model: "beta/media-omni" },
        { id: "release", model: "gamma/fast-mini" },
      ],
    });
    expect(res).toEqual({
      ok: true,
      applied: [
        { id: "music", model: "beta/media-omni" },
        { id: "release", model: "gamma/fast-mini" },
      ],
      updatedCount: 2,
    });

    const saved = JSON.parse(await fs.readFile(manifestPath, "utf8")) as SquadManifest;
    expect(saved.ephemerals.find((e) => e.id === "music")?.model).toBe("beta/media-omni");
    expect(saved.ephemerals.find((e) => e.id === "release")?.model).toBe("gamma/fast-mini");
    expect(saved.ephemerals.find((e) => e.id === "visuals")?.model).toBeUndefined();

    const history = await listManifestHistory(manifestPath);
    expect(history.revisions.length).toBeGreaterThanOrEqual(1);
    expect(history.current?.summary).toContain("model suggestions");
  });

  it("refuses suggestions reviewed before another model update", async () => {
    const old = mediaSquad();
    const changed = structuredClone(old);
    changed.ephemerals[0]!.model = "local/small-8b";
    const writeManifest = vi.fn<typeof writeManifestAtomic>();
    const { deps } = harness({ writeManifest }, changed);
    expect(await runPanelAction(deps, "model-suggest-apply", {
      baseDigest: savedManifestDigest(old),
      updates: [{ id: "music", model: "beta/media-omni" }],
    })).toEqual({ ok: false, errors: ["This squad changed. Ask for model suggestions again."] });
    expect(writeManifest).not.toHaveBeenCalled();
  });
});

describe("Member Matrix model suggestion UI bundle", () => {
  it.runIf(process.env.CLAWSQUADS_BROWSER === "1")("reviews and saves selected models through the served panel in Chrome", async ({ onTestFinished }) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-model-chrome-"));
    tmpRoots.push(dir);
    const manifestPath = path.join(dir, "squad.json");
    const base = mediaSquad();
    const manifest = mediaSquad({
      sharedDir: path.join(dir, "shared"),
      privateRoot: path.join(dir, "private"),
      ephemerals: [
        ...base.ephemerals.map((eph) => eph.id === "music" ? { ...eph, purpose: `${eph.purpose} Follow skills/music-guide/SKILL.md.` } : eph),
        ...Array.from({ length: 5 }, (_, i) => ({ id: `notes-${i}`, purpose: "Summarize notes" })),
      ],
    });
    await fs.mkdir(path.join(dir, "skills", "music-guide"), { recursive: true });
    await fs.writeFile(path.join(dir, "skills", "music-guide", "SKILL.md"), "# Music guide\n");
    await writeManifestAtomic(manifestPath, manifest);
    const registry = createSquadRegistry({ squadsDir: dir, extraManifestPaths: () => [manifestPath] });
    const routes = new Map<string, RouteHandler>();
    const api = {
      registerHttpRoute: ({ path: route, handler }: { path: string; handler: RouteHandler }) => routes.set(route, handler),
      session: { controls: { registerControlUiDescriptor: () => {} } },
      on: () => {},
    } as unknown as OpenClawPluginApi;
    registerControlUiPanel(api, {
      registry,
      hostConfig: { agents: { defaults: { model: "alpha/reasoning-pro" }, entries: { "media-lead": { workspace: dir } } } },
      ledger: openLedger(":memory:"),
      ledgerPath: path.join(dir, "ledger.sqlite"),
      prewarm: false,
      run: async ([command]) => ok(command === "models" ? CATALOG_JSON : command === "agents" ? "[]" : '{"cards":[],"skills":[]}'),
    });
    const server = createServer((req, res) => {
      const route = new URL(req.url ?? "/", "http://localhost").pathname;
      const handle = routes.get(route);
      if (!handle) { res.writeHead(404).end(); return; }
      void handle(req, res).catch(() => res.writeHead(500).end());
    });
    onTestFinished(() => { server.closeAllConnections(); server.close(); });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Panel test server has no port.");
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch({ headless: true, channel: "chrome" });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    onTestFinished(async () => { await page.close(); await browser.close(); }, 30_000);
    page.setDefaultTimeout(5_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${address.port}${PANEL_PATH}#select`);
    const members = page.locator("#view-select");
    await members.getByRole("button", { name: "Ask for model suggestions" }).click();
    const suggestions = members.getByRole("region", { name: "Model suggestions" });
    const selected = suggestions.getByRole("checkbox", { name: "Select Music" });
    await selected.waitFor();
    expect(await selected.locator("xpath=ancestor::tr").innerText()).toContain("media-omni");
    for (const checkbox of await suggestions.getByRole("checkbox").all()) {
      if (await checkbox.getAttribute("aria-label") !== "Select Music") await checkbox.uncheck();
    }
    const wiring = members.locator(".wirewrap");
    expect(await wiring.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.setViewportSize({ width: 720, height: 900 });
    expect(await wiring.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    expect(await suggestions.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await suggestions.getByRole("button", { name: "Apply selected (1)" }).click();
    await members.getByText("Applied 1 model update.", { exact: true }).waitFor();
    expect(registry.get(manifest.id)?.manifest?.ephemerals.find((role) => role.id === "music")?.model).toBe("beta/media-omni");
    expect(registry.get(manifest.id)?.manifest?.ephemerals.find((role) => role.id === "release")?.model).toBeUndefined();
    expect((await listManifestHistory(manifestPath)).current?.summary).toBe("model suggestions (music)");

    await members.getByRole("tab", { name: "Staffing & Health" }).click();
    const unbound = members.locator('[data-health-code="ephemeral-prose-skill-unbound"]');
    expect(await unbound.locator(".health-group-meta").evaluate((node) => getComputedStyle(node).flexBasis)).toBe("auto");
    expect(await unbound.locator(".health-item-body").first().evaluate((node) => getComputedStyle(node).flexBasis)).toBe("auto");
    const quickFix = unbound.locator('[data-health-fix="bind-skills:music"]');
    await quickFix.focus();
    await page.evaluate(() => (window as unknown as { poll: () => Promise<void> }).poll());
    expect(await quickFix.evaluate((node) => node === document.activeElement)).toBe(true);
    await quickFix.press("Enter");
    await quickFix.waitFor({ state: "detached" });
    expect(registry.get(manifest.id)?.manifest?.ephemerals.find((role) => role.id === "music")?.skills).toEqual(["skills/music-guide/SKILL.md"]);
    expect(registry.get(manifest.id)?.manifest?.ephemerals.find((role) => role.id === "release")?.skills).toBeUndefined();
    expect(errors).toEqual([]);
  }, 30_000);

  it.each(["roster", "staffing"])("loads and dismisses suggestions from %s", async (subtab) => {
    const postDeferred = Promise.withResolvers<unknown>();
    const post = vi.fn(() => postDeferred.promise);
    const squad = subtab === "staffing"
      ? mediaSquad({
          ephemerals: [
            { id: "music", purpose: "Generate music and audio stems", model: "alpha/reasoning-pro" },
            { id: "visuals", purpose: "Generate video scenes and storyboards", model: "alpha/reasoning-pro" },
            { id: "release", purpose: "Release packet metadata and checklist", thinking: "low", model: "alpha/reasoning-pro" },
          ],
        })
      : mediaSquad();
    const snap = {
      configured: true,
      nonce: "n1",
      readToken: "tok-1",
      squad: { id: squad.id },
      team: { name: "Media Demo" },
      squads: [{ id: squad.id, name: "Media Demo" }],
      manifest: squad,
      members: [{ id: "media-lead", displayName: "Lead", tier: "coordinator", role: "media director" }],
      ephemerals: squad.ephemerals.map((e) => ({ id: e.id, displayName: e.id, purpose: e.purpose })),
      doctor: runSquadDoctor(squad).findings,
      scopes: [],
      graph: { width: 100, height: 100, captions: [], domains: [], edges: [], nodes: [] },
    };
    const tab = loadTab({ SNAPSHOT: snap, post, fetch: () => new Promise(() => {}) });
    const parsed = parseHTML(renderPanelHtml(snap as never, { version: "test", commit: "test", builtAt: "test" } as never));
    tab.document.body.innerHTML = parsed.document.body.innerHTML;
    tab.state.view = "#select";
    tab.state.membersSubtab = subtab;
    tab.state.live = subtab === "staffing" ? null : {
      at: Date.now(),
      gateway: { ok: true, data: {} },
      usage: { ok: false },
      cards: { ok: true, data: { list: [], byMember: {} } },
      matrix: {
        columns: ["Member", "Model"],
        rows: [["Lead", "alpha/reasoning-pro"]],
        evidence: [{ member: "media-lead", changes: [], cards: [] }],
      },
    };
    tab.render();

    const trigger = tab.document.querySelector(subtab === "staffing" ? "[data-health-suggest-models]" : "[data-model-suggest]");
    expect(trigger).not.toBeNull();
    expect(trigger.textContent).toContain(subtab === "staffing" ? "Suggest models" : "Ask for model suggestions");
    trigger.click();
    expect(post).toHaveBeenCalledTimes(1);
    expect(tab.document.querySelectorAll(".model-suggest.ms-loading")).toHaveLength(1);

    postDeferred.resolve({
      ok: true,
      baseDigest: "d1",
      homogeneousDefault: false,
      suggestions: [{ id: "music", label: "Music", current: "alpha/reasoning-pro", recommended: "beta/media-omni", reason: "multimodal" }],
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(tab.document.querySelectorAll(".model-suggest")).toHaveLength(1);
    expect(tab.document.querySelector("[data-ms-apply]")).not.toBeNull();
    const dismiss = tab.document.querySelector("[data-ms-dismiss]");
    expect(dismiss).not.toBeNull();
    dismiss.click();
    expect(tab.document.querySelector("[data-ms-apply]")).toBeNull();
  });
});
