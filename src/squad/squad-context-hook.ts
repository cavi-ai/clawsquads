// Puts a squad member's standing facts into its system prompt: its place in the squad, the shared
// folder, and what its configured OpenShell policy allows. The coordinator also gets the squad
// brief's routing block: the other members, the workflows and the profiles, one line each.
import path from "node:path";

import type { OpenClawPluginApi } from "../../api.js";
import { hasSharedBind, hostSandboxFacts, openshellPlugin } from "../host/host-sandbox.js";
import { generateMemberOpenShellPolicy } from "../host/openshell/openshell-policy.js";
import { isDirectorRole } from "../profiles/director-profiles.js";
import { profilesForCaller } from "../profiles/ephemeral/ephemeral-profile.js";
import { formatToolArgRule, isSpawnedRun } from "../profiles/ephemeral/lane-runtime-enforce.js";
import { MEMBER_SKILL_NAME } from "../profiles/member/member-skill-paths.js";
import { HANDOFF_INSTRUCTION, INTERNAL_BOARD_HANDOFF_INSTRUCTION, usesInternalHandoff } from "../workflow/artifacts.js";
import { workflowRootForContext } from "../workflow/workflow-dirs.js";
import { listFirstClassMembers, listProjects, listSharedMembers, type SquadEphemeral, type SquadFirstClassMember, type SquadManifest, type SquadSharedRef } from "../manifest/squad-manifest.js";
import type { WorkboardSessionBoardLookup } from "../host/host-port.js";
import { lookupNativeWorkboardBoard, memberSessionSquad } from "./squad-registry.js";
import { buildSquadBrief, formatAcpSwarmLine, renderSquadRouting } from "./health/squad-brief.js";

/** Longest block added to a specialist's prompt: it is paid on every turn. */
export const SQUAD_CONTEXT_MAX_CHARS = 900;
/** Longest block added to a specialist domain director's prompt with its lane routing matrix. */
export const SQUAD_DIRECTOR_CONTEXT_MAX_CHARS = 1800;
/** Longest block added to the coordinator's prompt, which also carries the routing block. */
export const SQUAD_COORDINATOR_CONTEXT_MAX_CHARS = 2400;
const MAX_HOSTS_SHOWN = 8;
const BLOCKED_HOST_HINT = "When OpenShell blocks a host, run the command that names it again: the operator is asked whether to allow it.";

export type SquadContextDeps = {
  squadForMember: (agentId: string) => SquadManifest | undefined;
  workboardSessionBoard?: WorkboardSessionBoardLookup;
  readHostConfig: () => unknown;
  /** Optional lookup for resolving an active spawned lane's squad manifest. */
  squadForId?: (squadId: string) => SquadManifest | undefined;
  /** Optional list of known squad ids for disambiguating hyphenated Workboard session keys. */
  squadIds?: () => string[];
  /** Optional lookup mapping a spawned sessionKey to its active ephemeral lane. */
  activeLaneForSession?: (sessionKey: string | undefined) => { squadId: string; profileId: string } | undefined;
  /** Text for the start of this agent's turn, such as what became of a proposal it wrote in chat. */
  notice?: (ctx: { agentId?: string; sessionKey?: string }) => string | undefined;
  /** Standing text for an agent outside every squad, such as how it files a squad plan from chat. */
  guide?: (ctx: { agentId?: string; sandboxed?: boolean }) => string | undefined;
};

type PolicyEntry = { endpoints?: Array<{ host?: unknown }>; binaries?: Array<{ path?: unknown }> };

/** Each host the member's policy allows, with the programs allowed to reach it: `host (curl, git)`. */
export function reachableHosts(manifest: SquadManifest, member: SquadFirstClassMember): string[] {
  const programs = new Map<string, Set<string>>();
  for (const entry of Object.values(generateMemberOpenShellPolicy(manifest, member).networkPolicies) as PolicyEntry[]) {
    const names = (entry.binaries ?? []).flatMap((binary) => (typeof binary.path === "string" ? [path.posix.basename(binary.path)] : []));
    for (const endpoint of entry.endpoints ?? []) {
      if (typeof endpoint.host !== "string") continue;
      const known = programs.get(endpoint.host) ?? new Set<string>();
      for (const name of names) known.add(name);
      programs.set(endpoint.host, known);
    }
  }
  return [...programs].map(([host, names]) => `${host} (${[...names].join(", ")})`);
}

function networkLine(hosts: string[], shown: number): string {
  if (!hosts.length) return "OpenShell policy: no network access configured.";
  const rest = hosts.length - shown;
  const list = shown ? `${hosts.slice(0, shown).join(", ")}${rest ? ` and ${rest} more` : ""}` : `the ${hosts.length} hosts in your policy`;
  return `OpenShell policy: only ${list}. Port and protocol restrictions also apply.`;
}

