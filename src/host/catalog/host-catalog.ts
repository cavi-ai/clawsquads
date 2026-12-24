// What the host's CLI and config say about its models, one agent's skills and the agent defaults.
import { parseJsonOutput } from "../../cli/cli-output.js";
import { commandErrorMessage, type ClawCommandRunner } from "../../runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "../../runners/gateway-rpc.js";
import { listHostModelsFull } from "../../squad/health/squad-doctor.js";
import type { HostModelFull } from "./model-catalog.js";

export type CatalogModel = Omit<HostModelFull, "tags" | "name"> & {
  name: string;
  configured: boolean;
  isDefault: boolean;
};
export type CatalogSkill = {
  name: string;
  description?: string;
  emoji?: string;
  eligible: boolean;
  /** Where the CLI says the skill came from (e.g. "openclaw-workspace" for the coordinator's own
   * workspace) and whether it ships bundled. Carried through, never classified, here. */
  source?: string;
  bundled?: boolean;
};
/** `agent` is the id the list was actually read for: the viewed manifest's coordinator when the host
 * roster knows it, else the first host agent. `workspaceDir`, when the CLI sends it, is the
 * coordinator's workspace root that `source: "openclaw-workspace"` skills resolve against. */
export type CatalogSkills = { agent: string; list: CatalogSkill[]; workspaceDir?: string };

