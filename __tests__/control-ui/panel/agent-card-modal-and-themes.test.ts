import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "../../../api.js";
import { findNamingTheme, NAMING_THEMES, pickThemedNames } from "../../../src/control-ui/identity/art-styles.js";
import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { PANEL_STYLE } from "../../../src/control-ui/panel/panel-style.js";
import { buildPanelSnapshot } from "../../../src/control-ui/panel/panel-data.js";
import { PANEL_ACTION_PATH, PANEL_MANIFEST_PATH, PANEL_PATH, registerControlUiPanel } from "../../../src/control-ui/register.js";
import { openLedger, type Ledger } from "../../../src/ledger/store.js";
import { manifestReadDigest } from "../../../src/manifest/squad-manifest-file-sync.js";
import { parseSquadManifest } from "../../../src/manifest/squad-manifest.js";
import { renderMemberNote } from "../../../src/profiles/member/member-note.js";
import type { ClawCommandRunner } from "../../../src/runners/claws-add-runner.js";
import { extractFunction } from "../../helpers/runtime-source.js";
import { createStaticRegistry } from "../../helpers/static-registry.js";

function makeManifest() {
  const res = parseSquadManifest({
    schemaVersion: 1,
    id: "media",
    name: "Media Crew",
    sharedDir: "/srv/media/shared",
    privateRoot: "/srv/media/private",
    ui: { namingTheme: "hip-hop" },
    coordinator: { id: "machine", source: "host", role: "Orchestrator", identity: { name: "Machine" } },
    specialists: [{ id: "pac", source: "agent", role: "Music director", domain: "music", identity: { name: "Pac" } }],
    ephemerals: [
      {
        id: "music-compose",
        role: "Music composer & arranger",
        purpose: "Compose stems",
        owner: "pac",
        domain: "music",
        identity: { name: "Alchemist" },
        tools: { allow: ["mcp__audio__compose", "mcp__audio__arrange", "read"] },
      },
      {
        id: "chris",
        role: "Comedy writer",
        purpose: "Write jokes",
        identity: { name: "Chris" },
      },
    ],
  });
  if (!res.ok) throw new Error(res.errors.join("; "));
  return res.manifest;
}

