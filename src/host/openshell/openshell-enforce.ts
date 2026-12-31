// Applies each member's own OpenShell policy to the sandbox of the session that is about to use it.
import { createHash } from "node:crypto";
import { resolveAgentWorkspaceDir } from "openclaw/plugin-sdk/agent-runtime";
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { buildAgentMainSessionKey, parseAgentSessionKey } from "openclaw/plugin-sdk/routing";

import type { OpenClawPluginApi } from "../../../api.js";
import type { SquadManifest } from "../../manifest/squad-manifest.js";
import { findNativeAgentClaim } from "../../squad/squad-registry.js";
import { isCodeModeExecCall } from "../code-mode.js";
import { agentSandboxMode, agentSandboxScope, hostSandboxFacts, managedUsesOpenShell, openshellPlugin } from "../host-sandbox.js";
import { readSandboxDenials, type GuardEvent } from "./openshell-guard.js";
import { loadOpenClawSandboxSdk } from "./openshell-sandbox-sdk.js";
import {
  applyOpenShellPolicyToSandbox,
  creationPolicyError,
  generateMemberOpenShellPolicy,
  type MemberOpenShellPolicy,
} from "./openshell-policy.js";
import { defaultExec, type ProbeExec } from "../run-readiness.js";
import { asRecord, failureText } from "../../values.js";

/** Tools whose calls run inside the session's sandbox. */
const SANDBOX_TOOL_NAMES = new Set(["exec", "process", "read", "write", "edit", "apply_patch"]);
/** Tools that can open a connection from the sandbox. */
const NETWORK_TOOL_NAMES = new Set(["exec", "process"]);
/** The native backend allows five minutes for cold creation. Operators can override this hook budget. */
export const OPEN_SHELL_START_TIMEOUT_MS = 330_000;
const MAX_SESSIONS = 500;
const MAX_CODE_MODE_CALLS = 1_024;

export type OpenShellAttempt = { command: string; startedAt: number; endedAt: number; policyHash: string };

export type OpenShellEnforcerDeps = {
  listManifests: () => SquadManifest[];
  readHostConfig: () => unknown;
  /** Resolve and start the host's own sandbox for this exact session. */
  resolveRuntime: (agentId: string, sessionKey: string, config: unknown, signal?: AbortSignal) => Promise<string>;
  exec?: ProbeExec;
  logger?: { warn: (m: string) => void };
  observeToolCompletion?: (ctx: { agentId?: string; sessionKey?: string }) => void | Promise<void>;
  /** Stores observed denials after a sandboxed command ends. Repeated log reads may return the same events. */
  recordDenials?: (agentId: string, events: GuardEvent[], attempt?: OpenShellAttempt) => void;
};

export type EnforcementRecord = { agentId: string; sessionKey: string; sandbox: string; policyHash: string; appliedAt: number };
export type EnsureResult = { state: "applied" | "skipped" } | { state: "failed"; error: string };

export type EnforcementFailure = { agentId: string; sessionKey: string; error: string; at: number };
type PendingPolicy = {
  policyHash: string;
  invalidation: AbortController;
  cancelled: AbortController;
  waiters: number;
  result: Promise<EnsureResult>;
};

const UNREACHABLE_GATEWAY_RE = /connection refused|transport error|connect error|no active gateway/i;
const SANDBOX_MISSING_RE = /not found|no such sandbox|does not exist/i;
export const toolAgentId = (agentId: string | undefined, sessionKey: string | undefined): string | undefined =>
  agentId ?? (sessionKey ? parseAgentSessionKey(sessionKey)?.agentId : undefined);

// Only the host's exact, agent-scoped main key is exempt in non-main mode.
// A nested key (subagent, thread, workflow, etc.) cannot designate a main session.
function isHostMainSession(hostConfig: object, agentId: string, sessionKey: string): boolean {
  const raw = asRecord(hostConfig)?.session;
  const session = asRecord(raw);
  if (raw !== undefined && !session) return false;
  if (session?.scope !== undefined && session.scope !== "per-sender") return false;
  const mainKey = session?.mainKey;
  if (mainKey !== undefined && (typeof mainKey !== "string" || !mainKey.trim() || mainKey.includes(":"))) return false;
  return sessionKey === buildAgentMainSessionKey({ agentId, mainKey });
}

