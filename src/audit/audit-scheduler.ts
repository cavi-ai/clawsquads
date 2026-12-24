// Opt-in scheduled workflow audit service. Disabled by default (`audit.schedule: "manual"`):
// squads only run background impartial reviews when the operator explicitly opts in.
import type { OpenClawPluginApi } from "../../api.js";
import type { Ledger } from "../ledger/store.js";
import type { GatewayRpcCaller } from "../runners/gateway-rpc.js";
import { storedRevisions } from "../manifest/squad-history.js";
import { listWorkflows, parseSquadManifest, type SquadManifest, type SquadWorkflow } from "../manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";
import { boardPortFor } from "../workboard/adapters/index.js";
import {
  isWorkflowApprovalHeld, readBoardCards, recordedWorkflowRevision, workflowCardLinks, workflowRevision, type WorkflowBoardCard,
} from "../workflow/workflow-run.js";
import { runWorkflowAudit } from "./workflow-auditor.js";

const CHECK_INTERVAL_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

// Resolve only the step definitions of past revisions. The current squad still owns scheduling and model policy.
async function historicalWorkflows(squadId: string, manifestPath: string): Promise<Map<string, SquadWorkflow>> {
  const history = new Map<string, SquadWorkflow>();
  for (const revision of await storedRevisions(manifestPath)) {
    try {
      const parsed = parseSquadManifest(JSON.parse(revision.text));
      if (!parsed.ok || parsed.manifest.id !== squadId) continue;
      for (const workflow of listWorkflows(parsed.manifest)) history.set(workflowRevision(workflow), workflow);
    } catch {
      // An unreadable revision cannot be used as evidence.
    }
  }
  return history;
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
  const grouped = new Map<string, { workflow: SquadWorkflow; runNumber: number; cards: Map<string, StepCard> }>();
  for (const card of boardCards) {
    if (typeof card.id !== "string" || isWorkflowApprovalHeld(card)) continue;
    const link = links.get(card.id);
    if (!link || graded.get(link.workflow)?.has(link.run)) continue;
    const workflow = workflows.get(link.workflow);
    if (!workflow || !(card.status === "done" || card.status === "review" || card.status === "blocked")) continue;
    const key = `${workflow.id}:${link.run}`;
    const group = grouped.get(key) ?? { workflow, runNumber: link.run, cards: new Map<string, StepCard>() };
    group.cards.set(link.step, { id: card.id, labels: card.labels });
    grouped.set(key, group);
  }

  const pending: Array<{ workflow: SquadWorkflow; runNumber: number; finished: number }> = [];
  let history: Map<string, SquadWorkflow> | undefined;
  const current = new Map<string, string>();
  for (const { workflow: active, runNumber, cards } of grouped.values()) {
    const revision = recordedWorkflowRevision([...cards.values()]);
    if (!current.has(active.id)) current.set(active.id, workflowRevision(active));
    let workflow = active;
    if (revision && revision !== current.get(active.id)) {
      if (!manifestPath) continue;
      history ??= await historicalWorkflows(manifest.id, manifestPath);
      const archived = history.get(revision);
      if (archived?.id !== active.id) continue;
      workflow = archived;
    }
    if (cards.size !== workflow.steps.length) continue;
    let finished = 0;
    const complete = workflow.steps.every((step) => {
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
  ledger: Ledger;
  run: ClawCommandRunner;
  now?: () => number;
};

export function registerWorkflowAuditService(api: OpenClawPluginApi, deps: AuditServiceDeps): void {
  if (typeof api.registerService !== "function") return;
  let stopScope: (() => Promise<void>) | undefined;
  const now = deps.now ?? Date.now;
  let lastSquad: string | undefined;
  const failedRun = new Map<string, string>();

  const tick = async (signal?: AbortSignal): Promise<void> => {
    if (deps.ledger.unavailable) return;
    const currentMs = now();
    const squads = deps.listManifests();
    const start = squads.findIndex((manifest) => manifest.id === lastSquad) + 1;
    for (const manifest of [...squads.slice(start), ...squads.slice(0, start)]) {
      if (signal?.aborted) return;
      const audit = manifest.audit;
      if (!audit?.enabled || audit.schedule === "manual") continue;
      const history = deps.ledger.workflowAuditHistory(manifest.id, currentMs - DAY_MS);
      if (!history || history.auditsToday >= audit.maxAuditsPerDay) continue;
      const minGap = audit.schedule === "weekly" ? WEEK_MS : audit.schedule === "daily" ? DAY_MS : 0;
      if (history.lastScheduled !== undefined && minGap && currentMs - history.lastScheduled < minGap) continue;

      const boardPort = boardPortFor(manifest, { run: deps.run, callGateway: deps.callGateway, hostConfig: deps.readHostConfig?.() });
      const board = await readBoardCards(deps.run, manifest.id, deps.callGateway, { share: true, board: boardPort }).catch((error: unknown) => {
        api.logger?.warn?.(`clawsquads audit (${manifest.id}): ${String(error)}`);
        return { ok: false as const };
      });
      if (!board.ok || signal?.aborted) continue;
      const pending = await findUngradedCompletedRuns(manifest, deps.ledger, board.cards, history.graded, deps.manifestPathFor?.(manifest.id));
      if (!pending.length || signal?.aborted) continue;

      // One inference per tick. Rotate squads even on failure and give later runs their turn.
      if (audit.schedule !== "after-run") pending.reverse();
      const previous = failedRun.get(manifest.id);
      const index = pending.findIndex(({ workflow, runNumber }) => `${workflow.id}:${runNumber}` === previous);
      const next = pending[(index + 1) % pending.length]!;
      lastSquad = manifest.id;
      failedRun.set(manifest.id, `${next.workflow.id}:${next.runNumber}`);
      const result = await runWorkflowAudit(
        { run: deps.run, ledger: deps.ledger, now, hostConfig: deps.readHostConfig?.(), callGateway: deps.callGateway },
        {
          manifest,
          workflow: next.workflow,
          runNumber: next.runNumber,
          boardCards: board.cards,
          trigger: audit.schedule === "after-run" ? "after-run" : "scheduled",
        },
      );
      if (!result.ok) {
        api.logger?.warn?.(`clawsquads audit (${manifest.id}/${next.workflow.id}): ${result.errors.join("; ")}`);
      } else {
        failedRun.delete(manifest.id);
        api.logger?.info?.(
          `clawsquads audit (${manifest.id}/${next.workflow.id} r${next.runNumber}): score ${result.grade.overallScore} (${result.selection.model}, ${result.selection.impartiality})`,
        );
      }
      return;
    }
  };

  api.registerService({
    id: "clawsquads-workflow-audit",
    apiVersion: 2,
    start(ctx) {
      const scope = ctx.scheduler.scope();
      stopScope = () => scope.stop();
      scope.schedule({
        id: "workflow-audit-tick",
        delayMs: CHECK_INTERVAL_MS,
        everyMs: CHECK_INTERVAL_MS,
        run: () => tick(scope.signal),
      });
    },
    async stop() {
      await stopScope?.();
      stopScope = undefined;
    },
  });
}
