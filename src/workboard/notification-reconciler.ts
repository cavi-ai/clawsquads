import { stat } from "node:fs/promises";
import type { NotificationState } from "../ledger/ports/notification-state.js";
import { directRunsDir, readDirectRunCheckpoints } from "../workflow/direct/direct-state.js";
import { listWorkflows, type SquadManifest } from "../manifest/squad-manifest.js";
import { latestWorkflowCards, pendingWorkflowApprovals, type PendingWorkflowApproval, type WorkflowBoardCard } from "../workflow/workflow-run.js";

const BOARDS_PER_PASS = 4;

export function hasWorkflowApprovalGates(manifest: SquadManifest) {
  return listWorkflows(manifest).some((workflow) => workflow.steps.some((step) => step.approval));
}

export function watchesWorkflowApprovals(manifest: SquadManifest, db: NotificationState) {
  return hasWorkflowApprovalGates(manifest) &&
    (manifest.modelRouting !== "local-only" || db.watching(manifest.id) || db.watchingDirect(manifest.id));
}

/** A host-confirmed unchanged revision returns the same cards, including on a closed panel. */
export function createNotificationReconciler() {
  let cursor: string | undefined;
  const observed = new WeakMap<WorkflowBoardCard[], SquadManifest>();
  const emptyDirect = new WeakMap<SquadManifest, bigint>();
  return {
    async directApprovals(manifest: SquadManifest, force: boolean) {
      if (!hasWorkflowApprovalGates(manifest)) return [];
      // Direct saves replace files atomically, so a changed checkpoint changes the directory.
      const revision = await stat(directRunsDir(manifest.id), { bigint: true }).then(s => s.mtimeNs, (error) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (revision === null || (!force && emptyDirect.get(manifest) === revision)) return [];
      const { approvals, empty } = await readDirectRunCheckpoints(manifest);
      if (empty) emptyDirect.set(manifest, revision);
      else emptyDirect.delete(manifest);
      return approvals;
    },
    tick(manifests: readonly SquadManifest[], db: NotificationState) {
      // Rotate even on read failures, so a slow board cannot starve other squads.
      const start = manifests.findIndex(({ id }) => id === cursor) + 1;
      const boards: string[] = [];
      for (let offset = 0; offset < manifests.length && boards.length < BOARDS_PER_PASS; offset++) {
        const manifest = manifests[(start + offset) % manifests.length]!;
        if (watchesWorkflowApprovals(manifest, db) || db.watching(manifest.id)) boards.push(manifest.id);
      }
      cursor = boards.at(-1);
      return boards;
    },
    inspect(manifest: SquadManifest, cards: WorkflowBoardCard[], pending?: PendingWorkflowApproval[], force = false) {
      // New routes and expired requests must be checked even at the same board revision.
      if (force) observed.delete(cards);
      else if (observed.get(cards) === manifest) return undefined;
      return pending ?? (hasWorkflowApprovalGates(manifest) ? pendingWorkflowApprovals(manifest, latestWorkflowCards(manifest.id, cards, "workboard")) : []);
    },
    complete(manifest: SquadManifest, cards: WorkflowBoardCard[]) {
      observed.set(cards, manifest);
    },
  };
}
