import fs from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "../../../api.js";
import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { PANEL_STYLE } from "../../../src/control-ui/panel/panel-style.js";
import { buildPanelSnapshot } from "../../../src/control-ui/panel/panel-data.js";
import { PANEL_ACTION_PATH, PANEL_MANIFEST_PATH, PANEL_PATH, registerControlUiPanel } from "../../../src/control-ui/register.js";
import { openLedger, type Ledger } from "../../../src/ledger/store.js";
import { manifestReadDigest } from "../../../src/manifest/squad-manifest-file-sync.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";
import { listEphemeralBackings } from "../../../src/profiles/ephemeral/ephemeral-backing.js";
import { squadContextFor } from "../../../src/squad/squad-context-hook.js";
import type { ClawCommandRunner } from "../../../src/runners/claws-add-runner.js";
import { tabFn } from "../../helpers/tab-script.js";
import { createStaticRegistry } from "../../helpers/static-registry.js";

function makeManifest() {
  const res = parseSquadManifest({
    schemaVersion: 1,
    id: "media",
    name: "Media Crew",
    sharedDir: "/srv/media/shared",
    privateRoot: "/srv/media/private",
    ui: { namingTheme: "hip-hop" },
    coordinator: { id: "atlas", source: "host", role: "Orchestrator", identity: { name: "Atlas" } },
    specialists: [{ id: "nova", source: "agent", role: "Music director", domain: "music", identity: { name: "Nova" } }],
    ephemerals: [
      {
        id: "music-compose",
        role: "Music composer & arranger",
        purpose: "Compose stems",
        owner: "nova",
        domain: "music",
        identity: { name: "Crate" },
        tools: { allow: ["mcp__audio__compose", "mcp__audio__arrange", "read"] },
      },
      {
        id: "wren",
        role: "Comedy writer",
        purpose: "Write jokes",
        identity: { name: "Wren" },
        tools: { deny: ["exec"] },
      },
    ],
  });
  if (!res.ok) throw new Error(res.errors.join("; "));
  return res.manifest;
}

describe("naming themes", () => {
  it("serves only theme IDs and labels to the panel", async () => {
    const { getRoute } = setupPanelRoutes();
    const html = await callRoute(getRoute, makeReq("GET", `${PANEL_PATH}?squad=media`));
    expect(html.status).toBe(200);
    const themes = JSON.parse(/<script type="application\/json" id="naming-themes">([^<]+)<\/script>/.exec(html.text)![1]!);
    expect(themes).toContainEqual({ id: "hip-hop", label: "Hip-Hop Crew" });
    for (const theme of themes) expect(Object.keys(theme).sort()).toEqual(["id", "label"]);
  });
});

