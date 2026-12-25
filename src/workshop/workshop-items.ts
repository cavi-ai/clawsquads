// The Workshop's list for one squad: workflow suggestions and pending workflow proposals as one kind
// of item, each with its reason and a diff against the live workflow of the same id.
import { createHash } from "node:crypto";

import { listWorkflows, type SquadManifest, type SquadWorkflow } from "../manifest/squad-manifest.js";
import { unifiedDiff } from "../manifest/text-diff.js";
import type { SquadRegistry } from "../squad/squad-registry.js";
import { proposalDigest, validateWorkflowProposal, type PendingWorkflowProposal } from "../workflow/workflow-proposals.js";
import type { SuggestionKind, WorkflowSuggestion } from "./suggest.js";

export const PROPOSAL_ITEM_PREFIX = "proposal:";

export type WorkshopItem = {
  /** A suggestion's own id, or `proposal:<workflow id>` for a pending proposal. */
  id: string;
  source: "suggestion" | "proposal";
  kind: SuggestionKind | "proposal";
  title: string;
  why: string[];
  evidence: string[];
  workflowId: string;
  /** True when the squad has a workflow with this id, which applying replaces. */
  replaces: boolean;
  submittedBy?: string;
  submittedAt?: string;
  proposalDigest?: string;
  sourceRevision?: string;
  /** Why it cannot be applied to the squad as it is now; empty when it can. */
  errors: string[];
  workflow: SquadWorkflow;
  /** Unified diff from the live workflow (nothing, when new) to this one; empty when they are the same. */
  diff: string[];
  /** Identifies the proposed workflow and the saved workflow shown in the diff. */
  digest: string;
};

export type WorkshopSources = {
  hostConfig?: unknown;
  registry?: Pick<SquadRegistry, "byMember">;
  suggestions: readonly WorkflowSuggestion[];
  proposals: readonly PendingWorkflowProposal[];
  discarded?: readonly string[];
};

export const workflowText = (workflow: SquadWorkflow): string => `${JSON.stringify(workflow, null, 2)}\n`;

type WorkflowFacts = Pick<WorkshopItem, "workflowId" | "replaces" | "errors" | "workflow" | "diff" | "digest">;

function workflowFacts(manifest: SquadManifest, raw: SquadWorkflow, input: WorkshopSources, submission?: string): WorkflowFacts {
  const checked = validateWorkflowProposal(manifest, raw, input.hostConfig, input.registry);
  const workflow = checked.ok ? checked.workflow : raw;
  const live = listWorkflows(manifest).find((entry) => entry.id === workflow.id);
  const before = live ? workflowText(live) : "";
  const text = workflowText(workflow);
  return {
    workflowId: workflow.id,
    replaces: live !== undefined,
    errors: checked.ok ? [] : checked.errors,
    workflow,
    diff: unifiedDiff(before, text, {
      from: live ? `workflow ${workflow.id} in the squad` : "no workflow",
      to: `workflow ${workflow.id} in this item`,
    }),
    digest: createHash("sha256").update(JSON.stringify([before, text])).update(submission ?? "").digest("hex").slice(0, 16),
  };
}

function suggestionItem(manifest: SquadManifest, suggestion: WorkflowSuggestion, input: WorkshopSources): WorkshopItem {
  return {
    id: suggestion.id,
    source: "suggestion",
    kind: suggestion.kind,
    title: suggestion.title,
    why: suggestion.why,
    evidence: suggestion.evidence,
    ...workflowFacts(manifest, suggestion.workflow, input),
  };
}

function proposalItem(manifest: SquadManifest, proposal: PendingWorkflowProposal, input: WorkshopSources): WorkshopItem {
  const submission = proposalDigest(proposal);
  return {
    id: PROPOSAL_ITEM_PREFIX + proposal.workflow.id,
    source: "proposal",
    kind: "proposal",
    title: proposal.workflow.name ?? proposal.workflow.id,
    why: proposal.workflow.goal ? [proposal.workflow.goal] : [],
    evidence: [],
    ...(proposal.submittedBy ? { submittedBy: proposal.submittedBy } : {}),
    submittedAt: proposal.submittedAt,
    proposalDigest: submission,
    ...(proposal.audit ? { sourceRevision: proposal.audit.proposal.sourceRevision } : {}),
    ...workflowFacts(manifest, proposal.workflow, input, submission),
  };
}

/**
 * Pending proposals in the order given, then the suggestions the operator has not discarded. A
 * suggestion for a workflow the squad already has, unchanged, is left out.
 */
export function workshopItems(manifest: SquadManifest, input: WorkshopSources): WorkshopItem[] {
  const discarded = new Set(input.discarded ?? []);
  return [
    ...input.proposals.map((proposal) => proposalItem(manifest, proposal, input)),
    ...input.suggestions
      .filter((suggestion) => !discarded.has(suggestion.id))
      .map((suggestion) => suggestionItem(manifest, suggestion, input))
      .filter((item) => !(item.replaces && item.diff.length === 0)),
  ];
}
