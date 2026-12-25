// A squad member that runs a command naming a host OpenShell refused it earlier in the session
// pauses there: the operator is asked in that chat to allow the host once, always, or not at all.
// The host releases an approved call without waiting for the plugin, and the member's policy is
// applied again before every command. So an approved call only reports the answer, and the
// member's next command toward the host is held here until the host is open.
import { createHash } from "node:crypto";
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";

import type { OpenClawPluginApi } from "../../../api.js";
import type { GuardDenialPort, LedgerGuardDenial, LedgerStatus } from "../../ledger/ledger-types.js";
import type { SquadManifest } from "../../manifest/squad-manifest.js";
import { nativeAgentClaims } from "../../squad/squad-registry.js";
import { isCodeModeExecCall } from "../code-mode.js";
import { OPEN_SHELL_START_TIMEOUT_MS, toolAgentId, type OpenShellAttempt, type OpenShellPolicyEnforcer } from "./openshell-enforce.js";
import { buildOpenShellAllowArgs, type GuardEvent } from "./openshell-guard.js";

const ASK_WINDOW_MS = 24 * 60 * 60 * 1000;
const SCAN_LIMIT = 500;
const MAX_ANSWERS = 500;
/** How long an "allow once" waits for the member's next command toward the host. */
export const ALLOW_ONCE_WAIT_MS = 10 * 60 * 1000;
/** The host's limits on a plugin approval request. */
const TITLE_MAX = 80;
const DESCRIPTION_MAX = 512;

export type BlockedAllow = { member: string; sandbox: string; host: string; port: number; binary: string; scope: "once" | "always"; denialId: string };

export type OpenShellAskDeps = {
  squadForMember: (memberId: string) => SquadManifest | undefined;
  ledger: GuardDenialPort & LedgerStatus;
  enforcement: Pick<OpenShellPolicyEnforcer, "session" | "ensureBefore">;
  hasSessionSandbox: (member: string) => boolean;
  /** Opens the endpoint the way the tab's Allow does. */
  allow: (manifest: SquadManifest, args: BlockedAllow) => Promise<{ ok: boolean; errors?: string[]; applyErrors?: string[] }>;
  now?: () => number;
  logger?: { warn: (message: string) => void };
};

/** The operator's answer for one host in one session. An allow resolves to why the host was not opened. */
type Answer =
  | { kind: "denied"; host: string }
  | { kind: "once"; host: string; denial: LedgerGuardDenial; commandHash: string; policyHash: string; squadId: string; at: number }
  | { kind: "always"; host: string; applied: Promise<string | undefined> };

