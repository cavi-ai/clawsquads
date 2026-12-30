// The read-only snapshot the ClawSquads control-UI tab renders: who is in the squad, whether each
// member is provisioned, how the squad graph lays out, and how much memory each scope holds. It
// composes the existing squad views (status, ephemerals) plus a per-scope fact count and the
// server-side graph layout, so the panel and the CLI report the same facts.

import { readFile, stat } from "node:fs/promises";

import type { Archetype } from "../data/archetypes.js";
import { listArchetypes } from "../data/archetypes.js";
import { listDashboardsForManifest, selectEnabledDashboards, type DashboardSkip, type DashboardSnapshot } from "./dashboards.js";
import { layoutSquadGraph, type SquadGraph } from "../graph/graph-layout.js";
import { memberHasAvatar, type HostMemberIdentity } from "../identity/identity-avatar.js";
import { listSkinsForManifest, resolveSkin, type Skin, type SkinSkip } from "../../manifest/skins.js";
import type { PresetSummary } from "../../templates/presets.js";
import { resolveEphemeralProfiles, type ResolvedEphemeralProfile } from "../../profiles/ephemeral/ephemeral-profile.js";
import { parseFacts } from "../../memory/fact-format.js";
import { factsFilePath } from "../../memory/paths.js";
import type { MemoryScope } from "../../memory/types.js";
import { resolveMemberScope, resolveSquadMemoryDir } from "../../squad/squad-memory.js";
import { manifestReadDigest } from "../../manifest/squad-manifest-file-sync.js";
import { listFirstClassMembers, listWorkflows, type SquadFirstClassMember, type SquadManifest, type SquadMemberIdentity, type SquadMemberVoice } from "../../manifest/squad-manifest.js";
import { defaultBoardAdapterRegistry, resolveBoardAdapterId } from "../../workboard/adapters/index.js";
import type { BoardAdapterDescriptor } from "../../workboard/board-adapter.js";
import { shouldBypassWorkboardForWorkflow, type EffectiveWorkflowExecution } from "../../workboard/dispatch-confinement.js";
import { defaultWorkflowEngineRegistry, resolveWorkflowEngine } from "../../workflow/adapters/index.js";
import type { WorkflowEngineDescriptor } from "../../workflow/engine-adapter.js";
import { workflowRevision } from "../../workflow/workflow-run.js";
import { resolveWorkflowsRoot, workflowFolderLayout } from "../../workflow/workflow-dirs.js";
import { computeFanoutCostProof, type FanoutCostProof } from "../../profiles/mcp-profiler.js";
import { COORDINATOR_DASHBOARD_TOOLS, COORDINATOR_GRANTED_TOOLS, MEMBER_GRANTED_TOOLS } from "../../squad/squad-tools.js";
import { lobsterGranted } from "../../squad/squad-config-patch.js";
import { renderSquadPipeline } from "../../workflow/lobster/lobster-pipeline.js";
import { generateSquadOpenShellPolicies, memberPolicyPath, type MemberOpenShellPolicy } from "../../host/openshell/openshell-policy.js";
import { recommendWorkflowPatterns, renderWorkflowMermaid, type RecommendedWorkflow } from "../../workflow/workflow-patterns.js";
import type { DoctorFinding } from "../../squad/squad-method.js";
import type { HostAgent } from "../../host/host-roster.js";
import type { SquadEntry } from "../../squad/squad-registry.js";
import { isMemberProvisioned, readSquadStatus, type SquadMemberStatus, type SquadPathState } from "../../squad/health/squad-status.js";
import type { LedgerWorkflowGrade } from "../../ledger/ports/workflow-grades.js";
import type { WorkflowGradeComparison } from "../../audit/workflow-trends.js";
import type { PendingWorkflowView } from "../../workflow/workflow-proposals.js";
import type { VoiceData } from "../voice/voice-data.js";

