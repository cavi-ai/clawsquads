import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import type { OpenClawPluginApi } from "../../../api.js";
import { agentEntry, agentSandboxMode, agentSandboxScope, hasSharedBind, hostSandboxFacts, openshellPlugin } from "../../host/host-sandbox.js";
import { configuredAgentModel, strictHostRoute } from "../../host/catalog/model-catalog.js";
import { ephemeralSpawnIssue, listFirstClassMembers, listSharedMembers, type SquadEphemeral, type SquadManifest } from "../../manifest/squad-manifest.js";
import { assertBackingMemoryScope, backingCollision, backingMemoryMatches, type EphemeralBacking } from "../../profiles/ephemeral/ephemeral-backing.js";
import { explainMemberModel } from "../routing/member-model.js";
import { acpMemberRoute } from "../member-runtime.js";
import { managedModelKeys } from "../routing/model-routing.js";
import { extraPathMatches, type ConfigAgentEntry as Entry, type SquadMemberConfigEntry } from "../squad-config-patch.js";
import type { resolveSquadPolicy } from "../lifecycle/squad-provisioning.js";

type Policy = ReturnType<typeof resolveSquadPolicy>;
type Roster = Record<string, { model?: string; known: boolean; workspaceMatches: boolean }>;
type Cell = { planned: string; issue?: string; details?: string[] };
type Row = { id: string; state: "Matches" | "Review" | "Pending" | "Unknown" | "Caller"; cells: Cell[] };
const strings = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

/** Shared, unpinned profiles may run as any caller. Never present one caller as the universal route. */
export function sharedProfileRoutes(manifest: SquadManifest, config: unknown, roster?: Roster, preview = false) {
  const cache = new Map<string | undefined, { model?: string; source: string }>();
  const members = listFirstClassMembers(manifest);
  return (profile: SquadEphemeral) => {
    const canCache = !profile.allowedModels?.length;
    const hit = canCache ? cache.get(profile.domain) : undefined;
    if (hit) return hit;
    const choices = members.filter(member => !ephemeralSpawnIssue(profile, member)).map(({ id: callerId }) => {
      const route = explainMemberModel(manifest, profile.id, config, { callerId, preview });
      const caller = roster?.[callerId];
      return !route.model && caller?.model ? { model: caller.model, source: "Caller configured model" } : route;
    });
    const result = choices.some(route => route.model !== choices[0]?.model) ? { source: "Varies by caller" } : choices[0]!;
    if (canCache) cache.set(profile.domain, result);
    return result;
  };
}

function isolation(policy: Policy, id: string, entry: Entry | undefined, backing?: EphemeralBacking): Cell {
  const { manifest, defaultBackend, hostConfig, attachedIds } = policy;
  const attached = attachedIds.has(id);
  if (attached && !entry) return { planned: "Host settings", issue: "Agent missing" };
  const facts = hostSandboxFacts(hostConfig, id);
  const mode = agentSandboxMode(hostConfig, id);
  const label = (backend: string, scope: string) =>
    [backend === "openshell" ? "OpenShell" : backend === "docker" ? "Docker" : "Other", scope].join(" · ");
  const current = !facts.sandboxed ? "Off" : label(facts.backend, agentSandboxScope(hostConfig, id)) +
    (mode === "non-main" ? " · non-main" : "");
  const backend = attached ? facts.backend : manifest.sandbox.backend ?? defaultBackend;
  const enabled = attached ? facts.sandboxed : manifest.sandbox.enabled;
  const planned = attached ? current : enabled ? label(backend, "session") : "Off";
  let issue: string | undefined;
  if (enabled && backend === "openshell" && !openshellPlugin(hostConfig).enabled) issue = "Plugin disabled";
  else if (enabled && backend !== "openshell" && backend !== "docker") issue = "Unsupported backend";
  else if (entry && planned !== current) issue = "Now " + current;
  else if (entry && enabled && !attached && entry.sandbox?.workspaceAccess !== "rw") issue = "Workspace needs write access";
  else if (entry && enabled && backend === "docker" && !backing && manifest.sandbox.enabled &&
    !hasSharedBind(hostConfig, id, manifest)) issue = "No usable team bind";
  return { planned, issue };
}

