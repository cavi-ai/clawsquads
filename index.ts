import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import path from "node:path";
import { listAgentIds, resolveAgentWorkspaceDir } from "openclaw/plugin-sdk/agent-runtime";
import { mutateConfigFile } from "openclaw/plugin-sdk/config-mutation";
import { createRuntimeConfigReader, getRuntimeConfigSnapshot } from "openclaw/plugin-sdk/runtime-config-snapshot";
import { getSessionEntryAsync, resolveStorePath } from "openclaw/plugin-sdk/session-store-runtime";
import {
  definePluginEntry,
  type OpenClawPluginApi,
  type OpenClawPluginDefinition,
} from "./api.js";
import { CLAWSQUADS_PLUGIN_ID, resolveClawsquadsPluginConfig, resolveSquadsDir, resolveWorkshopMode } from "./src/config.js";
import { registerClawsquadsCli } from "./src/cli.js";
import { SQUAD_MANIFEST_ENV_KEY } from "./src/manifest/squad-manifest-file.js";
import { createSquadRegistry, findNativeAgentClaim, isAuthorizedConsumer, routerFor } from "./src/squad/squad-registry.js";
import { registerEphemeralSpawnHook } from "./src/profiles/ephemeral/ephemeral-spawn-hook.js";
import { collectHostSkillSearchDirs } from "./src/profiles/profile-skills.js";
import { createLaneSessionRegistry, registerLaneRuntimeEnforcement } from "./src/profiles/ephemeral/lane-runtime-enforce.js";
import { syncSquadMemberDocs } from "./src/profiles/member/member-sync.js";
import { createSquadMemoryStoreResolver, registerSquadMemoryTools } from "./src/memory/memory-tools.js";
import { createSquadMemoryCorpusSupplement } from "./src/memory/corpus-supplement.js";
import { searchNativeCanonicalMemory } from "./src/memory/adapters/native-canonical-recall.js";
import { knowledgeMemoryAdapter, openclawCanonicalMemoryAdapter } from "./src/memory/adapters/index.js";
import { registerSquadTools } from "./src/tools.js";
import { registerSquadWorkflowTool } from "./src/workflow/workflow-proposal-tool.js";
import { registerSquadWorkflowRunTool } from "./src/workflow/workflow-run-tool.js";
import { registerSquadPlanContextTool } from "./src/squad/lifecycle/squad-plan-context.js";
import { registerMemberNoteHook } from "./src/profiles/member/member-note-hook.js";
import { registerSquadContextHook } from "./src/squad/squad-context-hook.js";
import { createSquadProposalCapture, registerSquadProposalCapture } from "./src/squad/proposals/squad-proposal-capture.js";
import { registerSquadProposalTool } from "./src/squad/proposals/squad-proposal-tool.js";
import { registerSquadApplyTool } from "./src/squad/lifecycle/squad-apply-tool.js";
import { patchHasPendingBindAllowlist } from "./src/squad/squad-config-patch.js";
import { createSquadUpOps } from "./src/squad/lifecycle/squad-up-exec.js";
import { createSquadProposalStore, resolveSquadProposalsDir } from "./src/squad/proposals/squad-proposals.js";
import { createWorkflowProposalStore, proposalDigest, resolveWorkflowProposalsDir } from "./src/workflow/workflow-proposals.js";
import { applyCoordinatorProposals, createWorkflowApplier } from "./src/workflow/workflow-apply.js";
import { registerControlUiPanel } from "./src/control-ui/register.js";
import { registerSquadNotifications } from "./src/notifications.js";
import { expireGuard } from "./src/control-ui/data/live-data.js";
import { readRunReport } from "./src/control-ui/data/views/records-data.js";
import { defaultExec, dockerImageProbe, openshellProbe } from "./src/host/run-readiness.js";
import { registerOpenShellVerification, resolveOpenShellRuntime } from "./src/host/openshell/openshell-runtime.js";
import { readGuard } from "./src/host/openshell/openshell-guard.js";
import { createRecordingGuard } from "./src/host/openshell/guard-record.js";
import { agentEntry, agentSandboxScope, openshellPlugin } from "./src/host/host-sandbox.js";
import { hostPort } from "./src/host/host.js";
import { workboardSessionBoardLookup } from "./src/host/host-port.js";
import { createBindAllowlistProbe } from "./src/host/host-config-schema.js";
import { registerOpenShellAsk } from "./src/host/openshell/openshell-ask.js";
import { registerOpenShellPolicyEnforcement } from "./src/host/openshell/openshell-enforce.js";
import { boardPortFor } from "./src/workboard/adapters/index.js";
import { registerSquadWorkboardTools } from "./src/workboard/tools.js";
import { registerWorkflowAssignGate } from "./src/workflow/assign-gate.js";
import { openLedger, resolveLedgerPath } from "./src/ledger/store.js";
import { registerLedgerHooks } from "./src/ledger/hooks.js";
import { registerBoardAdvanceHook } from "./src/workboard/advance-hook.js";
import { registerHandoff } from "./src/workboard/handoff.js";
import { reviewWaitingBranches } from "./src/workboard/branch-review.js";
import { cliGitPort } from "./src/host/git-port.js";
import { openclawCliRunner } from "./src/runners/claws-add-runner.js";
import { createGatewayRpcCaller } from "./src/runners/gateway-rpc.js";
import { registerWorkflowAuditService } from "./src/audit/audit-scheduler.js";
import { registerSkillWorkshopHooks } from "./src/workshop/hooks.js";
import { createHostIdentityResolver } from "./src/control-ui/identity/host-identity.js";

