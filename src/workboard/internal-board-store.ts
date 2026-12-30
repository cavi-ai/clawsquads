// Durable squad-internal WorkboardPort backed by owner-only JSON files under ClawSquads state.
// Gives OpenShell and Workboard-disabled hosts full card tracking, DAG dispatch, approval holds,
// and Control UI visibility without touching OpenClaw's restricted Workboard plugin.
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";

import { resolveStateDir } from "../../api.js";
import type {
  BoardAttachmentRecord,
  HostReply,
  WorkboardBoardRecord,
  WorkboardCardRecord,
  WorkboardDispatchReply,
  WorkboardPort,
} from "../host/host-port.js";
import {
  loadInternalAttachment,
  missingRequiredOutputs,
  removeInternalAttachment,
  saveInternalAttachment,
  validateAttachmentFileName,
  validateTextAttachmentBase64,
} from "./internal-board-attachments.js";
import { atomicWrite, withWriteLock } from "../memory/fact-file.js";
import { listFirstClassMembers, listProjects, type SquadManifest } from "../manifest/squad-manifest.js";
import { extractAgentReply } from "../runners/ask-coordinator.js";
import { executionOwner, executionOwnerExited } from "../runners/execution-owner.js";
import { asRecord, fail } from "../values.js";
import { isDirectWorkflowCard, workflowLinkOfCard } from "../workflow/workflow-card-link.js";
import type { BoardAdapterContext } from "./board-adapter.js";
import type { BoardUpsertSpec } from "./board-spec.js";
import { isInsideDir, type SquadCardSpec } from "./card-spec.js";
import { isolatedProjectFor } from "./card-worktree.js";
import { missingHandoffInputs } from "./handoff-receipts.js";
import { signalWrite } from "./internal-board-observers.js";

const OWNER_ONLY = { mode: 0o600, dirMode: 0o700 } as const;
const SAFE_BOARD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const BOARDS_INDEX_FILE = "_boards.json";
const DEFAULT_CARD_TIMEOUT_SECONDS = 600;
const APPROVAL_HOLD_LABEL = "clawsquads:awaiting-approval";
const QUEUED_STATUSES = new Set(["todo", "ready", "backlog"]);
const SUMMARY_MAX_CHARS = 4000;

const inFlightRuns = new Map<string, { boardId: string; boardsDir: string; promise: Promise<void> }>();
const pendingCompletions = new Map<string, Map<string, () => Promise<HostReply<boolean>>>>();

function refused(message: string) {
  return { ...fail(message), kind: "refused" as const };
}

function defaultBoardsDir(): string {
  return path.join(resolveStateDir(), "clawsquads", "boards");
}

function boardFilePath(boardsDir: string, boardId: string): string {
  return path.join(boardsDir, `${boardId}.json`);
}

function boardsIndexPath(boardsDir: string): string {
  return path.join(boardsDir, BOARDS_INDEX_FILE);
}

function validBoardId(boardId: string): boolean {
  return SAFE_BOARD_ID_RE.test(boardId) && boardId !== "_boards";
}

function isApprovalHeld(card: WorkboardCardRecord): boolean {
  const status = card.status;
  const labels = Array.isArray(card.labels) ? card.labels : [];
  return (
    (status === "blocked" || status === "scheduled" || status === "triage" || QUEUED_STATUSES.has(String(status))) &&
    labels.includes(APPROVAL_HOLD_LABEL)
  );
}

function cardParents(card: WorkboardCardRecord): string[] {
  if (Array.isArray(card.parents)) {
    return card.parents.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
  }
  const links = asRecord(card.metadata)?.links;
  if (!Array.isArray(links)) return [];
  return links
    .map((link) => asRecord(link))
    .filter((link) => link?.type === "parent" && typeof link.targetCardId === "string" && link.targetCardId.length > 0)
    .map((link) => link!.targetCardId as string);
}

async function readJson<T>(filePath: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw error;
  }
}

async function readBoardCardsFile(boardsDir: string, boardId: string): Promise<WorkboardCardRecord[]> {
  const raw = await readJson<unknown>(boardFilePath(boardsDir, boardId), []);
  return Array.isArray(raw) ? raw.filter((row): row is WorkboardCardRecord => Boolean(asRecord(row))) : [];
}

