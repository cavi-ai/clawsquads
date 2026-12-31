import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { bumpManifestVersion, ManifestConflictError, restoreManifestRevision, undoManifestChange } from "../../../manifest/squad-history.js";
import { SquadManifestError } from "../../../manifest/squad-manifest-file.js";
import { boardPortFor } from "../../../workboard/adapters/index.js";
import { restoreWithWorkflowScheduleCleanup } from "../../../workflow/workflow-schedules.js";
import { isSquadVersionPart } from "../../../manifest/squad-version.js";
import { str } from "../../../actions/helpers.js";
import type { PanelActionDeps, PanelActionResult } from "../../../actions/types.js";

const STALE = "this squad changed after this page read it. The page now shows the squad as it is.";
const UNDO_STALE_MESSAGE = `Not undone: ${STALE}`;

const MANIFEST_HISTORY_ACTIONS: readonly unknown[] = ["manifest-undo", "manifest-restore", "manifest-bump"];
/** True for the tab actions that rewrite the manifest from the copy of it the page holds. */
export const isManifestHistoryAction = (action: unknown): boolean => MANIFEST_HISTORY_ACTIONS.includes(action);

function refused(what: string, error: unknown): PanelActionResult {
  if (error instanceof ManifestConflictError) return { ok: false, errors: [`${what}: ${STALE}`] };
  return { ok: false, errors: [`${what}: ${formatErrorMessage(error)}`, ...(error instanceof SquadManifestError ? error.errors : [])] };
}

/** Restores the manifest as it was before the last change; the manifest it replaces is kept as a revision. */
export async function runManifestUndo(deps: Pick<PanelActionDeps, "manifestPath" | "run" | "callGateway" | "getManifest" | "readHostConfig" | "workboard">, args: Record<string, unknown>): Promise<PanelActionResult> {
  const baseDigest = str(args.baseDigest);
  if (!baseDigest) return { ok: false, errors: [UNDO_STALE_MESSAGE] };
  try {
    const workboard = boardPortFor(deps.getManifest?.(), { run: deps.run, callGateway: deps.callGateway, hostConfig: deps.readHostConfig?.(), workboard: deps.workboard, readOnly: true });
    const { restored, current } = await restoreWithWorkflowScheduleCleanup(deps.run, deps.manifestPath, undefined, (cleanup) =>
      undoManifestChange(deps.manifestPath, { actor: "tab", workboard, ...cleanup, baseDigest }),
    );
    return { ok: true, restored, rev: current.rev };
  } catch (error) {
    if (error instanceof ManifestConflictError) return { ok: false, errors: [UNDO_STALE_MESSAGE] };
    return { ok: false, errors: [`Not undone: ${formatErrorMessage(error)}`] };
  }
}

/** Makes a kept revision the manifest again; the manifest it replaces is kept as a revision. */
export async function runManifestRestore(deps: Pick<PanelActionDeps, "manifestPath" | "run" | "callGateway" | "getManifest" | "readHostConfig" | "workboard">, args: Record<string, unknown>): Promise<PanelActionResult> {
  const baseDigest = str(args.baseDigest);
  if (!baseDigest) return { ok: false, errors: [`Not restored: ${STALE}`] };
  const rev = args.rev;
  if (typeof rev !== "number" || !Number.isInteger(rev) || rev < 1) return { ok: false, errors: ["Not restored: manifest-restore needs rev"] };
  try {
    const workboard = boardPortFor(deps.getManifest?.(), { run: deps.run, callGateway: deps.callGateway, hostConfig: deps.readHostConfig?.(), workboard: deps.workboard, readOnly: true });
    const current = await restoreWithWorkflowScheduleCleanup(deps.run, deps.manifestPath, rev, (cleanup) =>
      restoreManifestRevision(deps.manifestPath, rev, { actor: "tab", workboard, ...cleanup, baseDigest }),
    );
    return { ok: true, restored: rev, rev: current.rev };
  } catch (error) {
    return refused("Not restored", error);
  }
}

/** Raises one part of the squad's version; the manifest it replaces is kept as a revision. */
export async function runManifestBump(deps: Pick<PanelActionDeps, "manifestPath">, args: Record<string, unknown>): Promise<PanelActionResult> {
  const baseDigest = str(args.baseDigest);
  if (!baseDigest) return { ok: false, errors: [`Version not raised: ${STALE}`] };
  if (!isSquadVersionPart(args.part)) return { ok: false, errors: ["Version not raised: manifest-bump needs part: major, minor or patch"] };
  try {
    const { from, to, current } = await bumpManifestVersion(deps.manifestPath, args.part, { actor: "tab", baseDigest });
    return { ok: true, from, to, rev: current.rev };
  } catch (error) {
    return refused("Version not raised", error);
  }
}
