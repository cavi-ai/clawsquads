// Read-only planning context tool for agents proposing a squad via `squad_propose`.
// Returns the caller's own identity/workspace, verified live host models (grouped by provider and
// local status), and classified host agents so a proposing agent never guesses model keys, misses
// itself as lead, or drags in unrelated/dead agents.
import fs from "node:fs/promises";
import { Type } from "typebox";

import type { OpenClawPluginApi } from "../../../api.js";
import { listHostAgents, listHostAgentsFromConfig } from "../../host/host-roster.js";
import { agentSandboxMode, hostSandboxFacts, openshellPlugin } from "../../host/host-sandbox.js";
import { openshellProbe } from "../../host/run-readiness.js";
import { GGUF_FAMILIES, searchGguf } from "../../host/catalog/gguf-discovery.js";
import { availableLocalModel, configuredModel, hostModelFallbacks } from "../../host/catalog/model-catalog.js";
import { listFirstClassMembers, MODEL_ROUTING } from "../../manifest/squad-manifest.js";
import { isOwnedBackingWorkspace, listEphemeralBackings } from "../../profiles/ephemeral/ephemeral-backing.js";
import type { ClawCommandRunner } from "../../runners/claws-add-runner.js";
import { listHostModelsFull } from "../health/squad-doctor.js";
import { pathsRelated } from "../method/squad-method-kit.js";
import type { SquadRegistry } from "../squad-registry.js";
import { parsePlanRoles, planRoleMatrix, planRolesSchema } from "../routing/plan-roles.js";
import { readReservedLaneModels } from "../routing/lane-model-policy.js";
import { modelProvider } from "../../values.js";

export type SquadPlanContextDeps = {
  registry: SquadRegistry;
  run: ClawCommandRunner;
  readHostConfig?: () => unknown;
  stat?: (target: string) => Promise<{ isDirectory(): boolean }>;
};

const probeOpenShell = openshellProbe();

/** Expose the runtime choice only. Connection details, mounts and policy paths stay on the host. */
async function openShellReadiness(config: unknown) {
  if (!config || typeof config !== "object" || Array.isArray(config)) return { enabled: null, state: "unknown" as const };
  const plugin = openshellPlugin(config);
  if (!plugin.enabled) return { enabled: false, state: "disabled" as const };
  return { enabled: true, state: await probeOpenShell(plugin) };
}

function attachedSandbox(config: unknown, id: string) {
  const mode = config ? agentSandboxMode(config, id) : "unknown";
  if (mode !== "all" && mode !== "non-main") return { mode: mode === "off" ? "off" : "unknown", backend: null };
  const { backend } = hostSandboxFacts(config, id);
  return { mode, backend: ["openshell", "docker", "ssh"].includes(backend) ? backend : "other" };
}

