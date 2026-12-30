import { listFirstClassMembers, listSharedMembers, type SquadFirstClassMember, type SquadManifest } from "../manifest/squad-manifest.js";
import { listEphemeralBackings } from "../profiles/ephemeral/ephemeral-backing.js";
import { isAuthorizedSharedRef } from "../squad/squad-registry.js";
import type { AgentRunPort, AgentUsageByMember, LedgerStatus } from "./ledger-types.js";

type MemberBudgetPeriod = "day" | "week";
type SquadBudgetPeriod = MemberBudgetPeriod | "month";

const PERIOD_MS: Record<SquadBudgetPeriod, number> = { day: 86_400_000, week: 7 * 86_400_000, month: 30 * 86_400_000 };
const PERIOD_WORDS: Record<SquadBudgetPeriod, string> = { day: "24 hours", week: "7 days", month: "30 days" };

export type MemberBudgetState = { member: string; tokens: number; period: MemberBudgetPeriod; used: number; paused: boolean };

/** `warning`: the use has reached the squad's warning mark and not yet the budget. */
export type SquadBudgetState = { tokens: number; period: SquadBudgetPeriod; used: number; warnAt?: number; warning: boolean; paused: boolean };

/** A member's own budget counts its runs for every squad it serves; the squad's budget and the
 * live view's usage count runs for this squad only. The live view always includes 30 days.
 * Assignments need only the targets and squad budgets. */
export function readBudgetUsage(
  manifest: SquadManifest, ledger: AgentRunPort, now: number, request: { live: true } | { member?: string } | { members: ReadonlySet<string> },
): { usage: AgentUsageByMember; members: MemberBudgetState[]; squad?: SquadBudgetState } {
  const roster = listFirstClassMembers(manifest);
  const live = "live" in request;
  const budgeted = roster.filter((member) => member.budget &&
    (live || ("members" in request ? request.members.has(member.id) : member.id === request.member)));
  const members = memberBudgetStates(budgeted, ledger, now);
  const windows: number[] = [];
  if (manifest.budget) windows.push(now - PERIOD_MS[manifest.budget.period]);
  if (live) windows.push(now - PERIOD_MS.month);
  if (!windows.length) return { usage: {}, members };
  const since = Math.min(...windows);
  const owned = roster.map((member) => member.id);
  const backings = listEphemeralBackings(manifest).map((backing) => backing.agentId);
  const ids = [...new Set([...owned, ...backings, ...listSharedMembers(manifest).map((ref) => ref.id)])];
  const usage = ledger.usageByMember(since, { members: ids, tokenWindows: windows, squadId: manifest.id });
  if (!manifest.budget) return { usage, members };
  const { tokens, period, warnAt } = manifest.budget;
  const used = ids.reduce((sum, id) => sum + tokensFrom(usage, id, since, now - PERIOD_MS[period]), 0);
  const paused = used >= tokens;
  const warning = !paused && warnAt !== undefined && used * 100 >= tokens * warnAt;
  return { usage, members, squad: { tokens, period, used, ...(warnAt !== undefined ? { warnAt } : {}), warning, paused } };
}

function memberBudgetStates(budgeted: readonly SquadFirstClassMember[], ledger: AgentRunPort, now: number): MemberBudgetState[] {
  if (!budgeted.length) return [];
  const windows = budgeted.map((member) => now - PERIOD_MS[member.budget!.period]);
  const since = Math.min(...windows);
  const usage = ledger.usageByMember(since, { members: budgeted.map((member) => member.id), tokenWindows: windows });
  return budgeted.map((member) => {
    const { tokens, period } = member.budget!;
    const used = tokensFrom(usage, member.id, since, now - PERIOD_MS[period]);
    return { member: member.id, tokens, period, used, paused: used >= tokens };
  });
}

/** Tokens `id` used from `start` on; `since` is where the query began, so its total covers that start. */
function tokensFrom(usage: AgentUsageByMember, id: string, since: number, start: number): number {
  return (start === since ? usage[id]?.tokens : usage[id]?.tokensBySince?.[start]) ?? 0;
}

/** Why a member at or over its budget gets no new card. */
export function budgetPauseMessage(state: MemberBudgetState): string {
  return `${state.member} is over budget: ${state.used} of ${state.tokens} tokens used in the last ${PERIOD_WORDS[state.period]}. It gets no new card until its use falls under the budget or the budget is raised in the ClawSquads tab.`;
}

/** Why no member of a squad at or over its budget gets a new card. */
export function squadBudgetPauseMessage(squadId: string, state: SquadBudgetState): string {
  return `Squad ${squadId} is over its budget: ${state.used} of ${state.tokens} tokens used in the last ${PERIOD_WORDS[state.period]}. Agent assignments are paused until usage falls below the budget or the budget is raised in ClawSquads.`;
}

/** Check at approval time and again before creating a card, including direct tool calls. A shared
 * member's own budget is set in its home squad, which `homeOf` finds, and binds every squad it serves. */
export function squadBudgetRefusal(
  manifest: SquadManifest, ledger: (AgentRunPort & LedgerStatus) | undefined, now: number, target: string | ReadonlySet<string>,
  homeOf: (memberId: string) => SquadManifest | null | undefined,
): string | undefined {
  const targets = typeof target === "string" ? new Set([target]) : target;
  const homeBudgeted = listSharedMembers(manifest).flatMap((ref) => {
    const home = targets.has(ref.id) ? homeOf(ref.id) : undefined;
    if (!home || !isAuthorizedSharedRef(home, manifest, ref.id)) return [];
    const entry = listFirstClassMembers(home).find((member) => member.id === ref.id && member.budget);
    return entry ? [entry] : [];
  });
  if (!targets.size || (!manifest.budget && !homeBudgeted.length && !listFirstClassMembers(manifest).some(entry => entry.budget && targets.has(entry.id)))) return undefined;
  if (!ledger || ledger.unavailable) return `The token usage ledger for squad ${manifest.id} is unavailable.`;
  const spentAtHome = memberBudgetStates(homeBudgeted, ledger, now).find((entry) => entry.paused);
  if (spentAtHome) return budgetPauseMessage(spentAtHome);
  const { members, squad: state } = readBudgetUsage(manifest, ledger, now, { members: targets });
  const spent = members.find((entry) => entry.paused);
  if (spent) return budgetPauseMessage(spent);
  return state?.paused ? squadBudgetPauseMessage(manifest.id, state) : undefined;
}
