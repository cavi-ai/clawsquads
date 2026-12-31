// Workboard uses the gateway SDK when registered, and the CLI for command-line callers.
import { isDeepStrictEqual } from "node:util";
import { isGatewayClientRequestError } from "openclaw/plugin-sdk/gateway-runtime";
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";

import { parseJsonArrayOutput, parseJsonOutput } from "../cli/cli-output.js";
import { commandErrorMessage, type ClawCommandResult, type ClawCommandRunner } from "../runners/claws-add-runner.js";
import type { GatewayRpcCaller, GatewayRpcScopes } from "../runners/gateway-rpc.js";
import type { BoardUpsertSpec } from "../workboard/board-spec.js";
import type { SquadCardSpec } from "../workboard/card-spec.js";
import { asRecord, fail, type Failure } from "../values.js";

/** `refused`: the host turned the call down. `unreadable`: it answered with nothing this port can read. */
export type HostReply<T> = { ok: true; value: T } | (Failure & { kind: "refused" | "unreadable" });

export type WorkboardCardRecord = Record<string, unknown>;
/** Workboard's cardSessionKey and cardRunId prefer the card's own association over its execution. */
export function workboardExecution(card: WorkboardCardRecord) {
  const execution = card.execution as { sessionKey?: unknown; runId?: unknown } | undefined;
  return { sessionKey: card.sessionKey ?? execution?.sessionKey, runId: card.runId ?? execution?.runId };
}

export function workboardDirWorkspacePath(card: WorkboardCardRecord): string | undefined {
  const automation = asRecord(asRecord(card.metadata)?.automation);
  const workspace = asRecord(automation?.workspace);
  return workspace?.kind === "dir" && typeof workspace.path === "string" ? workspace.path : undefined;
}

/** Workboard retains the first start on retries and can clear the execution on failure. */
export function runStartedAt(card: WorkboardCardRecord): number | undefined {
  let latest: number | undefined;
  function include(at: unknown) {
    if (typeof at === "number" && Number.isSafeInteger(at) && at >= 0 && (latest === undefined || at > latest)) latest = at;
  }
  const metadata = asRecord(card.metadata);
  include(card.startedAt);
  include(asRecord(card.execution)?.startedAt);
  include(asRecord(metadata?.claim)?.claimedAt);
  if (Array.isArray(metadata?.attempts)) {
    for (const attempt of metadata.attempts) include(asRecord(attempt)?.startedAt);
  }
  if (Array.isArray(card.events)) {
    for (const event of card.events) {
      if (event?.kind === "moved" && event.fromStatus !== "running" && event.toStatus === "running") include(event.at);
    }
  }
  return latest;
}

export type WorkboardBoardRecord = Record<string, unknown>;
export type WorkboardDispatchReply = { started?: unknown[]; startFailures?: unknown[] };
/** With `expectedUpdatedAt` the host refuses the change when the card has moved on since that revision. */
export type WorkboardCardMove = { id: string; status: string; expectedUpdatedAt?: number };
export type WorkboardCardUpdate = { id: string; patch: Record<string, unknown>; expectedUpdatedAt?: number };

export type BoardAttachmentRecord = { id: string; cardId: string; fileName: string; byteSize: number; createdAt: number; sha256?: string };
export type BoardAttachmentContent = { attachment: BoardAttachmentRecord; contentBase64: string };

