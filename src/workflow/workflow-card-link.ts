export const DIRECT_WORKFLOW_CARD_LABEL = "clawsquads:engine:direct";

export type WorkflowBoardCard = Record<string, unknown>;
type WorkflowCardLink = { squadId: string; workflowId: string; run: number; stepId: string; engine?: "direct" };

/** The Workboard idempotency key of a step's card in one run; runs count from 1. */
export function workflowCardKey(squadId: string, workflowId: string, run: number, stepId: string, engine?: "direct"): string {
  return `clawsquads:${squadId}:${workflowId}:${engine === "direct" ? "d" : "r"}${run}:${stepId}`;
}

const CARD_KEY_RE = /^clawsquads:([^:]+):([^:]+):([rd])([1-9]\d*):([^:]+)$/;

export function parseWorkflowCardKey(key: string): WorkflowCardLink | undefined {
  const match = CARD_KEY_RE.exec(key);
  if (!match) return undefined;
  const run = Number(match[4]);
  if (!Number.isSafeInteger(run)) return undefined;
  return { squadId: match[1]!, workflowId: match[2]!, run, stepId: match[5]!, ...(match[3] === "d" ? { engine: "direct" } : {}) };
}

export function workflowLinkOfCard(card: WorkflowBoardCard): WorkflowCardLink | undefined {
  const key = (card.metadata as { automation?: { idempotencyKey?: unknown } } | undefined)?.automation?.idempotencyKey;
  return typeof key === "string" ? parseWorkflowCardKey(key) : undefined;
}

export function isDirectWorkflowCard(card: WorkflowBoardCard, link = workflowLinkOfCard(card)): boolean {
  if (!link) return false;
  if (link.engine === "direct" || (Array.isArray(card.labels) && card.labels.includes(DIRECT_WORKFLOW_CARD_LABEL))) return true;
  return typeof card.agentId === "string" && card.sessionKey ===
    `agent:${card.agentId}:clawsquads:${link.squadId}:wf:${link.workflowId}:r${link.run}:${link.stepId}`;
}
