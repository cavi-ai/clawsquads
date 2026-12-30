// Runs the method table over one manifest. Pure given its context; `buildDoctorContext` and
// `buildSyncContext` are the only parts that talk to the host or the disk, and neither throws: a
// host that does not answer, or a directory that cannot be read, turns into an absent context field
// or one `host-unreachable` warning per failed fetch, so a validation can always run offline.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import type { Dirent } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

import type { OpenClawPluginApi } from "../../../api.js";
import { commandErrorMessage, type ClawCommandRunner } from "../../runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "../../runners/gateway-rpc.js";
import { parseJsonOutput } from "../../cli/cli-output.js";
import { pathState } from "../../fs-probe.js";
import type { WorkboardPort } from "../../host/host-port.js";
import { boardPortFor } from "../../workboard/adapters/index.js";
import { listHostAgents, listHostAgentsFromConfig, type HostAgent } from "../../host/host-roster.js";
import { parseHostCatalog, type HostModelFull, type ModelFact } from "../../host/catalog/model-catalog.js";
import { agentEntry, openshellPlugin } from "../../host/host-sandbox.js";
import { baselinePolicyPath, creationPolicyError, lintOpenShellPolicyFile, requiredLandlock } from "../../host/openshell/openshell-policy.js";
import type { ProbeExec } from "../../host/run-readiness.js";
import { listFirstClassMembers, listProjects, listWorkflows, type SquadManifest } from "../../manifest/squad-manifest.js";
import { collectHostSkillSearchDirs, resolveRuntimeProfileSkills } from "../../profiles/profile-skills.js";
import { resolveSquadMemoryDir } from "../squad-memory.js";
import { SQUAD_METHOD, type DoctorContext, type DoctorFinding } from "../squad-method.js";
import { failureText } from "../../values.js";
import { acpMemberRoute } from "../member-runtime.js";

export type DoctorResult = { ok: boolean; findings: DoctorFinding[] };

type CreationPolicyFacts = { openshellStrictCreationPolicyError?: string };

export function runSquadDoctor(manifest: SquadManifest, ctx: DoctorContext & CreationPolicyFacts = {}): DoctorResult {
  const findings: DoctorFinding[] = [];
  const strict = requiredLandlock(manifest) === "hard_requirement";
  if (strict) {
    ctx = {
      ...ctx,
      openshellCreationPolicyError: ctx.openshellCreationPolicyError ?? ctx.openshellStrictCreationPolicyError,
      openshellBaselinePath: ctx.openshellBaselinePath
        ? baselinePolicyPath(path.dirname(ctx.openshellBaselinePath), "hard_requirement") : undefined,
    };
  }
  for (const rule of SQUAD_METHOD) {
    for (const finding of rule.check(manifest, ctx)) {
      if (strict && rule.code === "openshell-policy-invalid" && ctx.openshellCreationPolicyError) {
        findings.push({ code: rule.code, severity: rule.severity, ...finding,
          fix: "Set landlock.compatibility to hard_requirement and network_policies to {} in the private OpenShell creation policy." });
      } else {
        findings.push({ code: rule.code, severity: rule.severity, ...finding });
      }
    }
  }
  if (ctx.hostConfig !== undefined) {
    for (const [index, member] of listFirstClassMembers(manifest).entries()) {
      const prefix = index === 0 ? "coordinator." : `specialists.${index - 1}.`;
      const route = acpMemberRoute(member, ctx.hostConfig, prefix);
      if (route) findings.push(...route.findings);
    }
  }
  // Stable sort: errors first, table order within each severity.
  findings.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1));
  return { ok: !findings.some((finding) => finding.severity === "error"), findings };
}

export function formatDoctorFindings(findings: DoctorFinding[]): string[] {
  return findings.map(
    (f) => `${f.severity} ${f.code}${f.path ? ` ${f.path}` : ""}: ${f.message}${f.fix ? ` (${f.fix})` : ""}`,
  );
}

