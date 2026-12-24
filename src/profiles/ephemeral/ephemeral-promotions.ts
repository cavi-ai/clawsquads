import { workboardExecution } from "../../host/host-port.js";
import type { LedgerRun, LedgerStamp } from "../../ledger/store.js";
import { manifestReadDigest } from "../../manifest/squad-manifest-file-sync.js";
import { listFirstClassMembers, listWorkflows, type SquadManifest } from "../../manifest/squad-manifest.js";
import {
  parseWorkflowCardKey, recordedWorkflowRevision, workflowRevision, workflowStepLabel, type WorkflowBoardCard,
} from "../../workflow/workflow-run.js";
import { hasEphemeralBacking } from "./ephemeral-backing.js";

export type EphemeralPromotion = {
  id: string;
  target: "hybrid" | "specialist";
  /** A completed session on a step naming this profile. This does not prove a child was spawned. */
  evidence: "workflow-sessions";
  sessions: number;
  days: number;
  workflows: string[];
  runners: string[];
  lastAt: number;
};

type Observation = { id: string; workflow: string; run: number; runner: string; session: string; at: number };

/** One vote per completed session and workflow run. Repeated steps in a single run count once.
 * A dedicated role needs repeated work across workflows and owners. A private profile that only
 * its owner may spawn needs a larger sample instead. Recommendations never modify the manifest. */
export function ephemeralPromotions(
  manifest: SquadManifest,
  cards: ReadonlyMap<string, WorkflowBoardCard>,
  runs: readonly LedgerRun[],
  stamps: readonly LedgerStamp[],
  window: { since: number; now: number },
): EphemeralPromotion[] {
  if (!cards.size || !manifest.ephemerals.length || !runs.length) return [];
  const standing = new Set(listFirstClassMembers(manifest).map((member) => member.id));
  const profiles = new Map(manifest.ephemerals.map((profile) => [profile.id, profile]));
  const workflows = new Map(listWorkflows(manifest).filter((wf) => wf.steps.some((step) => step.ephemeral))
    .map((wf) => [wf.id, { revision: workflowRevision(wf), steps: new Map(wf.steps.map((step) => [step.id, step])) }]));
  if (!workflows.size) return [];
  const digest = manifestReadDigest(manifest);
  const byStamp = new Map(stamps.map((stamp) => [stamp.id, stamp]));
  const observations = new Map<string, Observation[]>();
  for (const row of runs) {
    const at = row.completedAt ?? row.startedAt;
    if (row.boardId !== manifest.id || row.status !== "completed" || !row.sessionKey?.trim() ||
        at === undefined || !Number.isFinite(at) || at < window.since || at > window.now) continue;
    const card = cards.get(row.cardId);
    if (!card || card.status !== "done" || card.agentId !== row.member) continue;
    const { sessionKey, runId } = workboardExecution(card);
    if (sessionKey !== row.sessionKey || (runId && runId !== row.runId) ||
        (card.completedAt && card.completedAt !== row.completedAt)) continue;
    const stamp = row.stampId ? byStamp.get(row.stampId) : undefined;
    // The panel limits history per member. An expired stamp cannot establish the current role.
    if (row.stampId && !stamp) continue;
    if (stamp && (stamp.member !== row.member || (digest && stamp.squad && stamp.squad.digest !== digest))) continue;
    const metadata = card.metadata as { automation?: { idempotencyKey?: unknown }; archivedAt?: unknown } | undefined;
    const key = metadata?.automation?.idempotencyKey;
    if (metadata?.archivedAt !== undefined || typeof key !== "string") continue;
    const link = parseWorkflowCardKey(key);
    if (!link || link.squadId !== manifest.id) continue;
    const workflow = workflows.get(link.workflowId);
    const step = workflow?.steps.get(link.stepId);
    const profile = step?.ephemeral && profiles.get(step.ephemeral);
    if (!step || !profile || !workflow || step.runner !== row.member || !standing.has(step.runner) ||
        standing.has(profile.id) || (profile.owner && profile.owner !== step.runner)) continue;
    if (recordedWorkflowRevision([card]) !== workflow.revision ||
        !Array.isArray(card.labels) || !card.labels.includes(workflowStepLabel(link.workflowId, step.id))) continue;
    const rows = observations.get(profile.id) ?? [];
    rows.push({ id: row.cardId, workflow: link.workflowId, run: link.run, runner: row.member, session: row.sessionKey, at });
    observations.set(profile.id, rows);
  }
  const result: EphemeralPromotion[] = [];
  for (const [id, rows] of observations) {
    const profile = profiles.get(id)!;
    const sessions = new Set<string>();
    const independent = new Set<string>();
    const days = new Set<number>();
    const workflows = new Set<string>();
    const runners = new Set<string>();
    rows.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
    for (const row of rows) {
      const key = row.workflow + ":" + row.run;
      if (sessions.has(row.session) || independent.has(key)) continue;
      sessions.add(row.session);
      independent.add(key);
      days.add(Math.floor(row.at / 86_400_000));
      workflows.add(row.workflow);
      runners.add(row.runner);
    }
    if (sessions.size < 3 || days.size < 2) continue;
    const specialist = workflows.size >= 2 && (
      (runners.size >= 2 && sessions.size >= 6 && days.size >= 3) ||
      (profile.owner && profile.memory === "private" && sessions.size >= 8 && days.size >= 4)
    );
    if (!specialist && (profile.memory === "private" || hasEphemeralBacking(profile))) continue;
    result.push({
      id, target: specialist ? "specialist" : "hybrid", evidence: "workflow-sessions",
      sessions: sessions.size, days: days.size, workflows: [...workflows].sort(), runners: [...runners].sort(), lastAt: rows[0]!.at,
    });
  }
  return result.sort((a, b) => b.sessions - a.sessions || a.id.localeCompare(b.id));
}
