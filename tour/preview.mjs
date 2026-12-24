// Serves the ClawSquads tab from this checkout's dist/ with a populated squad and no OpenClaw gateway.
//   ./node_modules/.bin/tsc -p tsconfig.json && node tour/preview.mjs [--port 4310] [--ttl 1800] [--squad crew] [--away 22] [--trophies 3]
// Every host dependency is answered from tour/fixtures; every write answers that nothing is changed.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { createHost } from "./fixtures/host.mjs";
import { buildHome } from "./fixtures/home.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
const BUILD = "./node_modules/.bin/tsc -p tsconfig.json && node scripts/copy-tab-runtime.mjs";
const REFUSAL = { ok: false, errors: ["Preview: nothing is changed."] };

const { values: opts } = parseArgs({
  options: { port: { type: "string", default: "4310" }, ttl: { type: "string", default: "1800" }, squad: { type: "string", default: "crew" }, away: { type: "string", default: "0" }, trophies: { type: "string", default: "0" } },
});
const port = Number(opts.port);
const ttlSeconds = Number(opts.ttl);
if (!Number.isInteger(port) || port < 1 || port > 65535 || !(ttlSeconds > 0)) {
  console.error("preview: --port must be 1-65535 and --ttl a positive number of seconds");
  process.exit(2);
}

function newestSource(dir) {
  let newest = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) newest = Math.max(newest, newestSource(full));
    else if (/\.(ts|js)$/.test(entry.name)) newest = Math.max(newest, fs.statSync(full).mtimeMs);
  }
  return newest;
}

function requireFreshBuild() {
  const built = path.join(dist, "src", "control-ui", "panel", "panel-app.js");
  if (!fs.existsSync(built)) {
    console.error("preview: dist/ is missing. Run: cd " + root + " && " + BUILD);
    process.exit(1);
  }
  if (fs.statSync(built).mtimeMs < newestSource(path.join(root, "src", "control-ui"))) {
    console.error("preview: dist/ is older than src/control-ui. Run: cd " + root + " && " + BUILD);
    process.exit(1);
  }
}

async function loadDist() {
  const names = ["src/control-ui/register.js", "src/squad/lifecycle/create-squad.js", "src/squad/squad-registry.js", "src/squad/lifecycle/squad-plan.js", "src/memory/fact-format.js", "src/ledger/store.js", "src/manifest/squad-manifest.js", "src/workflow/workflow-proposals.js"];
  const mods = {};
  for (const name of names) mods[name] = await import(pathToFileURL(path.join(dist, name)).href);
  return (name) => mods[name];
}

function hostPage(squad) {
  const src = "/plugins/clawsquads/panel?squad=" + encodeURIComponent(squad);
  return [
    "<!doctype html><html><head><meta charset=\"utf-8\"><title>ClawSquads preview</title><style>",
    "html,body{margin:0;height:100%;background:#0e0f13;color:#9aa0ac;font:12px system-ui,sans-serif}",
    ".rail{position:fixed;left:0;top:0;bottom:0;width:56px;background:#14161c;border-right:1px solid #232733}",
    ".bar{position:fixed;left:56px;right:0;top:0;height:44px;background:#14161c;border-bottom:1px solid #232733;display:flex;align-items:center;padding:0 16px}",
    "iframe{position:fixed;left:56px;top:44px;right:0;bottom:0;width:calc(100% - 56px);height:calc(100% - 44px);border:0;background:#0e0f13}",
    "</style></head><body><div class=\"rail\"></div><div class=\"bar\">Preview</div>",
    "<iframe sandbox=\"allow-scripts\" title=\"ClawSquads\" src=\"" + src + "\"></iframe>",
    "<script>var f=document.querySelector('iframe');if(location.hash)f.src=f.getAttribute('src')+location.hash;</script>",
    "</body></html>",
  ].join("");
}

requireFreshBuild();
const mods = await loadDist();
const { registerControlUiPanel, PANEL_ACTION_PATH, PANEL_PATH } = mods("src/control-ui/register.js");

const homeDir = path.join(root, ".tmp", "preview-home");
fs.rmSync(homeDir, { recursive: true, force: true });
fs.mkdirSync(homeDir, { recursive: true });

const host = createHost();
const home = await buildHome({ dist: mods, homeDir, host, studio: opts.squad === "studio" });