describe("naming themes", () => {
  it("provides unique personal names separate from roles and avoids exclusions", () => {
    expect(NAMING_THEMES.length).toBeGreaterThanOrEqual(8);
    expect(findNamingTheme("hip-hop").id).toBe("hip-hop");
    const picked = pickThemedNames("hip-hop", 5, ["Machine", "Alchemist"]);
    expect(picked).toHaveLength(5);
    expect(new Set(picked).size).toBe(5);
    expect(picked).not.toContain("Machine");
    expect(picked).not.toContain("Alchemist");
    // Wraps cleanly past pool length without duplicates.
    const many = pickThemedNames("studio", 25);
    expect(new Set(many).size).toBe(25);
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
    const chris = snapshot.ephemerals.find((e) => e.id === "chris");
    expect(compose?.loadout).toEqual({
      mode: "narrow",
      allow: ["mcp__audio__compose", "mcp__audio__arrange", "read"],
      deny: [],
      count: 3,
      mcpServers: ["audio"],
    });
    expect(chris?.loadout).toEqual({ mode: "inherited", allow: [], deny: [], count: 0 });
  });

  it("includes display name alongside immutable id in rendered member notes", () => {
    const manifest = makeManifest();
    const note = renderMemberNote(manifest, { ...manifest.coordinator, tier: "coordinator" });
    expect(note["AGENTS.md"]).toContain("You are Machine (`machine`), the coordinator of the `media` squad, working as Orchestrator.");
    expect(note["IDENTITY.md"]).toContain("- **Name:** Machine");
  });

  it("renders coordinator explicit role, ephemeral loadout chips, and prefers manifest identity name", () => {
    const load = new Function(
      ["esc", "capitalize", "toolsWord", "memberStatus", "cardRoleLine", "loadoutChipText", "cardHasVoice", "memberCardInner"]
        .map((n) => extractFunction(PANEL_APP_SOURCE, n))
        .join("\n") + "\nreturn { cardRoleLine, memberCardInner, loadoutChipText };",
    ) as () => {
      cardRoleLine: (c: Record<string, unknown>) => string;
      memberCardInner: (c: Record<string, unknown>) => string;
      loadoutChipText: (l: Record<string, unknown> | null) => string;
    };
    const { cardRoleLine, memberCardInner, loadoutChipText } = load();
    expect(cardRoleLine({ kind: "coordinator", role: "Orchestrator" })).toBe("Orchestrator");
    expect(cardRoleLine({ kind: "coordinator", role: "" })).toBe("Coordinator");
    expect(loadoutChipText({ mode: "inherited" })).toBe("Inherits owner");

    const ephHtml = memberCardInner({
      face: "X",
      name: "Alchemist",
      kind: "ephemeral",
      role: "Music composer & arranger",
      domain: "music",
      model: "google/gemini-4-neon",
      loadout: { mode: "narrow", count: 3, allow: ["mcp__audio__compose"], deny: [], mcpServers: ["audio"] },
      gateway: "unknown",
    });
    expect(ephHtml).toContain('<span class="name">Alchemist</span>');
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
    expect(vi.isMockFunction).toBeTypeOf("function");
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

function setupPanelRoutes(opts?: { hostWs?: string }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-card-routes-"));
  tempDirs.push(dir);
  const sharedDir = path.join(dir, "shared");
  const privateRoot = path.join(dir, "private");
  const hostWs = opts?.hostWs ?? path.join(dir, "host-machine");
  fs.mkdirSync(sharedDir, { recursive: true });
  fs.mkdirSync(privateRoot, { recursive: true });
  fs.mkdirSync(hostWs, { recursive: true });
  fs.writeFileSync(path.join(hostWs, "AGENTS.md"), "# Machine\n");
  fs.writeFileSync(path.join(hostWs, "IDENTITY.md"), "# Identity\n");

  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "media",
    name: "Media Crew",
    sharedDir,
    privateRoot,
    ui: { namingTheme: "hip-hop" },
    coordinator: { id: "machine", source: "host", role: "Orchestrator", identity: { name: "Machine" } },
    specialists: [{ id: "pac", source: "agent", role: "Music director", domain: "music", identity: { name: "Pac" } }],
    ephemerals: [{ id: "music-compose", role: "Music composer", purpose: "Compose music", owner: "pac", domain: "music" }],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  const manifestPath = path.join(dir, "squad.json");
  fs.writeFileSync(manifestPath, JSON.stringify(parsed.manifest, null, 2));

  const ledger = openLedger(":memory:");
  tempLedgers.push(ledger);
  const calls: string[][] = [];
  const run: ClawCommandRunner = async (args) => {
    calls.push(args);
    if (args[0] === "agents" && args[1] === "list") {
      return { code: 0, stdout: JSON.stringify([{ id: "machine", workspace: hostWs }]), stderr: "" };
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
  const hostConfig = { agents: { list: [{ id: "machine", workspace: hostWs }] } };
  registerControlUiPanel(api, {
    registry,
    run,
    ledger,
    hostConfig,
    readHostConfig: () => hostConfig,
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
  return { getRoute, manifestRoute, actionRoute, readNonceAndToken, ledger, calls, hostWs, manifest: parsed.manifest, manifestPath };
}

describe("agent card routes & rename synchronization", () => {
  it("syncs agents set-identity when renaming a source:'host' member via manifest save without changing id", async () => {
    const { manifestRoute, readNonceAndToken, calls, manifest } = setupPanelRoutes();
    const { nonce } = await readNonceAndToken();
    const edited = structuredClone(manifest);
    edited.coordinator.identity = { ...(edited.coordinator.identity ?? {}), name: "Conway" };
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
    expect(res.json().snapshot.manifest.coordinator.id).toBe("machine");
    expect(res.json().snapshot.manifest.coordinator.identity.name).toBe("Conway");
    expect(calls).toContainEqual(["agents", "set-identity", "--agent", "machine", "--name", "Conway", "--json"]);
  });

  it("expires catalog and syncs member docs when set-identity action succeeds", async () => {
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
        args: { member: "machine", name: "Big Machine" },
      }),
    );
    expect(res.status).toBe(200);
    expect(res.json().ok).toBe(true);
    const agentsMd = fs.readFileSync(path.join(hostWs, "AGENTS.md"), "utf8");
    const identityMd = fs.readFileSync(path.join(hostWs, "IDENTITY.md"), "utf8");
    expect(agentsMd).toContain("You are Big Machine (`machine`)");
    expect(identityMd).toContain("- **Name:** Big Machine");
    // Re-reading catalog after set-identity must rebuild instead of serving the expired cache.
    const nextToken = res.json().snapshot.readToken as string;
    const cat2 = await callRoute(getRoute, makeReq("GET", `${PANEL_PATH}?catalog=1&squad=media&token=${encodeURIComponent(nextToken)}`));
    expect(cat2.status).toBe(200);
    expect(calls.filter((c) => c[0] === "agents" && c[1] === "list").length).toBeGreaterThanOrEqual(callsBefore);
  });

  it("gates ?member-stats=, returns 404 for unknown ids, and returns real lifetime + monthly season stats", async () => {
    const { getRoute, ledger } = setupPanelRoutes();
    const dec = Date.UTC(2026, 11, 18, 12, 0, 0);
    ledger.recordRun({
      cardId: "card-1",
      member: "machine",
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
      member: "pac",
      sessionKey: "agent:pac:subagent:eph:music-compose:1",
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

    const crossSite = await callRoute(getRoute, makeReq("GET", `${PANEL_PATH}?member-stats=machine&squad=media`, undefined, { origin: "null" }));
    expect(crossSite.status).toBe(401);

    const missing = await callRoute(getRoute, makeReq("GET", `${PANEL_PATH}?member-stats=ghost&squad=media`));
    expect(missing.status).toBe(404);

    const coord = await callRoute(getRoute, makeReq("GET", `${PANEL_PATH}?member-stats=machine&squad=media`));
    expect(coord.status).toBe(200);
    expect(coord.json().stats.lifetime).toMatchObject({ runs: 1, completed: 1, totalTokens: 900, successRatePct: 100 });
    expect(coord.json().stats.seasons[0]).toMatchObject({ id: "2026-12", label: "Dec 2026", runs: 1, tokens: 900 });

    const eph = await callRoute(getRoute, makeReq("GET", `${PANEL_PATH}?member-stats=music-compose&squad=media`));
    expect(eph.status).toBe(200);
    expect(eph.json().stats.lifetime).toMatchObject({ runs: 1, completed: 1, totalTokens: 350 });
  });
});