function parseConfigOutput<T>(output: string): T | undefined {
  const trimmed = output.trim();
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    // OpenClaw prints a pretty-printed object or array on its own lines after any notices.
    const containerStart = trimmed.search(/^(?:\{|\[)[ \t]*\r?$/m);
    const start = containerStart >= 0 ? containerStart : trimmed.lastIndexOf("\n") + 1;
    try {
      return JSON.parse(trimmed.slice(start)) as T;
    } catch {
      return undefined;
    }
  }
}

/** `config get <path> --json` prints the raw value on success (a string, number, object, or `null`
 * for a valid path with no value) and `{ ok: false, error: { message } }` on failure. A path that is
 * declared but never set is not an error — its message says so — so it resolves to `undefined`
 * rather than rejecting; every other failure (a broken CLI, an invalid path) rejects. */
export async function configGet<T>(run: ClawCommandRunner, path: string): Promise<T | undefined> {
  const result = await run(["config", "get", path, "--json"]);
  const stream = result.stdout.trim() ? result.stdout : result.stderr;
  if (result.code !== 0) {
    const parsed = parseConfigOutput<{ ok?: boolean; error?: { message?: unknown } }>(stream);
    if (parsed?.ok === false && typeof parsed.error?.message === "string" && /valid but unset/i.test(parsed.error.message)) {
      return undefined;
    }
    throw new Error(commandErrorMessage(result));
  }
  const value = parseConfigOutput<T>(stream);
  if (value === undefined) throw new Error(`config get ${path} returned no JSON`);
  return value;
}

type RawSkill = {
  name?: unknown;
  description?: unknown;
  emoji?: unknown;
  eligible?: unknown;
  source?: unknown;
  bundled?: unknown;
  filePath?: unknown;
};

function parseCatalogSkills(agentId: string, parsed: { skills?: RawSkill[]; workspaceDir?: unknown }): CatalogSkills {
  const list: CatalogSkill[] = (parsed.skills ?? []).flatMap((s) =>
    typeof s.name === "string"
      ? [
          {
            name: s.name,
            ...(typeof s.description === "string" ? { description: s.description } : {}),
            ...(typeof s.emoji === "string" ? { emoji: s.emoji } : {}),
            eligible: s.eligible === true,
            ...(typeof s.source === "string" ? { source: s.source } : {}),
            ...(typeof s.bundled === "boolean" ? { bundled: s.bundled } : {}),
          },
        ]
      : [],
  );
  list.sort((a, b) => (a.eligible !== b.eligible ? (a.eligible ? -1 : 1) : a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return {
    agent: agentId,
    list,
    ...(typeof parsed.workspaceDir === "string" ? { workspaceDir: parsed.workspaceDir } : {}),
  };
}

async function readAgentSkills(
  run: ClawCommandRunner,
  agentId: string,
  callGateway?: GatewayRpcCaller,
): Promise<{ skills: RawSkill[]; workspaceDir?: unknown }> {
  if (callGateway) {
    try {
      const rpc = await callGateway<{ skills?: RawSkill[]; workspaceDir?: unknown }>("skills.status", { agentId }, { fallbackToCli: false });
      if (rpc && Array.isArray(rpc.skills)) {
        return { skills: rpc.skills, workspaceDir: rpc.workspaceDir };
      }
    } catch {
      // Fall back to CLI `skills list` when the RPC is unavailable on this host.
    }
  }
  const result = await run(["skills", "list", "--agent", agentId, "--json"]);
  if (result.code !== 0) throw new Error(commandErrorMessage(result));
  const parsed =
    parseJsonOutput<{ skills?: RawSkill[]; workspaceDir?: unknown }>(result.stdout) ??
    parseJsonOutput<{ skills?: RawSkill[]; workspaceDir?: unknown }>(result.stderr);
  if (!Array.isArray(parsed?.skills)) throw new Error("skills list returned no JSON");
  return { skills: parsed.skills, workspaceDir: parsed.workspaceDir };
}

/** One agent's skills as the host reports them: prefers in-process `skills.status` RPC when
 * `callGateway` is supplied, falling back to `skills list --agent <id> --json`. */
export async function listAgentSkills(
  run: ClawCommandRunner,
  agentId: string,
  callGateway?: GatewayRpcCaller,
): Promise<CatalogSkills> {
  return parseCatalogSkills(agentId, await readAgentSkills(run, agentId, callGateway));
}

export type AgentSkillFile = { name: string; source?: string; filePath?: string };

/** One agent's skills with the file each is read from, where the host names it. */
export async function listAgentSkillFiles(
  run: ClawCommandRunner,
  agentId: string,
  callGateway?: GatewayRpcCaller,
): Promise<AgentSkillFile[]> {
  const { skills } = await readAgentSkills(run, agentId, callGateway);
  return skills.flatMap((s) =>
    typeof s.name === "string"
      ? [
          {
            name: s.name,
            ...(typeof s.source === "string" ? { source: s.source } : {}),
            ...(typeof s.filePath === "string" ? { filePath: s.filePath } : {}),
          },
        ]
      : [],
  );
}

/** `models list --json` shaped into the picker's rows: available first, then configured, then by name.
 * The configured default model only marks a row, so a failed default read never fails the list.
 * `models list` starts after that read settles, so its rejection always reaches the caller, never unhandled. */
export async function loadCatalogModels(
  run: ClawCommandRunner,
  defaults: Promise<{ primary?: unknown } | undefined> = configGet<{ primary?: unknown }>(run, "agents.defaults.model"),
  agentId?: string,
  options: { callGateway?: GatewayRpcCaller; fallbackAgentId?: string | null; refresh?: boolean } = {},
): Promise<CatalogModel[]> {
  const modelDefaults = await defaults.catch(() => undefined);
  const raw = await listHostModelsFull(run, { agentId, ...options });
  const primaryKey = typeof modelDefaults?.primary === "string" ? modelDefaults.primary : undefined;
  const list: CatalogModel[] = raw.map((m) => ({
    key: m.key,
    name: m.name ?? m.key,
    available: m.available,
    local: m.local,
    configured: m.tags.includes("configured"),
    isDefault: primaryKey !== undefined && m.key === primaryKey,
    ...(m.input !== undefined ? { input: m.input } : {}),
    ...(m.contextWindow !== undefined ? { contextWindow: m.contextWindow } : {}),
  }));
  list.sort((a, b) => {
    if (a.available !== b.available) return Number(b.available ?? 0.5) - Number(a.available ?? 0.5);
    if (a.configured !== b.configured) return a.configured ? -1 : 1;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
  return list;
}

export function readConfigDefaults(hostConfig: unknown): {
  modelDefaults?: { primary?: unknown };
  sandboxDefaults?: { backend?: unknown; image?: unknown; network?: unknown };
  openshell?: { enabled?: unknown };
  workspaceDefault?: unknown;
} | null {
  if (!hostConfig || typeof hostConfig !== "object" || Array.isArray(hostConfig)) return null;
  const root = hostConfig as Record<string, unknown>;
  const agents = root.agents && typeof root.agents === "object" && !Array.isArray(root.agents)
    ? (root.agents as Record<string, unknown>)
    : undefined;
  const defaults = agents?.defaults && typeof agents.defaults === "object" && !Array.isArray(agents.defaults)
    ? (agents.defaults as Record<string, unknown>)
    : undefined;
  if (!agents && !defaults) return null;
  const model = defaults?.model;
  const modelDefaults =
    typeof model === "string"
      ? { primary: model }
      : model && typeof model === "object" && !Array.isArray(model)
        ? (model as { primary?: unknown })
        : undefined;
  const sandboxDefaults =
    defaults?.sandbox && typeof defaults.sandbox === "object" && !Array.isArray(defaults.sandbox)
      ? (defaults.sandbox as { backend?: unknown; image?: unknown; network?: unknown })
      : undefined;
  const plugins = root.plugins && typeof root.plugins === "object" && !Array.isArray(root.plugins)
    ? (root.plugins as Record<string, unknown>)
    : undefined;
  const entries = plugins?.entries && typeof plugins.entries === "object" && !Array.isArray(plugins.entries)
    ? (plugins.entries as Record<string, unknown>)
    : undefined;
  const openshell =
    entries?.openshell && typeof entries.openshell === "object" && !Array.isArray(entries.openshell)
      ? (entries.openshell as { enabled?: unknown })
      : undefined;
  return {
    modelDefaults,
    sandboxDefaults,
    openshell,
    workspaceDefault: defaults?.workspace,
  };
}
