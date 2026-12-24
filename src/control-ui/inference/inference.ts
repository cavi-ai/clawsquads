// What the panel infers for the operator, and the four writes that let them override it: the library
// (memory-wiki vault) it reads, the squads folder, and the default root for member offices
// (`agents.defaults.workspace`). Pure module with every side effect injected (the CLI runner, the
// directory check, mkdir), like panel-actions.ts; register.ts wires the real ones.
//
// `inference-status` is read-only. `library-init`, `library-link` and `squads-dir-set` write host
// config or a directory, each behind `confirm: true` and a spent nonce; the panel's confirm strip names
// the exact config key and value before it sends one.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import os from "node:os";
import path from "node:path";

import { commandErrorMessage, type ClawCommandRunner } from "../../runners/claws-add-runner.js";
import { liveSwapRefusal } from "../../host/gateway-active-work.js";
import { resolveWikiVault } from "../../library/wiki-vault.js";
import { configGet } from "../../host/catalog/host-catalog.js";
import { createGatewayRpcCaller, gatewayConfigLease, type GatewayRpcCaller } from "../../runners/gateway-rpc.js";
import { expandHome, failureText } from "../../values.js";

export const MEMORY_WIKI_PLUGIN_ID = "memory-wiki";
export const VAULT_PATH_KEY = "plugins.entries.memory-wiki.config.vault.path";
export const SQUADS_DIR_KEY = "plugins.entries.clawsquads.config.squadsDir";
export const AGENTS_WORKSPACE_KEY = "agents.defaults.workspace";
const PATH_MAX = 2000;

export type DirState = "dir" | "file" | "missing";

export type InferenceStatus = {
  library: {
    enabled: boolean;
    vaultPath: string;
    /** "memory-wiki config" when `vault.path` is set, else "default location". */
    source: "memory-wiki config" | "default location";
    scope: "global" | "agent";
    exists: boolean;
  };
  squadsDir: {
    /** The folder this gateway serves squads from right now. */
    path: string;
    source: "plugin config" | "default location";
    exists: boolean;
    /** Set when the saved `squadsDir` differs from the running one: it applies once the gateway reloads. */
    savedPath?: string;
  };
  office: {
    /** `agents.defaults.workspace`, when set. */
    hostWorkspace?: string;
    source?: "agents.defaults.workspace";
  };
};

export type InferenceDeps = {
  run: ClawCommandRunner;
  callGateway?: GatewayRpcCaller;
  recheckModels?: () => Promise<import("../data/live-data.js").LiveSource<import("../../host/catalog/host-catalog.js").CatalogModel[]>>;
  /** "dir" / "file" / "missing" for an absolute path; rejects only on an unexpected fs error. */
  dirState: (p: string) => Promise<DirState>;
  mkdir: (dir: string) => Promise<string | undefined>;
  /** The squads folder this gateway is serving now (`registry.squadsDir`). */
  runningSquadsDir: string;
  /** Standing member ids of the squad a write names, for a per-agent vault. */
  memberIds?: () => string[];
  /** Panel requests in flight in this process: the host counts each as active root work, so the live-swap guard discounts them. */
  ownRootRequests?: () => number;
  /** Told the memory-wiki host config each time one is read, so the LIBRARY view follows a link. */
  onWikiConfig?: (hostConfig: unknown) => void;
  stateDir?: string;
  homedir?: string;
};

export type InferenceResult = { ok: true; [key: string]: unknown } | { ok: false; errors: string[] };


function plainString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

type WikiEntry = { enabled?: boolean; config?: { vault?: { path?: unknown; scope?: unknown } } } | undefined;
type InferenceConfig = {
  agents?: { defaults?: { workspace?: unknown } };
  plugins?: {
    enabled?: boolean;
    allow?: string[];
    deny?: string[];
    entries?: { "memory-wiki"?: WikiEntry; clawsquads?: { config?: { squadsDir?: unknown } } };
  };
};

