// The panel's write actions beyond a manifest edit: assign a Workboard card, confirm a dispatch,
// push a member's identity to the host, upsert the board's name, start a workflow's member steps as
// linked Workboard cards, ask the coordinator for a workflow or ephemeral-skill proposal, or
// reconcile board/memory provisioning, or list one folder for a Browse button (`browse-dir`, read-only).
// Pure module with every side effect injected, so each action is unit-tested without a subprocess;
// register.ts wires the real CLI runner, the shared identity-set core, and the existing Workboard
// helpers.
//
// `workflow-propose` and `scan-propose` are agent-authored PROPOSALS only: this module never writes
// a manifest. The operator reviews the proposal in the tab and it lands through the existing
// nonce-gated manifest-edit route, exactly like every other manifest change — see ask-coordinator.ts's
// own header. Do not "improve" either action into a direct write.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { listDirectories } from "../../host/dir-listing.js";
import { verifyModelRoutes } from "../../squad/routing/model-routing.js";
import { assertUniqueAgentClaims } from "../../squad/squad-registry.js";
import { runGradeSuggestionAction, runWorkflowGradeAction, runWorkflowRateAction } from "./panel-actions/audit-actions.js";
import { runAssign, runBranchReview, runCardApprove, runCardCancel, runCardReassign, runCardRetry, runCardReturn, runCardStart, runDispatch, runReviewDiscard } from "./panel-actions/board-actions.js";
import { browseDir } from "./panel-actions/browse-dir.js";
import { runClipCreate } from "./panel-actions/clip-actions.js";
import { runAvatarPackDesign, runDashboardDesign, runDashboardSeed, runSkinDesign } from "./panel-actions/dashboard-actions.js";
import {
  runOpenShellAllow,
  runOpenShellRevoke,
  runOpenShellPoliciesApply,
  runOpenShellPoliciesLint,
  runOpenShellPoliciesWrite,
} from "./panel-actions/openshell-actions.js";
import { runManifestBump, runManifestRestore, runManifestUndo } from "./panel-actions/history-actions.js";
import { runMemoryForget } from "./panel-actions/memory-actions.js";
import { runModelSuggest, runModelSuggestApply } from "./panel-actions/model-suggest-actions.js";
import { runProposerGrant, runSystemAgentSetup } from "./panel-actions/proposer-actions.js";
import { runScanPropose, runWorkshopTeach } from "./panel-actions/scan-and-workshop-actions.js";
import { runSwarmExport, runSwarmSync } from "./panel-actions/swarm-actions.js";
import { runWorkshopApply, runWorkshopDiscard, runWorkshopSuggest } from "./panel-actions/workshop-actions.js";
import { runWorkshopDraft } from "../../actions/workshop-draft-action.js";
import {
  runExportTemplates,
  runLibrarySetupAction,
  runReconcile,
  runRemoveSquad,
  runSetIdentity,
  runSquadProposalAction,
  runSquadUp,
  runUpsertBoard,
  SQUAD_PROPOSAL_ACTIONS,
} from "../../actions/squad-actions.js";
import type { LiveCardBrief, PanelActionDeps, PanelActionResult, SquadProposalActionDeps } from "../../actions/types.js";
import {
  runBoardAdapterList,
  runMemoryAdapterList,
  runWorkflowApproveAction,
  runWorkflowEngineCompare,
  runWorkflowEngineExport,
  runWorkflowEngineList,
  runWorkflowEngineResume,
  runWorkflowEngineRun,
  runWorkflowGraphImport,
  runWorkflowLobsterResume,
  runWorkflowLobsterRun,
  runWorkflowPropose,
  runWorkflowRefine,
  runWorkflowReject,
  runWorkflowStartAction,
} from "../../actions/workflow-actions.js";
import {
  runWorkflowLobsterDiscardCheckpoint,
  runWorkflowRepairPaths,
} from "../../actions/workflow-repair-actions.js";

export type { LiveCardBrief, PanelActionDeps, PanelActionResult, SquadProposalActionDeps };
export { browseDir, runProposerGrant, runSquadProposalAction, runSystemAgentSetup, SQUAD_PROPOSAL_ACTIONS };

/**
 * Runs one panel action against the current manifest. A recognised failure — a bad spec, a failed
 * subprocess, a refused identity write — comes back as `{ ok: false, errors }` for register.ts to
 * turn into a 422. An unexpected rejection (a dep throwing) propagates instead, exactly like
 * `writeManifest` in the sibling manifest-edit route, for the caller to turn into a 500.
 */
