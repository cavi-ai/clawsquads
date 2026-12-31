// Opt-in scheduled workflow audit service. Disabled by default (`audit.schedule: "manual"`):
// squads only run background impartial reviews when the operator explicitly opts in.
import type { OpenClawPluginApi } from "../../api.js";
import type { Ledger } from "../ledger/store.js";
import { sampleFinishedBoardCards } from "../ledger/sampler.js";
import type { GatewayRpcCaller } from "../runners/gateway-rpc.js";
import { storedRevisions } from "../manifest/squad-history.js";
import { listFirstClassMembers, listWorkflows, parseSquadManifest, type SquadManifest, type SquadWorkflow } from "../manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";
import type { SquadRegistry } from "../squad/squad-registry.js";
import { boardPortFor } from "../workboard/adapters/index.js";
import { createKeyedMutex } from "../util/concurrency.js";
import {
  isWorkflowApprovalHeld, readBoardCards, recordedWorkflowRevision, workflowCardLinks, workflowRevision, type WorkflowBoardCard,
} from "../workflow/workflow-run.js";
import { workflowRevisionTags } from "../workflow/workflow-revision.js";
import { runWorkflowAudit } from "./workflow-auditor.js";

const CHECK_INTERVAL_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

type WorkflowRevision = { workflow: SquadWorkflow; ephemerals: ReadonlySet<string> };

async function historicalWorkflows(
  squadId: string,
  manifestPath: string,
): Promise<{ revisions: Map<string, WorkflowRevision>; members: Set<string> }> {
  const revisions = new Map<string, WorkflowRevision>();
  const members = new Set<string>();
  for (const revision of await storedRevisions(manifestPath)) {
    try {
      const parsed = parseSquadManifest(JSON.parse(revision.text));
      if (!parsed.ok || parsed.manifest.id !== squadId) continue;
      for (const member of listFirstClassMembers(parsed.manifest)) members.add(member.id);
      const ephemerals = new Set(parsed.manifest.ephemerals.map(({ id }) => id));
      for (const id of ephemerals) members.add(id);
      for (const workflow of listWorkflows(parsed.manifest)) {
        const key = workflowRevision(workflow);
        // storedRevisions is newest-first: keep the newest matching revision.
        if (!revisions.has(key)) revisions.set(key, { workflow, ephemerals });
      }
    } catch {
      // An unreadable revision cannot be used as evidence.
    }
  }
  return { revisions, members };
}

export async function findUngradedCompletedRuns(
  manifest: SquadManifest,
  ledger: Ledger,
  boardCards: readonly WorkflowBoardCard[],
  graded = ledger.workflowAuditHistory(manifest.id, 0)?.graded,
  manifestPath?: string,
): Promise<Array<{ workflow: SquadWorkflow; runNumber: number }>> {
  if (!graded) return [];
  const workflows = new Map(listWorkflows(manifest).map((workflow) => [workflow.id, workflow]));
  const links = workflowCardLinks(manifest.id, boardCards);
  type StepCard = WorkflowBoardCard & { id: string };
  const grouped = new Map<string, { workflow: SquadWorkflow; runNumber: number; cards: Map<string, StepCard>; disqualified: boolean }>();
  for (const card of boardCards) {
    if (typeof card.id !== "string") continue;
    const link = links.get(card.id);
    if (!link || graded.get(link.workflow)?.has(link.run)) continue;
    const workflow = workflows.get(link.workflow);
    if (!workflow) continue;
    const key = `${workflow.id}:${link.run}`;
    const group = grouped.get(key) ?? { workflow, runNumber: link.run, cards: new Map<string, StepCard>(), disqualified: false };
    const terminal = card.status === "done" || card.status === "review" || card.status === "blocked";
    if (isWorkflowApprovalHeld(card) || !terminal || group.cards.has(link.step)) {
      group.disqualified = true;
    } else {
      group.cards.set(link.step, { id: card.id, labels: card.labels });
    }
    grouped.set(key, group);
  }

  const pending: Array<{ workflow: SquadWorkflow; runNumber: number; finished: number }> = [];
  let history: { revisions: Map<string, WorkflowRevision>; members: Set<string> } | undefined;
  const current = new Map<string, string>();
  const currentEphemerals = new Set(manifest.ephemerals.map(({ id }) => id));
  for (const { workflow: active, runNumber, cards, disqualified } of grouped.values()) {
    if (disqualified) continue;
    const cardList = [...cards.values()];
    const hasRevTag = cardList.some((card) => workflowRevisionTags(card).length > 0);
    const revision = recordedWorkflowRevision(cardList);
    if (hasRevTag && !revision) continue;
    if (!current.has(active.id)) current.set(active.id, workflowRevision(active));
    let workflow = active;
    let ephemerals: ReadonlySet<string> = currentEphemerals;
    if (revision && revision !== current.get(active.id)) {
      if (!manifestPath) continue;
      history ??= await historicalWorkflows(manifest.id, manifestPath);
      const archived = history.revisions.get(revision);
      if (archived?.workflow.id !== active.id) continue;
      ({ workflow, ephemerals } = archived);
    }
    const boardSteps = workflow.steps.filter((step) => !ephemerals.has(step.runner));
    if (!boardSteps.length || cards.size !== boardSteps.length) continue;
    let finished = 0;
    const complete = boardSteps.every((step) => {
      const card = cards.get(step.id);
      const run = card && ledger.getRun(card.id);
      if (!run) return false;
      finished = Math.max(finished, run.completedAt ?? run.sampledAt);
      return true;
    });
    if (complete) pending.push({ workflow, runNumber, finished });
  }
  return pending.sort((a, b) => a.finished - b.finished || a.runNumber - b.runNumber)
    .map(({ workflow, runNumber }) => ({ workflow, runNumber }));
}