type TemporaryAllow = {
  member: string;
  runId: string;
  callId: string;
  opening: Promise<string | undefined>;
  restoring?: Promise<void>;
  removeAbortListener?: () => void;
};

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** Matches the host as a whole name: not inside a longer name, and not as another host's prefix. */
function namesHost(text: string, host: string): boolean {
  const escaped = host.replace(/[.*+?^$${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9._-])${escaped}($|[^a-z0-9._-])`, "i").test(text);
}

/** The session's newest refused connection that is undecided, unanswered, can be allowed, and whose host the call names. */
export function blockedHostInCall(
  denials: readonly LedgerGuardDenial[],
  sessionKey: string,
  command: string,
  sandbox: string,
  answered: (host: string) => boolean = () => false,
): LedgerGuardDenial | undefined {
  return denials.find(
    (denial) =>
      denial.sessionKey === sessionKey &&
      denial.sandbox === sandbox &&
      !denial.decision &&
      !answered(denial.host) &&
      buildOpenShellAllowArgs(denial, { command: "openshell" }) !== null &&
      namesHost(command, denial.host),
  );
}

const commandHash = (command: string) => createHash("sha256").update(command).digest("hex");

async function openApprovedEndpoint(
  deps: Pick<OpenShellAskDeps, "allow" | "logger">,
  manifest: SquadManifest,
  member: string,
  denial: LedgerGuardDenial,
  scope: "once" | "always",
): Promise<string | undefined> {
  let reason: string | undefined;
  try {
    const role = nativeAgentClaims(manifest).find(claim => claim.agentId === member);
    if (!role) return "The agent is no longer in this squad.";
    const { sandbox, host, port, binary, id: denialId } = denial;
    const result = await deps.allow(manifest, { member: role.member.id, sandbox, host, port, binary, scope, denialId });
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

export function registerOpenShellAsk(api: OpenClawPluginApi, deps: OpenShellAskDeps) {
  const now = deps.now ?? Date.now;
  const answers = new Map<string, Answer>();
  const attempts = new Map<string, { sessionKey: string; commandHash: string; policyHash: string; squadId: string }>();
  const approvalSessions = new Map<string, symbol>();
  const temporary = new Map<string, TemporaryAllow>();
  const answerPrefix = (sessionKey: string) => `${JSON.stringify(sessionKey)}:`;
  const answerKey = (sessionKey: string, host: string) => answerPrefix(sessionKey) + host.toLowerCase();
  const remember = (key: string, answer: Answer): void => {
    answers.delete(key);
    answers.set(key, answer);
    if (answers.size > MAX_ANSWERS) answers.delete(answers.keys().next().value!);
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
      if (attempts.size > MAX_ANSWERS) attempts.delete(attempts.keys().next().value!);
      observed = true;
    }
    return observed;
  }

  function status(denial: LedgerGuardDenial): GuardEvent["retry"] {
    const { member, sessionKey, sandbox, host } = denial;
    if (!sessionKey || denial.decision) return;
    const key = answerKey(sessionKey, host);
    const answer = answers.get(key);
    if (answer?.kind === "once" && now() - answer.at > ALLOW_ONCE_WAIT_MS) answers.delete(key);
    else if (answer) return answer.kind === "once" && answer.denial.id === denial.id ? "queued" : undefined;
    const attempt = attempts.get(denial.id);
    if (!attempt || now() - denial.at > ASK_WINDOW_MS || attempt.sessionKey !== sessionKey || !deps.hasSessionSandbox(member) ||
        deps.squadForMember(member)?.id !== attempt.squadId || temporary.has(sessionKey)) return;
    const current = deps.enforcement.session(member, sessionKey);
    if (current?.sandbox === sandbox && current.policyHash === attempt.policyHash) return "available";
  }

  function queue(denial: LedgerGuardDenial): boolean {
    const attempt = attempts.get(denial.id);
    if (!attempt || status(denial) !== "available") return false;
    remember(answerKey(attempt.sessionKey, denial.host), { kind: "once", host: denial.host, denial,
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
    approvalSessions.delete(sessionKey);
    const prefix = answerPrefix(sessionKey);
    for (const key of answers.keys()) if (key.startsWith(prefix)) answers.delete(key);
    for (const [id, attempt] of attempts) if (attempt.sessionKey === sessionKey) attempts.delete(id);
    const grant = temporary.get(sessionKey);
    if (grant) await restore(sessionKey, grant);
  };
  api.on("session_start", clearSession, { timeoutMs: OPEN_SHELL_START_TIMEOUT_MS });
  api.on("session_end", clearSession, { timeoutMs: OPEN_SHELL_START_TIMEOUT_MS });

  api.on(
    "before_tool_call",
    async (event, ctx) => {
      if (isCodeModeExecCall(event, ctx)) return undefined;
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
        const keyOf = (target: string): string => answerKey(sessionKey, target);

        // An allow is taken up by the member's first command that names its host.
        for (const [key, answer] of answers) {
          if (answer.kind === "denied" || key !== keyOf(answer.host) || !namesHost(command, answer.host)) continue;
          if (answer.kind === "always") {
            const failure = await answer.applied;
            if (answers.get(key) === answer) answers.delete(key);
            if (failure) return { block: true, blockReason: `${failure}. This command did not run.` };
            continue;
          }
          if (now() - answer.at > ALLOW_ONCE_WAIT_MS || answer.denial.sandbox !== sandbox ||
              answer.policyHash !== policyHash || answer.squadId !== manifest.id || answer.denial.member !== member) {
            answers.delete(key);
            continue;
          }
          if (commandHash(command) !== answer.commandHash || !callId || !runId || !canAllowOnce) continue;
          answers.delete(key);
          const grant: TemporaryAllow = { member, runId, callId, opening: openApprovedEndpoint(deps, manifest, member, answer.denial, "once") };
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

        const denial = blockedHostInCall(deps.ledger.listGuardDenials([member], now() - ASK_WINDOW_MS, SCAN_LIMIT), sessionKey, command, sandbox, (host) =>
          answers.has(keyOf(host)),
        );
        if (!denial) return undefined;
        const endpoint = `${denial.host}:${denial.port}`;
        const key = keyOf(denial.host);
        // Sandbox names and session keys can survive a session restart.
        const approvalSession = approvalSessions.get(sessionKey) ?? Symbol();
        approvalSessions.delete(sessionKey);
        approvalSessions.set(sessionKey, approvalSession);
        if (approvalSessions.size > MAX_ANSWERS) approvalSessions.delete(approvalSessions.keys().next().value!);
        return {
          params: { ...event.params, command: "printf '%s\\n' 'Approval recorded. Run the command again.'", host: "sandbox", elevated: false },
          requireApproval: {
            title: clip(`Allow ${member} to reach ${endpoint}?`, TITLE_MAX),
            description: clip(
              `OpenShell refused ${denial.binary} a connection to ${endpoint} from ${member} in squad ${manifest.id}. ` +
                `Allow once covers the same command on retry. Allow always adds it to the policy of ${member}. Deny keeps it closed.`,
              DESCRIPTION_MAX,
            ),
            severity: "warning",
            allowedDecisions: canAllowOnce ? ["allow-once", "allow-always", "deny"] : ["allow-always", "deny"],
            onResolution: (decision) => {
              if (approvalSessions.get(sessionKey) !== approvalSession) return;
              const active = deps.enforcement.session(member, sessionKey);
              if (deps.squadForMember(member)?.id !== manifest.id || active?.sandbox !== sandbox || active.policyHash !== policyHash) return;
              if (decision === "deny") remember(key, { kind: "denied", host: denial.host });
              else if (decision === "allow-once" && canAllowOnce && deps.hasSessionSandbox(member)) remember(key, {
                kind: "once", host: denial.host, denial, commandHash: commandHash(command), policyHash, squadId: manifest.id, at: now(),
              });
              else if (decision === "allow-always") remember(key, { kind: "always", host: denial.host, applied: openApprovedEndpoint(deps, manifest, member, denial, "always") });
            },
          },
        };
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