export type WorkboardPort = {
  /** With snapshot, skip recovery side effects. The gateway list always includes archived cards. */
  listCards(boardId: string, options?: { includeArchived?: boolean; share?: boolean; snapshot?: boolean }): Promise<HostReply<WorkboardCardRecord[]>>;
  showCard(cardId: string): Promise<HostReply<WorkboardCardRecord>>;
  /** One pass over ready cards under the gateway's restricted workspace authority. */
  dispatch(boardId: string): Promise<HostReply<WorkboardDispatchReply>>;
  moveCard(move: WorkboardCardMove): Promise<HostReply<void>>;
  updateCard(update: WorkboardCardUpdate, agentId?: string): Promise<HostReply<void>>;
  /** Takes a card off the live board; the host keeps it among its archived cards. */
  archiveCard(card: { id: string; expectedUpdatedAt?: number }): Promise<HostReply<void>>;
  /** Creates one card. The spec travels as one JSON value, so a title that starts with a dash stays a title. */
  createCard(spec: SquadCardSpec): Promise<HostReply<{ cardId: string }>>;
  /** Starts one exact card. Pass null to require restricted Gateway scopes. */
  startCard(cardId: string, agentId?: string | null): Promise<HostReply<void>>;
  /** Names a board. A board exists from the moment a card names it, so this only sets how it is shown. */
  upsertBoard(spec: BoardUpsertSpec): Promise<HostReply<Record<string, unknown>>>;
  /** Every board the host knows. A board with a card and no name is listed without one. */
  listBoards(): Promise<HostReply<WorkboardBoardRecord[]>>;
  /** Stores a validated text attachment on a card (supported by attachment-capable board adapters). */
  putAttachment?(input: { cardId: string; fileName: string; contentBase64: string }): Promise<HostReply<BoardAttachmentRecord>>;
  /** Reads a stored text attachment by id (supported by attachment-capable board adapters). */
  getAttachment?(id: string): Promise<HostReply<BoardAttachmentContent>>;
};

const DISPATCH_SCOPES: GatewayRpcScopes = ["operator.write", "operator.read"];
const UNRESTRICTED_SCOPES: GatewayRpcScopes = ["operator.admin", "operator.write", "operator.read"];

export type WorkboardPortOptions = {
  /** Exact operations for these assignees may use unrestricted workspace authority. */
  unrestrictedAgentIds?: ReadonlySet<string>;
};

// Shared budget for the restricted pass and its exact-card starts.
const DISPATCH_START_LIMIT = 3;
const RESTRICTED_WORKSPACE_START_ERROR = /target agent is not sandboxed for this restricted Workboard card|target agent workspace is unavailable for restricted dispatch|workspace path is outside the caller's allowed workspaces/i;

const unreadable = (error: string) => ({ ...fail(error), kind: "unreadable" as const });

// The plugin logger writes to stderr and the CLI to stdout, so an answer can be on either stream.
function cardsOf(stream: string): WorkboardCardRecord[] | undefined {
  const reply = parseJsonOutput<{ cards?: unknown }>(stream);
  const cards = reply ? reply.cards : parseJsonArrayOutput(stream);
  // Only an explicit empty list means the board is empty. Treating a notice as one duplicates cards.
  if (!Array.isArray(cards) || !cards.every(card => asRecord(card))) return undefined;
  return cards;
}

function cardOf(stream: string): WorkboardCardRecord | undefined {
  const card = parseJsonOutput<{ card?: unknown }>(stream)?.card;
  return card && typeof card === "object" ? (card as WorkboardCardRecord) : undefined;
}

const gatewayCallArgv = (method: string, params: unknown): string[] => ["gateway", "call", method, "--params", JSON.stringify(params), "--json"];

/** The create call: the only route that takes `parents`, `idempotencyKey`, `workspace` and `status`. */
function createCardParams(spec: SquadCardSpec) {
  return {
    title: spec.title,
    agentId: spec.agentId,
    boardId: spec.boardId,
    priority: spec.priority,
    ...(spec.notes ? { notes: spec.notes } : {}),
    ...(spec.labels?.length ? { labels: spec.labels } : {}),
    ...(spec.parents?.length ? { parents: spec.parents } : {}),
    ...(spec.idempotencyKey ? { idempotencyKey: spec.idempotencyKey } : {}),
    ...(spec.workspace ? { workspace: spec.workspace } : {}),
    ...(spec.status ? { status: spec.status } : {}),
  };
}