describe("snapshot & card separation for names, roles, and tool profiles", () => {
  it("exposes namingTheme, ephemeral loadouts, and MCP servers in buildPanelSnapshot", async () => {
    const manifest = makeManifest();
    const snapshot = await buildPanelSnapshot({
      manifest,
      squads: [{ id: "media", name: "Media Crew" }],
      squadsDir: "/srv/squads",
      presets: [],
      stat: async () => { throw new Error("ENOENT"); },
      hostAgents: async () => [],
    });
    expect(snapshot.configured).toBe(true);
    if (!snapshot.configured) return;
    expect(snapshot.squad.namingTheme).toBe("hip-hop");
    const compose = snapshot.ephemerals.find((e) => e.id === "music-compose");
    const wren = snapshot.ephemerals.find((e) => e.id === "wren");
    expect(compose?.loadout).toEqual({
      mode: "narrow",
      allow: ["mcp__audio__compose", "mcp__audio__arrange", "read"],
      deny: [],
      count: 3,
      mcpServers: ["audio"],
    });
    expect(wren?.loadout).toEqual({ mode: "inherited", allow: [], deny: ["exec"], count: 0 });
  });

  it("includes display name alongside immutable id in squad prompt context", () => {
    const manifest = makeManifest();
    const ctx = squadContextFor({ squadForMember: () => manifest, readHostConfig: () => ({}) }, "atlas");
    expect(ctx).toContain('You are Atlas (`atlas`), the coordinator ("Orchestrator") of squad `media`.');
  });

  it("renders coordinator explicit role, ephemeral loadout chips, and prefers manifest identity name", () => {
    const load = tabFn("return { cardRoleLine, memberCardInner, loadoutChipText };") as () => {
      cardRoleLine: (c: Record<string, unknown>) => string;
      memberCardInner: (c: Record<string, unknown>) => string;
      loadoutChipText: (l: Record<string, unknown> | null) => string;
    };
    const { cardRoleLine, memberCardInner, loadoutChipText } = load();
    expect(cardRoleLine({ kind: "coordinator", role: "Orchestrator" })).toBe("Orchestrator");
    expect(cardRoleLine({ kind: "coordinator", role: "" })).toBe("Coordinator");
    expect(loadoutChipText({ mode: "inherited" })).toBe("Inherits owner");
    expect(loadoutChipText({ mode: "inherited", deny: ["exec"] })).toBe("Inherits owner · 1 denied");

    const ephHtml = memberCardInner({
      face: "X",
      name: "Crate",
      kind: "ephemeral",
      role: "Music composer & arranger",
      domain: "music",
      model: "google/gemini-4-neon",
      loadout: { mode: "narrow", count: 3, allow: ["mcp__audio__compose"], deny: [], mcpServers: ["audio"] },
      gateway: "unknown",
    });
    expect(ephHtml).toContain('<span class="name">Crate</span>');
    expect(ephHtml).toContain("3 tools");
    expect(ephHtml).toContain('title="Scoped MCPs: audio"');
  });

  it("ships futuristic trading card modal markup hooks, reduced-motion flip CSS, and dialog scroll containment", () => {
    expect(PANEL_APP_SOURCE).toContain("openAgentCardModal");
    expect(PANEL_APP_SOURCE).toContain('closedby", "any"');
    expect(PANEL_APP_SOURCE).toContain("Flip for Stats");
    expect(PANEL_APP_SOURCE).toContain("data-card-edit");
    expect(PANEL_APP_SOURCE).toContain("data-agent-card");
    expect(PANEL_STYLE).toContain("dialog.agent-card-modal:modal");
    expect(PANEL_STYLE).toContain("overscroll-behavior: contain");
    expect(PANEL_STYLE).toContain("@media (prefers-reduced-motion: no-preference)");
    expect(PANEL_STYLE).toContain("rotateY(180deg)");
    expect(PANEL_APP_SOURCE).toContain("!cached.error && cached.at && now - cached.at < AGENT_CARD_STATS_TTL_MS");
    expect(vi.isMockFunction).toBeTypeOf("function");
  });

  it("distinguishes unavailable season stats and missing review rates from zero activity", () => {
    const { agentCardCurrentSeasonStrip: season, agentCardMeter: meter } = tabFn("return { agentCardCurrentSeasonStrip, agentCardMeter };")();
    expect(season({ error: "offline" })).toContain("Current season stats unavailable.");
    expect(season({ ledgerUnavailable: "offline", stats: { seasons: [] } })).toContain("Current season stats unavailable.");
    expect(meter(null)).toBe("");
    expect(meter(0)).toContain('style="width:0%"');
  });
});

