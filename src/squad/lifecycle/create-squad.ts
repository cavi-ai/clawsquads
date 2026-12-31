// The tab's "New squad": the same path as `clawsquads init` — a preset, an id, the layout's
// directories, the doctor with the host and the registry in its context — so a squad created from
// a click is exactly one created from the CLI. Nothing is written when the doctor finds an error.
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";

import type { ClawCommandRunner } from "../../runners/claws-add-runner.js";
import { deriveHostMember } from "../../host/member/host-member-derive.js";
import { availableLocalModel } from "../../host/catalog/model-catalog.js";
import { listHostAgents, listHostAgentsFromConfig, type HostAgent } from "../../host/host-roster.js";
import { SQUAD_VERSION_DEFAULT } from "../../manifest/squad-version.js";
import { DEFAULT_PRESET, instantiatePreset, loadPreset, listPresetNames, UnknownPresetError } from "../../templates/presets.js";
import { buildDoctorContext, listHostModelsFull, runSquadDoctor } from "../health/squad-doctor.js";
import { setupModelIssue, withSetupRouting, type SetupModelChoices } from "../routing/model-routing.js";
import type { ModelRouting } from "../../manifest/squad-manifest.js";
import { listFirstClassMembers, newSquadSandbox, parseSquadManifest, type SquadManifest } from "../../manifest/squad-manifest.js";
import type { DoctorFinding } from "../squad-method.js";
import { doctorContextFrom, SQUAD_MANIFEST_FILE_NAME, type SquadRegistry } from "../squad-registry.js";
import { ManifestExistsError } from "../../manifest/squad-history.js";
import { createManifestAtomic } from "../../manifest/manifest-write.js";
import { ensureSquadWorkflowDirs } from "../../workflow/workflow-dirs.js";
import { fail, type Failure, trimmedString } from "../../values.js";

export type CreateSquadMemberArg = {
  id: string;
  coordinator?: boolean;
  source?: "agent" | "host";
  name?: string;
  role?: string;
  domain?: string;
  model?: string;
};

export type CreateSquadArgs = SetupModelChoices & {
  modelRouting?: ModelRouting;
  localModel?: string;
  backend?: "openshell" | "docker" | "off";
  preset?: string;
  id?: string;
  name?: string;
  sharedDir?: string;
  privateRoot?: string;
  /** A host agent that leads a preset squad in place of the preset's own coordinator. */
  coordinator?: string;
  /** Optional map of preset role id -> host agent id for hybrid preset + host creation. */
  hostOverrides?: Record<string, string>;
  /** Build the manifest straight from the host roster, or attach extra/override members alongside a preset. */
  members?: CreateSquadMemberArg[];
};

export type CreateSquadDeps = {
  hostConfig?: unknown;
  registry: SquadRegistry;
  run: ClawCommandRunner;
  createManifest?: typeof createManifestAtomic;
  mkdir?: (dir: string) => Promise<unknown>;
};

export type CreateSquadResult =
  | { ok: true; id: string; manifestPath: string; manifest: SquadManifest; findings: DoctorFinding[] }
  | { ok: false; errors: string[]; findings: DoctorFinding[] };

type MemberEntry = {
  id: string;
  coordinator: boolean;
  source?: "agent" | "host";
  name?: string;
  role?: string;
  domain?: string;
  model?: string;
};

/** Validates the raw `members` arg into member entries: an id per entry, no duplicate id,
 * at most one `coordinator: true`, and optional hybrid fields (`source`, `name`, `role`, `domain`, `model`). */
