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
// the `text` of those payloads, and the JSON we asked for is a string inside it. So the envelope is
// parsed first, the payload texts are joined, a markdown fence is stripped, and only then is the
// plugin's usual "find the JSON in CLI output" convention (parseJsonOutput) applied to what the
// agent actually said. Parsing the stream directly would validate the envelope against the caller's
// schema and fail every single time.
//
// The parsed payload is validated against the caller's own zod schema — a bad shape or non-JSON
// reply is `ok: false`, never a throw and never a silently coerced partial object.
//
// The result is an agent-authored PROPOSAL. This module never writes it anywhere: the operator
// approves it through the existing nonce-gated manifest-edit route, exactly like every other
// operator-facing change in this plugin. Nothing here touches a manifest.
import type { z } from "zod";

import { commandErrorMessage, type ClawCommandRunner } from "./claws-add-runner.js";
import { parseJsonOutput } from "../cli/cli-output.js";
import { scopedSquadSessionKey, squadSessionKey, type SquadSessionPurpose } from "../host/session-key.js";

export type AskLeaderDeps = {
  /** Shells `openclaw agent`; the same runner backing every other panel/CLI call. */
  run: ClawCommandRunner;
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

/** Strips one markdown code fence around the reply, if the agent wrapped its JSON in one anyway. */
function unfence(raw: string): string {
  const match = raw.match(FENCED_BLOCK);
  return match ? match[1]! : raw;
}

export function validateJsonReply<T>(raw: string, schema: z.ZodType<T>, subject: string):
  { ok: true; data: T } | { ok: false; errors: string[] } {
  const parsed = parseJsonOutput(unfence(raw));
  if (parsed === undefined) {
    return { ok: false, errors: [`${subject} did not reply with JSON: ${raw.trim().slice(0, 200)}`] };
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

/** The gateway envelope `openclaw agent --json` prints. Only the fields this module reads. */
type GatewayAgentEnvelope = {
  status?: unknown;
  summary?: unknown;
  result?: { payloads?: { text?: unknown }[] };
};

/**
 * What the agent actually said, pulled out of the gateway envelope.
 *
 * `undefined` means the envelope itself was unreadable or carried no reply — a turn that timed out,
 * was still `in_flight`, or produced no payload. That is a different failure from "the agent replied
 * with something that is not JSON", and the caller is told which one it was.
 */
function replyTextFromEnvelope(stream: string): string | undefined {
  const envelope = parseJsonOutput<GatewayAgentEnvelope>(stream);
  if (!envelope || typeof envelope !== "object") {
    return undefined;
  }
  const payloads = Array.isArray(envelope.result?.payloads) ? envelope.result.payloads : [];
  const texts = payloads
    .map((payload) => (typeof payload?.text === "string" ? payload.text : ""))
    .filter((text) => text.trim().length > 0);
  return texts.length ? texts.join("\n") : undefined;
}

/** Ask `agentId` a question and validate its reply as JSON against `schema`. Never throws on a bad model reply. */
export async function askAgentForJson<T>(
  deps: AskLeaderDeps,
  request: AskAgentForJsonRequest<T>,
): Promise<AskAgentForJsonResult<T>> {
  const timeoutSeconds = request.timeoutSeconds ?? DEFAULT_ASK_LEADER_TIMEOUT_SECONDS;
  const message = `${request.prompt}\n\n${JSON_ONLY_INSTRUCTION}`;
  const sessionKey = scopedSquadSessionKey(request.agentId, request.squadId, request.purpose);
  const result = await deps.run([
    "agent",
    "--agent", request.agentId,
    "--session-key", squadSessionKey(request.squadId, request.purpose),
    "--message", message,
    "--json",
    "--timeout", String(timeoutSeconds),
  ]);
  if (result.code !== 0) {
    return { ok: false, errors: [commandErrorMessage(result)], sessionKey };
  }
  const stream = result.stdout || result.stderr;
  const raw = replyTextFromEnvelope(stream);
  if (raw === undefined) {
    return {
      ok: false,
      errors: [
        `agent "${request.agentId}" returned no reply: ${stream.trim().slice(0, 200)}`,
      ],
      sessionKey,
    };
  }
  const validated = validateJsonReply(raw, request.schema, `agent "${request.agentId}"`);
  return validated.ok ? { ...validated, raw, sessionKey } : { ...validated, sessionKey };
}
