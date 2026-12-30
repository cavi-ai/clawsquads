// Model-visible squad context. An agent that cannot see its squad has no way to route work, so the
// roster is a tool result rather than something implicit in the workspace.
//
// First-class members and ephemeral profiles are reported as separate lists: one names agents that
// exist right now, the other names configs that can be spawned. Collapsing them would tell the
// model an ephemeral is a teammate it can message.
import { handoffGuidance } from "../workflow/artifacts.js";
import { workflowRootForContext } from "../workflow/workflow-dirs.js";
import {
  listFirstClassMembers,
  listProjects,
  listSharedMembers,
  type SquadManifest,
  type SquadProject,
} from "../manifest/squad-manifest.js";
import {
  formatEphemeralProfiles,
  profilesForCaller,
  resolveEphemeralProfile,
  type ResolvedEphemeralProfile,
} from "../profiles/ephemeral/ephemeral-profile.js";

export type SquadRosterEntry = {
  id: string;
  tier: "coordinator" | "specialist";
  role?: string;
  domain?: string;
  delegates?: string[];
  shared?: true;
  homeSquad?: string;
  isSelf: boolean;
};

export type SquadRoster = {
  squadId: string;
  squadName?: string;
  sharedMount?: string;
  workflowsDir: string;
  handoff: string;
  self?: string;
  members: SquadRosterEntry[];
  ephemerals: ResolvedEphemeralProfile[];
  projects: SquadProject[];
};

/**
 * Builds the roster for one caller. `selfId` is echoed back as `isSelf` so the model can tell which
 * entry is itself without string-matching agent ids in prose.
 */
export function buildSquadRoster(manifest: SquadManifest, selfId?: string): SquadRoster {
  const normalizedSelf = selfId?.trim() || undefined;
  const members = listFirstClassMembers(manifest);
  const shared = listSharedMembers(manifest);
  const knowsSelf = members.some((member) => member.id === normalizedSelf) || shared.some((ref) => ref.id === normalizedSelf);
  const dockerSandboxed = manifest.sandbox.enabled && manifest.sandbox.backend === "docker";
  return {
    squadId: manifest.id,
    ...(manifest.name ? { squadName: manifest.name } : {}),
    ...(dockerSandboxed ? { sharedMount: manifest.sharedMount } : {}),
    workflowsDir: workflowRootForContext(manifest, { sandboxed: dockerSandboxed, hasSharedBind: true }),
    handoff: handoffGuidance(manifest),
    ...(knowsSelf && normalizedSelf ? { self: normalizedSelf } : {}),
    members: [
      ...members.map((member) => ({
        id: member.id,
        tier: member.tier,
        ...(member.role ? { role: member.role } : {}),
        ...(member.domain ? { domain: member.domain } : {}),
        ...(member.delegates ? { delegates: member.delegates } : {}),
        isSelf: member.id === normalizedSelf,
      })),
      ...shared.map((ref) => ({
        id: ref.id,
        tier: "specialist" as const,
        ...(ref.role ? { role: ref.role } : {}),
        ...(ref.domain ? { domain: ref.domain } : {}),
        shared: true as const,
        homeSquad: ref.homeSquad,
        isSelf: ref.id === normalizedSelf,
      })),
    ],
    ephemerals: profilesForCaller(manifest, normalizedSelf).map((profile) => resolveEphemeralProfile(manifest, profile)),
    projects: listProjects(manifest),
  };
}

/** Compact text for the tool result body; details carry the structured roster. */
export function formatSquadRoster(roster: SquadRoster): string {
  const sharedCount = roster.members.filter((m) => m.shared).length;
  const ownedCount = roster.members.length - sharedCount;
  const header = sharedCount
    ? `Squad ${roster.squadName ?? roster.squadId} — ${ownedCount} standing member(s), ${sharedCount} shared service(s).`
    : `Squad ${roster.squadName ?? roster.squadId} — ${roster.members.length} standing member(s).`;
  const lines = [header, roster.handoff, `Workflows folder: ${roster.workflowsDir} (<workflow-id>/{briefs,inputs,runs}/)`, ""];
  for (const member of roster.members) {
    const marker = member.isSelf ? " (you)" : "";
    const sharedBadge = member.shared && member.homeSquad ? ` [Shared · from ${member.homeSquad}]` : "";
    const domain = member.domain ? ` [domain: ${member.domain}]` : "";
    lines.push(
      `- ${member.id}${marker} — ${member.tier}${member.role ? `, ${member.role}` : ""}${sharedBadge}${domain}` +
        (member.delegates ? ` · may spawn ${member.delegates.join(", ")}` : ""),
    );
  }
  if (roster.projects.length) {
    lines.push("", "Projects:");
    for (const project of roster.projects) {
      lines.push(`- ${project.id}${project.name ? ` (${project.name})` : ""}: ${project.path}`);
    }
    lines.push("Project skills live in <project>/.agents/skills.");
  }
  lines.push("", formatEphemeralProfiles(roster.ephemerals));
  return lines.join("\n");
}