export type AuditServiceDeps = {
  callGateway?: GatewayRpcCaller;
  readHostConfig?: () => unknown;
  listManifests: () => SquadManifest[];
  manifestPathFor?: (squadId: string) => string | undefined;
  registry?: Pick<SquadRegistry, "byMember">;
  ledger: Ledger;
  run: ClawCommandRunner;
  now?: () => number;
};

const AFTER_RUN_DEBOUNCE_MS = 2_000;
const FAILED_RUN_BACKOFF_MS = CHECK_INTERVAL_MS;
const FAILED_RUN_PRUNE_MS = WEEK_MS;

export type WorkflowAuditScheduler = {
  trigger: (squadId: string) => void;
};

export function registerWorkflowAuditService(api: OpenClawPluginApi, deps: AuditServiceDeps): WorkflowAuditScheduler {
  const noop: WorkflowAuditScheduler = { trigger: () => undefined };
  if (typeof api.registerService !== "function") return noop;
  let stopScope: (() => Promise<void>) | undefined;
  let stopController: AbortController | undefined;
  let activeSignal: AbortSignal | undefined;
  const now = deps.now ?? Date.now;
  let lastSquad: string | undefined;
  const failedRunAt = new Map<string, number>();
  const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const activeTriggers = new Set<Promise<void>>();
  const squadAudits = createKeyedMutex();

  const pruneFailedRunAt = (currentMs: number, squadId: string, pendingKeys?: ReadonlySet<string>, graded?: Map<string, Set<number>>) => {
    const prefix = `${squadId}:`;
    for (const [key, failedAt] of failedRunAt) {
      if (currentMs - failedAt >= FAILED_RUN_PRUNE_MS) {
        failedRunAt.delete(key);
        continue;
      }
      if (!key.startsWith(prefix)) continue;
      if (pendingKeys && !pendingKeys.has(key)) {
        failedRunAt.delete(key);
        continue;
      }
      const rest = key.slice(prefix.length);
      const sep = rest.lastIndexOf(":");
      if (graded && sep > 0 && graded.get(rest.slice(0, sep))?.has(Number(rest.slice(sep + 1)))) {
        failedRunAt.delete(key);
      }
    }
  };

  const auditSquad = (squadId: string, signal: AbortSignal, afterRun = false) =>
    squadAudits.runExclusive(squadId, async () => {
      if (signal.aborted || deps.ledger.unavailable) return false;
      const manifest = deps.listManifests().find((entry) => entry.id === squadId);
      const audit = manifest?.audit;
      if (!manifest || !audit?.enabled || audit.schedule === "manual" || (afterRun && audit.schedule !== "after-run")) return false;
      const currentMs = now();
      const history = deps.ledger.workflowAuditHistory(manifest.id, currentMs - DAY_MS);
      if (!history || history.auditsToday >= audit.maxAuditsPerDay) return false;
      pruneFailedRunAt(currentMs, manifest.id, undefined, history.graded);
      const minGap = audit.schedule === "weekly" ? WEEK_MS : audit.schedule === "daily" ? DAY_MS : 0;
      if (history.lastScheduled !== undefined && minGap && currentMs - history.lastScheduled < minGap) return false;

      const boardPort = boardPortFor(manifest, { run: deps.run, callGateway: deps.callGateway, hostConfig: deps.readHostConfig?.(), readOnly: true });
      const board = await readBoardCards(deps.run, manifest.id, deps.callGateway, { share: true, board: boardPort }).catch((error: unknown) => {
        if (!signal.aborted) api.logger?.warn?.(`clawsquads audit (${manifest.id}): ${String(error)}`);
        return { ok: false as const };
      });
      if (!board.ok || signal.aborted) return false;
      const manifestPath = deps.manifestPathFor?.(manifest.id);
      const extraMembers = manifestPath ? (await historicalWorkflows(manifest.id, manifestPath)).members : undefined;
      sampleFinishedBoardCards(manifest, deps.ledger, board.cards, now, deps.registry, extraMembers);
      const pending = await findUngradedCompletedRuns(manifest, deps.ledger, board.cards, history.graded, manifestPath);
      const pendingKeys = new Set(pending.map((run) => `${manifest.id}:${run.workflow.id}:${run.runNumber}`));
      pruneFailedRunAt(currentMs, manifest.id, pendingKeys, history.graded);
      if (!pending.length || signal.aborted) return false;

      if (audit.schedule !== "after-run") pending.reverse();
      const next = pending
        .map((run) => {
          const key = `${manifest.id}:${run.workflow.id}:${run.runNumber}`;
          return { ...run, key, failedAt: failedRunAt.get(key) ?? Number.NEGATIVE_INFINITY };
        })
        .filter(({ failedAt }) => currentMs - failedAt >= FAILED_RUN_BACKOFF_MS)
        .sort((a, b) => a.failedAt === b.failedAt ? 0 : a.failedAt - b.failedAt)[0];
      if (!next) return false;
      lastSquad = manifest.id;
      const result = await runWorkflowAudit(
        { run: deps.run, ledger: deps.ledger, registry: deps.registry, now, hostConfig: deps.readHostConfig?.(), callGateway: deps.callGateway, signal },
        {
          manifest,
          workflow: next.workflow,
          runNumber: next.runNumber,
          boardCards: board.cards,
          trigger: audit.schedule === "after-run" ? "after-run" : "scheduled",
        },
      );
      if (!result.ok) {
        if (signal.aborted) return false;
        failedRunAt.set(next.key, now());
        api.logger?.warn?.(`clawsquads audit (${manifest.id}/${next.workflow.id}): ${result.errors.join("; ")}`);
        return false;
      }
      failedRunAt.delete(next.key);
      api.logger?.info?.(
        `clawsquads audit (${manifest.id}/${next.workflow.id} r${next.runNumber}): score ${result.grade.overallScore} (${result.selection.model}, ${result.selection.impartiality})`,
      );
      return true;
    });

  const tick = async (signal: AbortSignal): Promise<void> => {
    const squads = deps.listManifests();
    const start = squads.findIndex((manifest) => manifest.id === lastSquad) + 1;
    for (const manifest of [...squads.slice(start), ...squads.slice(0, start)]) {
      if (signal.aborted || await auditSquad(manifest.id, signal)) return;
    }
  };

  const trigger = (squadId: string): void => {
    const signal = activeSignal;
    if (!signal || signal.aborted || pendingTimers.has(squadId)) return;
    const manifest = deps.listManifests().find((entry) => entry.id === squadId);
    if (!manifest?.audit?.enabled || manifest.audit.schedule !== "after-run") return;
    const timer = setTimeout(() => {
      pendingTimers.delete(squadId);
      if (signal.aborted) return;
      const task = auditSquad(squadId, signal, true)
        .catch((error: unknown) => api.logger?.warn?.(`clawsquads audit (${squadId}): ${String(error)}`))
        .then(() => { activeTriggers.delete(task); });
      activeTriggers.add(task);
    }, AFTER_RUN_DEBOUNCE_MS);
    timer.unref?.();
    pendingTimers.set(squadId, timer);
  };

  api.registerService({
    id: "clawsquads-workflow-audit",
    apiVersion: 2,
    start(ctx) {
      const scope = ctx.scheduler.scope();
      stopController = new AbortController();
      activeSignal = typeof AbortSignal.any === "function"
        ? AbortSignal.any([scope.signal, stopController.signal])
        : scope.signal;
      stopScope = () => scope.stop();
      scope.schedule({
        id: "workflow-audit-tick",
        delayMs: CHECK_INTERVAL_MS,
        everyMs: CHECK_INTERVAL_MS,
        run: () => tick(activeSignal!),
      });
    },
    async stop() {
      for (const timer of pendingTimers.values()) clearTimeout(timer);
      pendingTimers.clear();
      stopController?.abort();
      activeSignal = undefined;
      stopController = undefined;
      await Promise.allSettled([
        ...(stopScope ? [stopScope()] : []),
        ...activeTriggers,
      ]);
      stopScope = undefined;
    },
  });
  return { trigger };
}
