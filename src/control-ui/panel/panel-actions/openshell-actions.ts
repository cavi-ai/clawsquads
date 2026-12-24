import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { openshellPlugin } from "../../../host/host-sandbox.js";
import { buildOpenShellAllowArgs } from "../../../host/openshell/openshell-guard.js";
import {
  applySquadPoliciesToRunningSandboxes,
  generateMergedSquadOpenShellPolicy,
  generateSquadOpenShellPolicies,
  lintOpenShellPolicyYaml,
  writeSquadOpenShellPolicies,
} from "../../../host/openshell/openshell-policy.js";
import { defaultExec } from "../../../host/run-readiness.js";
import { manifestReadDigest } from "../../../manifest/squad-manifest-file.js";
import {
  OPENSHELL_BINARY_PATH_RE,
  OPENSHELL_HOST_RE,
  parseSquadManifest,
  type SquadManifest,
  type SquadOpenShellEndpoint,
} from "../../../manifest/squad-manifest.js";
import type { PanelActionDeps, PanelActionResult } from "../../../actions/types.js";

export async function runOpenShellPoliciesWrite(manifest: SquadManifest): Promise<PanelActionResult> {
  try {
    const written = await writeSquadOpenShellPolicies(manifest);
    return { ok: true, ...written };
  } catch (error) {
    return { ok: false, errors: [formatErrorMessage(error)] };
  }
}

export async function runOpenShellPoliciesLint(
  deps: Pick<PanelActionDeps, "readHostConfig" | "exec">,
  manifest: SquadManifest,
): Promise<PanelActionResult> {
  const plugin = openshellPlugin(deps.readHostConfig?.());
  const policies = generateSquadOpenShellPolicies(manifest);
  const merged = generateMergedSquadOpenShellPolicy(manifest);
  const results = await Promise.all([
    ...policies.map(async (policy) => ({
      memberId: policy.memberId,
      ...(await lintOpenShellPolicyYaml(policy.yaml, plugin, deps.exec)),
    })),
    lintOpenShellPolicyYaml(merged.yaml, plugin, deps.exec).then((res) => ({
      memberId: "squad-policy",
      ...res,
    })),
  ]);

  const allPassed = results.every((r) => r.ok);
  return { ok: true, results, allPassed };
}

export async function runOpenShellPoliciesApply(
  deps: Pick<PanelActionDeps, "run" | "readHostConfig" | "exec">,
  manifest: SquadManifest,
): Promise<PanelActionResult> {
  try {
    const plugin = openshellPlugin(deps.readHostConfig?.());
    const result = await applySquadPoliciesToRunningSandboxes(manifest, {
      run: deps.run,
      plugin,
      exec: deps.exec,
    });
    return { ok: true, ...result };
  } catch (error) {
    return { ok: false, errors: [formatErrorMessage(error)] };
  }
}

const ALLOW_TIMEOUT_MS = 20_000;

/** Puts a member's policy on that member's running sandboxes and returns the failures, one line each. */
async function applyMemberPolicy(
  deps: Pick<PanelActionDeps, "run" | "exec">,
  manifest: SquadManifest,
  member: string,
  plugin: ReturnType<typeof openshellPlugin>,
): Promise<string[]> {
  try {
    const applied = await applySquadPoliciesToRunningSandboxes(manifest, { run: deps.run, plugin, exec: deps.exec, memberId: member });
    return applied.failed.map((failure) => `${failure.sandbox}: ${failure.error}`);
  } catch (error) {
    return [formatErrorMessage(error)];
  }
}

