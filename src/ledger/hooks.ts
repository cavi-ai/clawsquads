// Wires token usage from the host's own hooks into the squad ledger.
//
// `llm_output` fires once per model call and carries that call's token usage; `agent_end` fires
// once per agent run and carries success/duration but no usage. Neither event carries a full run
// summary on its own, so a per-(sessionKey, runId) accumulator in memory sums `llm_output` usage
// across calls until `agent_end` closes the run out and flushes one row to the ledger. A run whose
// last `llm_output` is older than `staleAfterMs` (the host never sent `agent_end`, e.g. a crashed
// or killed run) is dropped rather than kept forever; `agent_end` for a dropped run still records a
// zero-usage row rather than being silently lost.
//
// The host does not guarantee `llm_output` before `agent_end` for the same run: `agent_end` can
// land milliseconds before the run's only `llm_output`, which would then create an accumulator that
// never flushes. A short `closed` record per just-ended run lets that late usage patch the row.
//
// Both handlers must never throw: a plugin hook that throws can abort the turn it is observing, and
// a squad ledger with no opinion is not grounds to break anything.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import type { OpenClawPluginApi } from "../../api.js";
import type { WorkboardSessionBoardLookup } from "../host/host-port.js";
import type { SquadManifest } from "../manifest/squad-manifest.js";
import { lookupNativeWorkboardBoard, memberSessionSquad } from "../squad/squad-registry.js";
import type { Ledger, LedgerAgentRun } from "./store.js";
import { UNKNOWN_MODEL, usageModelKey } from "./model-key.js";

type ToolCompletion = (ctx: { agentId?: string; sessionKey?: string }) => void | Promise<void>;

export type LedgerHooksDeps = {
  store: Ledger;
  /** Standing-member check: a non-null manifest means the agent is a squad member worth ledgering. */
  memberSquad: (agentId: string) => SquadManifest | null;
  /** Optional lookup by squad id for attributing cross-squad shared service card runs. */
  squadForId?: (squadId: string) => SquadManifest | null;
  squadIds?: () => string[];
  workboardSessionBoard?: WorkboardSessionBoardLookup;
  sessionLane?: (sessionKey: string | undefined, agentId: string) => { squadId: string; profileId: string } | undefined;
  registerToolCompletion?: (observer: ToolCompletion) => void;
  now: () => number;
  /** How long an accumulator survives with no new `llm_output` before it is dropped. Default 24h. */
  staleAfterMs?: number;
};

type Accumulator = {
  member: string;
  sessionKey?: string;
  model?: string;
  provider?: string;
  startedAt: number;
  input: number;
  output: number;
  total?: number;
  calls: number;
  lastAt: number;
};

/** Each run has one model slot. Multiple endpoints cannot claim one another's tokens. */
function recordCall(
  run: Pick<LedgerAgentRun, "calls" | "model" | "provider">,
  event: { model: string; provider: string; resolvedRef?: string },
) {
  // Only strip a prefix if the host explicitly identified the entire value as its resolved key.
  const provider = event.provider;
  const model = event.resolvedRef && event.resolvedRef === event.model && event.model.startsWith(`${provider}/`)
    ? event.model.slice(provider.length + 1)
    : event.model;
  if (run.calls && usageModelKey(run.model, run.provider) !== usageModelKey(model, provider)) {
    run.model = UNKNOWN_MODEL;
    delete run.provider;
  } else {
    run.model = model;
    run.provider = provider;
  }
  run.calls += 1;
}

/** A run that has not ended: its finished model calls and their tokens, the tool it last started, when it last moved and, while a model call is open, when that call began. */
export type RunActivity = { member: string; sessionKey: string; startedAt: number; lastAt: number; calls: number; tokens: number; tools: number; tool?: string; toolAt?: number; thinkingSince?: number };

type RunAttribution = { squadId: string; profileId?: string };
type LiveRun = RunActivity & { attribution: RunAttribution; completedTools: number };

/** A just-flushed run, kept briefly so a trailing `llm_output` that lands after its `agent_end`
 * patches the row instead of creating a never-flushed accumulator. */
type ClosedRun = {
  run: LedgerAgentRun;
  lastAt: number;
  sessionId?: string;
};

type HookAgentContext = {
  agentId?: string;
  sessionKey?: string;
  runId?: string;
  modelId?: string;
  modelProviderId?: string;
};

const DEFAULT_STALE_AFTER_MS = 24 * 60 * 60 * 1000;
const LATE_OUTPUT_GRACE_MS = 5_000;

export function normalizeUsageTokens(usage: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; total?: number } | undefined): {
  input: number;
  output: number;
  total: number;
} {
  const input = (usage?.input ?? 0) + (usage?.cacheRead ?? 0) + (usage?.cacheWrite ?? 0);
  const output = usage?.output ?? 0;
  return { input, output, total: Math.max(usage?.total ?? 0, input + output) };
}

function accumulatorKey(ctx: HookAgentContext, runId = ctx.runId): string {
  return `${ctx.sessionKey ?? ""}|${runId ?? ""}`;
}

