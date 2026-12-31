import { agentSandboxMode, hasSharedBind } from "../../../host/host-sandbox.js";
import { compareWorkflowGrades, latestWorkflowGrade } from "../../../audit/workflow-trends.js";
import type { LedgerWorkflowGrade } from "../../../ledger/ports/workflow-grades.js";
import { listFirstClassMembers, listWorkflows, type SquadManifest } from "../../../manifest/squad-manifest.js";
import { reachableHosts } from "../../../squad/squad-context-hook.js";
import { explainMemberModel } from "../../../squad/routing/member-model.js";
import { resolveSquadPolicy } from "../../../squad/lifecycle/squad-provisioning.js";
import { sharedProfileRoutes, squadReadiness } from "../../../squad/health/squad-readiness.js";
import { hasEphemeralBacking } from "../../../profiles/ephemeral/ephemeral-backing.js";
import { resolveBoardAdapter, resolveBoardAdapterId } from "../../../workboard/adapters/index.js";
import type { LiveData } from "../live-data.js";

/** Both dashboard surfaces use this projection. A policy describes intent, a probe only checks readiness. */
export function memberMatrix(manifest: SquadManifest, config: unknown, live: LiveData, grades: LedgerWorkflowGrade[] = []) {
  const evidence: { member: string; memberLabel: string[]; cards: { id: string; title: string }[]; changes: { workflow: string; text: string }[] }[] = [];
  const workflows = listWorkflows(manifest).map((workflow) => {
    const history = grades.filter(g => g.squad === manifest.id && g.workflow === workflow.id);
    const grade = latestWorkflowGrade(history);
    const comparison = compareWorkflowGrades(history)?.comparison;
    return { workflow, grade, comparison };
  });
  const pendingCardIds = new Set((live.cards.ok ? live.cards.data.pendingApprovals : undefined)?.map((gate) => gate.cardId) ?? []);
  const members = listFirstClassMembers(manifest);
  const routes = new Map<string, { model?: string; source: string }>();
  const rows = members.map((member) => {
    const id = member.id;
    const observed = live.gateway.ok ? live.gateway.data[id] : undefined;
    const configured = explainMemberModel(manifest, id, config);
    routes.set(id, observed?.model && observed.model !== configured.model
      ? { model: observed.model, source: "Gateway" } : configured);
    const runtime = observed?.known && live.runs?.ok ? live.runs.data[id] : undefined;
    const shell = runtime?.openshell;
    const mode = agentSandboxMode(config, id);
    const isolation = !runtime ? (observed?.known === false ? "Missing agent" : "Unknown")
      : !runtime.sandboxed ? "Off"
      : [runtime.backend === "openshell" ? "OpenShell" : runtime.backend ?? "Unknown",
         mode === "non-main" ? "non-main only" : mode,
         shell ? (!shell.enabled ? "disabled" : shell.state === "ready" ? "gateway ready" : shell.state)
           : runtime.bindRefused ? "bind refused" : runtime.imagePresent === false ? "image missing" : undefined,
        ].filter(Boolean).join(" · ");
    const destinations = runtime?.sandboxed && runtime.backend === "openshell"
      ? reachableHosts(manifest, member).join(", ") || "None" : "—";
    const boardId = resolveBoardAdapterId(manifest, config);
    const handoff = !runtime ? "Unknown" : !runtime.sandboxed ? "Host"
      : runtime.backend === "openshell"
        ? (boardId === "openclaw" ? "Workboard" : boardId === "internal" ? "Internal board" : resolveBoardAdapter(manifest, config)?.label ?? boardId)
        : hasSharedBind(config, id, manifest) ? manifest.sharedMount : "No team bind";
    const model = live.usage.ok ? live.usage.data[id]?.model : undefined;
    const stamp = live.ledger?.ok ? live.ledger.data.stamps[id]?.at(-1) : undefined;
    const cards = live.cards.ok ? live.cards.data.list.filter(c => c.agentId === id).slice(0, 2) : [];
    const card = cards[0];
    const assigned = workflows.filter(({ workflow }) => workflow.steps.some((s) => s.runner === id));
    const changes = assigned.flatMap(({ workflow, grade, comparison }) => {
      if (!grade) return [];
      const suggestion = grade.suggestions.find(s => (s.status === "pending" || s.status === "proposed") &&
        (s.target === id || s.kind === "workflow_patch" || workflow.steps.some(step => step.id === s.target && step.runner === id)));
      const items: { workflow: string; text: string }[] = [];
      if (suggestion) items.push({ workflow: workflow.id, text: "Run " + grade.runNumber + " · " + suggestion.status + " · " + suggestion.summary });
      if (comparison?.change) items.push({ workflow: workflow.id, text: "Runs " + comparison.fromRun + " → " + grade.runNumber + " · " + comparison.change });
      return items;
    });
    const memberLabel = [member.identity?.name ?? id, member.role ?? member.tier];
    if (member.delegates?.length) memberLabel.push("Delegates to " + member.delegates.join(", "));
    const actionableApproval = card?.awaitingApproval && (card.awaitingDirectApproval || pendingCardIds.has(card.id));
    evidence.push({ member: id, memberLabel, cards: cards.map(({ id, title }) => ({ id, title })), changes });
    return [
      memberLabel.join(" · "), isolation, destinations, handoff,
      observed?.model ?? (member.model ? member.model + " (planned)" : configured.model ?? "Unknown"),
      model ?? "—",
      [member.skills?.join(", "), stamp?.skillsDigest.slice(0, 10)].filter(Boolean).join(" · ") || "—",
      assigned.map(({ workflow: w }) => w.name ?? w.id).join(", ") || "—",
      card ? (actionableApproval ? "Approval" : card.status) + " · " + card.title : "—",
    ];
  });
  const roster = live.gateway.ok ? live.gateway.data : undefined;
  const readiness = squadReadiness(resolveSquadPolicy(manifest, config), roster);
  const shared = sharedProfileRoutes(manifest, config, roster);
  for (const profile of manifest.ephemerals) {
    const id = profile.id;
    const backed = hasEphemeralBacking(profile);
    const assigned = workflows.filter(({ workflow }) => workflow.steps.some(s => s.ephemeral === id || s.runner === id));
    const route = backed || profile.model || profile.owner || profile.allowedModels?.length
      ? explainMemberModel(manifest, id, config)
      : shared(profile);
    routes.set(id, route);
    const recommendation = live.promotions?.find(p => p.id === id);
    const label = profile.memory ? "Hybrid" : backed ? "Scoped profile" : "On demand";
    const memberLabel = [profile.identity?.name ?? id, profile.role ?? label];
    if (profile.owner) memberLabel.push(profile.owner);
    const state = readiness.rows[rows.length]!.state;
    rows.push([
      memberLabel.join(" · "),
      backed ? "Dedicated agent · " + state : "Caller sandbox", "—", "Parent session",
      [route.model, route.source].filter(Boolean).join(" · "), "—",
      profile.skills?.join(", ") || "—", assigned.map(({ workflow }) => workflow.name ?? workflow.id).join(", ") || "—",
      recommendation ? `Review for ${recommendation.target} · ${recommendation.sessions} sessions` : "—",
    ]);
    evidence.push({ member: id, memberLabel, cards: [], changes: [] });
  }
  return {
    columns: ["Member", "Isolation", "Policy destinations", "Handoff", "Configured model", "Last model", "Skills / revision", "Workflows", "Latest card"],
    rows, evidence, routes: Object.fromEntries(routes),
    readiness,
  };
}
