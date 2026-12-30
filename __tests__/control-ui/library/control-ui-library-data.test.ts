import fs from "node:fs/promises";
import { once } from "node:events";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, type TestContext } from "vitest";

import type { OpenClawPluginApi } from "../../../api.js";
import { runPanelAction } from "../../../src/control-ui/panel/panel-actions.js";
import { SquadMemoryStore } from "../../../src/memory/sqlite-memory-store.js";
import { resolveSquadMemoryDir } from "../../../src/squad/squad-memory.js";
import {
  buildLibrarySnapshot,
  createLibraryCache,
  readSharedFile,
  type LibraryPage,
  type LibrarySnapshot,
  type LibraryWiki,
  type WikiReader,
} from "../../../src/control-ui/library/library-data.js";
import type { LiveSource } from "../../../src/control-ui/data/live-data.js";
import { PANEL_PATH, registerControlUiPanel } from "../../../src/control-ui/register.js";
import { readPageFor, readWikiFor } from "../../../src/control-ui/register/wiki-reader.js";
import { registerMemoryAdapter } from "../../../src/memory/adapters/index.js";
import { factId } from "../../../src/memory/fact-file.js";
import { factsFilePath } from "../../../src/memory/paths.js";
import { serializeFacts, type SquadFact } from "../../../src/memory/fact-format.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";
import { createStaticRegistry } from "../../helpers/static-registry.js";

const roots: string[] = [];
async function tempRoot(prefix: string): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  roots.push(root);
  return root;
}
afterEach(async () => {
  while (roots.length) {
    const root = roots.pop();
    if (root) await fs.rm(root, { recursive: true, force: true });
  }
});

function twoDomainManifest(privateRoot: string, sharedDir: string): SquadManifest {
  const r = parseSquadManifest({
    schemaVersion: 1, id: "squad-a", sharedDir, privateRoot,
    coordinator: { id: "atlas" },
    specialists: [{ id: "vale", domain: "delivery" }, { id: "rue", domain: "review" }],
    ephemerals: [{ id: "scout", purpose: "survey" }],
  });
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r.manifest;
}

function fact(text: string): SquadFact {
  return { id: text, text, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
}

it("opens only the declared output within a nested workflow directory", async () => {
  const dir = await tempRoot("nested-handoff-");
  const sharedDir = path.join(dir, "shared");
  const manifest = twoDomainManifest(path.join(dir, "private"), sharedDir);
  manifest.sandbox.enabled = true;
  manifest.workflows = [{ id: "deliver", steps: [{ id: "plan", title: "Plan", runner: "atlas",
    outputs: ["/squad/feature/spec.md", "/squad/feature/link.md"] }] }];
  await fs.mkdir(path.join(sharedDir, "feature"), { recursive: true });
  await fs.writeFile(path.join(sharedDir, "feature/spec.md"), "Public brief");
  await fs.writeFile(path.join(sharedDir, "feature/draft.md"), "Draft");
  await fs.symlink("draft.md", path.join(sharedDir, "feature/link.md"));
  const snapshot = await buildLibrarySnapshot({ manifest, readWiki: async () => okWiki() });
  expect(snapshot.shared.files.map(file => file.name)).toEqual(["feature", "feature/spec.md"]);
  expect(await readSharedFile(sharedDir, "feature/spec.md", manifest)).toMatchObject({ ok: true, body: "Public brief" });
  for (const name of ["feature/link.md", "feature/draft.md", "feature/../draft.md"]) {
    expect((await readSharedFile(sharedDir, name, manifest)).ok).toBe(false);
  }
});

function okWiki(pages: LibraryPage[] = []): LiveSource<LibraryWiki> {
  return {
    ok: true,
    ms: 0,
    data: { vaultPath: "/vault", scope: "global", mode: "auto", pages, total: pages.length, shown: pages.length, skipped: 0, agents: {} },
  };
}
function failedWiki(reason: string): LiveSource<LibraryWiki> {
  return { ok: false, reason, ms: 0 };
}
function wikiReader(result: LiveSource<LibraryWiki>): { calls: string[][]; read: WikiReader } {
  const calls: string[][] = [];
  return { calls, read: async (agentIds) => { calls.push(agentIds); return result; } };
}

async function agentWikiFixture() {
  const dir = await tempRoot("agent-wiki-");
  const vault = path.join(dir, "wiki");
  const manifest = twoDomainManifest(path.join(dir, "private"), path.join(dir, "shared"));
  const config = () => ({ plugins: { entries: { "memory-wiki": { config: { vault: { scope: "agent", path: vault } } } } } });
  for (const id of ["atlas", "vale"]) {
    const folder = path.join(vault, id, "concepts");
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, "roadmap.md"), `---\nbridgeAgentIds:\n  - ${id}\n---\n${id} roadmap`);
    await fs.writeFile(path.join(folder, "plan.md"), `---\nbridgeAgentIds:\n  - ${id}\n---\n[[concepts/roadmap]]`);
  }
  return { dir, config, manifest };
}