function parseMemberArgs(raw: unknown): { ok: true; entries: MemberEntry[] } | Failure {
  if (!Array.isArray(raw) || raw.length === 0) {
    return fail("members: at least one member is required");
  }
  const entries: MemberEntry[] = [];
  const seen = new Set<string>();
  let leaderCount = 0;
  for (const raw_ of raw) {
    const entry = raw_ && typeof raw_ === "object" ? (raw_ as Record<string, unknown>) : {};
    const id = trimmedString(entry.id);
    if (!id) return fail("members: every entry needs an id");
    if (seen.has(id)) return fail(`members: duplicate member id ${JSON.stringify(id)}`);
    seen.add(id);
    const coordinator = entry.coordinator === true;
    if (coordinator) leaderCount += 1;
    const source = entry.source === "agent" || entry.source === "host" ? entry.source : undefined;
    entries.push({
      id,
      coordinator,
      ...(source ? { source } : {}),
      ...(trimmedString(entry.name) ? { name: trimmedString(entry.name)! } : {}),
      ...(trimmedString(entry.role) ? { role: trimmedString(entry.role)! } : {}),
      ...(trimmedString(entry.domain) ? { domain: trimmedString(entry.domain)! } : {}),
      ...(trimmedString(entry.model) ? { model: trimmedString(entry.model)! } : {}),
    });
  }
  if (leaderCount > 1) return fail("members: at most one entry may set coordinator: true");
  return { ok: true, entries };
}

/**
 * Builds a manifest object from the host roster and/or new agent members (hybrid support):
 * `source: "host"` (or an omitted source matching a known host agent) attaches the host agent;
 * `source: "agent"` creates a new squad member alongside it.
 */
function membersManifest(
  entries: MemberEntry[],
  hostById: Map<string, HostAgent>,
  install: { squadId: string; sharedDir: string; privateRoot: string; name?: string; backend?: CreateSquadArgs["backend"] },
): unknown {
  const leaderEntry = entries.find((entry) => entry.coordinator) ?? entries[0]!;
  const takenDomains = new Set<string>();
  const agentFor = (id: string): HostAgent => hostById.get(id) ?? { id };
  const buildEntry = (entry: MemberEntry, isCoordinator: boolean) => {
    const resolvedSource = entry.source ?? "host";
    if (resolvedSource === "host") {
      const derived = deriveHostMember(agentFor(entry.id), { coordinator: isCoordinator, takenDomains });
      if (!isCoordinator && "domain" in derived && derived.domain) takenDomains.add(derived.domain);
      return {
        ...derived,
        ...(entry.role ? { role: entry.role } : {}),
        ...(entry.model ? { model: entry.model } : {}),
        ...(!isCoordinator && entry.domain ? { domain: entry.domain } : {}),
        ...(entry.name ? { identity: { name: entry.name } } : {}),
      };
    }
    const domain = entry.domain ?? entry.id;
    if (!isCoordinator) takenDomains.add(domain);
    return {
      id: entry.id,
      source: "agent" as const,
      role: entry.role ?? (isCoordinator ? "coordinator" : "specialist"),
      ...(!isCoordinator ? { domain } : {}),
      ...(entry.model ? { model: entry.model } : {}),
      ...(entry.name ? { identity: { name: entry.name } } : {}),
    };
  };
  const coordinator = buildEntry(leaderEntry, true);
  const specialists = entries
    .filter((entry) => entry !== leaderEntry)
    .map((entry) => buildEntry(entry, false));
  return {
    schemaVersion: 1,
    version: SQUAD_VERSION_DEFAULT,
    id: install.squadId,
    ...(install.name ? { name: install.name } : {}),
    sharedDir: path.resolve(install.sharedDir),
    privateRoot: path.resolve(install.privateRoot),
    sharedMount: "/squad",
    coordinator,
    specialists,
    ephemerals: [],
    // Attachments keep host isolation. Save the default for managed members and profiles added later.
    sandbox: newSquadSandbox({}, install.backend),
  };
}

/**
 * The one write behind every way a squad is created: parse, doctor, folders, then an exclusive
 * create, so two requests for the same id cannot both succeed.
 */
