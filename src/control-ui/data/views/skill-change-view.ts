// What the host's Skill Workshop recorded for one skill of a squad member: its changes newest
// first, and the lines one of them changed in SKILL.md.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { listFirstClassMembers, type SquadManifest } from "../../../manifest/squad-manifest.js";
import { unifiedDiff } from "../../../manifest/text-diff.js";
import type { GatewayRpcCaller } from "../../../runners/gateway-rpc.js";
import { fail, type Failure } from "../../../values.js";

/** The most the host's change feed returns in one read. */
const FEED_LIMIT = 500;

export type SkillChangeEntry = { id: string; action: string; actor: string; summary: string; at: number; versionId?: string; undo?: "archive" | "restore" };

export type SkillChangeView =
  | { ok: true; member: string; skill: string; changes: SkillChangeEntry[] }
  | { ok: true; member: string; skill: string; change: string; diff: string[]; note?: string }
  | Failure;

type FeedChange = { id?: unknown; skillName?: unknown; action?: unknown; actor?: unknown; summary?: unknown; versionId?: unknown; createdAtMs?: unknown };

export function skillUndoMode(change: SkillChangeEntry): "archive" | "restore" | undefined {
  if (change.action === "create" || (change.action === "restore" && !change.versionId)) return "archive";
  if (change.versionId && ["patch", "write_file", "remove_file", "archive", "restore"].includes(change.action)) return "restore";
  return undefined;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** The member's changes to `skill` in the host's change feed, newest first. */
export async function readSkillChanges(callGateway: GatewayRpcCaller, member: string, skill: string): Promise<SkillChangeEntry[]> {
  const reply = await callGateway<{ changes?: FeedChange[] }>("skills.workshop.changes", { agentId: member, limit: FEED_LIMIT });
  if (!Array.isArray(reply?.changes)) throw new Error("Skill Workshop returned no change list");
  return reply.changes
    .flatMap((change): SkillChangeEntry[] =>
      change?.skillName === skill && typeof change.id === "string" && typeof change.createdAtMs === "number" && Number.isFinite(change.createdAtMs)
        ? [{
            id: change.id,
            action: text(change.action),
            actor: text(change.actor),
            summary: text(change.summary),
            at: change.createdAtMs,
            ...(typeof change.versionId === "string" ? { versionId: change.versionId } : {}),
          }]
        : [],
    )
    .sort((a, b) => b.at - a.at);
}

/** SKILL.md of the live skill, or of a saved version; undefined when the host does not have it. */
async function readSkillText(callGateway: GatewayRpcCaller, member: string, skill: string, versionId?: string): Promise<string | undefined> {
  try {
    const reply = await callGateway<{ content?: unknown }>("skills.workshop.read", { agentId: member, name: skill, ...(versionId ? { versionId } : {}) });
    return typeof reply?.content === "string" ? reply.content : undefined;
  } catch {
    // A version the host no longer keeps reads as absent.
    return undefined;
  }
}

/**
 * The skill's changes; with `changeId`, what that change did to SKILL.md. The host saves a copy
 * before every change, so a change runs from its own saved copy to the copy saved before the next
 * one, or to the live skill when it is the newest.
 */
export async function skillChangeView(
  callGateway: GatewayRpcCaller,
  manifest: SquadManifest,
  member: string,
  skill: string,
  changeId: string | null,
): Promise<SkillChangeView> {
  if (!member || !skill) return fail("a member and a skill are needed");
  if (!listFirstClassMembers(manifest).some((entry) => entry.id === member)) {
    return fail(`${member} is not a member of squad ${manifest.id}`);
  }
  let changes: SkillChangeEntry[];
  try {
    changes = await readSkillChanges(callGateway, member, skill);
  } catch (error) {
    return fail(`The host could not list the changes to ${skill}: ${formatErrorMessage(error)}`);
  }
  if (changeId === null) return { ok: true, member, skill, changes: changes.map((change) => ({ ...change, undo: skillUndoMode(change) })) };

  const at = changes.findIndex((change) => change.id === changeId);
  const change = changes[at];
  if (!change) return fail(`The host no longer lists that change to ${skill}.`);
  const answer = (diff: string[], note?: string): SkillChangeView => ({ ok: true, member, skill, change: change.id, diff, ...(note ? { note } : {}) });
  if (change.action === "archive") {
    return answer([], "This change archived the skill. The host keeps its text, and restoring the skill brings it back.");
  }
  const before = change.action === "create" ? "" : change.versionId ? await readSkillText(callGateway, member, skill, change.versionId) : undefined;
  if (before === undefined) return answer([], "The host keeps no copy of this skill from before this change, so its lines cannot be shown.");
  const newer = changes[at - 1];
  const after = !newer ? await readSkillText(callGateway, member, skill) : newer.versionId ? await readSkillText(callGateway, member, skill, newer.versionId) : undefined;
  if (after === undefined) return answer([], "The host keeps no copy of this skill from after this change, so its lines cannot be shown.");
  if (before !== after && (before.length + after.length > 128_000 || before.split("\n").length * after.split("\n").length > 4_000_000)) {
    return answer([], "This change is too large to compare here. Open the saved versions in Skill Workshop.");
  }
  const diff = before === after ? [] : unifiedDiff(before, after, { from: "before this change", to: "after this change" });
  return answer(diff, diff.length ? undefined : "SKILL.md reads the same before and after this change. A change to a support file shows in its summary only.");
}
