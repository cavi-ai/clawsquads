import { extractAgentReply } from "../runners/ask-coordinator.js";
import type { ClawCommandResult } from "../runners/claws-add-runner.js";

const BLOCKED_PREFIX = "Blocked:";

export const WORKER_RESULT_INSTRUCTION =
  `If you cannot finish the task or a required check, start your final reply with "${BLOCKED_PREFIX}" followed by the exact reason. Reserve that prefix for an unresolved block.`;

/** A successful agent turn can report a blocked task. Only the leading status is a decision. */
export function extractWorkerReply(result: ClawCommandResult, subject: string): ReturnType<typeof extractAgentReply> {
  const reply = extractAgentReply(result, subject);
  if ("error" in reply) return reply;
  const text = reply.text.trimStart();
  if (text.slice(0, BLOCKED_PREFIX.length).toLowerCase() !== BLOCKED_PREFIX.toLowerCase()) return reply;
  return { error: text.slice(BLOCKED_PREFIX.length).trim() || `${subject} reported a blocker without a reason.` };
}
