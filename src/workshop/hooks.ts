// Wires OpenClaw's `skill_changed` hook to the squad ledger (../ledger/store.js).
//
// Every committed skill change keeps each standing member's latest stamp in sync with the skill's
// installed revision: the host reports the new content hash on the event, so the cheapest correct
// move is to take the member's latest stamp and swap that one skill's `sha256` for it (or drop the
// entry, on removal) rather than re-hashing anything.
//
// A change made in a squad member's workspace is also recorded as a skill-change row, which the tab
// lists with an Undo. The event context carries the workspace directory, not the agent id, so the
// member is resolved from the workspace.
import type {
  OpenClawPluginApi,
  PluginHookSkillChangedEvent,
  PluginHookSkillContext,
} from "../../api.js";
import type { Ledger } from "../ledger/store.js";
import { listFirstClassMembers, type SquadFirstClassMember, type SquadManifest } from "../manifest/squad-manifest.js";

export type SkillWorkshopHooksDeps = {
  /** Every squad this install serves; a change is stamped onto each squad's members. */
  listManifests: () => SquadManifest[];
  store: Ledger;
  now: () => number;
  /** The host agent whose workspace is `workspaceDir`, if any. */
  agentForWorkspace: (workspaceDir: string) => string | undefined;
  onChanged?: (event: PluginHookSkillChangedEvent, ctx: PluginHookSkillContext) => void;
};

/**
 * Re-stamps every standing member whose latest stamp lists `skillName`, replacing that one skill's
 * `sha256` (or dropping the entry, on removal). Returns how many members were re-stamped. Never
 * throws: the ledger's own methods degrade to no-ops when the store is unavailable, and a member
 * whose latest stamp does not mention the skill is simply left alone.
 */
export function applySkillChanged(
  store: Ledger,
  members: readonly SquadFirstClassMember[],
  event: PluginHookSkillChangedEvent,
  at: number,
  allowCreate = false,
): { skillName: string; stamped: number } | undefined {
  const skillName = event.action === "removed" ? event.before?.name : event.after?.name;
  if (!skillName) {
    return undefined;
  }
  const newSha = event.action === "removed" ? undefined : event.after?.revision.contentSha256;
  if (event.action !== "removed" && newSha === undefined) {
    return undefined;
  }

  let stamped = 0;
  for (const member of members) {
    const latest = store.latestStamp(member.id);
    if (!latest) {
      continue;
    }
    const existing = latest.skills.some((skill) => skill.name === skillName);
    if (!existing && !(event.action === "created" && allowCreate)) {
      continue;
    }
    const skills =
      event.action === "removed"
        ? latest.skills.filter((skill) => skill.name !== skillName)
        : existing
          ? latest.skills.map((skill) => (skill.name === skillName ? { ...skill, sha256: newSha! } : skill))
          : [...latest.skills, { name: skillName, sha256: newSha! }];
    store.recordStamp({
      member: member.id,
      at,
      skills,
      ...(latest.squad ? { squad: latest.squad } : {}),
    });
    stamped += 1;
  }
  return { skillName, stamped };
}

/**
 * Records the change as a skill-change row for the member that owns the workspace. Never throws: a
 * ledger that cannot record the row is not grounds to break the host's hook pipeline.
 */
export function recordSkillChange(
  store: Ledger,
  event: PluginHookSkillChangedEvent,
  ctx: PluginHookSkillContext,
  agentForWorkspace: (workspaceDir: string) => string | undefined,
): void {
  try {
    const skillName = event.action === "removed" ? event.before?.name : event.after?.name;
    const agentId = ctx.agentId ?? (ctx.workspaceDir ? agentForWorkspace(ctx.workspaceDir) : undefined);
    if (!skillName || !agentId) {
      return;
    }
    store.recordSkillChange({
      id: `${event.occurredAt}:${agentId}:${skillName}:${event.action}`,
      agentId,
      skillName,
      action: event.action,
      source: event.source,
      occurredAt: event.occurredAt,
    });
  } catch {
    // Never throw from a hook.
  }
}

/** Binds the `skill_changed` hook. The ledger store is a plain dependency — opening it is the caller's job. */
export function registerSkillWorkshopHooks(api: OpenClawPluginApi, deps: SkillWorkshopHooksDeps): void {
  const { listManifests, store, now, agentForWorkspace, onChanged } = deps;

  api.on("skill_changed", (event, ctx) => {
    const workspaceSkill = (event.after ?? event.before)?.source === "openclaw-workspace";
    const owner = workspaceSkill ? ctx.agentId ?? (ctx.workspaceDir && agentForWorkspace(ctx.workspaceDir)) : undefined;
    const context = owner ? { ...ctx, agentId: owner } : ctx;
    onChanged?.(event, context);
    // Same-named files in other workspaces have independent contents.
    if (workspaceSkill && !owner) return;
    for (const manifest of listManifests()) {
      const members = listFirstClassMembers(manifest);
      const affected = owner ? members.filter((member) => member.id === owner) : members;
      if (!affected.length) continue;
      const result = applySkillChanged(store, affected, event, now(), Boolean(workspaceSkill && owner));
      if (result) {
        api.logger.info(
          `clawsquads workshop: skill_changed ${event.action} "${result.skillName}" restamped ${result.stamped} member(s) of ${manifest.id}`,
        );
      }
    }
    recordSkillChange(store, event, context, agentForWorkspace);
  });
}
