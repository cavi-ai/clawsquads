// What the host config says about an agent's sandbox, the OpenShell plugin and the sandbox tool allowlists.
// Pure reads of the host config object; missing or malformed pieces read as unset and nothing throws.
import path from "node:path";
import { isSharedWithSquad, listFirstClassMembers, listSharedMembers, type SquadManifest, type SquadWorkflow } from "../manifest/squad-manifest.js";
import { asRecord, asString } from "../values.js";

export type HostSandboxFacts = { sandboxed: boolean; backend: string; binds: number; image?: string; refusedBind?: string };
export type OpenShellPluginInfo = {
  enabled: boolean;
  command: string;
  gateway?: string;
  gatewayEndpoint?: string;
  workspace?: string;
  policy?: string;
  mode?: "mirror" | "remote";
  from?: string;
};

export const IMAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,254}$/;
// OpenShell 0.1.12 expects a full image reference. Pin the amd64 + arm64 index.
export const OPEN_SHELL_IMAGE = "ghcr.io/nvidia/openshell-community/sandboxes/openclaw@sha256:c116946b3f9e84791630f21f115ac35c9c9f669af70ec0eef3035d79833a9550";
export const OPEN_SHELL_SETUP = "Install with `openclaw plugins install @openclaw/openshell-sandbox` or enable the installed plugin with `openclaw plugins enable openshell`. Restart the OpenClaw Gateway and check `openshell sandbox list`.";
const COMMAND_NAME = /^[A-Za-z0-9_.\/-]+$/;
const PLAIN_NAME = /^[A-Za-z0-9_.-]+$/;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f-\x9f]/;

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function validGatewayEndpoint(raw: unknown): string | undefined {
  const value = asString(raw)?.trim();
  if (!value || /\s/.test(value) || CONTROL_CHAR_RE.test(value)) return undefined;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    if (parsed.username || parsed.password) return undefined;
    return value;
  } catch {
    // Not a URL.
    return undefined;
  }
}

function safeTokenText(raw: unknown): string | undefined {
  const value = asString(raw)?.trim();
  if (!value || CONTROL_CHAR_RE.test(value)) return undefined;
  return value;
}

/** One agent's own config entry, from `agents.entries` or `agents.list`. */
export function agentEntry(hostConfig: unknown, agentId: string): Record<string, unknown> | undefined {
  const agents = asRecord(asRecord(hostConfig)?.agents);
  const wanted = agentId.trim().toLowerCase();
  const entries = asRecord(agents?.entries);
  if (entries) {
    const key = Object.keys(entries).find((k) => k.trim().toLowerCase() === wanted);
    const entry = key !== undefined ? asRecord(entries[key]) : undefined;
    if (entry) return entry;
  }
  const list = agents?.list;
  return Array.isArray(list) ? list.map(asRecord).find((agent) => typeof agent?.id === "string" && agent.id.trim().toLowerCase() === wanted) : undefined;
}

/** Returns a refusal message when the host config declares an agent registry and `agentId` is absent. */
export function deletedHostAgentReason(hostConfig: unknown, agentId: string): string | undefined {
  const agents = asRecord(asRecord(hostConfig)?.agents);
  const hasRegistry = asRecord(agents?.entries) !== undefined || Array.isArray(agents?.list);
  if (!hasRegistry || agentEntry(hostConfig, agentId)) return undefined;
  return `Agent ${JSON.stringify(agentId)} is no longer configured in OpenClaw (deleted or missing from agents config); update the squad roster or assign an active member.`;
}

/** Returns a refusal reason when `agentId` is absent from the squad roster (or unauthorized as a shared ref) or deleted from OpenClaw host config. */
export function cardAssigneeGoneReason(
  manifest: SquadManifest,
  hostConfig: unknown,
  agentId: string | undefined,
  squadForMember?: (id: string) => SquadManifest | null | undefined,
): string | undefined {
  const trimmed = agentId?.trim() ?? "";
  if (!trimmed) {
    return `Card has no assigned agent; reassign it to an active member of squad ${JSON.stringify(manifest.id)}.`;
  }
  const standing = listFirstClassMembers(manifest).some((member) => member.id === trimmed);
  if (!standing) {
    const sharedRef = listSharedMembers(manifest).find((ref) => ref.id === trimmed);
    if (!sharedRef) {
      return `Agent ${JSON.stringify(trimmed)} is no longer a member of squad ${JSON.stringify(manifest.id)}; reassign the card to an active member.`;
    }
    if (squadForMember) {
      const home = squadForMember(trimmed);
      const homeMember = home && home.id === sharedRef.homeSquad
        ? listFirstClassMembers(home).find((member) => member.id === trimmed)
        : undefined;
      if (!isSharedWithSquad(homeMember, manifest.id)) {
        return `Shared agent ${JSON.stringify(trimmed)} is no longer authorized for squad ${JSON.stringify(manifest.id)}; reassign the card to an active member.`;
      }
    }
  }
  return deletedHostAgentReason(hostConfig, trimmed);
}