function waitForCaller(pending: PendingPolicy, signal: AbortSignal | undefined, aborted: EnsureResult): Promise<EnsureResult> {
  if (signal?.aborted) return Promise.resolve(aborted);
  pending.waiters += 1;
  return new Promise<EnsureResult>((resolve) => {
    let settled = false;
    const finish = (result: EnsureResult, fromAbort: boolean) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      pending.waiters -= 1;
      if (fromAbort && pending.waiters === 0) pending.cancelled.abort();
      resolve(result);
    };
    const onAbort = () => finish(aborted, true);
    signal?.addEventListener("abort", onAbort, { once: true });
    void pending.result.then((result) => finish(signal?.aborted ? aborted : result, false));
  });
}

export function createOpenShellPolicyEnforcer(deps: OpenShellEnforcerDeps): {
  ensureBefore(agentId: string, sessionKey: string, signal?: AbortSignal): Promise<EnsureResult>;
  invalidate(sessionKey?: string): void;
  invalidateAgents(agentIds: readonly string[]): void;
  session(agentId: string, sessionKey: string): Readonly<EnforcementRecord> | undefined;
  status(): EnforcementRecord[];
  failures(): EnforcementFailure[];
} {
  const applied = new Map<string, EnforcementRecord>();
  const inFlight = new Map<string, PendingPolicy>();
  const unapplied = new Map<string, EnforcementFailure>();
  const exec = deps.exec ?? defaultExec;

  function remember<T>(cache: Map<string, T>, sessionKey: string, value: T): void {
    cache.delete(sessionKey);
    cache.set(sessionKey, value);
    if (cache.size > MAX_SESSIONS) cache.delete(cache.keys().next().value!);
  }

  // Registry replaces the manifest object on edit. Compile only the member a call targets.
  type Compiled = { policy: MemberOpenShellPolicy; hash: string; managed: boolean };
  const byRevision = new WeakMap<SquadManifest, Map<string, Compiled>>();
  function find(agentId: string) {
    const claim = findNativeAgentClaim(deps.listManifests(), agentId);
    if (!claim || claim === "ambiguous") return claim;
    const { manifest, member } = claim;
    const index = byRevision.get(manifest) ?? new Map<string, Compiled>();
    let compiled = index.get(agentId);
    if (!compiled) {
      const policy = generateMemberOpenShellPolicy(manifest, member);
      compiled = { policy, hash: createHash("sha256").update(policy.yaml).digest("hex"), managed: !("tier" in member) || member.source !== "host" };
      index.set(agentId, compiled);
      byRevision.set(manifest, index);
    }
    return { manifest, ...compiled };
  }

  function failed(agentId: string, sessionKey: string, error: string): EnsureResult {
    const rawLine = error.split("\n")[0]!;
    const line =
      UNREACHABLE_GATEWAY_RE.test(rawLine) && !/openshell status/i.test(rawLine)
        ? `${rawLine} (run \`openshell status\` to check the active gateway)`
        : rawLine;
    remember(unapplied, sessionKey, { agentId, sessionKey, error: line, at: Date.now() });
    deps.logger?.warn(`clawsquads: OpenShell policy for ${agentId} was not applied: ${line}`);
    return { state: "failed", error: line };
  }

  async function ensureBefore(agentId: string, sessionKey: string, signal?: AbortSignal): Promise<EnsureResult> {
    const aborted: EnsureResult = { state: "failed", error: "the tool call was cancelled" };
    if (signal?.aborted) return aborted;
    const found = find(agentId);
    if (!found) return { state: "skipped" };
    if (found === "ambiguous") {
      invalidate(sessionKey);
      return failed(agentId, sessionKey, `Multiple squad roles claim OpenClaw agent ${agentId}. Choose a unique member or profile id.`);
    }
    const hostConfig = deps.readHostConfig();
    if (!hostConfig || typeof hostConfig !== "object" || Array.isArray(hostConfig)) {
      return found.manifest.sandbox.enabled && found.manifest.sandbox.backend !== "docker"
        ? failed(agentId, sessionKey, "Gateway settings could not be read. Verify this member’s isolation before starting.")
        : { state: "skipped" };
    }
    const facts = hostSandboxFacts(hostConfig, agentId);
    const mode = agentSandboxMode(hostConfig, agentId);
    const required = found.managed && managedUsesOpenShell(found.manifest, hostConfig);
    if (required && (facts.backend !== "openshell" || mode !== "all" ||
        agentSandboxScope(hostConfig, agentId) !== "session")) {
      return failed(agentId, sessionKey, "Expected per-session OpenShell isolation on every turn. Review the squad plan and reapply it.");
    }
    if (facts.backend !== "openshell" || mode === "off") {
      invalidate(sessionKey);
      return { state: "skipped" };
    }
    if (!facts.sandboxed) return failed(agentId, sessionKey, "Unknown OpenShell sandbox mode.");
    const scope = agentSandboxScope(hostConfig, agentId);
    const session = parseAgentSessionKey(sessionKey);
    if ((scope !== "agent" && scope !== "session") || session?.agentId !== agentId ||
        !sessionKey.startsWith(`agent:${agentId}:`) || !session.rest.trim() || sessionKey !== sessionKey.trim()) {
      return failed(agentId, sessionKey, "Cannot bind a role policy to a shared sandbox or an unidentified session.");
    }
    if (!found.managed && mode === "non-main" && isHostMainSession(hostConfig, agentId, sessionKey)) {
      // A main session can still require isolation. Read its current status on every call.
      try {
        const sdk = await loadOpenClawSandboxSdk();
        const resolveStatus = asRecord(sdk)?.resolveSandboxRuntimeStatusAsync;
        if (typeof resolveStatus !== "function") throw new Error("OpenClaw sandbox status resolver is unavailable.");
        if (signal?.aborted) return aborted;
        const status = asRecord(await resolveStatus({ cfg: hostConfig, sessionKey }));
        if (signal?.aborted) return aborted;
        if (status?.sandboxed === false && status.sandboxRequired === false && status.mode === "non-main" &&
            status.agentId === agentId && status.mainSessionKey === sessionKey && status.sessionKey === sessionKey) {
          invalidate(sessionKey);
          return { state: "skipped" };
        }
      } catch {
        invalidate(sessionKey);
        return failed(agentId, sessionKey, "Could not verify the session’s sandbox requirements.");
      }
    }
    const plugin = openshellPlugin(hostConfig);
    if (!plugin.enabled) return failed(agentId, sessionKey, "Enable the OpenShell plugin before starting this member.");
    const workspace = resolveAgentWorkspaceDir(hostConfig as OpenClawPluginApi["config"], agentId);
    const policyHash = createHash("sha256").update(found.hash).update(JSON.stringify([plugin, scope, workspace])).digest("hex");
    const pending = inFlight.get(sessionKey);
    if (pending) {
      if (!pending.invalidation.signal.aborted && !pending.cancelled.signal.aborted && pending.policyHash === policyHash) {
        return waitForCaller(pending, signal, aborted);
      }
      invalidate(sessionKey);
      await pending.result;
      return ensureBefore(agentId, sessionKey, signal);
    }
    applied.delete(sessionKey);
    const { manifest, policy } = found;
    const invalidation = new AbortController();
    const cancelled = new AbortController();
    const deadline = AbortSignal.timeout(OPEN_SHELL_START_TIMEOUT_MS - 1000);
    const operation = AbortSignal.any([invalidation.signal, cancelled.signal, deadline]);
    const stopped = (): EnsureResult => {
      if (cancelled.signal.aborted) return aborted;
      if (invalidation.signal.aborted) return { state: "failed", error: "the sandbox policy changed during the check" };
      return failed(agentId, sessionKey, "the policy check timed out");
    };
    // The native runtime can be recreated while keeping the same session key.
    async function apply(): Promise<EnsureResult> {
      try {
        const error = await creationPolicyError(plugin.policy, policy.landlock);
        if (operation.aborted) return stopped();
        if (error) return failed(agentId, sessionKey, error);
        const sandbox = await deps.resolveRuntime(agentId, sessionKey, hostConfig, operation);
        if (operation.aborted) return stopped();
        // Cold startup can take minutes. A different role may have claimed this id in the meantime.
        const current = findNativeAgentClaim(deps.listManifests(), agentId);
        if (!current || current === "ambiguous" || current.manifest !== manifest) {
          return failed(agentId, sessionKey, "The squad role changed during sandbox startup. Review agent ownership and retry.");
        }
        const result = await applyOpenShellPolicyToSandbox(sandbox, policy, plugin, exec, operation);
        if (operation.aborted) return stopped();
        if (!result.ok) return failed(agentId, sessionKey, failureText(result));
        unapplied.delete(sessionKey);
        remember(applied, sessionKey, { agentId, sessionKey, sandbox, policyHash, appliedAt: Date.now() });
        return { state: "applied" };
      } catch (error) {
        if (operation.aborted) return stopped();
        return failed(agentId, sessionKey, formatErrorMessage(error));
      }
    }
    const next: PendingPolicy = {
      policyHash,
      invalidation,
      cancelled,
      waiters: 0,
      result: apply().finally(() => {
        if (inFlight.get(sessionKey) === next) inFlight.delete(sessionKey);
      }),
    };
    inFlight.set(sessionKey, next);
    return waitForCaller(next, signal, aborted);
  }

  function invalidate(sessionKey?: string): void {
    if (sessionKey !== undefined) {
      applied.delete(sessionKey);
      unapplied.delete(sessionKey);
      const pending = inFlight.get(sessionKey);
      pending?.invalidation.abort();
      return;
    }
    applied.clear();
    unapplied.clear();
    for (const pending of inFlight.values()) pending.invalidation.abort();
  }

  return {
    ensureBefore,
    invalidate,
    invalidateAgents(agentIds) {
      const sessionKeys = new Set([...applied.keys(), ...unapplied.keys(), ...inFlight.keys()]);
      for (const sessionKey of sessionKeys) {
        if (agentIds.some((id) => sessionKey === `agent:${id}` || sessionKey.startsWith(`agent:${id}:`))) invalidate(sessionKey);
      }
    },
    session(agentId, sessionKey) {
      const record = applied.get(sessionKey);
      return record?.agentId === agentId ? record : undefined;
    },
    status: () => [...applied.values()].map(({ agentId, sessionKey, sandbox, policyHash, appliedAt }) => ({ agentId, sessionKey, sandbox, policyHash, appliedAt })),
    failures: () => [...unapplied.values()],
  };
}

