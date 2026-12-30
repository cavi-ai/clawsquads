import { createHash } from "node:crypto";
import { squadWorkflowSchema, type SquadWorkflow, type SquadWorkflowStep } from "../manifest/squad-manifest.js";
import type { WorkflowBoardCard } from "./workflow-card-link.js";

export const WORKFLOW_REVISION_PREFIX = "clawsquads:v:";

/** Canonical schema order and omitted empty needs are stable across the approval editor. */
export function workflowRevision(workflow: SquadWorkflow): string {
  const parsed = squadWorkflowSchema.parse(workflow);
  for (const step of parsed.steps) if (!step.needs?.length) delete step.needs;
  return createHash("sha256").update(JSON.stringify(parsed)).digest("hex").slice(0, 24);
}

export function workflowRevisionTags(card: WorkflowBoardCard): string[] {
  return Array.isArray(card.labels)
    ? card.labels.filter((label): label is string => typeof label === "string" && label.startsWith(WORKFLOW_REVISION_PREFIX))
    : [];
}

/** Mixed, missing or ambiguous provenance must never imply a specific revision. */
export function recordedWorkflowRevision(cards: readonly WorkflowBoardCard[]): string | undefined {
  let revision: string | undefined;
  for (const card of cards) {
    const tags = workflowRevisionTags(card);
    if (tags.length !== 1) return undefined;
    const value = tags[0]!.slice(WORKFLOW_REVISION_PREFIX.length);
    if (!/^[a-f0-9]{24}$/.test(value) || (revision && revision !== value)) return undefined;
    revision = value;
  }
  return revision;
}

export function staleWorkflowCard(workflow: SquadWorkflow | undefined, step: SquadWorkflowStep | undefined, card: WorkflowBoardCard): string | undefined {
  if (!workflow || !step || recordedWorkflowRevision([card]) !== workflowRevision(workflow)) {
    return "This card no longer matches the saved workflow. Restore its revision before restarting.";
  }
}