export type HostModel = Pick<ModelFact, "key" | "available">;
type RawModelsList = { models?: unknown[]; providerOutcomes?: unknown; error?: { message?: unknown } };

export type ListHostModelsOptions = {
  callGateway?: GatewayRpcCaller;
  preparedOnly?: boolean;
  /** Only after the operator requests fresh provider discovery. */
  refresh?: boolean;
  /** Explicit host agent id for multi-agent gateways that require an owner. */
  agentId?: string;
  /** Retry owner. Pass null when the roster lookup already ran and yielded no owner. */
  fallbackAgentId?: string | null;
};

const MULTI_AGENT_OWNER_ERROR_RE = /no explicit owner|set agentId to one of the configured agents/i;

function modelCatalogOwner(agents?: readonly HostAgent[]): string | undefined {
  return agents?.find((agent) => agent.isDefault)?.id ?? agents?.[0]?.id;
}

/** Every row of `models list --json`, kept to the fields the doctor and the control-UI catalog both
 * read. The document is `{ count, models: [...] }`; `available`/`local` come back `null` when the
 * host has not resolved them yet, which is kept distinct from `false` here so a caller can decide
 * how to treat "unresolved" for itself. */
export async function listHostModelsFull(
  run: ClawCommandRunner,
  options: ListHostModelsOptions = {},
): Promise<HostModelFull[]> {
  const read = async (agentId?: string): Promise<HostModelFull[]> => {
    let parsed: RawModelsList | undefined;
    if (options.callGateway) {
      parsed = await options.callGateway<RawModelsList>("models.list", {
        view: "default",
        includeDetails: true,
        ...(agentId ? { agentId } : {}),
        ...(options.refresh ? { refresh: true } : options.preparedOnly ? { preparedOnly: true } : {}),
      });
    } else {
      const result = await run(["models", "list", ...(agentId ? ["--agent", agentId] : []), ...(options.refresh ? ["--refresh"] : []), "--json"]);
      parsed = parseJsonOutput<RawModelsList>(result.stdout) ?? parseJsonOutput<RawModelsList>(result.stderr);
      if (result.code !== 0) throw new Error(commandErrorMessage(result));
    }
    // A successful command can still carry a Gateway error envelope.
    if (!Array.isArray(parsed?.models)) {
      throw new Error(typeof parsed?.error?.message === "string" ? parsed.error.message : "models list returned no JSON");
    }
    return parseHostCatalog(parsed.models, parsed.providerOutcomes);
  };
  try {
    return await read(options.agentId);
  } catch (error) {
    if (options.agentId || !MULTI_AGENT_OWNER_ERROR_RE.test(formatErrorMessage(error))) throw error;
    const retryAgentId = options.fallbackAgentId === undefined
      ? modelCatalogOwner(await listHostAgents(run).catch(() => []))
      : options.fallbackAgentId;
    if (!retryAgentId) throw error;
    return read(retryAgentId);
  }
}

/** `models list --json` → the two fields the doctor reads. */
export async function listHostModels(
  run: ClawCommandRunner,
  options: ListHostModelsOptions = {},
): Promise<HostModel[]> {
  const full = await listHostModelsFull(run, options);
  return full.map(({ key, available }) => ({ key, available }));
}

export type BuildDoctorContextParams = Omit<
  DoctorContext,
  "hostErrors" | "hostDelegation"
> & {
  callGateway?: GatewayRpcCaller;
  preparedOnly?: boolean;
  /** Optional explicit host agent id for multi-agent `models list --agent`. */
  agentId?: string;
};

type HostAgentEntry = { subagents?: { allowAgents?: unknown } };

function allowedAgents(entry?: HostAgentEntry): string[] | undefined {
  const allow = entry?.subagents?.allowAgents;
  return Array.isArray(allow) ? allow.filter((value): value is string => typeof value === "string") : undefined;
}

function pluginHooks(hooks?: { allowConversationAccess?: unknown; allowPromptModification?: unknown } | null) {
  return {
    ...(typeof hooks?.allowConversationAccess === "boolean" ? { allowConversationAccess: hooks.allowConversationAccess } : {}),
    ...(typeof hooks?.allowPromptModification === "boolean" ? { allowPromptModification: hooks.allowPromptModification } : {}),
  };
}

