// Whether the host's tool policy lets an agent call a set of this plugin's tools, and the grant that makes it so.
import { PROPOSER_TOOLS } from "../../squad/squad-tools.js";
import { agentEntry, effectiveSandboxPolicy, hostSandboxFacts, sandboxToolsAllowed } from "../host-sandbox.js";
import { asRecord } from "../../values.js";

export type ProposerAccess = { ready: boolean; missing: string[]; blockedByGlobal?: true; blockedByDeny?: true };

/** A list entry covers a tool by its name, this plugin's id, the plugin group or the wildcard. */
const COVERING_ENTRIES = ["clawsquads", "group:plugins", "*"];
const PLUGIN_EXCLUDING_PROFILES: ReadonlySet<unknown> = new Set(["minimal", "coding", "messaging"]);

function covers(list: unknown, tool: string): boolean {
  return Array.isArray(list) && list.some((entry) => entry === tool || COVERING_ENTRIES.includes(entry as string));
}

/** The tool policy a sandboxed agent's calls also pass. */
function sandboxPolicy(policy: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  return asRecord(asRecord(policy?.sandbox)?.tools);
}

/** Whether the host's tool policy lets this agent call every one of `names`. */
export function toolAccess(
  hostConfig: unknown,
  agentId: string,
  names: readonly string[],
  sandboxed = hostSandboxFacts(hostConfig, agentId).sandboxed,
): ProposerAccess {
  const global = asRecord(asRecord(hostConfig)?.tools);
  const own = asRecord(agentEntry(hostConfig, agentId)?.tools);
  const profile = own?.profile ?? global?.profile;
  const effSandbox = effectiveSandboxPolicy(hostConfig, agentId);
  const sandboxAllowed = sandboxToolsAllowed(hostConfig, agentId);
  let blockedByGlobal = false;
  let blockedByDeny = false;
  const missing = names.filter((tool) => {
    const globallyBlocked = Array.isArray(global?.allow) && !covers(global.allow, tool);
    if (globallyBlocked) blockedByGlobal = true;
    const outsideAgentPolicy = Array.isArray(own?.allow)
      ? !covers(own.allow, tool)
      : PLUGIN_EXCLUDING_PROFILES.has(profile) && !covers(own?.alsoAllow, tool) && !covers(global?.alsoAllow, tool);
    const denied =
      covers(own?.deny, tool) ||
      covers(global?.deny, tool) ||
      (sandboxed && covers(effSandbox.deny, tool));
    if (denied) blockedByDeny = true;
    const sandboxBlocked = sandboxed && !effSandbox.openAllow && !covers(sandboxAllowed, tool);
    return globallyBlocked || outsideAgentPolicy || denied || sandboxBlocked;
  });
  return {
    ready: missing.length === 0,
    missing,
    ...(blockedByGlobal ? { blockedByGlobal: true as const } : {}),
    ...(blockedByDeny ? { blockedByDeny: true as const } : {}),
  };
}

export function proposerAccess(hostConfig: unknown, agentId: string): ProposerAccess {
  return toolAccess(hostConfig, agentId, PROPOSER_TOOLS);
}

/** Whether a deny list names squad_propose, this plugin, the plugin group or every tool for this agent. */
export function proposalDenied(
  hostConfig: unknown,
  agentId: string,
  sandboxed = hostSandboxFacts(hostConfig, agentId).sandboxed,
): boolean {
  const global = asRecord(asRecord(hostConfig)?.tools);
  const own = asRecord(agentEntry(hostConfig, agentId)?.tools);
  return [own?.deny, global?.deny, ...(sandboxed ? [effectiveSandboxPolicy(hostConfig, agentId).deny] : [])]
    .some((deny) => covers(deny, "squad_propose"));
}

/** Adds the uncovered tools to the policy's `allow` when it has one, else to its `alsoAllow`. */
function grantInPolicy(
  policy: Record<string, unknown>,
  names: readonly string[],
  scope: "agent" | "sandbox" = "agent",
  inheritedAlsoAllow?: unknown,
): boolean {
  const hasAllow = Array.isArray(policy.allow);
  if (scope === "sandbox" && hasAllow && (policy.allow as unknown[]).length === 0) return false;
  const key = hasAllow ? "allow" : "alsoAllow";
  const base = Array.isArray(policy[key])
    ? (policy[key] as unknown[])
    : key === "alsoAllow" && scope === "sandbox" && Array.isArray(inheritedAlsoAllow)
      ? (inheritedAlsoAllow as unknown[])
      : [];
  const added = names.filter((tool) => !covers(base, tool));
  if (added.length === 0) return false;
  policy[key] = [...base, ...added];
  return true;
}

/** Writes only this agent's entry: its tool policy, and its sandbox tool policy when it is sandboxed. */
export function grantTools(draft: Record<string, unknown>, agentId: string, names: readonly string[]): { changed: boolean } {
  const sandboxed = hostSandboxFacts(draft, agentId).sandboxed;
  if (toolAccess(draft, agentId, names, sandboxed).ready) return { changed: false };
  const globalSandbox = sandboxPolicy(asRecord(asRecord(draft)?.tools));
  const agents = (draft.agents ??= {}) as { entries?: Record<string, { tools?: Record<string, unknown> } | undefined> };
  const entries = (agents.entries ??= {});
  const tools = ((entries[agentId] ??= {}).tools ??= {});
  let changed = grantInPolicy(tools, names);
  if (sandboxed) {
    const sandbox = (tools.sandbox ??= {}) as { tools?: Record<string, unknown> };
    const target = (sandbox.tools ??= {});
    const eff = effectiveSandboxPolicy(draft, agentId);
    if (!eff.openAllow) changed = grantInPolicy(target, names, "sandbox", globalSandbox?.alsoAllow) || changed;
  }
  return { changed };
}

export function grantProposerTools(draft: Record<string, unknown>, agentId: string): { changed: boolean } {
  return grantTools(draft, agentId, PROPOSER_TOOLS);
}