function attributeRun(
  deps: LedgerHooksDeps, member: string, sessionKey: string | undefined, live?: LiveRun,
): RunAttribution | undefined | Promise<RunAttribution | undefined> {
  const lane = deps.sessionLane?.(sessionKey, member);
  if (lane) return lane;
  if (live?.member === member) return live.attribution;
  const squad = deps.memberSquad(member);
  if (!squad) return undefined;
  const resolve = (nativeBoard?: string | null): RunAttribution | undefined => {
    const active = memberSessionSquad(squad, member, sessionKey, deps, nativeBoard);
    return active ? { squadId: active.id } : undefined;
  };
  const board = lookupNativeWorkboardBoard(sessionKey, deps.workboardSessionBoard);
  return board ? board.then(resolve, () => undefined) : resolve();
}

/** A run-less key would match every later run-less output exactly and bypass the late-output
 * grace window, so only keys naming a run are remembered; run-less output goes through the window. */
function rememberClosedRun(closed: Map<string, ClosedRun>, key: string, entry: ClosedRun): void {
  if (!key.endsWith("|")) closed.set(key, entry);
}

function sweepStale(state: {
  acc: Map<string, Accumulator>; closed: Map<string, ClosedRun>; lastClosedBySession: Map<string, ClosedRun>; live: Map<string, LiveRun>;
}, before: number): void {
  for (const [key, value] of state.acc) if (value.lastAt < before) state.acc.delete(key);
  for (const [key, value] of state.closed) {
    if (value.lastAt >= before) continue;
    state.closed.delete(key);
    const session = value.run.sessionKey;
    if (session && state.lastClosedBySession.get(session) === value) state.lastClosedBySession.delete(session);
  }
  for (const [key, value] of state.live) if (value.lastAt < before) state.live.delete(key);
}

/**
 * Binds `llm_output` (accumulate usage) and `agent_end` (flush one `agent_runs` row) so the ledger
 * learns token usage from the host's own hooks.
 */