export type PanelMemberIdentity = { name?: string; emoji?: string; theme?: string };
export type PanelEphemeralIdentity = { name?: string; emoji?: string };
export type PanelEphemeral = ResolvedEphemeralProfile & { identity?: PanelEphemeralIdentity; hasAvatar?: boolean; loadout: PanelMemberLoadout };

export type PanelMember = {
  id: string;
  /** The identity name when set, otherwise the id. */
  displayName: string;
  tier: "coordinator" | "specialist";
  role?: string;
  model?: string;
  effort?: string;
  persona?: string;
  skills?: string[];
  domain?: string;
  extraSharedRoots?: string[];
  source: SquadMemberStatus["source"];
  workspaceState: SquadPathState;
  provisioned: boolean;
  identity?: PanelMemberIdentity;
  voice?: SquadMemberVoice;
  hasAvatar: boolean;
  loadout: PanelMemberLoadout;
};

/** `narrow`: the manifest lists `tools.allow`, so the host offers `count` tools by policy (the listed ones
 * plus the squad grant). `open`: no allow list, every tool the host would offer stays offered; `count` is 0.
 * `inherited`: prompt-only ephemeral inheriting its owner's tool policy. */
export type PanelMemberLoadout = { mode: "narrow" | "open" | "inherited"; allow: string[]; deny: string[]; count: number; mcpServers?: string[] };

/** One memory scope: how many facts it holds and the text of its three newest, newest first. */
export type PanelScopeCount = { label: string; factCount: number; recent: string[] };

export type PanelWorkflowGradeSummary = {
  latest: LedgerWorkflowGrade;
  count: number;
  avgScore: number;
  scoreDelta: number | null;
  regressionAlert: string | null;
  comparison?: WorkflowGradeComparison;
};

/** One row of the SQUAD view's SKILL CHANGES strip: a committed change to a squad member's skill,
 * recorded from the ledger's `skill_changes` table (../ledger/store.js). */
export type PanelSkillChange = { id: string; member: string; skillName: string; action: string; source: string; updatedAt: string };

/** Why a listed squad does not open: a few plain words and the settings at fault. `file` and `details` are the diagnostics behind it. */
export type SquadListProblem = { summary: string; settings: string[]; file: string; details: string[] };

/** One entry in the switcher's list: every squad this install serves; one that does not open carries why. */
export type SquadListItem = { id: string; name?: string; problem?: SquadListProblem };