export type OpenShellPolicyEnforcer = ReturnType<typeof createOpenShellPolicyEnforcer>;

type CallIdentity = { runId?: string; toolCallId?: string };

function toolCallKey(event: CallIdentity, ctx?: CallIdentity & { sessionKey?: string }): string | undefined {
  const runId = event.runId ?? ctx?.runId;
  const toolCallId = event.toolCallId ?? ctx?.toolCallId;
  return ctx?.sessionKey && runId && toolCallId ? JSON.stringify([ctx.sessionKey, runId, toolCallId]) : undefined;
}

export function registerOpenShellPolicyEnforcement(api: OpenClawPluginApi, deps: OpenShellEnforcerDeps): OpenShellPolicyEnforcer {
  const enforcer = createOpenShellPolicyEnforcer(deps);
  const reading = new Set<string>();
  const again = new Map<string, OpenShellAttempt | undefined>();
  // OpenClaw's completion event retains the call IDs but can omit the trusted tool kind.
  const codeModeCalls = new Set<string>();

  async function recordDenials(agentId: string, sessionKey: string, attempt?: OpenShellAttempt): Promise<void> {
    const record = enforcer.session(agentId, sessionKey);
    if (!deps.recordDenials || !record) return;
    if (reading.has(sessionKey)) {
      if (attempt || !again.has(sessionKey)) again.set(sessionKey, attempt);
      return;
    }
    reading.add(sessionKey);
    try {
      const denials = await readSandboxDenials(
        { exec: deps.exec ?? defaultExec, plugin: openshellPlugin(deps.readHostConfig()) },
        { name: record.sandbox, member: agentId, sessionKey },
      );
      if (denials.length && enforcer.session(agentId, sessionKey) === record) deps.recordDenials(agentId, denials, attempt);
    } catch (error) {
      const message = formatErrorMessage(error);
      if (SANDBOX_MISSING_RE.test(message) && enforcer.session(agentId, sessionKey) === record) {
        enforcer.invalidate(sessionKey);
      }
      deps.logger?.warn(`clawsquads: OpenShell log for ${agentId} was not read: ${message}`);
    } finally {
      reading.delete(sessionKey);
      const next = again.get(sessionKey);
      if (again.delete(sessionKey)) void recordDenials(agentId, sessionKey, next);
    }
  }

  // OpenClaw can replace a session's sandbox while reusing its key.
  const dropSession = (event: { sessionKey?: string }, ctx: { sessionKey?: string }) => {
    const key = event.sessionKey ?? ctx.sessionKey;
    if (key) {
      again.delete(key);
      enforcer.invalidate(key);
    }
  };
  api.on("session_start", dropSession);
  api.on("session_end", dropSession);

  // Only release an OpenShell command after the member's own policy is active.
  api.on("before_tool_call", async (event, ctx) => {
    if (isCodeModeExecCall(event, ctx)) {
      const key = toolCallKey(event, ctx);
      if (event.toolName === "exec" && key) {
        codeModeCalls.add(key);
        if (codeModeCalls.size > MAX_CODE_MODE_CALLS) codeModeCalls.delete(codeModeCalls.values().next().value!);
      }
      return undefined;
    }
    const { sessionKey } = ctx ?? {};
    const agentId = toolAgentId(ctx?.agentId, sessionKey);
    if (!SANDBOX_TOOL_NAMES.has(event.toolName) || !agentId) return undefined;
    const result = await enforcer
      .ensureBefore(agentId, sessionKey ?? "", ctx.abortSignal)
      .catch((error): EnsureResult => ({ state: "failed", error: formatErrorMessage(error) }));
    if (result.state !== "failed") return undefined;
    return { block: true, blockReason: `OpenShell policy for ${agentId} is not applied, so this command did not run: ${result.error}` };
  }, { timeoutMs: OPEN_SHELL_START_TIMEOUT_MS });

  const warnToolCompletion = (error: unknown) => {
    deps.logger?.warn(`clawsquads ledger: tool completion hook failed: ${formatErrorMessage(error)}`);
  };
  api.on("after_tool_call", (event, ctx) => {
    let completion: Promise<void> | undefined;
    try {
      const observed = deps.observeToolCompletion?.(ctx);
      if (observed) completion = observed.catch(warnToolCompletion);
    } catch (error) {
      warnToolCompletion(error);
    }
    if (!NETWORK_TOOL_NAMES.has(event.toolName)) return completion;
    const key = toolCallKey(event, ctx);
    if ((event.toolName === "exec" && key && codeModeCalls.delete(key)) || isCodeModeExecCall(event, ctx)) return completion;
    const { sessionKey } = ctx ?? {};
    const agentId = toolAgentId(ctx?.agentId, sessionKey);
    if (!agentId || !sessionKey) return completion;
    const { command, background, elevated, host } = event.params ?? {};
    const record = enforcer.session(agentId, sessionKey);
    const endedAt = Date.now();
    const duration = event.durationMs;
    const attempt = record && event.toolName === "exec" && typeof command === "string" && background !== true &&
      duration !== undefined && Number.isFinite(duration) && duration >= 0 &&
      (host === undefined || host === "auto" || host === "sandbox") &&
      (elevated === undefined || elevated === false || elevated === "off") &&
      key
      ? { command, policyHash: record.policyHash, startedAt: Math.max(record.appliedAt, endedAt - duration), endedAt }
      : undefined;
    void recordDenials(agentId, sessionKey, attempt);
    return completion;
  });

  return enforcer;
}
