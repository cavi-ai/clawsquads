// One parser for `agents list --json`, shared by every caller that needs to know what the host
// actually has: `control-ui/live-data.ts`'s gateway roster and `squad-status.ts`'s orphan check.
// Each was hand-rolling the same top-level-array-or-{agents:[...]}-wrapper parse; a bug fixed in one
// silently stayed a bug in the other.
import { resolveAgentWorkspaceDir } from "openclaw/plugin-sdk/agent-runtime";
import { commandErrorMessage, type ClawCommandRunner } from "../runners/claws-add-runner.js";
import { parseJsonArrayOutput, parseJsonOutput } from "../cli/cli-output.js";
import { asRecord } from "../values.js";

export type HostAgent = {
  id: string;
  isDefault?: boolean;
  workspace?: string;
  model?: string;
  identityName?: string;
  identityEmoji?: string;
  identityAvatarUrl?: string;
};

type RawAgent = {
  id?: unknown;
  isDefault?: unknown;
  workspace?: unknown;
  model?: unknown;
  identityName?: unknown;
  identityEmoji?: unknown;
  identityAvatarUrl?: unknown;
};

/** Every agent `agents list --json` reports, kept to the fields this plugin reads. */
export async function listHostAgents(run: ClawCommandRunner): Promise<HostAgent[]> {
  const result = await run(["agents", "list", "--json"]);
  if (result.code !== 0) {
    throw new Error(commandErrorMessage(result));
  }
  // `agents list --json` prints a top-level array; some hosts wrap it as { agents: [...] }, and the
  // plugin logger prefixes lines with "[plugins]", so the array is parsed from the first bracket.
  const stream = result.stdout.trim() ? result.stdout : result.stderr;
  const list: RawAgent[] | undefined =
    parseJsonArrayOutput<RawAgent>(stream) ?? parseJsonOutput<{ agents?: RawAgent[] }>(stream)?.agents;
  if (!list) {
    throw new Error("agents list returned no JSON");
  }
  const agents: HostAgent[] = [];
  for (const raw of list) {
    if (typeof raw.id !== "string") {
      continue;
    }
    agents.push({
      id: raw.id,
      ...(raw.isDefault === true ? { isDefault: true } : {}),
      ...(typeof raw.workspace === "string" ? { workspace: raw.workspace } : {}),
      ...(typeof raw.model === "string" ? { model: raw.model } : {}),
      ...(typeof raw.identityName === "string" ? { identityName: raw.identityName } : {}),
      ...(typeof raw.identityEmoji === "string" ? { identityEmoji: raw.identityEmoji } : {}),
      ...(typeof raw.identityAvatarUrl === "string" ? { identityAvatarUrl: raw.identityAvatarUrl } : {}),
    });
  }
  return agents;
}

function readModelPrimary(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim();
  const obj = asRecord(value);
  return typeof obj?.primary === "string" && obj.primary.trim() ? obj.primary.trim() : undefined;
}

/**
 * Resolves the host agent roster in-process from `api.config` (no `openclaw agents list` subprocess).
 * Returns `null` when the config object carries neither `agents.entries` nor `agents.list`, so
 * callers with a minimal/empty config fall back to `listHostAgents(run)`.
 */
export function listHostAgentsFromConfig(hostConfig: unknown): HostAgent[] | null {
  const root = asRecord(hostConfig);
  const agents = asRecord(root?.agents);
  if (!agents) return null;

  const entries = asRecord(agents.entries);
  const list = Array.isArray(agents.list) ? agents.list : [];
  const entryIds = entries ? Object.keys(entries) : [];
  if (!entryIds.length && !list.length) return null;

  const defaults = asRecord(agents.defaults);
  const defaultModel = readModelPrimary(defaults?.model);
  const defaultWorkspace = typeof defaults?.workspace === "string" && defaults.workspace.trim() ? defaults.workspace : undefined;

  const byId = new Map<string, Record<string, unknown>>();
  for (const id of entryIds) {
    const raw = asRecord(entries?.[id]);
    if (raw) byId.set(id, raw);
  }
  for (const item of list) {
    const raw = asRecord(item);
    if (typeof raw?.id !== "string" || !raw.id.trim()) continue;
    const prev = byId.get(raw.id);
    byId.set(raw.id, prev ? { ...prev, ...raw } : raw);
  }
  if (!byId.size) return null;

  const out: HostAgent[] = [];
  for (const [id, raw] of byId) {
    let workspace = typeof raw.workspace === "string" && raw.workspace.trim() ? raw.workspace : undefined;
    if (!workspace) {
      try {
        const resolved = resolveAgentWorkspaceDir(hostConfig as Parameters<typeof resolveAgentWorkspaceDir>[0], id);
        if (typeof resolved === "string" && resolved.trim()) workspace = resolved;
      } catch {
        // The host could not resolve this agent's workspace: use the default.
        workspace = defaultWorkspace;
      }
    }
    const model = readModelPrimary(raw.model) ?? defaultModel;
    const identity = asRecord(raw.identity);
    const identityName =
      typeof identity?.name === "string" && identity.name.trim()
        ? identity.name
        : typeof raw.identityName === "string" && raw.identityName.trim()
          ? raw.identityName
          : undefined;
    const identityEmoji =
      typeof identity?.emoji === "string" && identity.emoji.trim()
        ? identity.emoji
        : typeof raw.identityEmoji === "string" && raw.identityEmoji.trim()
          ? raw.identityEmoji
          : undefined;
    const identityAvatarUrl =
      typeof identity?.avatarUrl === "string" && identity.avatarUrl.trim()
        ? identity.avatarUrl
        : typeof identity?.avatar === "string" && identity.avatar.trim()
          ? identity.avatar
          : typeof raw.identityAvatarUrl === "string" && raw.identityAvatarUrl.trim()
            ? raw.identityAvatarUrl
            : undefined;
    out.push({
      id,
      ...(raw.default === true || raw.isDefault === true ? { isDefault: true } : {}),
      ...(workspace ? { workspace } : {}),
      ...(model ? { model } : {}),
      ...(identityName ? { identityName } : {}),
      ...(identityEmoji ? { identityEmoji } : {}),
      ...(identityAvatarUrl ? { identityAvatarUrl } : {}),
    });
  }
  return out;
}