async function writeNewSquad(
  deps: CreateSquadDeps,
  target: { id: string; home: string; manifestPath: string },
  manifestObject: unknown,
  options: { roster?: HostAgent[]; withSharedDir?: boolean; setup?: Record<string, unknown> } = {},
): Promise<CreateSquadResult> {
  let setup = options.setup;
  const routing = setup?.modelRouting;
  const needsAutoLocal =
    (routing === "prefer-local" || routing === "local-only") &&
    !trimmedString(setup?.localModel) &&
    !setup?.roleModels;
  const original = needsAutoLocal ? parseSquadManifest(manifestObject) : undefined;
  const hasManaged = original?.ok && (original.manifest.ephemerals.length > 0 ||
    listFirstClassMembers(original.manifest).some((member) => member.source !== "host"));
  if (hasManaged && setup) {
    try {
      const roster = options.roster ?? listHostAgentsFromConfig(deps.hostConfig) ?? undefined;
      const fallbackAgentId = roster ? (roster.find((a) => a.isDefault)?.id ?? roster[0]?.id ?? null) : undefined;
      const models = await listHostModelsFull(deps.run, { fallbackAgentId });
      const recommended = models.find((model) => availableLocalModel(model));
      if (recommended) setup = { ...setup, localModel: recommended.key };
    } catch {
      // Leave setup unchanged so setupModelIssue reports the exact actionable error.
    }
  }
  let routed: unknown;
  try {
    routed = withSetupRouting(manifestObject, setup?.modelRouting, setup?.localModel, setup);
  } catch (error) {
    return { ok: false, errors: [formatErrorMessage(error)], findings: [] };
  }
  const parsed = parseSquadManifest(routed);
  if (!parsed.ok) {
    return { ok: false, errors: parsed.errors, findings: [] };
  }
  const ctx = await buildDoctorContext(deps.run, { ...doctorContextFrom(deps.registry, target.id), hostConfig: deps.hostConfig }, {
    manifest: parsed.manifest, manifestDir: path.dirname(target.manifestPath), roster: options.roster,
  });
  const finalManifest = parsed.manifest;
  const doctor = runSquadDoctor(finalManifest, ctx);
  const errors = doctor.findings.filter((finding) => finding.severity === "error");
  if (errors.length) {
    return { ok: false, errors: errors.map((f) => `${f.code} ${f.path}: ${f.message}`), findings: doctor.findings };
  }
  if (setup) {
    const issue = setupModelIssue(finalManifest, setup.localModel, ctx.modelsFull, setup);
    if (issue) return { ok: false, errors: [issue], findings: [] };
  }
  const mkdir = deps.mkdir ?? ((dir: string) => fs.mkdir(dir, { recursive: true }));
  await mkdir(target.home);
  // A host-agent squad has no apply step that would create its shared folder.
  if (options.withSharedDir) await mkdir(path.resolve(finalManifest.sharedDir));
  if (options.withSharedDir || finalManifest.workflowsDir || finalManifest.workflows?.length) {
    try {
      await ensureSquadWorkflowDirs(finalManifest);
    } catch (error) {
      return { ok: false, errors: [formatErrorMessage(error)], findings: doctor.findings };
    }
  }
  try {
    await (deps.createManifest ?? createManifestAtomic)(target.manifestPath, finalManifest);
  } catch (error) {
    if (!(error instanceof ManifestExistsError)) throw error;
    return { ok: false, errors: [`a squad ${JSON.stringify(target.id)} already exists at ${target.manifestPath}`], findings: [] };
  }
  deps.registry.invalidate();
  return { ok: true, id: target.id, manifestPath: target.manifestPath, manifest: finalManifest, findings: doctor.findings };
}

/**
 * The `members` path: build a manifest straight from the host roster (`membersManifest`), no
 * preset, then parse/doctor/write exactly like the preset path below. Kept as its own function so
 * the preset path stays untouched.
 */
