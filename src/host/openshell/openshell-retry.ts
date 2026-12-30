// Apply a single retry selected in the Guard drawer, then restore the sandbox policy.
import { createHash } from "node:crypto";
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";

import type { OpenClawPluginApi } from "../../../api.js";
import type { GuardDenialPort, LedgerGuardDenial, LedgerStatus } from "../../ledger/ledger-types.js";
import type { SquadManifest } from "../../manifest/squad-manifest.js";
import { nativeAgentClaims } from "../../squad/squad-registry.js";
import { isCodeModeExecCall } from "../code-mode.js";
import { OPEN_SHELL_START_TIMEOUT_MS, toolAgentId, type OpenShellAttempt, type OpenShellPolicyEnforcer } from "./openshell-enforce.js";
import type { GuardEvent } from "./openshell-guard.js";

const DENIAL_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_RETRIES = 500;
/** How long an "allow once" waits for the member's next command toward the host. */
export const ALLOW_ONCE_WAIT_MS = 10 * 60 * 1000;

export type BlockedAllow = { member: string; sandbox: string; host: string; port: number; binary: string; scope: "once"; denialId: string };

export type OpenShellRetryDeps = {
  squadForMember: (memberId: string) => SquadManifest | undefined;
  ledger: GuardDenialPort & LedgerStatus;
  enforcement: Pick<OpenShellPolicyEnforcer, "session" | "ensureBefore">;
  hasSessionSandbox: (member: string) => boolean;
  /** Opens the endpoint the way the tab's Allow does. */
  allow: (manifest: SquadManifest, args: BlockedAllow) => Promise<{ ok: boolean; errors?: string[]; applyErrors?: string[] }>;
  now?: () => number;
  logger?: { warn: (message: string) => void };
};

type QueuedRetry = { host: string; denial: LedgerGuardDenial; commandHash: string; policyHash: string; squadId: string; at: number };

type TemporaryAllow = {
  member: string;
  runId: string;
  callId: string;
  opening: Promise<string | undefined>;
  restoring?: Promise<void>;
  removeAbortListener?: () => void;
};

