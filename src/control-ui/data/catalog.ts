// The host-fed catalog behind the ADD wizard: what agents, models, and skills the gateway already
// has, plus the preset/archetype shapes and the domains/roles a new member could take. A plugin
// cannot call another plugin's gateway methods, so every fact is one CLI call through the injected
// runner, exactly like live-data.ts. Read-only, and it works with no manifest at all — the wizard
// needs the host's agents/models/skills before any squad exists to add a member to.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { ClawCommandRunner } from "../../runners/claws-add-runner.js";
import { configGet, listAgentSkills, loadCatalogModels, readConfigDefaults, type CatalogModel, type CatalogSkills } from "../../host/catalog/host-catalog.js";
import { listHostAgents, listHostAgentsFromConfig, type HostAgent } from "../../host/host-roster.js";
import { hostModelFallbacks } from "../../host/catalog/model-catalog.js";
import { recommendRoleModel, roleModelInputs } from "../../squad/routing/member-model.js";
import { proposerAccess, type ProposerAccess } from "../../host/member/proposer-access.js";
import { applySkillInstalled, systemAgentAccess, systemAgentId } from "../../squad/system-agent.js";
import { classifySkillShape, extractSkillFrontmatter, type SkillShape } from "../../profiles/skill-shape.js";
import { isOwnedBackingWorkspace, listEphemeralBackings } from "../../profiles/ephemeral/ephemeral-backing.js";
import type { PresetSummary } from "../../templates/presets.js";
import { listStockTemplates, type StockTemplate } from "../../templates/stock-templates.js";
import type { SquadProposalView } from "../../squad/proposals/squad-proposals.js";
import { listFirstClassMembers, type SquadManifest } from "../../manifest/squad-manifest.js";
import { listArchetypes, type Archetype } from "./archetypes.js";
import { errorSummary } from "./error-summary.js";
import type { LiveSource } from "./live-data.js";
import type { SquadListItem } from "../panel/panel-data.js";
import { createSwrCache } from "./stores/swr-cache.js";
import { kebab } from "../../values.js";

/** `name` is `identityName ?? id`; `inSquad` is the id of the squad whose manifest lists this agent
 * as coordinator or specialist — computed from `opts.squadMembers`, not from any one manifest.
 * `systemAgent` marks the gateway's system agent and says whether it can apply a filed squad plan. */
export type CatalogAgent = HostAgent & {
  name: string;
  inSquad?: string;
  proposer?: ProposerAccess;
  fallbacks?: string[];
  systemAgent?: { ready: boolean };
};
/**
 * A coordinator's workspace skill scored as a specialist candidate: `shape`/`signals` come from
 * classifySkillShape's read of the skill's SKILL.md, and `proposedEphemeral` is a ready-to-approve
 * draft (id in the manifest's id shape, purpose from the description) so the tab renders a checkbox
 * list with no further logic of its own — approving one is just handing this object to the existing
 * manifest-edit route.
 */