/** The tab queues one retry. Only the execution hook opens that grant after policy enforcement. */
export async function runOpenShellAllow(
  deps: Pick<PanelActionDeps, "run" | "readHostConfig" | "exec" | "manifestPath" | "writeManifest" | "ledger" | "now" | "approvalVia" | "queueGuardRetry">,
  manifest: SquadManifest,
  args: Record<string, unknown>,
): Promise<PanelActionResult> {
  const member = typeof args.member === "string" ? args.member : "";
  const sandbox = typeof args.sandbox === "string" ? args.sandbox : "";
  const host = typeof args.host === "string" ? args.host : "";
  const binary = typeof args.binary === "string" ? args.binary : "";
  const port = typeof args.port === "number" ? args.port : 0;
  const scope = args.scope;
  const rawAccess = args.access === undefined ? "read-only" : args.access;
  const rawProtocol = args.protocol === undefined ? "rest" : args.protocol;
  const errors: string[] = [];
  const agent = generateSquadOpenShellPolicies(manifest).find((policy) => policy.memberId === member);
  if (!agent) errors.push("member has no OpenShell policy in this squad");
  if (!OPENSHELL_HOST_RE.test(host)) errors.push("host must be a valid hostname or IPv4 address");
  if (!OPENSHELL_BINARY_PATH_RE.test(binary)) errors.push("binary must be an absolute executable path in the sandbox");
  if (!Number.isInteger(port) || port < 1 || port > 65535) errors.push("port must be a whole number from 1 to 65535");
  if (scope !== "once" && scope !== "always") errors.push("scope must be once or always");
  if (rawAccess !== "read-only" && rawAccess !== "read-write") errors.push("access must be read-only or read-write");
  if (rawProtocol !== "rest" && rawProtocol !== "websocket") errors.push("protocol must be rest or websocket");
  if (errors.length || !agent) return { ok: false, errors };
  const access: "read-only" | "read-write" = rawAccess as "read-only" | "read-write";
  const protocol: "rest" | "websocket" = rawProtocol as "rest" | "websocket";

  const plugin = openshellPlugin(deps.readHostConfig?.());
  const match = { member: agent.agentId, host, port, sandbox, binary };
  const now = deps.now ?? Date.now;
  const denial = deps.ledger?.findGuardDenial(match);
  if (deps.approvalVia === "prompt" && (!denial || denial.id !== args.denialId || denial.decision)) {
    return { ok: false, errors: ["This blocked connection changed after the approval was requested."] };
  }
  const command = denial ? buildOpenShellAllowArgs(denial, plugin, { access, protocol }) : null;
  if (!command || !denial) return { ok: false, errors: ["OpenShell did not report this as a blocked connection that can be allowed"] };

  if (scope === "once") {
    if (deps.approvalVia !== "prompt") {
      if (denial.id !== args.denialId || denial.decision || access !== "read-only" || protocol !== "rest" ||
          !deps.queueGuardRetry?.(denial)) {
        return { ok: false, errors: ["This command is no longer available for a single retry. Refresh Guard."] };
      }
      return { ok: true, scope, queued: true };
    }
    try {
      await (deps.exec ?? defaultExec)(plugin.command, command, { timeout: ALLOW_TIMEOUT_MS });
    } catch (error) {
      return { ok: false, errors: [formatErrorMessage(error)] };
    }
    deps.ledger?.decideGuardDenials(match, "allowed-once", now());
    return { ok: true, scope };
  }

  if (!deps.writeManifest) return { ok: false, errors: ["openshell-allow is not available on this install"] };
  const draft = structuredClone(manifest);
  const target = [draft.coordinator, ...draft.specialists, ...draft.ephemerals].find((entry) => entry.id === member)!;
  const policy = (target.openshellPolicy ??= {});
  const endpoints = (policy.allowEndpoints ??= []);
  let endpoint: SquadOpenShellEndpoint | undefined = endpoints.find((entry) => entry.host.toLowerCase() === host.toLowerCase() && entry.port === port);
  if (!endpoint) {
    endpoint = { host, binaries: [binary], port, protocol, access };
    endpoints.push(endpoint);
  } else {
    if (endpoint.protocol !== protocol || endpoint.access !== access) {
      return { ok: false, errors: ["This endpoint already has different access or protocol settings. Edit its OpenShell policy to change them."] };
    }
    if (!endpoint.binaries.includes(binary)) {
      endpoint.binaries.push(binary);
    }
  }
  const parsed = parseSquadManifest(draft);
  if (!parsed.ok) return { ok: false, errors: parsed.errors };
  await deps.writeManifest(deps.manifestPath, parsed.manifest, { actor: deps.approvalVia ?? "tab", baseDigest: manifestReadDigest(manifest) });

  const applyErrors = await applyMemberPolicy(deps, parsed.manifest, member, plugin);
  deps.ledger?.decideGuardDenials({ member: agent.agentId, host, port, binary }, "allowed-always", now());
  return { ok: true, scope, endpoint, ...(applyErrors.length ? { applyErrors } : {}) };
}

/** Removes one endpoint from a member's manifest policy and puts the narrower policy on that member's running sandboxes. */
export async function runOpenShellRevoke(
  deps: Pick<PanelActionDeps, "run" | "readHostConfig" | "exec" | "manifestPath" | "writeManifest">,
  manifest: SquadManifest,
  args: Record<string, unknown>,
): Promise<PanelActionResult> {
  const member = typeof args.member === "string" ? args.member : "";
  const host = typeof args.host === "string" ? args.host : "";
  const port = typeof args.port === "number" ? args.port : 0;
  if (!deps.writeManifest) return { ok: false, errors: ["openshell-revoke is not available on this install"] };
  const draft = structuredClone(manifest);
  const target = [draft.coordinator, ...draft.specialists, ...draft.ephemerals].find((entry) => entry.id === member);
  const policy = target?.openshellPolicy;
  const allowed = policy?.allowEndpoints ?? [];
  const kept = allowed.filter((entry) => !(entry.host.toLowerCase() === host.toLowerCase() && entry.port === port));
  if (!target || !policy || kept.length === allowed.length) {
    return { ok: false, errors: [`${member || "This member"} has no allowed endpoint ${host}:${port}.`] };
  }
  if (kept.length) policy.allowEndpoints = kept;
  else delete policy.allowEndpoints;
  // A backed profile keeps its sandbox through its tool allowlist, even after its last grant is removed.
  if (!Object.keys(policy).length) delete target.openshellPolicy;
  const parsed = parseSquadManifest(draft);
  if (!parsed.ok) return { ok: false, errors: parsed.errors };
  await deps.writeManifest(deps.manifestPath, parsed.manifest, { actor: "tab", baseDigest: manifestReadDigest(manifest) });

  const applyErrors = await applyMemberPolicy(deps, parsed.manifest, member, openshellPlugin(deps.readHostConfig?.()));
  return { ok: true, member, host, port, ...(applyErrors.length ? { applyErrors } : {}) };
}
