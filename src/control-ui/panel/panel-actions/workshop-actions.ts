import type { SquadManifest } from "../../../manifest/squad-manifest.js";
import { suggestWorkflows } from "../../../workshop/suggest.js";
import { gatherSuggestInput } from "../../../workshop/suggest-inputs.js";
import { isSquadSuggestionId } from "../../../workshop/squad-suggest.js";
import { PROPOSAL_ITEM_PREFIX } from "../../../workshop/workshop-items.js";
import { applyWorkshopItem, discardSquadSuggestion, discardWorkshopItem } from "../../../workshop/workshop.js";
import { str } from "../../../actions/helpers.js";
import type { PanelActionDeps, PanelActionResult } from "../../../actions/types.js";

async function loadWorkshopSuggestions(deps: PanelActionDeps, manifest: SquadManifest) {
  const src = deps.workshop?.sources;
  const callGateway = src?.callGateway ?? deps.callGateway;
  const readAgentSkills = src?.readAgentSkills ?? deps.readAgentSkills;
  const readHostConfig = src?.readHostConfig ?? deps.readHostConfig;
  const ledger = src?.ledger ?? deps.ledger;
  const { notes, ...input } = await gatherSuggestInput(
    {
      run: src?.run ?? deps.run,
      ...(callGateway ? { callGateway } : {}),
      ...(readHostConfig ? { readHostConfig } : {}),
      ...(readAgentSkills ? { readAgentSkills } : {}),
      ...(ledger ? { ledger } : {}),
      ...(src?.readProjects ? { readProjects: src.readProjects } : {}),
    },
    manifest,
  );
  return {
    suggestions: suggestWorkflows({
      ...input,
      ...(readHostConfig ? { hostConfig: readHostConfig() } : {}),
      ...(deps.registry ? { registry: deps.registry } : {}),
    }),
    notes,
  };
}

/** Read-only: the squad's mechanical Workshop signals, with the sources that could not be read. */
export async function runWorkshopSuggest(deps: PanelActionDeps, manifest: SquadManifest): Promise<PanelActionResult> {
  const { suggestions, notes } = await loadWorkshopSuggestions(deps, manifest);
  return { ok: true, suggestions, notes };
}

/** A pending proposal can be replaced under the same id. Missing review data must fail closed. */
function reviewedDigest(id: string, args: Record<string, unknown>) {
  return str(args.digest)?.trim() || (id.startsWith(PROPOSAL_ITEM_PREFIX) ? "" : undefined);
}

/** Saves one Workshop item's workflow into the squad's manifest. `digest` is the one the view showed. */
export async function runWorkshopApply(deps: PanelActionDeps, manifest: SquadManifest, args: Record<string, unknown>): Promise<PanelActionResult> {
  const id = str(args.id)?.trim();
  if (!id) return { ok: false, errors: ["workshop-item-apply needs id"] };
  if (!deps.workshop) return { ok: false, errors: ["workshop-item-apply is not available on this install"] };
  const result = await applyWorkshopItem(deps.workshop, manifest, id, reviewedDigest(id, args));
  return result.ok ? { ok: true, id, workflowId: result.item.workflowId, applied: true } : result;
}

/** Drops one Workshop item. Never touches the manifest. */
export async function runWorkshopDiscard(deps: PanelActionDeps, manifest: SquadManifest, args: Record<string, unknown>): Promise<PanelActionResult> {
  const id = str(args.id)?.trim();
  if (!id) return { ok: false, errors: ["workshop-item-discard needs id"] };
  if (!deps.workshop) return { ok: false, errors: ["workshop-item-discard is not available on this install"] };
  const result = isSquadSuggestionId(id) ? await discardSquadSuggestion(deps.workshop, manifest, id) : await discardWorkshopItem(deps.workshop, manifest, id, reviewedDigest(id, args));
  return result.ok ? { ok: true, id, discarded: true } : result;
}
