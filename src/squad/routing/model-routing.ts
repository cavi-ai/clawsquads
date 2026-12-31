import { availableLocalModel, configuredAgentModel, configuredChildModel, strictHostRoute, type ModelFact } from "../../host/catalog/model-catalog.js";
import { listHostAgents, listHostAgentsFromConfig } from "../../host/host-roster.js";
import { agentEntry } from "../../host/host-sandbox.js";
import { listFirstClassMembers, listSharedMembers, profilePermittedModels, type SquadManifest, type SquadWorkflow } from "../../manifest/squad-manifest.js";
import { backingAgentId, hasEphemeralBacking, listEphemeralBackings } from "../../profiles/ephemeral/ephemeral-backing.js";
import type { ClawCommandRunner } from "../../runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "../../runners/gateway-rpc.js";
import { listHostModelsFull } from "../health/squad-doctor.js";
import { acpDispatchIssue, needsDispatchCheck } from "../member-runtime.js";
import { isAuthorizedSharedRef, sharedWorkflowProfileError, type SquadRegistry } from "../squad-registry.js";
import type { WorkboardCardRecord, WorkboardPort } from "../../host/host-port.js";
import { failureText } from "../../values.js";

export type SetupModelChoices = {
  coordinatorModel?: string;
  specialistModel?: string;
  roleModels?: Record<string, string>;
};

function setupKey(key: unknown, label: string): string {
  if (typeof key !== "string" || !key || /[\s*\x00-\x1f\x7f]/.test(key)) {
    throw new Error(`Choose a model from the OpenClaw catalog for ${label}.`);
  }
  return key;
}

/** Apply explicit role choices before group and local defaults. Never rewrite an adopted agent. */
export function withSetupRouting(raw: unknown, routing: unknown, localModel: unknown, choices: SetupModelChoices = {}): unknown {
  const useLocal = routing !== undefined && routing !== "current";
  const { coordinatorModel, specialistModel, roleModels } = choices;
  if (!useLocal && coordinatorModel === undefined && specialistModel === undefined && roleModels === undefined) return raw;
  if (!raw || typeof raw !== "object") return raw;
  const source = raw as Record<string, unknown>;
  if (roleModels !== undefined && (!roleModels || typeof roleModels !== "object" || Array.isArray(roleModels))) {
    throw new Error("roleModels must map preset role IDs to model keys.");
  }
  const remaining = new Map(Object.entries(roleModels ?? {}));
  if (coordinatorModel !== undefined) setupKey(coordinatorModel, "the coordinator");
  if (specialistModel !== undefined) setupKey(specialistModel, "specialists");
  const selected = useLocal && localModel !== undefined ? setupKey(localModel, "local routing") : undefined;
  const route = (entry: unknown, coordinator = false) => {
    if (!entry || typeof entry !== "object") return entry;
    const member = entry as Record<string, unknown>;
    const id = String(member.id);
    // Attached agent IDs are host names, even when they match a managed preset role.
    if (member.source === "host") {
      if (coordinator && coordinatorModel) throw new Error(`Attached agent ${id} keeps its OpenClaw model.`);
      return member;
    }
    const prefix = `${source.id}-`;
    const role = id.startsWith(prefix) ? id.slice(prefix.length) : id;
    const explicit = remaining.has(role) ? setupKey(remaining.get(role), role) : undefined;
    remaining.delete(role);
    const model = explicit ?? (coordinator ? coordinatorModel : specialistModel) ?? member.model ?? selected;
    return model === undefined ? member : { ...member, model };
  };
  const result = {
    ...source, ...(useLocal ? { modelRouting: routing } : {}), coordinator: route(source.coordinator, true),
    ...(Array.isArray(source.specialists) ? { specialists: source.specialists.map((entry) => route(entry)) } : {}),
    ...(Array.isArray(source.ephemerals) ? { ephemerals: source.ephemerals.map((entry) => route(entry)) } : {}),
  };
  if (remaining.size) throw new Error(`Unknown preset role: ${remaining.keys().next().value}.`);
  return result;
}