export function workboardCreateCardCallArgs(spec: SquadCardSpec): string[] {
  return gatewayCallArgv("workboard.cards.create", createCardParams(spec));
}

export function workboardStartCardCallArgs(cardId: string): string[] {
  return gatewayCallArgv("workboard.cards.start", { id: cardId });
}

export function workboardUpsertBoardArgs(spec: BoardUpsertSpec): string[] {
  return gatewayCallArgv("workboard.boards.upsert", spec);
}

/** The new card's id from the create answer: a top-level id, cardId, or nested card.id. */
export function parseCardId(output: string): string | undefined {
  const parsed = parseJsonOutput<{ id?: unknown; cardId?: unknown; card?: { id?: unknown } }>(output);
  if (!parsed) {
    return undefined;
  }
  for (const candidate of [parsed.id, parsed.cardId, parsed.card?.id]) {
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim();
    }
  }
  return undefined;
}

export function cliWorkboardPort(run: ClawCommandRunner): WorkboardPort {
  const refused = (result: ClawCommandResult) => ({ ...fail(commandErrorMessage(result)), kind: "refused" as const });
  const done = async (argv: string[]): Promise<HostReply<void>> => {
    const result = await run(argv);
    return result.code === 0 ? { ok: true, value: undefined } : refused(result);
  };
  const gatewayCall = (method: string, params: unknown) => done(gatewayCallArgv(method, params));
  return {
    async listCards(boardId, options) {
      const result = await run(["workboard", "list", "--board", boardId, ...(options?.includeArchived ? ["--include-archived"] : []), "--json"]);
      if (result.code !== 0) return refused(result);
      const cards = cardsOf(result.stdout) ?? cardsOf(result.stderr);
      return cards ? { ok: true, value: cards } : unreadable("workboard list returned no readable card list");
    },
    async showCard(cardId) {
      const result = await run(["workboard", "show", cardId, "--json"]);
      if (result.code !== 0) return refused(result);
      const card = cardOf(result.stdout) ?? cardOf(result.stderr);
      return card ? { ok: true, value: card } : unreadable("workboard show returned no card");
    },
    async dispatch(boardId) {
      const result = await run(["workboard", "dispatch", "--board", boardId, "--json"]);
      if (result.code !== 0) return refused(result);
      return { ok: true, value: parseJsonOutput<WorkboardDispatchReply>(result.stdout) ?? parseJsonOutput<WorkboardDispatchReply>(result.stderr) ?? {} };
    },
    moveCard: ({ id, status, expectedUpdatedAt }) =>
      expectedUpdatedAt === undefined
        ? done(["workboard", "move", id, "--status", status, "--json"])
        : gatewayCall("workboard.cards.move", { id, status, expectedUpdatedAt }),
    updateCard: ({ id, patch, expectedUpdatedAt }) =>
      gatewayCall("workboard.cards.update", { id, ...(expectedUpdatedAt !== undefined ? { expectedUpdatedAt } : {}), patch }),
    async archiveCard({ id, expectedUpdatedAt }) {
      const result = await gatewayCall("workboard.cards.archive", { id, archived: true, ...(expectedUpdatedAt !== undefined ? { expectedUpdatedAt } : {}) });
      return result.ok ? result : { ...result, kind: "unreadable" };
    },
    async createCard(spec) {
      const result = await run(workboardCreateCardCallArgs(spec));
      if (result.code === 124) return unreadable(commandErrorMessage(result));
      if (result.code !== 0) return refused(result);
      const cardId = parseCardId(result.stdout) ?? parseCardId(result.stderr);
      return cardId ? { ok: true, value: { cardId } } : unreadable("workboard.cards.create succeeded but reported no card id");
    },
    startCard: async (cardId, agentId) => agentId === null
      ? { ...fail("A restricted Workboard start requires a scoped Gateway connection."), kind: "refused" }
      : done(workboardStartCardCallArgs(cardId)),
    async upsertBoard(spec) {
      const result = await run(workboardUpsertBoardArgs(spec));
      if (result.code !== 0) return refused(result);
      const board = (parseJsonOutput<{ board?: unknown }>(result.stdout) ?? parseJsonOutput<{ board?: unknown }>(result.stderr))?.board;
      if (!board || typeof board !== "object" || Array.isArray(board)) return unreadable("workboard.boards.upsert succeeded but reported no board");
      return { ok: true, value: board as Record<string, unknown> };
    },
    async listBoards() {
      const result = await run(["gateway", "call", "workboard.boards.list", "--json"]);
      if (result.code !== 0) return refused(result);
      const reply = parseJsonOutput<{ boards?: WorkboardBoardRecord[] }>(result.stdout) ?? parseJsonOutput<{ boards?: WorkboardBoardRecord[] }>(result.stderr);
      return reply ? { ok: true, value: reply.boards ?? [] } : unreadable("workboard.boards.list returned no JSON");
    },
  };
}