function compactIdLine(label: string, ids: readonly string[], budget: number): string | undefined {
  if (!ids.length || budget <= 0) return undefined;
  const prefix = `\n${label}: `;
  for (let count = ids.length; count > 0; count -= 1) {
    const rest = ids.length - count;
    const line = `${prefix}${ids.slice(0, count).join(", ")}${rest ? ` (+${rest} more)` : ""}`;
    if (line.length <= budget) return line;
  }
  return undefined;
}

/** The coordinator's routing block; empty when the squad has no one and nothing to route to. */
function coordinatorRouting(manifest: SquadManifest, agentId: string, budget: number, swarmDir: string): string {
  try {
    const brief = buildSquadBrief(manifest, agentId);
    return brief ? renderSquadRouting(brief, budget, { swarmDir }) : "";
  } catch {
    // A brief that cannot be built leaves the coordinator its standing facts.
    return "";
  }
}

/** Focused context injected into a spawned ephemeral lane run. */
function activeLaneContext(manifest: SquadManifest, profile: SquadEphemeral, budget: number): string {
  const lines = [
    `## Squad lane context`,
    `You are the \`${profile.id}\` lane of squad \`${manifest.id}\`.`,
    `Purpose: ${profile.purpose.replace(/[\s\x00-\x1f\x7f-\x9f]+/g, " ").trim()}`,
    ...(profile.skills?.length ? [`Skills (read each SKILL.md before executing): ${profile.skills.join(", ")}.`] : []),
    ...(profile.tools?.allow?.length ? [`Enforced tools.allow: ${profile.tools.allow.join(", ")}.`] : []),
    ...(profile.tools?.deny?.length ? [`Enforced tools.deny: ${profile.tools.deny.join(", ")}.`] : []),
    ...(profile.tools?.rules?.length ? [`Enforced tools.rules: ${profile.tools.rules.map(formatToolArgRule).join(" | ")}.`] : []),
  ];
  const base = lines.join("\n");
  if (!profile.persona?.trim()) return base.slice(0, budget);
  const prefix = `${base}\nPersona:\n`;
  const remaining = budget - prefix.length;
  if (remaining <= 20) return base.slice(0, budget);
  const persona = profile.persona.trim();
  return prefix + (persona.length <= remaining ? persona : `${persona.slice(0, remaining - 1).trimEnd()}…`);
}

/** Concise lane routing matrix for directors and specialists with callable lanes. */
function directorRouting(lanes: readonly SquadEphemeral[], budget: number): string {
  const head = 'Lanes (sessions_spawn label="eph:<id>"):';
  if (!lanes.length || head.length > budget) return "";
  const lines = [head];
  let used = head.length;
  for (let i = 0; i < lanes.length; i += 1) {
    const lane = lanes[i]!;
    const purpose = lane.purpose.replace(/[\s\x00-\x1f\x7f-\x9f]+/g, " ").trim();
    const shortPurpose = purpose.length > 90 ? `${purpose.slice(0, 89).trimEnd()}…` : purpose;
    const tag = lane.model ? ` [${lane.model}]` : "";
    const row = `- \`${lane.id}\`${tag}: ${shortPurpose}`;
    const rest = lanes.length - i - 1;
    const more = rest > 0 ? `\n- (+${rest} more in squad_roster)` : "";
    if (used + 1 + row.length + more.length > budget) {
      const overflow = `- (+${lanes.length - i} more in squad_roster)`;
      if (used + 1 + overflow.length <= budget) lines.push(overflow);
      break;
    }
    lines.push(row);
    used += 1 + row.length;
  }
  return lines.join("\n");
}

/** Concise service-card context injected when a shared specialist executes a card on a consumer squad's board. */
function serviceCardContext(
  homeManifest: SquadManifest,
  consumerManifest: SquadManifest,
  ref: SquadSharedRef,
  hostConfig: unknown,
): string {
  const role = ref.role?.replace(/[\s\x00-\x1f\x7f-\x9f]+/g, " ").trim();
  const rolePart = role ? ` (${JSON.stringify(role)})` : "";
  const domainPart = ref.domain ? `, domain ${ref.domain}` : "";
  const handoffLine = usesInternalHandoff(consumerManifest, hostConfig) ? INTERNAL_BOARD_HANDOFF_INSTRUCTION : HANDOFF_INSTRUCTION;
  const lines = [
    `## Squad service-card context`,
    `You are \`${ref.id}\`${rolePart}, home squad \`${homeManifest.id}\`, serving a card on consumer squad \`${consumerManifest.id}\`${domainPart}.`,
    `Your home workspace stays owned by \`${homeManifest.id}\`.`,
    `Memory scope in this session is strictly limited to \`${consumerManifest.id}\`'s squad-shared scope (\`shared: true\`); private home and consumer member notes are isolated.`,
    handoffLine,
  ];
  const text = lines.join("\n");
  return text.length <= SQUAD_CONTEXT_MAX_CHARS ? text : `${text.slice(0, SQUAD_CONTEXT_MAX_CHARS - 1).trimEnd()}…`;
}