/** Project only facts supplied by the Gateway. Missing sections still use the native CLI. */
export function doctorFactsFromConfig(config: unknown): Pick<DoctorContext, "hostAgents" | "hostDelegation" | "hostPluginHooks"> {
  const facts: Pick<DoctorContext, "hostAgents" | "hostDelegation" | "hostPluginHooks"> = {};
  const host = config as OpenClawPluginApi["config"] | undefined;
  const roster = listHostAgentsFromConfig(config);
  if (roster) {
    facts.hostAgents = roster;
    const entries = host?.agents?.entries;
    facts.hostDelegation = Object.fromEntries(roster.map(({ id }) => [id, allowedAgents(entries?.[id] ?? agentEntry(config, id))]));
  }
  const plugin = host?.plugins?.entries?.clawsquads;
  if (plugin && typeof plugin === "object" && !Array.isArray(plugin)) facts.hostPluginHooks = pluginHooks(plugin.hooks);
  return facts;
}

/**
 * `agents.entries.<id>.subagents.allowAgents` for every agent the host config holds. An agent that
 * sets none maps to `undefined`, which the method table reads as "self-spawn only" — the same thing
 * upstream reads it as.
 *
 * A host with no roster at all answers "valid but unset", which is an empty roster rather than a
 * failure: the same distinction `control-ui/catalog.ts` draws for every other `config get`. Only a
 * real failure is thrown, so it lands as one `host-unreachable` warning instead of a wrong finding.
 */
export async function readHostDelegation(
  run: ClawCommandRunner,
): Promise<Record<string, string[] | undefined>> {
  const result = await run(["config", "get", "agents.entries", "--json"]);
  const stream = result.stdout.trim() ? result.stdout : result.stderr;
  if (result.code !== 0) {
    const parsed = parseJsonOutput<{ ok?: boolean; error?: { message?: unknown } }>(stream);
    if (parsed?.ok === false && typeof parsed.error?.message === "string" && /valid but unset/i.test(parsed.error.message)) {
      return {};
    }
    throw new Error(commandErrorMessage(result));
  }
  const entries = parseJsonOutput<Record<string, HostAgentEntry>>(stream);
  if (!entries) {
    throw new Error("config get agents.entries returned no JSON");
  }
  const out: Record<string, string[] | undefined> = {};
  for (const [id, entry] of Object.entries(entries)) {
    out[id] = allowedAgents(entry);
  }
  return out;
}

/**
 * `plugins.entries.clawsquads.hooks` — the host's own gate on this plugin's Workshop/skill hooks
 * (checked by the `hooks-consent-missing` doctor rule). "Valid but unset" (nobody has configured
 * the block yet) answers `{}`, same treatment as `readHostDelegation`'s empty roster — the rule
 * itself then reports the missing consent flag, not this fetch.
 */
export async function readHostPluginHooks(
  run: ClawCommandRunner,
): Promise<{ allowConversationAccess?: boolean; allowPromptModification?: boolean }> {
  const result = await run(["config", "get", "plugins.entries.clawsquads.hooks", "--json"]);
  const stream = result.stdout.trim() ? result.stdout : result.stderr;
  if (result.code !== 0) {
    const parsed = parseJsonOutput<{ ok?: boolean; error?: { message?: unknown } }>(stream);
    if (parsed?.ok === false && typeof parsed.error?.message === "string" && /valid but unset/i.test(parsed.error.message)) {
      return {};
    }
    throw new Error(commandErrorMessage(result));
  }
  return pluginHooks(parseJsonOutput<{ allowConversationAccess?: unknown; allowPromptModification?: unknown }>(stream));
}

function needsSetupModels(manifest: SquadManifest): boolean {
  return manifest.modelRouting === "local-only" || !!manifest.audit?.auditorModel ||
    listFirstClassMembers(manifest).some((member) => member.source === "host" || !!member.model) ||
    manifest.ephemerals.some((profile) => !!profile.model || !!profile.allowedModels?.length);
}