type BoardRevision = { epoch: string; revision: number; boardId?: string; references?: string; sessionKey?: string };
type Page = {
  cards?: WorkboardCardRecord[];
  nextCursor?: { position: number; createdAt: number; id: string };
  revision?: BoardRevision;
  unchanged?: boolean;
};

/** The persisted board for this card and session, or null if the association cannot be verified. */
export type WorkboardSessionBoardLookup = (sessionKey: string, cardId: string) => Promise<string | null>;

/** How long to use conditional reads before requesting the full card again. */
const SESSION_BOARD_TTL_MS = 5 * 60_000;
const SESSION_BOARD_CACHE_MAX = 256;

/** Read the persisted card association because the session key encodes a sanitized board ID. */
export function workboardSessionBoardLookup(call: GatewayRpcCaller, now: () => number = () => performance.now()): WorkboardSessionBoardLookup {
  const verified = new Map<string, { board: string; revision: BoardRevision; at: number }>();
  const pending = new Map<string, Promise<string | null>>();
  const read = async (sessionKey: string, cardId: string, key: string): Promise<string | null> => {
    const hit = verified.get(key);
    const age = hit ? now() - hit.at : Infinity;
    const previous = age >= 0 && age < SESSION_BOARD_TTL_MS ? hit : undefined;
    const readSession = () => call<Page>("workboard.cards.list", {
      sessionKey, ...(previous ? { sinceRevision: previous.revision } : {}),
    }, { timeoutMs: 3_000, fallbackToCli: false });
    try {
      const page = await readSession().catch((error: unknown) => {
        if (isGatewayClientRequestError(error)) throw error;
        return readSession();
      });
      if (page.unchanged && previous && !page.nextCursor && isDeepStrictEqual(page.revision, previous.revision)) {
        return previous.board;
      }
      verified.delete(key);
      const card = page.cards?.[0];
      if (page.unchanged || !card || card.id !== cardId || page.cards?.length !== 1 || page.nextCursor ||
          workboardExecution(card).sessionKey !== sessionKey) return null;
      const boardId = asRecord(asRecord(card.metadata)?.automation)?.boardId;
      const board = typeof boardId === "string" ? boardId : "default";
      const revision = page.revision;
      if (revision?.sessionKey === sessionKey && typeof revision.epoch === "string" && Number.isSafeInteger(revision.revision)) {
        if (verified.size >= SESSION_BOARD_CACHE_MAX) verified.delete(verified.keys().next().value!);
        verified.set(key, { board, revision, at: now() });
      }
      return board;
    } catch {
      verified.delete(key);
      return null;
    }
  };
  return (sessionKey, cardId) => {
    const key = `${sessionKey}\n${cardId}`;
    const inFlight = pending.get(key);
    if (inFlight) return inFlight;
    const next = read(sessionKey, cardId, key).finally(() => pending.delete(key));
    pending.set(key, next);
    return next;
  };
}

