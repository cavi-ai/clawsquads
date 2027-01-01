// The Workshop's list for one squad: pending workflow proposals (with live diffs) and
// mechanical workflow signals (to be drafted by the coordinator LLM before applying).
import { createHash } from "node:crypto";

import { listWorkflows, type SquadManifest, type SquadWorkflow } from "../manifest/squad-manifest.js";
import { unifiedDiff } from "../manifest/text-diff.js";
import type { SquadRegistry } from "../squad/squad-registry.js";
import { proposalDigest, validateWorkflowProposal, type PendingWorkflowProposal } from "../workflow/workflow-proposals.js";
import type { SuggestionKind, WorkflowSuggestion } from "./suggest.js";

export const PROPOSAL_ITEM_PREFIX = "proposal:";

type WorkshopItemBase = {
  /** A signal's own id, or `proposal:<workflow id>` for a pending proposal. */
  id: string;
  title: string;
  why: string[];
  evidence: string[];
  workflowId: string;
  /** True when the squad has a workflow with this id, which applying/refining updates. */
  replaces: boolean;
  submittedBy?: string;
  submittedAt?: string;
  proposalDigest?: string;
  sourceRevision?: string;
  /** Why a proposal cannot be applied to the squad as it is now; empty for signals or valid proposals. */
  errors: string[];
  /** Unified diff from the live workflow to a proposal; empty for signals or unchanged proposals. */
  diff: string[];
  /** Identifies the proposed workflow or signal snapshot. */
  digest: string;
};

export type WorkshopProposalItem = WorkshopItemBase & {
  source: "proposal";
  kind: "proposal";
  workflow: SquadWorkflow;
  targetWorkflowId?: undefined;
  project?: undefined;
  draftInstruction?: undefined;
};

export type WorkshopSuggestionItem = WorkshopItemBase & {
  source: "suggestion";
  kind: SuggestionKind;
  targetWorkflowId?: string;
  project?: string;
  draftInstruction: string;
  workflow?: undefined;
};

export type WorkshopItem = WorkshopProposalItem | WorkshopSuggestionItem;

export type WorkshopSources = {
  hostConfig?: unknown;
  registry?: Pick<SquadRegistry, "byMember">;
  suggestions: readonly WorkflowSuggestion[];
  proposals: readonly PendingWorkflowProposal[];
  discarded?: readonly string[];
};

export const workflowText = (workflow: SquadWorkflow): string => `${JSON.stringify(workflow, null, 2)}\n`;

type WorkflowFacts = Pick<WorkshopProposalItem, "workflowId" | "replaces" | "errors" | "workflow" | "diff" | "digest">;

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

function suggestionItem(suggestion: WorkflowSuggestion): WorkshopSuggestionItem {
  const targetWorkflowId = suggestion.targetWorkflowId;
  return {
    id: suggestion.id,
    source: "suggestion",
    kind: suggestion.kind,
    title: suggestion.title,
    why: suggestion.why,
    evidence: suggestion.evidence,
    ...(targetWorkflowId ? { targetWorkflowId } : {}),
    ...(suggestion.project ? { project: suggestion.project } : {}),
    draftInstruction: suggestion.draftInstruction,
    workflowId: targetWorkflowId ?? "",
    replaces: Boolean(targetWorkflowId),
    errors: [],
    diff: [],
    digest: createHash("sha256").update(JSON.stringify(suggestion)).digest("hex").slice(0, 16),
  };
}

function proposalItem(manifest: SquadManifest, proposal: PendingWorkflowProposal, input: WorkshopSources): WorkshopProposalItem {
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
 * Pending proposals in the order given, then the mechanical signals the operator has not discarded.
 */
export function workshopItems(manifest: SquadManifest, input: WorkshopSources): WorkshopItem[] {
  const discarded = new Set(input.discarded ?? []);
  return [
    ...input.proposals.map((proposal) => proposalItem(manifest, proposal, input)),
    ...input.suggestions
      .filter((suggestion) => !discarded.has(suggestion.id))
      .map((suggestion) => suggestionItem(suggestion)),
  ];
}