/** The host half of a context: roster and model catalog, each failure recorded instead of thrown. */
export async function buildDoctorContext(
  run: ClawCommandRunner,
  params: BuildDoctorContextParams = {},
  setup?: { manifest: SquadManifest; manifestDir?: string; force?: boolean; roster?: HostAgent[] },
): Promise<DoctorContext> {
  const { callGateway, agentId, preparedOnly, ...facts } = params;
  const ctx: DoctorContext = { ...doctorFactsFromConfig(facts.hostConfig), ...facts };
  if (setup?.roster) ctx.hostAgents = setup.roster;
  // Run the same rules with only local facts before starting any nested OpenClaw CLI.
  // hostErrors signals a completed live check, so leave it absent during this pass.
  if (setup && !setup.force && !runSquadDoctor(setup.manifest, ctx).ok) return ctx;
  const hostErrors: string[] = [];
  ctx.hostErrors = hostErrors;
  try {
    ctx.hostAgents ??= await listHostAgents(run);
  } catch (error) {
    hostErrors.push(`agents list: ${formatErrorMessage(error)}`);
  }
  if ((!setup || needsSetupModels(setup.manifest)) && ctx.modelsFull === undefined && ctx.models === undefined) {
    try {
      const full = await listHostModelsFull(run, {
        preparedOnly,
        ...(agentId ? { agentId } : {}),
        ...(callGateway ? { callGateway } : {}),
        fallbackAgentId: modelCatalogOwner(ctx.hostAgents) ?? null,
      });
      ctx.modelsFull = full.map(({ key, available, local }) => ({ key, available, local }));
      ctx.models = full.map(({ key, available }) => ({ key, available }));
      if (ctx.models.length === 0) {
        hostErrors.push(
          "models list: the host's model catalog is empty; run `openclaw models list --refresh` to resolve provider models",
        );
      }
    } catch (error) {
      hostErrors.push(`models list: ${formatErrorMessage(error)}`);
    }
  }
  try {
    ctx.hostDelegation ??= await readHostDelegation(run);
  } catch (error) {
    hostErrors.push(`config get agents.entries: ${formatErrorMessage(error)}`);
  }
  try {
    ctx.hostPluginHooks ??= await readHostPluginHooks(run);
  } catch (error) {
    hostErrors.push(`config get plugins.entries.clawsquads.hooks: ${formatErrorMessage(error)}`);
  }
  if (setup && ctx.ephemeralSkills === undefined && setup.manifest.ephemerals.some((e) => e.skills?.length)) {
    ctx.ephemeralSkills = await probeEphemeralSkills(setup.manifest, {
      manifestDir: setup.manifestDir,
      hostAgents: ctx.hostAgents,
      hostConfig: ctx.hostConfig,
    });
  }
  return ctx;
}

/** Resolves declared `ephemerals[i].skills` into `DoctorContext["ephemeralSkills"]`. Never throws. */
export async function probeEphemeralSkills(
  manifest: SquadManifest,
  options: { manifestDir?: string; hostAgents?: readonly HostAgent[]; hostConfig?: unknown; includeHostDefaults?: boolean } = {},
): Promise<NonNullable<DoctorContext["ephemeralSkills"]>> {
  const out: NonNullable<DoctorContext["ephemeralSkills"]> = {};
  const byId = new Map((options.hostAgents ?? []).map((a) => [a.id, a.workspace] as const));
  const includeHostDefaults = options.includeHostDefaults ?? Boolean(options.hostConfig);
  for (const profile of manifest.ephemerals) {
    if (!profile.skills?.length) continue;
    const ownerWs = profile.owner ? byId.get(profile.owner) : undefined;
    const coordWs = byId.get(manifest.coordinator.id);
    const searchDirs = collectHostSkillSearchDirs(options.hostConfig, {
      manifest,
      manifestDir: options.manifestDir,
      ownerWs,
      coordWs,
      includeHostDefaults,
    });
    const result = await resolveRuntimeProfileSkills(profile.skills, {
      baseDir: ownerWs ?? coordWs ?? options.manifestDir,
      searchDirs,
      ...(profile.tools?.allow?.length ? { allowedTools: profile.tools.allow } : {}),
    });
    const driftedTools = result.resolved
      .filter((skill) => skill.driftedTools.length > 0)
      .map((skill) => ({ ref: skill.ref, tools: skill.driftedTools }));
    out[profile.id] = { missing: result.missing, driftedTools };
  }
  return out;
}