export type WorkspaceSkillCandidate = {
  name: string;
  description?: string;
  emoji?: string;
  shape: SkillShape;
  signals: string[];
  proposedEphemeral: { id: string; purpose: string; skills: string[] };
};
export type CatalogSandbox = {
  /** The gateway's own sandbox backend (agents.defaults.sandbox.backend), "docker" when unset. */
  backend: string;
  /** Whether the host's OpenShell plugin is enabled. */
  openshell: { enabled: boolean };
  image?: string;
  network?: string;
  defaultModel?: string;
  workspace?: string;
};
export type Catalog = {
  roleAdvice?: ReturnType<typeof presetRoleAdvice>;
  at: number;
  squadsDir: string;
  home: string;
  presets: PresetSummary[];
  /** The plugin's own Template packages, as `stock:<id>` refs. */
  stockTemplates: StockTemplate[];
  /** Squads an agent proposed with `squad_propose`, pending the operator's approval; the route fills them fresh on every read. */
  squadProposals: SquadProposalView[];
  /** Unique role strings of every specialist archetype, in archetype order. */
  roles: string[];
  /** The viewed manifest's specialist domains plus every preset specialist's domain, unique, sorted. */
  domains: string[];
  squads: SquadListItem[];
  models: LiveSource<CatalogModel[]>;
  agents: LiveSource<CatalogAgent[]>;
  skills: LiveSource<CatalogSkills>;
  sandbox: LiveSource<CatalogSandbox>;
  /** The coordinator's `source: "openclaw-workspace"` skills that could also be added as specialists,
   * scored by classifySkillShape. Never includes a skill already declared on an existing ephemeral
   * or first-class member. */
  scanWorkspaceSkills: LiveSource<WorkspaceSkillCandidate[]>;
};
export type BuildCatalogOptions = {
  manifest: SquadManifest | null;
  squads: SquadListItem[];
  /** Squad id -> first-class member ids (coordinator + specialists), built by register.ts from the registry. */
  squadMembers: Record<string, string[]>;
  squadsDir: string;
  home: string;
  presets: PresetSummary[];
};
export type BuildCatalogDeps = {
  run: ClawCommandRunner;
  archetypes?: () => Promise<Archetype[]>;
  now?: () => number;
  /** The host config each agent's `proposer` access is read from; without it agents carry none. */
  readHostConfig?: () => unknown;
  /** Serves the `models` source from a longer-lived cache (createHostModelsCache) instead of running
   * `models list --json` on every build: that read is host config and takes seconds on a big host. */
  models?: () => Promise<LiveSource<CatalogModel[]>>;
  /** Reads a workspace skill's SKILL.md text by the name the host reports for it, or `undefined`
   * when none resolves under `workspaceDir`. Defaults to the real filesystem; tests inject a fake
   * so this source needs no fixture tree on disk. */
  readSkillFile?: (workspaceDir: string, skillName: string) => Promise<string | undefined>;
  /** Shared per-agent skills reader (e.g. `createAgentSkillsCache`); defaults to `listAgentSkills`. */
  readAgentSkills?: (agentId: string) => Promise<CatalogSkills>;
};

/** Runs `work`, wrapping its outcome into a `LiveSource` exactly like live-data.ts's own (unexported,
 * so not reusable here) `source()` helper: one broken CLI call never hides the others. */
async function source<T>(now: () => number, work: () => Promise<T>): Promise<LiveSource<T>> {
  const started = now();
  try {
    const data = await work();
    return { ok: true, data, ms: now() - started };
  } catch (error) {
    const reason = formatErrorMessage(error);
    return { ok: false, reason, errorSummary: errorSummary("catalog", reason), ms: now() - started };
  }
}

/** True if any path segment (either separator) is exactly "..". Mirrors squad-manifest.ts's own
 * `hasParentSegment` guard on an avatar path — not imported, since that one is private to its
 * module and a skill name is a different kind of untrusted string. */
export function hasParentSegment(value: string): boolean {
  return value.split(/[\\/]/).some((segment) => segment === "..");
}

/** Kebabs a skill name into the manifest's id shape (lower-kebab, starts with a-z0-9, max 48). */
export function deriveEphemeralId(skillName: string): string {
  return kebab(skillName).slice(0, 48) || "skill";
}

async function tryReadFile(filePath: string): Promise<string | undefined> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch {
    // Missing or unreadable file.
    return undefined;
  }
}

/** Reads and indexes every SKILL.md under `<workspaceDir>/skills` by its declared frontmatter
 * `name`, in one directory walk. A skill's on-disk directory does not always match the name the host
 * reports for it — a "release" directory can declare `name: git-grandmaster`
 * in its SKILL.md frontmatter — so this indexes by the declared name rather than assuming the
 * directory basename equals the skill name; git-grandmaster is very much under a coordinator's workspace,
 * just filed under a directory that does not share its name. Returns an empty index, not a
 * rejection, when `<workspaceDir>/skills` does not exist. */