/** A model named in setup must be an installed local key, even when cloud fallback is allowed. */
export function setupModelIssue(
  manifest: SquadManifest, localModel: unknown, catalog?: readonly ModelFact[], choices: SetupModelChoices = {},
): string | undefined {
  const requested = [choices.coordinatorModel, choices.specialistModel, ...Object.values(choices.roleModels ?? {})];
  for (const key of new Set(requested)) {
    if (key === undefined) continue;
    const row = catalog?.find((entry) => entry.key === key);
    if (row?.available !== true) return `${key} is not confirmed available in OpenClaw. Refresh the model catalog.`;
    if (manifest.modelRouting === "local-only" && !availableLocalModel(row)) return `${key} is not a verified local model.`;
  }
  if (!manifest.modelRouting || manifest.modelRouting === "current") {
    return localModel ? "Choose prefer-local or local-only before setting a local model." : undefined;
  }
  for (const profile of manifest.ephemerals) {
    for (const allowedKey of profile.allowedModels ?? []) {
      const row = catalog?.find((entry) => entry.key === allowedKey);
      if (row?.available !== true) return `${allowedKey} is not confirmed available in OpenClaw. Refresh the model catalog.`;
      if (manifest.modelRouting === "local-only" && !availableLocalModel(row)) return `${allowedKey} is not a verified local model.`;
    }
  }
  const managed = [...listFirstClassMembers(manifest).filter((member) => member.source !== "host"), ...manifest.ephemerals];
  if (!managed.length) {
    return localModel ? "Attached agents keep their host models. Choose a new member to set a local model." : undefined;
  }
  const key = typeof localModel === "string" ? localModel.trim() : "";
  if (!key && managed.every((entry) => {
    const models = "allowedModels" in entry ? profilePermittedModels(entry) : entry.model ? [entry.model] : [];
    return models.length > 0 && models.every((m) => {
      const row = catalog?.find((row) => row.key === m);
      return manifest.modelRouting === "local-only" ? availableLocalModel(row) : row?.available === true;
    });
  })) return;
  if (!availableLocalModel(catalog?.find((row) => row.key === key))) {
    return "Select an available local model from OpenClaw first. Use openclaw onboard for llama.cpp setup.";
  }
  return undefined;
}

function routedMembers(manifest: SquadManifest) {
  return [
    ...listFirstClassMembers(manifest).map((m) => ({ id: m.id, host: m.source === "host", model: m.model, standing: true })),
    ...listEphemeralBackings(manifest).map((m) => ({ id: m.agentId, host: false, model: m.model ?? m.allowedModels?.[0], standing: false })),
  ];
}

function profileModels(manifest: SquadManifest, agentId: string): string[] {
  const isStanding = listFirstClassMembers(manifest).some((member) => member.id === agentId);
  return manifest.ephemerals.flatMap((profile) => {
    if (hasEphemeralBacking(profile)) {
      return backingAgentId(manifest.id, profile.id) === agentId ? profilePermittedModels(profile) : [];
    }
    if (!isStanding) return [];
    return !profile.owner || profile.owner === agentId ? profilePermittedModels(profile) : [];
  });
}

/** The exact primary and profile overrides the local-only writer will permit. */
export function managedModelKeys(manifest: SquadManifest, agentId: string, primary: string) {
  return new Set([primary, ...profileModels(manifest, agentId)]);
}

/** Native child execution may name another agent, an external runtime, or a remote placement. */
export function localSpawnTarget(
  manifest: SquadManifest, caller: string | undefined, params: Record<string, unknown>, hostConfig?: unknown,
) {
  const placement = params.placement as { kind?: unknown } | undefined;
  if ((params.runtime !== undefined && params.runtime !== "subagent") ||
      (params.placement !== undefined && placement?.kind !== "local") || params.deviceId !== undefined) {
    throw new Error("Local only requires a native subagent on this Gateway.");
  }
  const agentId = params.agentId ?? caller;
  if (typeof agentId !== "string" || !routedMembers(manifest).some((route) => route.id === agentId)) {
    throw new Error("Local only requires a target in this squad.");
  }
  if (params.model !== undefined && (typeof params.model !== "string" || !params.model.trim())) {
    throw new Error("Supply an exact local model key or inherit the agent's route.");
  }
  const child = configuredChildModel(hostConfig, agentId);
  // Without an explicit child model, a same-agent spawn can inherit the live requester's
  // session override. Pin the checked primary in that case, leaving native child settings intact.
  const inherited = !child && caller === agentId ? configuredAgentModel(hostConfig, agentId) : undefined;
  return { agentId, model: params.model ?? inherited };
}