/** Checks whether the host's configured OpenShell policy file exists and passes offline lint. */
export async function probeOpenShellPolicy(
  hostConfig: unknown,
  exec?: ProbeExec,
): Promise<Pick<DoctorContext, "openshellPolicyExists" | "openshellPolicyUnreadable" | "openshellCreationPolicyError" | "openshellPolicyLintError"> & CreationPolicyFacts> {
  const plugin = openshellPlugin(hostConfig);
  if (!plugin.policy) return { openshellPolicyExists: false };
  const found = await pathState(plugin.policy);
  if (found.state === "unreadable") return { openshellPolicyUnreadable: found.code };
  if (found.state === "missing" || !found.stat.isFile()) return { openshellPolicyExists: false };
  const error = await creationPolicyError(plugin.policy, "best_effort");
  if (error) return { openshellPolicyExists: true, openshellCreationPolicyError: error };
  // Host facts may be shared by squads with different Landlock requirements.
  const strictError = await creationPolicyError(plugin.policy, "hard_requirement");
  const lint = await lintOpenShellPolicyFile(plugin.policy, plugin, exec);
  return {
    openshellPolicyExists: true,
    ...(strictError ? { openshellStrictCreationPolicyError: strictError } : {}),
    ...(!lint.ok && !lint.skipped ? { openshellPolicyLintError: lint.output } : {}),
  };
}

/** `projectDirs`' facts: whether each project path is a directory on disk, or why it could not be read. Never throws. */
export async function probeProjectDirs(manifest: SquadManifest): Promise<NonNullable<DoctorContext["projectDirs"]>> {
  const out: NonNullable<DoctorContext["projectDirs"]> = {};
  for (const project of listProjects(manifest)) {
    const found = await pathState(project.path);
    out[project.path] = found.state === "unreadable" ? { unreadable: found.code } : found.state === "present" && found.stat.isDirectory();
  }
  return out;
}

/** `workflowDirs`' facts: whether each custom `workflowsDir` or `workflow.dir` is a directory on disk. Never throws. */
export async function probeWorkflowDirs(manifest: SquadManifest): Promise<NonNullable<DoctorContext["workflowDirs"]>> {
  const out: NonNullable<DoctorContext["workflowDirs"]> = {};
  const targets = new Set<string>();
  if (manifest.workflowsDir) targets.add(manifest.workflowsDir);
  for (const workflow of listWorkflows(manifest)) {
    if (workflow.dir) targets.add(workflow.dir);
  }
  for (const dir of targets) {
    const found = await pathState(dir);
    out[dir] = found.state === "unreadable" ? { unreadable: found.code } : found.state === "present" && found.stat.isDirectory();
  }
  return out;
}

export type BuildSyncContextOptions = {
  /** Operator override for the memory tree's base directory. Forwarded to `resolveSquadMemoryDir`. */
  memoryDir?: string;
  /** The Workboard port the board facts are read through; resolved from board adapter when absent. */
  workboard?: WorkboardPort;
  /** Host config for resolving the squad's board adapter. */
  hostConfig?: unknown;
};

type SyncContextFields = Pick<DoctorContext, "board" | "memoryTree" | "hostErrors">;

