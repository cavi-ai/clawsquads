// A created member gets its AGENTS.md and IDENTITY.md from the host on its first run, after `up`.
// This hook keeps both `skills/clawsquads-member/SKILL.md` and the squad section in AGENTS.md /
// IDENTITY.md up to date whenever the manifest or roster changes.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import type { OpenClawPluginApi } from "../../../api.js";
import { listHostAgentsFromConfig } from "../../host/host-roster.js";
import { listFirstClassMembers, type SquadManifest } from "../../manifest/squad-manifest.js";
import { renderMemberNote } from "./member-note.js";
import { renderMemberSkill } from "./member-skill.js";
import { syncMemberWorkspaceDocs } from "./member-sync.js";

export type MemberNoteHookDeps = {
  squadForMember: (agentId: string) => SquadManifest | undefined;
  readHostConfig: () => unknown;
};

/** Writes a member's SKILL.md and squad note section when missing or stale; settled members skip disk writes. */
export function createMemberNoteKeeper(deps: MemberNoteHookDeps): (agentId: string | undefined) => Promise<void> {
  const settled = new Map<string, string>();
  return async (agentId) => {
    if (!agentId) return;
    const manifest = deps.squadForMember(agentId);
    const member = manifest ? listFirstClassMembers(manifest).find((entry) => entry.id === agentId) : undefined;
    if (!manifest || !member) {
      settled.delete(agentId);
      return;
    }
    const workspace = listHostAgentsFromConfig(deps.readHostConfig())?.find((agent) => agent.id === agentId)?.workspace;
    if (!workspace) return;
    const wanted = JSON.stringify([manifest.id, workspace, renderMemberSkill(manifest, member), renderMemberNote(manifest, member)]);
    if (settled.get(agentId) === wanted) return;
    const outcome = await syncMemberWorkspaceDocs(workspace, manifest, member);
    if (outcome.skillState !== "refused" && outcome.notesSettled) settled.set(agentId, wanted);
  };
}

export function registerMemberNoteHook(api: OpenClawPluginApi, deps: MemberNoteHookDeps): void {
  const keep = createMemberNoteKeeper(deps);
  const runSync = (agentId: string | undefined) => {
    keep(agentId).catch((error) => {
      api.logger.warn(`clawsquads: the squad docs of ${agentId} were not synced: ${formatErrorMessage(error)}`);
    });
  };
  api.on("before_prompt_build", (_event, ctx) => {
    runSync(ctx?.agentId);
    return undefined;
  });
  api.on("agent_end", (_event, ctx) => {
    runSync(ctx?.agentId);
  });
}