async function createSquadFromMembers(
  deps: CreateSquadDeps,
  args: Record<string, unknown>,
  id: string,
  home: string,
  manifestPath: string,
): Promise<CreateSquadResult> {
  const parsedMembers = parseMemberArgs(args.members);
  if (!parsedMembers.ok) {
    return { ok: false, errors: parsedMembers.errors, findings: [] };
  }
  // Only attached members need host facts to derive the draft. Leave model checks until it passes preflight.
  let roster: HostAgent[] | undefined;
  if (parsedMembers.entries.some((entry) => entry.source !== "agent")) {
    try {
      roster = listHostAgentsFromConfig(deps.hostConfig) ?? await listHostAgents(deps.run);
    } catch {
      return { ok: false, errors: ["Cannot verify the OpenClaw agents to attach."], findings: [] };
    }
  }
  const hostById = new Map((roster ?? []).map((agent) => [agent.id, agent] as const));
  const manifestObject = membersManifest(parsedMembers.entries, hostById, {
    backend: args.backend as CreateSquadArgs["backend"],
    squadId: id,
    sharedDir: trimmedString(args.sharedDir) ?? path.join(home, "shared"),
    privateRoot: trimmedString(args.privateRoot) ?? path.join(home, "private"),
    name: trimmedString(args.name),
  });
  return writeNewSquad(deps, { id, home, manifestPath }, manifestObject, { roster, withSharedDir: true, setup: args });
}

function parseMemberNames(raw: unknown): { ok: true; memberNames?: Record<string, string> } | Failure {
  if (raw === undefined) return { ok: true };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return fail("memberNames must be an object mapping role ids to names");
  }
  const out: Record<string, string> = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value !== "string") {
      return fail(`memberNames.${id} must be a string`);
    }
    const trimmed = value.trim();
    if (!trimmed) continue;
    if (trimmed.length > 80) {
      return fail(`Display name for "${id}" must be 80 characters or fewer.`);
    }
    out[id] = trimmed;
  }
  return { ok: true, ...(Object.keys(out).length ? { memberNames: out } : {}) };
}