/** Recheck with the executing owner where one exists. No command reads or writes provider credentials. */
export async function verifyModelRoutes(
  manifest: SquadManifest,
  run: ClawCommandRunner,
  hostConfig?: unknown,
  active: boolean | { agentId: string; model?: string } = false,
  callGateway?: GatewayRpcCaller,
): Promise<void> {
  const strict = manifest.modelRouting === "local-only";
  const routes = routedMembers(manifest);
  if (typeof active === "object" && !routes.some((route) => route.id === active.agentId)) {
    throw new Error("Local only requires a target in this squad.");
  }
  if (!strict && !routes.some((m) => m.model) && !manifest.ephemerals.some((m) => m.model || m.allowedModels?.length)) return;
  const configured = listHostAgentsFromConfig(hostConfig);
  if (strict && active && !configured) throw new Error("Local only requires an active OpenClaw agent configuration.");
  const roster = configured ?? await listHostAgents(run);
  const owners = new Map(roster.map((m) => [m.id, m]));
  const catalogs = new Map<string | undefined, ReturnType<typeof listHostModelsFull>>();
  for (const route of routes) {
    if (typeof active === "object" && active.agentId !== route.id) continue;
    const owner = owners.get(route.id);
    if ((route.host || active) && route.model && route.model !== owner?.model) {
      throw new Error(`Agent ${route.id} uses ${owner?.model ?? "an unknown model"}. Check its OpenClaw route before using ${route.model}.`);
    }
    const retained = !strict && route.standing && route.model && owner?.model;
    const primary = route.host ? owner?.model : retained || route.model;
    if (strict && !primary) throw new Error(`Local only requires a verified local model for ${route.id}.`);
    const keys = new Set([...(primary ? [primary] : []), ...profileModels(manifest, route.id)]);
    const child = configuredChildModel(hostConfig, route.id);
    if (strict && child && (route.host || active)) keys.add(child.model);
    if (typeof active === "object" && active.model && !keys.has(active.model)) {
      throw new Error(`${route.id}: choose the assigned local model or a declared profile.`);
    }
    if (!keys.size) continue;
    const agentId = owner?.id;
    let reading = catalogs.get(agentId);
    if (!reading) {
      reading = listHostModelsFull(run, { agentId, fallbackAgentId: roster[0]?.id ?? null, callGateway });
      catalogs.set(agentId, reading);
    }
    const catalog = await reading;
    for (const key of keys) {
      const row = catalog.find((entry) => entry.key === key);
      if (row?.available !== true || (strict && !availableLocalModel(row))) {
        throw new Error(`${route.id}: ${key} is not confirmed ${strict ? "local and " : ""}available. Refresh the model catalog in OpenClaw.`);
      }
    }
    if (strict && (route.host || active) && !strictHostRoute(hostConfig, route.id,
      new Set(catalog.filter(availableLocalModel).map((m) => m.key)), [...keys])) {
      throw new Error(`${route.id}: the host's model, utility, spawn or override settings do not guarantee local-only routing. Use a managed member.`);
    }
  }
}

/** Workboard and Lobster dispatch from the manifest, including hand-edited workflow steps. */
export async function verifyWorkflowRoutes(
  manifest: SquadManifest,
  workflow: SquadWorkflow,
  run: ClawCommandRunner,
  hostConfig: unknown,
  callGateway?: GatewayRpcCaller,
  registry?: Pick<SquadRegistry, "byMember">,
  check: "gateway" | "config" = "gateway",
): Promise<void> {
  const runners = workflow.steps.map(step => step.runner);
  await verifySharedRunnerRoutes(manifest, workflow, { registry, run, hostConfig, callGateway, check });
  const issue = await acpDispatchIssue(manifest, runners, hostConfig, check);
  if (issue) throw new Error(issue);
  if (manifest.modelRouting !== "local-only") return;
  const members = new Set([...listFirstClassMembers(manifest), ...manifest.ephemerals, ...listSharedMembers(manifest)].map((member) => member.id));
  const outside = workflow.steps.find((step) => !members.has(step.runner));
  if (outside) throw new Error(`Local only requires a squad runner for step ${outside.id}.`);
  await verifyModelRoutes(manifest, run, hostConfig, true, callGateway);
}

type RunnerRouteOptions = {
  run?: ClawCommandRunner;
  hostConfig?: unknown;
  callGateway?: GatewayRpcCaller;
  check?: "gateway" | "config";
};

export async function verifySharedRunnerRoute(manifest: SquadManifest, id: string, home: SquadManifest | null | undefined, options: RunnerRouteOptions): Promise<void> {
  if (!home || !isAuthorizedSharedRef(home, manifest, id)) throw new Error(`${JSON.stringify(id)} is not authorized to run for squad ${manifest.id}`);
  const issue = await acpDispatchIssue(home, [id], options.hostConfig, options.check);
  if (issue) throw new Error(issue);
  if (manifest.modelRouting === "local-only" || home.modelRouting === "local-only") {
    if (!options.run) throw new Error(`Local only requires native OpenClaw route verification for ${id}.`);
    await verifyLocalCardRoute({ ...manifest, modelRouting: "local-only" }, { agentId: id }, options.run,
      options.hostConfig, options.callGateway, () => home);
  }
}

