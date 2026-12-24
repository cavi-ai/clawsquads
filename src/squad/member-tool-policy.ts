import { isDeepStrictEqual } from "node:util";
import { agentEntry } from "../host/host-sandbox.js";
import { asRecord } from "../values.js";
import { WORKBOARD_WORKER_TOOLS } from "./squad-tools.js";

/** Tool patterns are case-insensitive names with optional stars, not filesystem paths. */
export function matchesTool(list: unknown, name: string): boolean {
  if (!Array.isArray(list)) return false;
  const tool = name.trim().toLowerCase();
  return list.some((value) => {
    if (typeof value !== "string") return false;
    const pattern = value.trim().toLowerCase();
    if (!pattern.includes("*")) return pattern === tool;
    const parts = pattern.split("*");
    const first = parts.shift()!;
    const last = parts.pop()!;
    if (!tool.startsWith(first) || !tool.endsWith(last)) return false;
    let offset = first.length;
    for (const part of parts) {
      const index = tool.indexOf(part, offset);
      if (index < 0) return false;
      offset = index + part.length;
    }
    return offset <= tool.length - last.length;
  });
}

/** The sandbox selects the agent's list before the global fallback independently for each key. */
export function workerToolGaps(config: unknown, id: string) {
  const global = asRecord(asRecord(config)?.tools);
  const own = asRecord(agentEntry(config, id)?.tools);
  const sandbox = (tools: typeof own) => asRecord(asRecord(tools?.sandbox)?.tools);
  const local = sandbox(own);
  const defaults = sandbox(global);
  const list = (key: string) => Array.isArray(local?.[key]) ? local[key] : defaults?.[key];
  const allow = list("allow");
  const extra = list("alsoAllow");
  const denied = WORKBOARD_WORKER_TOOLS.filter((tool) =>
    [global?.deny, own?.deny, list("deny")].some((policy) => matchesTool(policy, tool)),
  );
  const missing = WORKBOARD_WORKER_TOOLS.filter((tool) => {
    if (denied.includes(tool)) return true;
    if (Array.isArray(allow) && allow.length === 0) return false;
    return !matchesTool(allow, tool) && !matchesTool(extra, tool);
  });
  return { missing, denied };
}

const TOOL_POLICY_KEYS = ["allow", "alsoAllow", "deny"] as const;
type ToolPolicyKey = (typeof TOOL_POLICY_KEYS)[number];
type ConfigToolPolicy = Partial<Record<ToolPolicyKey, unknown>>;
type ToolPolicyPatch = Partial<Record<ToolPolicyKey, string[]>>;
type InheritedToolPolicy = Pick<ConfigToolPolicy, "alsoAllow" | "deny">;
export type AttachedPolicyChange = { before: ToolPolicyPatch; after: ToolPolicyPatch };

/** The existing strings followed by each addition not already present (exact match). */
export function mergeStrings(existing: unknown, additions: readonly string[]): string[] {
  const merged = Array.isArray(existing) ? existing.filter((value): value is string => typeof value === "string") : [];
  for (const value of additions) if (!merged.includes(value)) merged.push(value);
  return merged;
}

function snapshotToolPolicy(policy: ConfigToolPolicy): ToolPolicyPatch {
  const snapshot: ToolPolicyPatch = {};
  for (const key of TOOL_POLICY_KEYS) {
    if (Array.isArray(policy[key])) snapshot[key] = mergeStrings(policy[key], []);
  }
  return snapshot;
}

/** An exact match can be reverted. For an edited list, only remove entries the attach added. */
export function undoAttachedToolPolicy(
  policy: ConfigToolPolicy,
  change?: AttachedPolicyChange,
  inherited?: InheritedToolPolicy,
): void {
  if (!change) return;
  for (const key of TOOL_POLICY_KEYS) {
    const before = change.before[key];
    const after = change.after[key];
    if (isDeepStrictEqual(before, after)) continue;
    if (isDeepStrictEqual(policy[key], after)) {
      if (!before) delete policy[key];
      else if (key === "alsoAllow" && Array.isArray(policy.allow) && policy.allow.length) policy.allow = mergeStrings(policy.allow, before);
      else policy[key] = [...before];
    } else if (Array.isArray(policy[key])) {
      const inheritedGrants = key === "alsoAllow" && !before ? mergeStrings(inherited?.alsoAllow, []) : [];
      const added = new Set(after?.filter((tool) => !before?.includes(tool) && !inheritedGrants.includes(tool)));
      const retained = policy[key].filter((tool: string) => !added.has(tool));
      // An edited local list still shadows the fallback that was copied on attach.
      policy[key] = key === "deny" && !before ? mergeStrings(inherited?.deny, retained) : retained;
    }
  }
}

/** OpenClaw accepts one allow shape per scope. Preserve an attached agent's profile and deny rules. */
export function applyAttachedToolPolicy(
  scope: "agent" | "sandbox",
  policy: ConfigToolPolicy,
  patch: ToolPolicyPatch,
  previous?: AttachedPolicyChange,
  inherited?: InheritedToolPolicy,
): AttachedPolicyChange | undefined {
  undoAttachedToolPolicy(policy, previous, inherited);
  const before = snapshotToolPolicy(policy);
  // A new sandbox deny list replaces its global fallback, so retain the inherited restrictions.
  if (patch.deny?.length) policy.deny = mergeStrings(policy.deny ?? inherited?.deny, patch.deny);
  // An explicit empty sandbox allow list permits every non-denied tool.
  const openSandbox = scope === "sandbox" && before.allow?.length === 0;
  const additions = patch.allow ?? (openSandbox ? [] : patch.alsoAllow ?? []);
  const permitted = additions.filter((name) =>
    !matchesTool(policy.deny, name) && !matchesTool(inherited?.deny, name) &&
    !matchesTool(policy.allow, name) && !matchesTool(policy.alsoAllow, name),
  );
  if (patch.allow || (Array.isArray(policy.allow) && (permitted.length || Array.isArray(policy.alsoAllow)))) {
    const existing = mergeStrings(policy.allow, mergeStrings(policy.alsoAllow, []));
    policy.allow = mergeStrings(existing, permitted);
    delete policy.alsoAllow;
  } else if (permitted.length) {
    // A new local alsoAllow list replaces the global sandbox list.
    const fallback = scope === "sandbox" ? inherited?.alsoAllow : undefined;
    const grants = Array.isArray(policy.alsoAllow) ? policy.alsoAllow : fallback;
    policy.alsoAllow = mergeStrings(grants, permitted);
  }
  const after = snapshotToolPolicy(policy);
  for (const key of TOOL_POLICY_KEYS) {
    if (isDeepStrictEqual(before[key], after[key])) {
      delete before[key];
      delete after[key];
    }
  }
  return Object.keys(before).length || Object.keys(after).length ? { before, after } : undefined;
}
