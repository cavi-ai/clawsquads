import { workboardExecution } from "../../host/host-port.js";
import { parseStepCardNotes } from "../../squad/squad-workflow.js";
import { cardOutcome } from "../../workboard/card-outcome.js";
import { isWorkflowApprovalHeld } from "../../workflow/workflow-run.js";

/** The fields of one Workboard card the BOARD drawer shows — never the claim, attachments,
 * or worker logs — with its notes read into a brief, its labels, the attempt count and the eight
 * newest events, newest first. */
export function cardDetail(card: Record<string, unknown>) {
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const num = (v: unknown) => (typeof v === "number" ? v : undefined);
  const meta = (card.metadata ?? {}) as { attempts?: unknown[]; automation?: { summary?: unknown }; notifications?: unknown[] };
  const events = Array.isArray(card.events) ? (card.events as Array<Record<string, unknown>>) : [];
  const detail: Record<string, unknown> = { id: str(card.id), title: str(card.title) ?? "", status: str(card.status), priority: str(card.priority) ?? "normal" };
  if (isWorkflowApprovalHeld(card)) detail.awaitingApproval = true;
  const { startedAt, result } = cardOutcome(card, ANSWER_LIMIT);
  if (result) detail.summary = result;
  else if (card.status === "review" && !meta.notifications?.length && (meta.attempts?.length ?? 0) <= 1) {
    const review = str(meta.automation?.summary);
    if (review) detail.summary = review.slice(-ANSWER_LIMIT);
  }
  for (const key of ["agentId", "notes"] as const) if (str(card[key]) !== undefined) detail[key] = str(card[key]);
  const { sessionKey } = workboardExecution(card);
  if (typeof sessionKey === "string") detail.sessionKey = sessionKey;
  const notes = str(card.notes);
  if (notes !== undefined && notes.trim() !== "") detail.brief = parseStepCardNotes(notes);
  const labels = Array.isArray(card.labels) ? card.labels.filter((label): label is string => typeof label === "string" && label !== "") : [];
  if (labels.length) detail.labels = labels;
  for (const key of ["createdAt", "updatedAt", "completedAt"] as const) if (num(card[key]) !== undefined) detail[key] = num(card[key]);
  if (startedAt !== undefined) detail.startedAt = startedAt;
  detail.attempts = Array.isArray(meta.attempts) ? meta.attempts.length : 0;
  detail.events = events
    .filter((e) => typeof e.at === "number")
    .sort((a, b) => (b.at as number) - (a.at as number))
    .slice(0, 8)
    .map((e) => ({
      kind: str(e.kind),
      at: e.at,
      ...(str(e.fromStatus) ? { fromStatus: str(e.fromStatus) } : {}),
      ...(str(e.toStatus) ? { toStatus: str(e.toStatus) } : {}),
    }));
  return detail;
}

const ANSWER_LIMIT = 4000;

/** The member's answer in a `chat.history` document: the text of the last assistant message that has any. */
export function lastAssistantAnswer(history: unknown, startedAt?: number): string | undefined {
  const messages = (history as { messages?: unknown } | null)?.messages;
  if (!Array.isArray(messages)) return undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i] as { role?: unknown; content?: unknown; timestamp?: unknown } | null;
    if (message?.role !== "assistant") continue;
    if (startedAt !== undefined && typeof message.timestamp === "number" && message.timestamp < startedAt) continue;
    const parts = typeof message.content === "string" ? [message.content] : Array.isArray(message.content) ? message.content : [];
    const texts = parts
      .map((part) => (typeof part === "string" ? part : (part as { type?: unknown; text?: unknown } | null)?.type === "text" ? (part as { text?: unknown }).text : undefined))
      .filter((text): text is string => typeof text === "string" && text.trim() !== "");
    if (texts.length === 0) continue;
    const answer = texts.join("\n\n").trim();
    return answer.length > ANSWER_LIMIT ? `${answer.slice(0, ANSWER_LIMIT)}…` : answer;
  }
  return undefined;
}