export async function createSquad(deps: CreateSquadDeps, rawArgs: unknown): Promise<CreateSquadResult> {
  const args = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<string, unknown>;
  if (args.backend !== undefined && args.backend !== "openshell" && args.backend !== "docker" && args.backend !== "off") {
    return { ok: false, errors: ["Choose openshell, docker or off for the sandbox."], findings: [] };
  }
  const id = trimmedString(args.id);
  if (!id) {
    return { ok: false, errors: ["id is required"], findings: [] };
  }
  const home = path.join(deps.registry.squadsDir, id);
  const manifestPath = path.join(home, SQUAD_MANIFEST_FILE_NAME);
  if (existsSync(manifestPath) || deps.registry.get(id)) {
    return { ok: false, errors: [`a squad ${JSON.stringify(id)} already exists at ${manifestPath}`], findings: [] };
  }
  // Build straight from the host roster/members only when no preset was named.
  // When a preset IS named, hostOverrides and members merge onto the preset cleanly (hybrid creation)
  // without dropping roleModels, memberNames, skin, or namingTheme.
  if (args.members !== undefined && trimmedString(args.preset) === undefined) {
    if (args.roleModels !== undefined) return { ok: false, errors: ["Choose a preset to set roleModels."], findings: [] };
    return createSquadFromMembers(deps, args, id, home, manifestPath);
  }
  const parsedNames = parseMemberNames(args.memberNames);
  if (!parsedNames.ok) {
    return { ...parsedNames, findings: [] };
  }
  if (args.skin !== undefined && typeof args.skin !== "string") {
    return { ok: false, errors: ["Choose a valid skin name."], findings: [] };
  }
  const skin = trimmedString(args.skin);
  if (args.namingTheme !== undefined && typeof args.namingTheme !== "string") {
    return { ok: false, errors: ["Choose a valid naming theme."], findings: [] };
  }
  const namingTheme = trimmedString(args.namingTheme);
  const presetName = trimmedString(args.preset) ?? DEFAULT_PRESET;
  const hostOverridesRaw = args.hostOverrides && typeof args.hostOverrides === "object" && !Array.isArray(args.hostOverrides)
    ? Object.fromEntries(
        Object.entries(args.hostOverrides as Record<string, unknown>)
          .map(([k, v]) => [k.trim(), trimmedString(v)] as const)
          .filter((entry): entry is readonly [string, string] => Boolean(entry[0] && entry[1])),
      )
    : undefined;
  let manifestObject: unknown;
  let hybridRoster: HostAgent[] | undefined;
  try {
    const preset = await loadPreset(presetName);
    const coordOverride = trimmedString(args.coordinator) ?? hostOverridesRaw?.[preset.coordinator.id];
    manifestObject = instantiatePreset(preset, {
      backend: args.backend,
      squadId: id,
      sharedDir: trimmedString(args.sharedDir) ?? path.join(home, "shared"),
      privateRoot: trimmedString(args.privateRoot) ?? path.join(home, "private"),
      name: trimmedString(args.name),
      coordinator: coordOverride,
      ...(skin ? { skin } : {}),
      ...(namingTheme ? { namingTheme } : {}),
      ...(parsedNames.memberNames ? { memberNames: parsedNames.memberNames } : {}),
    });
    const hasHybridSpecialists = Boolean(hostOverridesRaw && Object.keys(hostOverridesRaw).length > 0) || Array.isArray(args.members);
    if (hasHybridSpecialists) {
      const parsedMembers = Array.isArray(args.members) ? parseMemberArgs(args.members) : undefined;
      if (parsedMembers && !parsedMembers.ok) return { ok: false, errors: parsedMembers.errors, findings: [] };
      const draft = manifestObject as {
        coordinator: { id: string; source?: string; role?: string; [key: string]: unknown };
        specialists: Array<{ id: string; source?: string; role?: string; domain?: string; delegates?: string[]; [key: string]: unknown }>;
        ephemerals?: Array<{ owner?: string; [key: string]: unknown }>;
        workflows?: Array<{ steps: Array<{ runner: string; [key: string]: unknown }>; [key: string]: unknown }>;
      };
      const renameMap = new Map<string, string>();
      if (hostOverridesRaw) {
        for (const [roleId, hostId] of Object.entries(hostOverridesRaw)) {
          if (roleId === preset.coordinator.id) continue;
          const scopedId = `${id}-${roleId}`;
          const idx = draft.specialists.findIndex((s) => s.id === scopedId);
          if (idx === -1) continue;
          const prev = draft.specialists[idx]!;
          draft.specialists[idx] = {
            id: hostId,
            source: "host",
            ...(prev.role ? { role: prev.role } : {}),
            ...(prev.domain ? { domain: prev.domain } : {}),
          };
          renameMap.set(scopedId, hostId);
        }
      }
      const entries = parsedMembers?.entries ?? [];
      const coordinator = entries.find((entry) => entry.coordinator);
      const coordinatorId = coordinator?.id ?? draft.coordinator.id;
      const existingIds = new Set([coordinatorId, ...draft.specialists.map((s) => s.id)]);
      const needsRoster = (coordinator ? coordinator.source !== "agent" : draft.coordinator.source === "host") ||
        draft.specialists.some((s) => s.source === "host" && s.id !== coordinatorId) ||
        entries.some((entry) => !entry.coordinator && entry.source !== "agent" && !existingIds.has(entry.id));
      if (needsRoster) {
        try {
          hybridRoster = listHostAgentsFromConfig(deps.hostConfig) ?? await listHostAgents(deps.run);
        } catch {
          return { ok: false, errors: ["Cannot verify the OpenClaw agents to attach."], findings: [] };
        }
      }
      if (entries.length) {
        const hostById = new Map((hybridRoster ?? []).map((agent) => [agent.id, agent] as const));
        const takenDomains = new Set(draft.specialists.map((s) => s.domain).filter((d): d is string => Boolean(d)));
        const specialists = entries.filter((entry) => !entry.coordinator);
        for (const entry of coordinator ? [coordinator, ...specialists] : specialists) {
          const resolvedSource = entry.source ?? "host";
          if (entry.coordinator) {
            const prevCoordId = draft.coordinator.id;
            const nextCoord = resolvedSource === "host"
              ? {
                  ...deriveHostMember(hostById.get(entry.id) ?? { id: entry.id }, {
                    coordinator: true,
                    takenDomains,
                    explicitRole: entry.role,
                  }),
                  ...(entry.role ? { role: entry.role } : {}),
                  ...(entry.model ? { model: entry.model } : {}),
                  ...(entry.name ? { identity: { name: entry.name } } : {}),
                }
              : {
                  id: entry.id,
                  source: "agent",
                  role: entry.role ?? draft.coordinator.role ?? "coordinator",
                  ...(entry.model ? { model: entry.model } : {}),
                  ...(entry.name ? { identity: { name: entry.name } } : {}),
                };
            draft.coordinator = nextCoord;
            draft.specialists = draft.specialists.filter((s) => s.id !== entry.id);
            if (prevCoordId !== entry.id) renameMap.set(prevCoordId, entry.id);
            continue;
          }
          if (existingIds.has(entry.id)) continue;
          existingIds.add(entry.id);
          if (resolvedSource === "host") {
            const derived = deriveHostMember(hostById.get(entry.id) ?? { id: entry.id }, {
              coordinator: false,
              takenDomains,
              explicitRole: entry.role,
            });
            if ("domain" in derived && derived.domain) takenDomains.add(derived.domain);
            draft.specialists.push({
              ...derived,
              ...(entry.role ? { role: entry.role } : {}),
              ...(!entry.domain ? {} : { domain: entry.domain }),
              ...(entry.model ? { model: entry.model } : {}),
              ...(entry.name ? { identity: { name: entry.name } } : {}),
            });
          } else {
            const domain = entry.domain ?? entry.id;
            takenDomains.add(domain);
            draft.specialists.push({
              id: entry.id,
              source: "agent",
              role: entry.role ?? "specialist",
              domain,
              ...(entry.model ? { model: entry.model } : {}),
              ...(entry.name ? { identity: { name: entry.name } } : {}),
            });
          }
        }
      }
      if (renameMap.size > 0) {
        for (const specialist of draft.specialists) {
          if (!specialist.delegates?.length) continue;
          const rewritten = [...new Set(
            specialist.delegates
              .map((target) => renameMap.get(target) ?? target)
              .filter((target) => target !== specialist.id),
          )];
          if (rewritten.length) specialist.delegates = rewritten;
          else delete specialist.delegates;
        }
        for (const eph of draft.ephemerals ?? []) {
          if (eph.owner && renameMap.has(eph.owner)) eph.owner = renameMap.get(eph.owner);
        }
        for (const wf of draft.workflows ?? []) {
          for (const step of wf.steps) {
            if (renameMap.has(step.runner)) step.runner = renameMap.get(step.runner)!;
          }
        }
      }
    }
  } catch (error) {
    if (error instanceof UnknownPresetError) {
      return { ok: false, errors: [`unknown preset ${JSON.stringify(presetName)}; available: ${(await listPresetNames()).join(", ")}`], findings: [] };
    }
    throw error;
  }
  return writeNewSquad(deps, { id, home, manifestPath }, manifestObject, { roster: hybridRoster, setup: args });
}

/**
 * Creates a squad from a manifest object the caller built (an approved proposal): the same parse,
 * doctor and exclusive create as the preset path, and the same refusal when the squad already exists.
 */
export async function createSquadFromManifest(deps: CreateSquadDeps, manifestObject: unknown): Promise<CreateSquadResult> {
  const id = trimmedString((manifestObject as { id?: unknown } | null)?.id);
  if (!id) {
    return { ok: false, errors: ["id is required"], findings: [] };
  }
  const home = path.join(deps.registry.squadsDir, id);
  const manifestPath = path.join(home, SQUAD_MANIFEST_FILE_NAME);
  if (existsSync(manifestPath) || deps.registry.get(id)) {
    return { ok: false, errors: [`a squad ${JSON.stringify(id)} already exists at ${manifestPath}`], findings: [] };
  }
  return writeNewSquad(deps, { id, home, manifestPath }, manifestObject);
}
