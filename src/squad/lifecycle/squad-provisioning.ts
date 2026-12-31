// Resolve one immutable plan for preview, apply and up. Only the locked writer mutates host settings.
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { mutateConfigFile } from "openclaw/plugin-sdk/config-mutation";

import { parseJsonOutput } from "../../cli/cli-output.js";
import { configuredAgentModel } from "../../host/catalog/model-catalog.js";
import { listHostAgentsFromConfig } from "../../host/host-roster.js";
import { agentEntry, hostDefaultBackend, hostSandboxFacts, OPEN_SHELL_IMAGE, OPEN_SHELL_SETUP, openshellPlugin, usesOpenShell } from "../../host/host-sandbox.js";
import { resolveHostSwarmConfig } from "../../host/swarm-config.js";
import {
  baselinePolicyPath, creationPolicyError, formatOpenShellRemediation, lintOpenShellPolicyFile, lintOpenShellPolicyYaml,
  renderBaselineOpenShellPolicy, requiredLandlock, writeBaselineOpenShellPolicy, writeSquadOpenShellPolicies,
} from "../../host/openshell/openshell-policy.js";
import { openshellProbe } from "../../host/run-readiness.js";
import { listFirstClassMembers, listSharedMembers, squadHostBoundary, type SquadManifest } from "../../manifest/squad-manifest.js";
import { applyBackingConfig, backingApprovalMessage, collectorRunsAsCaller, listEphemeralBackings } from "../../profiles/ephemeral/ephemeral-backing.js";
import { profilesForCaller, runtimeLaneToolGrants } from "../../profiles/ephemeral/ephemeral-profile.js";
import type { ClawCommandRunner } from "../../runners/claws-add-runner.js";
import { enforceLocalRoutes, verifyModelRoutes } from "../routing/model-routing.js";
import { applyMemberConfigPatch, buildMemberConfigPatch, type HostConfigDraft } from "../squad-config-patch.js";
import { runSquadDoctor } from "../health/squad-doctor.js";
import { memberPolicyAction, type SquadConfiguredAction, type SquadPlan } from "./squad-plan.js";
import { assertUniqueAgentClaims, isAuthorizedSharedRef, type SquadRegistry } from "../squad-registry.js";

export function resolveSquadPolicy(manifest: SquadManifest, hostConfig: unknown,
  actions: SquadConfiguredAction[] = listFirstClassMembers(manifest).map(member => memberPolicyAction(manifest, member))) {
  const attachedIds = new Set(actions.filter((a) => a.kind === "attach").map((a) => a.agentId));
  const backings = listEphemeralBackings(manifest);
  const missingBackings = backings.filter((entry) => !agentEntry(hostConfig, entry.agentId));
  const defaultBackend = hostDefaultBackend(hostConfig);
  const patch = buildMemberConfigPatch(actions, {
    // Local-only policy pins every route after checking for a conflicting primary.
    hasModel: (id) => manifest.modelRouting !== "local-only" && Boolean(agentEntry(hostConfig, id) && configuredAgentModel(hostConfig, id)),
    hasAgent: (id) => Boolean(agentEntry(hostConfig, id)),
    sandboxEnabled: manifest.sandbox.enabled,
    hostSandboxed: (id) => hostSandboxFacts(hostConfig, id).sandboxed,
    hostBackend: (id) => attachedIds.has(id) ? hostSandboxFacts(hostConfig, id).backend : defaultBackend,
    sharedDir: path.resolve(manifest.sharedDir),
    backings,
    runtimeLaneTools: (id) => runtimeLaneToolGrants(profilesForCaller(manifest, id)),
    hasCallableLanes: (id) => profilesForCaller(manifest, id).length > 0,
    allowSelfCollectorTarget: (id) => {
      const swarm = resolveHostSwarmConfig(hostConfig, id);
      return swarm.enabled && Boolean(swarm.defaultAgentId) && profilesForCaller(manifest, id).some(collectorRunsAsCaller);
    },
    sharedMemberIds: listSharedMembers(manifest).map((ref) => ref.id),
  });
  return { manifest, hostConfig, hostBoundary: squadHostBoundary(manifest), attachedIds, backings, missingBackings, defaultBackend, patch };
}

export function resolveProvisioning(manifest: SquadManifest, plan: SquadPlan, hostConfig: unknown) {
  const actions = plan.actions.filter((a) => a.kind === "agent" || a.kind === "template" || a.kind === "attach");
  const policy = resolveSquadPolicy(manifest, hostConfig, actions);
  const plugin = openshellPlugin(hostConfig);
  const landlock = requiredLandlock(manifest);
  const baseline = usesOpenShell(manifest, hostConfig)
    ? plugin.policy ?? baselinePolicyPath(undefined, landlock)
    : undefined;
  const image = baseline ? plugin.from ?? OPEN_SHELL_IMAGE : undefined;
  return { ...policy, plugin, landlock, baseline, image };
}

