// The panel's routes on a fake host: the squads the route tests share, and the request and response they send.
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { OpenClawPluginApi } from "../../api.js";
import { type ControlUiPanelDeps, registerControlUiPanel } from "../../src/control-ui/register.js";
import { openLedger } from "../../src/ledger/store.js";
import { type SquadManifest, parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import type { SquadRegistry } from "../../src/squad/squad-registry.js";
import { createStaticRegistry } from "./static-registry.js";

export function manifest(): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    name: "Alpha Squad",
    sharedDir: "/srv/squads/alpha/shared",
    privateRoot: "/srv/squads/alpha/private",
    coordinator: { id: "member-one", role: "planner" },
    specialists: [{ id: "member-two", domain: "delivery" }],
    ephemerals: [{ id: "scout", purpose: "read-only survey" }],
  });
  if (!result.ok) throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
  return result.manifest;
}

export const ALPHA_PATH = "/srv/squads/squad-alpha/squad.json";

/** A registry serving one squad, "squad-alpha", at ALPHA_PATH. */
export function one() {
  return createStaticRegistry([{ id: "squad-alpha", path: ALPHA_PATH, manifest: manifest() }]);
}

export function beta(): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1, id: "squad-beta", name: "Beta", sharedDir: "/srv/squads/squad-beta/shared", privateRoot: "/srv/squads/squad-beta/private",
    coordinator: { id: "b-one", role: "planner" }, specialists: [{ id: "b-two", domain: "ops" }],
  });
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.manifest;
}

/** A registry serving three squads: two parsed ("squad-alpha", "squad-beta") and one that never
 * parsed ("broken"), so a request can name any of the three. */
export function two() {
  return createStaticRegistry([
    { id: "squad-beta", path: "/srv/squads/squad-beta/squad.json", manifest: beta() },
    { id: "squad-alpha", path: ALPHA_PATH, manifest: manifest() },
    { id: "broken", path: "/srv/squads/broken/squad.json", manifest: null, parseError: "not valid JSON" },
  ]);
}

export type RouteParams = { path: string; auth: string; match?: string; handler: Function };

/** The doctor's host half (`agents list` / `models list`) with an empty roster and catalog, so a
 * manifest save never falls through to the real OpenClaw CLI runner and spawns a subprocess. */
export const doctorHostStub: ClawCommandRunner = async (args) => {
  if (args[0] === "agents") return { code: 0, stdout: JSON.stringify([]), stderr: "" };
  if (args[0] === "models") return { code: 0, stdout: JSON.stringify({ models: [{ key: "acme/one", available: true }] }), stderr: "" };
  if (args[0] === "config" && args[1] === "get" && args[2] === "agents.entries") return { code: 0, stdout: "{}", stderr: "" };
  if (args[0] === "config" && args[1] === "get" && args[2] === "plugins.entries.clawsquads.hooks") return { code: 0, stdout: '{"allowConversationAccess":true}', stderr: "" };
  return { code: 1, stdout: "", stderr: "unexpected" };
};

export function harness(registry: SquadRegistry, deps: Partial<Omit<ControlUiPanelDeps, "registry">> = {}) {
  const routes: RouteParams[] = [];
  const descriptors: Record<string, unknown>[] = [];
  const hooks: Array<{ name: string; fn: () => unknown }> = [];
  const logged: string[] = [];
  const api = {
    registerHttpRoute: (params: RouteParams) => routes.push(params),
    on: (name: string, fn: () => unknown) => hooks.push({ name, fn }),
    session: {
      controls: {
        registerControlUiDescriptor: (descriptor: Record<string, unknown>) => descriptors.push(descriptor),
      },
    },
    logger: { info() {}, warn: (message: string) => logged.push(message), error: (message: string) => logged.push(message), debug() {} },
  } as unknown as OpenClawPluginApi;
  // A caller that names no ledger must never fall through to registerControlUiPanel's own default
  // (the real SQLite ledger at the operator's state dir): an in-memory store per call instead.
  // Same for the switcher's last pick: a file in a fresh temp dir, never the operator's state dir.
  const lastSquadPath = path.join(mkdtempSync(path.join(os.tmpdir(), "panel-last-squad-")), "panel-last-squad.json");
  const workflowProposalsDir = mkdtempSync(path.join(os.tmpdir(), "panel-workflow-proposals-"));
  registerControlUiPanel(api, { registry, run: doctorHostStub, ledger: openLedger(":memory:"), lastSquadPath, workflowProposalsDir, prewarm: false, ...deps });
  return { routes, descriptors, hooks, logged };
}

export function fakeRes() {
  const res = { statusCode: 0, headers: {} as Record<string, string>, body: "" };
  return {
    res,
    io: {
      writeHead(status: number, headers: Record<string, string>) {
        res.statusCode = status;
        res.headers = headers;
        return this;
      },
      end(chunk?: string) {
        res.body = chunk ?? "";
        return this;
      },
    },
  };
}

export function fakeReq(url: string, headers: Record<string, string> = {}) {
  return { url, method: "GET", headers };
}

/** A request whose body is readable via `for await (const chunk of req)`, as the real handler reads it. */
export function req(method: string, url: string, body?: string, headers: Record<string, string> = {}) {
  return {
    url,
    method,
    headers,
    [Symbol.asyncIterator]: async function* () {
      if (body) yield Buffer.from(body);
    },
  };
}