export {
  BUILTIN_VERIFIED_ENGINES,
  DEFAULT_WORKFLOW_ENGINE_ID,
  defaultWorkflowEngineRegistry,
  listWorkflowEngines,
  registerWorkflowEngineAdapter,
  resolveWorkflowEngine,
  resolveWorkflowEngineId,
  compareWorkflowEngines,
  compileLangGraphSpec,
  renderLangGraphPython,
  compileDeclarativeGraphV1,
  importDeclarativeGraphToSquadWorkflow,
  declarativeGraphV1Schema,
} from "./src/workflow/adapters/index.js";
export type { ResolvedWorkflowEngine } from "./src/workflow/adapters/index.js";
export {
  DEFAULT_BOARD_ADAPTER_ID,
  defaultBoardAdapterRegistry,
  listBoardAdapters,
  registerBoardAdapter,
  resolveBoardAdapter,
  resolveBoardAdapterId,
  resolveBoardPort,
  boardPortFor,
  openclawBoardAdapter,
  internalBoardAdapter,
  createInternalBoardPort,
  drainInternalBoardRuns,
} from "./src/workboard/adapters/index.js";
export type {
  BoardAdapter,
  BoardAdapterCapabilities,
  BoardAdapterContext,
  BoardAdapterDescriptor,
  BoardAdapterRegistry,
} from "./src/workboard/board-adapter.js";
export type {
  WorkflowEngineAdapter,
  WorkflowEngineCapabilities,
  WorkflowEngineComparison,
  WorkflowEngineComparisonRow,
  WorkflowEngineCompatibility,
  WorkflowEngineDescriptor,
  WorkflowEngineExport,
  WorkflowEngineRegistry,
  WorkflowEngineResumeContext,
  WorkflowEngineRunContext,
  WorkflowEngineRunResult,
  WorkflowEngineValidation,
} from "./src/workflow/engine-adapter.js";
export {
  DEFAULT_MEMORY_ADAPTER_ID,
  defaultMemoryAdapterRegistry,
  listMemoryAdapters,
  registerMemoryAdapter,
  resolveMemoryAdapter,
  resolveMemoryAdapterId,
  knowledgeMemoryAdapter,
  obsidianVaultMemoryAdapter,
  scanObsidianVault,
  searchObsidianVault,
  readObsidianNote,
  sqliteMarkdownMemoryAdapter,
  openclawCanonicalMemoryAdapter,
  factHitToCanonicalSearchResult,
  factToCanonicalGetResult,
} from "./src/memory/adapters/index.js";
export {
  DEFAULT_PROFILE_ADAPTER_ID,
  defaultProfileAdapterRegistry,
  listProfileAdapters,
  registerProfileAdapter,
  importProfileViaAdapter,
  exportProfileViaAdapter,
  clawsquadsProfileAdapter,
  capabilityV1ProfileAdapter,
  agentSessionsProfileAdapter,
  caviProducerProfileAdapter,
} from "./src/profiles/adapters/index.js";
export type {
  CanonicalProfile,
  LaunchHost,
  ProfileAdapter,
  ProfileAdapterDescriptor,
  ProfileAdapterRegistry,
  ProfileImportResult,
} from "./src/profiles/profile-adapter.js";
export type {
  CanonicalMemoryCorpusProvider,
  CanonicalMemoryGetResult,
  CanonicalMemorySearchResult,
  MemoryAdapter,
  MemoryAdapterCapabilities,
  MemoryAdapterContext,
  MemoryAdapterDescriptor,
  MemoryAdapterRegistry,
} from "./src/memory/memory-adapter.js";