type Provisioning = ReturnType<typeof resolveProvisioning>;
const probe = openshellProbe();

function checkLocalPrimaries(plan: Provisioning, config: unknown): void {
  if (plan.manifest.modelRouting !== "local-only") return;
  for (const member of listFirstClassMembers(plan.manifest)) {
    if (member.source === "host" || !agentEntry(config, member.id)) continue;
    // A newly installed template brings its own default until its first configuration.
    if (member.source === "template" && !agentEntry(plan.hostConfig, member.id)) continue;
    const current = configuredAgentModel(config, member.id);
    if (current && current !== member.model) {
      throw new Error(`The OpenClaw model for ${member.id} differs from its local-only assignment. Review the model before applying.`);
    }
  }
}

function assertSharedMemberGrants(manifest: SquadManifest, registry: SquadRegistry): void {
  for (const ref of listSharedMembers(manifest)) {
    const home = registry.byMember(ref.id)?.manifest;
    if (!isAuthorizedSharedRef(home, manifest, ref.id)) {
      throw new Error(`Shared member ${ref.id} must belong to ${ref.homeSquad} and authorize ${manifest.id} in sharedWith.`);
    }
  }
}

/** Fail before creating directories or agents, even for manifests written outside the wizard. */
export function assertBackingApproval(plan: Provisioning, approvedBackings: readonly string[] = []): void {
  const unapproved = plan.missingBackings.filter((entry) => !approvedBackings.includes(entry.agentId));
  if (unapproved.length) throw new Error(backingApprovalMessage(unapproved.map((entry) => entry.agentId)));
  const unexpected = approvedBackings.filter((id) => !plan.backings.some((entry) => entry.agentId === id));
  if (unexpected.length) throw new Error(`These backing IDs are not declared by the squad: ${unexpected.join(", ")}. Review the current plan.`);
}

export async function checkProvisioning(plan: Provisioning, run: ClawCommandRunner, registry: SquadRegistry, approvedBackings?: readonly string[]): Promise<void> {
  const { manifest, hostConfig, baseline, plugin, landlock } = plan;
  assertUniqueAgentClaims(manifest, registry);
  assertSharedMemberGrants(manifest, registry);
  if (!hostConfig || typeof hostConfig !== "object") throw new Error("Unable to read Gateway settings. Check the Gateway and retry.");
  checkLocalPrimaries(plan, hostConfig);
  const hostAgents = listHostAgentsFromConfig(hostConfig) ?? undefined;
  if (manifest.sandbox.enabled && !manifest.sandbox.backend && !["docker", "openshell"].includes(plan.defaultBackend)
    && (plan.backings.length || Object.keys(plan.patch.agents.entries).some((id) => !plan.attachedIds.has(id)))) {
    throw new Error("Select OpenShell or Docker explicitly. This Gateway uses an unsupported sandbox backend.");
  }
  const { findings } = runSquadDoctor(manifest, { hostConfig, hostAgents });
  const errors = findings.filter((f) => f.severity === "error" &&
    (f.code.startsWith("openshell-") || f.code === "backing-conflict" || f.code === "ephemeral-unenforced" || f.code === "profile-memory"));
  if (errors.length) throw new Error(errors.map((f) => [f.message, f.fix].filter(Boolean).join(" ")).join("\n"));
  assertBackingApproval(plan, approvedBackings);
  if (baseline) {
    if (plugin.policy) {
      const error = await creationPolicyError(plugin.policy, landlock);
      if (error) throw new Error(error);
    }
    const state = await probe(plugin);
    if (state !== "ready") throw new Error(formatOpenShellRemediation(state) ?? "OpenShell readiness is unknown. Check the Gateway or explicitly select Docker.");
    const lint = plugin.policy
      ? await lintOpenShellPolicyFile(plugin.policy, plugin)
      : await lintOpenShellPolicyYaml(renderBaselineOpenShellPolicy(landlock), plugin);
    if (!lint.ok) throw new Error(lint.output);
    const inspected = await run(["plugins", "inspect", "openshell", "--runtime", "--json"]);
    const backend = parseJsonOutput<{ plugin?: { id?: string; enabled?: boolean; status?: string } }>(inspected.stdout)?.plugin;
    if (inspected.code !== 0 || backend?.id !== "openshell" || backend.enabled !== true || backend.status !== "loaded") {
      throw new Error(`OpenClaw could not load the OpenShell plugin. ${OPEN_SHELL_SETUP}`);
    }
  }
  await verifyModelRoutes(manifest, run, hostConfig);
}

