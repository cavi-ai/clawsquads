import { runStartedAt, workboardExecution, type WorkboardCardRecord, type WorkboardPort } from "../host/host-port.js";
import { asRecord } from "../values.js";

export function handoffAttemptStart(card: WorkboardCardRecord): number {
  return runStartedAt(card) ?? 0;
}

export function handoffAttemptKey(card: WorkboardCardRecord): string {
  const { sessionKey, runId } = workboardExecution(card);
  return JSON.stringify([sessionKey, runId, handoffAttemptStart(card)]);
}

function handoffReads(card: WorkboardCardRecord, attempt: string): string[] {
  const reads = asRecord(asRecord(asRecord(card.metadata)?.automation)?.handoffReads);
  return reads?.attempt === attempt && Array.isArray(reads.inputs) ? reads.inputs.filter((entry): entry is string => typeof entry === "string") : [];
}

export function missingHandoffInputs(card: WorkboardCardRecord, declared?: readonly string[]): string[] {
  const required = declared ?? asRecord(asRecord(card.metadata)?.automation)?.requiredInputs;
  if (!Array.isArray(required) || !required.length) return [];
  const read = new Set(handoffReads(card, handoffAttemptKey(card)));
  return required.filter((name): name is string => typeof name === "string" && !read.has(name));
}

export async function recordHandoffRead(board: WorkboardPort, card: WorkboardCardRecord, fileName: string): Promise<void> {
  const id = String(card.id);
  const attempt = handoffAttemptKey(card);
  for (let retries = 0; retries < 4; retries++) {
    const shown = await board.showCard(id);
    if (!shown.ok || shown.value.status !== "running" || handoffAttemptKey(shown.value) !== attempt ||
        asRecord(shown.value.metadata)?.archivedAt !== undefined || typeof shown.value.updatedAt !== "number") break;
    const inputs = handoffReads(shown.value, attempt);
    if (inputs.includes(fileName)) return;
    const saved = await board.updateCard({
      id, expectedUpdatedAt: shown.value.updatedAt,
      patch: { metadata: { automation: { handoffReads: { attempt, inputs: [...inputs, fileName] } } } },
    });
    if (saved.ok) return;
  }
  throw new Error("Could not record the input read for this active handoff. Read the input again.");
}
