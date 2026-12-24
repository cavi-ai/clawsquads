// Model-visible squad context. An agent that cannot see its squad has no way to route work, so the
// roster is a tool result rather than something implicit in the workspace.
//
// First-class members and ephemeral profiles are reported as separate lists: one names agents that
// exist right now, the other names configs that can be spawned. Collapsing them would tell the
// model an ephemeral is a teammate it can message.
import { handoffGuidance } from "../workflow/artifacts.js";
import {
  listFirstClassMembers,
  type SquadManifest,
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
  isSelf: boolean;
};

export type SquadRoster = {
  squadId: string;
  squadName?: string;
  sharedMount?: string;
  handoff: string;
  self?: string;
  members: SquadRosterEntry[];
  ephemerals: ResolvedEphemeralProfile[];
};

/**
 * Builds the roster for one caller. `selfId` is echoed back as `isSelf` so the model can tell which
 * entry is itself without string-matching agent ids in prose.
 */
export function buildSquadRoster(manifest: SquadManifest, selfId?: string): SquadRoster {
  const normalizedSelf = selfId?.trim() || undefined;
  const members = listFirstClassMembers(manifest);
  const knowsSelf = members.some((member) => member.id === normalizedSelf);
  return {
    squadId: manifest.id,
    ...(manifest.name ? { squadName: manifest.name } : {}),
    ...(manifest.sandbox.enabled && manifest.sandbox.backend === "docker" ? { sharedMount: manifest.sharedMount } : {}),
    handoff: handoffGuidance(manifest),
    ...(knowsSelf && normalizedSelf ? { self: normalizedSelf } : {}),
    members: members.map((member) => ({
      id: member.id,
      tier: member.tier,
      ...(member.role ? { role: member.role } : {}),
      ...(member.domain ? { domain: member.domain } : {}),
      ...(member.delegates ? { delegates: member.delegates } : {}),
      isSelf: member.id === normalizedSelf,
    })),
    ephemerals: profilesForCaller(manifest, normalizedSelf).map((profile) => resolveEphemeralProfile(manifest, profile)),
  };
}

/** Compact text for the tool result body; details carry the structured roster. */
export function formatSquadRoster(roster: SquadRoster): string {
  const lines = [
    `Squad ${roster.squadName ?? roster.squadId} — ${roster.members.length} standing member(s).`,
    roster.handoff,
    "",
  ];
  for (const member of roster.members) {
    const marker = member.isSelf ? " (you)" : "";
    const domain = member.domain ? ` [domain: ${member.domain}]` : "";
    lines.push(
      `- ${member.id}${marker} — ${member.tier}${member.role ? `, ${member.role}` : ""}${domain}` +
        (member.delegates ? ` · may spawn ${member.delegates.join(", ")}` : ""),
    );
  }
  lines.push("", formatEphemeralProfiles(roster.ephemerals));
  return lines.join("\n");
}
