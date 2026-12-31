// Recovery, worktree detection, and revision helpers for the squad-internal WorkboardPort.
import fs from "node:fs/promises";
import path from "node:path";

import { WORKTREES_DIR } from "../host/git-port.js";
import type { HostReply, WorkboardCardRecord } from "../host/host-port.js";
import { listFirstClassMembers, listProjects, type SquadManifest } from "../manifest/squad-manifest.js";
import { executionOwnerExited } from "../runners/execution-owner.js";
import { asRecord, fail } from "../values.js";
import { isDirectWorkflowCard, workflowHandoffLink, workflowLinkOfCard } from "../workflow/workflow-card-link.js";
import { isInsideDir } from "./card-spec.js";

const DIRECT_INTERRUPTED_MESSAGE = "The run stopped before its result was recorded. Review its agent sessions before starting again.";
const INTERNAL_INTERRUPTED_MESSAGE = "The card was interrupted before its result was recorded. Review its session before retrying.";

type PendingCompletion = (readOnlyRecovery?: boolean) => Promise<HostReply<boolean>>;
const pendingCompletions = new Map<string, Map<string, PendingCompletion>>();

export function registerPendingCompletion(file: string, runId: string, finish: PendingCompletion): void {
  const pending = pendingCompletions.get(file) ?? new Map<string, PendingCompletion>();
  pending.set(runId, finish);
  pendingCompletions.set(file, pending);
}

export function hasPendingCompletions(file: string): boolean {
  return pendingCompletions.has(file);
}

export function nextRevision(current: unknown, now: number): number {
  return typeof current === "number" && Number.isSafeInteger(current) && current >= now ? current + 1 : now;
}

export function mergeMetadata(current: unknown, patch: unknown): Record<string, unknown> {
  const base = asRecord(current) ?? {};
  const next = asRecord(patch);
  if (!next) return { ...base };
  const merged: Record<string, unknown> = { ...base, ...next };
  if (asRecord(base.automation) || asRecord(next.automation)) {
    merged.automation = { ...(asRecord(base.automation) ?? {}), ...(asRecord(next.automation) ?? {}) };
  }
  if (!("links" in next) && base.links !== undefined) merged.links = base.links;
  if (!("attempts" in next) && base.attempts !== undefined) merged.attempts = base.attempts;
  return merged;
}

export function appendEvent(card: WorkboardCardRecord, event: Record<string, unknown>): Record<string, unknown>[] {
  const existing = Array.isArray(card.events) ? (card.events as Record<string, unknown>[]) : [];
  return [...existing, event];
}

function isInsideWorktreesDir(projectPath: string, workspacePath: string): boolean {
  const worktreesDir = path.resolve(projectPath, WORKTREES_DIR);
  const resolvedWs = path.resolve(workspacePath);
  return resolvedWs !== worktreesDir && isInsideDir(worktreesDir, resolvedWs);
}

export async function isWorktreeCard(card: WorkboardCardRecord, manifest: SquadManifest | undefined): Promise<boolean> {
  if (!manifest) return false;
  const ws = asRecord(asRecord(asRecord(card.metadata)?.automation)?.workspace);
  const wsPath = ws?.kind === "dir" && typeof ws.path === "string" ? ws.path.trim() : "";
  if (!wsPath) return false;
  const realWs = await fs.realpath(wsPath).catch(() => undefined);
  for (const project of listProjects(manifest)) {
    if (project.isolate !== "worktree") continue;
    if (realWs) {
      const realProject = await fs.realpath(project.path).catch(() => project.path);
      if (isInsideWorktreesDir(realProject, realWs)) return true;
    } else if (isInsideWorktreesDir(project.path, wsPath)) {
      return true;
    }
  }
  return false;
}

export function isSharedWorkflowCard(
  manifest: SquadManifest | undefined,
  card: WorkboardCardRecord,
  agentId: unknown,
): boolean {
  return Boolean(
    manifest &&
    workflowLinkOfCard(card)?.squadId === manifest.id &&
    !listFirstClassMembers(manifest).some((member) => member.id === agentId),
  );
}

export function interruptedInternalRun(card: WorkboardCardRecord, boardId?: string): boolean {
  if (card.status !== "running" || asRecord(card.metadata)?.archivedAt !== undefined) return false;
  const execution = asRecord(card.execution);
  if (!execution || typeof execution.runId !== "string" || !executionOwnerExited(execution)) return false;
  if (/^run_[a-f0-9]{12}$/.test(execution.runId)) return !isDirectWorkflowCard(card);
  const link = workflowLinkOfCard(card);
  const handoff = !link ? workflowHandoffLink(card) : undefined;
  return Boolean(handoff && (boardId === undefined || handoff.squadId === boardId) && execution.runId.startsWith("lobster_"));
}

export function blockInterruptedRun(card: WorkboardCardRecord, at: number): WorkboardCardRecord {
  const isLobster = !workflowLinkOfCard(card) && Boolean(workflowHandoffLink(card));
  const error = isLobster ? DIRECT_INTERRUPTED_MESSAGE : INTERNAL_INTERRUPTED_MESSAGE;
  return {
    ...card,
    status: "blocked",
    updatedAt: nextRevision(card.updatedAt, at),
    execution: { ...asRecord(card.execution), finishedAt: at, error },
    metadata: mergeMetadata(card.metadata, { automation: { summary: error } }),
    events: appendEvent(card, { kind: "moved", fromStatus: "running", toStatus: "blocked", at }),
  };
}

export async function recoverBoardCards(
  file: string,
  boardId: string,
  now: () => number,
  readCards: () => Promise<WorkboardCardRecord[]>,
  withBoard: <T>(
    boardId: string,
    fn: (cards: WorkboardCardRecord[]) => Promise<{ result: HostReply<T>; save?: WorkboardCardRecord[] }>,
    readOnlyRecovery?: boolean,
  ) => Promise<HostReply<T>>,
  advance?: () => void,
  readOnlyRecovery = false,
): Promise<HostReply<WorkboardCardRecord[]>> {
  const pending = pendingCompletions.get(file);
  let released = false;
  let failure: string[] | undefined;
  for (const [id, finish] of pending ?? []) {
    const completion = await finish(readOnlyRecovery);
    if (!completion.ok) {
      failure ??= completion.errors;
      continue;
    }
    pending?.delete(id);
    released ||= completion.value;
  }
  if (pending?.size === 0 && pendingCompletions.get(file) === pending) pendingCompletions.delete(file);
  if (released) advance?.();
  if (failure) return { ...fail(`Could not record finished card: ${failure.join("; ")}`), kind: "refused" as const };
  const scanned = await readCards();
  const isInterrupted = (card: WorkboardCardRecord) => interruptedInternalRun(card, boardId);
  if (!scanned.some(isInterrupted)) return { ok: true, value: scanned };
  return withBoard(boardId, async (cards) => {
    const at = now();
    const recovered = cards.map((card) => isInterrupted(card) ? blockInterruptedRun(card, at) : card);
    return { result: { ok: true, value: recovered }, save: recovered };
  }, readOnlyRecovery);
}
