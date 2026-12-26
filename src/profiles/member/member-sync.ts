// Keeps every standing member's `skills/clawsquads-member/SKILL.md` and `AGENTS.md`/`IDENTITY.md`
// squad section synchronized with the manifest — on gateway start, manifest saves, and member runs.
import fs from "node:fs/promises";
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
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
  return (await writeMemberDocs(workspace, manifest, member)).outcome;
}

/** `refusals`: why a doc of this member was left unwritten. */
async function writeMemberDocs(
  workspace: string,
  manifest: SquadManifest,
  member: SquadFirstClassMember,
): Promise<{ outcome: MemberSyncOutcome; refusals: string[] }> {
  const skillOutcome = await writeMemberSkill(workspace, renderMemberSkill(manifest, member));
  const noteOutcomes = await writeMemberNotes(workspace, manifest, member);
  const refusals = [skillOutcome, ...noteOutcomes].flatMap((outcome) => outcome.state === "refused" ? [outcome.reason ?? "refused"] : []);
  return {
    outcome: {
      id: member.id,
      skillState: skillOutcome.state,
      notesChanged: noteOutcomes.some((outcome) => outcome.state === "written"),
      notesSettled: noteOutcomes.every((outcome) => outcome.state === "written" || outcome.state === "unchanged"),
    },
    refusals,
  };
}

/** `failures` names each doc left unwritten, as "member id: reason". */
export type MemberDocsSync = { outcomes: MemberSyncOutcome[]; failures: string[] };

/**
 * Syncs every standing member's workspace docs in `manifest`. Never throws: a missing or
 * inaccessible host workspace is skipped, and a refused or failed write is reported in `failures`.
 */
export async function syncSquadMemberDocs(
  manifest: SquadManifest,
  readHostConfig: () => unknown,
): Promise<MemberDocsSync> {
  let hostAgents: ReturnType<typeof listHostAgentsFromConfig> = null;
  try {
    hostAgents = listHostAgentsFromConfig(readHostConfig());
  } catch {
    hostAgents = null;
  }
  const outcomes: MemberSyncOutcome[] = [];
  const failures: string[] = [];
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
      const written = await writeMemberDocs(target, manifest, member);
      outcomes.push(written.outcome);
      failures.push(...written.refusals.map((reason) => `${member.id}: ${reason}`));
    } catch (error) {
      failures.push(`${member.id}: ${formatErrorMessage(error)}`);
    }
  }
  return { outcomes, failures };
}
