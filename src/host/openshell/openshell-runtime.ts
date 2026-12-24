import { resolveAgentWorkspaceDir } from "openclaw/plugin-sdk/agent-runtime";
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import type { OpenClawPluginApi } from "../../../api.js";
import { parseJsonOutput } from "../../cli/cli-output.js";
import { listFirstClassMembers } from "../../manifest/squad-manifest.js";
import type { SquadRegistry } from "../../squad/squad-registry.js";
import { agentEntry, agentSandboxMode, agentSandboxScope, buildOpenShellBaseArgs, hostSandboxFacts, managedUsesOpenShell, openshellPlugin } from "../host-sandbox.js";
import { defaultExec, type ProbeExec } from "../run-readiness.js";
import type { OpenShellPolicyEnforcer } from "./openshell-enforce.js";

const SANDBOX_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SANDBOX_MISSING_RE = /\bsandbox not found\b|no such sandbox|does not exist/i;
const SANDBOX_GET_TIMEOUT_MS = 10_000;
const SANDBOX_DELETE_TIMEOUT_MS = 30_000;

function execErrorDetail(error: unknown): string {
  const e = error as { stderr?: unknown; stdout?: unknown; message?: unknown };
  return [e?.stderr, e?.stdout, e?.message]
    .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
    .join("\n") || formatErrorMessage(error);
}

/**
 * Deletes a dead `Error`-phase mirror sandbox so the next command recreates it.
 * Remote sandboxes fail fast without deletion so remote-only files are preserved.
 */
export async function recoverErrorOpenShellSandbox(
  sandboxName: string,
  sessionKey: string,
  config: unknown,
  signal?: AbortSignal,
  exec: ProbeExec = defaultExec,
): Promise<"ok" | "recreated"> {
  if (!SANDBOX_NAME_RE.test(sandboxName)) return "ok";
  const plugin = openshellPlugin(config);
  const command = plugin.command || "openshell";
  const base = [...buildOpenShellBaseArgs(plugin), "sandbox"];
  let stdout: string;
  try {
    const result = await exec(command, [...base, "get", sandboxName, "--output", "json"], {
      timeout: SANDBOX_GET_TIMEOUT_MS,
      ...(signal ? { signal } : {}),
    });
    stdout = result.stdout;
  } catch (error) {
    if (signal?.aborted) throw error;
    return "ok";
  }
  if (parseJsonOutput<{ phase?: unknown }>(stdout)?.phase !== "Error") return "ok";
  if (plugin.mode === "remote") {
    throw new Error(
      `OpenShell remote sandbox ${JSON.stringify(sandboxName)} is in phase "Error". Back up any needed remote files and recreate it with \`openclaw sandbox recreate --session ${sessionKey}\`.`,
    );
  }
  try {
    await exec(command, [...base, "delete", sandboxName], {
      timeout: SANDBOX_DELETE_TIMEOUT_MS,
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    if (!SANDBOX_MISSING_RE.test(execErrorDetail(error))) {
      throw new Error(`Could not remove failed OpenShell sandbox ${JSON.stringify(sandboxName)}: ${formatErrorMessage(error)}`);
    }
  }
  return "recreated";
}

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
    await recoverErrorOpenShellSandbox(sandbox.runtimeId, sessionKey, config, signal);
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
