// The Records view of one squad: every recorded task with its outcome, review, time and tokens, and the
// charts drawn from them. The page fetches it when the view opens; nothing here runs on a page load or a poll.
import {
  buildWorkflowRunRecord,
  formatDuration,
  readTaskRecord,
  readTaskSummaries,
  type MemberUsage,
  type QualityLedger,
  type TaskLink,
  type TaskRecord,
  type WorkflowRunRecord,
} from "../../../ledger/quality.js";
import { byStamp, isLocalModelKey, type ModelLocality } from "../../../ledger/report.js";
import type { RunPort, StampPort } from "../../../ledger/ledger-types.js";
import type { LedgerRun } from "../../../ledger/store.js";
import { listFirstClassMembers, listWorkflows, type SquadManifest } from "../../../manifest/squad-manifest.js";
import type { WorkboardPort } from "../../../host/host-port.js";
import type { ClawCommandRunner } from "../../../runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "../../../runners/gateway-rpc.js";
import { boardPortFor } from "../../../workboard/adapters/index.js";
import { readBoardCards, workflowCardLinks, type WorkflowBoardCard } from "../../../workflow/workflow-run.js";
import { clipLabel, countWords, tokenWords, type Tone } from "../../charts/frame.js";
import { reportPage } from "../../charts/report-page.js";
import { outcomesChart, routingChart, versionCompareChart, type OutcomeCounts, type RoutingTokens } from "../../charts/share-charts.js";
import { tokensByDayChart, tokensByMemberChart, tokensByModelChart, workflowRunCharts, type DayTokens } from "../../charts/token-charts.js";
import { esc } from "../../panel/panel-html.js";
import { fail, failureText, type Failure } from "../../../values.js";

const DAY_MS = 86_400_000;
export const RECORDS_WINDOW_DAYS = 30;
export const RECORDS_CHART_DAYS = 14;
export const RECORDS_LIST_MAX = 100;

export type RecordsSources = {
  modelLocality?: ModelLocality;
  ledger: QualityLedger & RunPort & StampPort;
  run: ClawCommandRunner;
  callGateway?: GatewayRpcCaller;
  readHostConfig?: () => unknown;
  openclawWorkboard?: WorkboardPort;
  now: () => number;
  /** A member's display name; the id when absent. */
  nameOf?: (member: string) => string;
};

export type RecordsView = { ok: true; html: string; tasks: number; notes: string[] };

export type RecordView = { ok: true; html: string } | Failure;

export type RunReport = { ok: true; filename: string; content: string } | Failure;

type Entry = { run: LedgerRun; record: TaskRecord; at: number; title: string; ending: Ending };

type BoardCard = { title?: string; status?: string };
type Board = { links: Map<string, TaskLink>; cards: Map<string, BoardCard>; notes: string[] };

type Ending = keyof OutcomeCounts | "review";

const ENDINGS: Record<Ending, { icon: string; label: string; tone: Tone }> = {
  firstPass: { icon: "✓", label: "First pass", tone: "good" },
  sentBack: { icon: "↩", label: "Sent back", tone: "warn" },
  failed: { icon: "✕", label: "Failed", tone: "crit" },
  open: { icon: "…", label: "Open", tone: "rest" },
  review: { icon: "…", label: "In review", tone: "rest" },
};

function endingOf(record: TaskRecord, card?: BoardCard): Ending {
  if (card?.status === "review") return "review";
  if (record.outcome === "failed") return "failed";
  if (record.outcome !== "completed") return "open";
  return record.sentBack > 0 ? "sentBack" : "firstPass";
}

function endingMarkup(record: TaskRecord, ending: Ending): string {
  const { icon, label, tone } = ENDINGS[ending];
  const times = ending === "sentBack" && record.sentBack > 1 ? ` ${record.sentBack}×` : "";
  return `<span class="rec-end"><i class="viz-sw viz-${tone}">${icon}</i>${label}${times}</span>`;
}

const dayKey = (at: number): string => {
  const date = new Date(at);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
};

const dayLabel = (at: number): string => new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" });

const timeLabel = (at: number | undefined): string =>
  at === undefined ? "n/a" : new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