type BoardSnapshot = { revision: BoardRevision; cards: WorkboardCardRecord[] };
const boardsByGateway = new WeakMap<GatewayRpcCaller, Map<string, BoardSnapshot>>();
const readsByGateway = new WeakMap<GatewayRpcCaller, Map<string, Promise<WorkboardCardRecord[]>>>();

/** Join simultaneous projections only. A write or an external change separates readers across the change. */
export function invalidateBoardRead(call: GatewayRpcCaller, boardId?: string): void {
  const reads = readsByGateway.get(call);
  if (boardId === undefined) reads?.clear();
  else reads?.delete(boardId);
}

function sharedBoardRead(call: GatewayRpcCaller, boardId: string) {
  let reads = readsByGateway.get(call);
  if (!reads) readsByGateway.set(call, reads = new Map());
  const pending = reads.get(boardId);
  if (pending) return pending;
  const next = listBoardCards(call, boardId).finally(() => {
    if (reads.get(boardId) === next) reads.delete(boardId);
  });
  reads.set(boardId, next);
  return next;
}

/** Only reuse an assembled list after the gateway confirms its entire revision token. */
export async function listBoardCards(call: GatewayRpcCaller, boardId: string): Promise<WorkboardCardRecord[]> {
  let boards = boardsByGateway.get(call);
  if (!boards) boardsByGateway.set(call, boards = new Map());
  const previous = boards.get(boardId);
  let revision: BoardRevision | undefined;
  const cards = new Map<string, WorkboardCardRecord>();
  const cursors = new Set<string>();
  let after: Page["nextCursor"];
  do {
    const page: Page = await call<Page>("workboard.cards.list", {
      boardId, ...(after ? { after } : previous ? { sinceRevision: previous.revision } : {}),
    });
    if (page.unchanged) {
      if (after || !previous || !isDeepStrictEqual(previous.revision, page.revision)) throw new Error("Invalid Workboard revision.");
      return previous.cards;
    }
    if (!after) revision = page.revision;
    else if (!isDeepStrictEqual(revision, page.revision)) throw new Error("Workboard changed while listing cards. Refresh the board.");
    if (!Array.isArray(page.cards)) throw new Error("Workboard returned no card list.");
    for (const card of page.cards) if (typeof card.id === "string") cards.set(card.id, card);
    after = page.nextCursor;
    if (after && (!after.id || !Number.isFinite(after.position) || !Number.isFinite(after.createdAt) || cursors.has(after.id))) {
      throw new Error("Invalid Workboard page cursor.");
    }
    if (after) cursors.add(after.id);
  } while (after);
  const result = [...cards.values()];
  if (revision && typeof revision.epoch === "string" && Number.isSafeInteger(revision.revision) &&
      revision.boardId === boardId && boards.get(boardId) === previous) {
    boards.delete(boardId);
    boards.set(boardId, { revision, cards: result });
    if (boards.size > 32) boards.delete(boards.keys().next().value!);
  }
  return result;
}

function boardMatches(board: WorkboardBoardRecord, spec: BoardUpsertSpec): boolean {
  return Object.entries(spec).every(([key, value]) => key === "orchestration"
    ? (board.orchestration as BoardUpsertSpec["orchestration"])?.defaultAssignee === spec.orchestration?.defaultAssignee
    : isDeepStrictEqual(board[key], value));
}