export type PanelSnapshot =
  | { configured: false; reason: string; unknownSquad?: string; errors?: string[]; squads: SquadListItem[]; squadsDir: string; presets: PresetSummary[]; createSkins?: Array<{ id: string; label: string }>; nonce?: string; readToken?: string }
  | {
      configured: true;
      readOnly?: boolean;
      manifestPath: string;
      manifest: SquadManifest;
      /** The digest of the manifest text this snapshot was built from; a manifest save sends it back as `baseDigest`. */
      manifestDigest?: string;
      squads: SquadListItem[];
      squadsDir: string;
      presets: PresetSummary[];
      /** The team method's findings for this manifest: no host context at GET, host context after
       * a save. Renders as the FIGHT stage's TEAM CHECK strip and per-field finding lines. */
      doctor: DoctorFinding[];
      /** True when `doctor` was built without the Workboard sync facts (the page load skips those host
       * CLI calls); the tab fetches `?doctor=1` for the full list. */
      syncPending?: boolean;
      team: { name: string };
      squad: {
        id: string;
        name?: string;
        sharedDir: string;
        sharedMount: string;
        workflowsDir: string;
        workflowsDirCustom?: boolean;
        sharedState: SquadPathState;
        sandboxEnabled: boolean;
        namingTheme?: string;
      };
      members: PanelMember[];
      authorizedSharedMembers?: string[];
      voices?: VoiceData;
      ephemerals: PanelEphemeral[];
      fanoutEstimate?: FanoutCostProof;
      domains: Array<{ id: string; specialists: string[] }>;
      scopes: PanelScopeCount[];
      /** SKILL CHANGES strip rows for the squad's standing members; empty when the caller has none. */
      skillChanges: PanelSkillChange[];
      /** Latest impartial workflow grade + trend summary keyed by workflow id. */
      workflowGrades?: Record<string, PanelWorkflowGradeSummary>;
      /** Workflow proposals agents submitted (CLI or `squad_workflow_propose`), waiting for the
       * operator's approval in the tab; `errors` is non-empty when the proposal does not validate
       * against the squad (for example a missing runner). */
      workflowProposals: PendingWorkflowView[];
      memoryDir: string;
      graph: SquadGraph;
      /** Two-column layouts preserve labels at tablet and phone sizes. */
      graphTablet: SquadGraph;
      graphCompact: SquadGraph;
      archetypes: Archetype[];
      skins: Array<{ id: string; label: string }>;
      createSkins?: Array<{ id: string; label: string }>;
      skin: Skin;
      skinsSkipped: SkinSkip[];
      /** Every known dashboard (shipped + user): what the settings drawer offers. */
      dashboards: Array<{ id: string; label: string }>;
      /** The manifest's enabled dashboards in order: what the CABINET tray and the MOVES picker show. */
      dashboardsEnabled: Array<{ id: string; label: string }>;
      dashboardsSkipped: DashboardSkip[];
      workboard: { boardId: string; path: string; adapter?: string };
      boardAdapters?: BoardAdapterDescriptor[];
      workflowEngines?: WorkflowEngineDescriptor[];
      installed: boolean;
      openshellPolicies?: Array<Pick<MemberOpenShellPolicy, "memberId" | "agentId" | "tier" | "networkMode" | "presets" | "landlock" | "yaml"> & { policyPath: string }>;
      workflowPatterns?: RecommendedWorkflow[];
      workflowPipelines?: Record<string, { lobster: string; mermaid: string }>;
      workflowExecution?: Record<string, EffectiveWorkflowExecution>;
      /** Source revisions for workflow edits, recovered refinements and approval gates. */
      workflowRevisions?: Record<string, string>;
      /** Resolved folder and custom-link flag per saved workflow id. */
      workflowDirs?: Record<string, { dir: string; custom: boolean }>;
      nonce?: string;
      readToken?: string;
      /** When the operator last had this squad's tab in view, before this load. */
      seenAt?: number;
    };

export type BuildPanelSnapshotOptions = {
  getVoices?: (manifest: SquadManifest) => Promise<VoiceData>;
  authorizedSharedMembers?: string[];
  manifest: SquadManifest | null;
  /** `doctor` was built without the Workboard sync facts; the tab fetches `?doctor=1` for them. */
  syncPending?: boolean;
  manifestPath?: string;
  /** The digest of the manifest text on disk, for a manifest that was not read through the registry. */
  manifestDigest?: string;
  /** Operator override for the memory tree; defaults beside the private workspaces. */
  memoryDir?: string;
  archetypes?: () => Promise<Archetype[]>;
  reason?: string;
  /** The host resolver's identity for an agent id (host-identity.ts); defaults to none. */
  hostIdentity?: (memberId: string) => HostMemberIdentity | undefined;
  /** The host's agent roster: a host member's workspace and registration come from it. Omitted or
   * failing, those members read as not installed. */
  hostAgents?: () => Promise<HostAgent[]>;
  /** Injected for the `hasAvatar` cheap-path check; defaults to the real filesystem. */
  stat?: (path: string) => Promise<{ size: number }>;
  /** The switcher's list: every squad this install serves. */
  squads: SquadListItem[];
  /** The squad id the request named when no squad answers to it. */
  unknownSquad?: string | undefined;
  /** The install's one squads home, for the capability scope every nonce and read token binds to. */
  squadsDir: string;
  /** Every bundled preset, summarized for the CREATE view's picker. */
  presets: PresetSummary[];
  /** The team method's findings for this manifest, computed by the caller (register.ts); defaults
   * to none so a caller that has not run the doctor yet still gets a valid snapshot. */
  doctor?: DoctorFinding[];
  /** SKILL CHANGES strip rows, computed by the caller (register.ts) from the ledger; defaults to none. */
  skillChanges?: PanelSkillChange[];
  /** Latest impartial workflow grades + trend summaries keyed by workflow id. */
  workflowGrades?: Record<string, PanelWorkflowGradeSummary>;
  /** Pending agent-submitted workflow proposals for this squad, computed by the caller; defaults to none. */
  workflowProposals?: PendingWorkflowView[];
  /** Current host config snapshot so workflow execution modes (direct vs Workboard) can be shown upfront. */
  hostConfig?: unknown;
};