async function readBoard(sources: RecordsSources, manifest: SquadManifest, snapshot?: readonly WorkflowBoardCard[]): Promise<Board> {
  const board = snapshot
    ? { ok: true as const, cards: snapshot }
    : await readBoardCards(sources.run, manifest.id, sources.callGateway, {
        share: true,
        board: boardPortFor(manifest, {
          run: sources.run,
          callGateway: sources.callGateway,
          hostConfig: sources.readHostConfig?.(),
          openclawWorkboard: sources.openclawWorkboard,
        }),
      });
  if (!board.ok) {
    return { links: new Map(), cards: new Map(), notes: [`Card titles and workflow steps were not read: ${failureText(board).replace(/\s+/g, " ").trim()}`] };
  }
  const cards = new Map<string, BoardCard>();
  for (const card of board.cards) {
    if (typeof card.id !== "string") continue;
    const title = typeof card.title === "string" ? card.title.trim() : "";
    cards.set(card.id, {
      ...(title ? { title } : {}),
      ...(typeof card.status === "string" ? { status: card.status } : {}),
    });
  }
  return { links: workflowCardLinks(manifest.id, board.cards), cards, notes: [] };
}

function inSquad(run: LedgerRun, squadId: string, board: Board): boolean {
  return run.boardId !== undefined ? run.boardId === squadId : board.cards.has(run.cardId);
}

/** When a task ended: its finish time, or for a card that never finished the moment it was recorded. */
const endedAt = (run: LedgerRun): number => run.completedAt ?? run.sampledAt;

/** The squad's recorded runs that ended at or after since. */
function squadRuns(sources: RecordsSources, squadId: string, board: Board, since: number): LedgerRun[] {
  return sources.ledger.listRuns({ records: { boardId: squadId, since, boardCards: [...board.cards.keys()] } });
}

function entriesOf(sources: RecordsSources, runs: readonly LedgerRun[], board: Board): Entry[] {
  const records = readTaskSummaries(sources.ledger, runs, board.links);
  return runs
    .map((run, index) => {
      const card = board.cards.get(run.cardId);
      const record = records[index]!;
      return { run, record, at: endedAt(run), title: card?.title ?? run.cardId, ending: endingOf(record, card) };
    })
    .sort((a, b) => b.at - a.at || (a.run.cardId < b.run.cardId ? -1 : 1));
}

function usageByMember(entries: readonly Entry[]): MemberUsage[] {
  const members = new Map<string, MemberUsage>();
  for (const { record } of entries) {
    const usage = members.get(record.member) ?? { member: record.member, tasks: 0, tokens: 0, inputTokens: 0, outputTokens: 0 };
    usage.tasks += 1;
    usage.tokens += record.tokens;
    usage.inputTokens += record.inputTokens;
    usage.outputTokens += record.outputTokens;
    members.set(record.member, usage);
  }
  return [...members.values()];
}

function routingOf(entries: readonly Entry[], facts?: ModelLocality): RoutingTokens {
  const tokens: RoutingTokens = { local: 0, cloud: 0, unknown: 0 };
  const add = (model: string | undefined, amount: number): void => {
    const local = isLocalModelKey(model, facts);
    tokens[local === undefined ? "unknown" : local ? "local" : "cloud"] += amount;
  };
  for (const { run, record } of entries) {
    let counted = 0;
    for (const usage of record.byModel) {
      add(usage.model, usage.tokens);
      counted += usage.tokens;
    }
    if (record.tokens > counted) add(record.byModel.length ? undefined : run.model, record.tokens - counted);
  }
  return tokens;
}

function daysOf(entries: readonly Entry[], now: number): DayTokens[] {
  const byDay = new Map<string, { tokens: number; tasks: number }>();
  for (const entry of entries) {
    const day = byDay.get(dayKey(entry.at)) ?? { tokens: 0, tasks: 0 };
    day.tokens += entry.record.tokens;
    day.tasks += 1;
    byDay.set(dayKey(entry.at), day);
  }
  const today = new Date(now);
  return Array.from({ length: RECORDS_CHART_DAYS }, (_, index) => {
    const at = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (RECORDS_CHART_DAYS - 1 - index)).getTime();
    return { label: dayLabel(at), ...(byDay.get(dayKey(at)) ?? { tokens: 0, tasks: 0 }) };
  });
}

