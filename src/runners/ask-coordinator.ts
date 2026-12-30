// The one "ask an agent for a structured proposal" primitive. Two separate features need it —
// turning workspace skills into well-formed specialists, and having the specialist design a workflow
// for a goal — so it is built once, here, instead of twice.
//
// The turn runs in the squad's dedicated session (`--session-key clawsquads:<squad>:<purpose>`, see
// session-key.ts), never the agent's main chat.
//
// The seam is `openclaw agent --agent <id> --message <text> --json --timeout <seconds>` (verified
// live against OpenClaw 2026.9.4's `openclaw agent --help`). Unlike `agent exec`, this runs the
// turn AS that agent, with that agent's own workspace, tools and persona — the point of asking it.
// Shelled through the injected ClawCommandRunner, never a spawned process directly, the same way
// panel-actions.ts and workboard/tools.ts do.
//
// `--json` does NOT print the agent's reply: it prints the gateway's own envelope,
// `{ runId, status, summary, result: { payloads: [{ text }] }, deliveryStatus }` (host source:
// buildGatewayJsonResponse in openclaw's src/commands/agent-via-gateway.ts). The agent's answer is
// inside that envelope. If the turn yielded to another agent, the CLI appends followUpPayloads
// to the original envelope. Only the completed answer is a candidate for schema validation.
//
// The parsed payload is validated against the caller's own zod schema — a bad shape or non-JSON
// reply is `ok: false`, never a throw and never a silently coerced partial object.
//
// The result is an agent-authored PROPOSAL. This module never writes it anywhere: the operator
// approves it through the existing nonce-gated manifest-edit route, exactly like every other
// operator-facing change in this plugin. Nothing here touches a manifest.
import type { z } from "zod";

import { commandErrorMessage, type ClawCommandResult, type ClawCommandRunner } from "./claws-add-runner.js";
import type { GatewayRpcCaller } from "./gateway-rpc.js";
import { ensureVisibleRunSession } from "./run-session.js";
import { trimmedString } from "../values.js";
import { parseCliJsonValue, parseJsonOutput } from "../cli/cli-output.js";
import { scopedSquadSessionKey, squadSessionKey, type SquadSessionPurpose } from "../host/session-key.js";

export type AskLeaderDeps = {
  /** Shells `openclaw agent`; the same runner backing every other panel/CLI call. */
  run: ClawCommandRunner;
  callGateway?: GatewayRpcCaller;
};

export type AskAgentForJsonRequest<T> = {
  /** Runs the turn as this agent: its own workspace, tools and persona. */
  agentId: string;
  /** Passed through verbatim. This module invents no instructions beyond JSON_ONLY_INSTRUCTION. */
  prompt: string;
  /** Validates the parsed reply; a mismatch names the offending field rather than coercing it. */
  schema: z.ZodType<T>;
  /** The squad the turn is for: the turn runs in that squad's dedicated session, never the agent's main one. */
  squadId: string;
  /** Which of the squad's dedicated sessions the turn belongs to. */
  purpose: SquadSessionPurpose;
  /** Defaults to DEFAULT_ASK_LEADER_TIMEOUT_SECONDS. */
  timeoutSeconds?: number;
};

export type AskAgentForJsonResult<T> =
  | { ok: true; data: T; raw: string; sessionKey: string }
  | { ok: false; errors: string[]; sessionKey: string };

/**
 * A synchronous agent turn runs the model call inline. Measured on a live gateway, a one-line JSON
 * reply from a host coordinator took 16.2 s; a specialist
 * conversion or a workflow design reads a workspace first and is much longer, so five minutes is
 * the floor that does not cut a real proposal off mid-turn. The host CLI's own default is 600.
 * A caller with a slower model or a bigger ask passes `timeoutSeconds` explicitly.
 */
export const DEFAULT_ASK_LEADER_TIMEOUT_SECONDS = 300;

/**
 * Appended to every prompt, never substituted for it, since every caller needs the same thing: a
 * reply this module can parse. Exported so callers and tests share the exact string rather than
 * each rephrasing it.
 */
export const JSON_ONLY_INSTRUCTION =
  "Reply with JSON only: a single JSON value matching the requested shape, with no prose and no code fence around it.";

const FENCED_BLOCK = /```(?:json)?\s*([\s\S]*?)```/i;
const TOOL_INTERRUPTED = /^\s*Tool call interrupted(?:\.| before a result was recorded)/im;
const interruptionMessage = (subject: string) =>
  `${subject} was interrupted before the tool returned a result. Check the session before retrying.`;

/** Strips one markdown code fence around the reply, if the agent wrapped its JSON in one anyway. */
function unfence(raw: string): string {
  const match = raw.match(FENCED_BLOCK);
  return match ? match[1]! : raw;
}

export function validateJsonReply<T>(raw: string, schema: z.ZodType<T>, subject: string):
  { ok: true; data: T } | { ok: false; errors: string[] } {
  // An interrupted tool result can follow code or an earlier draft. Neither is the final answer.
  if (TOOL_INTERRUPTED.test(raw)) {
    return { ok: false, errors: [interruptionMessage(subject)] };
  }
  // Parse a complete reply first. Markdown inside a JSON string is part of the data.
  const parsed = parseJsonOutput(raw) ?? parseJsonOutput(unfence(raw));
  if (parsed === undefined) {
    return { ok: false, errors: [`${subject} did not reply with JSON.`] };
  }
  const validated = schema.safeParse(parsed);
  if (!validated.success) {
    return {
      ok: false,
      errors: validated.error.issues.map((issue) =>
        issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message,
      ),
    };
  }
  return { ok: true, data: validated.data };
}