/** Matches the host as a whole name: not inside a longer name, and not as another host's prefix. */
function namesHost(text: string, host: string): boolean {
  const escaped = host.replace(/[.*+?^$${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9._-])${escaped}($|[^a-z0-9._-])`, "i").test(text);
}

const commandHash = (command: string) => createHash("sha256").update(command).digest("hex");

async function openApprovedEndpoint(
  deps: Pick<OpenShellRetryDeps, "allow" | "logger">,
  manifest: SquadManifest,
  member: string,
  denial: LedgerGuardDenial,
): Promise<string | undefined> {
  let reason: string | undefined;
  try {
    const role = nativeAgentClaims(manifest).find(claim => claim.agentId === member);
    if (!role) return "The agent is no longer in this squad.";
    const { sandbox, host, port, binary, id: denialId } = denial;
    const result = await deps.allow(manifest, { member: role.member.id, sandbox, host, port, binary, scope: "once", denialId });
    if (!result.ok) reason = (result.errors ?? []).join("; ") || "the allow was refused";
    else if (result.applyErrors?.length) reason = result.applyErrors.join("; ");
  } catch (error) {
    reason = formatErrorMessage(error);
  }
  if (reason === undefined) return undefined;
  const line = `${denial.host}:${denial.port} was not opened for ${member}: ${reason}`;
  deps.logger?.warn(`clawsquads: ${line}`);
  return line;
}

export function registerOpenShellRetry(api: OpenClawPluginApi, deps: OpenShellRetryDeps) {
  const now = deps.now ?? Date.now;
  const queued = new Map<string, QueuedRetry>();
  const attempts = new Map<string, { sessionKey: string; commandHash: string; policyHash: string; squadId: string }>();
  const temporary = new Map<string, TemporaryAllow>();
  const retryPrefix = (sessionKey: string) => `${JSON.stringify(sessionKey)}:`;
  const retryKey = (sessionKey: string, host: string) => retryPrefix(sessionKey) + host.toLowerCase();
  const remember = (key: string, retry: QueuedRetry): void => {
    queued.delete(key);
    queued.set(key, retry);
    if (queued.size > MAX_RETRIES) queued.delete(queued.keys().next().value!);
  };

  // Logs include 24 hours of history. Only the matching foreground call can authorize a retry.
  // Keep its digest in memory. Commands, which can contain secrets, never enter the ledger or tab.
  function observe(events: GuardEvent[], attempt: OpenShellAttempt): boolean {
    let observed = false;
    for (const event of events) {
      if (!event.sessionKey || !event.allowable || event.at < attempt.startedAt || event.at > attempt.endedAt ||
          !namesHost(attempt.command, event.host)) continue;
      const denial = deps.ledger.findGuardDenial(event);
      const squadId = deps.squadForMember(event.member)?.id;
      if (!denial || denial.at !== event.at || denial.decision || denial.sessionKey !== event.sessionKey || !squadId) continue;
      attempts.set(denial.id, { sessionKey: event.sessionKey, commandHash: commandHash(attempt.command), policyHash: attempt.policyHash, squadId });
      if (attempts.size > MAX_RETRIES) attempts.delete(attempts.keys().next().value!);
      observed = true;
    }
    return observed;
  }

  function status(denial: LedgerGuardDenial): GuardEvent["retry"] {
    const { member, sessionKey, sandbox, host } = denial;
    if (!sessionKey || denial.decision) return;
    const key = retryKey(sessionKey, host);
    const retry = queued.get(key);
    if (retry && now() - retry.at > ALLOW_ONCE_WAIT_MS) queued.delete(key);
    else if (retry) return retry.denial.id === denial.id ? "queued" : undefined;
    const attempt = attempts.get(denial.id);
    if (!attempt || now() - denial.at > DENIAL_WINDOW_MS || attempt.sessionKey !== sessionKey || !deps.hasSessionSandbox(member) ||
        deps.squadForMember(member)?.id !== attempt.squadId || temporary.has(sessionKey)) return;
    const current = deps.enforcement.session(member, sessionKey);
    if (current?.sandbox === sandbox && current.policyHash === attempt.policyHash) return "available";
  }

  function queue(denial: LedgerGuardDenial): boolean {
    const attempt = attempts.get(denial.id);
    if (!attempt || status(denial) !== "available") return false;
    remember(retryKey(attempt.sessionKey, denial.host), { host: denial.host, denial,
      commandHash: attempt.commandHash, policyHash: attempt.policyHash, squadId: attempt.squadId, at: now() });
    return true;
  }

  const restore = (sessionKey: string, grant: TemporaryAllow): Promise<void> => {
    grant.removeAbortListener?.();
    grant.restoring ??= (async () => {
      try {
        await grant.opening;
        const result = await deps.enforcement.ensureBefore(grant.member, sessionKey);
        if (result.state === "failed") deps.logger?.warn(`clawsquads: could not restore the OpenShell policy: ${result.error}`);
      } catch (error) {
        deps.logger?.warn(`clawsquads: could not restore the OpenShell policy: ${formatErrorMessage(error)}`);
      } finally {
        if (temporary.get(sessionKey) === grant) temporary.delete(sessionKey);
      }
    })();
    return grant.restoring;
  };

  api.on("after_tool_call", async (event, ctx) => {
    if (isCodeModeExecCall(event, ctx)) return;
    const sessionKey = ctx?.sessionKey;
    const grant = sessionKey ? temporary.get(sessionKey) : undefined;
    if (sessionKey && grant && event.toolName === "exec" &&
        grant.runId === (event.runId ?? ctx.runId) && grant.callId === (event.toolCallId ?? ctx.toolCallId)) {
      await restore(sessionKey, grant);
    }
  }, { matcher: ["exec"], timeoutMs: OPEN_SHELL_START_TIMEOUT_MS });

  const clearSession = async (event: { sessionKey?: string }, ctx: { sessionKey?: string }) => {
    const sessionKey = event.sessionKey ?? ctx.sessionKey;
    if (!sessionKey) return;
    const prefix = retryPrefix(sessionKey);
    for (const key of queued.keys()) if (key.startsWith(prefix)) queued.delete(key);
    for (const [id, attempt] of attempts) if (attempt.sessionKey === sessionKey) attempts.delete(id);
    const grant = temporary.get(sessionKey);
    if (grant) await restore(sessionKey, grant);
  };
  api.on("session_start", clearSession, { timeoutMs: OPEN_SHELL_START_TIMEOUT_MS });
  api.on("session_end", clearSession, { timeoutMs: OPEN_SHELL_START_TIMEOUT_MS });

  api.on(
    "before_tool_call",
    async (event, ctx) => {
      if ((!queued.size && !temporary.size) || isCodeModeExecCall(event, ctx)) return undefined;
      try {
        const { sessionKey } = ctx ?? {};
        const member = toolAgentId(ctx?.agentId, sessionKey);
        const { command, host, elevated, background } = event.params;
        if (event.toolName !== "exec" || !member || !sessionKey || typeof command !== "string" ||
            (host !== undefined && host !== "sandbox" && host !== "auto") || (elevated !== undefined && elevated !== false && elevated !== "off") ||
            deps.ledger.unavailable) return undefined;
        const manifest = deps.squadForMember(member);
        if (!manifest) return undefined;
        const current = deps.enforcement.session(member, sessionKey);
        if (!current) return undefined;
        const { sandbox, policyHash } = current;
        const callId = event.toolCallId ?? ctx.toolCallId;
        const runId = event.runId ?? ctx.runId;
        // Direct invocations do not provide the agent run's completion hook to restore policy.
        const canAllowOnce = Boolean(callId && runId) && background !== true && deps.hasSessionSandbox(member);
        const active = temporary.get(sessionKey);
        if (active) {
          if (active.restoring) await active.restoring;
          else return { block: true, blockReason: "Wait for the approved OpenShell command to finish." };
        }
        const keyOf = (target: string): string => retryKey(sessionKey, target);

        for (const [key, retry] of queued) {
          if (key !== keyOf(retry.host)) continue;
          if (now() - retry.at > ALLOW_ONCE_WAIT_MS || retry.denial.sandbox !== sandbox ||
              retry.policyHash !== policyHash || retry.squadId !== manifest.id || retry.denial.member !== member) {
            queued.delete(key);
            continue;
          }
          if (commandHash(command) !== retry.commandHash || !callId || !runId || !canAllowOnce) continue;
          queued.delete(key);
          const grant: TemporaryAllow = { member, runId, callId, opening: openApprovedEndpoint(deps, manifest, member, retry.denial) };
          temporary.set(sessionKey, grant);
          const failure = await grant.opening;
          if (!failure && !grant.restoring && !ctx.abortSignal?.aborted) {
            const onAbort = () => void restore(sessionKey, grant);
            ctx.abortSignal?.addEventListener("abort", onAbort, { once: true });
            grant.removeAbortListener = () => ctx.abortSignal?.removeEventListener("abort", onAbort);
            return { params: { ...event.params, host: "sandbox", elevated: false } };
          }
          await restore(sessionKey, grant);
          if (failure) return { block: true, blockReason: `${failure}. This command did not run.` };
          return { block: true, blockReason: "The approved OpenShell command was cancelled." };
        }

        return undefined;
      } catch (error) {
        deps.logger?.warn(`clawsquads: the blocked-host check did not run: ${formatErrorMessage(error)}`);
        return undefined;
      }
    },
    // After the policy hook, which resets the sandbox to the member's own policy.
    { matcher: ["exec"], priority: -10, timeoutMs: OPEN_SHELL_START_TIMEOUT_MS },
  );
  return { observe, status, queue };
}