/**
 * The two facts `board-sync` and `memory-sync` read. Separate from `buildDoctorContext` and never
 * called from it: a live Workboard round trip and a directory walk are a cost `init`, `apply`, and
 * the tab's save must not pay on every manifest touch, so a caller opts in explicitly (the CLI's
 * `doctor --sync`). Like `buildDoctorContext`, this never throws — a failed host call or an
 * unreadable directory just leaves its field absent (its rule then skips) and, for a host call,
 * records why in `hostErrors`.
 */
export async function buildSyncContext(
  run: ClawCommandRunner,
  manifest: SquadManifest,
  options: BuildSyncContextOptions = {},
): Promise<SyncContextFields> {
  const hostErrors: string[] = [];
  const ctx: SyncContextFields = {};
  try {
    ctx.board = await fetchBoardFacts(boardPortFor(manifest, { run, hostConfig: options.hostConfig, workboard: options.workboard, readOnly: true }), manifest);
  } catch (error) {
    hostErrors.push(`workboard: ${formatErrorMessage(error)}`);
  }
  try {
    ctx.memoryTree = await fetchMemoryTree(manifest, options.memoryDir);
  } catch (error) {
    // Every read inside fetchMemoryTree already turns its own failure into a field of the tree;
    // this only guards against something unforeseen so the property still holds absolutely.
    hostErrors.push(`memory tree: ${formatErrorMessage(error)}`);
  }
  if (hostErrors.length) {
    ctx.hostErrors = hostErrors;
  }
  return ctx;
}

/**
 * Translates `buildSyncContext`'s raw facts into the `board`/`memoryTree` fields `board-sync` and
 * `memory-sync` read, with one adjustment each: a memory tree or a Workboard board that has simply
 * never come into being yet — no fact ever written, no card ever created, nothing for `reconcile` to
 * have missed — must not read as either rule's "does not exist" warning, which would otherwise fire
 * on literally every squad the moment it is created (a brand-new squad — including one with real,
 * live cards on a still-unnamed board — has never touched either). Each field is forwarded only once
 * there is something to say about it (`memoryTree.dirExists`, `board.exists`); the rule itself still
 * knows how to render "does not exist" when given the fact directly (each has its own direct test),
 * it just never receives it through this path. Left absent, a field reads as "skip" (`squad-method.ts`'s
 * existing contract for every sync rule), so the SYNC line shows "nothing to sync yet" rather than a
 * warning — the one place this judgement lives, shared by every caller (`cli.ts`'s `doctor --sync`
 * and this file's own manifest-edit/panel routes), not duplicated or re-decided per caller.
 *
 * A failed live fetch (`sync.hostErrors`) is dropped rather than forwarded into `hostErrors`: an
 * absent `board`/`memoryTree` already reads as "we don't know yet" (both rules skip), and folding a
 * Workboard-fetch failure into `hostErrors` would wrongly claim the roster/model rules were skipped
 * too — `host-unreachable` stays reserved for the host context most rules actually depend on.
 */
export function syncDoctorFields(sync: SyncContextFields): Pick<DoctorContext, "board" | "memoryTree"> {
  return {
    ...(sync.board?.exists ? { board: sync.board } : {}),
    ...(sync.memoryTree?.dirExists ? { memoryTree: sync.memoryTree } : {}),
  };
}

/** `workboard list --board <id> --json`'s card shape, trimmed to the fields board-sync needs.
 * `--json` returns archived cards too (unlike the default text output), so `metadata.archivedAt`
 * is read to exclude them: an assignee is only worth flagging while their card is still live. */
type SyncBoardCard = { agentId?: unknown; metadata?: { archivedAt?: unknown } };
/** `gateway call workboard.boards.list --json`'s board shape, trimmed the same way. */
type SyncBoardSummary = { id?: unknown; name?: unknown };