function taskList(entries: readonly Entry[], nameOf: (member: string) => string): string {
  const rows = entries
    .slice(0, RECORDS_LIST_MAX)
    .map(
      ({ run, record, at, title, ending }) =>
        `<tr><th scope="row"><button type="button" class="rec-open" data-record="${esc(run.cardId)}">${esc(clipLabel(title, 80))}</button></th>` +
        `<td>${esc(nameOf(record.member))}</td><td>${endingMarkup(record, ending)}</td>` +
        `<td class="num">${esc(tokenWords(record.tokens))}</td><td class="num">${esc(formatDuration(record.durationMs))}</td><td class="num">${esc(dayLabel(at))}</td></tr>`,
    )
    .join("");
  const more = entries.length > RECORDS_LIST_MAX ? `<p class="rec-note dim">The newest ${RECORDS_LIST_MAX} of ${entries.length} tasks are listed.</p>` : "";
  return (
    `<section class="panel rec-list" aria-label="Tasks"><h2>Tasks <span class="count">${entries.length}</span></h2><div class="rec-fit"><table class="rec-table">` +
    `<thead><tr><th scope="col">Task</th><th scope="col">Member</th><th scope="col">Outcome</th><th scope="col" class="num">Tokens</th><th scope="col" class="num">Time</th><th scope="col" class="num">Ended</th></tr></thead>` +
    `<tbody>${rows}</tbody></table></div>${more}</section>`
  );
}

const notesMarkup = (notes: readonly string[]): string => notes.map((note) => `<p class="rec-note dim">${esc(note)}</p>`).join("");

/** The squad's task records of the last 30 days: totals, the charts and the task list, as markup for the view. */
export async function readRecordsView(sources: RecordsSources, manifest: SquadManifest): Promise<RecordsView> {
  const now = sources.now();
  const nameOf = sources.nameOf ?? ((member: string) => member);
  const board = await readBoard(sources, manifest);
  const runs = squadRuns(sources, manifest.id, board, now - RECORDS_WINDOW_DAYS * DAY_MS);
  const entries = entriesOf(sources, runs, board);
  const period = `in the last ${RECORDS_WINDOW_DAYS} days`;
  if (!entries.length) {
    return {
      ok: true,
      html: `${notesMarkup(board.notes)}<p class="dim">No task is recorded ${period}. A record appears when a member finishes a card.</p>`,
      tasks: 0,
      notes: board.notes,
    };
  }
  const counts: OutcomeCounts = { firstPass: 0, sentBack: 0, failed: 0, open: 0 };
  for (const { ending } of entries) counts[ending === "review" ? "open" : ending] += 1;
  const tokens = entries.reduce((sum, { record }) => sum + record.tokens, 0);
  const worked = entries.reduce((sum, { record }) => sum + (record.durationMs ?? 0), 0);
  const summary =
    `<div class="rec-sum"><span><b>${countWords(entries.length)}</b>${entries.length === 1 ? "task" : "tasks"}</span>` +
    `<span><b>${esc(tokenWords(tokens))}</b>tokens</span><span><b>${esc(formatDuration(worked))}</b>worked</span></div>`;
  const allStamps = sources.ledger.listStamps({ ids: [...new Set(runs.flatMap((run) => run.stampId ? [run.stampId] : []))] });
  const versions = listFirstClassMembers(manifest)
    .flatMap((member) => {
      const stamps = byStamp(runs, allStamps, member.id).filter((stamp) => stamp.runs >= 1);
      return stamps.length >= 2 ? [versionCompareChart(nameOf(member.id), stamps.at(-2)!, stamps.at(-1)!, dayLabel)] : [];
    })
    .join("");
  const html =
    summary +
    notesMarkup(board.notes) +
    `<div class="viz-pair">${outcomesChart(counts, period)}${routingChart(routingOf(entries, sources.modelLocality), period)}</div>` +
    tokensByMemberChart(usageByMember(entries), nameOf, period) +
    tokensByDayChart(daysOf(entries, now)) +
    versions +
    taskList(entries, nameOf);
  return { ok: true, html, tasks: entries.length, notes: board.notes };
}

