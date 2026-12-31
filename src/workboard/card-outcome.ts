import { redactSensitiveText } from "openclaw/plugin-sdk/logging-core";
import { runStartedAt, workboardExecution } from "../host/host-port.js";
import { asRecord, trimmedString } from "../values.js";
import { isDirectWorkflowCard, type WorkflowBoardCard } from "../workflow/workflow-card-link.js";
import { hasWorkflowApprovalLabel } from "../workflow/workflow-run.js";

type CardEvent = { id: string; kind: string; createdAt: number; message?: string; runId?: string };
export type CardDecision =
  | { cardId: string; updatedAt: number; action: "card-approve" | "card-retry" }
  | { cardId: string; updatedAt: number; action: "card-reassign"; member: string };

function singleLineExcerpt(value: unknown, limit = 240) {
  const raw = trimmedString(value);
  if (!raw) return undefined;
  const text = redactSensitiveText(raw).replace(/\s+/gu, " ").trim();
  return text.length <= limit ? text : text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

function bodyExcerpt(value: unknown, limit = 1200) {
  const raw = trimmedString(value);
  if (!raw) return undefined;
  const text = redactSensitiveText(raw)
    .replace(/\r\n?/gu, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/gu, ""))
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
  if (text.length <= limit) return text;
  const floor = Math.floor(limit * 0.7);
  const cutNl = text.lastIndexOf("\n", limit - 1);
  const cutSpace = text.lastIndexOf(" ", limit - 1);
  const cut = Math.max(cutNl, cutSpace);
  const end = cut >= floor ? cut : limit - 1;
  return text.slice(0, end).replace(/[\uD800-\uDBFF]$/, "").trimEnd() + "…";
}

/** First meaningful prose line from a Markdown body, stripped of table pipes/fences/syntax. */
export function summarizeBody(body: string | undefined, maxChars = 120): string | undefined {
  if (!body) return undefined;
  let inFence = false;
  for (const rawLine of body.split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !line) continue;
    if (line.startsWith("|") || /^[-:| ]{3,}$/u.test(line)) continue;
    const cleaned = line
      .replace(/^#{1,6}\s+/u, "")
      .replace(/^>\s+/u, "")
      .replace(/^[-*+]\s+/u, "")
      .replace(/^\d+\.\s+/u, "")
      .replace(/\*\*([^*]+)\*\*/gu, "$1")
      .replace(/`([^`]+)`/gu, "$1")
      .replace(/\s+/gu, " ")
      .trim();
    if (!cleaned) continue;
    return singleLineExcerpt(cleaned, maxChars);
  }
  return undefined;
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
export function cardOutcome(card: WorkflowBoardCard, limit = 1200) {
  const metadata = asRecord(card.metadata);
  const events = Array.isArray(metadata?.notifications) ? metadata.notifications as CardEvent[] : [];
  let event: CardEvent | undefined;
  for (let i = events.length - 1; i >= 0; i--) {
    const entry = events[i];
    if (entry?.kind === "completed" || entry?.kind === "failed") {
      event = entry;
      break;
    }
  }
  const startedAt = runStartedAt(card);
  const started = startedAt ?? 0;
  const { runId } = workboardExecution(card);
  const current = event && event.createdAt >= started &&
    (!event.runId || !runId || event.runId === runId || event.createdAt === card.completedAt)
    && ((card.status === "done" && event.kind === "completed") || (card.status === "blocked" && event.kind === "failed"))
    ? event : !event ? internalOutcome(card, started) : undefined;
  const message = bodyExcerpt(current?.message, limit);
  const generic = !message || /^Workboard card (?:completed|failed|moved to \w+)\.?$/i.test(message);
  const attempts = Array.isArray(metadata?.attempts) ? metadata.attempts : [];
  const attempt = attempts.at(-1);
  const restarted = attempts.length > 1 || (typeof card.startedAt === "number" && started > card.startedAt);
  // A first review can have a draft in the drawer. It is not a completed result for the session.
  const reviewSummary = card.status === "review" && !restarted && !events.length
    ? bodyExcerpt(asRecord(metadata?.automation)?.summary, limit) : undefined;
  // A manual move preserves the previous automation summary, which may even be the original brief.
  const summary = card.status === "done" && (current || (!event && !restarted)) && message !== "Workboard card moved to done."
    ? bodyExcerpt(asRecord(metadata?.automation)?.summary, limit)
    : card.status === "blocked" && isDirectWorkflowCard(card)
      ? bodyExcerpt(asRecord(metadata?.automation)?.summary, limit)
      : current && card.status === "blocked" && attempt?.status === "blocked" && attempt.endedAt === current.createdAt
        ? bodyExcerpt(attempt.error, limit) : undefined;
  const comment = Array.isArray(metadata?.comments) ? metadata.comments.at(-1) : undefined;
  const note = comment && comment.createdAt >= started ? bodyExcerpt(comment.body) : undefined;
  const result = summary ?? (generic ? undefined : message);
  const resultAt = current?.createdAt;
  // A manual move to Done can precede the worker's final reply. A comment is an update, never proof of completion.
  const update = note && (!result || (resultAt !== undefined && comment.createdAt > resultAt && note !== result)) ? note : undefined;
  return {
    title: singleLineExcerpt(card.title, 240) ?? "Untitled task", startedAt, runId,
    event: current, result, reviewSummary, update, updateAt: update ? comment.createdAt as number : undefined,
  };
}

export function cardDecision(card: WorkflowBoardCard): CardDecision | undefined {
  if (typeof card.id !== "string" || typeof card.updatedAt !== "number" || !Number.isSafeInteger(card.updatedAt) ||
      hasWorkflowApprovalLabel(card) || isDirectWorkflowCard(card) || asRecord(card.metadata)?.archivedAt) return;
  if (card.status !== "blocked" && card.status !== "review") return;
  return { cardId: card.id, updatedAt: card.updatedAt, action: card.status === "review" ? "card-approve" : "card-retry" };
}

export function outcomeText(outcome: ReturnType<typeof cardOutcome>) {
  return [outcome.result, outcome.update && `Latest update:\n${outcome.update}`].filter(Boolean).join("\n\n");
}

/** Only routing facts go into the agent's system event. Worker-supplied text belongs in a scoped tool result. */
export function cardContext(squad: string, id: string, status: string) {
  if (![id, squad, status].every((s) => /^[\w.:-]{1,160}$/.test(s))) return undefined;
  return `ClawSquads ${squad} card ${id} recorded a ${status} event. Use squad_card_status for its current result when answering a follow-up. Never infer approval or verified completion from this event.`;
}
