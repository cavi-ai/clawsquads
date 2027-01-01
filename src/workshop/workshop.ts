// The Workshop: one list of workflow suggestions and pending workflow proposals for a squad, and the
// two things an operator does with an item. The tab and the CLI both go through here.
import type { SquadManifest, SquadWorkflow } from "../manifest/squad-manifest.js";
import { manifestReadDigest } from "../manifest/squad-manifest-file-sync.js";
import type { WorkflowApplier } from "../workflow/workflow-apply.js";
import { proposalDigest, type WorkflowProposalStore } from "../workflow/workflow-proposals.js";
import { isSquadSuggestionId, suggestSquadChanges, type SquadSuggestion } from "./squad-suggest.js";
import { suggestWorkflows } from "./suggest.js";
import { asWorkflowGradePort, gatherWorkshopAuditInput, gatherSuggestInput, type SuggestSources } from "./suggest-inputs.js";
import { PROPOSAL_ITEM_PREFIX, workshopItems, type WorkshopItem } from "./workshop-items.js";
import type { WorkshopStore } from "./workshop-store.js";
import type { SquadRegistry } from "../squad/squad-registry.js";

export type WorkshopDeps = {
  readHostConfig?: () => unknown;
  registry?: Pick<SquadRegistry, "byMember">;
  sources: SuggestSources;
  proposals: WorkflowProposalStore;
  store: WorkshopStore;
  apply: WorkflowApplier;
  /** Who the manifest history names for an apply from this surface. */
  actor: string;
  /** Called after an apply or discard commits, so callers can expire cached Workshop views. */
  onMutated?: (squadId: string) => void;
  /** The time idle members are measured from. */
  now?: () => number;
};

export type WorkshopList = { items: WorkshopItem[]; squad: SquadSuggestion[]; notes: string[] };
export type SquadSuggestionResult = { ok: true; suggestion: SquadSuggestion } | { ok: false; errors: string[] };

/** Removes the pending proposal this item was read from; a newer submission under the same workflow id stays. */
const removeProposal = (deps: WorkshopDeps, squadId: string, item: WorkshopItem, saved?: SquadWorkflow): Promise<boolean> =>
  deps.proposals.remove(squadId, item.workflowId, { only: (entry) => proposalDigest(entry) === item.proposalDigest, saved });
export type WorkshopResult = { ok: true; item: WorkshopItem } | { ok: false; errors: string[] };

/** Every item that waits, with the sources that could not be read. */
export async function listWorkshop(deps: WorkshopDeps, manifest: SquadManifest): Promise<WorkshopList> {
  const [{ notes, ...input }, proposals, discarded] = await Promise.all([
    gatherSuggestInput(deps.sources, manifest),
    deps.proposals.list(manifest.id),
    deps.store.discarded(manifest.id),
  ]);
  const { notes: squadNotes, grades } = await gatherWorkshopAuditInput(deps.sources, manifest, input.skills ?? {});
  const dropped = new Set(discarded);
  return {
    items: workshopItems(manifest, {
      suggestions: suggestWorkflows({ ...input, registry: deps.registry, hostConfig: deps.readHostConfig?.() }),
      proposals,
      discarded,
      hostConfig: deps.readHostConfig?.(),
      registry: deps.registry,
    }),
    squad: suggestSquadChanges({ manifest, grades, now: (deps.now ?? Date.now)() }).filter((suggestion) => !dropped.has(suggestion.id)),
    notes: [...notes, ...squadNotes].sort(),
  };
}

const noItem = (manifest: SquadManifest, itemId: string): string => `no Workshop item ${JSON.stringify(itemId)} in squad ${manifest.id}`;

/** One squad suggestion by id. */
export async function findSquadSuggestion(deps: WorkshopDeps, manifest: SquadManifest, itemId: string): Promise<SquadSuggestionResult> {
  const suggestion = (await listWorkshop(deps, manifest)).squad.find((entry) => entry.id === itemId);
  return suggestion ? { ok: true, suggestion } : { ok: false, errors: [noItem(manifest, itemId)] };
}