function squadProblemSummary(entry: SquadEntry): string {
  const problem = entry.problem;
  if (problem?.kind === "invalid") {
    const count = problem.settings.length;
    if (!count) return "Check the file's settings";
    return count === 1 ? "1 setting doesn't match" : `${count} settings don't match`;
  }
  if (problem?.kind === "not-json") return "Not valid JSON";
  if (problem?.kind === "missing") return "File is missing";
  if (problem?.kind === "duplicate") return "Id already used by another squad";
  return "File can't be read";
}

/** The switcher's list: every registry entry, sorted by id. An entry with no manifest says why in plain words. */
export function squadListItems(entries: readonly SquadEntry[]): SquadListItem[] {
  return entries.map((entry) => ({
    id: entry.id,
    ...(entry.manifest?.name ? { name: entry.manifest.name } : {}),
    ...(entry.manifest
      ? {}
      : {
          problem: {
            summary: squadProblemSummary(entry),
            settings: entry.problem?.settings ?? [],
            file: entry.path,
            details: entry.problem?.errors.length ? entry.problem.errors : entry.parseError ? [entry.parseError] : [],
          },
        }),
  }));
}

/**
 * The manifest's identity first; the host's name/emoji only fill what the manifest leaves empty. A
 * host emoji is skipped when the member has an avatar, because the tab shows an emoji instead of
 * the avatar wherever both exist.
 */
function panelMemberIdentity(
  identity: SquadMemberIdentity | undefined,
  host: HostMemberIdentity | undefined,
  hasAvatar: boolean,
): PanelMemberIdentity | undefined {
  const name = identity?.name ?? host?.name;
  const emoji = identity?.emoji ?? (hasAvatar ? undefined : host?.emoji);
  const theme = identity?.theme;
  if (!name && !emoji && !theme) return undefined;
  return { ...(name ? { name } : {}), ...(emoji ? { emoji } : {}), ...(theme ? { theme } : {}) };
}

/** A missing scope file is zero facts, not an error — the panel must never fail on absent memory. */
async function countScopeFacts(memoryDir: string, scope: MemoryScope): Promise<{ factCount: number; recent: string[] }> {
  try {
    const facts = parseFacts(await readFile(factsFilePath(memoryDir, scope), "utf8"));
    return { factCount: facts.length, recent: facts.slice(-3).reverse().map((fact) => fact.text) };
  } catch {
    // No facts file for this scope yet.
    return { factCount: 0, recent: [] };
  }
}

async function countScopes(
  manifest: SquadManifest,
  members: { id: string; domain?: string }[],
  memoryDir: string,
): Promise<PanelScopeCount[]> {
  const scopes: PanelScopeCount[] = [{ label: "squad", ...(await countScopeFacts(memoryDir, {})) }];

  const domains = [...new Set(members.map((member) => member.domain).filter((d): d is string => Boolean(d)))];
  for (const domain of domains) {
    scopes.push({ label: domain, ...(await countScopeFacts(memoryDir, { domain })) });
  }

  for (const member of members) {
    const resolved = resolveMemberScope(manifest, member.id);
    if (resolved.ok) {
      scopes.push({ label: resolved.label, ...(await countScopeFacts(memoryDir, resolved.scope)) });
    }
  }
  return scopes;
}