async function readWikiEntry(deps: InferenceDeps): Promise<WikiEntry> {
  const entry = await configGet<WikiEntry>(deps.run, "plugins.entries.memory-wiki");
  deps.onWikiConfig?.({ plugins: { entries: { [MEMORY_WIKI_PLUGIN_ID]: entry } } });
  return entry && typeof entry === "object" ? entry : undefined;
}

/** The host's `agents.defaults.workspace`, absolute. `undefined` when it is not set or cannot be read. */
export async function inferHostWorkspace(run: ClawCommandRunner, homedir: string = os.homedir()): Promise<string | undefined> {
  try {
    const value = plainString(await configGet<string>(run, AGENTS_WORKSPACE_KEY));
    return value ? path.resolve(expandHome(value, homedir)) : undefined;
  } catch {
    // The host config names no default workspace.
    return undefined;
  }
}

/** The default private root of a new squad: `<agents.defaults.workspace>/<squadId>`, so its members
 * (`<root>/<memberId>`) and its `.memory` dot-dir live in the squad's own folder, never
 * in the host's main agent workspace. `undefined` when the host workspace is not set or cannot be read —
 * the caller then keeps its own default. */
export async function inferPrivateRoot(run: ClawCommandRunner, squadId: string, homedir: string = os.homedir()): Promise<string | undefined> {
  const workspace = await inferHostWorkspace(run, homedir);
  return workspace ? path.join(workspace, squadId) : undefined;
}

/** The library, squads folder and office root as the host would resolve them now. */
export async function readInferenceStatus(deps: InferenceDeps, savedConfig?: InferenceConfig): Promise<InferenceStatus> {
  const homedir = deps.homedir ?? os.homedir();
  const snapshot = savedConfig ?? (deps.callGateway ? (await gatewayConfigLease<InferenceConfig>(deps.callGateway)).config : undefined);
  const entry = snapshot ? snapshot.plugins?.entries?.[MEMORY_WIKI_PLUGIN_ID] : await readWikiEntry(deps);
  if (snapshot) deps.onWikiConfig?.({ plugins: { entries: { [MEMORY_WIKI_PLUGIN_ID]: entry } } });
  const enabled = !!entry && entry.enabled !== false;
  // A disabled or unconfigured memory-wiki still has a place it would use: show that one.
  const located = resolveWikiVault(
    { plugins: { entries: { [MEMORY_WIKI_PLUGIN_ID]: { ...(entry ?? {}), enabled: true } } } },
    { stateDir: deps.stateDir, homedir },
  );
  if (!located.ok) throw new Error(failureText(located));
  const configuredVault = plainString(entry?.config?.vault?.path);
  const library: InferenceStatus["library"] = {
    enabled,
    vaultPath: located.vaultPath,
    source: configuredVault ? "memory-wiki config" : "default location",
    scope: located.scope,
    exists: (await deps.dirState(located.vaultPath)) === "dir",
  };

  const saved = plainString(snapshot ? snapshot.plugins?.entries?.clawsquads?.config?.squadsDir : await configGet<string>(deps.run, SQUADS_DIR_KEY));
  const savedPath = saved ? path.resolve(expandHome(saved, homedir)) : undefined;
  const squadsDir: InferenceStatus["squadsDir"] = {
    path: deps.runningSquadsDir,
    source: saved ? "plugin config" : "default location",
    exists: (await deps.dirState(deps.runningSquadsDir)) === "dir",
    ...(savedPath && savedPath !== deps.runningSquadsDir ? { savedPath } : {}),
  };

  const workspace = plainString(snapshot?.agents?.defaults?.workspace);
  const hostWorkspace = !snapshot ? await inferHostWorkspace(deps.run, homedir)
    : workspace ? path.resolve(expandHome(workspace, homedir)) : undefined;
  const office: InferenceStatus["office"] = hostWorkspace
    ? { hostWorkspace, source: "agents.defaults.workspace" }
    : {};
  return { library, squadsDir, office };
}

function checkPath(action: string, value: unknown): { ok: true; path: string } | { ok: false; errors: string[] } {
  if (typeof value !== "string" || !value.trim()) return { ok: false, errors: [`${action} needs path`] };
  const p = value.trim();
  if (p.length > PATH_MAX) return { ok: false, errors: [`${action} path is longer than ${PATH_MAX} characters`] };
  if (p.includes("\0") || !path.isAbsolute(p)) return { ok: false, errors: [`${action} path must be absolute`] };
  return { ok: true, path: path.resolve(p) };
}