export function gatewayWorkboardPort(
  callGateway: GatewayRpcCaller,
  rest: WorkboardPort,
  options?: WorkboardPortOptions,
): WorkboardPort {
  const unrestrictedAgentIds = options?.unrestrictedAgentIds;
  const writeOptionsFor = (agentId: unknown) => typeof agentId === "string" && unrestrictedAgentIds?.has(agentId)
    ? { scopes: [...UNRESTRICTED_SCOPES] }
    : undefined;
  const refused = (error: unknown) => ({ ...fail(formatErrorMessage(error)), kind: "refused" as const });
  const change = async (
    method: string,
    params: Record<string, unknown>,
    callOptions?: { scopes?: GatewayRpcScopes },
  ): Promise<HostReply<void>> => {
    try {
      await (callOptions ? callGateway(method, params, callOptions) : callGateway(method, params));
      return { ok: true, value: undefined };
    } catch (error) {
      return isGatewayClientRequestError(error) ? refused(error) : unreadable(formatErrorMessage(error));
    } finally {
      // Move, archive, update and start take a card id only. References can span boards.
      invalidateBoardRead(callGateway);
    }
  };
  const listBoards = async (): Promise<HostReply<WorkboardBoardRecord[]>> => {
    try {
      const { boards } = await callGateway<{ boards: WorkboardBoardRecord[] }>("workboard.boards.list");
      return Array.isArray(boards) ? { ok: true, value: boards } : unreadable("Workboard returned no boards.");
    } catch (error) {
      return refused(error);
    }
  };
  return {
    showCard: rest.showCard,
    listBoards,
    moveCard: (move) => change("workboard.cards.move", move),
    updateCard: (update, agentId) => change("workboard.cards.update", update,
      Object.hasOwn(update.patch, "workspace") ? writeOptionsFor(agentId) : undefined),
    archiveCard: ({ id, expectedUpdatedAt }) => change("workboard.cards.archive", { id, archived: true, ...(expectedUpdatedAt !== undefined ? { expectedUpdatedAt } : {}) }),
    startCard: (id, agentId) => change("workboard.cards.start", { id },
      agentId === null ? { scopes: [...DISPATCH_SCOPES] } : writeOptionsFor(agentId)),
    async createCard(spec) {
      try {
        const params = createCardParams(spec);
        const writeOptions = writeOptionsFor(spec.agentId);
        const { card } = await (writeOptions
          ? callGateway<{ card: { id: string } }>("workboard.cards.create", params, writeOptions)
          : callGateway<{ card: { id: string } }>("workboard.cards.create", params));
        return typeof card?.id === "string" && card.id.trim()
          ? { ok: true, value: { cardId: card.id } }
          : unreadable("workboard.cards.create succeeded but reported no card id");
      } catch (error) {
        // A lost connection can hide a successful creation. Only a server rejection is definitive.
        return isGatewayClientRequestError(error) ? refused(error) : unreadable(formatErrorMessage(error));
      } finally {
        invalidateBoardRead(callGateway, spec.boardId);
      }
    },
    async upsertBoard(spec) {
      try {
        // Re-registering unchanged metadata invalidates all Workboard page caches.
        const current = await listBoards();
        if (!current.ok) return current;
        const existing = current.value.find((board) => board.id === spec.id);
        if (existing && boardMatches(existing, spec)) return { ok: true, value: existing };
        const { board } = await callGateway<{ board: WorkboardBoardRecord }>("workboard.boards.upsert", spec)
          .finally(() => invalidateBoardRead(callGateway));
        return board?.id === spec.id ? { ok: true, value: board } : unreadable("workboard.boards.upsert succeeded but reported no board");
      } catch (error) {
        return refused(error);
      }
    },
    async listCards(boardId, options) {
      try {
        const read = options?.share ? sharedBoardRead : listBoardCards;
        return { ok: true, value: await read(callGateway, boardId) };
      } catch (error) {
        return refused(error);
      }
    },
    async dispatch(boardId) {
      try {
        const scopedStarts = !!unrestrictedAgentIds?.size;
        const method = scopedStarts ? "workboard.cards.dispatchWithOptions" : "workboard.cards.dispatch";
        const params = scopedStarts ? { boardId, maxStarts: DISPATCH_START_LIMIT } : { boardId };
        const value = (await callGateway<WorkboardDispatchReply | undefined>(method, params, { scopes: [...DISPATCH_SCOPES] })) ?? {};
        const started = Array.isArray(value.started) ? [...value.started] : [];
        const failures = value.startFailures;
        if (!scopedStarts || started.length >= DISPATCH_START_LIMIT || !Array.isArray(failures)) return { ok: true, value };

        const candidates = new Map<string, unknown>();
        for (const failure of failures) {
          const { cardId, error } = asRecord(failure) ?? {};
          if (typeof cardId === "string" && typeof error === "string" && RESTRICTED_WORKSPACE_START_ERROR.test(error)) candidates.set(cardId, failure);
        }
        if (!candidates.size) return { ok: true, value };

        // The host chooses ready cards and reports its failures. Only retry exact cards
        // whose current assignee and persisted policy both permit unrestricted access.
        let cards: WorkboardCardRecord[];
        try {
          cards = await listBoardCards(callGateway, boardId);
        } catch {
          return { ok: true, value };
        }
        const ready = new Map(cards.filter((card) => card.status === "ready").map((card) => [card.id, card]));
        const startFailures: unknown[] = [];
        for (const failure of failures) {
          const record = asRecord(failure);
          const cardId = record?.cardId;
          const card = ready.get(cardId);
          const metadata = asRecord(card?.metadata);
          const access = asRecord(asRecord(metadata?.automation)?.workspaceAccess);
          const scopes = writeOptionsFor(card?.agentId);
          if (started.length >= DISPATCH_START_LIMIT || typeof cardId !== "string" || candidates.get(cardId) !== failure ||
            metadata?.archivedAt || access?.unrestricted !== true || !scopes) {
            startFailures.push(failure);
            continue;
          }
          candidates.delete(cardId);
          try {
            await callGateway("workboard.cards.start", { id: cardId }, scopes);
            started.push(cardId);
          } catch (error) {
            startFailures.push({ ...record, error: formatErrorMessage(error) });
          } finally {
            invalidateBoardRead(callGateway);
          }
        }
        return { ok: true, value: { ...value, started, startFailures } };
      } catch (error) {
        return refused(error);
      } finally {
        invalidateBoardRead(callGateway, boardId);
      }
    },
    async putAttachment({ cardId, fileName, contentBase64 }) {
      try {
        const res = await callGateway<{ card?: { metadata?: { attachments?: BoardAttachmentRecord[] } } }>("workboard.cards.attachments.add", { id: cardId, fileName, contentBase64 });
        const attachments = res?.card?.metadata?.attachments;
        const attachment = Array.isArray(attachments)
          ? [...attachments].reverse().find((item) => item?.id && item.fileName === fileName)
          : undefined;
        return attachment
          ? { ok: true, value: attachment }
          : unreadable("workboard.cards.attachments.add succeeded but reported no attachment");
      } catch (error) {
        return refused(error);
      } finally {
        invalidateBoardRead(callGateway);
      }
    },
    async getAttachment(id) {
      try {
        const res = await callGateway<{ attachment?: BoardAttachmentRecord; contentBase64?: unknown }>("workboard.cards.attachments.get", { id }, { timeoutMs: 3000 });
        return res?.attachment?.id && typeof res.contentBase64 === "string"
          ? { ok: true, value: { attachment: res.attachment, contentBase64: res.contentBase64 } }
          : unreadable("workboard.cards.attachments.get returned no readable attachment");
      } catch (error) {
        return refused(error);
      }
    },
  };
}

/** The port for a caller: in-process where a gateway call is given, else a CLI process per call. */
export function workboardPort(run: ClawCommandRunner, callGateway?: GatewayRpcCaller, options?: WorkboardPortOptions): WorkboardPort {
  const cli = cliWorkboardPort(run);
  return callGateway ? gatewayWorkboardPort(callGateway, cli, options) : cli;
}