function mcpServersOf(tools: readonly string[]): string[] {
  const servers = new Set<string>();
  for (const tool of tools) {
    if (tool.startsWith("mcp__")) {
      const rest = tool.slice(5);
      const cut = rest.indexOf("__");
      if (cut > 0) servers.add(rest.slice(0, cut));
      continue;
    }
    const cut = tool.indexOf("__");
    if (cut > 0) servers.add(tool.slice(0, cut));
  }
  return [...servers].sort();
}

function memberLoadout(member: SquadFirstClassMember): PanelMemberLoadout {
  const allow = [...(member.tools?.allow ?? [])];
  const deny = [...(member.tools?.deny ?? [])];
  if (!allow.length) return { mode: "open", allow: [], deny, count: 0 };
  const grant = [
    ...MEMBER_GRANTED_TOOLS,
    ...(lobsterGranted(member) ? COORDINATOR_GRANTED_TOOLS : []),
    ...(member.tier === "coordinator" ? COORDINATOR_DASHBOARD_TOOLS : []),
  ];
  const mcpServers = mcpServersOf(allow);
  return {
    mode: "narrow",
    allow,
    deny,
    count: [...new Set([...allow, ...grant])].filter((tool) => !deny.includes(tool)).length,
    ...(mcpServers.length ? { mcpServers } : {}),
  };
}

function ephemeralLoadout(profile: SquadManifest["ephemerals"][number] | undefined): PanelMemberLoadout {
  const allow = [...(profile?.tools?.allow ?? [])];
  const deny = [...(profile?.tools?.deny ?? [])];
  if (!allow.length) return { mode: "inherited", allow: [], deny, count: 0 };
  const mcpServers = mcpServersOf(allow);
  return {
    mode: "narrow",
    allow,
    deny,
    count: allow.filter((tool) => !deny.includes(tool)).length,
    ...(mcpServers.length ? { mcpServers } : {}),
  };
}