async function liveSwapRefused(deps: InferenceDeps): Promise<InferenceResult | undefined> {
  const refusal = await liveSwapRefusal(deps.run, deps.ownRootRequests?.() ?? 0);
  return refusal ? { ok: false, errors: [refusal] } : undefined;
}

/** Writes one string key. A non-zero `config set` whose value reads back as saved is a write the host
 * accepted and applies later (a deferred plugin reload): `deferred` carries the host's message. */
async function configSetString(deps: InferenceDeps, key: string, value: string): Promise<{ error?: string; deferred?: string }> {
  const result = await deps.run(["config", "set", key, JSON.stringify(value), "--strict-json"]);
  if (result.code === 0) return {};
  const message = commandErrorMessage(result);
  const saved = await configGet<unknown>(deps.run, key).catch(() => undefined);
  return saved === value ? { deferred: message } : { error: message };
}

/** `library-init`: `wiki init` lays out the vault memory-wiki resolves (its `vault.path`, else
 * `<state>/wiki/main`); the CLI takes no path of its own. A per-agent vault is initialised once per
 * squad member. */
async function runLibraryInit(deps: InferenceDeps, args: Record<string, unknown>): Promise<InferenceResult> {
  if (args.confirm !== true) return { ok: false, errors: ["library-init needs confirm:true"] };
  const entry = await readWikiEntry(deps);
  const agents = entry?.config?.vault?.scope === "agent" ? (deps.memberIds?.() ?? []) : [undefined];
  if (!agents.length) return { ok: false, errors: ["library-init: this library is per agent; name a squad so its members get one"] };
  if (!entry || entry.enabled === false) {
    if (args.enable !== true) return { ok: false, errors: ["library-init: memory-wiki is disabled; confirm enabling it (enable:true) to continue"] };
    const refused = await liveSwapRefused(deps);
    if (refused) return refused;
    const enabled = await deps.run(["plugins", "enable", MEMORY_WIKI_PLUGIN_ID]);
    if (enabled.code !== 0) return { ok: false, errors: [commandErrorMessage(enabled)] };
  }
  for (const agent of agents) {
    const init = (id?: string) => deps.run(["wiki", "init", ...(id ? ["--agent", id] : []), "--json"]);
    let result = await init(agent);
    // The wiki CLI wants an agent id and resolves the host's default one; a host with none configured
    // refuses a bare `wiki init`, so the squad's first member stands in for a global vault.
    const standIn = deps.memberIds?.()[0];
    if (result.code !== 0 && !agent && standIn && /No default memory-wiki agent/i.test(commandErrorMessage(result))) {
      result = await init(standIn);
    }
    if (result.code !== 0) return { ok: false, errors: [commandErrorMessage(result)] };
  }
  return { ok: true, initialized: agents.length, status: await readInferenceStatus(deps) };
}

