// Generates, writes, lints, and applies least-privilege OpenShell 0.1.12 YAML policies for squad
// members and tool-scoped ephemeral profiles.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parse as parseYaml } from "yaml";

import { parseJsonOutput } from "../../cli/cli-output.js";
import { pathState } from "../../fs-probe.js";
import { atomicWrite } from "../../memory/fact-file.js";
import type { OpenShellLandlockMode, SquadManifest } from "../../manifest/squad-manifest.js";
import type { ClawCommandResult, ClawCommandRunner } from "../../runners/claws-add-runner.js";
import { buildOpenShellBaseArgs, openshellPlugin, type OpenShellPluginInfo } from "../host-sandbox.js";
import {
  baselinePolicyPath,
  generateMergedSquadOpenShellPolicy,
  generateSquadOpenShellPolicies,
  memberPolicyPath,
  mergedSquadPolicyPath,
  renderBaselineOpenShellPolicy,
  requiredLandlock,
  squadPoliciesDir,
  type MemberOpenShellPolicy,
} from "./openshell-policy-render.js";
import { defaultExec, openshellProbe, type OpenShellProbe, type OpenShellState, type ProbeExec } from "../run-readiness.js";
import { fail, failureText, type Failure } from "../../values.js";

export {
  baselinePolicyPath,
  generateMemberOpenShellPolicy,
  generateMergedSquadOpenShellPolicy,
  generateSquadOpenShellPolicies,
  memberNetworkPolicies,
  memberPolicyPath,
  mergedSquadPolicyPath,
  openShellPolicyRoot,
  renderBaselineOpenShellPolicy,
  requiredLandlock,
  squadPoliciesDir,
  type MemberOpenShellPolicy,
  type MergedSquadOpenShellPolicy,
} from "./openshell-policy-render.js";

const SANDBOX_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const POLICY_TIMEOUT_MS = 10_000;
// A cold sandbox can take a full ten-second supervisor poll to acknowledge a policy update.
const POLICY_LOAD_SECONDS = 15;
const OWNER_ONLY = { mode: 0o600, dirMode: 0o700 } as const;
const inFlightSandboxList = new WeakMap<ClawCommandRunner, Promise<ClawCommandResult>>();

export function listOpenShellSandboxes(run: ClawCommandRunner): Promise<ClawCommandResult> {
  const existing = inFlightSandboxList.get(run);
  if (existing) return existing;
  const next = run(["sandbox", "list", "--json"]).finally(() => {
    if (inFlightSandboxList.get(run) === next) inFlightSandboxList.delete(run);
  });
  inFlightSandboxList.set(run, next);
  return next;
}

export type OpenShellPolicyLintResult = {
  ok: boolean;
  skipped?: boolean;
  output: string;
};

export type WrittenSquadOpenShellPolicies = {
  dir: string;
  mergedPath: string;
  files: string[];
};

export type ApplySquadPoliciesResult = {
  dir: string;
  mergedPath: string;
  written: string[];
  sandboxes: number;
  applied: Array<{ sandbox: string; memberId: string; policyPath: string }>;
  failed: Array<{ sandbox: string; memberId: string; error: string }>;
};

export async function writeBaselineOpenShellPolicy(root?: string, landlock: OpenShellLandlockMode = "best_effort"): Promise<string> {
  const target = baselinePolicyPath(root, landlock);
  await atomicWrite(target, renderBaselineOpenShellPolicy(landlock), OWNER_ONLY);
  return target;
}

function landlockMismatch(policy: unknown, required: OpenShellLandlockMode): string | undefined {
  const mode = (policy as { landlock?: { compatibility?: unknown } } | undefined)?.landlock?.compatibility;
  if (required === "hard_requirement" && mode !== required) {
    return "OpenShell requires landlock.compatibility hard_requirement at creation. A network policy update cannot change it.";
  }
}

