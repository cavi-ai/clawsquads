// Keeps every standing member's `skills/clawsquads-member/SKILL.md` and `AGENTS.md`/`IDENTITY.md`
// squad section synchronized with the manifest — on gateway start, manifest saves, and member runs.
import fs from "node:fs/promises";
import { listHostAgentsFromConfig } from "../../host/host-roster.js";
import { listFirstClassMembers, type SquadFirstClassMember, type SquadManifest } from "../../manifest/squad-manifest.js";
import { resolveMemberWorkspace } from "../../squad/lifecycle/squad-plan.js";
import { writeMemberNotes } from "./member-note.js";
import { renderMemberSkill, writeMemberSkill } from "./member-skill.js";

export type MemberSyncOutcome = {
  id: string;
  skillState: "created" | "updated" | "unchanged" | "refused";
  notesChanged: boolean;
  notesSettled: boolean;
};

/** Writes both SKILL.md and AGENTS.md/IDENTITY.md squad sections for one member workspace. */
export async function syncMemberWorkspaceDocs(
  workspace: string,
  manifest: SquadManifest,
  member: SquadFirstClassMember,
): Promise<MemberSyncOutcome> {
  const skillOutcome = await writeMemberSkill(workspace, renderMemberSkill(manifest, member));
  const noteOutcomes = await writeMemberNotes(workspace, manifest, member);
  return {
    id: member.id,
    skillState: skillOutcome.state,
    notesChanged: noteOutcomes.some((outcome) => outcome.state === "written"),
    notesSettled: noteOutcomes.every((outcome) => outcome.state === "written" || outcome.state === "unchanged"),
  };
}

/**
 * Best-effort sync of every standing member's workspace docs in `manifest`. Never throws: a
 * missing or inaccessible host workspace is skipped quietly.
 */
export async function syncSquadMemberDocs(
  manifest: SquadManifest,
  readHostConfig: () => unknown,
): Promise<MemberSyncOutcome[]> {
  let hostAgents: ReturnType<typeof listHostAgentsFromConfig> = null;
  try {
    hostAgents = listHostAgentsFromConfig(readHostConfig());
  } catch {
    hostAgents = null;
  }
  const outcomes: MemberSyncOutcome[] = [];
  for (const member of listFirstClassMembers(manifest)) {
    const rosterWorkspace = hostAgents?.find((agent) => agent.id === member.id)?.workspace;
    const workspace =
      member.source === "agent" ? rosterWorkspace || resolveMemberWorkspace(manifest, member.id) : rosterWorkspace;
    if (!workspace) continue;
    const resolved = await fs.realpath(workspace).catch(() => undefined);
    const target = resolved ?? workspace;
    const isDir = await fs.stat(target).then((s) => s.isDirectory(), () => false);
    if (!isDir) continue;
    try {
      outcomes.push(await syncMemberWorkspaceDocs(target, manifest, member));
    } catch {
      // Best-effort sync never blocks startup or manifest saves.
    }
  }
  return outcomes;
}