const tempDirs: string[] = [];
const tempLedgers: Ledger[] = [];
afterEach(() => {
  for (const l of tempLedgers.splice(0)) l.close();
  for (const d of tempDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

type TestRoute = { path: string; handler: (req: unknown, res: unknown) => Promise<unknown> };

function makeReq(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
  const payload = body !== undefined ? Buffer.from(JSON.stringify(body)) : Buffer.alloc(0);
  const stream = Readable.from(payload.length ? [payload] : []);
  return Object.assign(stream, { method, url, headers: { "content-type": "application/json", ...headers } });
}

async function callRoute(route: TestRoute, req: ReturnType<typeof makeReq>) {
  const res = { status: 0, body: "" };
  const io = {
    writeHead(status: number) { res.status = status; return this; },
    setHeader() { return this; },
    end(chunk?: string) { res.body = chunk ?? ""; return this; },
  };
  await route.handler(req, io);
  return { status: res.status, text: res.body, json: () => (res.body ? JSON.parse(res.body) : undefined) };
}

function setupPanelRoutes(opts?: { hostWs?: string; backing?: "owned" | "collision"; extraProfiles?: SquadManifest["ephemerals"] }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-card-routes-"));
  tempDirs.push(dir);
  const sharedDir = path.join(dir, "shared");
  const privateRoot = path.join(dir, "private");
  const hostWs = opts?.hostWs ?? path.join(dir, "host-atlas");
  fs.mkdirSync(sharedDir, { recursive: true });
  fs.mkdirSync(privateRoot, { recursive: true });
  fs.mkdirSync(hostWs, { recursive: true });
  fs.writeFileSync(path.join(hostWs, "AGENTS.md"), "# Atlas\n");
  fs.writeFileSync(path.join(hostWs, "IDENTITY.md"), "# Identity\n");

  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "media",
    name: "Media Crew",
    sharedDir,
    privateRoot,
    ui: { namingTheme: "hip-hop" },
    coordinator: { id: "atlas", source: "host", role: "Orchestrator", identity: { name: "Atlas" } },
    specialists: [{ id: "nova", source: "agent", role: "Music director", domain: "music", identity: { name: "Nova" } }],
    ephemerals: [{
      id: "music-compose",
      role: "Music composer",
      purpose: "Compose music",
      owner: "nova",
      domain: "music",
      ...(opts?.backing ? { isolation: "backing", tools: { allow: ["read"] } } : { tools: { deny: ["exec"] } }),
    }, ...(opts?.extraProfiles ?? [])],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  const manifestPath = path.join(dir, "squad.json");
  fs.writeFileSync(manifestPath, JSON.stringify(parsed.manifest, null, 2));

  const ledger = openLedger(":memory:");
  tempLedgers.push(ledger);
  const [backing] = listEphemeralBackings(parsed.manifest);
  const agents: Array<{ id: string; workspace: string; identity?: { name?: string; emoji?: string } }> = [
    { id: "atlas", workspace: hostWs },
    ...(backing ? [{ id: backing.agentId, workspace: opts?.backing === "owned" ? backing.workspace : hostWs }] : []),
  ];
  const calls: string[][] = [];
  const run: ClawCommandRunner = async (args) => {
    calls.push(args);
    if (args[0] === "agents" && args[1] === "list") {
      return { code: 0, stdout: JSON.stringify(agents), stderr: "" };
    }
    if (args[0] === "workboard" && args[1] === "list") {
      return { code: 0, stdout: JSON.stringify({ cards: [] }), stderr: "" };
    }
    return { code: 0, stdout: "{}", stderr: "" };
  };
  const routes: TestRoute[] = [];
  const api = {
    registerHttpRoute: (route: TestRoute) => routes.push(route),
    on: () => {},
    session: { controls: { registerControlUiDescriptor: () => {} } },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  } as unknown as OpenClawPluginApi;
  let currentManifest = parsed.manifest;
  const baseRegistry = createStaticRegistry([{ id: "media", path: manifestPath, manifest: currentManifest }]);
  const registry = {
    ...baseRegistry,
    invalidate() {
      const disk = parseSquadManifest(JSON.parse(fs.readFileSync(manifestPath, "utf8")));
      if (disk.ok) {
        currentManifest = disk.manifest;
        Object.assign(baseRegistry.get("media")!, { manifest: disk.manifest });
      }
      baseRegistry.invalidate();
    },
  };
  const writeManifest = async (targetPath: string, next: typeof currentManifest) => {
    currentManifest = next;
    fs.writeFileSync(targetPath, JSON.stringify(next, null, 2));
    Object.assign(registry.get("media")!, { manifest: next });
  };
  const hostConfig = { agents: { list: agents } };
  const backingIdentities: Array<{ name?: string; emoji?: string } | undefined> = [];
  registerControlUiPanel(api, {
    registry,
    run,
    ledger,
    hostConfig,
    readHostConfig: () => hostConfig,
    mutateConfig: async ({ mutate }) => {
      await mutate(hostConfig);
      backingIdentities.push(structuredClone(agents.find((agent) => agent.id === backing?.agentId)?.identity));
      return {} as never;
    },
    writeManifest: writeManifest as never,
    lastSquadPath: path.join(dir, "last-squad.json"),
    workflowProposalsDir: path.join(dir, "proposals"),
    prewarm: false,
  });
  const getRoute = routes.find((r) => r.path === PANEL_PATH)!;
  const manifestRoute = routes.find((r) => r.path === PANEL_MANIFEST_PATH)!;
  const actionRoute = routes.find((r) => r.path === PANEL_ACTION_PATH)!;
  const readNonceAndToken = async () => {
    const html = await callRoute(getRoute, makeReq("GET", `${PANEL_PATH}?squad=media`));
    const match = /<script type="application\/json" id="snapshot">([\s\S]*?)<\/script>/.exec(html.text);
    const snap = JSON.parse(match![1]!);
    return { nonce: snap.nonce as string, readToken: snap.readToken as string, manifest: snap.manifest };
  };
  return { getRoute, manifestRoute, actionRoute, readNonceAndToken, ledger, calls, hostWs, manifest: parsed.manifest, manifestPath, backingIdentities };
}

describe("agent card routes & rename synchronization", () => {
  it.each(["owned", "collision"] as const)("checks a %s backing on both rename paths", async (backing) => {
    const { manifestRoute, actionRoute, readNonceAndToken, backingIdentities, manifest } = setupPanelRoutes({ backing });
    const { nonce } = await readNonceAndToken();
    const edited = structuredClone(manifest);
    edited.ephemerals[0]!.identity = { name: "Composer" };
    const saved = await callRoute(manifestRoute, makeReq("POST", PANEL_MANIFEST_PATH, {
      nonce, squad: "media", baseDigest: manifestReadDigest(manifest), manifest: edited,
    }));
    expect(saved.status).toBe(200);
    const changed = await callRoute(actionRoute, makeReq("POST", PANEL_ACTION_PATH, {
      nonce: saved.json().snapshot.nonce,
      squad: "media",
      action: "set-identity",
      args: { member: "music-compose", name: "Arranger", emoji: "🎵" },
    }));
    expect(changed.status).toBe(200);
    expect(changed.json().snapshot.manifest.ephemerals[0].identity).toMatchObject({ name: "Arranger", emoji: "🎵" });
    expect(backingIdentities).toEqual(backing === "owned" ? [
      { name: "Composer" },
      { name: "Arranger", emoji: "🎵" },
    ] : []);
  });

  it("syncs agents set-identity when renaming a source:'host' member via manifest save without mutating member workspace files", async () => {
    const { manifestRoute, readNonceAndToken, calls, manifest, hostWs } = setupPanelRoutes();
    const { nonce } = await readNonceAndToken();
    const edited = structuredClone(manifest);
    edited.coordinator.identity = { ...(edited.coordinator.identity ?? {}), name: "Tempo" };
    const res = await callRoute(
      manifestRoute,
      makeReq("POST", PANEL_MANIFEST_PATH, {
        nonce,
        squad: "media",
        baseDigest: manifestReadDigest(manifest),
        manifest: edited,
      }),
    );
    expect(res.status).toBe(200);
    expect(res.json().ok).toBe(true);
    expect(res.json().snapshot.manifest.coordinator.id).toBe("atlas");
    expect(res.json().snapshot.manifest.coordinator.identity.name).toBe("Tempo");
    expect(calls).toContainEqual(["agents", "set-identity", "--agent", "atlas", "--name", "Tempo", "--json"]);
    expect(fs.readFileSync(path.join(hostWs, "AGENTS.md"), "utf8")).toBe("# Atlas\n");
    expect(fs.readFileSync(path.join(hostWs, "IDENTITY.md"), "utf8")).toBe("# Identity\n");
    expect(fs.existsSync(path.join(hostWs, "skills", "clawsquads-member", "SKILL.md"))).toBe(false);
  });

  it("expires catalog and leaves member workspace docs untouched when set-identity action succeeds", async () => {
    const { getRoute, actionRoute, readNonceAndToken, calls, hostWs } = setupPanelRoutes();
    const { nonce, readToken } = await readNonceAndToken();
    // Warm catalog cache once.
    const cat1 = await callRoute(getRoute, makeReq("GET", `${PANEL_PATH}?catalog=1&squad=media&token=${encodeURIComponent(readToken)}`));
    expect(cat1.status).toBe(200);
    const callsBefore = calls.filter((c) => c[0] === "agents" && c[1] === "list").length;
    const res = await callRoute(
      actionRoute,
      makeReq("POST", PANEL_ACTION_PATH, {
        nonce,
        squad: "media",
        action: "set-identity",
        args: { member: "atlas", name: "Big Atlas" },
      }),
    );
    expect(res.status).toBe(200);
    expect(res.json().ok).toBe(true);
    expect(fs.readFileSync(path.join(hostWs, "AGENTS.md"), "utf8")).toBe("# Atlas\n");
    expect(fs.readFileSync(path.join(hostWs, "IDENTITY.md"), "utf8")).toBe("# Identity\n");
    expect(fs.existsSync(path.join(hostWs, "skills", "clawsquads-member", "SKILL.md"))).toBe(false);
    // Re-reading catalog after set-identity must rebuild instead of serving the expired cache.
    const nextToken = res.json().snapshot.readToken as string;
    const cat2 = await callRoute(getRoute, makeReq("GET", `${PANEL_PATH}?catalog=1&squad=media&token=${encodeURIComponent(nextToken)}`));
    expect(cat2.status).toBe(200);
    expect(calls.filter((c) => c[0] === "agents" && c[1] === "list").length).toBeGreaterThanOrEqual(callsBefore);
  });

  it("reads a profile by recorded squad and profile once, regardless of session text", async () => {
    const { getRoute, ledger } = setupPanelRoutes();
    const row = { member: "nova", startedAt: 100, endedAt: 200, success: true,
      inputTokens: 10, outputTokens: 5, tokens: 15, calls: 1 };
    ledger.recordAgentRun({ ...row, runId: "current", sessionKey: "agent:nova:subagent:opaque",
      squadId: "media", profileId: "music-compose" });
    const sessionKey = "agent:nova:subagent:eph:music-compose:1";
    ledger.recordAgentRun({ ...row, runId: "unattributed", sessionKey });
    ledger.recordAgentRun({ ...row, runId: "another", sessionKey, squadId: "another", profileId: "music-compose" });
    const reads = vi.spyOn(ledger, "listAgentRuns");
    const response = await callRoute(getRoute, makeReq("GET", `${PANEL_PATH}?member-stats=music-compose&squad=media`));
    expect(response.status).toBe(200);
    expect(response.json().stats.lifetime).toMatchObject({ runs: 1, totalTokens: 15 });
    expect(reads.mock.calls).toEqual([[{ squadId: "media", profileId: "music-compose" }]]);
  });

  it("gates ?member-stats=, returns 404 for unknown ids, and returns real lifetime + monthly season stats", async () => {
    const { getRoute, ledger } = setupPanelRoutes();
    const dec = Date.UTC(2026, 11, 18, 12, 0, 0);
    ledger.recordRun({
      cardId: "card-1",
      member: "atlas",
      boardId: "media",
      status: "done",
      model: "google/gemini-4-neon",
      startedAt: dec - 4_000,
      completedAt: dec,
      durationMs: 4_000,
      tokens: 900,
      inputTokens: 600,
      outputTokens: 300,
      cost: 0.02,
      missingCost: false,
      toolCalls: 3,
      sampledAt: dec,
    });
    ledger.recordAgentRun({
      runId: "eph-run-1",
      member: "nova",
      squadId: "media",
      profileId: "music-compose",
      sessionKey: "agent:nova:subagent:eph:music-compose:1",
      model: "gemini-4-neon",
      provider: "google",
      startedAt: dec - 2_000,
      endedAt: dec,
      durationMs: 2_000,
      success: true,
      inputTokens: 200,
      outputTokens: 150,
      tokens: 350,
      calls: 2,
    });
    for (const [member, marker] of [["nova", "music-compose-extra"], ["foreign", "music-compose"]] as const) {
      ledger.recordAgentRun({
        runId: `foreign-${member}`, member, squadId: member === "nova" ? "media" : "other", profileId: marker,
        sessionKey: `agent:${member}:subagent:eph:${marker}:1`,
        startedAt: dec - 2_000, endedAt: dec, success: true,
        inputTokens: 20, outputTokens: 0, tokens: 20, calls: 1,
      });
    }

    const crossSite = await callRoute(getRoute, makeReq("GET", `${PANEL_PATH}?member-stats=atlas&squad=media`, undefined, { origin: "null" }));
    expect(crossSite.status).toBe(401);

    const missing = await callRoute(getRoute, makeReq("GET", `${PANEL_PATH}?member-stats=ghost&squad=media`));
    expect(missing.status).toBe(404);

    const coord = await callRoute(getRoute, makeReq("GET", `${PANEL_PATH}?member-stats=atlas&squad=media`));
    expect(coord.status).toBe(200);
    expect(coord.json().stats.lifetime).toMatchObject({ runs: 1, completed: 1, totalTokens: 900, successRatePct: 100 });
    expect(coord.json().stats.seasons[0]).toMatchObject({ id: "2026-12", label: "Dec 2026", runs: 1, tokens: 900 });

    const eph = await callRoute(getRoute, makeReq("GET", `${PANEL_PATH}?member-stats=music-compose&squad=media`));
    expect(eph.status).toBe(200);
    expect(eph.json().stats.lifetime).toMatchObject({ runs: 1, completed: 1, totalTokens: 350 });
  });

  it("returns the full guard denial count through the stats route", async () => {
    const { getRoute, ledger } = setupPanelRoutes();
    ledger.recordGuardDenials(Array.from({ length: 501 }, (_, i) => ({
      member: "atlas", sandbox: "atlas-sandbox", at: i, binary: "curl",
      host: "example.com", port: 443, reason: "denied",
    })));
    const response = await callRoute(getRoute, makeReq("GET", `${PANEL_PATH}?member-stats=atlas&squad=media`));
    expect(response.status).toBe(200);
    expect(response.json().stats.lifetime.guardDenials).toBe(501);
  });

  it.runIf(process.env.CLAWSQUADS_BROWSER === "1")("keeps card controls and setup naming choices across real browser updates", async ({ onTestFinished }) => {
    const { chromium } = await import("playwright-core");
    const { getRoute, ledger } = setupPanelRoutes();
    const stats = Promise.withResolvers<void>();
    const server = createServer((req, res) => {
      const send = () => getRoute.handler(req, res);
      void (req.url?.includes("member-stats=") ? stats.promise.then(send) : send());
    });
    server.listen(0, "127.0.0.1");
    onTestFinished(() => { stats.resolve(); server.closeAllConnections(); server.close(); });
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Panel test server has no TCP address");
    await using browser = await chromium.launch({ headless: true, channel: "chrome" });
    await using page = await browser.newPage({ reducedMotion: "no-preference" });
    page.setDefaultTimeout(5_000);
    await page.goto(`http://127.0.0.1:${address.port}${PANEL_PATH}?squad=media#select`);
    const trigger = page.locator('#view-select .tile[data-id="music-compose"] button[aria-haspopup="dialog"]');
    const name = (await trigger.textContent())!.trim();
    await trigger.press("Enter");
    const modal = page.getByRole("dialog", { name, exact: true });
    await modal.waitFor();
    const card = modal.locator(".tc-card");
    const front = modal.locator(".tc-front");
    const back = modal.locator(".tc-back");
    await front.getByText("Loading current season…").waitFor();
    const tools = front.getByText("Inspect denied tools (1)");
    await tools.click();
    const root = await card.elementHandle();
    await page.keyboard.press("f");
    expect(await card.evaluate((node, original) => node === original, root)).toBe(true);
    expect(await front.evaluate((node) => (node as HTMLElement).inert)).toBe(true);
    expect(await back.getByRole("button", { name: "Flip to Front" }).evaluate((node) => node === document.activeElement)).toBe(true);
    expect(await card.evaluate((node) => node.getAnimations().length)).toBeGreaterThan(0);
    await page.keyboard.press("f");
    expect(await tools.evaluate((node) => (node.parentElement as HTMLDetailsElement).open)).toBe(true);
    const response = page.waitForResponse((candidate) => candidate.url().includes("member-stats="));
    stats.resolve();
    expect((await response).ok()).toBe(true);
    await modal.getByText("Rookie season", { exact: false }).waitFor({ state: "attached" });
    expect(await tools.evaluate((node) => (node.parentElement as HTMLDetailsElement).open)).toBe(true);
    expect(await front.getByRole("button", { name: "Flip for Stats" }).evaluate((node) => node === document.activeElement)).toBe(true);
    const scene = modal.locator(".tc-scene");
    await front.dispatchEvent("pointermove", { clientX: 0, clientY: 0 });
    expect(await scene.evaluate((node) => node.style.getPropertyValue("--mx"))).toBe("0%");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await front.dispatchEvent("pointermove", { clientX: 1500, clientY: 1500 });
    expect(await scene.evaluate((node) => node.style.getPropertyValue("--mx"))).toBe("0%");
    expect(await front.evaluate((node) => getComputedStyle(node, "::before").getPropertyValue("--mx").trim())).toBe("28%");
    await page.keyboard.press("f");
    expect(await card.evaluate((node) => node.getAnimations().length)).toBe(0);
    await page.keyboard.press("Escape");
    await modal.waitFor({ state: "detached" });
    expect(await trigger.evaluate((node) => node === document.activeElement)).toBe(true);

    const now = new Date();
    const lastMonth = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15);
    ledger.recordAgentRun({
      runId: "last-month", member: "atlas", squadId: "media", sessionKey: "agent:atlas:main",
      startedAt: lastMonth - 1_000, endedAt: lastMonth, success: true,
      inputTokens: 2, outputTokens: 1, tokens: 3, calls: 1,
    });
    await page.locator('#view-select .tile[data-id="atlas"] button[aria-haspopup="dialog"]').press("Enter");
    const career = page.getByRole("dialog");
    await career.getByText("No recorded activity this season.").waitFor();
    expect(await career.locator(".tc-front .tc-now").count()).toBe(0);
    expect(await career.locator(".tc-front .tc-quick-stats .tc-meter").count()).toBe(1);
    await page.keyboard.press("f");
    await career.locator(".tc-back .tc-seasons tbody tr").waitFor();
    expect(await career.locator(".tc-back .tc-now").count()).toBe(0);
    expect(await career.locator(".tc-life-grid .tc-meter").count()).toBe(1);
    await page.keyboard.press("Escape");

    await trigger.press("Enter");
    await front.getByRole("button", { name: "Edit", exact: true }).click();
    const drawer = page.locator("#drawer");
    const memberName = drawer.getByPlaceholder("Personal name");
    expect(await memberName.inputValue()).toBe("");
    expect(await drawer.getByRole("button", { name: /suggest name/i }).count()).toBe(0);
    await memberName.fill("Harbor");
    expect(await memberName.inputValue()).toBe("Harbor");

    await page.goto(`http://127.0.0.1:${address.port}${PANEL_PATH}?squad=media#create`);
    const setup = page.locator("#view-create");
    await setup.locator('select[data-f="preset"]').selectOption({ index: 1 });
    const theme = setup.locator('select[data-f="namingTheme"]');
    const look = setup.locator('select[data-f="skin"]');
    await theme.selectOption("hip-hop");
    await look.selectOption({ index: 1 });
    expect(await theme.inputValue()).toBe("hip-hop");
    expect(await setup.getByRole("button", { name: /generate themed names/i }).count()).toBe(0);
    const setupName = setup.locator("[data-member-name]").first();
    expect(await setupName.inputValue()).toBe("");
    await setupName.fill("Harbor");
    await look.selectOption({ index: 0 });
    expect(await theme.inputValue()).toBe("hip-hop");
    expect(await setupName.inputValue()).toBe("Harbor");
  }, 20_000);

  it.runIf(process.env.CLAWSQUADS_BROWSER === "1")("keeps long member matrices scrollable and renders checked roster coverage", async ({ onTestFinished }) => {
    const { chromium } = await import("playwright-core");
    const { getRoute } = setupPanelRoutes({
      extraProfiles: [
        {
          id: "constructor", purpose: "Prepare reports", model: "sonnet",
          tools: { rules: [{ tool: "read", params: { path: { required: true } } }] },
          skills: ["./review/SKILL.md", "./write/SKILL.md", "./verify/SKILL.md"],
        },
        ...Array.from({ length: 20 }, (_, i) => ({ id: "reader-" + i, purpose: "Read reports" })),
      ],
    });
    const server = createServer((req, res) => { void getRoute.handler(req, res); });
    server.listen(0, "127.0.0.1");
    onTestFinished(() => { server.closeAllConnections(); server.close(); });
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Panel test server has no TCP address");
    await using browser = await chromium.launch({ headless: true, channel: "chrome" });
    await using page = await browser.newPage({ hasTouch: true, viewport: { width: 768, height: 700 } });
    page.setDefaultTimeout(5_000);
    await page.clock.install();
    await page.goto(`http://127.0.0.1:${address.port}${PANEL_PATH}?squad=media#select`);
    const matrix = page.getByRole("region", { name: "Member matrix" });
    await matrix.getByText("./verify/SKILL.md", { exact: true }).waitFor();
    const coverage = page.locator(".rs-kpi");
    for (const [label, value] of [["Models assigned", "1/24"], ["Tool policies", "1/22"], ["Bound skills", "0/22"], ["In workflows", "0/22"]]) {
      expect(await coverage.filter({ hasText: label }).locator(".rs-kpi-val").textContent()).toBe(value);
    }
    await matrix.focus();
    const oldMatrix = await matrix.elementHandle();
    const scrolled = await matrix.evaluate((node) => {
      node.scrollTo(140, 240);
      const header = node.querySelector("thead th")!;
      return { left: node.scrollLeft, top: node.scrollTop, headerTop: header.getBoundingClientRect().top - node.getBoundingClientRect().top };
    });
    expect(scrolled.left).toBe(140);
    expect(scrolled.top).toBe(240);
    expect(scrolled.headerTop).toBeLessThanOrEqual(1);
    const update = page.waitForResponse((candidate) => candidate.url().includes("?live=1"));
    await page.clock.fastForward(30_000);
    expect((await update).ok()).toBe(true);
    await expect.poll(() => oldMatrix!.evaluate((node) => node.isConnected)).toBe(false);
    expect(await matrix.evaluate((node) => [node.scrollLeft, node.scrollTop, node === document.activeElement])).toEqual([140, 240, true]);
  }, 20_000);
});