async function buildSkillFileIndex(workspaceDir: string): Promise<Map<string, string>> {
  const index = new Map<string, string>();
  const skillsDir = path.join(workspaceDir, "skills");
  let entries: Dirent[];
  try {
    entries = await fs.readdir(skillsDir, { withFileTypes: true });
  } catch {
    // No skills folder.
    return index;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const content = await tryReadFile(path.join(skillsDir, entry.name, "SKILL.md"));
    if (content === undefined) continue;
    const name = extractSkillFrontmatter(content).name;
    if (name !== undefined && !index.has(name)) index.set(name, content);
  }
  return index;
}

/** Real-filesystem default for `BuildCatalogDeps.readSkillFile`: builds `buildSkillFileIndex`'s
 * index once per `workspaceDir` seen, then answers every later lookup against the same
 * `workspaceDir` from that cached index — `scanWorkspaceSkills` below calls this once per candidate
 * against the same workspaceDir, and without this cache each call re-walked the whole skills tree
 * (~440 file reads for a 22-candidate, 20-skill workspace instead of ~20). The cache lives only as
 * long as the returned closure: `buildCatalog` constructs one fresh per call, so a build never
 * serves an index older than itself. */
export function createDefaultReadSkillFile(): (workspaceDir: string, skillName: string) => Promise<string | undefined> {
  const indexes = new Map<string, Promise<Map<string, string>>>();
  return async (workspaceDir, skillName) => {
    let indexPromise = indexes.get(workspaceDir);
    if (!indexPromise) {
      indexPromise = buildSkillFileIndex(workspaceDir);
      indexes.set(workspaceDir, indexPromise);
    }
    return (await indexPromise).get(skillName);
  };
}

export const SKILLS_TTL_MS = 60_000;

/** Shared per-agent SWR/singleflight cache for `listAgentSkills`, reused by catalog, scan, and Workshop. */
export function createAgentSkillsCache(
  ttlMs: number,
  load: (agentId: string) => Promise<CatalogSkills>,
  now: () => number = Date.now,
) {
  return createSwrCache<CatalogSkills>(ttlMs, load, now, () => true, ttlMs * 4);
}

/** The `source: "openclaw-workspace"` skills in one agent's `listAgentSkills` answer that could be
 * added as ephemerals, each classified from its SKILL.md. Skips the agent's own name, every
 * first-class member id, and every skill an ephemeral already declares. Rejects when the host sent
 * no `workspaceDir`, since there is then nothing on disk to classify. */
export async function classifyWorkspaceSkills(
  skills: CatalogSkills,
  manifest: SquadManifest | null,
  readFile: (workspaceDir: string, skillName: string) => Promise<string | undefined>,
): Promise<WorkspaceSkillCandidate[]> {
  const workspaceDir = skills.workspaceDir;
  if (workspaceDir === undefined) throw new Error("no workspaceDir to scan for specialist candidates");

  const declaredEphemeralSkills = new Set<string>();
  for (const ephemeral of manifest?.ephemerals ?? []) {
    for (const name of ephemeral.skills ?? []) declaredEphemeralSkills.add(name);
  }
  const firstClassIds = new Set(manifest ? listFirstClassMembers(manifest).map((m) => m.id) : []);

  const candidates = skills.list.filter(
    (s) =>
      s.source === "openclaw-workspace" &&
      s.name !== skills.agent &&
      !firstClassIds.has(s.name) &&
      !declaredEphemeralSkills.has(s.name),
  );

  const list: WorkspaceSkillCandidate[] = [];
  for (const candidate of candidates) {
    const verdict = hasParentSegment(candidate.name)
      ? { shape: "unsure" as const, signals: [`skill name ${JSON.stringify(candidate.name)} would escape the workspace directory, refused`] }
      : await (async () => {
          const content = await readFile(workspaceDir, candidate.name);
          return content === undefined
            ? { shape: "unsure" as const, signals: [`no SKILL.md found under ${workspaceDir} for ${JSON.stringify(candidate.name)}`] }
            : classifySkillShape(content);
        })();
    list.push({
      name: candidate.name,
      ...(candidate.description !== undefined ? { description: candidate.description } : {}),
      ...(candidate.emoji !== undefined ? { emoji: candidate.emoji } : {}),
      shape: verdict.shape,
      signals: verdict.signals,
      proposedEphemeral: {
        id: deriveEphemeralId(candidate.name),
        purpose: (candidate.description ?? candidate.name).slice(0, 280),
        skills: [candidate.name],
      },
    });
  }
  return list;
}