function memory(policy: Policy, entry: Entry | undefined, backing?: EphemeralBacking): Cell {
  const { manifest, hostConfig } = policy;
  if (backing) {
    const planned = backing.memory ? "Private notes" : "Search off";
    try {
      assertBackingMemoryScope([backing], hostConfig, manifest.sandbox);
    } catch (error) {
      return { planned, issue: formatErrorMessage(error) };
    }
    if (entry && backingCollision(backing, entry.workspace)) return { planned, issue: "Wrong workspace" };
    if (entry && !backingMemoryMatches(backing, entry, hostConfig)) return { planned, issue: "Policy differs" };
    return { planned };
  }
  const global = (hostConfig as OpenClawPluginApi["config"] | undefined)?.memory?.search;
  const search = entry?.memory?.search;
  const roots = [...(Array.isArray(global?.extraPaths) ? global.extraPaths : []), ...(Array.isArray(search?.extraPaths) ? search.extraPaths : [])];
  const disabled = (search?.enabled ?? global?.enabled) === false;
  return { planned: "Team index", issue: disabled ? "Search off"
    : entry && !roots.some(root => extraPathMatches(root, manifest.sharedDir)) ? "Folder missing" : undefined };
}

type Tools = SquadMemberConfigEntry["tools"];
function grantIssue(required: Tools, actual: NonNullable<Entry["tools"]> | undefined, attached: boolean) {
  const grants = required.allow ?? required.alsoAllow ?? [];
  const denied = strings(actual?.deny);
  const blocked = grants.find(tool => denied.includes(tool) || denied.includes("*"));
  if (blocked) return "Denied " + blocked;
  const allowed = strings(actual?.allow);
  const extra = strings(actual?.alsoAllow);
  const missing = grants.filter(tool => !allowed.includes(tool) && !extra.includes(tool));
  if (missing.length) return missing.length === 1 ? "Missing " + missing[0] : missing.length + " missing";
  if (required.deny?.some(tool => !denied.includes(tool))) return "Deny list incomplete";
  if (required.allow && !attached && (extra.length || allowed.some(tool => !grants.includes(tool)) ||
    denied.some(tool => !required.deny?.includes(tool)))) return "Allow or deny list differs";
}

function permissions(policy: Policy, id: string, entry: Entry | undefined, backing?: EphemeralBacking): Cell {
  const { manifest, attachedIds, patch } = policy;
  const required: Tools = backing ? { allow: backing.toolsAllow, deny: backing.toolsDeny, profile: "full" }
    : patch.agents.entries[id]!.tools;
  const sandbox = backing && manifest.sandbox.enabled ? required : required.sandbox?.tools;
  const details = [...(required.allow ?? required.alsoAllow ?? []), ...(required.deny ?? []).map(tool => "Deny " + tool)];
  const planned = required.allow ? required.allow.length + " allowed" : "+" + details.length + " grants";
  let issue: string | undefined;
  if (entry) {
    const attached = attachedIds.has(id);
    issue = grantIssue(required, entry.tools, attached);
    if (!issue && !attached && required.profile && entry.tools?.profile !== required.profile) issue = "Profile differs";
    if (!issue && backing && entry.tools?.swarm !== false) issue = "Swarm not disabled";
    if (!issue && sandbox) {
      const problem = grantIssue(sandbox, entry.tools?.sandbox?.tools, attached);
      if (problem) issue = "Sandbox · " + problem;
    }
  }
  return { planned, details, issue };
}

function delegation(policy: Policy, id: string, entry: Entry | undefined, backing?: EphemeralBacking): Cell {
  const { manifest, patch, hostConfig, backings } = policy;
  const defaults = (hostConfig as OpenClawPluginApi["config"] | undefined)?.agents?.defaults?.subagents;
  const actual = strings(entry?.subagents?.allowAgents ?? defaults?.allowAgents);
  const names = (ids: string[]) => ids.map(key => backings.find(b => b.agentId === key)?.ephemeralId ?? key).join(", ") || "None";
  const required = backing ? [] : patch.agents.entries[id]!.subagents?.allowAgents;
  if (!required) {
    const targets = id === manifest.coordinator.id
      ? [...manifest.specialists.map(member => member.id), ...listSharedMembers(manifest).map(ref => ref.id)]
      : [];
    targets.push(...backings.filter(b => b.owner === id).map(b => b.agentId));
    const missing = targets.filter(key => !actual.includes("*") && !actual.includes(key));
    return { planned: entry ? names(actual) : "Host settings", issue: entry && missing.length ? "Missing " + names(missing) : undefined };
  }
  const differs = actual.some(key => !required.includes(key)) || required.some(key => !actual.includes(key));
  return { planned: names(required), issue: !entry ? undefined : differs ? "Now " + names(actual)
    : !Array.isArray(entry.subagents?.allowAgents) ? "Inherits host" : undefined };
}