export function deletedWorkflowRunnerReason(
  hostConfig: unknown,
  steps: SquadWorkflow["steps"],
  manualProfiles: SquadManifest["ephemerals"] = [],
): string | undefined {
  const manual = new Set(manualProfiles.map((profile) => profile.id));
  for (const step of steps) {
    if (manual.has(step.runner)) continue;
    const reason = deletedHostAgentReason(hostConfig, step.runner);
    if (reason) return `step ${step.id}: ${reason}`;
  }
}

function insideDir(target: string, dir: string): boolean {
  const relative = path.relative(path.resolve(dir), path.resolve(target));
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function agentSandboxMode(hostConfig: unknown, agentId: string): string {
  const defaults = asRecord(asRecord(asRecord(hostConfig)?.agents)?.defaults);
  return asString(asRecord(agentEntry(hostConfig, agentId)?.sandbox)?.mode) ?? asString(asRecord(defaults?.sandbox)?.mode) ?? "off";
}

/** True only when the agent's own config or `agents.defaults.sandbox.mode` explicitly sets `"off"`. */
export function explicitAgentSandboxOff(hostConfig: unknown, agentId: string): boolean {
  const ownMode = asString(asRecord(agentEntry(hostConfig, agentId)?.sandbox)?.mode);
  if (ownMode !== undefined) return ownMode === "off";
  const defaults = asRecord(asRecord(asRecord(hostConfig)?.agents)?.defaults);
  return asString(asRecord(defaults?.sandbox)?.mode) === "off";
}

export function agentSandboxScope(hostConfig: unknown, agentId: string): string {
  const defaults = asRecord(asRecord(asRecord(hostConfig)?.agents)?.defaults);
  return asString(asRecord(agentEntry(hostConfig, agentId)?.sandbox)?.scope) ?? asString(asRecord(defaults?.sandbox)?.scope) ?? "agent";
}

export function hostDefaultBackend(hostConfig: unknown): string {
  return asString(asRecord(asRecord(asRecord(asRecord(hostConfig)?.agents)?.defaults)?.sandbox)?.backend)?.trim() || "docker";
}

/** Desired isolation for managed members and backing agents, independent of per-agent drift. */
export function managedUsesOpenShell(manifest: SquadManifest, hostConfig: unknown): boolean {
  return manifest.sandbox.enabled && (manifest.sandbox.backend ?? hostDefaultBackend(hostConfig)) === "openshell";
}

/** Mirrors `hasEphemeralBacking` without creating a circular import into profiles. */
function requiresEphemeralBacking(profile: SquadManifest["ephemerals"][number]): boolean {
  if (!profile.tools?.allow?.length || profile.isolation === "runtime") return false;
  return (
    profile.isolation === "backing" ||
    profile.memory === "private" ||
    profile.openshellPolicy !== undefined
  );
}

/** A workflow uses one transport when its Workboard runners span different sandboxes. */
export function usesOpenShellHandoff(manifest: SquadManifest, hostConfig: unknown, workflow: SquadWorkflow): boolean {
  const runners = new Set(workflow.steps.map((step) => step.runner));
  const own = listFirstClassMembers(manifest).some((member) => {
    if (!runners.has(member.id)) return false;
    if (member.source !== "host") return managedUsesOpenShell(manifest, hostConfig);
    const facts = hostSandboxFacts(hostConfig, member.id);
    return facts.sandboxed && facts.backend === "openshell";
  });
  if (own) return true;
  return listSharedMembers(manifest).some((ref) => {
    if (!runners.has(ref.id)) return false;
    const facts = hostSandboxFacts(hostConfig, ref.id);
    return facts.sandboxed && facts.backend === "openshell";
  });
}

export function hasSharedBind(
  hostConfig: unknown,
  agentId: string,
  manifest: Pick<SquadManifest, "sharedDir" | "sharedMount">,
): boolean {
  const facts = hostSandboxFacts(hostConfig, agentId);
  if (!facts.sandboxed || facts.backend !== "docker" || facts.refusedBind) return false;
  const defaults = asRecord(asRecord(asRecord(asRecord(hostConfig)?.agents)?.defaults)?.sandbox);
  const own = asRecord(agentEntry(hostConfig, agentId)?.sandbox);
  return [...strings(asRecord(defaults?.docker)?.binds), ...strings(asRecord(own?.docker)?.binds)]
    .includes(`${path.resolve(manifest.sharedDir)}:${manifest.sharedMount}:rw`);
}

/** Attachments retain the host's settings even when they differ from the squad. */
export function usesOpenShell(manifest: SquadManifest, hostConfig: unknown): boolean {
  const managed = managedUsesOpenShell(manifest, hostConfig);
  if (managed && manifest.ephemerals.some(requiresEphemeralBacking)) return true;
  return listFirstClassMembers(manifest).some((member) => {
    if (member.source !== "host") return managed;
    const facts = hostSandboxFacts(hostConfig, member.id);
    return facts.sandboxed && facts.backend === "openshell";
  });
}

/** Whether the host sandboxes an agent's work, with which backend, how many Docker binds it resolves to, and the image it names. */
export function hostSandboxFacts(hostConfig: unknown, agentId: string): HostSandboxFacts {
  const defaults = asRecord(asRecord(asRecord(hostConfig)?.agents)?.defaults)?.sandbox;
  const defaultSandbox = asRecord(defaults);
  const own = asRecord(agentEntry(hostConfig, agentId)?.sandbox);
  const mode = agentSandboxMode(hostConfig, agentId);
  const backend = asString(own?.backend)?.trim() || hostDefaultBackend(hostConfig);
  const ownDocker = asRecord(own?.docker);
  const defaultDocker = asRecord(defaultSandbox?.docker);
  const sources = [...strings(defaultDocker?.binds), ...strings(ownDocker?.binds)];
  const binds = sources.length;
  const image = asString(ownDocker?.image) ?? asString(defaultDocker?.image);
  const workspace = asString(agentEntry(hostConfig, agentId)?.workspace)?.trim();
  const allowsOutside = (ownDocker?.dangerouslyAllowExternalBindSources ?? defaultDocker?.dangerouslyAllowExternalBindSources) === true;
  const roots = [...(workspace ? [workspace] : []), ...strings(defaultDocker?.allowedBindSources), ...strings(ownDocker?.allowedBindSources)];
  const refusedBind =
    workspace && !allowsOutside
      ? sources.map((bind) => bind.split(":")[0] ?? "").find((source) => source !== "" && !roots.some((root) => insideDir(source, root)))
      : undefined;
  return {
    sandboxed: mode === "non-main" || mode === "all",
    backend,
    binds,
    ...(image !== undefined && IMAGE_NAME.test(image) ? { image } : {}),
    ...(refusedBind !== undefined ? { refusedBind } : {}),
  };
}

/** Leading OpenShell CLI connection flags (`--gateway`, `--gateway-endpoint`, `--workspace`). */
export function buildOpenShellBaseArgs(
  plugin: Pick<OpenShellPluginInfo, "gateway" | "gatewayEndpoint" | "workspace"> = {},
): string[] {
  return [
    ...(plugin.gateway ? ["--gateway", plugin.gateway] : []),
    ...(plugin.gatewayEndpoint ? ["--gateway-endpoint", plugin.gatewayEndpoint] : []),
    ...(plugin.workspace ? ["--workspace", plugin.workspace] : []),
  ];
}

/** The host's OpenShell plugin settings; tokens and URLs are kept only when valid. */
export function openshellPlugin(hostConfig: unknown): OpenShellPluginInfo {
  const entry = asRecord(asRecord(asRecord(hostConfig)?.plugins)?.entries)?.openshell;
  const config = asRecord(asRecord(entry)?.config);
  const command = asString(config?.command);
  const gateway = asString(config?.gateway);
  const gatewayEndpoint = validGatewayEndpoint(config?.gatewayEndpoint);
  const workspace = asString(config?.workspace);
  const policy = safeTokenText(config?.policy);
  const mode = config?.mode === "mirror" || config?.mode === "remote" ? config.mode : undefined;
  const from = safeTokenText(config?.from);
  return {
    enabled: asRecord(entry)?.enabled === true,
    command: command !== undefined && COMMAND_NAME.test(command) ? command : "openshell",
    ...(gateway !== undefined && PLAIN_NAME.test(gateway) ? { gateway } : {}),
    ...(gatewayEndpoint !== undefined ? { gatewayEndpoint } : {}),
    ...(workspace !== undefined && PLAIN_NAME.test(workspace) ? { workspace } : {}),
    ...(policy !== undefined ? { policy } : {}),
    ...(mode !== undefined ? { mode } : {}),
    ...(from !== undefined ? { from } : {}),
  };
}

/** Effective sandbox tool policy for an agent: each key uses agent-replaces-global precedence. */
export function effectiveSandboxPolicy(hostConfig: unknown, agentId: string): {
  allow: unknown; alsoAllow: unknown; deny: unknown; openAllow: boolean;
} {
  const layer = (tools: unknown) => asRecord(asRecord(asRecord(tools)?.sandbox)?.tools);
  const local = layer(agentEntry(hostConfig, agentId)?.tools);
  const defaults = layer(asRecord(hostConfig)?.tools);
  const pick = (key: string) => (Array.isArray(local?.[key]) ? local[key] : defaults?.[key]);
  const allow = pick("allow");
  return { allow, alsoAllow: pick("alsoAllow"), deny: pick("deny"), openAllow: Array.isArray(allow) && allow.length === 0 };
}

/** The sandbox layer's allowed tool names for an agent (agent-replaces-global per key). */
export function sandboxToolsAllowed(hostConfig: unknown, agentId: string): string[] {
  const policy = effectiveSandboxPolicy(hostConfig, agentId);
  return [...new Set([...strings(policy.allow), ...strings(policy.alsoAllow)])];
}