/** Compare only owned fields, excluding credentials and unrelated host settings. */
function projection(entry: Record<string, unknown> | undefined) {
  if (!entry) return undefined;
  const { model, utilityModel, modelPolicy, sandbox, subagents, tools, memory } = entry;
  return { model, utilityModel, modelPolicy, sandbox, subagents, tools, memory };
}

export function mismatchedEntries(expected: HostConfigDraft, actual: unknown, ids: string[]): string[] {
  return ids.filter((id) => {
    const wanted = projection(agentEntry(expected, id));
    return !wanted || !isDeepStrictEqual(wanted, projection(agentEntry(actual, id)));
  });
}

/** Config and the Gateway creation policy are published in the same lease, before any new run. */
export async function commitProvisioning(
  plan: Provisioning, mutateConfig: typeof mutateConfigFile, writeBindAllowlist: boolean, registry: SquadRegistry,
) {
  const { manifest, patch, backings, defaultBackend, attachedIds, baseline, image, plugin, landlock, hostBoundary } = plan;
  const policies: string[] = [];
  if (baseline) {
    if (!plugin.policy) policies.push(await writeBaselineOpenShellPolicy(undefined, landlock));
    policies.push(...(await writeSquadOpenShellPolicies(manifest)).files);
  }
  const expected: HostConfigDraft = { agents: { entries: {} } };
  const ids = Object.keys(patch.agents.entries);
  const mutation = await mutateConfig({
    mutate: async (config) => {
      assertUniqueAgentClaims(manifest, registry);
      assertSharedMemberGrants(manifest, registry);
      const draft = config as HostConfigDraft;
      checkLocalPrimaries(plan, draft);
      if (hostDefaultBackend(draft) !== defaultBackend && !manifest.sandbox.backend) {
        throw new Error("The Gateway sandbox default changed. Review the plan again.");
      }
      for (const id of attachedIds) {
        if (!isDeepStrictEqual(hostSandboxFacts(draft, id), hostSandboxFacts(plan.hostConfig, id))) {
          throw new Error(`The sandbox settings for ${id} changed. Review the plan again.`);
        }
      }
      for (const backing of backings) {
        if (!draft.agents?.entries?.[backing.agentId]) {
          throw new Error(`Backing agent ${backing.agentId} is missing. Run clawsquads up to register it.`);
        }
      }
      if (baseline) {
        const current = openshellPlugin(draft);
        if (!isDeepStrictEqual(current, plugin)) throw new Error("OpenShell settings changed. Review the plan again.");
        const error = await creationPolicyError(baseline, landlock);
        if (error) throw new Error(error);
        const plugins = (draft.plugins ??= {});
        const entries = (plugins.entries ??= {});
        const entry = (entries.openshell ??= { enabled: true });
        const settings = entry.config ??= {};
        if (!current.policy) settings.policy = baseline;
        if (!current.from) settings.from = image;
      }
      const backingIds = applyBackingConfig(draft, backings, { sandbox: manifest.sandbox, hostDefaultBackend: defaultBackend, hostBoundary });
      applyMemberConfigPatch(draft, patch, { writeBindAllowlist, attachedIds });
      enforceLocalRoutes(draft, manifest);
      for (const id of [...ids, ...backingIds]) expected.agents!.entries![id] = structuredClone(draft.agents?.entries?.[id]);
    },
  });
  return { policies, expected, ids: Object.keys(expected.agents!.entries!), baseline, image, persisted: mutation.persistedSourceConfig };
}

export async function verifyProvisioning(
  run: ClawCommandRunner,
  written: Awaited<ReturnType<typeof commitProvisioning>>,
): Promise<string[]> {
  // The native writer can return the persisted source. Otherwise read once for the whole roster.
  if (written.baseline) {
    let saved = written.persisted && openshellPlugin(written.persisted);
    if (!saved) {
      const result = await run(["config", "get", "plugins.entries.openshell", "--json"]);
      if (result.code === 0) saved = openshellPlugin({ plugins: { entries: { openshell: parseJsonOutput(result.stdout) } } });
    }
    if (!saved?.enabled || saved.policy !== written.baseline || saved.from !== written.image) {
      throw new Error("Gateway config did not retain the OpenShell backend, image and creation policy.");
    }
  }
  if (written.persisted) return mismatchedEntries(written.expected, written.persisted, written.ids);
  const got = await run(["config", "get", "agents.entries", "--json"]);
  const entries = got.code === 0 ? parseJsonOutput(got.stdout) : undefined;
  return mismatchedEntries(written.expected, { agents: { entries } }, written.ids);
}