/** Configuration comparison only. No Gateway commands, provider queries or sandbox probes. */
export function squadReadiness(policy: Policy, roster?: Roster) {
  const { manifest, hostConfig } = policy;
  const rows: Row[] = [];
  const known = !!hostConfig && typeof hostConfig === "object" && !Array.isArray(hostConfig);
  const add = (id: string, model: Cell, backing?: EphemeralBacking) => {
    const key = backing?.agentId ?? id;
    const entry: Entry | undefined = agentEntry(hostConfig, key);
    const observed = roster?.[key];
    if (manifest.modelRouting === "local-only" && !policy.attachedIds.has(key)) {
      const primary = backing ? (backing.model ?? backing.allowedModels?.[0]) : policy.patch.agents.entries[key]?.model;
      if (!primary) model.issue = "Local model missing";
      else if (entry && !model.issue) {
        const keys = managedModelKeys(manifest, key, primary);
        if (configuredAgentModel(hostConfig, key) !== primary || !strictHostRoute(hostConfig, key, keys, [...keys])) {
          model.issue = "Local-only policy differs";
        }
      }
    }
    const cells = [model, isolation(policy, key, entry, backing), memory(policy, entry, backing),
      permissions(policy, key, entry, backing), delegation(policy, key, entry, backing)];
    if (observed?.known === false && entry) cells[1]!.issue = "Agent missing";
    if (observed?.known && observed.workspaceMatches === false && !policy.attachedIds.has(key) &&
      [manifest.coordinator, ...manifest.specialists].find(member => member.id === key)?.source === "agent") cells[2]!.issue = "Wrong workspace";
    if (!known) for (const cell of cells) delete cell.issue;
    const review = cells.some(cell => cell.issue);
    const state = !known ? "Unknown" : review ? "Review" : !entry ? "Pending" : "Matches";
    rows.push({ id, state, cells });
  };
  for (const member of listFirstClassMembers(manifest)) {
    const id = member.id;
    const acp = acpMemberRoute(member, hostConfig);
    if (acp) {
      const planned = ["ACP " + acp.desired.agent, acp.desired.backend ?? acp.backend, acp.desired.model ?? acp.model].filter(Boolean).join(" · ");
      add(id, { planned, issue: acp.findings[0]?.message, details: known ? acp.findings.map(f => f.fix ?? f.message) : [] });
      continue;
    }
    const route = explainMemberModel(manifest, id, hostConfig, { preview: true });
    const current = roster?.[id]?.model ?? explainMemberModel(manifest, id, hostConfig).model;
    const planned = route.model ?? current;
    const pinsChild = manifest.modelRouting === "local-only" && member.source !== "host" && !agentEntry(hostConfig, id);
    const child = member.tier === "specialist" && !pinsChild
      ? explainMemberModel(manifest, id, hostConfig, { spawn: true, preview: true }).model : undefined;
    const issue = !planned ? "Unresolved" : !current && agentEntry(hostConfig, id) ? "No current model" : current && current !== planned ? "Now " + current
      : child && child !== planned ? "Spawn " + child : undefined;
    add(id, { planned: planned ?? "Host default", issue });
  }
  const shared = sharedProfileRoutes(manifest, hostConfig, roster, true);
  for (const profile of manifest.ephemerals) {
    const backing = policy.backings.find(b => b.ephemeralId === profile.id);
    const route = backing || profile.model || profile.owner || profile.allowedModels?.length
      ? explainMemberModel(manifest, profile.id, hostConfig, { preview: true })
      : shared(profile);
    const model = { planned: route.model ?? route.source, issue: route.source === "Unknown model" ? "Unresolved" : undefined };
    if (backing) add(profile.id, model, backing);
    else rows.push({ id: profile.id, state: !known ? "Unknown" : model.issue ? "Review" : "Caller",
      cells: [model, { planned: profile.owner ?? (profile.domain ? profile.domain + " caller" : "Caller") }, { planned: "No private index" },
        { planned: "Caller policy" }, { planned: "No own roster" }] });
  }
  return { columns: ["Role", "Model", "Isolation", "Memory", "Tool policy", "Delegation"], rows };
}