/** The context block for a standing squad member, or nothing for any other agent. */
export function squadContextFor(deps: SquadContextDeps, agentId: string, turnSandboxed?: boolean, sessionKey?: string, nativeBoard?: string | null): string | undefined {
  if (isSpawnedRun(sessionKey)) {
    const activeLane = deps.activeLaneForSession?.(sessionKey);
    if (activeLane) {
      const laneManifest = deps.squadForId?.(activeLane.squadId) ?? deps.squadForMember(agentId);
      const profile = laneManifest?.ephemerals.find((entry) => entry.id === activeLane.profileId);
      if (laneManifest && profile) return activeLaneContext(laneManifest, profile, SQUAD_DIRECTOR_CONTEXT_MAX_CHARS);
    }
  }
  const manifest = deps.squadForMember(agentId);
  if (!manifest) return undefined;
  const member = listFirstClassMembers(manifest).find((entry) => entry.id === agentId);
  if (!member) return undefined;
  if (isSpawnedRun(sessionKey)) {
    return `## Squad context\nThis run was started with sessions_spawn under the agent id \`${member.id}\`, a member of squad \`${manifest.id}\`. In this run you are not that member and you hold no Workboard card: do the one task you were given and reply with what you made, giving the full path of each file.`;
  }
  const active = memberSessionSquad(manifest, agentId, sessionKey, deps, nativeBoard);
  if (!active) return undefined;
  if (active.id !== manifest.id) {
    const ref = listSharedMembers(active).find((entry) => entry.id === agentId);
    return ref && serviceCardContext(manifest, active, ref, deps.readHostConfig());
  }

  const hostConfig = deps.readHostConfig();
  const facts = hostSandboxFacts(hostConfig, agentId);
  const sandboxed = turnSandboxed ?? facts.sandboxed;
  const describeNetwork = sandboxed && facts.backend === "openshell" && openshellPlugin(hostConfig).enabled;
  const hosts = describeNetwork ? reachableHosts(manifest, member) : [];
  const networkSummary = describeNetwork ? `\n${networkLine(hosts, 0)}` : "";

  const displayName = member.identity?.name?.replace(/[\s\x00-\x1f\x7f-\x9f]+/g, " ").trim();
  const whoAmI = displayName && displayName !== member.id ? `${displayName} (\`${member.id}\`)` : `\`${member.id}\``;
  const identity = `## Squad context\nYou are ${whoAmI}, ${member.tier === "coordinator" ? "the coordinator" : "a specialist"}`;
  const membership = ` of squad \`${manifest.id}\`${member.domain ? `, owner of the ${member.domain} domain` : ""}.`;
  const role = member.role?.replace(/[\s\x00-\x1f\x7f-\x9f]+/g, " ").trim();
  const roleLabel = role ? ` (${JSON.stringify(role)})` : "";
  let text = identity + membership;
  if (text.length + roleLabel.length + networkSummary.length <= SQUAD_CONTEXT_MAX_CHARS) {
    text = identity + roleLabel + membership;
  }
  const appendStandingLine = (line: string): void => {
    if (text.length + line.length + networkSummary.length <= SQUAD_CONTEXT_MAX_CHARS) text += line;
  };
  appendStandingLine(`\nUse the \`${MEMBER_SKILL_NAME}\` skill for squad coordination, handoffs, workflows, and shared memory.`);
  if (member.tier === "specialist") appendStandingLine(`\nCoordinator: ${manifest.coordinator.id}`);
  if (member.persona) appendStandingLine("\nRead `PERSONA.md` in your workspace for your operating persona.");
  if (member.tools?.allow?.length) {
    appendStandingLine('\nTools: restricted to manifest `tools.allow`; delegate lane-only tools via `sessions_spawn(label="eph:<id>")`.');
  }
  const portable = sandboxed && facts.backend === "openshell";
  const folder = sandboxed ? (manifest.sandbox.enabled && hasSharedBind(hostConfig, agentId, manifest) ? manifest.sharedMount : undefined) : manifest.sharedDir;
  if (portable || folder) {
    const handoffLine = usesInternalHandoff(manifest, hostConfig) ? INTERNAL_BOARD_HANDOFF_INSTRUCTION : HANDOFF_INSTRUCTION;
    const folderLine = portable ? "\n" + handoffLine : `\nShared folder: ${JSON.stringify(folder)}`;
    appendStandingLine(folderLine);
    if (!portable) {
      const workflowsRoot = workflowRootForContext(manifest, {
        sandboxed,
        hasSharedBind: manifest.sandbox.enabled && hasSharedBind(hostConfig, agentId, manifest),
      });
      appendStandingLine(`\nWorkflows folder: ${JSON.stringify(workflowsRoot)} (<id>/{briefs,inputs,runs}/)`);
    }
  }
  const projects = listProjects(manifest);
  if (projects.length) {
    const projectsLine = compactIdLine(
      "Projects",
      projects.map((project) => `${project.id} (${project.path})`),
      SQUAD_CONTEXT_MAX_CHARS - text.length - networkSummary.length,
    );
    if (projectsLine) text += projectsLine;
  }

  let out = text + networkSummary;
  for (let shown = Math.min(hosts.length, MAX_HOSTS_SHOWN); shown > 0; shown -= 1) {
    const withHosts = `${text}\n${networkLine(hosts, shown)}`;
    if (withHosts.length <= SQUAD_CONTEXT_MAX_CHARS) {
      out = withHosts;
      break;
    }
  }

  if (describeNetwork && out.length + BLOCKED_HOST_HINT.length + 1 <= SQUAD_CONTEXT_MAX_CHARS) out += "\n" + BLOCKED_HOST_HINT;

  const swarmDir = `${(folder ?? manifest.sharedDir).replace(/\/+$/, "")}/swarms/`;
  if (member.tier === "coordinator") {
    const routing = coordinatorRouting(manifest, agentId, SQUAD_COORDINATOR_CONTEXT_MAX_CHARS - out.length - 1, swarmDir);
    return routing ? out + "\n" + routing : out;
  }

  if (member.runtime?.type === "acp") {
    const acpLine = formatAcpSwarmLine(
      {
        type: "acp",
        ...(member.runtime.acp?.agent ? { agent: member.runtime.acp.agent } : {}),
        ...(member.runtime.acp?.backend ? { backend: member.runtime.acp.backend } : {}),
        ...(member.runtime.acp?.swarm ? { swarm: true } : {}),
      },
      swarmDir,
    );
    if (acpLine && out.length + acpLine.length + 1 <= SQUAD_CONTEXT_MAX_CHARS) out += `\n${acpLine}`;
  }

  if (member.delegates?.length) {
    out += compactIdLine("Specialist delegates", member.delegates, SQUAD_CONTEXT_MAX_CHARS - out.length) ?? "";
  }
  const wfLine = compactIdLine(
    "Workflows",
    (manifest.workflows ?? []).map((wf) => wf.id),
    SQUAD_CONTEXT_MAX_CHARS - out.length,
  );
  if (wfLine) out += wfLine;

  const callableLanes = profilesForCaller(manifest, member.id);
  if (isDirectorRole(member.role) && callableLanes.length > 0) {
    const routing = directorRouting(callableLanes, SQUAD_DIRECTOR_CONTEXT_MAX_CHARS - out.length - 1);
    return routing ? out + "\n" + routing : out;
  }

  const ephLine = compactIdLine(
    'Lanes (start one with sessions_spawn, label "eph:<id>")',
    callableLanes.map((eph) => eph.id),
    SQUAD_CONTEXT_MAX_CHARS - out.length,
  );
  if (ephLine) out += ephLine;

  return out;
}

export function registerSquadContextHook(api: OpenClawPluginApi, deps: SquadContextDeps): void {
  api.on("before_prompt_build", (_event, ctx) => {
    const agentId = ctx?.agentId;
    if (!agentId) return undefined;
    const render = (nativeBoard?: string | null) => {
      const text = squadContextFor(deps, agentId, ctx.sandboxed, ctx.sessionKey, nativeBoard) ?? deps.guide?.(ctx);
      const notice = deps.notice?.(ctx);
      if (!text && !notice) return undefined;
      return { ...(text ? { appendSystemContext: text } : {}), ...(notice ? { prependContext: notice } : {}) };
    };
    const lookup = lookupNativeWorkboardBoard(ctx.sessionKey, deps.workboardSessionBoard);
    return lookup ? lookup.catch(() => undefined).then(render) : render();
  });
}
