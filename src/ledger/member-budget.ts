import { listFirstClassMembers, listSharedMembers, type SquadManifest } from "../manifest/squad-manifest.js";
import type { AgentRunPort, AgentUsageByMember, LedgerStatus } from "./ledger-types.js";

type MemberBudgetPeriod = "day" | "week";
type SquadBudgetPeriod = MemberBudgetPeriod | "month";

const PERIOD_MS: Record<SquadBudgetPeriod, number> = { day: 86_400_000, week: 7 * 86_400_000, month: 30 * 86_400_000 };
const PERIOD_WORDS: Record<SquadBudgetPeriod, string> = { day: "24 hours", week: "7 days", month: "30 days" };

export type MemberBudgetState = { member: string; tokens: number; period: MemberBudgetPeriod; used: number; paused: boolean };

/** `warning`: the use has reached the squad's warning mark and not yet the budget. */
export type SquadBudgetState = { tokens: number; period: SquadBudgetPeriod; used: number; warnAt?: number; warning: boolean; paused: boolean };

/** Read all requested periods from a single roster-bound SQLite snapshot. The live view
 * always includes 30 days. Assignments need only the targets and squad budgets. */
export function readBudgetUsage(
  manifest: SquadManifest, ledger: AgentRunPort, now: number, request: { live: true } | { member?: string } | { members: ReadonlySet<string> },
): { usage: AgentUsageByMember; members: MemberBudgetState[]; squad?: SquadBudgetState } {
  const roster = listFirstClassMembers(manifest);
  const live = "live" in request;
  const budgeted = roster.filter((member) => member.budget &&
    (live || ("members" in request ? request.members.has(member.id) : member.id === request.member)));
  const windows = budgeted.map((member) => now - PERIOD_MS[member.budget!.period]);
  if (manifest.budget) windows.push(now - PERIOD_MS[manifest.budget.period]);
  if (live) windows.push(now - PERIOD_MS.month);
  if (!windows.length) return { usage: {}, members: [] };
  const since = Math.min(...windows);
  const owned = (live || manifest.budget ? roster : budgeted).map((member) => member.id);
  const ids = live || manifest.budget ? [...new Set([...owned, ...listSharedMembers(manifest).map((ref) => ref.id)])] : owned;
  const usage = ledger.usageByMember(since, { members: ids, tokenWindows: windows, squad: { id: manifest.id, includeLegacyFor: owned } });
  const usedBy = (id: string, period: SquadBudgetPeriod) => {
    const start = now - PERIOD_MS[period];
    return (start === since ? usage[id]?.tokens : usage[id]?.tokensBySince?.[start]) ?? 0;
  };
  const members = budgeted.map((member) => {
    const { tokens, period } = member.budget!;
    const used = usedBy(member.id, period);
    return { member: member.id, tokens, period, used, paused: used >= tokens };
  });
  if (!manifest.budget) return { usage, members };
  const { tokens, period, warnAt } = manifest.budget;
  const used = ids.reduce((sum, id) => sum + usedBy(id, period), 0);
  const paused = used >= tokens;
  const warning = !paused && warnAt !== undefined && used * 100 >= tokens * warnAt;
  return { usage, members, squad: { tokens, period, used, ...(warnAt !== undefined ? { warnAt } : {}), warning, paused } };
}

/** Why a member at or over its budget gets no new card. */
export function budgetPauseMessage(state: MemberBudgetState): string {
  return `${state.member} is over budget: ${state.used} of ${state.tokens} tokens used in the last ${PERIOD_WORDS[state.period]}. It gets no new card until its use falls under the budget or the budget is raised in the ClawSquads tab.`;
}

/** Why no member of a squad at or over its budget gets a new card. */
export function squadBudgetPauseMessage(squadId: string, state: SquadBudgetState): string {
  return `Squad ${squadId} is over its budget: ${state.used} of ${state.tokens} tokens used in the last ${PERIOD_WORDS[state.period]}. Agent assignments are paused until usage falls below the budget or the budget is raised in ClawSquads.`;
}

/** Check at approval time and again before creating a card, including direct tool calls. */
export function squadBudgetRefusal(manifest: SquadManifest, ledger: (AgentRunPort & LedgerStatus) | undefined, now: number, target: string | ReadonlySet<string>): string | undefined {
  const targets = typeof target === "string" ? new Set([target]) : target;
  if (!targets.size || (!manifest.budget && !listFirstClassMembers(manifest).some(entry => entry.budget && targets.has(entry.id)))) return undefined;
  if (!ledger || ledger.unavailable) return `The token usage ledger for squad ${manifest.id} is unavailable.`;
  const { members, squad: state } = readBudgetUsage(manifest, ledger, now, { members: targets });
  const spent = members.find((entry) => entry.paused);
  if (spent) return budgetPauseMessage(spent);
  return state?.paused ? squadBudgetPauseMessage(manifest.id, state) : undefined;
}