/**
 * `board.cardAssignees` comes from `workboard list --board <id> --json`, parsed exactly like
 * src/control-ui/live-data.ts:106's `cards` source (that file is not part of this change, so this is
 * a second, deliberately minimal parser rather than a silently drifting one — see
 * needs_from_other_files), with archived cards dropped before their assignee is collected.
 * `board.name` cannot come from that same call: it reports cards, never the board's own identity.
 * The name lives in the board registry that `workboard.boards.upsert`
 * (src/workboard/workboard-runner.ts) writes through, read back here via `gateway call
 * workboard.boards.list` — but that same listing also carries an entry for any board with at least
 * one card, upserted or not (extensions/workboard/src/store-core.ts's `listBoards`), and
 * `buildBoardUpsert`'s own naming there is best-effort (`assign`'s doc comment: a failed upsert
 * "never fails the assign — the board just keeps its bare id as a name"). So an entry with no `name`
 * is a normal, common state — a board `assign` has created but never (yet, or successfully) named —
 * and is kept distinct from no entry at all: `exists` answers "is there a board", `name` answers
 * "does it have one", and only the first is "no Workboard board exists yet for squad" per board-sync.
 */
async function fetchBoardFacts(
  workboard: WorkboardPort,
  manifest: SquadManifest,
): Promise<NonNullable<DoctorContext["board"]>> {
  const listed = await workboard.listCards(manifest.id);
  if (!listed.ok) throw new Error(failureText(listed));
  const cardsParsed = { cards: listed.value as SyncBoardCard[] };
  const cardAssignees = [
    ...new Set(
      (cardsParsed.cards ?? []).flatMap((card) =>
        typeof card.agentId === "string" && !card.metadata?.archivedAt ? [card.agentId] : [],
      ),
    ),
  ];

  const boards = await workboard.listBoards();
  if (!boards.ok) throw new Error(failureText(boards));
  const own = (boards.value as SyncBoardSummary[]).find((board) => board.id === manifest.id);
  const name = own && typeof own.name === "string" ? own.name : undefined;
  return { exists: own !== undefined, ...(name !== undefined ? { name } : {}), cardAssignees };
}

/** Every directory entry of `dir`; none when it is missing or not a directory. Any other failure is thrown. */
async function listDirEntries(dir: string): Promise<Dirent[]> {
  try {
    return await fsp.readdir(dir, { withFileTypes: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw error;
  }
}

/** Adds one id per `<membersDir>/<id>.md` file — the on-disk shape src/memory/paths.ts's
 * `factsFilePath` writes for a member scope, domain-qualified or not. */
async function collectMemberIds(membersDir: string, out: Set<string>): Promise<void> {
  for (const entry of await listDirEntries(membersDir)) {
    if (entry.isFile() && entry.name.endsWith(".md")) {
      out.add(entry.name.slice(0, -".md".length));
    }
  }
}

/**
 * `memoryTree`'s facts: whether the resolved memory directory exists, and every member id that owns
 * at least one fact file anywhere under it — `<dir>/members/<id>.md` and
 * `<dir>/domains/<domain>/members/<id>.md` (src/memory/paths.ts's layout). Walks the real disk
 * rather than the manifest's current members, so a scope left behind by a removed member is still
 * found.
 */
async function fetchMemoryTree(
  manifest: SquadManifest,
  memoryDir?: string,
): Promise<NonNullable<DoctorContext["memoryTree"]>> {
  const dir = resolveSquadMemoryDir(manifest, memoryDir);
  const found = await pathState(dir);
  if (found.state === "missing") return { dirExists: false, memberIdsOnDisk: [] };
  if (found.state === "unreadable") return { dirExists: true, unreadable: found.code, memberIdsOnDisk: [] };
  const memberIdsOnDisk = new Set<string>();
  try {
    await collectMemberIds(path.join(dir, "members"), memberIdsOnDisk);
    for (const entry of await listDirEntries(path.join(dir, "domains"))) {
      if (entry.isDirectory()) {
        await collectMemberIds(path.join(dir, "domains", entry.name, "members"), memberIdsOnDisk);
      }
    }
  } catch (error) {
    return { dirExists: true, unreadable: (error as NodeJS.ErrnoException).code ?? "UNKNOWN", memberIdsOnDisk: [] };
  }
  return { dirExists: true, memberIdsOnDisk: [...memberIdsOnDisk] };
}