/** `library-link`: points memory-wiki at an existing folder. */
async function runLibraryLink(deps: InferenceDeps, args: Record<string, unknown>): Promise<InferenceResult> {
  if (args.confirm !== true) return { ok: false, errors: ["library-link needs confirm:true"] };
  const checked = checkPath("library-link", args.path);
  if (!checked.ok) return checked;
  const state = await deps.dirState(checked.path);
  if (state !== "dir") {
    return { ok: false, errors: [state === "file" ? "library-link path is a file, not a folder" : "library-link folder not found"] };
  }
  const refused = await liveSwapRefused(deps);
  if (refused) return refused;
  const call = deps.callGateway ?? createGatewayRpcCaller({ run: deps.run });
  const { hash, config } = await gatewayConfigLease<InferenceConfig>(call);
  const policy = config.plugins;
  const entry = policy?.entries?.[MEMORY_WIKI_PLUGIN_ID];
  const enable = !entry || entry.enabled === false;
  if (enable && args.enable !== true) {
    return { ok: false, errors: ["library-link: memory-wiki is disabled; confirm enabling it (enable:true) to continue"] };
  }
  if (policy?.enabled === false || policy?.deny?.includes(MEMORY_WIKI_PLUGIN_ID) ||
      (policy?.allow?.length && !policy.allow.includes(MEMORY_WIKI_PLUGIN_ID))) {
    return { ok: false, errors: ["library-link: memory-wiki is blocked by host plugin policy"] };
  }
  let saved = config;
  if (enable || entry.config?.vault?.path !== checked.path) {
    // One merge patch keeps the old vault inactive until the new path has passed host validation.
    const patch = { ...(enable ? { enabled: true } : {}), config: { vault: { path: checked.path } } };
    const result = await call<{ ok: boolean; config?: InferenceConfig }>("config.patch", {
      baseHash: hash, raw: JSON.stringify({ plugins: { entries: { [MEMORY_WIKI_PLUGIN_ID]: patch } } }),
    }, { fallbackToCli: false });
    if (!result?.ok) return { ok: false, errors: ["library-link: gateway did not confirm the configuration change"] };
    saved = result.config ?? (await gatewayConfigLease<InferenceConfig>(call)).config;
    const linked = saved.plugins?.entries?.[MEMORY_WIKI_PLUGIN_ID];
    if (!linked || linked.enabled === false || linked.config?.vault?.path !== checked.path) {
      return { ok: false, errors: ["library-link: gateway did not confirm the linked vault"] };
    }
  }
  return { ok: true, key: VAULT_PATH_KEY, value: checked.path, status: await readInferenceStatus(deps, saved) };
}

/** `squads-dir-set`: saves `squadsDir`, creating the folder first; existing squads are never moved. */
async function runSquadsDirSet(deps: InferenceDeps, args: Record<string, unknown>): Promise<InferenceResult> {
  if (args.confirm !== true) return { ok: false, errors: ["squads-dir-set needs confirm:true"] };
  const checked = checkPath("squads-dir-set", args.path);
  if (!checked.ok) return checked;
  if ((await deps.dirState(checked.path)) === "file") return { ok: false, errors: ["squads-dir-set path is a file, not a folder"] };
  const refused = await liveSwapRefused(deps);
  if (refused) return refused;
  await deps.mkdir(checked.path);
  const set = await configSetString(deps, SQUADS_DIR_KEY, checked.path);
  if (set.error) return { ok: false, errors: [set.error] };
  return { ok: true, key: SQUADS_DIR_KEY, value: checked.path, ...(set.deferred ? { deferred: set.deferred } : {}), status: await readInferenceStatus(deps) };
}

export const INFERENCE_ACTIONS = ["inference-status", "gguf-search", "models-recheck", "library-init", "library-link", "squads-dir-set"] as const;
export function isInferenceAction(action: unknown): action is (typeof INFERENCE_ACTIONS)[number] {
  return typeof action === "string" && (INFERENCE_ACTIONS as readonly string[]).includes(action);
}

export async function runInferenceAction(deps: InferenceDeps, action: unknown, args: unknown): Promise<InferenceResult> {
  const a = (args && typeof args === "object" && !Array.isArray(args) ? args : {}) as Record<string, unknown>;
  try {
    switch (action) {
      case "inference-status":
        return { ok: true, status: await readInferenceStatus(deps) };
      case "gguf-search":
        return { ok: true, candidates: await (await import("../../host/catalog/gguf-discovery.js")).searchGguf(a.family) };
      case "models-recheck": {
        const models = await deps.recheckModels?.();
        return models?.ok ? { ok: true, models } : { ok: false, errors: ["OpenClaw model catalog unavailable."] };
      }
      case "library-init":
        return await runLibraryInit(deps, a);
      case "library-link":
        return await runLibraryLink(deps, a);
      case "squads-dir-set":
        return await runSquadsDirSet(deps, a);
      default:
        return { ok: false, errors: ["unknown action"] };
    }
  } catch (error) {
    return { ok: false, errors: [formatErrorMessage(error)] };
  }
}