export async function buildSquadPlanContext(
  deps: SquadPlanContextDeps,
  options: { callerAgentId?: string; projectPath?: string; ggufSearch?: string; refreshModels?: boolean; roles?: unknown; modelRouting?: unknown } = {},
) {
  const { roles, mode } = parsePlanRoles(options.roles, options.modelRouting);
  const stat = deps.stat ?? ((target: string) => fs.stat(target));
  const hostConfig = await Promise.resolve().then(deps.readHostConfig).catch(() => undefined);
  const agentsFromConfig = listHostAgentsFromConfig(hostConfig);
  const [hostAgents, modelsFull, openshell] = await Promise.all([
    agentsFromConfig !== null ? Promise.resolve(agentsFromConfig) : listHostAgents(deps.run),
    listHostModelsFull(deps.run, { agentId: options.callerAgentId, refresh: options.refreshModels }),
    openShellReadiness(hostConfig),
  ]);

  const inSquadOf = new Map<string, string>();
  const backings = new Set<string>();
  const squads = deps.registry.list().map((entry) => {
    if (entry.manifest) for (const backing of listEphemeralBackings(entry.manifest)) backings.add(backing.agentId);
    const members = entry.manifest ? listFirstClassMembers(entry.manifest).map((m) => m.id) : [];
    for (const id of members) if (!inSquadOf.has(id)) inSquadOf.set(id, entry.id);
    return {
      id: entry.id,
      name: entry.manifest?.name ?? entry.id,
      members,
    };
  });

  const agents = await Promise.all(
    hostAgents.filter((agent) => !backings.has(agent.id) && !isOwnedBackingWorkspace(agent.id, agent.workspace)).map(async (agent) => {
      let workspaceExists: boolean | null = null;
      if (agent.workspace) {
        workspaceExists = await stat(agent.workspace).then(
          (info) => info.isDirectory(),
          () => false,
        );
      }
      const inSquad = inSquadOf.get(agent.id);
      const isSelf = options.callerAgentId !== undefined && agent.id === options.callerAgentId;
      const status = isSelf
        ? "self"
        : inSquad
          ? "in-squad"
          : workspaceExists === false
            ? "missing-workspace"
            : "active";
      const matchesProject = Boolean(
        options.projectPath && agent.workspace && pathsRelated(agent.workspace, options.projectPath),
      );
      return {
        id: agent.id,
        name: agent.identityName ?? agent.id,
        ...(agent.identityEmoji ? { emoji: agent.identityEmoji } : {}),
        ...(agent.workspace ? { workspace: agent.workspace } : {}),
        workspaceExists,
        ...(agent.model ? { model: agent.model } : {}),
        fallbacks: hostModelFallbacks(hostConfig, agent.id),
        sandbox: attachedSandbox(agentsFromConfig ? hostConfig : undefined, agent.id),
        ...(inSquad ? { inSquad } : {}),
        status,
        matchesProject,
      };
    }),
  );

  const models = modelsFull.map((model) => ({
    key: model.key,
    provider: modelProvider(model.key),
    name: model.name ?? model.key,
    available: model.available,
    local: model.local,
    ...(model.input ? { input: model.input } : {}),
    ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
    tags: model.tags,
  }));

  const availableModels = models.filter((model) => model.available === true);
  const providersAvailable = [...new Set(availableModels.map((model) => model.provider))].sort();
  const localModelsAvailable = availableModels.filter(availableLocalModel).map((model) => model.key);
  const caller = options.callerAgentId ? agents.find((agent) => agent.id === options.callerAgentId) ?? null : null;
  const defaults = (hostConfig as { agents?: { defaults?: { model?: unknown } } } | undefined)?.agents?.defaults;
  const primary = configuredModel(defaults?.model);

  return {
    caller,
    openshell,
    models,
    providersAvailable,
    localModelsAvailable,
    ...(roles.length || options.modelRouting !== undefined ? { modelRouting: mode } : {}),
    ...(roles.length ? {
      roleMatrix: planRoleMatrix(roles, modelsFull.map((model) => ({
        ...model, isDefault: primary ? model.key === primary : model.tags.includes("default"),
      })), mode),
    } : {}),
    ...(options.ggufSearch ? {
      discovery: await searchGguf(options.ggufSearch).then(
        (candidates) => ({ candidates }),
        () => ({ error: "Hugging Face search unavailable. Use OpenClaw's llama.cpp setup for native recommendations." }),
      ),
    } : {}),
    agents,
    pickerSize: hostAgents.length,
    reservedLaneModels: readReservedLaneModels(),
    squads,
  };
}