const clawsquadsPlugin: OpenClawPluginDefinition = definePluginEntry({
  id: CLAWSQUADS_PLUGIN_ID,
  name: "ClawSquads",
  description: "Provision squads of agents with one shared workspace and private workspaces.",
  register(api: OpenClawPluginApi) {
    const pluginConfig = resolveClawsquadsPluginConfig(api.pluginConfig);
    const registeredConfig = createRuntimeConfigReader(api.config);
    const readHostConfig = () => getRuntimeConfigSnapshot() ?? registeredConfig();
    const run = openclawCliRunner();
    // One SDK client and Workboard revision cache for tools, hooks and the panel.
    const callGateway = createGatewayRpcCaller({ run, useDirect: true });
    const workboardSessionBoard = workboardSessionBoardLookup(callGateway);
    const host = hostPort(run, { callGateway, readHostConfig });

    // Every squad under the squads home, plus the config/env manifest outside it: read on demand and
    // re-read when the home or a manifest changes, so a squad created by the CLI or the tab is served
    // on the next call without a gateway restart. Consumers route by caller; nothing is "active".
    const registry = createSquadRegistry({
      squadsDir: resolveSquadsDir(pluginConfig),
      extraManifestPaths: () => [pluginConfig.manifestPath, process.env[SQUAD_MANIFEST_ENV_KEY]],
      logger: api.logger,
    });
    const router = routerFor(registry);

    registerSquadTools(api, { router, registry });
    // Agents propose workflows; the operator approves them in the tab. One store for the tool and the
    // tab, so a proposal submitted here is the one the tab lists.
    // The proposal store records the matching audit decision on the same lazy ledger as the panel.
    const ledger = openLedger(resolveLedgerPath({ ledgerPath: pluginConfig.ledgerPath }), { logger: api.logger });
    const workflowProposals = createWorkflowProposalStore(resolveWorkflowProposalsDir(pluginConfig), undefined, ledger);
    registerClawsquadsCli(api, pluginConfig, {
      registry,
      ledger,
      workflowProposals,
      runClawCommand: run,
      readHostConfig,
      runReport: readRunReport,
    });
    const applyWorkflow = createWorkflowApplier({
      registry,
      workboardFor: (manifest) => boardPortFor(manifest, { run, callGateway, hostConfig: readHostConfig() }),
      readHostConfig,
    });
    const workshopMode = resolveWorkshopMode(pluginConfig);
    let panel: ReturnType<typeof registerControlUiPanel>;
    const notifications = registerSquadNotifications(api, {
      registry, ledger, run, callGateway, readHostConfig,
      approveGate: (manifest, gate) => panel.approveGate(manifest, gate),
      denyGate: (manifest, gate) => panel.denyGate(manifest, gate),
      expireLive: (manifest) => panel.expireLive(manifest),
      approveWorkflowProposal: async (manifest, entry, digest, expectedRevision) => {
        const sourceRevision = entry.audit?.proposal.sourceRevision;
        const result = await applyWorkflow(manifest.id, entry.workflow, {
          actor: "operator",
          operatorApproved: true,
          expectedRevision,
          ...(sourceRevision !== undefined ? { sourceRevision } : {}),
          pending: { store: workflowProposals, digest },
        });
        if (result.ok) {
          await workflowProposals.remove(manifest.id, entry.workflow.id, {
            only: (item) => proposalDigest(item) === digest,
            ...(result.saved ? { saved: result.saved } : {}),
          }).catch(() => false);
        }
        return result;
      },
      rejectWorkflowProposal: (manifest, workflowId, digest) =>
        workflowProposals.remove(manifest.id, workflowId, {
          only: (item) => proposalDigest(item) === digest,
        }),
    });
    registerSquadWorkflowTool(api, { router, registry, store: workflowProposals, apply: applyWorkflow, mode: workshopMode, notifications, readHostConfig });
    registerSquadWorkflowRunTool(api, {
      router,
      workboardSessionBoard,
      captureSession: notifications.captureSession,
      startWorkflow: (manifest, workflowId, authorizeAssignment) => panel.startWorkflow(manifest, workflowId, authorizeAssignment),
      approveWorkflow: (manifest, input) => panel.approveWorkflow(manifest, input),
    });
    // The operator's agent proposes whole squads; the tab approves them. One store for the tool and the tab.
    const squadProposals = createSquadProposalStore(resolveSquadProposalsDir(registry.squadsDir));
    registerSquadPlanContextTool(api, { registry, run, readHostConfig });
    // Proposals a coordinator submitted before it could set up its own workflows are applied once at start.
    api.on("gateway_start", () => {
      void applyCoordinatorProposals({ registry, store: workflowProposals, apply: applyWorkflow, logger: api.logger }).catch(
        (error: unknown) => {
          api.logger?.warn?.(`clawsquads: pending workflow apply failed: ${formatErrorMessage(error)}`);
        },
      );
      for (const entry of registry.list()) {
        if (!entry.manifest) continue;
        void syncSquadMemberDocs(entry.manifest, readHostConfig).then(({ failures }) => {
          for (const failure of failures) api.logger?.warn?.(`clawsquads: member docs sync failed for ${entry.id}: ${failure}`);
        }, (error: unknown) => {
          api.logger?.warn?.(`clawsquads: member docs sync failed for ${entry.id}: ${formatErrorMessage(error)}`);
        });
      }
    });
    // Shared with the memory corpus supplement below, so the two never open a second SQLite handle
    // for the same squad's memory tree.
    const memoryStoreFor = createSquadMemoryStoreResolver({ memoryDir: pluginConfig.memoryDir, readHostConfig });
    registerSquadMemoryTools(api, {
      router,
      workboardSessionBoard,
      storeFor: memoryStoreFor,
      canonicalRecall: {
        adapterId: openclawCanonicalMemoryAdapter.id,
        adapterIds: [knowledgeMemoryAdapter.id, openclawCanonicalMemoryAdapter.id],
        search: searchNativeCanonicalMemory,
      },
    });
    // Serves the same squad facts to the host's own memory_search/memory_get, next to its other
    // memory sources, rather than only through squad_memory_recall.
    api.registerMemoryCorpusSupplement(
      createSquadMemoryCorpusSupplement({
        squadForMember: (id) => registry.byMember(id)?.manifest ?? null,
        workboardSessionBoard,
        squadForId: (id) => registry.get(id)?.manifest ?? null,
        squadIds: () => router.squadIds(),
        isAuthorizedConsumer: (agentId, consumerSquadId) => isAuthorizedConsumer(registry, agentId, consumerSquadId),
        storeFor: memoryStoreFor,
      }),
    );
    // Intercepts sessions_spawn so a profile-labelled spawn actually runs with the profile's
    // settings, rather than depending on the model to pass them.
    const listManifests = () => registry.list().flatMap((entry) => (entry.manifest ? [entry.manifest] : []));
    const guardSquad = (agentId: string) => {
      const claim = findNativeAgentClaim(listManifests(), agentId);
      return claim && claim !== "ambiguous" ? claim.manifest : undefined;
    };
    const laneRegistry = createLaneSessionRegistry();
    registerLaneRuntimeEnforcement(api, {
      registry: laneRegistry,
      readSession: (sessionKey, agentId) => {
        const storePath = resolveStorePath(readHostConfig()?.session?.store, { agentId });
        return getSessionEntryAsync({ sessionKey, agentId, storePath, readConsistency: "latest" });
      },
      squadForId: (id) => registry.get(id)?.manifest ?? undefined,
      listManifests,
    });
    registerEphemeralSpawnHook(api, {
      callGateway,
      router,
      run,
      readHostConfig,
      listManifests,
      squadsForProfile: (profileId) => registry.byEphemeral(profileId).map((entry) => entry.manifest!),
      onLaneSpawn: (entry) => laneRegistry.recordPendingSpawn(entry),
      skillSearchDirs: (manifest, callerId, ownerId) => {
        const manifestPath = registry.get(manifest.id)?.path;
        const manifestDir = manifestPath ? path.dirname(manifestPath) : undefined;
        const hostConfig = readHostConfig();
        const ownerWs = ownerId ? agentEntry(hostConfig, ownerId)?.workspace : undefined;
        const callerWs = callerId ? agentEntry(hostConfig, callerId)?.workspace : undefined;
        const searchDirs = collectHostSkillSearchDirs(hostConfig, {
          manifest,
          manifestDir,
          ownerWs: typeof ownerWs === "string" ? ownerWs : undefined,
          callerWs: typeof callerWs === "string" ? callerWs : undefined,
        });
        return { baseDir: manifestDir, searchDirs };
      },
    });
    // Share the tool-completion subscription between guard enforcement and the ledger.
    let observeToolCompletion: ((ctx: { agentId?: string; sessionKey?: string }) => void) | undefined;
    const enforcement = registerOpenShellPolicyEnforcement(api, {
      resolveRuntime: resolveOpenShellRuntime,
      listManifests,
      readHostConfig,
      logger: api.logger,
      observeToolCompletion: (ctx) => observeToolCompletion?.(ctx),
      recordDenials: (agentId, events, attempt) => {
        const recorded = ledger.recordGuardDenials(events);
        const observed = attempt && retry.observe(events, attempt);
        if (!recorded && !observed) return;
        const squad = guardSquad(agentId)?.id;
        if (squad) expireGuard(recordingGuard, squad);
      },
    });
    const recordingGuard = createRecordingGuard({
      read: (memberIds) => readGuard({
        run, exec: defaultExec, plugin: () => openshellPlugin(readHostConfig()), memberIds,
      }),
      ledger,
      retryStatus: (denial) => retry.status(denial),
    });
    // One provisioning path for the tab's Approve and the system agent's squad_apply.
    const acceptsBindAllowlist = createBindAllowlistProbe(run, callGateway, readHostConfig);
    const squadUp = createSquadUpOps({
      registry,
      readHostConfig,
      runClawCommand: run,
      mutateConfig: mutateConfigFile,
      canWriteBindAllowlist: async (patch) => patchHasPendingBindAllowlist(patch) && (await acceptsBindAllowlist()),
      ledger,
      logger: { info: (message) => api.logger?.info?.(message) },
    });
    // The system agent asks the operator to approve a plan another agent filed; its turn outlasts the prompt.
    const squadApply = registerSquadApplyTool(api, {
      notifications,
      proposals: { proposals: squadProposals, registry, run, squadUp, hostConfig: readHostConfig },
      readHostConfig,
      callGateway,
      workspaceFor: (agentId) => resolveAgentWorkspaceDir(readHostConfig(), agentId),
      logger: api.logger,
    });
    registerSquadProposalTool(api, { registry, store: squadProposals, run, readHostConfig, handOff: squadApply.handOff });
    const proposalCapture = createSquadProposalCapture({ registry, store: squadProposals, run, readHostConfig, handOff: squadApply.handOff });
    registerSquadContextHook(api, {
      squadForMember: (id) => registry.byMember(id)?.manifest ?? undefined,
      workboardSessionBoard,
      squadForId: (id) => registry.get(id)?.manifest ?? undefined,
      squadIds: () => router.squadIds(),
      activeLaneForSession: (sessionKey) => laneRegistry.getActiveLane(sessionKey),
      readHostConfig,
      notice: (ctx) => proposalCapture.noticeFor(ctx),
      guide: (ctx) => proposalCapture.guideFor(ctx),
    });
    registerMemberNoteHook(api, { squadForMember: (id) => registry.byMember(id)?.manifest ?? undefined, readHostConfig });
    registerSquadProposalCapture(api, proposalCapture);
    // Token usage reaches the ledger through the host's `llm_output`/`agent_end` hooks.
    const ledgerHooks = registerLedgerHooks(api, {
      store: ledger,
      registerToolCompletion: (observer) => { observeToolCompletion = observer; },
      memberSquad: (id) => guardSquad(id) ?? null,
      squadForId: (id) => registry.get(id)?.manifest ?? null,
      squadIds: () => router.squadIds(),
      sessionLane: (sessionKey, agentId) => {
        const lane = laneRegistry.getActiveLane(sessionKey);
        return lane?.agentId === agentId ? { squadId: lane.squadId, profileId: lane.profileId } : undefined;
      },
      now: Date.now,
    });
    registerHandoff(api, {
      call: callGateway,
      run,
      ledger,
      workboardSessionBoard,
      squadForMember: (id) => registry.byMember(id)?.manifest ?? undefined,
      squadForId: (id) => registry.get(id)?.manifest ?? undefined,
      squadIds: () => router.squadIds(),
      readHostConfig,
    });
    // A finished member run triggers one board pass so dependent cards start without a click.
    let auditScheduler: ReturnType<typeof registerWorkflowAuditService> | undefined;
    registerBoardAdvanceHook(api, {
      checkBoard: notifications.checkBoard,
      listManifests: () => registry.list().flatMap((entry) => (entry.manifest ? [entry.manifest] : [])),
      readHostConfig,
      run,
      callGateway,
      ledger,
      // A card that now waits for review, in a project that isolates work, gets its branch reviewed.
      afterPass: async (squadId) => {
        auditScheduler?.trigger(squadId);
        const manifest = registry.list().find((entry) => entry.manifest?.id === squadId)?.manifest;
        if (!manifest) return;
        const result = await reviewWaitingBranches({
          run, git: cliGitPort(), ledger, callGateway, readHostConfig,
          squadForMember: (id) => registry.byMember(id)?.manifest,
        }, manifest);
        for (const error of result.errors) api.logger.warn(`clawsquads: branch review for ${squadId}: ${error.slice(0, 300)}`);
      },
    });
    // Adds the "ClawSquads" tab to the control UI, served from a gateway HTTP route.
    panel = registerControlUiPanel(api, {
      run,
      callGateway,
      host,
      proposalOutcome: notifications.outcome,
      onBoardRead: notifications.onBoardRead,
      resolveWorkflowPrompt: notifications.resolveWorkflowPrompt,
      workboardSessionBoard,
      checkBoard: notifications.checkBoard,
      registry,
      memoryDir: pluginConfig.memoryDir,
      ledger,
      ledgerPath: pluginConfig.ledgerPath,
      hostIdentity: createHostIdentityResolver(readHostConfig),
      hostConfig: api.config,
      readHostConfig,
      runActivity: ledgerHooks.inFlight,
      probeImage: dockerImageProbe(),
      probeOpenShell: openshellProbe(),
      readGuard: recordingGuard,
      queueGuardRetry: (denial) => retry.queue(denial),
      enforcement,
      workflowProposals,
      applyWorkflow,
      workshopMode,
      squadProposals,
      squadUp,
    });
    registerOpenShellVerification(api, registry, enforcement, readHostConfig);
    const retry = registerOpenShellAsk(api, {
      squadForMember: guardSquad,
      ledger,
      enforcement,
      hasSessionSandbox: (member) => agentSandboxScope(readHostConfig(), member) === "session",
      allow: (manifest, args) => panel.allowBlocked(manifest, args),
      logger: api.logger,
    });
    // The Lobster seam: a pipeline step assigns work to a member as a Workboard card via openclaw.invoke.
    const sessionLookup = {
      workboardSessionBoard,
      squadForId: (id: string) => registry.get(id)?.manifest ?? null,
      isAuthorizedConsumer: (agentId: string, consumerSquadId: string) => isAuthorizedConsumer(registry, agentId, consumerSquadId),
      squadIds: () => router.squadIds(),
    };
    registerSquadWorkboardTools(api, {
      ...sessionLookup,
      run,
      onAssignment: notifications.onAssignment,
      canDecideCard: notifications.canDecideCard,
      decideCard: panel.decideCard,
      readHostConfig,
      squadForMember: (member) => registry.byMember(member)?.manifest ?? null,
      ledger,
      callGateway,
    });
    // A workflow step that needs approval is not assigned until the approval is recorded.
    registerWorkflowAssignGate(api, {
      ...sessionLookup,
      hasPendingApproval: notifications.hasPendingApproval,
      callGateway,
      readHostConfig,
      squadForMember: (member) => registry.byMember(member)?.manifest ?? undefined,
      run,
      ledger,
    });
    // Opt-in scheduled impartial workflow audits (disabled by default: `audit.schedule: "manual"`).
    auditScheduler = registerWorkflowAuditService(api, {
      callGateway,
      readHostConfig,
      manifestPathFor: (squadId) => registry.get(squadId)?.path,
      listManifests: () => registry.list().flatMap((entry) => (entry.manifest ? [entry.manifest] : [])),
      ledger,
      run,
    });
    api.on("gateway_stop", () => {
      ledger.close();
      memoryStoreFor.closeAll?.();
    });
    // Skill Workshop feedback: stamps a skill revision change onto the squad ledger and records it
    // against the member whose workspace holds the skill.
    registerSkillWorkshopHooks(api, {
      listManifests: () => registry.list().flatMap((entry) => (entry.manifest ? [entry.manifest] : [])),
      store: ledger,
      now: Date.now,
      onChanged: panel.invalidateSkillViews,
      agentForWorkspace: (workspaceDir) => {
        const wanted = path.resolve(workspaceDir);
        const cfg = readHostConfig();
        return listAgentIds(cfg).find((id) => path.resolve(resolveAgentWorkspaceDir(cfg, id)) === wanted);
      },
    });
  },
});

export default clawsquadsPlugin;