/**
 * The host model list, shared by every catalog build. The first read waits for `models list` (once);
 * after that the last good list is served at once, and a read older than `ttlMs` refreshes in the
 * background, one at a time. A failed or slow read never replaces a good list — it stays until a
 * later read succeeds. With no good list yet, a failure is returned but not remembered, so the next
 * call reads again.
 */
export function createHostModelsCache(
  ttlMs: number,
  load: () => Promise<CatalogModel[]>,
  now: () => number = Date.now,
): { get(): Promise<LiveSource<CatalogModel[]>>; peek(): LiveSource<CatalogModel[]> | undefined; refresh(): Promise<LiveSource<CatalogModel[]>> } {
  let good: { at: number; source: LiveSource<CatalogModel[]> } | undefined;
  let inflight: Promise<LiveSource<CatalogModel[]>> | undefined;
  const refresh = (): Promise<LiveSource<CatalogModel[]>> => {
    if (inflight) return inflight;
    const started = now();
    const pending = load().then(
      (data): LiveSource<CatalogModel[]> => {
        const fresh: LiveSource<CatalogModel[]> = { ok: true, data, ms: now() - started };
        if (ttlMs > 0) good = { at: now(), source: fresh };
        return fresh;
      },
      (error): LiveSource<CatalogModel[]> => {
        const reason = formatErrorMessage(error);
        return { ok: false, reason, errorSummary: errorSummary("catalog", reason), ms: now() - started };
      },
    );
    inflight = pending;
    void pending.then(() => {
      if (inflight === pending) inflight = undefined;
    });
    return pending;
  };
  return {
    refresh,
    peek(): LiveSource<CatalogModel[]> | undefined {
      return good && now() - good.at < ttlMs ? good.source : undefined;
    },
    get(): Promise<LiveSource<CatalogModel[]>> {
      if (!good) return refresh();
      if (now() - good.at >= ttlMs) void refresh();
      return Promise.resolve(good.source);
    },
  };
}

/** Suggestions use the same catalog read as the selector and never select an option. */
export function presetRoleAdvice(presets: PresetSummary[], models: CatalogModel[]) {
  return Object.fromEntries(presets.map((preset) => {
    const roles = [preset.coordinator, ...preset.specialists, ...preset.ephemerals];
    return [preset.name, Object.fromEntries(roles.map(role => [role.id, {
      inputs: roleModelInputs(role),
      current: recommendRoleModel(role, models, "current"),
      "prefer-local": recommendRoleModel(role, models, "prefer-local"),
      "local-only": recommendRoleModel(role, models, "local-only"),
    }]))];
  }));
}

/** Assemble the ADD wizard's catalog. Read-only, like buildPanelSnapshot: it never throws — every
 * source degrades to `ok: false` on its own instead of failing the whole catalog. */
