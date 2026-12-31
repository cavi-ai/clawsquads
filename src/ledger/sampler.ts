// Ledger sampler: turns finished Workboard cards into recorded runs, and a member's installed
// claw + skill state into a stamp — the two write paths into the squad ledger (./store.js).
//
// `sampleCards` sits on the live-data poll path, so a bad card must never blank out the rest of
// the batch. Failed writes are retried after a backoff. Each call samples at
// most MAX_SAMPLES_PER_CALL cards from local hook totals. The rest wait for the next poll. One
// sampler lives for the whole gateway process (register.ts creates it once), which is what makes
// the backoff and the once-per-process stamp below hold across polls.
// `stampMembers` is not polled — it runs on `clawsquads up` success, on `clawsquads ledger stamp`,
// and once per gateway start through `stampOncePerProcess` — so it is allowed to throw when the CLI
// cannot run at all; a member whose `skills list` or a single skill's info/hash fails still gets a
// stamp, just with that skill unhashed.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { createHash } from "node:crypto";
import { usageModelKey } from "./model-key.js";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { runStartedAt, workboardExecution } from "../host/host-port.js";
import { commandErrorMessage, type ClawCommandRunner } from "../runners/claws-add-runner.js";
import { parseJsonOutput } from "../cli/cli-output.js";
import { listFirstClassMembers, type SquadManifest } from "../manifest/squad-manifest.js";
import { authorizedSharedIds, type SquadRegistry } from "../squad/squad-registry.js";
import { backingAgentId } from "../profiles/ephemeral/ephemeral-backing.js";
import { dedupeBoardCards } from "../workflow/workflow-card-link.js";
import { readSquadStamp } from "./squad-stamp.js";
import type { SessionUsage } from "./ledger-types.js";
import type { Ledger, LedgerRun, SkillStamp } from "./store.js";

/** A card that finished (`done`/`review`/`blocked`) with a session key, kept for the ledger sampler. */
export type FinishedCard = { id: string; agentId: string; status: string; sessionKey: string; runId?: string; startedAt?: number; completedAt?: number; model?: string };
/** Card status -> the run outcome it becomes. Anything else (including `running`) is skipped. */
const CARD_OUTCOME: Record<string, "completed" | "failed"> = {
  done: "completed",
  review: "completed",
  blocked: "failed",
};

/** `deferred` counts finished cards left for a later poll by the per-call cap. */
export type SampleCardsResult = { runs: number; sampledNow: number; deferred: number; errors: string[] };

/** Bound writes when catching up on a long board history. */
const MAX_SAMPLES_PER_CALL = 20;
/** Delay retries after a failed card write. */
const RETRY_FAILED_AFTER_MS = 60 * 60 * 1000;

export type LedgerSamplerDeps = {
  registry?: Pick<SquadRegistry, "byMember">;
  run: ClawCommandRunner;
  store: Ledger;
  now: () => number;
  /** Reads a SKILL.md file's bytes for hashing. */
  readFile: (path: string) => Promise<Buffer | string>;
  /** One member's skills with their files; listed through the CLI when absent. */
  skillFiles?: (agentId: string) => Promise<{ name: string; source?: string; filePath?: string }[]>;
};

