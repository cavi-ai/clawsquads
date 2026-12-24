import type { HostReply, WorkboardDispatchReply } from "../host/host-port.js";
import { hostSandboxFacts } from "../host/host-sandbox.js";
import { asRecord } from "../values.js";

const guidance = "A restricted Workboard card requires local workspace confinement. OpenShell does not provide it. Ask the operator to check a session-scoped Docker or Podman sandbox with `openclaw sandbox explain --agent <member-id>`.";

/** Only an explicit restriction and a known sandbox backend justify refusing a start locally. */
export function cardConfinementIssue(card: unknown, hostConfig: unknown): string | undefined {
  const record = asRecord(card);
  const automation = asRecord(asRecord(record?.metadata)?.automation);
  if (asRecord(automation?.workspaceAccess)?.unrestricted !== false || typeof record?.agentId !== "string" || !record.agentId.trim()) return;
  const { sandboxed, backend } = hostSandboxFacts(hostConfig, record.agentId);
  if (sandboxed && !["docker", "podman"].includes(backend.toLowerCase())) return guidance;
}

/** A card's effective restriction can be known only to Workboard. Do not echo raw host details. */
export function confinementDiagnostic(errors: readonly unknown[]): string | undefined {
  for (const item of errors) {
    const error = typeof item === "string" ? item : asRecord(item)?.error;
    if (error === guidance) return guidance;
    if (typeof error === "string" && /target sandbox backend does not provide local workspace confinement/i.test(error)) return guidance;
  }
}

export function dispatchDiagnostic(reply: HostReply<WorkboardDispatchReply>): string | undefined {
  if (!reply.ok) return confinementDiagnostic(reply.errors);
  if (Array.isArray(reply.value.startFailures)) return confinementDiagnostic(reply.value.startFailures);
}