/** Records the discard in the source that owns the suggestion. */
export async function discardSquadSuggestion(deps: WorkshopDeps, manifest: SquadManifest, itemId: string): Promise<SquadSuggestionResult> {
  const found = await findSquadSuggestion(deps, manifest, itemId);
  if (!found.ok) return found;
  const audit = found.suggestion.audit;
  const gradePort = deps.sources.grades ?? asWorkflowGradePort(deps.sources.ledger);
  let discarded = false;
  try {
    discarded = audit
      ? Boolean(gradePort?.setGradeSuggestionStatus(audit.gradeId, audit.suggestionId, "dismissed"))
      : await deps.store.discard(manifest.id, itemId);
  } catch {
    // An unavailable store leaves the recommendation pending.
  }
  if (!discarded) return { ok: false, errors: [`${itemId} could not be discarded in squad ${manifest.id}`] };
  deps.onMutated?.(manifest.id);
  return found;
}

/** One item by id. A proposal is read from the pending store alone; a suggestion needs the whole list. */
export async function findWorkshopItem(deps: WorkshopDeps, manifest: SquadManifest, itemId: string, digest?: string): Promise<WorkshopResult> {
  const items = itemId.startsWith(PROPOSAL_ITEM_PREFIX)
    ? workshopItems(manifest, { suggestions: [], proposals: await deps.proposals.list(manifest.id), hostConfig: deps.readHostConfig?.(), registry: deps.registry })
    : (await listWorkshop(deps, manifest)).items;
  const item = items.find((entry) => entry.id === itemId);
  if (item && digest !== undefined && digest !== item.digest) {
    return { ok: false, errors: [`${item.id} changed since it was shown. Refresh the Workshop and read it again.`] };
  }
  return item ? { ok: true, item } : { ok: false, errors: [noItem(manifest, itemId)] };
}

/**
 * Saves the item's workflow into the squad's manifest; a proposal then leaves the pending store and a
 * suggestion leaves the list because the squad now has its workflow. `digest`, when given, must name
 * the same proposed and saved workflows shown for the item.
 */
export async function applyWorkshopItem(deps: WorkshopDeps, manifest: SquadManifest, itemId: string, digest?: string): Promise<WorkshopResult> {
  if (isSquadSuggestionId(itemId)) {
    return { ok: false, errors: [`${itemId} is a squad suggestion and holds no workflow to apply. Act on it in the ClawSquads tab, or discard it.`] };
  }
  const found = await findWorkshopItem(deps, manifest, itemId, digest);
  if (!found.ok) return found;
  const { item } = found;
  if (item.source === "suggestion") {
    return { ok: false, errors: ["Mechanical Workshop signals are not applied directly; draft a workflow revision with the coordinator first."] };
  }
  if (item.errors.length) return { ok: false, errors: item.errors };
  const baseDigest = manifestReadDigest(manifest);
  const pending = item.proposalDigest ? { store: deps.proposals, digest: item.proposalDigest, removeOnSuccess: true } : undefined;
  const applied = await deps.apply(manifest.id, item.workflow, {
    actor: deps.actor, operatorApproved: true,
    ...(pending ? { pending } : {}),
    ...(item.sourceRevision ? { sourceRevision: item.sourceRevision } : {}),
    ...(baseDigest ? { baseDigest } : {}),
  });
  if (!applied.ok) return applied;
  const verified = (!item.sourceRevision || applied.saved) &&
    (applied.pendingRemoved === true || (applied.pendingRemoved === undefined && await removeProposal(deps, manifest.id, item, applied.saved).catch(() => false)));
  // A newer ordinary proposal is a separate submission. It must remain available for review.
  const replaced = !verified && !item.sourceRevision && (await deps.proposals.list(manifest.id))
    .some(entry => entry.workflow.id === item.workflowId && proposalDigest(entry) !== item.proposalDigest);
  if (!verified && !replaced) {
    deps.onMutated?.(manifest.id);
    return { ok: false, errors: [item.sourceRevision
      ? "The workflow was written but the graded proposal could not be verified. Refresh the Workshop."
      : "The workflow was written but removal of the pending proposal could not be verified. Refresh the Workshop."] };
  }
  deps.onMutated?.(manifest.id);
  return { ok: true, item };
}

/** Drops the item without touching the manifest: a proposal leaves the pending store, a suggestion is remembered as discarded. */
export async function discardWorkshopItem(deps: WorkshopDeps, manifest: SquadManifest, itemId: string, digest?: string): Promise<WorkshopResult> {
  const found = await findWorkshopItem(deps, manifest, itemId, digest);
  if (!found.ok) return found;
  const { item } = found;
  const dropped = item.source === "proposal" ? await removeProposal(deps, manifest.id, item) : await deps.store.discard(manifest.id, item.id);
  if (dropped) deps.onMutated?.(manifest.id);
  return dropped ? { ok: true, item } : { ok: false, errors: [`${item.id} could not be discarded in squad ${manifest.id}`] };
}
