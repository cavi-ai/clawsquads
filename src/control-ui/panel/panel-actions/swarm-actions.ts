import type { PanelActionDeps, PanelActionResult } from "../../../actions/types.js";
import { listWorkflows, type SquadManifest } from "../../../manifest/squad-manifest.js";
import { exportSquadSwarmBundle, ingestSwarmRun, SWARM_FILES } from "../../../swarm/swarm-sync.js";
import { isSafeRunId } from "../../../swarm/swarm-paths.js";
import { readSwarmOverview } from "../../data/views/swarm-data.js";

export async function runSwarmExport(
  deps: PanelActionDeps,
  manifest: SquadManifest,
  args: Record<string, unknown>,
): Promise<PanelActionResult> {
  const workflowId = typeof args.workflowId === "string" ? args.workflowId.trim() : "";
  const workflows = listWorkflows(manifest);
  const workflow = workflowId ? workflows.find((entry) => entry.id === workflowId) : workflows[0];
  if (workflowId && !workflow) return { ok: false, errors: [`workflow ${workflowId} was not found`] };

  const runId = typeof args.runId === "string" ? args.runId.trim() : "";
  const now = new Date(deps.now?.() ?? Date.now());
  const result = await exportSquadSwarmBundle(manifest, workflow, { ...(runId ? { runId } : {}), now: () => now });
  if (!result.ok) return result;

  return {
    ok: true,
    runId: result.runId,
    engine: "acp-swarm",
    createdAt: now.toISOString(),
    files: [SWARM_FILES.plan, SWARM_FILES.workers, SWARM_FILES.profiles, SWARM_FILES.brief, SWARM_FILES.events],
    swarm: await readSwarmOverview(manifest, result.runId),
  };
}

export async function runSwarmSync(
  deps: PanelActionDeps,
  manifest: SquadManifest,
  args: Record<string, unknown>,
): Promise<PanelActionResult> {
  const requestedRunId = typeof args.runId === "string" ? args.runId.trim() : "";
  if (!requestedRunId) return { ok: false, errors: ["Select a Swarm run to sync."] };
  if (!isSafeRunId(requestedRunId)) return { ok: false, errors: ["invalid swarm run id"] };

  const now = new Date(deps.now?.() ?? Date.now());
  const result = await ingestSwarmRun(manifest, requestedRunId, { persist: true, now: () => now });
  if (!result.ok) return result;
  return { ok: true, syncedAt: now.toISOString(), swarm: await readSwarmOverview(manifest, requestedRunId, result.state) };
}
