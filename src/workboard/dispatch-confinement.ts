import type { HostReply, WorkboardDispatchReply } from "../host/host-port.js";
import { hostDefaultBackend, hostSandboxFacts } from "../host/host-sandbox.js";
import { listFirstClassMembers, type SquadManifest, type SquadWorkflow } from "../manifest/squad-manifest.js";
import { asRecord } from "../values.js";

const guidance = "A restricted Workboard card requires local workspace confinement. OpenShell does not provide it. Ask the operator to check a session-scoped Docker or Podman sandbox with `openclaw sandbox explain --agent <member-id>`.";
const unsandboxedRestrictedGuidance = "This Workboard card has restricted workspace access while its target agent is unsandboxed. Check that the agent's sandbox can provide the card's required workspace access.";

export type WorkboardBypassReason = "workboard-disabled" | "openshell-confinement";
export type WorkflowBypassCheck = { bypass: boolean; reason?: WorkboardBypassReason; runners: string[] };
export type EffectiveWorkflowExecution = {
  configuredEngine: string;
  effectiveEngine: string;
  bypassesWorkboard: boolean;
  reason?: WorkboardBypassReason;
  runners: string[];
};

const WORKBOARD_CONFINED_BACKENDS = new Set(["docker", "podman"]);

/** True when the host config explicitly turns off the Workboard plugin. */
export function workboardPluginDisabled(hostConfig: unknown): boolean {
  return asRecord(asRecord(asRecord(asRecord(hostConfig)?.plugins)?.entries)?.workboard)?.enabled === false;
}

/** Standing runners in `workflow` whose sandbox backend cannot satisfy Workboard's local workspace confinement check. */
export function workflowWorkboardConfinementRunners(
  manifest: SquadManifest,
  workflow: SquadWorkflow,
  hostConfig: unknown,
): string[] {
  const members = new Map(listFirstClassMembers(manifest).map((member) => [member.id, member]));
  const ephemeralIds = new Set(manifest.ephemerals.map((profile) => profile.id));
  const out = new Set<string>();
  for (const step of workflow.steps) {
    if (ephemeralIds.has(step.runner)) continue;
    const member = members.get(step.runner);
    const facts = hostSandboxFacts(hostConfig, step.runner);
    if (facts.sandboxed) {
      if (!WORKBOARD_CONFINED_BACKENDS.has(facts.backend.toLowerCase())) out.add(step.runner);
      continue;
    }
    if (member && member.source !== "host" && manifest.sandbox.enabled) {
      const planned = (manifest.sandbox.backend ?? hostDefaultBackend(hostConfig)).toLowerCase();
      if (!WORKBOARD_CONFINED_BACKENDS.has(planned)) out.add(step.runner);
    }
  }
  return [...out];
}

/** Whether executing `workflow` should skip Workboard cards (Workboard off or runners use OpenShell / non-local backend). */
export function shouldBypassWorkboardForWorkflow(
  manifest: SquadManifest,
  workflow: SquadWorkflow,
  hostConfig: unknown,
): WorkflowBypassCheck {
  if (workboardPluginDisabled(hostConfig)) {
    return { bypass: true, reason: "workboard-disabled", runners: [] };
  }
  const runners = workflowWorkboardConfinementRunners(manifest, workflow, hostConfig);
  if (runners.length > 0) {
    return { bypass: true, reason: "openshell-confinement", runners };
  }
  return { bypass: false, runners: [] };
}

/** Resolves the engine Control UI `"Start workflow"` / `clawsquads.workflow.start` actually executes. */
export function resolveEffectiveWorkflowExecution(
  manifest: SquadManifest,
  workflow: SquadWorkflow,
  hostConfig: unknown,
): EffectiveWorkflowExecution {
  const explicit = workflow.engine?.trim().toLowerCase() || manifest.workflowEngine?.trim().toLowerCase();
  const bypass = shouldBypassWorkboardForWorkflow(manifest, workflow, hostConfig);
  if (explicit === "direct") {
    return { configuredEngine: "direct", effectiveEngine: "direct", bypassesWorkboard: true, ...(bypass.reason ? { reason: bypass.reason } : {}), runners: bypass.runners };
  }
  if (!explicit && bypass.bypass) {
    return { configuredEngine: "workboard", effectiveEngine: "direct", bypassesWorkboard: true, reason: bypass.reason, runners: bypass.runners };
  }
  const engine = explicit || "workboard";
  return {
    configuredEngine: engine,
    effectiveEngine: engine,
    bypassesWorkboard: engine === "swarm" || engine === "langgraph",
    ...(bypass.reason ? { reason: bypass.reason } : {}),
    runners: bypass.runners,
  };
}

/** Only an explicit restriction and a known sandbox backend justify refusing a start locally. */
export function cardConfinementIssue(card: unknown, hostConfig: unknown): string | undefined {
  const record = asRecord(card);
  const automation = asRecord(asRecord(record?.metadata)?.automation);
  if (asRecord(automation?.workspaceAccess)?.unrestricted !== false || typeof record?.agentId !== "string" || !record.agentId.trim()) return;
  const { sandboxed, backend } = hostSandboxFacts(hostConfig, record.agentId);
  if (sandboxed && !WORKBOARD_CONFINED_BACKENDS.has(backend.toLowerCase())) return guidance;
}

/** A card's effective restriction can be known only to Workboard. Do not echo raw host details. */
export function confinementDiagnostic(errors: readonly unknown[]): string | undefined {
  for (const item of errors) {
    const error = typeof item === "string" ? item : asRecord(item)?.error;
    if (error === guidance) return guidance;
    if (error === unsandboxedRestrictedGuidance) return unsandboxedRestrictedGuidance;
    if (typeof error === "string" && /target sandbox backend does not provide local workspace confinement/i.test(error)) return guidance;
    if (typeof error === "string" && /target agent is not sandboxed for this restricted Workboard card/i.test(error)) return unsandboxedRestrictedGuidance;
  }
}

export function dispatchDiagnostic(reply: HostReply<WorkboardDispatchReply>): string | undefined {
  if (!reply.ok) return confinementDiagnostic(reply.errors);
  if (Array.isArray(reply.value.startFailures)) return confinementDiagnostic(reply.value.startFailures);
}
