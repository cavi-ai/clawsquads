import { redactSensitiveText } from "openclaw/plugin-sdk/logging-core";
import { asRecord, trimmedString } from "../values.js";
import { isDirectWorkflowCard, type WorkflowBoardCard } from "../workflow/workflow-card-link.js";
import { hasWorkflowApprovalLabel } from "../workflow/workflow-run.js";

type CardEvent = { id: string; kind: string; createdAt: number; message?: string; runId?: string };
export type CardDecision = { cardId: string; updatedAt: number; action: "card-approve" | "card-retry" };

function excerpt(value: unknown, limit = 1200) {
  const raw = trimmedString(value);
  if (!raw) return undefined;
  const text = redactSensitiveText(raw).replace(/\s+/gu, " ").trim();
  return text.length <= limit ? text : text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

/** Internal runs persist a move and execution, without a Workboard notification feed. */
function internalOutcome(card: WorkflowBoardCard, started: number) {
  if (card.status !== "done" && card.status !== "blocked") return;
  const execution = asRecord(card.execution);
  if (typeof execution?.finishedAt !== "number" || execution.finishedAt < started || !Array.isArray(card.events)) return;
  const transition = card.events.map(asRecord).filter(event => event?.kind === "moved").at(-1);
  if (transition?.fromStatus !== "running" || transition.toStatus !== card.status || transition.at !== execution.finishedAt) return;
  return {
    id: `internal:${execution.runId ?? started}:${execution.finishedAt}`,
    kind: card.status === "done" ? "completed" : "failed",
    createdAt: execution.finishedAt,
    message: card.status === "blocked" ? trimmedString(execution.error) : undefined,
  };
}

/** Use Workboard's result, never the task instructions, a worker transcript or a dispatcher log. */
export function cardOutcome(card: WorkflowBoardCard) {
  const metadata = asRecord(card.metadata);
  const events = Array.isArray(metadata?.notifications) ? metadata.notifications as CardEvent[] : [];
  const event = events.filter((entry) => entry?.kind === "completed" || entry?.kind === "failed").at(-1);
  const started = typeof card.startedAt === "number" ? card.startedAt : 0;
  const current = event && event.createdAt >= started &&
    (!event.runId || !card.runId || event.runId === card.runId || event.createdAt === card.completedAt)
    && ((card.status === "done" && event.kind === "completed") || (card.status === "blocked" && event.kind === "failed"))
    ? event : !event ? internalOutcome(card, started) : undefined;
  const message = excerpt(current?.message);
  const generic = !message || /^Workboard card (?:completed|failed|moved to \w+)\.?$/i.test(message);
  const attempt = Array.isArray(metadata?.attempts) ? metadata.attempts.at(-1) : undefined;
  const summary = card.status === "done" ? excerpt(asRecord(metadata?.automation)?.summary)
    : current && card.status === "blocked" && attempt?.status === "blocked" && attempt.endedAt === current.createdAt
      ? excerpt(attempt.error) : undefined;
  const comment = Array.isArray(metadata?.comments) ? metadata.comments.at(-1) : undefined;
  const note = comment && comment.createdAt >= started ? excerpt(comment.body) : undefined;
  const result = summary ?? (generic ? undefined : message);
  const resultAt = current?.createdAt;
  // A manual move to Done can precede the worker's final reply. A comment is an update, never proof of completion.
  const update = note && (!result || (resultAt !== undefined && comment.createdAt > resultAt && note !== result)) ? note : undefined;
  return {
    title: excerpt(card.title, 240) ?? "Untitled task",
    event: current, result, update, updateAt: update ? comment.createdAt as number : undefined,
  };
}

export function cardDecision(card: WorkflowBoardCard): CardDecision | undefined {
  if (typeof card.id !== "string" || typeof card.updatedAt !== "number" || !Number.isSafeInteger(card.updatedAt) ||
      hasWorkflowApprovalLabel(card) || isDirectWorkflowCard(card) || asRecord(card.metadata)?.archivedAt) return;
  if (card.status !== "blocked" && card.status !== "review") return;
  return { cardId: card.id, updatedAt: card.updatedAt, action: card.status === "review" ? "card-approve" : "card-retry" };
}

export function outcomeText(outcome: ReturnType<typeof cardOutcome>) {
  return [outcome.result, outcome.update && `Latest update — ${outcome.update}`].filter(Boolean).join("\n");
}

/** Only routing facts go into the agent's system event. Worker-supplied text belongs in a scoped tool result. */
export function cardContext(squad: string, id: string, status: string) {
  if (![id, squad, status].every((s) => /^[\w.:-]{1,160}$/.test(s))) return undefined;
  return `ClawSquads ${squad} card ${id} recorded a ${status} event. Use squad_card_status for its current result when answering a follow-up. Never infer approval or verified completion from this event.`;
}