export function registerSquadPlanContextTool(api: OpenClawPluginApi, deps: SquadPlanContextDeps): void {
  api.registerTool(
    (ctx) => ({
      name: "squad_plan_context",
      label: "Squad plan context",
      description:
        "Inspect OpenShell readiness, agent sandboxes, host models and workspaces. Include roles for an advisory staffing and model matrix before squad_propose.",
      parameters: Type.Object({
        roles: Type.Optional(planRolesSchema),
        modelRouting: Type.Optional(Type.Union(MODEL_ROUTING.map((mode) => Type.Literal(mode)), {
          description: "Operator's routing preference for new roles. Omit to keep current routing.",
        })),
        refreshModels: Type.Optional(Type.Boolean({
          description: "Refresh the OpenClaw catalog after setup on request. May contact configured providers.",
        })),
        ggufSearch: Type.Optional(Type.Union(GGUF_FAMILIES.map((family) => Type.Literal(family)), {
          description: "Only when the operator asks for online recommendations, search Hugging Face for this GGUF family. Results are not runnable keys.",
        })),
        projectPath: Type.Optional(
          Type.String({ description: "Optional absolute project directory to match against host agent workspaces." }),
        ),
      }),
      async execute(_toolCallId, params) {
        const input = params && typeof params === "object" ? params as Record<string, unknown> : {};
        const details = await buildSquadPlanContext(deps, {
          callerAgentId: ctx.agentId,
          projectPath: typeof input.projectPath === "string" ? input.projectPath.trim() || undefined : undefined,
          roles: input.roles,
          modelRouting: input.modelRouting,
          refreshModels: input.refreshModels === true,
          ...(typeof input.ggufSearch === "string" ? { ggufSearch: input.ggufSearch } : {}),
        });
        const available = details.models.filter((model) => model.available === true);
        const lines = [
          `Caller: ${details.caller ? `${details.caller.id} (${details.caller.workspace ?? "no workspace"})` : ctx.agentId ?? "unknown"}`,
          `Current OpenClaw agent picker size: ${details.pickerSize} agent(s).`,
          ...(details.reservedLaneModels.length ? [`Reserved for non-lane use: ${details.reservedLaneModels.join(", ")}`] : []),
          `Available models: ${available.length} across providers [${details.providersAvailable.join(", ")}]${details.localModelsAvailable.length ? ` (local: ${details.localModelsAvailable.join(", ")})` : ""}`,
          `Verified keys (up to 24): ${JSON.stringify(available.slice(0, 24).map(({ key, local, input, contextWindow }) => ({ key, local, input, contextWindow })))}`,
          input.modelRouting !== undefined
            ? `Preserve ${details.modelRouting} in squad.modelRouting. Attached agents keep their existing model and fallbacks.`
            : "Ask whether to keep current routing, prefer local with cloud allowed, or require local only. Preserve this choice in squad.modelRouting. Attached agents keep their existing model and fallbacks.",
          ...(details.roleMatrix ? [
            `Advisory role matrix (${details.modelRouting}) ${JSON.stringify(details.roleMatrix)}`,
            "A null model means no verified match. Check required inputs and tool support in OpenClaw before assigning. Input support alone does not establish output generation.",
          ] : []),
          ...(details.discovery ? [`Hugging Face suggestions only: ${JSON.stringify(details.discovery)}. Verify tool use and eligibility through OpenClaw before assignment.`] : []),
          `OpenShell probe: ${details.openshell.state}. New squads default to host runtime (sandbox: { enabled: false }); opt in to OpenShell or Docker when isolation is needed.`,
          "Attached agents keep their sandbox settings. Non-main mode leaves the main session unsandboxed.",
          `Host agents: ${details.agents.map((a) => `${a.id}[${a.status}${a.matchesProject ? ",project-match" : ""}, sandbox=${a.sandbox.backend ? a.sandbox.backend + "/" : ""}${a.sandbox.mode}, model=${a.model ?? "unknown"}, fallbacks=${a.fallbacks?.join(",") ?? "unknown"}]`).join(", ")}`,
          "Default to ephemerals for task-scoped lanes: choose runtime-scoped lanes first and attach suitable existing agents, including yourself when leading the project workspace. Give every new standing identity its own why explaining why reuse and a one-run lane do not fit. Runtime-scoped ephemerals (isolation omitted or \"runtime\") enforce tools.allow, tools.deny, tools.rules, and skills at runtime with ZERO persistent backing agents, picker entries, or extra workspaces. Only isolation: \"backing\", memory: \"private\" (persistent cross-session memory), or per-profile openshellPolicy creates a persistent backing agent and workspace — those require a backingWhy, picker-delta review, and explicit operator approval of exact backing IDs before creation. Ephemeral model and modelWhy are optional (omit to inherit the host default; set an exact provider/model key and modelWhy when specializing a lane).",
        ];
        return {
          content: [{ type: "text", text: lines.join("\n") }],
          details,
        };
      },
    }),
    { name: "squad_plan_context" },
  );
}