/** Native OpenShell applies the configured file before the first tool can create its runtime. */
export async function creationPolicyError(file: string | undefined, required: OpenShellLandlockMode): Promise<string | undefined> {
  if (!file || !path.isAbsolute(file)) return "Configure an absolute OpenShell creation policy path with network_policies: {}.";
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > 1024 * 1024 || stat.nlink !== 1 || (stat.mode & 0o022) !== 0) {
      return "The OpenShell creation policy must be a private, regular file without links.";
    }
    const policy = parseYaml(await fs.readFile(file, "utf8"), { maxAliasCount: 0 });
    const network = policy?.network_policies;
    if (!network || typeof network !== "object" || Object.getPrototypeOf(network) !== Object.prototype || Object.keys(network).length) {
      return "The OpenShell creation policy must explicitly set network_policies: {} before the first command.";
    }
    return landlockMismatch(policy, required);
  } catch {
    return "OpenShell creation policy could not be read and verified. Use valid YAML with network_policies: {}.";
  }
}

/** Materializes per-member YAML policies and merged `squad-policy.yaml` under `<root>/<squadId>/`. */
export async function writeSquadOpenShellPolicies(
  manifest: SquadManifest,
  memberId?: string,
  root?: string,
  policies = generateSquadOpenShellPolicies(manifest),
): Promise<WrittenSquadOpenShellPolicies> {
  const dir = squadPoliciesDir(manifest.id, root);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const files: string[] = [];

  for (const policy of policies) {
    if (memberId && policy.memberId !== memberId) continue;
    const file = memberPolicyPath(manifest.id, policy.memberId, root);
    await atomicWrite(file, policy.yaml, OWNER_ONLY);
    files.push(file);
  }
  const mergedPath = mergedSquadPolicyPath(manifest.id, root);
  if (!memberId) {
    await atomicWrite(mergedPath, generateMergedSquadOpenShellPolicy(manifest).yaml, OWNER_ONLY);
    files.push(mergedPath);
  }

  return { dir, mergedPath, files };
}

function execErrorText(error: unknown): string {
  const e = error as { stderr?: unknown; stdout?: unknown; message?: unknown };
  return [e?.stderr, e?.stdout, e?.message]
    .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
    .map((part) => part.trim())
    .join("\n");
}

/** Validates an authored policy YAML file offline using `openshell policy lint`. */
export async function lintOpenShellPolicyFile(
  policyPath: string,
  plugin: Pick<OpenShellPluginInfo, "command"> = { command: "openshell" },
  exec: ProbeExec = defaultExec,
): Promise<OpenShellPolicyLintResult> {
  try {
    const { stdout, stderr } = await exec(plugin.command || "openshell", ["policy", "lint", policyPath], {
      timeout: POLICY_TIMEOUT_MS,
    });
    return { ok: true, output: (stdout || stderr || "Policy is valid").trim() };
  } catch (error) {
    if ((error as { code?: unknown } | undefined)?.code === "ENOENT") {
      return { ok: false, skipped: true, output: "openshell CLI not installed" };
    }
    return { ok: false, output: execErrorText(error) || "openshell policy lint failed" };
  }
}

