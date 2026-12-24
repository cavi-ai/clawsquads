// A created member gets its AGENTS.md and IDENTITY.md from the host on its first run, after `up`.
// This hook writes the squad section once those files exist, and again when the roster changes.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import type { OpenClawPluginApi } from "../../../api.js";
import { listHostAgentsFromConfig } from "../../host/host-roster.js";
import { listFirstClassMembers, type SquadManifest } from "../../manifest/squad-manifest.js";
import { renderMemberNote, writeMemberNotes } from "./member-note.js";

export type MemberNoteHookDeps = {
  squadForMember: (agentId: string) => SquadManifest | undefined;
  readHostConfig: () => unknown;
};

/** Writes a member's squad section when it is missing or out of date; a member already up to date costs no file read. */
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
    const wanted = JSON.stringify([manifest.id, workspace, renderMemberNote(manifest, member)]);
    if (settled.get(agentId) === wanted) return;
    const outcomes = await writeMemberNotes(workspace, manifest, member);
    if (outcomes.every((outcome) => outcome.state === "written" || outcome.state === "unchanged")) settled.set(agentId, wanted);
  };
}

export function registerMemberNoteHook(api: OpenClawPluginApi, deps: MemberNoteHookDeps): void {
  const keep = createMemberNoteKeeper(deps);
  api.on("agent_end", (_event, ctx) => {
    keep(ctx?.agentId).catch((error) => {
      api.logger.warn(`clawsquads: the squad section of ${ctx?.agentId} was not written: ${formatErrorMessage(error)}`);
    });
  });
}
