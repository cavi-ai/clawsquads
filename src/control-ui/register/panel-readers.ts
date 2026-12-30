import path from "node:path";
import { baselinePolicyPath } from "../../host/openshell/openshell-policy.js";
import { listHostAgentsFromConfig } from "../../host/host-roster.js";
import { compareWorkflowGrades, latestWorkflowGrade } from "../../audit/workflow-trends.js";
import { listFirstClassMembers, listWorkflows, type SquadManifest } from "../../manifest/squad-manifest.js";
import { buildSyncContext, probeEphemeralSkills, probeOpenShellPolicy, probeProjectDirs, probeWorkflowDirs, runSquadDoctor, syncDoctorFields } from "../../squad/health/squad-doctor.js";
import { doctorContextFrom } from "../../squad/squad-registry.js";
import { usesOpenShell } from "../../host/host-sandbox.js";
import { viewPendingProposals } from "../../workflow/workflow-proposals.js";
import { boardPortFor } from "../../workboard/adapters/index.js";
import type { PanelWorkflowGradeSummary } from "../panel/panel-data.js";
import type { PanelWiring } from "./panel-wiring.js";
import type { ControlUiPanelDeps, PanelRouteContext } from "./types.js";

/** The per-manifest reads every snapshot is built from. */
export function createPanelReaders(wiring: PanelWiring, deps: ControlUiPanelDeps) {
  const { run, registry, readHostConfig, ledger, workflowProposals } = wiring;
  // The team method, run over one manifest: without live host context for every snapshot a GET or
  // action rebuilds, with it for the one save that gates on the result — the
  // manifest-edit route. `withSync` additionally fetches the Workboard/memory-tree facts
  // `board-sync`/`memory-sync` read (via `syncDoctorFields`) for the TEAM CHECK SYNC line —
  // every read/action snapshot the operator actually looks at, but never the save gate, which must
  // not pay a live Workboard round trip and a directory walk on every manifest touch.
  const doctorFor: PanelRouteContext["doctorFor"] = async (manifest, options = {}) => {
    const hostConfig = options.hostContext ? options.hostContext.hostConfig : readHostConfig();
    const hostCtx = options.hostContext ?? doctorContextFrom(registry, manifest.id);
    const syncCtx = options.withSync
      ? syncDoctorFields(
          await buildSyncContext(run, manifest, {
            memoryDir: deps.memoryDir,
            hostConfig,
            workboard: boardPortFor(manifest, { run, callGateway: wiring.directGateway, hostConfig, openclawWorkboard: deps.host?.workboard, readOnly: true }),
          }),
        )
      : {};
    const projectDirs = await probeProjectDirs(manifest);
    const workflowDirs = await probeWorkflowDirs(manifest);
    const manifestPath = registry.get(manifest.id)?.path;
    const ephemeralSkills = manifest.ephemerals.some((profile) => profile.skills?.length)
      ? await probeEphemeralSkills(manifest, {
        manifestDir: manifestPath ? path.dirname(manifestPath) : undefined,
        hostAgents: options.hostContext?.hostAgents ?? listHostAgentsFromConfig(hostConfig) ?? undefined,
        hostConfig,
      })
      : undefined;
    const policyCtx =
      options.hostContext && usesOpenShell(manifest, hostConfig)
        ? await probeOpenShellPolicy(hostConfig)
        : {};
    return runSquadDoctor(manifest, {
      ...hostCtx,
      ...syncCtx,
      ...policyCtx,
      projectDirs,
      workflowDirs,
      ephemeralSkills,
      hostConfig,
      openshellBaselinePath: baselinePolicyPath(),
      openshellUnapplied: deps.enforcement?.failures() ?? [],
    }).findings;
  };
  // SKILL CHANGES strip rows for the squad's standing members, read from the ledger's `skill_changes`
  // table. Pure lookup — no CLI call — so every snapshot rebuild can afford it.
  // Workflow proposals agents submitted (CLI or squad_workflow_propose), waiting for approval; each
  // carries the errors it has against the squad as it is now, so the tab shows those instead of Approve.
  const workflowProposalsFor = async (manifest: SquadManifest) =>
    viewPendingProposals(manifest, await workflowProposals.list(manifest.id), readHostConfig(), registry);
  const skillChangesFor = (manifest: SquadManifest) =>
    ledger
      .listSkillChanges(listFirstClassMembers(manifest).map((m) => m.id))
      .map((row) => ({ id: row.id, member: row.agentId, skillName: row.skillName, action: row.action, source: row.source, updatedAt: row.occurredAt }));
  const workflowGradesFor = (manifest: SquadManifest): Record<string, PanelWorkflowGradeSummary> => {
    if (ledger.unavailable) return {};
    const out: Record<string, PanelWorkflowGradeSummary> = Object.create(null);
    for (const workflow of listWorkflows(manifest)) {
      const list = ledger.listWorkflowGrades({ squad: manifest.id, workflow: workflow.id, limit: 50 });
      const latest = latestWorkflowGrade(list);
      if (!latest) continue;
      const trend = compareWorkflowGrades(list);
      out[workflow.id] = {
        latest,
        count: trend?.count ?? list.length,
        avgScore: trend?.rollingAvgScore ?? latest.overallScore,
        scoreDelta: trend?.scoreDelta ?? null,
        regressionAlert: trend?.regressionAlert ?? null,
        comparison: trend?.comparison,
      };
    }
    return out;
  };
  return { doctorFor, workflowProposalsFor, skillChangesFor, workflowGradesFor };
}