/** Check each borrowed runner against its home policy before starting a workflow. */
export async function verifySharedRunnerRoutes(manifest: SquadManifest, workflow: SquadWorkflow, options: RunnerRouteOptions & {
  registry?: Pick<SquadRegistry, "byMember">;
}): Promise<void> {
  const targets = new Set<string>();
  for (const step of workflow.steps) {
    const issue = sharedWorkflowProfileError(manifest, step);
    if (issue) throw new Error(issue);
    targets.add(step.runner);
  }
  for (const { id } of listSharedMembers(manifest)) {
    if (!targets.has(id)) continue;
    await verifySharedRunnerRoute(manifest, id, options.registry?.byMember(id)?.manifest, options);
  }
}

type CardRunner = { id?: unknown; agentId?: unknown };
type HomeSquadFor = (agentId: string) => SquadManifest | null | undefined;

function localCardManifest(manifest: SquadManifest, card: CardRunner, homeFor?: HomeSquadFor): SquadManifest {
  const id = card.agentId;
  if (typeof id === "string") {
    if (listFirstClassMembers(manifest).some((member) => member.id === id)) return manifest;
    if (isAuthorizedSharedRef(homeFor?.(id), manifest, id)) {
      // Verify the actual host route without treating the borrowed agent as owned by the consumer.
      return { ...manifest, ephemerals: [], specialists: [...manifest.specialists, { id, source: "host" }] };
    }
  }
  throw new Error(`Local only requires a squad member assigned to Workboard card ${String(card.id)}.`);
}

/** Board membership alone does not say which agent will execute a card. */
export function verifyLocalCardRunners(manifest: SquadManifest, cards: readonly CardRunner[], homeFor?: HomeSquadFor): void {
  if (manifest.modelRouting !== "local-only") return;
  for (const card of cards) localCardManifest(manifest, card, homeFor);
}

export async function verifyLocalCardRoute(
  manifest: SquadManifest, card: CardRunner, run: ClawCommandRunner,
  hostConfig: unknown, callGateway?: GatewayRpcCaller, homeFor?: HomeSquadFor,
): Promise<void> {
  if (manifest.modelRouting !== "local-only") return;
  const routed = localCardManifest(manifest, card, homeFor);
  await verifyModelRoutes(routed, run, hostConfig, { agentId: card.agentId as string }, callGateway);
}

export async function verifyBoardDispatch(
  manifest: SquadManifest,
  port: WorkboardPort,
  run: ClawCommandRunner,
  hostConfig: unknown,
  callGateway?: GatewayRpcCaller,
  homeFor?: HomeSquadFor,
  cards?: readonly WorkboardCardRecord[],
): Promise<void> {
  const shared = new Set(listSharedMembers(manifest).map((ref) => ref.id));
  if (!needsDispatchCheck(manifest) && !shared.size) return;
  let allCards: readonly WorkboardCardRecord[];
  if (cards) {
    allCards = cards;
  } else {
    const listed = await port.listCards(manifest.id);
    if (!listed.ok) throw new Error(failureText(listed));
    allCards = listed.value;
  }
  const queued = allCards.filter((card) => {
    const metadata = card.metadata as { archivedAt?: unknown } | undefined;
    return (card.status === "ready" || card.status === "todo" || card.status === "backlog") && metadata?.archivedAt === undefined;
  });
  const issue = await acpDispatchIssue(manifest, queued.map(card => card.agentId), hostConfig);
  if (issue) throw new Error(issue);
  verifyLocalCardRunners(manifest, queued, homeFor);
  for (const id of new Set(queued.map(card => card.agentId))) {
    if (typeof id === "string" && shared.has(id)) {
      await verifySharedRunnerRoute(manifest, id, homeFor?.(id), { run, hostConfig, callGateway });
    }
  }
  if (manifest.modelRouting !== "local-only") return;
  await verifyModelRoutes(manifest, run, hostConfig, true, callGateway);
}

/** The native per-agent override policy and strict model chains cover ordinary turns and retries. */
export function enforceLocalRoutes(draft: unknown, manifest: SquadManifest, selected?: ReadonlySet<string>): void {
  if (manifest.modelRouting !== "local-only") return;
  for (const member of routedMembers(manifest)) {
    if (member.host || (selected && !selected.has(member.id))) continue;
    const entry = agentEntry(draft, member.id);
    if (!entry || !member.model) throw new Error(`Missing local assignment for ${member.id}.`);
    const strict = { primary: member.model, fallbacks: [] };
    entry.model = strict;
    entry.utilityModel = { ...strict };
    entry.subagents = { ...(entry.subagents as object), model: member.model };
    entry.modelPolicy = { ...(entry.modelPolicy as object), allow: [...managedModelKeys(manifest, member.id, member.model)] };
  }
}
