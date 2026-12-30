// Squad status: does what the manifest declares actually exist on disk, and is each member wired
// the way the plan says — workspace on disk, plus (when a lister is given) whether the host's own
// agent roster still knows the member. A workspace whose agent entry the host's config writer
// later dropped is reported as "orphaned" rather than silently read as installed, since a member
// `status` calls present is one dispatch can never actually reach.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import fs from "node:fs/promises";
import path from "node:path";
import type { ClawCommandRunner } from "../../runners/claws-add-runner.js";
import { listHostAgents, type HostAgent } from "../../host/host-roster.js";
import { listFirstClassMembers, type SquadManifest } from "../../manifest/squad-manifest.js";
import { resolveMemberWorkspace } from "../../host/member/member-folder.js";
import { resolveTemplateSource } from "../../templates/template-package.js";

export type SquadPathState = "present" | "missing" | "not-a-directory";

/** Whether the host's agent roster still has this member: unknown when no lister was given, or it threw. */
export type SquadAgentState = "registered" | "missing" | "unknown";

export type SquadMemberStatus = {
  id: string;
  tier: "coordinator" | "specialist";
  source: "agent" | "template" | "host";
  /** A template member's source as `templates add` takes it: an absolute directory or a ClawHub reference. */
  templateSource?: string;
  /**
   * The member's workspace. Present only after the member is installed, so a missing workspace is
   * the recorded fact that the install step has not run yet. A registered member's workspace is
   * the roster's own; an unregistered template member has none yet ("" — the host picks it on Add).
   */
  workspace: string;
  workspaceState: SquadPathState;
  agentState: SquadAgentState;
  role?: string;
};

export type SquadStatus = {
  squadId: string;
  sharedDir: string;
  sharedState: SquadPathState;
  sharedMount: string;
  members: SquadMemberStatus[];
  /** Declared ephemeral profile ids. Listed so status shows the whole squad, not just what has files. */
  ephemerals: string[];
  /** True once every member has a workspace and a roster entry. */
  installed: boolean;
  /** Members with a workspace on disk but no agent in the host roster: `up` re-adopts these. */
  orphaned: string[];
  /** Set only when a lister was given and it threw; every member's agentState is then "unknown". */
  rosterError?: string;
};

/**
 * Whether a member this plugin creates is in place: its workspace exists and the roster does not
 * report it missing. A host member is never this plugin's to provision.
 */
export function isMemberProvisioned(member: SquadMemberStatus): boolean {
  if (member.source === "host") {
    return false;
  }
  return member.workspaceState === "present" && member.agentState !== "missing";
}

async function inspectPath(target: string): Promise<SquadPathState> {
  try {
    const stat = await fs.lstat(target);
    return stat.isDirectory() ? "present" : "not-a-directory";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
    throw error;
  }
}

export type ReadSquadStatusDeps = {
  /**
   * The host's agent roster. Omitted → every member's agentState is "unknown". Full agents, not
   * just ids, because a host-source member's workspace comes from here too — this plugin never
   * provisions one.
   */
  listHostAgentIds?: () => Promise<HostAgent[]>;
  /** The manifest's directory, which a template member's relative package path resolves against. */
  manifestDir?: string;
};