type AgentReply = {
  payloads?: { text?: unknown; isError?: boolean; isStatusNotice?: boolean; isCommentary?: boolean; isReasoning?: boolean }[];
  meta?: {
    aborted?: boolean;
    yielded?: boolean;
    continuationPending?: boolean;
    pendingToolCalls?: unknown[];
    stopReason?: string;
    error?: { message?: unknown };
    terminalReply?: { disposition?: string };
    finalAssistantVisibleText?: string;
  };
};
type GatewayAgentEnvelope = AgentReply & {
  status?: unknown;
  summary?: unknown;
  error?: { message?: unknown } | string;
  message?: unknown;
  result?: AgentReply;
  followUpPayloads?: AgentReply["payloads"];
};

/** The gateway nests the reply in result. A local agent turn prints the payloads directly. */
export function extractAgentReply(result: ClawCommandResult, subject: string): { text: string } | { error: string } {
  const envelope = [result.stdout, result.stderr]
    .map(stream => parseCliJsonValue<GatewayAgentEnvelope>(stream))
    .find(reply => reply && (reply.result || reply.payloads || reply.status));
  const turn = envelope?.result ?? envelope;
  const meta = turn?.meta;
  const status = trimmedString(envelope?.status);
  // Yielded payloads are an acknowledgement or draft. Never fall back to them if the follow-up is missing.
  const selected = meta?.yielded ? envelope?.followUpPayloads : turn?.payloads;
  const payloads = Array.isArray(selected) ? selected : [];
  if (payloads.some(payload => typeof payload?.text === "string" && TOOL_INTERRUPTED.test(payload.text))) {
    return { error: interruptionMessage(subject) };
  }
  const aborted = meta?.aborted || meta?.stopReason === "aborted";
  const failedStatus = status && status !== "ok" && status !== "completed" ? status : undefined;
  if (aborted || meta?.error || meta?.stopReason === "error" || failedStatus) {
    const error = typeof envelope?.error === "string" ? envelope.error : envelope?.error?.message;
    const reason = trimmedString(meta?.error?.message) ?? trimmedString(error) ?? trimmedString(envelope?.message)
      ?? (failedStatus && trimmedString(envelope?.summary)) ?? failedStatus ?? (aborted ? "aborted" : "the turn failed");
    return { error: `${subject} returned no reply: ${reason.slice(0, 240)}` };
  }
  if (payloads.some(payload => payload?.isError)) return { error: `${subject} returned an error. Check the session for details.` };
  if (result.code !== 0) return { error: commandErrorMessage(result) };
  if (!meta?.yielded) {
    if (meta?.continuationPending || meta?.pendingToolCalls?.length) {
      return { error: `${subject} returned no reply: still in progress.` };
    }
    if (meta?.terminalReply?.disposition === "silent") return { error: `${subject} returned no reply.` };
    const final = trimmedString(meta?.finalAssistantVisibleText);
    if (final) return { text: final };
  }
  const texts = payloads
    .filter(payload => !payload?.isStatusNotice && !payload?.isReasoning && !payload?.isCommentary)
    .map((payload) => (typeof payload?.text === "string" ? payload.text : ""))
    .filter((text) => text.trim().length > 0);
  if (texts.length) return { text: texts.join("\n") };
  if (meta?.yielded) {
    return { error: `${subject} yielded without a readable follow-up. Check the session before retrying.` };
  }
  return { error: `${subject} returned no reply.` };
}

/** Ask `agentId` a question and validate its reply as JSON against `schema`. Never throws on a bad model reply. */
export async function askAgentForJson<T>(
  deps: AskLeaderDeps,
  request: AskAgentForJsonRequest<T>,
): Promise<AskAgentForJsonResult<T>> {
  const timeoutSeconds = request.timeoutSeconds ?? DEFAULT_ASK_LEADER_TIMEOUT_SECONDS;
  const message = `${request.prompt}\n\n${JSON_ONLY_INSTRUCTION}`;
  const sessionKey = scopedSquadSessionKey(request.agentId, request.squadId, request.purpose);
  await ensureVisibleRunSession(deps.callGateway, {
    sessionKey,
    agentId: request.agentId,
    prefix: request.squadId,
    title: request.purpose,
  });
  const result = await deps.run([
    "agent",
    "--agent", request.agentId,
    "--session-key", squadSessionKey(request.squadId, request.purpose),
    "--message", message,
    "--json",
    "--timeout", String(timeoutSeconds),
  ]);
  const subject = `agent "${request.agentId}"`;
  const reply = extractAgentReply(result, subject);
  if ("error" in reply) return { ok: false, errors: [reply.error], sessionKey };
  const raw = reply.text;
  const validated = validateJsonReply(raw, request.schema, subject);
  return validated.ok ? { ...validated, raw, sessionKey } : { ...validated, sessionKey };
}
