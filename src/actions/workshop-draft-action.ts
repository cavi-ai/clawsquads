import { listWorkflows, type SquadManifest } from "../manifest/squad-manifest.js";
import { workflowRevision } from "../workflow/workflow-run.js";
import { findWorkshopItem, type WorkshopDeps } from "../workshop/workshop.js";
import { str } from "./helpers.js";
import type { PanelActionResult } from "./types.js";
import { runWorkflowPropose, runWorkflowRefine } from "./workflow-actions.js";
import { runWorkflowRepairPaths, type WorkflowDesignDeps } from "./workflow-repair-actions.js";

export async function runWorkshopDraft(
  deps: WorkflowDesignDeps & { workshop?: WorkshopDeps },
  manifest: SquadManifest,
  args: Record<string, unknown>,
): Promise<PanelActionResult> {
  const id = str(args.id)?.trim();
  if (!id) return { ok: false, errors: ["workshop-item-draft needs id"] };
  if (!deps.workshop) return { ok: false, errors: ["workshop-item-draft is not available on this install"] };
  const found = await findWorkshopItem(deps.workshop, manifest, id, str(args.digest)?.trim());
  if (!found.ok) return found;
  const { item } = found;
  if (item.source !== "suggestion") return { ok: false, errors: [`${id} already holds a workflow proposal.`] };

  if (item.targetWorkflowId) {
    const target = listWorkflows(manifest).find((workflow) => workflow.id === item.targetWorkflowId);
    if (!target) return { ok: false, errors: [`no workflow ${JSON.stringify(item.targetWorkflowId)} in squad ${manifest.id}`] };
    const result = item.kind === "workflow-tmp-path"
      ? await runWorkflowRepairPaths(deps, manifest, { workflowId: target.id })
      : await runWorkflowRefine(deps, manifest, { workflow: target, instruction: item.draftInstruction });
    return result.ok
      ? { ...result, targetWorkflowId: target.id, editing: true, sourceRevision: workflowRevision(target), signalId: item.id }
      : result;
  }
  const result = await runWorkflowPropose(deps, manifest, { goal: item.draftInstruction, project: item.project });
  return result.ok ? { ...result, editing: Boolean(result.replacesExisting), signalId: item.id } : result;
}
