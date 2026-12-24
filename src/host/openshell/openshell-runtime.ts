import { resolveAgentWorkspaceDir } from "openclaw/plugin-sdk/agent-runtime";
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import type { OpenClawPluginApi } from "../../../api.js";
import { listFirstClassMembers } from "../../manifest/squad-manifest.js";
import type { SquadRegistry } from "../../squad/squad-registry.js";
import { agentEntry, agentSandboxMode, agentSandboxScope, hostSandboxFacts, managedUsesOpenShell, openshellPlugin } from "../host-sandbox.js";
import type { OpenShellPolicyEnforcer } from "./openshell-enforce.js";

/** Resolve through OpenClaw so workspace selection, runtime identity, SSH and creation policy stay native. */
export async function resolveOpenShellRuntime(agentId: string, sessionKey: string, config: unknown, signal?: AbortSignal): Promise<string> {
  const cfg = config as OpenClawPluginApi["config"];
  const { resolveSandboxContext } = await import("openclaw/plugin-sdk/agent-harness-runtime");
  const sandbox = await resolveSandboxContext({
    config: cfg, agentId, sessionKey, workspaceDir: resolveAgentWorkspaceDir(cfg, agentId), abortSignal: signal,
  });
  try {
    if (!sandbox?.enabled || sandbox.backendId !== "openshell" || sandbox.backend?.id !== "openshell" ||
        !sandbox.runtimeId || sandbox.backend.runtimeId !== sandbox.runtimeId) {
      throw new Error("OpenClaw did not resolve an isolated OpenShell runtime for this session.");
    }
    // OpenShell creates a sandbox lazily on the first command. Start it under the no-network
    // creation policy before granting this member's endpoints or dispatching any user command.
    signal?.throwIfAborted();
    const identity = await sandbox.backend.runShellCommand({ script: "/usr/bin/id -u", signal });
    if (identity.code !== 0 || !/^[1-9]\d*$/.test(identity.stdout.toString().trim())) {
      throw new Error("The OpenShell sandbox did not confirm a non-root user.");
    }
    return sandbox.runtimeId;
  } finally {
    sandbox?.[Symbol.dispose]?.();
  }
}

/** An explicit operator check uses a fixed session, never a user-supplied command or workspace. */
export function registerOpenShellVerification(
  api: OpenClawPluginApi, registry: SquadRegistry, enforcer: OpenShellPolicyEnforcer, readConfig: () => unknown,
): void {
  api.registerGatewayMethod?.("clawsquads.openshell.verify", async ({ params, respond }) => {
    try {
      const manifest = typeof params.squadId === "string" ? registry.get(params.squadId)?.manifest : undefined;
      const member = manifest && listFirstClassMembers(manifest).find((m) => m.id === params.memberId);
      const cfg = readConfig();
      if (!manifest || !managedUsesOpenShell(manifest, cfg) || !member ||
          member.source === "host" || registry.byMember(member.id)?.manifest?.id !== manifest.id ||
          !agentEntry(cfg, member.id) || agentSandboxMode(cfg, member.id) !== "all" ||
          agentSandboxScope(cfg, member.id) !== "session" || hostSandboxFacts(cfg, member.id).backend !== "openshell" ||
          !openshellPlugin(cfg).enabled) {
        respond(false, undefined, { code: "INVALID_REQUEST", message: "Choose a provisioned, managed OpenShell member with per-session isolation." });
        return;
      }
      const key = `agent:${member.id}:clawsquads-check`;
      enforcer.invalidate(key);
      const result = await enforcer.ensureBefore(member.id, key);
      if (result.state === "failed") throw new Error(result.error);
      const applied = enforcer.status().find((entry) => entry.sessionKey === key && entry.agentId === member.id);
      if (!applied || result.state !== "applied") throw new Error("OpenShell did not confirm this member's policy.");
      respond(true, { squadId: manifest.id, memberId: member.id, sandbox: applied.sandbox, policyHash: applied.policyHash });
    } catch (error) {
      respond(false, undefined, { code: "UNAVAILABLE", message: formatErrorMessage(error) });
    }
  }, { scope: "operator.admin" });
}