/** Assemble the panel snapshot from the manifest. Read-only: it reads files, it never writes. */
export async function buildPanelSnapshot(o: BuildPanelSnapshotOptions): Promise<PanelSnapshot> {
  if (!o.manifest) {
    const { shipped } = await listSkinsForManifest(null);
    return {
      configured: false,
      reason: o.reason ?? "no squad manifest configured",
      ...(o.unknownSquad !== undefined ? { unknownSquad: o.unknownSquad } : {}),
      squads: o.squads,
      squadsDir: o.squadsDir,
      presets: o.presets,
      createSkins: shipped.map(({ id, label }) => ({ id, label })),
    };
  }
  const manifest = o.manifest;
  const manifestPath = o.manifestPath ?? "";
  const digest = o.manifestDigest ?? manifestReadDigest(manifest);
  const hostIdentity = o.hostIdentity ?? (() => undefined);
  const statFile = o.stat ?? stat;
  const status = await readSquadStatus(manifest, o.hostAgents ? { listHostAgentIds: o.hostAgents } : {});
  const declared = new Map(listFirstClassMembers(manifest).map((m) => [m.id, m]));
  const members: PanelMember[] = await Promise.all(
    status.members.map(async (s) => {
      const d = declared.get(s.id)!;
      const hasAvatar = await memberHasAvatar(
        { manifest, manifestPath, memberId: s.id },
        { stat: statFile, hostIdentity },
      );
      const identity = panelMemberIdentity(d.identity, hostIdentity(s.id), hasAvatar);
      return {
        id: s.id,
        displayName: identity?.name ?? s.id,
        tier: s.tier,
        ...(d.role ? { role: d.role } : {}),
        ...(d.model ? { model: d.model } : {}),
        ...(d.effort ? { effort: d.effort } : {}),
        ...(d.persona ? { persona: d.persona } : {}),
        ...(d.skills?.length ? { skills: [...d.skills] } : {}),
        ...(d.domain ? { domain: d.domain } : {}),
        ...(d.extraSharedRoots?.length ? { extraSharedRoots: d.extraSharedRoots } : {}),
        source: s.source,
        workspaceState: s.workspaceState,
        provisioned: isMemberProvisioned(s),
        ...(identity ? { identity } : {}),
        ...(d.voice ? { voice: d.voice } : {}),
        hasAvatar,
        loadout: memberLoadout(d),
      };
    }),
  );
  const ephemeralsById = new Map(manifest.ephemerals.map((e) => [e.id, e]));
  const ephemerals: PanelEphemeral[] = await Promise.all(
    resolveEphemeralProfiles(manifest).map(async (profile) => {
      const hasAvatar = await memberHasAvatar(
        { manifest, manifestPath, memberId: profile.id },
        { stat: statFile, hostIdentity },
      );
      const raw = ephemeralsById.get(profile.id);
      const name = profile.identity?.name;
      const emoji = raw?.identity?.emoji ?? (hasAvatar ? undefined : hostIdentity(profile.id)?.emoji);
      const identity = name || emoji ? { ...(name ? { name } : {}), ...(emoji ? { emoji } : {}) } : undefined;
      return {
        ...profile,
        ...(identity ? { identity } : {}),
        ...(hasAvatar ? { hasAvatar } : {}),
        loadout: ephemeralLoadout(raw),
      };
    }),
  );
  const domains: Array<{ id: string; specialists: string[] }> = [];
  for (const specialist of manifest.specialists) {
    if (!specialist.domain) continue;
    const entry = domains.find((x) => x.id === specialist.domain) ?? (domains.push({ id: specialist.domain, specialists: [] }), domains.at(-1)!);
    entry.specialists.push(specialist.id);
  }
  const dir = resolveSquadMemoryDir(manifest, o.memoryDir);
  const scopes = await countScopes(manifest, members.map((m) => ({ id: m.id, domain: m.domain })), dir);
  const { skins, shipped, skipped: skinsSkipped } = await listSkinsForManifest(manifest);
  const { dashboards, skipped: dashboardsSkipped } = await listDashboardsForManifest(manifest);
  const openshellPolicies = generateSquadOpenShellPolicies(manifest).map(({ memberId, agentId, tier, networkMode, presets, landlock, yaml }) => ({
    memberId,
    agentId,
    tier,
    networkMode,
    presets,
    landlock,
    policyPath: memberPolicyPath(manifest.id, memberId),
    yaml,
  }));
  const workflowPatterns = recommendWorkflowPatterns(manifest);
  const workflowPipelines: Record<string, { lobster: string; mermaid: string }> = {};
  const workflowExecution: Record<string, EffectiveWorkflowExecution> = {};
  const workflowRevisions: Record<string, string> = {};
  const workflowDirs: Record<string, { dir: string; custom: boolean }> = {};
  const boardAdapter = resolveBoardAdapterId(manifest, o.hostConfig);
  for (const wf of listWorkflows(manifest)) {
    const layout = workflowFolderLayout(manifest, wf);
    workflowDirs[wf.id] = { dir: layout.dir, custom: layout.custom };
    const resolved = resolveWorkflowEngine(manifest, wf, o.hostConfig, { defaultEngine: "workboard" });
    const exec: EffectiveWorkflowExecution = resolved.ok
      ? {
          configuredEngine: resolved.configuredEngine,
          effectiveEngine: resolved.effectiveEngine,
          bypassesWorkboard: resolved.bypassesWorkboard,
          ...(resolved.compatibility.reason === "workboard-disabled" || resolved.compatibility.reason === "openshell-confinement"
            ? { reason: resolved.compatibility.reason }
            : {}),
          runners: [],
        }
      : { configuredEngine: "workboard", effectiveEngine: "workboard", bypassesWorkboard: false, runners: [] };
    workflowExecution[wf.id] = exec;
    workflowRevisions[wf.id] = workflowRevision(wf);
    try {
      const direct = (exec.effectiveEngine !== "lobster" && exec.bypassesWorkboard) ||
        shouldBypassWorkboardForWorkflow(manifest, wf, o.hostConfig).bypass;
      workflowPipelines[wf.id] = {
        lobster: renderSquadPipeline(manifest, wf, { direct }),
        mermaid: renderWorkflowMermaid(wf),
      };
    } catch {
      // A hand-edited cyclic workflow skips preview instead of breaking panel load.
    }
  }
  const scopedTools = manifest.ephemerals.flatMap((profile) => profile.tools?.allow?.length ? [new Set(profile.tools.allow)] : []);
  const fanoutEstimate = scopedTools.length >= 3 ? computeFanoutCostProof({
    totalTools: new Set(scopedTools.flatMap((tools) => [...tools])).size,
    profileToolCounts: scopedTools.map((tools) => tools.size),
  }) : undefined;
  return {
    configured: true,
    ...(o.getVoices ? { voices: await o.getVoices(manifest) } : {}),
    manifestPath,
    manifest,
    authorizedSharedMembers: o.authorizedSharedMembers,
    ...(digest ? { manifestDigest: digest } : {}),
    squads: o.squads,
    squadsDir: o.squadsDir,
    presets: o.presets,
    doctor: o.doctor ?? [],
    ...(o.syncPending ? { syncPending: true } : {}),
    team: { name: manifest.name ?? manifest.id },
    squad: {
      id: manifest.id,
      ...(manifest.name ? { name: manifest.name } : {}),
      sharedDir: status.sharedDir,
      sharedMount: status.sharedMount,
      workflowsDir: resolveWorkflowsRoot(manifest),
      ...(manifest.workflowsDir ? { workflowsDirCustom: true } : {}),
      sharedState: status.sharedState,
      sandboxEnabled: manifest.sandbox.enabled,
      ...(manifest.ui?.namingTheme ? { namingTheme: manifest.ui.namingTheme } : {}),
    },
    members,
    ephemerals,
    ...(fanoutEstimate ? { fanoutEstimate } : {}),
    domains,
    scopes,
    skillChanges: o.skillChanges ?? [],
    ...(o.workflowGrades ? { workflowGrades: o.workflowGrades } : {}),
    workflowProposals: o.workflowProposals ?? [],
    memoryDir: dir,
    graph: layoutSquadGraph(manifest),
    graphTablet: layoutSquadGraph(manifest, { tablet: true }),
    graphCompact: layoutSquadGraph(manifest, { compact: true }),
    archetypes: await (o.archetypes ?? listArchetypes)(),
    skins: skins.map((s) => ({ id: s.id, label: s.label })),
    createSkins: shipped.map(({ id, label }) => ({ id, label })),
    skin: resolveSkin(skins, manifest.ui?.skin),
    skinsSkipped,
    dashboards: dashboards.map((d) => ({ id: d.id, label: d.label })),
    dashboardsEnabled: selectEnabledDashboards(manifest, dashboards).map((d) => ({ id: d.id, label: d.label })),
    dashboardsSkipped,
    workboard: { boardId: manifest.id, path: `/workboard/${encodeURIComponent(manifest.id)}`, adapter: boardAdapter },
    boardAdapters: defaultBoardAdapterRegistry.list(),
    workflowEngines: defaultWorkflowEngineRegistry.list(),
    installed: status.installed,
    openshellPolicies,
    workflowPatterns,
    workflowPipelines,
    workflowExecution,
    workflowRevisions,
    workflowDirs,
  };
}

/** The slim subset of the snapshot a dashboard tile resolver needs: member and ephemeral ids, and
 * per-scope fact counts. Built directly from the manifest (no status/graph/skin/avatar work) so a
 * `?live=1` poll can resolve dashboards on every request without repeating buildPanelSnapshot's
 * heavier reads. */
export async function buildDashboardSnapshot(manifest: SquadManifest, memoryDirOverride?: string): Promise<DashboardSnapshot> {
  const members = listFirstClassMembers(manifest).map((m) => ({ id: m.id, domain: m.domain }));
  const ephemerals = resolveEphemeralProfiles(manifest).map((p) => ({ id: p.id }));
  const dir = resolveSquadMemoryDir(manifest, memoryDirOverride);
  const scopes = await countScopes(manifest, members, dir);
  return { members: members.map((m) => ({ id: m.id })), ephemerals, scopes };
}