async function writeBoardCardsFile(boardsDir: string, boardId: string, cards: WorkboardCardRecord[]): Promise<void> {
  await atomicWrite(boardFilePath(boardsDir, boardId), `${JSON.stringify(cards, null, 2)}\n`, OWNER_ONLY);
}

async function listBoardIdsOnDisk(boardsDir: string): Promise<string[]> {
  let entries: string[];
  try {
    entries = await fs.readdir(boardsDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return entries
    .filter((name) => name.endsWith(".json") && name !== BOARDS_INDEX_FILE)
    .map((name) => name.slice(0, -5))
    .filter(validBoardId);
}

function nextRevision(current: unknown, now: number): number {
  return typeof current === "number" && Number.isSafeInteger(current) && current >= now ? current + 1 : now;
}

function formatCardPrompt(card: WorkboardCardRecord, cards: readonly WorkboardCardRecord[] = []): string {
  const cardId = String(card.id ?? "");
  const lines = [`Task card ${cardId}: ${String(card.title ?? "")}`, `Card ID: ${cardId}`];
  const notes = typeof card.notes === "string" ? card.notes.trim() : "";
  if (notes) lines.push(notes);
  const workspace = asRecord(asRecord(asRecord(card.metadata)?.automation)?.workspace);
  if (workspace?.kind === "dir" && typeof workspace.path === "string" && workspace.path.trim()) lines.push(`Workspace folder: ${workspace.path.trim()}`);
  const rawComments = asRecord(card.metadata)?.comments;
  const comments = Array.isArray(rawComments) ? rawComments.flatMap((entry) => {
    const body = asRecord(entry)?.body;
    return typeof body === "string" && body.trim() ? [`- ${clipSummary(body.trim())}`] : [];
  }) : [];
  if (comments.length) lines.push(`Review / operator notes:\n${comments.join("\n")}`);
  const byId = new Map(cards.map((entry) => [String(entry.id), entry]));
  const prior = cardParents(card).flatMap((parentId) => {
    const parent = byId.get(parentId);
    const summary = parent?.status === "done" ? asRecord(asRecord(parent.metadata)?.automation)?.summary : undefined;
    return typeof summary === "string" && summary.trim() ? [`- ${parentId}${typeof parent?.title === "string" ? ` (${parent.title})` : ""}: ${clipSummary(summary.trim())}`] : [];
  });
  if (prior.length) lines.push(`Prior step results:\n${prior.join("\n")}`);
  lines.push("Reply concisely with the result, including any file paths or verification output.");
  return lines.join("\n\n");
}

async function isWorktreeCard(card: WorkboardCardRecord, manifest: SquadManifest | undefined): Promise<boolean> {
  if (!manifest) return false;
  const ws = asRecord(asRecord(asRecord(card.metadata)?.automation)?.workspace);
  const wsPath = ws?.kind === "dir" && typeof ws.path === "string" ? ws.path.trim() : "";
  if (!wsPath) return false;
  if (isolatedProjectFor(manifest, wsPath)) return true;
  const realWs = await fs.realpath(wsPath).catch(() => undefined);
  if (!realWs) return false;
  for (const project of listProjects(manifest)) {
    if (project.isolate === "worktree" && isInsideDir(await fs.realpath(project.path).catch(() => project.path), realWs)) return true;
  }
  return false;
}

function clipSummary(text: string): string {
  return text.length > SUMMARY_MAX_CHARS ? text.slice(0, SUMMARY_MAX_CHARS) : text;
}

function mergeMetadata(current: unknown, patch: unknown): Record<string, unknown> {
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

function appendEvent(card: WorkboardCardRecord, event: Record<string, unknown>): Record<string, unknown>[] {
  const existing = Array.isArray(card.events) ? (card.events as Record<string, unknown>[]) : [];
  return [...existing, event];
}

function interruptedInternalRun(card: WorkboardCardRecord): boolean {
  if (card.status !== "running" || asRecord(card.metadata)?.archivedAt !== undefined) return false;
  const execution = asRecord(card.execution);
  if (!execution || typeof execution.runId !== "string" || !/^run_[a-f0-9]{12}$/.test(execution.runId)) return false;
  if (isDirectWorkflowCard(card)) return false;
  return executionOwnerExited(execution);
}

function blockInterruptedRun(card: WorkboardCardRecord, at: number): WorkboardCardRecord {
  const error = "The card was interrupted before its result was recorded. Review its session before retrying.";
  return {
    ...card, status: "blocked", updatedAt: nextRevision(card.updatedAt, at),
    execution: { ...asRecord(card.execution), finishedAt: at, error },
    metadata: mergeMetadata(card.metadata, { automation: { summary: error } }),
    events: appendEvent(card, { kind: "moved", fromStatus: "running", toStatus: "blocked", at }),
  };
}

async function recoverBoardCards(
  boardsDir: string,
  boardId: string,
  now: () => number,
  withBoard: BoardTx,
  advance?: () => void,
): Promise<HostReply<WorkboardCardRecord[]>> {
  const file = boardFilePath(boardsDir, boardId);
  const pending = pendingCompletions.get(file);
  let released = false;
  let failure: string[] | undefined;
  for (const [id, finish] of pending ?? []) {
    const completion = await finish();
    if (!completion.ok) {
      failure ??= completion.errors;
      continue;
    }
    pending?.delete(id);
    released ||= completion.value;
  }
  if (pending?.size === 0 && pendingCompletions.get(file) === pending) pendingCompletions.delete(file);
  if (released) advance?.();
  if (failure) return refused(`Could not record finished card: ${failure.join("; ")}`);
  const scanned = await readBoardCardsFile(boardsDir, boardId);
  if (!scanned.some(interruptedInternalRun)) return { ok: true, value: scanned };
  return withBoard(boardId, async (cards) => {
    const at = now();
    const recovered = cards.map((card) => interruptedInternalRun(card) ? blockInterruptedRun(card, at) : card);
    return { result: { ok: true, value: recovered }, save: recovered };
  });
}

/** Awaits all currently running (and auto-chained) internal board card executions. */
export async function drainInternalBoardRuns(boardId?: string): Promise<void> {
  while (true) {
    const pending = [...inFlightRuns.values()]
      .filter((entry) => boardId === undefined || entry.boardId === boardId)
      .map((entry) => entry.promise);
    if (pending.length === 0) return;
    await Promise.allSettled(pending);
  }
}

type BoardTx = <T>(
  boardId: string,
  fn: (cards: WorkboardCardRecord[]) => Promise<{ result: HostReply<T>; save?: WorkboardCardRecord[] }>,
) => Promise<HostReply<T>>;

function applyCardMutation(
  withBoard: BoardTx,
  locateCard: (cardId: string) => Promise<{ boardId: string; card: WorkboardCardRecord } | undefined>,
  id: string,
  expectedUpdatedAt: number | undefined,
  mutate: (card: WorkboardCardRecord, boardId: string) => WorkboardCardRecord,
): Promise<HostReply<void>> {
  return locateCard(id).then((found) => {
    if (!found) return refused(`Card ${id} was not found on the internal board.`);
    return withBoard(found.boardId, async (cards) => {
      const idx = cards.findIndex((card) => card.id === id);
      if (idx === -1) return { result: refused(`Card ${id} was not found on the internal board.`) };
      const card = cards[idx]!;
      if (expectedUpdatedAt !== undefined && card.updatedAt !== expectedUpdatedAt) {
        return { result: refused(`Card ${id} changed since revision ${expectedUpdatedAt}; refresh and retry.`) };
      }
      const next = [...cards];
      next[idx] = mutate(card, found.boardId);
      return { result: { ok: true, value: undefined }, save: next };
    });
  });
}

async function runInternalCard(
  ctx: BoardAdapterContext,
  boardsDir: string,
  withBoard: BoardTx,
  now: () => number,
  dispatchBoard: (boardId: string) => Promise<unknown>,
  job: { boardId: string; cardId: string; agentId: string; bareKey: string; prompt: string; runId: string },
): Promise<void> {
  const { boardId, cardId, agentId, bareKey, prompt, runId } = job;
  let outcome: { ok: true; text: string } | { ok: false; error: string };
  try {
    const res = await ctx.run([
      "agent", "--agent", agentId, "--session-key", bareKey,
      "--message", prompt, "--json", "--timeout", String(DEFAULT_CARD_TIMEOUT_SECONDS),
    ]);
    const reply = extractAgentReply(res, `card ${cardId} (${agentId})`);
    outcome = "error" in reply ? { ok: false, error: reply.error } : { ok: true, text: reply.text };
  } catch (error) {
    outcome = { ok: false, error: formatErrorMessage(error) };
  }
  const at = now();
  let finalOutcome: typeof outcome | undefined;
  const finish = () => withBoard(boardId, async (cards) => {
    const idx = cards.findIndex((card) => card.id === cardId);
    if (idx === -1) return { result: { ok: true, value: false } };
    const card = cards[idx]!;
    if (card.status !== "running" || asRecord(card.execution)?.runId !== runId) {
      return { result: { ok: true, value: false } };
    }
    const execution = asRecord(card.execution) ?? {};
    const startedAt = typeof execution.startedAt === "number" ? execution.startedAt : 0;
    const missing = outcome.ok ? missingRequiredOutputs(card, startedAt) : [];
    const unread = outcome.ok ? missingHandoffInputs(card) : [];
    finalOutcome ??= unread.length
      ? { ok: false as const, error: `Read required handoff input(s) with squad_handoff: ${unread.join(", ")}.` }
      : missing.length
      ? { ok: false as const, error: `Missing required handoff output(s): ${missing.join(", ")}. Publish them with squad_handoff (action="write").` }
      : outcome;
    const fromStatus = typeof card.status === "string" ? card.status : "running";
    const toStatus = finalOutcome.ok ? (await isWorktreeCard(card, ctx.manifest) ? "review" : "done") : "blocked";
    const summary = clipSummary(finalOutcome.ok ? finalOutcome.text : finalOutcome.error);
    const updated: WorkboardCardRecord = {
      ...card, status: toStatus, updatedAt: nextRevision(card.updatedAt, at),
      ...(toStatus === "done" ? { completedAt: at } : {}),
      execution: { ...execution, runId, finishedAt: at, ...(finalOutcome.ok ? {} : { error: finalOutcome.error }) },
      metadata: mergeMetadata(card.metadata, { automation: { summary } }),
      events: appendEvent({ ...card, events: appendEvent(card, { kind: "moved", fromStatus, toStatus, at }) }, { kind: finalOutcome.ok ? "completed" : "failed", at }),
    };
    const next = [...cards];
    next[idx] = updated;
    return { result: { ok: true, value: toStatus === "done" }, save: next };
  });
  const completion = await finish();
  if (!completion.ok) {
    const file = boardFilePath(boardsDir, boardId);
    const pending = pendingCompletions.get(file) ?? new Map();
    pending.set(runId, finish);
    pendingCompletions.set(file, pending);
  } else if (completion.value) {
    await dispatchBoard(boardId);
  }
}

async function startInternalCard(
  ctx: BoardAdapterContext,
  boardsDir: string,
  withBoard: BoardTx,
  locateCard: (cardId: string) => Promise<{ boardId: string; card: WorkboardCardRecord } | undefined>,
  now: () => number,
  dispatchBoard: (boardId: string) => Promise<unknown>,
  cardId: string,
): Promise<HostReply<void>> {
  const found = await locateCard(cardId);
  if (!found) return refused(`Card ${cardId} was not found on the internal board.`);
  const manifest = ctx.manifest;
  const strict = manifest?.modelRouting === "local-only";
  const checkedAgent = found.card.agentId;
  const sharedWorkflow = manifest && workflowLinkOfCard(found.card)?.squadId === manifest.id &&
    !listFirstClassMembers(manifest).some((member) => member.id === checkedAgent);
  let verifiedAgent: string | undefined;
  if (manifest && (strict || sharedWorkflow) && typeof checkedAgent === "string" && QUEUED_STATUSES.has(String(found.card.status)) && !isApprovalHeld(found.card)) {
    try {
      // Resolve the live route at dispatch, including when a parent releases this card later.
      const { verifyLocalCardRoute, verifySharedRunnerRoute } = await import("../squad/routing/model-routing.js");
      const hostConfig = ctx.readHostConfig?.() ?? ctx.hostConfig;
      if (sharedWorkflow) {
        await verifySharedRunnerRoute(manifest, checkedAgent, ctx.squadForMember?.(checkedAgent), { run: ctx.run, hostConfig, callGateway: ctx.callGateway });
      } else {
        await verifyLocalCardRoute(manifest, found.card, ctx.run, hostConfig, ctx.callGateway, ctx.squadForMember);
      }
      verifiedAgent = checkedAgent;
    } catch (error) {
      return refused(formatErrorMessage(error));
    }
  }
  let launch: { boardId: string; cardId: string; agentId: string; bareKey: string; prompt: string; runId: string } | undefined;
  const started = await withBoard(found.boardId, async (cards) => {
    const idx = cards.findIndex((card) => card.id === cardId);
    if (idx === -1) return { result: refused(`Card ${cardId} was not found on the internal board.`) };
    const card = cards[idx]!;
    if (asRecord(card.metadata)?.archivedAt !== undefined) return { result: refused(`Card ${cardId} is archived.`) };
    if (isDirectWorkflowCard(card)) return { result: refused(`Card ${cardId} is managed by its Direct workflow run.`) };
    if (isApprovalHeld(card)) return { result: refused(`Card ${cardId} is held for approval.`) };
    if (!QUEUED_STATUSES.has(String(card.status))) return { result: refused(`Card ${cardId} is ${String(card.status)} and cannot be started.`) };
    const byId = new Map(cards.map((entry) => [String(entry.id), entry]));
    const waiting = cardParents(card).filter((parentId) => byId.get(parentId)?.status !== "done");
    if (waiting.length > 0) return { result: refused(`Card ${cardId} waits on parent card(s): ${waiting.join(", ")}.`) };
    const agentId = typeof card.agentId === "string" ? card.agentId.trim() : "";
    if (!agentId) return { result: refused(`Card ${cardId} has no assigned agentId.`) };
    if ((strict || sharedWorkflow) && verifiedAgent !== agentId) {
      return { result: refused(`Card ${cardId} changed before its runner was verified. Refresh and retry.`) };
    }
    if (ctx.canStartCard && QUEUED_STATUSES.has(String(card.status)) && !isApprovalHeld(card)) {
      const check = await ctx.canStartCard(card);
      if (!check.ok) return { result: refused(check.reason) };
    }
    const at = now();
    const runId = `run_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const bareKey = `clawsquads:${found.boardId}:card:${cardId}`;
    const sessionKey = `agent:${agentId}:${bareKey}`;
    const meta = asRecord(card.metadata) ?? {};
    const updated: WorkboardCardRecord = {
      ...card, status: "running", startedAt: at, updatedAt: nextRevision(card.updatedAt, at),
      sessionKey, execution: { sessionKey, runId, startedAt: at, ...executionOwner },
      metadata: { ...meta, attempts: Array.isArray(meta.attempts) ? [...meta.attempts, { startedAt: at, runId }] : [{ startedAt: at, runId }] },
      events: appendEvent(card, { kind: "moved", fromStatus: typeof card.status === "string" ? card.status : "todo", toStatus: "running", at }),
    };
    const next = [...cards];
    next[idx] = updated;
    launch = { boardId: found.boardId, cardId, agentId, bareKey, prompt: formatCardPrompt(updated, cards), runId };
    return { result: { ok: true, value: undefined }, save: next };
  });
  if (!started.ok || !launch) return started;
  const key = `${boardsDir}\0${found.boardId}\0${cardId}`;
  const promise = runInternalCard(ctx, boardsDir, withBoard, now, dispatchBoard, launch).finally(() => {
    if (inFlightRuns.get(key)?.promise === promise) inFlightRuns.delete(key);
  });
  inFlightRuns.set(key, { boardId: found.boardId, boardsDir, promise });
  return { ok: true, value: undefined };
}

async function putInternalAttachment(
  boardsDir: string,
  withBoard: BoardTx,
  locateCard: (cardId: string) => Promise<{ boardId: string; card: WorkboardCardRecord } | undefined>,
  now: () => number,
  input: { cardId: string; fileName: string; contentBase64: string },
): Promise<HostReply<BoardAttachmentRecord>> {
  const nameError = validateAttachmentFileName(input.fileName);
  if (nameError) return refused(nameError);
  const checked = validateTextAttachmentBase64(input.contentBase64);
  if (!checked.ok) return refused(checked.error);
  const found = await locateCard(input.cardId);
  if (!found) return refused(`Card ${input.cardId} was not found on the internal board.`);
  const record: BoardAttachmentRecord = {
    id: `att_${randomUUID().replace(/-/g, "").slice(0, 24)}`,
    cardId: input.cardId,
    fileName: input.fileName,
    byteSize: checked.byteSize,
    createdAt: now(),
    sha256: checked.sha256,
  };
  try {
    await saveInternalAttachment(boardsDir, record, input.contentBase64);
  } catch (error) {
    return refused(formatErrorMessage(error));
  }
  let outcome: HostReply<BoardAttachmentRecord>;
  try {
    outcome = await withBoard(found.boardId, async (cards) => {
      const idx = cards.findIndex((card) => card.id === input.cardId);
      if (idx === -1) return { result: refused(`Card ${input.cardId} was not found on the internal board.`) };
      const card = cards[idx]!;
      const meta = asRecord(card.metadata) ?? {};
      const attachments = Array.isArray(meta.attachments) ? [...meta.attachments, record] : [record];
      const next = [...cards];
      next[idx] = { ...card, updatedAt: nextRevision(card.updatedAt, record.createdAt), metadata: { ...meta, attachments } };
      return { result: { ok: true, value: record }, save: next };
    });
  } catch (error) {
    await removeInternalAttachment(boardsDir, record.id);
    throw error;
  }
  if (!outcome.ok) await removeInternalAttachment(boardsDir, record.id);
  return outcome;
}

function buildNewCard(spec: SquadCardSpec, at: number): WorkboardCardRecord {
  const cardId = `card_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const parents = [...(spec.parents ?? [])];
  const status = spec.status ?? "todo";
  return {
    id: cardId, boardId: spec.boardId, title: spec.title,
    ...(spec.notes !== undefined ? { notes: spec.notes } : {}),
    status, priority: spec.priority, agentId: spec.agentId, labels: [...(spec.labels ?? [])], parents,
    createdAt: at, updatedAt: nextRevision(undefined, at),
    events: [{ kind: "created", toStatus: status, at }],
    metadata: {
      links: parents.map((targetCardId) => ({ type: "parent", targetCardId })),
      attempts: [],
      automation: {
        boardId: spec.boardId,
        ...(spec.idempotencyKey ? { idempotencyKey: spec.idempotencyKey } : {}),
        ...(spec.workspace ? { workspace: spec.workspace } : {}),
        ...(spec.handoffInputs?.length ? { requiredInputs: spec.handoffInputs } : {}),
        ...(spec.handoffOutputs?.text.length ? { requiredOutputs: spec.handoffOutputs.text } : {}),
        ...(spec.handoffOutputs?.references.length ? { requiredReferences: spec.handoffOutputs.references } : {}),
      },
    },
  };
}

function createBoardCardLocator(boardsDir: string) {
  const cardBoards = new Map<string, string>();
  const indexCards = (boardId: string, cards: readonly WorkboardCardRecord[]) => {
    for (const card of cards) if (typeof card.id === "string") cardBoards.set(card.id, boardId);
  };
  const locateCard = async (cardId: string) => {
    const cachedBoard = cardBoards.get(cardId);
    if (cachedBoard) {
      const hit = (await readBoardCardsFile(boardsDir, cachedBoard).catch(() => undefined))?.find((c) => c.id === cardId);
      if (hit) return { boardId: cachedBoard, card: hit };
      cardBoards.delete(cardId);
    }
    for (const boardId of await listBoardIdsOnDisk(boardsDir)) {
      if (boardId === cachedBoard) continue;
      const cards = await readBoardCardsFile(boardsDir, boardId);
      indexCards(boardId, cards);
      const hit = cards.find((c) => c.id === cardId);
      if (hit) return { boardId, card: hit };
    }
    return undefined;
  };
  return { cardBoards, indexCards, locateCard };
}

export function createInternalBoardPort(ctx: BoardAdapterContext): WorkboardPort {
  const boardsDir = ctx.stateDir ?? defaultBoardsDir();
  const now = ctx.now ?? Date.now;
  async function withBoardFileLock<T>(file: string, change: () => Promise<T>): Promise<T> {
    await fs.mkdir(boardsDir, { recursive: true, mode: OWNER_ONLY.dirMode });
    return withWriteLock(file, change);
  }

  const withBoard: BoardTx = async (boardId, fn) => {
    if (!validBoardId(boardId)) return refused(`Invalid internal board id: ${JSON.stringify(boardId)}`);
    try {
      const committed = await withBoardFileLock(boardFilePath(boardsDir, boardId), async () => {
        const cards = await readBoardCardsFile(boardsDir, boardId);
        const { result, save } = await fn(cards);
        if (save) await writeBoardCardsFile(boardsDir, boardId, save);
        return { result, save, cards };
      });
      if (committed.save) signalWrite(ctx.run, boardId, committed.cards, committed.save);
      return committed.result;
    } catch (error) {
      return refused(formatErrorMessage(error));
    }
  };

  const { cardBoards, indexCards, locateCard } = createBoardCardLocator(boardsDir);

  const readRecoverableCards = (boardId: string, advance = true) => recoverBoardCards(
    boardsDir, boardId, now, withBoard, advance ? () => { void port.dispatch(boardId); } : undefined,
  );

  const port: WorkboardPort = {
    async listBoards() {
      try {
        const index = await readJson<Record<string, WorkboardBoardRecord>>(boardsIndexPath(boardsDir), {});
        const out = new Map<string, WorkboardBoardRecord>();
        for (const [id, record] of Object.entries(index)) {
          if (asRecord(record)) out.set(id, { id, ...record });
        }
        for (const boardId of await listBoardIdsOnDisk(boardsDir)) {
          if (!out.has(boardId)) out.set(boardId, { id: boardId });
        }
        return { ok: true, value: [...out.values()] };
      } catch (error) {
        return refused(formatErrorMessage(error));
      }
    },

    async upsertBoard(spec: BoardUpsertSpec) {
      if (!validBoardId(spec.id)) return refused(`Invalid internal board id: ${JSON.stringify(spec.id)}`);
      const file = boardsIndexPath(boardsDir);
      try {
        return await withBoardFileLock(file, async () => {
          const index = await readJson<Record<string, WorkboardBoardRecord>>(file, {});
          const nextBoard: WorkboardBoardRecord = { ...(asRecord(index[spec.id]) ?? {}), ...spec, updatedAt: now() };
          index[spec.id] = nextBoard;
          await atomicWrite(file, `${JSON.stringify(index, null, 2)}\n`, OWNER_ONLY);
          return { ok: true as const, value: nextBoard };
        });
      } catch (error) {
        return refused(formatErrorMessage(error));
      }
    },

    async listCards(boardId, options) {
      if (!validBoardId(boardId)) return refused(`Invalid internal board id: ${JSON.stringify(boardId)}`);
      try {
        const recovered = await readRecoverableCards(boardId);
        if (!recovered.ok) return recovered;
        const cards = recovered.value;
        indexCards(boardId, cards);
        return {
          ok: true,
          value: options?.includeArchived === false
            ? cards.filter((card) => asRecord(card.metadata)?.archivedAt === undefined)
            : cards,
        };
      } catch (error) {
        return refused(formatErrorMessage(error));
      }
    },

    async showCard(cardId) {
      try {
        const found = await locateCard(cardId);
        if (!found) return refused(`Card ${cardId} was not found on the internal board.`);
        if (!pendingCompletions.has(boardFilePath(boardsDir, found.boardId)) &&
            !interruptedInternalRun(found.card)) return { ok: true, value: found.card };
        const recovered = await readRecoverableCards(found.boardId);
        if (!recovered.ok) return recovered;
        const card = recovered.value.find((entry) => entry.id === cardId);
        return card ? { ok: true, value: card } : refused(`Card ${cardId} was not found on the internal board.`);
      } catch (error) {
        return refused(formatErrorMessage(error));
      }
    },

    createCard: (spec: SquadCardSpec) =>
      withBoard(spec.boardId, async (cards) => {
        if (spec.idempotencyKey) {
          const existing = cards.find((card) => {
            const meta = asRecord(card.metadata);
            return meta?.archivedAt === undefined && asRecord(meta?.automation)?.idempotencyKey === spec.idempotencyKey;
          });
          if (existing && typeof existing.id === "string") return { result: { ok: true, value: { cardId: existing.id } } };
        }
        const card = buildNewCard(spec, now());
        cardBoards.set(String(card.id), spec.boardId);
        return { result: { ok: true, value: { cardId: String(card.id) } }, save: [...cards, card] };
      }),

    async moveCard({ id, status, expectedUpdatedAt }) {
      let dispatchBoardId: string | undefined;
      const res = await applyCardMutation(withBoard, locateCard, id, expectedUpdatedAt, (card, boardId) => {
        const at = now();
        const fromStatus = typeof card.status === "string" ? card.status : undefined;
        if (status === "done" && fromStatus !== "done") dispatchBoardId = boardId;
        return {
          ...card, status, updatedAt: nextRevision(card.updatedAt, at),
          ...(status === "done" ? { completedAt: at } : {}),
          events: appendEvent(card, { kind: "moved", ...(fromStatus ? { fromStatus } : {}), toStatus: status, at }),
        };
      });
      if (res.ok && dispatchBoardId) await port.dispatch(dispatchBoardId);
      return res;
    },

    updateCard: ({ id, patch, expectedUpdatedAt }) =>
      applyCardMutation(withBoard, locateCard, id, expectedUpdatedAt, (card) => {
        const at = now();
        const fromStatus = typeof card.status === "string" ? card.status : undefined;
        const nextStatus = typeof patch.status === "string" ? patch.status : fromStatus;
        return {
          ...card, ...patch,
          ...(Array.isArray(patch.labels) ? { labels: [...patch.labels] } : card.labels !== undefined ? { labels: card.labels } : {}),
          ...(patch.metadata !== undefined ? { metadata: mergeMetadata(card.metadata, patch.metadata) } : {}),
          updatedAt: nextRevision(card.updatedAt, at),
          ...(nextStatus === "done" && card.completedAt === undefined ? { completedAt: at } : {}),
          events: nextStatus !== fromStatus
            ? appendEvent(card, { kind: "moved", ...(fromStatus ? { fromStatus } : {}), toStatus: nextStatus, at })
            : (Array.isArray(card.events) ? card.events : []),
        };
      }),

    archiveCard: ({ id, expectedUpdatedAt }) =>
      applyCardMutation(withBoard, locateCard, id, expectedUpdatedAt, (card) => {
        const at = now();
        return {
          ...card, updatedAt: nextRevision(card.updatedAt, at),
          metadata: mergeMetadata(card.metadata, { archivedAt: at }),
          events: appendEvent(card, { kind: "archived", at }),
        };
      }),

    startCard: (cardId) =>
      startInternalCard(ctx, boardsDir, withBoard, locateCard, now, (id) => port.dispatch(id), cardId),

    async dispatch(boardId): Promise<HostReply<WorkboardDispatchReply>> {
      if (!validBoardId(boardId)) return refused(`Invalid internal board id: ${JSON.stringify(boardId)}`);
      try {
        const all = await readRecoverableCards(boardId, false);
        if (!all.ok) return all;
        const byId = new Map(all.value.map((card) => [String(card.id), card]));
        const ready = all.value.filter((card) =>
          asRecord(card.metadata)?.archivedAt === undefined &&
          QUEUED_STATUSES.has(String(card.status)) && !isApprovalHeld(card) && !isDirectWorkflowCard(card) &&
          cardParents(card).every((parentId) => byId.get(parentId)?.status === "done"),
        );
        const started: string[] = [];
        const startFailures: Array<{ cardId: string; error: string }> = [];
        for (const card of ready) {
          const res = await port.startCard(String(card.id));
          if (res.ok) started.push(String(card.id));
          else startFailures.push({ cardId: String(card.id), error: res.errors.join("; ") });
        }
        return { ok: true, value: { started, startFailures } };
      } catch (error) { return refused(formatErrorMessage(error)); }
    },

    putAttachment: (input) => putInternalAttachment(boardsDir, withBoard, locateCard, now, input),

    async getAttachment(id: string) {
      try {
        const loaded = await loadInternalAttachment(boardsDir, id);
        return loaded ? { ok: true, value: loaded } : refused(`Attachment ${id} was not found on the internal board.`);
      } catch (error) { return refused(formatErrorMessage(error)); }
    },
  };
  return port;
}