export async function runPanelAction(deps: PanelActionDeps, action: unknown, args: unknown): Promise<PanelActionResult> {
  if (action === "browse-dir") {
    return browseDir(deps.listDir ?? listDirectories, args);
  }
  if (typeof action === "string" && SQUAD_PROPOSAL_ACTIONS.has(action)) {
    return deps.squadProposals ? runSquadProposalAction(deps.squadProposals, action, args) : { ok: false, errors: [`${action} is not available on this install`] };
  }
  // Names an agent, not a squad, so it works before any squad exists.
  if (action === "proposer-grant") {
    return runProposerGrant(deps, args);
  }
  if (action === "system-agent-setup") {
    return runSystemAgentSetup(deps);
  }
  const manifest = deps.getManifest();
  if (!manifest) {
    return { ok: false, errors: ["no squad manifest configured"] };
  }
  const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
  if (action === "openshell-policies-apply" || action === "openshell-allow" || action === "openshell-revoke") {
    if (!deps.registry) return { ok: false, errors: ["Cannot verify agent ownership without the squad registry."] };
    try {
      assertUniqueAgentClaims(manifest, deps.registry);
    } catch (error) {
      return { ok: false, errors: [formatErrorMessage(error)] };
    }
  }
  if (manifest.modelRouting === "local-only" && typeof action === "string" && (
    ["scan-propose", "workshop-teach"].includes(action)
      || (action === "grade-suggestion" && a.decision === "apply")
  )) {
    try {
      await verifyModelRoutes(manifest, deps.run, deps.readHostConfig?.(), true, deps.callGateway);
    } catch (error) {
      return { ok: false, errors: [formatErrorMessage(error)] };
    }
  }
  switch (action) {
    case "assign":
      return runAssign(deps, manifest, a);
    case "card-start":
      return runCardStart(deps, manifest, a);
    case "card-cancel":
      return runCardCancel(deps, manifest, a);
    case "card-approve":
      return runCardApprove(deps, manifest, a);
    case "card-retry":
      return runCardRetry(deps, manifest, a);
    case "card-return":
      return runCardReturn(deps, manifest, a);
    case "card-reassign":
      return runCardReassign(deps, manifest, a);
    case "review-run":
      return runBranchReview(deps, manifest, a);
    case "review-discard":
      return runReviewDiscard(deps, manifest, a);
    case "dispatch":
      return runDispatch(deps, manifest, a);
    case "set-identity":
      return runSetIdentity(deps, manifest, a);
    case "upsert-board":
      return runUpsertBoard(deps, manifest);
    case "squad-up":
      return runSquadUp(deps, manifest, a);
    case "remove-squad":
      return runRemoveSquad(deps, manifest, a);
    case "library-setup":
      return runLibrarySetupAction(deps, manifest, a);
    case "export-templates":
      return runExportTemplates(deps, manifest, a);
    case "workflow-start":
      return runWorkflowStartAction(deps, manifest, a);
    case "workflow-lobster-run":
      return runWorkflowLobsterRun(deps, manifest, a);
    case "workflow-lobster-resume":
      return runWorkflowLobsterResume(deps, manifest, a);
    case "workflow-lobster-discard-checkpoint":
      return runWorkflowLobsterDiscardCheckpoint(deps, manifest, a);
    case "workflow-engine-list":
      return runWorkflowEngineList(deps);
    case "workflow-engine-export":
      return runWorkflowEngineExport(deps, manifest, a);
    case "workflow-engine-run":
      return runWorkflowEngineRun(deps, manifest, a);
    case "workflow-engine-resume":
      return runWorkflowEngineResume(deps, manifest, a);
    case "workflow-engine-compare":
      return runWorkflowEngineCompare(deps, manifest, a);
    case "workflow-graph-import":
      return runWorkflowGraphImport(deps, manifest, a);
    case "swarm-export":
      return runSwarmExport(deps, manifest, a);
    case "swarm-sync":
      return runSwarmSync(deps, manifest, a);
    case "memory-adapter-list":
      return runMemoryAdapterList(manifest);
    case "memory-forget":
      return runMemoryForget(deps, manifest, a);
    case "board-adapter-list":
      return runBoardAdapterList(manifest, deps);
    case "workflow-approve":
      return runWorkflowApproveAction(deps, manifest, a);
    case "workflow-propose":
      return runWorkflowPropose(deps, manifest, a);
    case "workflow-refine":
      return runWorkflowRefine(deps, manifest, a);
    case "workflow-repair-paths":
      return runWorkflowRepairPaths(deps, manifest, a);
    case "workflow-reject":
      return runWorkflowReject(deps, manifest, a);
    case "workflow-grade":
      return runWorkflowGradeAction(deps, manifest, a);
    case "workflow-rate":
      return runWorkflowRateAction(deps, manifest, a);
    case "grade-suggestion":
      return runGradeSuggestionAction(deps, manifest, a);
    case "scan-propose":
      return runScanPropose(deps, manifest, a);
    case "reconcile":
      return runReconcile(deps, manifest);
    case "workshop-teach":
      return runWorkshopTeach(deps, manifest, a);
    case "workshop-suggest":
      return runWorkshopSuggest(deps, manifest);
    case "workshop-item-apply":
      return runWorkshopApply(deps, manifest, a);
    case "workshop-item-draft":
      return runWorkshopDraft(deps, manifest, a);
    case "workshop-item-discard":
      return runWorkshopDiscard(deps, manifest, a);
    case "openshell-policies-write":
      return runOpenShellPoliciesWrite(manifest);
    case "openshell-policies-lint":
      return runOpenShellPoliciesLint(deps, manifest);
    case "openshell-policies-apply":
      return runOpenShellPoliciesApply(deps, manifest);
    case "openshell-allow":
      return runOpenShellAllow(deps, manifest, a);
    case "openshell-revoke":
      return runOpenShellRevoke(deps, manifest, a);
    case "manifest-undo":
      return runManifestUndo(deps, a);
    case "manifest-restore":
      return runManifestRestore(deps, a);
    case "manifest-bump":
      return runManifestBump(deps, a);
    case "model-suggest":
      return runModelSuggest(deps, manifest);
    case "model-suggest-apply":
      return runModelSuggestApply(deps, manifest, a);
    case "clip-create":
      return runClipCreate(deps, manifest, a);
    case "dashboard-design":
      return runDashboardDesign(deps, manifest, a);
    case "dashboard-seed":
      return runDashboardSeed(deps, manifest, a);
    case "skin-design":
      return runSkinDesign(deps, manifest, a);
    case "avatar-pack-design":
      return runAvatarPackDesign(deps, manifest, a);
    default:
      return { ok: false, errors: ["unknown action"] };
  }
}