export async function buildCatalog(opts: BuildCatalogOptions, deps: BuildCatalogDeps): Promise<Catalog> {
  const now = deps.now ?? Date.now;
  const loadArchetypes = deps.archetypes ?? listArchetypes;
  // Built once per buildCatalog call (never module-level — see createDefaultReadSkillFile's doc
  // comment on why a longer-lived cache would risk staleness): scanWorkspaceSkills below calls this
  // once per candidate, all against the same workspaceDir, so this one instance is what turns that
  // into one directory walk instead of one per candidate.
  const readSkillFile = deps.readSkillFile ?? createDefaultReadSkillFile();
  const hostConfig = await Promise.resolve().then(deps.readHostConfig).catch(() => undefined);
  const agentsFromConfig = listHostAgentsFromConfig(hostConfig);
  const defaultsFromConfig = readConfigDefaults(hostConfig);

  // Shared across sources so a host that answers once is asked once: `agents` and `skills` both
  // need the host roster, `models` and `sandbox` both need the configured default model. A reject
  // here fails every consumer with the same reason; a "valid but unset" default resolves to
  // `undefined` instead, so the common unconfigured case never taints either source. The no-op
  // catches stop an early rejection being unhandled; consumers still await the original promise.
  const backings = new Set(opts.manifest ? listEphemeralBackings(opts.manifest).map((profile) => profile.agentId) : []);
  const hostAgentsPromise = (agentsFromConfig !== null ? Promise.resolve(agentsFromConfig) : listHostAgents(deps.run))
    .then((agents) => agents.filter((agent) => !backings.has(agent.id) && !isOwnedBackingWorkspace(agent.id, agent.workspace)));
  hostAgentsPromise.catch(() => undefined);
  const modelDefaultsPromise =
    defaultsFromConfig !== null
      ? Promise.resolve(defaultsFromConfig.modelDefaults)
      : configGet<{ primary?: unknown }>(deps.run, "agents.defaults.model");
  modelDefaultsPromise.catch(() => undefined);

  const archetypes = await loadArchetypes().catch(() => [] as Archetype[]);

  const roles: string[] = [];
  const seenRoles = new Set<string>();
  for (const a of archetypes) {
    if (a.tier === "specialist" && a.role && !seenRoles.has(a.role)) {
      seenRoles.add(a.role);
      roles.push(a.role);
    }
  }
  const domainSet = new Set<string>();
  if (opts.manifest) {
    for (const specialist of opts.manifest.specialists) if (specialist.domain) domainSet.add(specialist.domain);
  }
  for (const a of archetypes) if (a.tier === "specialist" && a.domain) domainSet.add(a.domain);
  const domains = [...domainSet].sort();

  const models = await (deps.models ? deps.models() : source(now, () => loadCatalogModels(deps.run, modelDefaultsPromise)));

  const agents = await source(now, async () => {
    const hostAgents = await hostAgentsPromise;
    const inSquadOf = new Map<string, string>();
    for (const [squadId, memberIds] of Object.entries(opts.squadMembers)) {
      for (const id of memberIds) if (!inSquadOf.has(id)) inSquadOf.set(id, squadId);
    }
    const systemId = systemAgentId(hostConfig);
    const systemWorkspace = hostAgents.find((a) => a.id === systemId)?.workspace;
    const systemReady =
      systemId !== undefined && systemWorkspace !== undefined &&
      systemAgentAccess(hostConfig, systemId).ready && (await applySkillInstalled(systemWorkspace));
    const list: CatalogAgent[] = hostAgents.map((a) => ({
      ...a,
      name: a.identityName ?? a.id,
      fallbacks: hostModelFallbacks(hostConfig, a.id),
      ...(deps.readHostConfig ? { proposer: proposerAccess(hostConfig, a.id) } : {}),
      ...(a.id === systemId ? { systemAgent: { ready: systemReady } } : {}),
      ...(inSquadOf.has(a.id) ? { inSquad: inSquadOf.get(a.id)! } : {}),
    }));
    list.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return list;
  });

  const skills = await source(now, async () => {
    const hostAgents = await hostAgentsPromise;
    const coordinatorId = opts.manifest?.coordinator.id;
    const knownCoordinator = coordinatorId !== undefined && hostAgents.some((a) => a.id === coordinatorId);
    const agentId = knownCoordinator ? coordinatorId : hostAgents[0]?.id;
    if (agentId === undefined) throw new Error("no agent to list skills for");
    return (deps.readAgentSkills ?? ((id) => listAgentSkills(deps.run, id)))(agentId);
  });

  const scanWorkspaceSkills = await source(now, async () => {
    if (!skills.ok) throw new Error(skills.reason);
    // The `skills` source above falls back to the first host agent when the viewed squad's coordinator is
    // not on this gateway, which is right for the ADD wizard's skill checkboxes (any agent's list is
    // better than none) and WRONG here: this scan's entire promise is "the COORDINATOR's workspace", and
    // the tab labels every candidate with the coordinator's name. A stranded coordinator must therefore yield
    // no candidates and a reason, never another agent's specialists under the coordinator's heading.
    const coordinatorId = opts.manifest?.coordinator.id;
    if (coordinatorId !== undefined && skills.data.agent !== coordinatorId) {
      throw new Error(
        `coordinator ${JSON.stringify(coordinatorId)} is not on this gateway, so its workspace cannot be scanned (the host answered for ${JSON.stringify(skills.data.agent)})`,
      );
    }
    return classifyWorkspaceSkills(skills.data, opts.manifest, readSkillFile);
  });

  const sandbox = await source(now, async () => {
    const modelDefaults = await modelDefaultsPromise;
    const sandboxDefaults =
      defaultsFromConfig !== null
        ? defaultsFromConfig.sandboxDefaults
        : await configGet<{ backend?: unknown; image?: unknown; network?: unknown }>(deps.run, "agents.defaults.sandbox");
    const openshell =
      defaultsFromConfig !== null
        ? defaultsFromConfig.openshell
        : await configGet<{ enabled?: unknown }>(deps.run, "plugins.entries.openshell");
    const workspaceDefault =
      defaultsFromConfig !== null
        ? defaultsFromConfig.workspaceDefault
        : await configGet<unknown>(deps.run, "agents.defaults.workspace");
    const primaryKey = typeof modelDefaults?.primary === "string" ? modelDefaults.primary : undefined;
    const backend = typeof sandboxDefaults?.backend === "string" ? sandboxDefaults.backend.trim() : "";
    return {
      backend: backend || "docker",
      openshell: { enabled: openshell?.enabled === true },
      ...(typeof sandboxDefaults?.image === "string" ? { image: sandboxDefaults.image } : {}),
      ...(typeof sandboxDefaults?.network === "string" ? { network: sandboxDefaults.network } : {}),
      ...(primaryKey !== undefined ? { defaultModel: primaryKey } : {}),
      ...(typeof workspaceDefault === "string" ? { workspace: workspaceDefault } : {}),
    };
  });

  return {
    at: now(),
    squadsDir: opts.squadsDir,
    home: opts.home,
    presets: opts.presets,
    ...(models.ok ? { roleAdvice: presetRoleAdvice(opts.presets, models.data) } : {}),
    stockTemplates: listStockTemplates(),
    squadProposals: [],
    roles,
    domains,
    squads: opts.squads,
    models,
    agents,
    skills,
    sandbox,
    scanWorkspaceSkills,
  };
}

/** 60 s cache keyed by squad id (`""` when unconfigured), same shape as createLiveDataCache. */
export function createCatalogCache(
  ttlMs: number,
  build: (key: string) => Promise<Catalog>,
  now: () => number = Date.now,
): { get(key: string): Promise<Catalog>; expire(key: string): void; expireAll(): void } {
  // A catalog with no model list is never kept as the good value (the picker would degrade to a text
  // box for the whole TTL); the last such result is served for one TTL so a failing host is probed
  // once per TTL, then the next request builds again (the host model cache still holds any earlier
  // good list). A good catalog is served stale for at most `CATALOG_MAX_STALE_TTLS` TTLs (10 minutes at
  // the 60 s TTL): an agent/skill list that is a few minutes old misleads nobody, but one whose
  // background rebuilds keep failing must not be served as current for hours — past the bound the
  // caller awaits a rebuild and sees its error.
  return createSwrCache<Catalog>(
    ttlMs,
    build,
    now,
    (catalog) => !(catalog.models && !catalog.models.ok),
    ttlMs * CATALOG_MAX_STALE_TTLS,
  );
}

/** How many TTLs a good catalog may be served stale before the next request awaits a rebuild. */
export const CATALOG_MAX_STALE_TTLS = 10;