export function registerLedgerHooks(api: OpenClawPluginApi, deps: LedgerHooksDeps): { inFlight(): RunActivity[] } {
  const acc = new Map<string, Accumulator>();
  const closed = new Map<string, ClosedRun>();
  const lastClosedBySession = new Map<string, ClosedRun>();
  const live = new Map<string, LiveRun>();
  const staleAfterMs = deps.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
  const rememberClosed = (key: string, entry: ClosedRun): void => rememberClosedRun(closed, key, entry);
  const sweep = (now: number): void => sweepStale({ acc, closed, lastClosedBySession, live }, now - staleAfterMs);

  const beat = (member: string, sessionKey: string | undefined, now: number, attribution: RunAttribution): LiveRun | undefined => {
    if (!sessionKey) return undefined;
    const run = live.get(sessionKey) ?? {
      member, sessionKey, startedAt: now, lastAt: now, calls: 0, tokens: 0, tools: 0, completedTools: 0, attribution,
    };
    if (attribution.profileId) run.attribution = attribution;
    run.lastAt = now;
    live.set(sessionKey, run);
    return run;
  };

  api.on("llm_input", async (_event, ctx) => {
    const member = ctx.agentId;
    if (!member) return;
    const pending = attributeRun(deps, member, ctx.sessionKey);
    const attribution = pending instanceof Promise ? await pending : pending;
    if (!attribution) return;
    const now = deps.now();
    sweep(now);
    const run = beat(member, ctx.sessionKey, now, attribution);
    if (run) run.thinkingSince = now;
  });

  api.on("llm_output", async (event, ctx) => {
    try {
      const member = ctx.agentId;
      if (!member) return;
      const now = deps.now();
      sweep(now);
      // The host can report an attempt ID on model output. Fall back to the session only until
      // the next turn starts. An exact run ID still permits a late output during a new turn.
      const outputKey = accumulatorKey(ctx, event.runId);
      const key = accumulatorKey(ctx, ctx.runId ?? event.runId);
      const session = ctx.sessionKey;
      const pending = attributeRun(deps, member, session, session ? live.get(session) : undefined);
      const attribution = pending instanceof Promise ? await pending : pending;
      const exact = closed.get(outputKey) ?? closed.get(key);
      const fallback = session && !live.has(session) ? lastClosedBySession.get(session) : undefined;
      const candidateRunId = event.runId ?? ctx.runId;
      // An unfamiliar attempt ID needs the host session identity before it can use the grace window.
      const canUseFallback = fallback &&
        now - fallback.lastAt <= LATE_OUTPUT_GRACE_MS &&
        (event.sessionId ? !fallback.sessionId || fallback.sessionId === event.sessionId : !candidateRunId);
      const closedEntry = exact ?? (canUseFallback ? fallback : undefined);
      if (closedEntry?.run.member === member) {
        // agent_end already flushed this run; this llm_output arrived late (observed on a real
        // Workboard-dispatched run, not just a theoretical race) and still belongs to it.
        const tokens = normalizeUsageTokens(event.usage);
        const updated: LedgerAgentRun = {
          ...closedEntry.run,
          inputTokens: closedEntry.run.inputTokens + tokens.input,
          outputTokens: closedEntry.run.outputTokens + tokens.output,
          tokens: closedEntry.run.tokens + tokens.total,
        };
        recordCall(updated, event);
        deps.store.recordAgentRun(updated);
        closedEntry.run = updated;
        closedEntry.lastAt = now;
        rememberClosed(outputKey, closedEntry);
        rememberClosed(key, closedEntry);
        return;
      }
      if (!attribution) return;
      const tokens = normalizeUsageTokens(event.usage);
      const run = beat(member, session, now, attribution);
      if (run) {
        run.calls += 1;
        run.tokens += tokens.total;
        delete run.thinkingSince;
      }
      const current: Accumulator = acc.get(key) ?? {
        member,
        ...(ctx.sessionKey !== undefined ? { sessionKey: ctx.sessionKey } : {}),
        startedAt: now,
        input: 0,
        output: 0,
        total: 0,
        calls: 0,
        lastAt: now,
      };
      current.input += tokens.input;
      current.output += tokens.output;
      current.total = (current.total ?? 0) + tokens.total;
      recordCall(current, event);
      current.lastAt = now;
      acc.set(key, current);
    } catch (error) {
      api.logger.warn(
        `clawsquads ledger: llm_output hook failed: ${formatErrorMessage(error)}`,
      );
    }
  });

  api.on("before_tool_call", (event, ctx) => {
    const run = ctx?.sessionKey ? live.get(ctx.sessionKey) : undefined;
    if (run) {
      run.tools += 1;
      run.tool = event.toolName;
      run.toolAt = run.lastAt = deps.now();
    }
    return undefined;
  }, { priority: -20 });

  const observeToolCompletion: ToolCompletion = (ctx) => {
    const { agentId, sessionKey } = ctx;
    if (!agentId || !sessionKey) return;
    const complete = (attribution: RunAttribution | undefined) => {
      if (!attribution) return;
      const now = deps.now();
      sweep(now);
      const active = beat(agentId, sessionKey, now, attribution);
      if (active) active.completedTools += 1;
    };
    const pending = attributeRun(deps, agentId, sessionKey, live.get(sessionKey));
    return pending instanceof Promise ? pending.then(complete) : complete(pending);
  };
  if (deps.registerToolCompletion) deps.registerToolCompletion(observeToolCompletion);
  else api.on("after_tool_call", (_event, ctx) => observeToolCompletion(ctx));

  api.on("agent_end", async (event, ctx) => {
    try {
      const member = ctx.agentId;
      if (!member) return;
      const activity = ctx.sessionKey ? live.get(ctx.sessionKey) : undefined;
      const pending = attributeRun(deps, member, ctx.sessionKey, activity);
      const attribution = pending instanceof Promise ? await pending : pending;
      if (!attribution) return;
      const now = deps.now();
      if (ctx.sessionKey) live.delete(ctx.sessionKey);
      const key = accumulatorKey(ctx, ctx.runId ?? event.runId);
      let matchedKey = key;
      let current = acc.get(key);
      if (!current && ctx.sessionKey) {
        // The host's llm_output and agent_end events for one run can carry different runIds
        // (e.g. different attempt objects within the same run); fall back to the one live
        // accumulator for this session key, since Workboard runs one session per card.
        for (const [candidateKey, value] of acc) {
          if (value.member === member && value.sessionKey === ctx.sessionKey) {
            matchedKey = candidateKey;
            current = value;
            break;
          }
        }
      }
      acc.delete(matchedKey);
      const model = current?.model ?? ctx.modelId;
      const provider = current?.model ? current.provider : ctx.modelProviderId;
      const run: LedgerAgentRun = {
        runId: event.runId ?? ctx.runId ?? `${key}:${now}`,
        member,
        ...attribution,
        ...(ctx.sessionKey !== undefined ? { sessionKey: ctx.sessionKey } : {}),
        ...(model !== undefined ? { model } : {}),
        ...(provider !== undefined ? { provider } : {}),
        startedAt: current?.startedAt ?? now,
        endedAt: now,
        ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
        success: event.success,
        ...(event.error !== undefined ? { error: event.error } : {}),
        inputTokens: current?.input ?? 0,
        outputTokens: current?.output ?? 0,
        tokens: current?.total ?? ((current?.input ?? 0) + (current?.output ?? 0)),
        calls: current?.calls ?? 0,
        ...(ctx.sessionKey ? { toolCalls: activity?.completedTools ?? 0 } : {}),
      };
      deps.store.recordAgentRun(run);
      const closedEntry = { run, lastAt: now, sessionId: ctx.sessionId };
      rememberClosed(accumulatorKey(ctx, run.runId), closedEntry);
      if (ctx.runId) rememberClosed(key, closedEntry);
      if (current) rememberClosed(matchedKey, closedEntry);
      if (run.sessionKey) lastClosedBySession.set(run.sessionKey, closedEntry);
    } catch (error) {
      api.logger.warn(
        `clawsquads ledger: agent_end hook failed: ${formatErrorMessage(error)}`,
      );
    }
  });

  return {
    inFlight: () => [...live.values()].map(({ attribution: _attribution, completedTools: _completedTools, ...run }) => run),
  };
}