// --away N opens every squad as last seen N hours ago; --trophies N puts N beaten bosses on each shelf.
const campPath = path.join(homeDir, "panel-camp.json");
const HOUR_MS = 3600000;
const WON = ["Ship the pricing page", "Cut onboarding to three steps", "Move the docs", "Launch the beta", "Rebuild search", "Open the waitlist"];
const seeded = {};
for (const entry of home.registry.list()) {
  if (!entry.manifest) continue;
  const first = entry.manifest.coordinator.id;
  seeded[entry.id] = {
    ...(Number(opts.away) > 0 ? { seenAt: Date.now() - Number(opts.away) * HOUR_MS } : {}),
    trophies: WON.slice(0, Math.max(0, Number(opts.trophies) || 0)).map((title, i) => ({ id: "won-" + i, title, at: Date.now() - (i + 2) * 30 * HOUR_MS, agentId: first })),
  };
}
fs.writeFileSync(campPath, JSON.stringify({ squads: seeded }) + "\n");

const routes = [];
const api = {
  registerHttpRoute: (route) => routes.push(route),
  on: () => {},
  session: { controls: { registerControlUiDescriptor: () => {} } },
  logger: { info() {}, warn() {}, error: (m) => console.error(m), debug() {} },
};
registerControlUiPanel(api, {
  registry: home.registry,
  run: host.run,
  ledger: home.ledger,
  hostConfig: home.hostConfig,
  readHostConfig: () => home.hostConfig,
  probeImage: async () => false,
  probeOpenShell: async () => "ready",
  readGuard: home.readGuard,
  hostIdentity: home.hostIdentity,
  lastSquadPath: path.join(homeDir, "panel-last-squad.json"),
  campPath,
  workflowProposalsDir: path.join(homeDir, "workflow-proposals"),
  workshopDir: path.join(homeDir, "workshop"),
  runtimeProfile: "preview",
  prewarm: false,
});

const squadIds = home.registry.list().filter((e) => e.manifest).map((e) => e.id);
const defaultSquad = squadIds.includes(opts.squad) ? opts.squad : squadIds[0];
if (opts.squad !== defaultSquad) console.error("preview: no squad " + JSON.stringify(opts.squad) + "; opening " + defaultSquad);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const origin = req.headers.origin === "null" ? { "access-control-allow-origin": "null", vary: "Origin" } : {};
  try {
    if (url.pathname === "/" && (req.method === "GET" || req.method === "HEAD")) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(hostPage(defaultSquad));
      return;
    }
    const route = routes.find((r) => (r.match === "prefix" ? url.pathname.startsWith(r.path) : url.pathname === r.path));
    if (!route) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
      return;
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204, { ...origin, "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type" });
      res.end();
      return;
    }
    // The action handler accepts only settings reads and unconfirmed plans on this preview.
    const panelAction = req.method === "POST" && route.path === PANEL_ACTION_PATH && url.pathname === PANEL_ACTION_PATH;
    if (!panelAction && req.method !== "GET" && req.method !== "HEAD") {
      req.resume();
      res.writeHead(422, { ...origin, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(REFUSAL));
      return;
    }
    if ((await route.handler(req, res)) === false && !res.headersSent) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
    }
  } catch (error) {
    console.error("preview: " + url.pathname + " failed: " + (error?.stack ?? error));
    if (!res.headersSent) res.writeHead(500, { ...origin, "content-type": "application/json" });
    res.end(JSON.stringify({ ok: false, reason: "error" }));
  }
});

let shuttingDown = false;
function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(refresh);
  server.close();
  fs.rmSync(homeDir, { recursive: true, force: true });
  process.exit(code);
}
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
server.on("error", (error) => {
  console.error("preview: " + (error.code === "EADDRINUSE" ? "port " + port + " is already in use (pass --port)" : error.message));
  shutdown(1);
});

// The host roster the page reads comes from the live cache, so each squad's live read is kept warm.
const warm = () => Promise.all(squadIds.map((id) => fetch("http://127.0.0.1:" + port + PANEL_PATH + "?live=1&squad=" + encodeURIComponent(id)).then((r) => r.arrayBuffer()).catch(() => {})));
const refresh = setInterval(warm, 10_000);

await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
await warm();
setTimeout(() => shutdown(0), ttlSeconds * 1000);
console.log("preview: http://127.0.0.1:" + port + "/  (pid " + process.pid + ", squads: " + squadIds.join(", ") + ", exits in " + ttlSeconds + "s)");