export async function readSquadStatus(
  manifest: SquadManifest,
  deps: ReadSquadStatusDeps = {},
): Promise<SquadStatus> {
  const sharedDir = path.resolve(manifest.sharedDir);
  const sharedState = await inspectPath(sharedDir);
  // Ephemerals are intentionally absent: they own no filesystem, so there is nothing to report.

  let hostAgents: HostAgent[] | undefined;
  let rosterError: string | undefined;
  if (deps.listHostAgentIds) {
    try {
      hostAgents = await deps.listHostAgentIds();
    } catch (error) {
      rosterError = formatErrorMessage(error);
    }
  }
  const hostAgentsById = hostAgents ? new Map(hostAgents.map((agent) => [agent.id, agent])) : undefined;

  const members: SquadMemberStatus[] = [];
  for (const member of listFirstClassMembers(manifest)) {
    const agentState: SquadAgentState = !hostAgentsById
      ? "unknown"
      : hostAgentsById.has(member.id)
        ? "registered"
        : "missing";
    if (member.source === "host") {
      // Never this plugin's to provision: the workspace (if known at all) comes from the roster, not
      // from a path this plugin derives.
      const workspace = hostAgentsById?.get(member.id)?.workspace ?? "";
      members.push({
        id: member.id,
        tier: member.tier,
        source: "host",
        workspace,
        workspaceState: workspace ? await inspectPath(workspace) : "missing",
        agentState,
        ...(member.role ? { role: member.role } : {}),
      });
      continue;
    }
    if (member.source === "template") {
      // The host picks a template member's workspace on Add, so only the roster knows it.
      const workspace = hostAgentsById?.get(member.id)?.workspace ?? "";
      members.push({
        id: member.id,
        tier: member.tier,
        source: "template",
        templateSource: resolveTemplateSource(member.template ?? "", deps.manifestDir),
        workspace,
        workspaceState: workspace ? await inspectPath(workspace) : "missing",
        agentState,
        ...(member.role ? { role: member.role } : {}),
      });
      continue;
    }
    // `up` creates an agent member with `agents add`. A registered agent's workspace is the
    // roster's; until then it is the path `up` will create it at.
    const workspace = hostAgentsById?.get(member.id)?.workspace || resolveMemberWorkspace(manifest, member.id);
    members.push({
      id: member.id,
      tier: member.tier,
      source: "agent",
      workspace,
      workspaceState: await inspectPath(workspace),
      agentState,
      ...(member.role ? { role: member.role } : {}),
    });
  }
  const orphaned = members
    .filter(
      (member) =>
        member.source !== "host" && member.workspaceState === "present" && member.agentState === "missing",
    )
    .map((member) => member.id);
  return {
    squadId: manifest.id,
    sharedDir,
    sharedState,
    sharedMount: manifest.sharedMount,
    members,
    ephemerals: manifest.ephemerals.map((ephemeral) => ephemeral.id),
    installed: members.every(
      (member) => member.workspaceState === "present" && member.agentState !== "missing",
    ),
    orphaned,
    ...(rosterError ? { rosterError } : {}),
  };
}

/** How long a CLI command waits on the host's `agents list` before it gives up and reports the roster
 * as unavailable: the host call has no bound of its own and has been seen to hang for 90 s. */
export const HOST_ROSTER_TIMEOUT_MS = 15_000;

/** How long `up` and its plan wait on the roster: a busy host answers `agents list` late, and giving up fails an install it would have finished. */
export const UP_ROSTER_TIMEOUT_MS = 60_000;

/** Thrown by the lister when the host did not answer in time; `list` reads it to say `hostRoster: "timeout"`. */
export class HostRosterTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`the host did not answer \`agents list\` within ${timeoutMs}ms`);
    this.name = "HostRosterTimeoutError";
  }
}

/** `readSquadStatus`'s `listHostAgentIds`, backed by the real `agents list --json`, bounded by
 * `timeoutMs` (the runner itself cannot be cancelled, so the wait is what ends). */
export function createHostAgentLister(
  run: ClawCommandRunner,
  options: { timeoutMs?: number } = {},
): () => Promise<HostAgent[]> {
  const timeoutMs = options.timeoutMs ?? HOST_ROSTER_TIMEOUT_MS;
  return () =>
    new Promise<HostAgent[]>((resolve, reject) => {
      const timer = setTimeout(() => reject(new HostRosterTimeoutError(timeoutMs)), timeoutMs);
      timer.unref?.();
      listHostAgents(run).then(
        (agents) => {
          clearTimeout(timer);
          resolve(agents);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
}

/** Status lines for the CLI; every member is listed so a partial squad is visible. */
export function formatSquadStatus(status: SquadStatus): string[] {
  const lines = [
    `Squad: ${status.squadId}`,
    `Shared: ${status.sharedDir} (${status.sharedState})`,
    `Members installed: ${status.installed ? "yes" : "no"}`,
  ];
  if (status.rosterError) {
    lines.push(`Host roster: unavailable (${status.rosterError})`);
  } else if (status.members.some((member) => member.agentState !== "unknown")) {
    lines.push("Host roster: checked");
  }
  lines.push("Members:");
  for (const member of status.members) {
    lines.push(
      `  ${member.id} [${member.tier}, ${member.source}]: workspace ${member.workspaceState}, agent ${member.agentState}${
        member.role ? ` — ${member.role}` : ""
      }`,
    );
    if (member.source !== "host" && member.workspaceState === "missing") {
      lines.push("    not installed yet: openclaw clawsquads up");
    }
    if (status.orphaned.includes(member.id)) {
      lines.push(
        `    orphaned: workspace exists but the host has no agent "${member.id}" — clawsquads up adopts it`,
      );
    }
  }
  lines.push(
    status.ephemerals.length
      ? `Ephemeral profiles: ${status.ephemerals.join(", ")} (on demand)`
      : "Ephemeral profiles: none",
  );
  return lines;
}