it("opens each agent's own wiki page even when a third vault is missing", async () => {
  const { config, manifest } = await agentWikiFixture();
  const snapshot = await buildLibrarySnapshot({ manifest, readWiki: readWikiFor(config) });
  expect(snapshot.wiki).toMatchObject({ ok: true, data: { total: 4, shown: 4 } });
  expect(snapshot.backlinks).toEqual({
    "atlas/concepts/roadmap.md": ["atlas/concepts/plan.md"],
    "vale/concepts/roadmap.md": ["vale/concepts/plan.md"],
  });
  const readPage = readPageFor(config);
  for (const id of ["atlas", "vale"]) {
    const key = `${id}/concepts/roadmap.md`;
    expect(await readPage(manifest, key)).toMatchObject({ ok: true, body: `${id} roadmap`, page: { path: key, vaultAgentId: id } });
  }
  expect(await readPage(manifest, "concepts/roadmap.md")).toMatchObject({ ok: false });
  expect(await readWikiFor(config)(["rue"])).toMatchObject({ ok: false, reason: expect.stringContaining("vault not found") });
});

async function openLibraryInChrome(dir: string, manifest: SquadManifest, onTestFinished: TestContext["onTestFinished"], config?: () => unknown) {
  const { chromium } = await import("playwright-core");
  type Route = Parameters<OpenClawPluginApi["registerHttpRoute"]>[0];
  const routes = new Map<string, Route["handler"]>();
  const api = {
    registerHttpRoute: (route: Route) => routes.set(route.path, route.handler),
    session: { controls: { registerControlUiDescriptor: () => {} } },
  } as unknown as OpenClawPluginApi;
  registerControlUiPanel(api, {
    registry: createStaticRegistry([{ id: manifest.id, path: path.join(dir, "squad.json"), manifest }]),
    ledgerPath: path.join(dir, "ledger.sqlite"),
    readHostConfig: config,
    run: async () => ({ code: 1, stdout: "", stderr: "No Gateway in this fixture" }),
    prewarm: false,
  });
  const server = createServer((req, res) => {
    const route = routes.get(new URL(req.url ?? "/", "http://localhost").pathname);
    if (route) void route(req, res);
    else res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Panel listener is unavailable");

  const browser = await chromium.launch({ headless: true, channel: "chrome" });
  onTestFinished(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.goto(`http://127.0.0.1:${address.port}${PANEL_PATH}?squad=${manifest.id}#library`);
  return page;
}

it.runIf(process.env.CLAWSQUADS_BROWSER === "1")("opens same-named wiki pages and follows a link in the selected vault in Chrome", async ({ onTestFinished }) => {
  const { dir, config, manifest } = await agentWikiFixture();
  const page = await openLibraryInChrome(dir, manifest, onTestFinished, config);
  const reader = page.locator("#lib-rail");
  await page.locator('[data-lib-item="page:atlas/concepts/roadmap.md"]').click();
  await reader.getByText("atlas roadmap", { exact: true }).waitFor();
  await page.locator('[data-lib-item="page:vale/concepts/plan.md"]').click();
  await reader.getByRole("button", { name: "concepts/roadmap", exact: true }).click();
  await reader.getByText("vale roadmap", { exact: true }).waitFor();
  expect(await page.locator('[data-lib-item="page:vale/concepts/roadmap.md"]').getAttribute("aria-current")).toBe("true");
}, 30_000);

it.runIf(process.env.CLAWSQUADS_BROWSER === "1")("refreshes the map counters and keyboard nodes without replacing the focused canvas", async ({ onTestFinished }) => {
  const { dir, config, manifest } = await agentWikiFixture();
  const page = await openLibraryInChrome(dir, manifest, onTestFinished, config);
  try {
    const canvas = page.locator("#lib-space");
    await page.waitForFunction(() => document.querySelector("#lib-space")?.getAttribute("aria-label")?.includes("4 pages"));
    await canvas.focus();
    const original = await canvas.elementHandle();

    await fs.writeFile(path.join(dir, "wiki", "atlas", "concepts", "checklist.md"), "---\nbridgeAgentIds:\n  - atlas\n---\nRelease checklist");
    const snapshot = await buildLibrarySnapshot({ manifest, readWiki: readWikiFor(config) });
    await page.evaluate((library) => {
      const tab = window as unknown as { state: { library: LibrarySnapshot }; render: () => void };
      tab.state.library = library;
      tab.render();
    }, snapshot);

    expect(await original!.evaluate((element) => element === document.activeElement)).toBe(true);
    expect(await canvas.getAttribute("aria-label")).toContain("5 pages");
    expect(await page.locator(".lib-hud-stats").innerText()).toContain("5 pages");
    expect(await page.locator(".lib-sr button").filter({ hasText: "checklist" }).count()).toBe(1);
  } finally {
    await page.close();
  }
}, 30_000);

it.runIf(process.env.CLAWSQUADS_BROWSER === "1")("forgets the selected fact across same-named scopes and shows stale deletion errors in Chrome", async ({ onTestFinished }) => {
  const dir = await tempRoot("library-forget-");
  const manifest = twoDomainManifest(path.join(dir, "private"), path.join(dir, "shared"));
  manifest.specialists[0]!.domain = "squad";
  const baseDir = resolveSquadMemoryDir(manifest);
  const sharedText = "Handwritten squad fact";
  const domainText = "Domain fact to keep";
  await fs.mkdir(baseDir, { recursive: true });
  await fs.writeFile(factsFilePath(baseDir, {}), `# Memory: squad\n\n- ${sharedText}\n`);
  const store = new SquadMemoryStore({ baseDir });
  onTestFinished(() => store.close());
  const domainFact = await store.remember({ text: domainText, scope: { domain: "squad" }, tags: ["domain-only"] });

  const page = await openLibraryInChrome(dir, manifest, onTestFinished);
  const reader = page.locator("#lib-rail");
  const squadRow = page.getByRole("button", { name: `fact ${sharedText}` });
  const domainRow = page.getByRole("button", { name: `fact ${domainText}` });
  await page.getByRole("button", { name: "#domain-only 1" }).click();
  await domainRow.waitFor();
  await squadRow.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Clear tag" }).click();
  await squadRow.click();
  await reader.getByText(sharedText, { exact: true }).waitFor();
  expect(await reader.getByRole("button", { name: "Forget fact" }).getAttribute("data-lib-forget")).toBe(factId(sharedText));
  await reader.getByRole("button", { name: "Forget fact" }).click();
  await squadRow.waitFor({ state: "hidden" });
  expect(await store.get(factId(sharedText))).toBeUndefined();
  expect(await store.get(domainFact.id)).toMatchObject({ text: domainText });

  await domainRow.click();
  await reader.getByText(domainText, { exact: true }).waitFor();
  expect(await store.forget(domainFact.id)).toBe(true);
  await reader.getByRole("button", { name: "Forget fact" }).click();
  await reader.getByText(`Fact ${domainFact.id} was not found in squad memory.`, { exact: true }).waitFor();
}, 30_000);

describe("buildLibrarySnapshot: memory scopes", () => {
  it("lists squad, domain, and member scopes with real facts; a missing file is [], a directory is an error", async () => {
    const privateRoot = await tempRoot("clawsquads-lib-priv-");
    const sharedDir = await tempRoot("clawsquads-lib-shared-");
    const manifest = twoDomainManifest(privateRoot, sharedDir);
    const memoryDir = path.join(privateRoot, ".memory");

    async function writeScope(scope: Parameters<typeof factsFilePath>[1], text: string) {
      const file = factsFilePath(memoryDir, scope);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, serializeFacts([fact(text)], scope ?? {}));
    }
    await writeScope({}, "squad fact");
    await writeScope({ domain: "delivery" }, "delivery fact");
    // review domain scope file is left unwritten -> [].
    await writeScope({ member: "atlas" }, "atlas fact");
    await writeScope({ domain: "delivery", member: "vale" }, "vale fact");
    // review/rue's file is a directory, not a file -> read error.
    const rueFile = factsFilePath(memoryDir, { domain: "review", member: "rue" });
    await fs.mkdir(rueFile, { recursive: true });

    const snapshot = await buildLibrarySnapshot({ manifest, readWiki: wikiReader(okWiki()).read });
    const byLabel = Object.fromEntries(snapshot.memory.scopes.map((s) => [s.label, s]));

    expect(snapshot.memory.dir).toBe(memoryDir);
    expect(byLabel.squad?.facts.map((f) => f.text)).toEqual(["squad fact"]);
    expect(byLabel.delivery?.facts.map((f) => f.text)).toEqual(["delivery fact"]);
    expect(byLabel.review?.facts).toEqual([]);
    expect(byLabel.review?.error).toBeUndefined();
    expect(byLabel.atlas?.facts.map((f) => f.text)).toEqual(["atlas fact"]);
    expect(byLabel["delivery/vale"]?.facts.map((f) => f.text)).toEqual(["vale fact"]);
    expect(byLabel["review/rue"]?.facts).toEqual([]);
    expect(byLabel["review/rue"]?.error).toBeTruthy();
    expect(snapshot.memory.scopes.map((s) => s.label)).toEqual(["squad", "delivery", "review", "atlas", "delivery/vale", "review/rue"]);
  });
});

describe("buildLibrarySnapshot: shared directory", () => {
  it("lists metadata only and reads the selected file on demand", async () => {
    const privateRoot = await tempRoot("clawsquads-lib-priv-");
    const sharedDir = await tempRoot("clawsquads-lib-shared-");
    const manifest = twoDomainManifest(privateRoot, sharedDir);

    await fs.writeFile(path.join(sharedDir, ".hidden"), "secret");
    await fs.mkdir(path.join(sharedDir, "sub"));
    const longMd = Array.from({ length: 60 }, (_, i) => `line ${i}`).join("\n");
    await fs.writeFile(path.join(sharedDir, "notes.md"), longMd);
    await fs.writeFile(path.join(sharedDir, "data.txt"), "raw data");

    const snapshot = await buildLibrarySnapshot({ manifest, readWiki: wikiReader(okWiki()).read });
    expect(snapshot.shared.reason).toBeUndefined();
    expect(snapshot.shared.files.map((f) => f.name)).toEqual(["data.txt", "notes.md", "sub", ".hidden"]);

    const notes = snapshot.shared.files.find((f) => f.name === "notes.md")!;
    expect(notes.kind).toBe("file");
    expect(notes).not.toHaveProperty("preview");
    expect(await readSharedFile(sharedDir, "notes.md")).toMatchObject({ ok: true, body: longMd });

    const txt = snapshot.shared.files.find((f) => f.name === "data.txt")!;
    expect(txt).not.toHaveProperty("preview");

    const sub = snapshot.shared.files.find((f) => f.name === "sub")!;
    expect(sub.kind).toBe("dir");

    const hidden = snapshot.shared.files.find((f) => f.name === ".hidden")!;
    expect(hidden.hidden).toBe(true);
  });

  it("degrades to files: [] with a reason when sharedDir is missing", async () => {
    const privateRoot = await tempRoot("clawsquads-lib-priv-");
    const sharedDir = path.join(await tempRoot("clawsquads-lib-shared-"), "does-not-exist");
    const manifest = twoDomainManifest(privateRoot, sharedDir);

    const snapshot = await buildLibrarySnapshot({ manifest, readWiki: wikiReader(okWiki()).read });
    expect(snapshot.shared.files).toEqual([]);
    expect(snapshot.shared.reason).toBeTruthy();
  });
});

describe("buildLibrarySnapshot: wiki", () => {
  it("calls readWiki with standing member ids only, and a failure still leaves a usable space", async () => {
    const privateRoot = await tempRoot("clawsquads-lib-priv-");
    const sharedDir = await tempRoot("clawsquads-lib-shared-");
    const manifest = twoDomainManifest(privateRoot, sharedDir);

    const wiki = wikiReader(failedWiki("vault unreachable"));
    const snapshot: LibrarySnapshot = await buildLibrarySnapshot({ manifest, readWiki: wiki.read });

    expect(wiki.calls).toEqual([["atlas", "vale", "rue"]]);
    expect(snapshot.wiki.ok).toBe(false);
    const kinds = snapshot.space.bodies.map((b) => b.kind).sort();
    expect(kinds).toEqual(["planet", "planet", "planet", "ring", "ring", "station", "sun"].sort());
  });
});

describe("createLibraryCache", () => {
  function manifest(id: string, sharedDir: string, privateRoot: string): SquadManifest {
    const r = parseSquadManifest({ schemaVersion: 1, id, sharedDir, privateRoot, coordinator: { id: "atlas" } });
    if (!r.ok) throw new Error(r.errors.join("; "));
    return r.manifest;
  }

  it("serves cached data inside the TTL and rebuilds after it", async () => {
    let t = 0, builds = 0;
    const cached = createLibraryCache(
      15_000,
      async () => { builds += 1; return { at: t } as unknown as LibrarySnapshot; },
      () => t,
    );
    const m = manifest("squad-1", "/s/shared", "/s/private");
    await cached(m); await cached(m);
    expect(builds).toBe(1);
    t = 16_000;
    await cached(m);
    expect(builds).toBe(2);
  });

  it("caches two manifests separately", async () => {
    let builds = 0;
    const cached = createLibraryCache(15_000, async (m) => { builds += 1; return { at: 0, squad: m.id } as unknown as LibrarySnapshot; });
    await cached(manifest("squad-1", "/s/shared", "/s/private"));
    await cached(manifest("squad-2", "/s/shared", "/s/private"));
    await cached(manifest("squad-1", "/s/shared", "/s/private"));
    expect(builds).toBe(2);
  });
});

describe("readSharedFile", () => {
  const made: string[] = [];
  afterEach(async () => {
    while (made.length) await fs.rm(made.pop()!, { recursive: true, force: true });
  });
  async function shared(): Promise<string> {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-shared-")));
    made.push(dir);
    return dir;
  }

  it("returns a text file directly inside the shared dir", async () => {
    const dir = await shared();
    await fs.writeFile(path.join(dir, "notes.md"), "# Notes\n\nhello");
    expect(await readSharedFile(dir, "notes.md")).toEqual({ ok: true, name: "notes.md", body: "# Notes\n\nhello" });
  });

  it("refuses names that leave the shared dir or reach into a subdirectory", async () => {
    const dir = await shared();
    for (const name of ["../secret", "sub/file.md", "..", "", "/etc/passwd"]) {
      const result = await readSharedFile(dir, name);
      expect(result.ok, name).toBe(false);
    }
  });

  it("refuses a directory, a missing file, a binary file, and a file over 256 KB, each with a reason", async () => {
    const dir = await shared();
    await fs.mkdir(path.join(dir, "folder"));
    await fs.writeFile(path.join(dir, "image.bin"), Buffer.from([0x89, 0x50, 0x00, 0x47]));
    await fs.writeFile(path.join(dir, "big.txt"), "x".repeat(256 * 1024 + 1));
    expect(await readSharedFile(dir, "folder")).toEqual({ ok: false, name: "folder", errors: ["folder is not a file"] });
    expect(await readSharedFile(dir, "missing.md")).toEqual({ ok: false, name: "missing.md", errors: ["missing.md does not exist in the shared dir"] });
    expect(await readSharedFile(dir, "image.bin")).toEqual({ ok: false, name: "image.bin", errors: ["image.bin is not a text file"] });
    expect(await readSharedFile(dir, "big.txt")).toEqual({ ok: false, name: "big.txt", errors: ["big.txt is larger than 256 KB"] });
  });

  it("refuses a symlink that points outside the shared dir", async () => {
    const dir = await shared();
    const outside = await shared();
    await fs.writeFile(path.join(outside, "secret.txt"), "nope");
    await fs.symlink(path.join(outside, "secret.txt"), path.join(dir, "link.txt"));
    expect(await readSharedFile(dir, "link.txt")).toEqual({ ok: false, name: "link.txt", errors: ["link.txt is not a file"] });
  });

  it("reads ClawClip markdown files under clips/ and refuses traversal, other subdirs, and symlinks", async () => {
    const dir = await shared();
    const outside = await shared();
    await fs.mkdir(path.join(dir, "clips"));
    await fs.writeFile(path.join(dir, "clips", "2026-12-20-demo.md"), "---\ntitle: Demo\n---\n\nClip body");
    await fs.writeFile(path.join(dir, "clips", "private.txt"), "not a clip");
    await fs.writeFile(path.join(outside, "secret.md"), "nope");
    await fs.symlink(path.join(outside, "secret.md"), path.join(dir, "clips", "escape.md"));

    expect(await readSharedFile(dir, "clips/2026-12-20-demo.md")).toEqual({
      ok: true,
      name: "clips/2026-12-20-demo.md",
      body: "---\ntitle: Demo\n---\n\nClip body",
    });
    for (const bad of ["clips/../secret.md", "clips/a/b.md", "other/file.md", "clips/escape.md", "clips/private.txt"]) {
      expect((await readSharedFile(dir, bad)).ok, bad).toBe(false);
    }

    const privateRoot = await tempRoot("clawsquads-lib-clip-priv-");
    const manifest = twoDomainManifest(privateRoot, dir);
    const snapshot = await buildLibrarySnapshot({ manifest, readWiki: wikiReader(okWiki()).read });
    expect(snapshot.shared.files.map((f) => f.name)).toContain("clips/2026-12-20-demo.md");
    expect(snapshot.shared.files.map((f) => f.name)).not.toContain("clips/escape.md");
  });

  it("omits previews and files reached through shared-directory symlinks", async () => {
    const dir = await shared();
    const outside = await shared();
    await fs.writeFile(path.join(outside, "private.md"), "outside the squad");
    await fs.symlink(outside, path.join(dir, "clips"));
    await fs.symlink(path.join(outside, "private.md"), path.join(dir, "alias.md"));
    const manifest = twoDomainManifest(await shared(), dir);
    const snapshot = await buildLibrarySnapshot({ manifest, readWiki: wikiReader(okWiki()).read });
    expect(snapshot.shared.files).toEqual([]);
    expect((await readSharedFile(dir, "clips/private.md")).ok).toBe(false);
  });

  it("removes a fact through the memory-forget panel action and clears it from the library snapshot", async () => {
    const dir = await shared();
    const privateRoot = await shared();
    const manifest = twoDomainManifest(privateRoot, dir);
    const store = new SquadMemoryStore({ baseDir: resolveSquadMemoryDir(manifest) });
    let id = "";
    try {
      id = (await store.remember({ text: "Noise fact to remove", scope: {} })).id;
    } finally {
      store.close();
    }
    const deps = {
      getManifest: () => manifest,
      manifestPath: path.join(dir, "squad.json"),
      run: async () => ({ code: 0, stdout: "", stderr: "" }),
      identitySet: async () => ({ ok: true as const }),
      upsertBoard: async () => ({ ok: true as const, boardId: manifest.id }),
      createCard: async () => ({ ok: true as const, cardId: "c1" }),
      createLinkedCard: async () => ({ ok: true as const, cardId: "c2" }),
      mkdir: async () => undefined,
      writeNewFile: async () => {},
      getLiveCards: async () => [],
    };
    expect(await runPanelAction(deps, "memory-forget", {})).toMatchObject({ ok: false });
    const readOnlyAdapter = "test-read-only-memory";
    registerMemoryAdapter({
      id: readOnlyAdapter,
      label: "Read-only test adapter",
      description: "Read-only memory",
      capabilities: { writable: false, scoped: true, fts: false, canonicalCorpus: false, knowledgeVault: false },
      createStore: ({ baseDir }) => new SquadMemoryStore({ baseDir }),
    });
    const readOnlyDeps = { ...deps, getManifest: () => ({ ...manifest, memory: { ...manifest.memory, adapter: readOnlyAdapter } }) };
    expect(await runPanelAction(readOnlyDeps, "memory-forget", { id })).toMatchObject({ ok: false, errors: [expect.stringContaining("read-only")] });

    expect(await runPanelAction(deps, "memory-forget", { id })).toEqual({ ok: true, id, removed: true });
    expect(await runPanelAction(deps, "memory-forget", { id })).toMatchObject({ ok: false });
    const snapshot = await buildLibrarySnapshot({ manifest, readWiki: wikiReader(okWiki()).read });
    const squadFacts = snapshot.memory.scopes.find((s) => s.label === "squad")?.facts ?? [];
    expect(squadFacts).toEqual([]);
  });
});