async function withPolicyFile<T>(
  content: string,
  use: (policyPath: string) => Promise<T>,
  fileName = "policy.yaml",
): Promise<T> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-openshell-"));
  const tempFile = path.join(tempDir, fileName);
  try {
    await fs.writeFile(tempFile, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
    return await use(tempFile);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Writes YAML text to a temporary file, runs `openshell policy lint`, and cleans up. */
export function lintOpenShellPolicyYaml(
  yaml: string,
  plugin: Pick<OpenShellPluginInfo, "command"> = { command: "openshell" },
  exec: ProbeExec = defaultExec,
): Promise<OpenShellPolicyLintResult> {
  return withPolicyFile(yaml, (policyPath) => lintOpenShellPolicyFile(policyPath, plugin, exec));
}

/**
 * Replaces the network rules of the sandbox's base policy and waits for the sandbox to accept them.
 * A running sandbox rejects changes to the other sections, so those are sent back as read.
 */
export async function applyOpenShellPolicyToSandbox(
  sandboxName: string,
  policy: Pick<MemberOpenShellPolicy, "networkPolicies" | "landlock">,
  plugin: Pick<OpenShellPluginInfo, "command" | "gateway" | "gatewayEndpoint" | "workspace">,
  exec: ProbeExec = defaultExec,
  signal?: AbortSignal,
): Promise<{ ok: true; output: string } | Failure> {
  if (typeof sandboxName !== "string" || !SANDBOX_NAME_RE.test(sandboxName)) {
    return fail(`invalid sandbox name: ${sandboxName}`);
  }
  const command = plugin.command || "openshell";
  const base = [...buildOpenShellBaseArgs(plugin), "policy"];
  try {
    signal?.throwIfAborted();
    const got = await exec(command, [...base, "get", sandboxName, "--base", "--output", "json"], {
      timeout: POLICY_TIMEOUT_MS,
      ...(signal ? { signal } : {}),
    });
    const current = parseJsonOutput<{ policy?: unknown }>(got.stdout)?.policy;
    if (!current || typeof current !== "object" || Array.isArray(current)) {
      return fail(`OpenShell returned no base policy for ${sandboxName}`);
    }
    const error = landlockMismatch(current, policy.landlock);
    if (error) return fail(error);
    const next = JSON.stringify({ ...current, network_policies: policy.networkPolicies });
    const { stdout, stderr } = await withPolicyFile(next, (policyPath) => {
      signal?.throwIfAborted();
      return exec(command, [
        ...base, "set", sandboxName, "--policy", policyPath, "--wait", "--timeout", String(POLICY_LOAD_SECONDS),
      ], { timeout: POLICY_LOAD_SECONDS * 1000 + POLICY_TIMEOUT_MS, ...(signal ? { signal } : {}) });
    }, "policy.json");
    return { ok: true, output: (stdout || stderr || "Policy applied").trim() };
  } catch (error) {
    return fail(execErrorText(error) || "openshell policy set failed");
  }
}

type SandboxListEntry = { containerName?: unknown; backendId?: unknown; sessionKey?: unknown; running?: unknown };

async function readSandboxList(run: ClawCommandRunner): Promise<SandboxListEntry[]> {
  const listed = await listOpenShellSandboxes(run);
  if (listed.code !== 0) {
    throw new Error(listed.stderr.trim() || listed.stdout.trim() || "openclaw sandbox list failed");
  }
  const parsed =
    parseJsonOutput<{ containers?: SandboxListEntry[] }>(listed.stdout) ??
    parseJsonOutput<{ containers?: SandboxListEntry[] }>(listed.stderr);
  if (!Array.isArray(parsed?.containers)) throw new Error("OpenClaw returned an invalid sandbox list");
  return parsed.containers;
}

/** Explicit operator actions may target only running, unambiguously owned sandbox names. */
export function selectOpenShellSandboxes(
  entries: SandboxListEntry[],
  policies: MemberOpenShellPolicy[],
  filter: { sandboxName?: string; memberId?: string } = {},
): Map<string, MemberOpenShellPolicy> {
  const targets = new Map<string, MemberOpenShellPolicy>();
  const scopes = new Map<string, string | undefined>();
  const conflicts = new Set<string>();
  for (const entry of entries) {
    // The native backend registers the runtime before the first tool creates it.
    if (entry?.backendId !== "openshell" || entry.running === false) continue;
    const { containerName: name, sessionKey } = entry;
    if (filter.sandboxName && name !== filter.sandboxName) continue;
    const key = typeof sessionKey === "string" && sessionKey ? sessionKey : undefined;
    if (typeof name === "string") {
      if (scopes.has(name) && scopes.get(name) !== key) conflicts.add(name);
      scopes.set(name, key);
    }
    if (!key) {
      if (filter.sandboxName) throw new Error("OpenShell sandbox has no registry scope");
      continue;
    }
    const owner = policies.find(({ agentId }) => key === `agent:${agentId}` || key.startsWith(`agent:${agentId}:`));
    if (!owner || (filter.memberId && filter.memberId !== owner.memberId)) continue;
    if (typeof name !== "string" || !SANDBOX_NAME_RE.test(name)) throw new Error("Invalid OpenShell sandbox name");
    if (entry.running !== true) throw new Error(`OpenShell sandbox ${name} has unknown runtime state`);
    targets.set(name, owner);
  }
  for (const name of conflicts) {
    if (targets.has(name)) throw new Error(`OpenShell sandbox ${name} has conflicting scope records`);
  }
  return targets;
}

/** Materializes squad policies and applies each member's policy to its running OpenShell sandbox(es). */
export async function applySquadPoliciesToRunningSandboxes(
  manifest: SquadManifest,
  deps: {
    run: ClawCommandRunner;
    plugin: Pick<OpenShellPluginInfo, "command" | "gateway" | "gatewayEndpoint" | "workspace">;
    exec?: ProbeExec;
    memberId?: string;
    sandboxName?: string;
    root?: string;
  },
): Promise<ApplySquadPoliciesResult> {
  const exec = deps.exec ?? defaultExec;
  const policies = generateSquadOpenShellPolicies(manifest);
  if (deps.memberId && !policies.some((policy) => policy.memberId === deps.memberId)) {
    throw new Error(`No enforceable OpenShell policy for ${deps.memberId}. An ephemeral needs an explicit tool allowlist for a backing agent.`);
  }

  const selected = [...selectOpenShellSandboxes(await readSandboxList(deps.run), policies, deps)];
  if (deps.sandboxName && !selected.length) {
    throw new Error("No running OpenShell sandbox with that name belongs to the selected squad member(s)");
  }
  const written = await writeSquadOpenShellPolicies(manifest, deps.memberId ?? (deps.sandboxName ? selected[0]?.[1].memberId : undefined), deps.root, policies);
  const applied: ApplySquadPoliciesResult["applied"] = [];
  const failed: ApplySquadPoliciesResult["failed"] = [];
  for (const [sandbox, policy] of selected) {
    const res = await applyOpenShellPolicyToSandbox(sandbox, policy, deps.plugin, exec);
    if (res.ok) applied.push({ sandbox, memberId: policy.memberId, policyPath: memberPolicyPath(manifest.id, policy.memberId, deps.root) });
    else failed.push({ sandbox, memberId: policy.memberId, error: failureText(res) });
  }

  return {
    dir: written.dir,
    mergedPath: written.mergedPath,
    written: written.files,
    sandboxes: selected.length,
    applied,
    failed,
  };
}

export type MemberOpenShellDrift = {
  memberId: string;
  agentId: string;
  tier: "coordinator" | "specialist" | "ephemeral";
  networkMode: "none" | "restricted";
  sandbox?: string;
  status: "synced" | "drifted" | "no-sandbox" | "unknown";
  driftDetail?: string;
};

export type SquadOpenShellStatus = {
  squadId: string;
  pluginEnabled: boolean;
  cliState: OpenShellState;
  remediation?: string;
  baselinePolicyPath: string;
  baselinePolicyExists: boolean;
  /** The error code when the baseline file is there but cannot be read. */
  baselinePolicyUnreadable?: string;
  configuredPolicyPath?: string;
  policyAligned: boolean;
  members: MemberOpenShellDrift[];
};

export function formatOpenShellRemediation(state: OpenShellState): string | undefined {
  switch (state) {
    case "unreachable":
      return "Check `openshell status` and `openshell gateway list`. For a stopped local Homebrew gateway, run `openshell doctor check` then `brew services run openshell`. Retry after `openshell sandbox list` succeeds.";
    case "not-installed":
      return "OpenShell CLI is not installed on PATH. Install openshell >= 0.1.12 and verify `openshell --version`.";
    case "outdated":
      return "Installed OpenShell CLI is too old (missing --annotation support). Upgrade openshell to >= 0.1.12.";
    default:
      return undefined;
  }
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Reports OpenShell daemon readiness, baseline policy alignment, and per-member live sandbox drift. */
export async function inspectSquadOpenShellStatus(
  manifest: SquadManifest,
  deps: {
    hostConfig: unknown;
    run: ClawCommandRunner;
    exec?: ProbeExec;
    root?: string;
    probe?: OpenShellProbe;
  },
): Promise<SquadOpenShellStatus> {
  const exec = deps.exec ?? defaultExec;
  const plugin = openshellPlugin(deps.hostConfig);
  const landlock = requiredLandlock(manifest);
  const basePath = baselinePolicyPath(deps.root, landlock);
  const baseline = await pathState(basePath);
  const baselinePolicyExists = baseline.state === "present" && baseline.stat.isFile();
  const policyAligned = !(await creationPolicyError(plugin.policy, landlock));
  const probe = deps.probe ?? openshellProbe(exec);
  const cliState = await probe({
    command: plugin.command,
    ...(plugin.gateway ? { gateway: plugin.gateway } : {}),
    ...(plugin.gatewayEndpoint ? { gatewayEndpoint: plugin.gatewayEndpoint } : {}),
    ...(plugin.workspace ? { workspace: plugin.workspace } : {}),
  });
  const remediation = formatOpenShellRemediation(cliState);
  const policies = generateSquadOpenShellPolicies(manifest);

  const runningByMember = new Map<string, Set<string>>();
  let listError: string | undefined;
  if (cliState === "ready") {
    try {
      for (const [name, owner] of selectOpenShellSandboxes(await readSandboxList(deps.run), policies)) {
        const sandboxes = runningByMember.get(owner.memberId) ?? new Set<string>();
        sandboxes.add(name);
        runningByMember.set(owner.memberId, sandboxes);
      }
    } catch (error) {
      listError = execErrorText(error) || "OpenClaw sandbox list failed";
    }
  }

  const command = plugin.command || "openshell";
  const base = [...buildOpenShellBaseArgs(plugin), "policy"];
  async function inspectSandbox(sandbox: string, expectedNet: string, required: OpenShellLandlockMode): Promise<Pick<MemberOpenShellDrift, "sandbox" | "status" | "driftDetail">> {
    try {
      const got = await exec(command, [...base, "get", sandbox, "--base", "--output", "json"], { timeout: POLICY_TIMEOUT_MS });
      const current = parseJsonOutput<{ policy?: { network_policies?: unknown } }>(got.stdout)?.policy;
      if (!current || typeof current !== "object" || Array.isArray(current)) {
        return { sandbox, status: "unknown", driftDetail: "OpenShell returned no base policy" };
      }
      const mismatch = landlockMismatch(current, required);
      if (mismatch) return { sandbox, status: "drifted", driftDetail: mismatch };
      const liveNet = canonicalJson(current.network_policies ?? {});
      return liveNet === expectedNet
        ? { sandbox, status: "synced" }
        : { sandbox, status: "drifted", driftDetail: "live network_policies differ from manifest policy" };
    } catch (error) {
      return { sandbox, status: "unknown", driftDetail: execErrorText(error) || "policy get failed" };
    }
  }

  const members = await Promise.all(
    policies.map(async ({ memberId, agentId, tier, networkMode, networkPolicies, landlock }): Promise<MemberOpenShellDrift> => {
      const member = { memberId, agentId, tier, networkMode };
      const sandboxes = runningByMember.get(memberId);
      if (!sandboxes?.size) {
        return {
          ...member,
          status: cliState === "ready" && !listError ? "no-sandbox" : "unknown",
          ...(listError ? { driftDetail: listError } : {}),
        };
      }
      const expected = canonicalJson(networkPolicies);
      const checks = await Promise.all([...sandboxes].map((sandbox) => inspectSandbox(sandbox, expected, landlock)));
      const status = checks.find((check) => check.status === "drifted") ??
        checks.find((check) => check.status === "unknown") ?? checks[0]!;
      return { ...member, ...status };
    }),
  );

  return {
    squadId: manifest.id,
    pluginEnabled: plugin.enabled,
    cliState,
    ...(remediation ? { remediation } : {}),
    baselinePolicyPath: basePath,
    baselinePolicyExists,
    ...(baseline.state === "unreadable" ? { baselinePolicyUnreadable: baseline.code } : {}),
    ...(plugin.policy ? { configuredPolicyPath: plugin.policy } : {}),
    policyAligned,
    members,
  };
}