/** One run of a workflow as the board links it: its recorded steps in the workflow's order, then steps the workflow no longer has. */
function runRecordOf(sources: RecordsSources, manifest: SquadManifest, board: Board, workflowId: string, runNumber: number): WorkflowRunRecord {
  const runLinks = [...board.links].filter(([, link]) => link.workflow === workflowId && link.run === runNumber);
  const rows = sources.ledger.listRuns({ cardIds: runLinks.map(([cardId]) => cardId) });
  const byCard = new Map(rows.map((run) => [run.cardId, run]));
  const runs = runLinks.flatMap(([cardId]) => {
    const run = byCard.get(cardId);
    return run && inSquad(run, manifest.id, board) ? [run] : [];
  });
  const tasks = readTaskSummaries(sources.ledger, runs, board.links);
  const workflow = listWorkflows(manifest).find((entry) => entry.id === workflowId);
  const stepOrder = new Set([...(workflow?.steps.map((step) => step.id) ?? []), ...runLinks.map(([, link]) => link.step)]);
  return buildWorkflowRunRecord({ squad: manifest.id, workflow: workflowId, run: runNumber, stepOrder: [...stepOrder], tasks });
}

function reviewWords(record: TaskRecord): string {
  if (record.sentBack > 0) return `sent back ${record.sentBack}×${record.accepted ? ", then accepted" : ""}`;
  return record.accepted ? "accepted" : "not reviewed";
}

/** One task's record: its facts, its tokens by model and, for a workflow step, the whole run by step. */
export async function readRecordView(sources: RecordsSources, manifest: SquadManifest, cardId: string): Promise<RecordView> {
  const run = sources.ledger.getRun(cardId);
  const missing = fail(`No task is recorded for card ${cardId} in squad ${manifest.id}.`);
  if (!run || (run.boardId !== undefined && run.boardId !== manifest.id)) return missing;
  const board = await readBoard(sources, manifest);
  if (!inSquad(run, manifest.id, board)) return missing;
  const nameOf = sources.nameOf ?? ((member: string) => member);
  const card = board.cards.get(cardId);
  const link = board.links.get(cardId);
  const record = readTaskRecord(sources.ledger, run, link);
  const facts: Array<[string, string]> = [
    ["Member", esc(nameOf(record.member))],
    ["Outcome", endingMarkup(record, endingOf(record, card))],
    ["Review", esc(reviewWords(record))],
    ...(link ? [["Workflow step", esc(`${link.workflow} run ${link.run}, step ${link.step}`)] as [string, string]] : []),
    ["Started", esc(timeLabel(record.startedAt))],
    ["Finished", esc(timeLabel(record.completedAt))],
    ["Time", esc(formatDuration(record.durationMs))],
    ["Tokens", esc(`${countWords(record.tokens)} (${countWords(record.inputTokens)} in, ${countWords(record.outputTokens)} out)`)],
    ["Tool calls", esc(countWords(record.toolCalls))],
    ["Cost", esc(record.cost === null ? "n/a" : `$${record.cost.toFixed(4)}`)],
    ...(record.approvals.length ? [["Approvals", esc(record.approvals.map((approval) => `${approval.decision} via ${approval.via}`).join(", "))] as [string, string]] : []),
    ...(record.denials ? [["Blocked by OpenShell", esc(countWords(record.denials))] as [string, string]] : []),
  ];
  const runCharts = link
    ? `<div class="rec-top"><button type="button" class="quiet" data-run-report="${esc(link.workflow)}" data-run="${link.run}">Download run report</button></div>` +
      workflowRunCharts(runRecordOf(sources, manifest, board, link.workflow, link.run))
    : "";
  const html =
    notesMarkup(board.notes) +
    `<section class="panel rec-one" aria-label="Task record"><h2>${esc(card?.title ?? cardId)}</h2>` +
    `<dl class="rec-facts">${facts.map(([name, value]) => `<div><dt>${esc(name)}</dt><dd>${value}</dd></div>`).join("")}</dl></section>` +
    tokensByModelChart(record.byModel) +
    runCharts;
  return { ok: true, html };
}

