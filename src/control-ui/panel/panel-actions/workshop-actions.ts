import type { SquadManifest } from "../../../manifest/squad-manifest.js";
import { suggestWorkflows } from "../../../workshop/suggest.js";
import { gatherSuggestInput } from "../../../workshop/suggest-inputs.js";
import { isSquadSuggestionId } from "../../../workshop/squad-suggest.js";
import { PROPOSAL_ITEM_PREFIX } from "../../../workshop/workshop-items.js";
import { applyWorkshopItem, discardSquadSuggestion, discardWorkshopItem } from "../../../workshop/workshop.js";
import { str } from "../../../actions/helpers.js";
import type { PanelActionDeps, PanelActionResult } from "../../../actions/types.js";

/** Read-only: the squad's workflow suggestions, with the sources that could not be read. */
export async function runWorkshopSuggest(deps: PanelActionDeps, manifest: SquadManifest): Promise<PanelActionResult> {
  const { notes, ...input } = await gatherSuggestInput(
    {
      run: deps.run,
      ...(deps.callGateway ? { callGateway: deps.callGateway } : {}),
      ...(deps.readAgentSkills ? { readAgentSkills: deps.readAgentSkills } : {}),
      ...(deps.ledger ? { ledger: deps.ledger } : {}),
    },
    manifest,
  );
  return {
    ok: true,
    suggestions: suggestWorkflows({
      ...input,
      ...(deps.readHostConfig ? { hostConfig: deps.readHostConfig() } : {}),
      ...(deps.registry ? { registry: deps.registry } : {}),
    }),
    notes,
  };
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