function sha256Hex(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

type UsageSession = {
  model?: unknown;
  modelProvider?: unknown;
  usage?: {
    totalTokens?: unknown;
    input?: unknown;
    output?: unknown;
    totalCost?: unknown;
    missingCostEntries?: unknown;
    durationMs?: unknown;
    toolUsage?: { totalCalls?: unknown };
  };
};

function jsonFrom<T>(result: { stdout: string; stderr: string }): T | undefined {
  return parseJsonOutput<T>(result.stdout) ?? parseJsonOutput<T>(result.stderr);
}

type ListedSkill = { name: string; source?: string; filePath?: string };

/**
 * Sums the card's agent runs already recorded by the `llm_output`/`agent_end` hooks
 * (./hooks.js) into one `runs` row — tokens and duration, never cost. No CLI spawn: token usage
 * comes from the ledger, not from polling `sessions.usage`. Cost is filled in later, on demand,
 * by `backfillCardCost`.
 */
function sampleOneCard(store: Ledger, now: () => number, boardId: string, card: FinishedCard, usage?: SessionUsage, prior?: LedgerRun): LedgerRun {
  const inputTokens = Math.max(usage?.inputTokens ?? 0, prior?.inputTokens ?? 0);
  const outputTokens = Math.max(usage?.outputTokens ?? 0, prior?.outputTokens ?? 0);
  const tokens = Math.max(usage?.tokens ?? 0, prior?.tokens ?? 0);
  const toolCalls = usage?.toolCalls ?? prior?.toolCalls;
  const resolvedDurationMs =
    usage?.durationMs ??
    prior?.durationMs ??
    (card.completedAt !== undefined && card.startedAt !== undefined
      ? card.completedAt - card.startedAt
      : undefined);
  const stampId = prior?.stampId ?? store.latestStamp(card.agentId, card.startedAt ?? card.completedAt)?.id;
  const resolvedModel = usage?.model ?? card.model ?? prior?.model;
  return {
    cardId: card.id,
    member: card.agentId,
    sessionKey: card.sessionKey,
    boardId,
    status: CARD_OUTCOME[card.status]!,
    ...(card.runId !== undefined ? { runId: card.runId } : {}),
    ...(resolvedModel !== undefined ? { model: resolvedModel } : {}),
    ...(card.startedAt !== undefined ? { startedAt: card.startedAt } : {}),
    ...(card.completedAt !== undefined ? { completedAt: card.completedAt } : {}),
    ...(resolvedDurationMs !== undefined ? { durationMs: resolvedDurationMs } : {}),
    tokens,
    ...(inputTokens ? { inputTokens } : {}),
    ...(outputTokens ? { outputTokens } : {}),
    // Cost needs the host's `sessions.usage`, which the live path does not poll; it
    // stays null (and `missingCost` true) until `clawsquads ledger backfill` fills it in.
    cost: prior?.cost ?? null,
    missingCost: prior?.missingCost ?? true,
    ...(toolCalls !== undefined ? { toolCalls } : {}),
    ...(stampId !== undefined ? { stampId } : {}),
    sampledAt: prior?.sampledAt ?? now(),
  };
}

/**
 * Queries `sessions.usage` on demand for `clawsquads ledger backfill` to fill in a run's cost.
 * Preserves whatever token counts the ledger hooks already recorded for the card.
 */
async function backfillCardCostWith(deps: Pick<LedgerSamplerDeps, "run" | "store" | "now">, boardId: string, card: FinishedCard): Promise<void> {
  const { run, store, now } = deps;
  const result = await run([
    "gateway",
    "call",
    "sessions.usage",
    "--params",
    JSON.stringify({ key: card.sessionKey, range: "all" }),
    "--json",
  ]);
  if (result.code !== 0) {
    throw new Error(commandErrorMessage(result));
  }
  const parsed = jsonFrom<{ sessions?: UsageSession[] }>(result);
  const session = parsed?.sessions?.[0];
  const usage = session?.usage;
  if (!usage) {
    throw new Error(`sessions.usage: no usage for ${card.sessionKey}`);
  }
  const missing = typeof usage.missingCostEntries === "number" ? usage.missingCostEntries : 0;
  const existing = store.getRun(card.id);
  const durationMs =
    existing?.durationMs ??
    (typeof usage.durationMs === "number"
      ? usage.durationMs
      : card.completedAt !== undefined && card.startedAt !== undefined
        ? card.completedAt - card.startedAt
        : undefined);
  const stampId = existing?.stampId ?? store.latestStamp(card.agentId, card.startedAt ?? card.completedAt)?.id;
  const sessionModel = typeof session?.model === "string" ? session.model : undefined;
  const provider = typeof session?.modelProvider === "string" ? session.modelProvider : undefined;
  const model = existing?.model && existing.model !== sessionModel
    ? existing.model
    : usageModelKey(sessionModel, provider) ?? card.model;
  const run_: LedgerRun = {
    cardId: card.id,
    member: card.agentId,
    sessionKey: card.sessionKey,
    boardId,
    status: CARD_OUTCOME[card.status] ?? existing?.status ?? "completed",
    ...(card.runId !== undefined ? { runId: card.runId } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(card.startedAt !== undefined ? { startedAt: card.startedAt } : {}),
    ...(card.completedAt !== undefined ? { completedAt: card.completedAt } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    tokens: typeof usage.totalTokens === "number"
      ? Math.max(existing?.tokens ?? 0, usage.totalTokens)
      : (existing?.tokens ?? 0),
    ...(existing?.inputTokens !== undefined
      ? { inputTokens: existing.inputTokens }
      : typeof usage.input === "number"
        ? { inputTokens: usage.input }
        : {}),
    ...(existing?.outputTokens !== undefined
      ? { outputTokens: existing.outputTokens }
      : typeof usage.output === "number"
        ? { outputTokens: usage.output }
        : {}),
    cost: missing > 0 ? null : typeof usage.totalCost === "number" ? usage.totalCost : null,
    missingCost: missing > 0 || typeof usage.totalCost !== "number",
    ...(existing?.toolCalls !== undefined
      ? { toolCalls: existing.toolCalls }
      : typeof usage.toolUsage?.totalCalls === "number"
        ? { toolCalls: usage.toolUsage.totalCalls }
        : {}),
    ...(stampId !== undefined ? { stampId } : {}),
    sampledAt: now(),
  };
  store.recordRun(run_);
}

/**
 * One run of `stampMembers` shares what a skill's file hash cannot differ on between members: a
 * bundled/managed/extra skill is the same file for every agent, so its `skills info` answers once
 * (keyed `source/name`); the directory a source keeps its skills in is learned from that first answer,
 * and the rest of that source's skills are read straight from `<dir>/<name>/SKILL.md`. Only a skill
 * that sits in an agent's own workspace, or whose file is not where its source's directory says, is
 * asked per member.
 */
function createSkillHasher(run: ClawCommandRunner, readFile: LedgerSamplerDeps["readFile"]) {
  const byKey = new Map<string, Promise<string | null>>();
  const dirBySource = new Map<string, string>();

  async function viaFile(filePath: string): Promise<string | null> {
    try {
      return sha256Hex(await readFile(filePath));
    } catch {
      return null;
    }
  }

  async function viaInfo(memberId: string, skill: ListedSkill): Promise<string | null> {
    try {
      const info = await run(["skills", "info", skill.name, "--json", "--agent", memberId]);
      if (info.code !== 0) return null;
      const parsed = jsonFrom<{ filePath?: unknown }>(info);
      if (!parsed || typeof parsed.filePath !== "string") return null;
      if (skill.source && path.basename(path.dirname(parsed.filePath)) === skill.name && !dirBySource.has(skill.source)) {
        dirBySource.set(skill.source, path.dirname(path.dirname(parsed.filePath)));
      }
      return sha256Hex(await readFile(parsed.filePath));
    } catch {
      return null;
    }
  }

  async function viaSourceDir(skill: ListedSkill): Promise<string | null> {
    const dir = skill.source ? dirBySource.get(skill.source) : undefined;
    if (!dir) return null;
    try {
      return sha256Hex(await readFile(path.join(dir, skill.name, "SKILL.md")));
    } catch {
      return null;
    }
  }

  return (memberId: string, skill: ListedSkill): Promise<string | null> => {
    const shared = skill.source !== undefined && !/workspace/i.test(skill.source);
    const defaultKey = shared ? `source\0${skill.source}\0${skill.name}` : `member\0${memberId}\0${skill.name}`;
    const key = skill.filePath ? `file\0${skill.filePath}` : defaultKey;
    const known = byKey.get(key);
    if (known) return known;
    const pending = skill.filePath
      ? viaFile(skill.filePath)
      : (async () => (shared ? await viaSourceDir(skill) : null) ?? (await viaInfo(memberId, skill)))();
    byKey.set(key, pending);
    return pending;
  };
}

async function listSkillsViaCli(run: ClawCommandRunner, memberId: string): Promise<ListedSkill[]> {
  const listed = await run(["skills", "list", "--json", "--agent", memberId]);
  if (listed.code !== 0) return [];
  const parsed = jsonFrom<{ skills?: Array<{ name?: unknown; source?: unknown }> }>(listed);
  return (parsed?.skills ?? []).flatMap((s) =>
    typeof s.name === "string" ? [{ name: s.name, ...(typeof s.source === "string" ? { source: s.source } : {}) }] : [],
  );
}

async function collectSkillStamps(deps: Pick<LedgerSamplerDeps, "run" | "skillFiles">, memberId: string, hashSkill: ReturnType<typeof createSkillHasher>): Promise<SkillStamp[]> {
  // A member whose skills cannot be listed is stamped with none.
  const skills: ListedSkill[] = deps.skillFiles
    ? await deps.skillFiles(memberId).catch(() => [])
    : await listSkillsViaCli(deps.run, memberId);
  const stamps: SkillStamp[] = [];
  for (const skill of skills) {
    stamps.push({ name: skill.name, sha256: await hashSkill(memberId, skill) });
  }
  return stamps;
}

/** Synchronously records finished board cards into the ledger when audits run without panel polling. */
export function sampleFinishedBoardCards(
  manifest: SquadManifest,
  store: Ledger,
  boardCards: readonly Record<string, unknown>[],
  now: () => number,
  registry?: Pick<SquadRegistry, "byMember">,
  extraMemberIds?: ReadonlySet<string>,
): number {
  if (store.unavailable) return 0;
  const memberIds = new Set([
    ...listFirstClassMembers(manifest).map((m) => m.id),
    ...(registry ? authorizedSharedIds(registry, manifest) : []),
    ...manifest.ephemerals.flatMap((e) => [e.id, backingAgentId(manifest.id, e.id)]),
    ...(extraMemberIds ?? []),
  ]);
  const finishedById = new Map<string, FinishedCard>();
  for (const raw of dedupeBoardCards(boardCards)) {
    const meta = raw.metadata && typeof raw.metadata === "object" ? (raw.metadata as Record<string, unknown>) : undefined;
    const auto = meta?.automation && typeof meta.automation === "object" ? (meta.automation as Record<string, unknown>) : undefined;
    const boardId = auto?.boardId;
    const rawBoardId = raw.boardId;
    if ((boardId !== undefined && boardId !== manifest.id) || (rawBoardId !== undefined && rawBoardId !== manifest.id)) continue;
    const id = typeof raw.id === "string" ? raw.id : undefined;
    const agentId = typeof raw.agentId === "string" ? raw.agentId : undefined;
    const status = typeof raw.status === "string" ? raw.status : undefined;
    if (!id || !agentId || !status || !CARD_OUTCOME[status] || !memberIds.has(agentId)) continue;
    const { sessionKey, runId } = workboardExecution(raw);
    if (typeof sessionKey !== "string" || !sessionKey.trim()) continue;
    const startedAt = runStartedAt(raw);
    const execution = raw.execution && typeof raw.execution === "object" ? (raw.execution as Record<string, unknown>) : undefined;
    finishedById.set(id, {
      id,
      agentId,
      status,
      sessionKey,
      ...(typeof runId === "string" ? { runId } : {}),
      ...(startedAt !== undefined ? { startedAt } : {}),
      ...(typeof raw.completedAt === "number" ? { completedAt: raw.completedAt } : {}),
      ...(typeof execution?.model === "string" ? { model: execution.model } : {}),
    });
  }
  const finished = [...finishedById.values()];
  if (!finished.length) return 0;
  const recorded = new Map(store.listRuns({ cardIds: finished.map((card) => card.id) }).map((row) => [row.cardId, row]));
  const totals = store.usageBySession([...new Set(finished.map((card) => card.sessionKey))]);
  const samples: LedgerRun[] = [];
  for (const card of finished) {
    const existing = recorded.get(card.id);
    const usage = totals.get(card.sessionKey);
    const sameRun = existing && existing.member === card.agentId &&
      existing.boardId === manifest.id &&
      (existing.sessionKey === undefined || existing.sessionKey === card.sessionKey) &&
      existing.status === CARD_OUTCOME[card.status] && existing.runId === card.runId &&
      existing.completedAt === card.completedAt;
    if (sameRun && existing.startedAt === card.startedAt && (!usage || (
      usage.tokens <= existing.tokens && usage.inputTokens <= (existing.inputTokens ?? 0) &&
      usage.outputTokens <= (existing.outputTokens ?? 0) && (usage.toolCalls === undefined || usage.toolCalls === existing.toolCalls) &&
      (usage.model === undefined || usage.model === existing.model) &&
      (usage.durationMs === undefined || usage.durationMs === existing.durationMs)
    ))) continue;
    samples.push(sampleOneCard(store, now, manifest.id, card, usage, sameRun ? existing : undefined));
  }
  if (!samples.length) return 0;
  const failures = store.recordSamples(samples);
  return samples.length - failures.size;
}

/** Ledger sampling and stamping over an injected CLI runner and store. */
export function createLedgerSampler(deps: LedgerSamplerDeps) {
  const { run, store, now, readFile } = deps;
  /** Squad and card id -> last failed sample. */
  const failedAt = new Map<string, number>();
  const inFlight = new Map<string, { batch: FinishedCard[]; pending: Promise<SampleCardsResult> }>();
  const squadStamps = new Map<string, Promise<string | undefined> | null>();
  /** Squad id -> the parsed manifest its members were last stamped under. */
  const stampedManifests = new Map<string, SquadManifest>();

  function sampleCardsNow(boardId: string, cards: readonly FinishedCard[]): SampleCardsResult {
    if (store.unavailable) {
      return { runs: 0, sampledNow: 0, deferred: 0, errors: [store.unavailable] };
    }
    const recorded = new Map(store.listRuns({ cardIds: cards.map((card) => card.id) }).map((row) => [row.cardId, row]));
    const totals = store.usageBySession([...new Set(cards.map((card) => card.sessionKey))]);
    const errors: string[] = [];
    const samples: LedgerRun[] = [];
    let attempted = 0;
    let deferred = 0;
    for (const card of cards) {
      const existing = recorded.get(card.id);
      const usage = totals.get(card.sessionKey);
      const sameRun = existing && existing.member === card.agentId &&
        existing.boardId === boardId &&
        (existing.sessionKey === undefined || existing.sessionKey === card.sessionKey) &&
        existing.status === CARD_OUTCOME[card.status] && existing.runId === card.runId &&
        existing.completedAt === card.completedAt;
      // agent_end may be followed by late llm_output updates, even after a nonzero sample,
      // but never downgrade totals already reconciled upward by `ledger backfill`.
      if (sameRun && existing.startedAt === card.startedAt && (!usage || (
        usage.tokens <= existing.tokens && usage.inputTokens <= (existing.inputTokens ?? 0) &&
        usage.outputTokens <= (existing.outputTokens ?? 0) && (usage.toolCalls === undefined || usage.toolCalls === existing.toolCalls) &&
        (usage.model === undefined || usage.model === existing.model) &&
        (usage.durationMs === undefined || usage.durationMs === existing.durationMs)
      ))) continue;
      const failureKey = `${boardId}\0${card.id}`;
      const lastFailure = failedAt.get(failureKey);
      if (lastFailure !== undefined && now() - lastFailure < RETRY_FAILED_AFTER_MS) {
        continue;
      }
      if (attempted >= MAX_SAMPLES_PER_CALL) {
        deferred += 1;
        continue;
      }
      attempted += 1;
      try {
        samples.push(sampleOneCard(store, now, boardId, card, usage, sameRun ? existing : undefined));
        failedAt.delete(failureKey);
      } catch (error) {
        failedAt.set(failureKey, now());
        errors.push(`${card.id}: ${formatErrorMessage(error)}`);
      }
    }
    const failures = store.recordSamples(samples);
    for (const [id, error] of failures) {
      failedAt.set(`${boardId}\0${id}`, now());
      errors.push(`${id}: ${formatErrorMessage(error)}`);
    }
    return { runs: store.countRuns(), sampledNow: samples.length - failures.size, deferred, errors };
  }

  /**
   * Samples every card of a standing member that finished (`done`/`review`/`blocked`) and has not
   * already been fully recorded — at most MAX_SAMPLES_PER_CALL per call, skipping cards that failed
   * within the last hour. Only overlapping polls with the same squad and snapshots share work.
   */
  function sampleCards(manifest: SquadManifest, cards: readonly FinishedCard[]): Promise<SampleCardsResult> {
    const memberIds = new Set([
      ...listFirstClassMembers(manifest).map((m) => m.id),
      ...(deps.registry ? authorizedSharedIds(deps.registry, manifest) : []),
      ...manifest.ephemerals.flatMap((e) => [e.id, backingAgentId(manifest.id, e.id)]),
    ]);
    const eligible = new Map<string, FinishedCard>();
    for (const card of cards) {
      if (CARD_OUTCOME[card.status] && memberIds.has(card.agentId) && card.sessionKey) eligible.set(card.id, { ...card });
    }
    const batch = [...eligible.values()];
    const boardId = manifest.id;
    const previous = inFlight.get(boardId);
    if (previous && isDeepStrictEqual(previous.batch, batch)) return previous.pending;
    const pending = Promise.resolve().then(() => {
      if (inFlight.get(boardId)?.batch === batch) inFlight.delete(boardId);
      return sampleCardsNow(boardId, batch);
    });
    inFlight.set(boardId, { batch, pending });
    return pending;
  }

  async function stampMembers(manifest: SquadManifest, manifestPath?: string): Promise<Record<string, string>> {
    const ids: Record<string, string> = {};
    if (store.unavailable) return ids;
    const squad = manifestPath ? (await readSquadStamp(manifestPath))?.squad : undefined;
    const hashSkill = createSkillHasher(run, readFile);
    for (const member of listFirstClassMembers(manifest)) {
      const skills = await collectSkillStamps(deps, member.id, hashSkill);
      const stamp = store.recordStamp({ member: member.id, at: now(), skills, ...(squad ? { squad } : {}) });
      ids[member.id] = stamp.id;
    }
    return ids;
  }

  async function stampSquadChange(manifest: SquadManifest, manifestPath: string): Promise<string | undefined> {
    if (store.unavailable) return undefined;
    const revision = await readSquadStamp(manifestPath);
    if (!revision) return undefined;
    const { squad, changedAt } = revision;
    const observedAt = now();
    let stamped = 0;
    for (const member of listFirstClassMembers(manifest)) {
      const latest = store.latestStamp(member.id);
      if (!latest || (latest.squad?.digest === squad.digest && latest.squad.rev === squad.rev)) continue;
      // A hand edit can bring back an old digest and timestamp. Use the observation time then.
      const at = changedAt > latest.at && changedAt <= observedAt ? changedAt : observedAt;
      store.recordStamp({ member: member.id, at, skills: latest.skills, squad });
      stamped += 1;
    }
    return stamped ? `stamped ${stamped} member(s) at version ${squad.version}` : undefined;
  }

  function stampOncePerProcess(manifest: SquadManifest, manifestPath?: string): Promise<string | undefined> | undefined {
    const previous = squadStamps.get(manifest.id);
    if (previous) return previous;
    const failed = (error: unknown): string => `stamp failed: ${formatErrorMessage(error)}`;
    let pending: Promise<string | undefined>;
    if (previous === undefined) {
      pending = stampMembers(manifest, manifestPath).then((ids) => `stamped ${Object.keys(ids).length} member(s)`, failed);
    } else if (manifestPath && stampedManifests.get(manifest.id) !== manifest) {
      pending = stampSquadChange(manifest, manifestPath).catch(failed);
    } else {
      return undefined;
    }
    stampedManifests.set(manifest.id, manifest);
    const tracked = pending.finally(() => squadStamps.set(manifest.id, null));
    squadStamps.set(manifest.id, tracked);
    return tracked;
  }

  return {
    sampleCards,
    stampMembers,
    stampOncePerProcess,
    backfillCardCost: (boardId: string, card: FinishedCard) => backfillCardCostWith(deps, boardId, card),
  };
}

export type LedgerSampler = ReturnType<typeof createLedgerSampler>;