const fileSlug = (text: string): string => text.replace(/[^a-zA-Z0-9._-]+/g, "-");

/** One workflow run as a page of its own: its totals, its steps and its charts. */
export async function readRunReport(
  sources: RecordsSources, manifest: SquadManifest, workflowId: string, runNumber: number, snapshot?: readonly WorkflowBoardCard[],
): Promise<RunReport> {
  if (!Number.isSafeInteger(runNumber) || runNumber < 1) return fail("The run must be a positive whole number.");
  const board = await readBoard(sources, manifest, snapshot);
  const record = runRecordOf(sources, manifest, board, workflowId, runNumber);
  if (!record.steps.length) {
    return fail([`No task is recorded for run ${runNumber} of workflow ${workflowId} in squad ${manifest.id}.`, ...board.notes].join(" "));
  }
  const nameOf = sources.nameOf ?? ((member: string) => member);
  const workflow = listWorkflows(manifest).find((entry) => entry.id === workflowId);
  const stepTitle = (id: string): string => workflow?.steps.find((step) => step.id === id)?.title ?? id;
  const { totals } = record;
  const sum = (value: string, label: string): string => `<span><b>${esc(value)}</b>${esc(label)}</span>`;
  const summary =
    `<div class="rec-sum">` +
    sum(`${countWords(totals.tasks)} of ${countWords(totals.tasks + record.pendingSteps.length)}`, "steps recorded") +
    sum(countWords(totals.firstPass), "first pass") +
    sum(countWords(totals.sentBack), totals.sentBack === 1 ? "send-back" : "send-backs") +
    sum(tokenWords(totals.tokens), "tokens") +
    sum(formatDuration(totals.durationMs), "worked") +
    (totals.cost === null ? "" : sum(`$${totals.cost.toFixed(2)}`, totals.missingCost ? `cost, ${countWords(totals.missingCost)} without a price` : "cost")) +
    `</div>`;
  const rows = record.steps
    .map((task) => {
      const card = board.cards.get(task.cardId);
      return (
        `<tr><th scope="row">${esc(stepTitle(task.link?.step ?? task.cardId))}</th><td class="rep-task">${esc(card?.title ?? task.cardId)}</td><td>${esc(nameOf(task.member))}</td>` +
        `<td>${endingMarkup(task, endingOf(task, card))}</td><td>${esc(reviewWords(task))}</td>` +
        `<td class="num">${esc(formatDuration(task.durationMs))}</td><td class="num">${esc(countWords(task.tokens))}</td>` +
        `<td class="num">${esc(task.cost === null ? "n/a" : `$${task.cost.toFixed(4)}`)}</td></tr>`
      );
    })
    .join("");
  const steps =
    `<section class="panel" aria-label="Steps"><h2>Steps</h2><div class="rec-fit"><table class="rec-table"><thead><tr>` +
    `<th scope="col">Step</th><th scope="col">Task</th><th scope="col">Member</th><th scope="col">Outcome</th><th scope="col">Review</th>` +
    `<th scope="col" class="num">Time</th><th scope="col" class="num">Tokens</th><th scope="col" class="num">Cost</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
  const pending = record.pendingSteps.length ? `<p class="rec-note dim">Not recorded yet: ${esc(record.pendingSteps.map(stepTitle).join(", "))}.</p>` : "";
  const times = record.steps.flatMap((task) => [task.startedAt, task.completedAt]).filter((at): at is number => at !== undefined);
  const period = times.length ? `${timeLabel(Math.min(...times))} to ${timeLabel(Math.max(...times))}` : "no time recorded";
  const content = reportPage({
    title: `${workflow?.name ?? workflowId} run ${runNumber}`,
    subtitle: `${manifest.name ?? manifest.id} · ${period}`,
    body:
      summary +
      notesMarkup(board.notes) +
      pending +
      steps +
      workflowRunCharts(record) +
      tokensByMemberChart(record.byMember, nameOf, "in this run") +
      tokensByModelChart(record.byModel, "in this run"),
    footer: `ClawSquads run report, made ${timeLabel(sources.now())}.`,
  });
  return { ok: true, filename: `${fileSlug(manifest.id)}-${fileSlug(workflowId)}-run-${runNumber}.html`, content };
}
