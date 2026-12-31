import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import path from "node:path";
import { listAgentIds, resolveAgentWorkspaceDir } from "openclaw/plugin-sdk/agent-runtime";
import { mutateConfigFile } from "openclaw/plugin-sdk/config-mutation";
import { createRuntimeConfigReader, getRuntimeConfigSnapshot } from "openclaw/plugin-sdk/runtime-config-snapshot";
import { getSessionEntryAsync, resolveStorePath } from "openclaw/plugin-sdk/session-store-runtime";
import type { OpenClawPluginApi } from "../api.js";
import { resolveClawsquadsPluginConfig, resolveSquadsDir, resolveWorkshopMode } from "./config.js";
import { registerClawsquadsCli } from "./cli.js";
import { SQUAD_MANIFEST_ENV_KEY } from "./manifest/squad-manifest-file.js";
import { createSquadRegistry, findNativeAgentClaim, isAuthorizedConsumer, routerFor } from "./squad/squad-registry.js";
import { registerEphemeralSpawnHook } from "./profiles/ephemeral/ephemeral-spawn-hook.js";
import { hostRuntimeSkillLookup } from "./profiles/profile-skills.js";
import { createLaneSessionRegistry, registerLaneRuntimeEnforcement } from "./profiles/ephemeral/lane-runtime-enforce.js";
import { createSquadMemoryStoreResolver, registerSquadMemoryTools } from "./memory/memory-tools.js";
import { createSquadMemoryCorpusSupplement } from "./memory/corpus-supplement.js";
import { searchNativeCanonicalMemory } from "./memory/adapters/native-canonical-recall.js";
import { knowledgeMemoryAdapter, openclawCanonicalMemoryAdapter } from "./memory/adapters/index.js";
import { registerSquadTools } from "./tools.js";
import { registerSquadWorkflowTool } from "./workflow/workflow-proposal-tool.js";
import { registerSquadWorkflowRunTool } from "./workflow/workflow-run-tool.js";
import { registerSquadPlanContextTool } from "./squad/lifecycle/squad-plan-context.js";
import { registerSquadContextHook } from "./squad/squad-context-hook.js";
import { createSquadProposalCapture, registerSquadProposalCapture } from "./squad/proposals/squad-proposal-capture.js";
import { registerSquadProposalTool } from "./squad/proposals/squad-proposal-tool.js";
import { registerSquadApplyTool } from "./squad/lifecycle/squad-apply-tool.js";
import { patchHasPendingBindAllowlist } from "./squad/squad-config-patch.js";
import { createSquadUpOps } from "./squad/lifecycle/squad-up-exec.js";
import { createSquadProposalStore, resolveSquadProposalsDir } from "./squad/proposals/squad-proposals.js";
import { createWorkflowProposalStore, proposalDigest, resolveWorkflowProposalsDir } from "./workflow/workflow-proposals.js";
import { applyCoordinatorProposals, createWorkflowApplier } from "./workflow/workflow-apply.js";
import { registerSquadNotifications, type ReviewGate, type SquadNotifications } from "./notifications.js";
import type { NoticeTarget } from "./ledger/ports/notification-state.js";
import type { PanelActionResult } from "./actions/types.js";
import type { RunReportReader } from "./cli/helpers.js";
import type { CardDecision } from "./workboard/card-outcome.js";
import { defaultExec, dockerImageProbe, openshellProbe } from "./host/run-readiness.js";
import { registerOpenShellVerification, resolveOpenShellRuntime } from "./host/openshell/openshell-runtime.js";
import { readGuard } from "./host/openshell/openshell-guard.js";
import { createRecordingGuard } from "./host/openshell/guard-record.js";
import { agentEntry, agentSandboxScope, openshellPlugin } from "./host/host-sandbox.js";
import { hostPort, type HostPort } from "./host/host.js";
import { workboardSessionBoardLookup, type WorkboardSessionBoardLookup } from "./host/host-port.js";
import { createBindAllowlistProbe } from "./host/host-config-schema.js";
import { registerOpenShellRetry, type BlockedAllow } from "./host/openshell/openshell-retry.js";
import { registerOpenShellPolicyEnforcement, type EnforcementFailure } from "./host/openshell/openshell-enforce.js";
import { boardPortFor } from "./workboard/adapters/index.js";
import { registerSquadWorkboardTools } from "./workboard/tools.js";
import { registerWorkflowAssignGate } from "./workflow/assign-gate.js";
import { openLedger, resolveLedgerPath, type Ledger } from "./ledger/store.js";
import { registerLedgerHooks, type RunActivity } from "./ledger/hooks.js";
import { registerBoardAdvanceHook } from "./workboard/advance-hook.js";
import { registerHandoff } from "./workboard/handoff.js";
import { reviewWaitingBranches } from "./workboard/branch-review.js";
import { cliGitPort } from "./host/git-port.js";
import { openclawCliRunner, type ClawCommandRunner } from "./runners/claws-add-runner.js";
import { createGatewayRpcCaller, type GatewayRpcCaller } from "./runners/gateway-rpc.js";
import { registerWorkflowAuditService } from "./audit/audit-scheduler.js";
import { registerSkillWorkshopHooks } from "./workshop/hooks.js";
import { createKeyedMutex, type KeyedMutex } from "./util/concurrency.js";
import type { SquadManifest } from "./manifest/squad-manifest.js";
import type { SquadRegistry } from "./squad/squad-registry.js";
import type { WorkflowApplier } from "./workflow/workflow-apply.js";
import type { WorkflowProposalStore } from "./workflow/workflow-proposals.js";
import type { SquadProposalStore } from "./squad/proposals/squad-proposals.js";
import type { SquadUpOps } from "./squad/lifecycle/squad-up-exec.js";
import type { WorkshopMode } from "./config.js";

type PanelHandle = {
  invalidateSkillViews: Parameters<typeof registerSkillWorkshopHooks>[1]["onChanged"];
  expireLive: (manifest: SquadManifest) => void;
  decideCard: (manifest: SquadManifest, decision: CardDecision, authorize: () => Promise<boolean>) => Promise<PanelActionResult>;
  approveGate: (manifest: SquadManifest, gate: ReviewGate) => Promise<PanelActionResult>;
  denyGate: (manifest: SquadManifest, gate: ReviewGate) => Promise<PanelActionResult>;
  approveWorkflow: (
    manifest: SquadManifest,
    args: Record<string, unknown>,
    authorizeAssignment?: () => Promise<NoticeTarget | undefined>,
  ) => Promise<PanelActionResult>;
  startWorkflow: (
    manifest: SquadManifest,
    workflowId: string,
    authorizeAssignment: () => Promise<NoticeTarget | undefined>,
  ) => Promise<PanelActionResult>;
  allowBlocked: (manifest: SquadManifest, args: BlockedAllow) => Promise<PanelActionResult>;
};

export type PluginControlUiDeps<THostIdentity = unknown> = {
  registerControlUiPanel: (api: OpenClawPluginApi, deps: {
    run: ClawCommandRunner;
    callGateway: GatewayRpcCaller;
    host: HostPort;
    proposalOutcome: SquadNotifications["outcome"];
    onBoardRead: SquadNotifications["onBoardRead"];
    resolveWorkflowPrompt: SquadNotifications["resolveWorkflowPrompt"];
    workboardSessionBoard: WorkboardSessionBoardLookup;
    checkBoard: SquadNotifications["checkBoard"];
    registry: SquadRegistry;
    memoryDir?: string;
    closeMemoryStore: (manifest: SquadManifest) => void;
    ledger: Ledger;
    ledgerPath?: string;
    hostIdentity: (memberId: string) => THostIdentity | undefined;
    hostConfig: unknown;
    readHostConfig: () => OpenClawPluginApi["config"];
    runActivity: () => RunActivity[];
    probeImage: ReturnType<typeof dockerImageProbe>;
    probeOpenShell: ReturnType<typeof openshellProbe>;
    readGuard: ReturnType<typeof createRecordingGuard>;
    queueGuardRetry: (denial: import("./ledger/ledger-types.js").LedgerGuardDenial) => boolean;
    enforcement: { failures(): EnforcementFailure[]; invalidateAgents?: (agentIds: readonly string[]) => void };
    workflowProposals: WorkflowProposalStore;
    applyWorkflow: WorkflowApplier;
    squadWriteMutex: KeyedMutex;
    workshopMode: WorkshopMode;
    squadProposals: SquadProposalStore;
    squadUp: SquadUpOps;
  }) => PanelHandle;
  expireGuard: (reader: ReturnType<typeof createRecordingGuard>, squadId: string) => void;
  readRunReport: RunReportReader;
  createHostIdentityResolver: (readHostConfig: () => OpenClawPluginApi["config"]) => (memberId: string) => THostIdentity | undefined;
};
type RetryHandle = ReturnType<typeof registerOpenShellRetry>;
type ToolCompletionObserver = (ctx: { agentId?: string; sessionKey?: string }) => void | Promise<void>;

type LateRef<T> = { get: () => T; set: (value: T) => T };
type SignalBridge<TArgs extends unknown[], TReturn = void> = {
  emit: (...args: TArgs) => TReturn | undefined;
  connect: (handler: (...args: TArgs) => TReturn) => void;
};
type RuntimeBridges = {
  panel: LateRef<PanelHandle>;
  retry: LateRef<RetryHandle>;
  toolCompletion: SignalBridge<[ctx: { agentId?: string; sessionKey?: string }], void | Promise<void>>;
  auditTrigger: SignalBridge<[squadId: string], void>;
};

function createLateRef<T>(name: string): LateRef<T> {
  let current: T | undefined;
  return {
    get: () => {
      if (current === undefined) throw new Error(`clawsquads: ${name} accessed before initialization`);
      return current;
    },
    set: (value: T) => {
      current = value;
      return value;
    },
  };
}

function createSignalBridge<TArgs extends unknown[], TReturn = void>(): SignalBridge<TArgs, TReturn> {
  let handler: ((...args: TArgs) => TReturn) | undefined;
  return { emit: (...args) => handler?.(...args), connect: (next) => { handler = next; } };
}

function createCoreRuntime<THostIdentity>(api: OpenClawPluginApi, controlUi: PluginControlUiDeps<THostIdentity>) {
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
  // Shared with the memory corpus supplement below, so the two never open a second SQLite handle
  // for the same squad's memory tree.
  const memoryStoreFor = createSquadMemoryStoreResolver({ memoryDir: pluginConfig.memoryDir, readHostConfig });
  const closeMemoryStore = (manifest: SquadManifest) => { memoryStoreFor.closeFor?.(manifest); };
  registerClawsquadsCli(api, pluginConfig, {
    registry, ledger, workflowProposals, runClawCommand: run, readHostConfig, runReport: controlUi.readRunReport, closeMemoryStore,
  });
  const squadWriteMutex = createKeyedMutex();
  const rawApplyWorkflow = createWorkflowApplier({
    registry, run, readHostConfig,
    workboardFor: (manifest) => boardPortFor(manifest, { run, callGateway, hostConfig: readHostConfig(), readOnly: true }),
  });
  const applyWorkflow: typeof rawApplyWorkflow = (squadId, workflow, options) =>
    squadWriteMutex.runExclusive(squadId, () => rawApplyWorkflow(squadId, workflow, options));
  const workshopMode = resolveWorkshopMode(pluginConfig);
  const listManifests = () => registry.list().flatMap((entry) => (entry.manifest ? [entry.manifest] : []));
  const guardSquad = (agentId: string) => {
    const claim = findNativeAgentClaim(listManifests(), agentId);
    return claim && claim !== "ambiguous" ? claim.manifest : undefined;
  };

  return {
    pluginConfig, readHostConfig, run, callGateway, workboardSessionBoard, host, registry, router, ledger,
    workflowProposals, memoryStoreFor, closeMemoryStore, squadWriteMutex, rawApplyWorkflow, applyWorkflow,
    workshopMode, listManifests, guardSquad,
  };
}

type CoreRuntime = ReturnType<typeof createCoreRuntime>;

function registerMemoryAndLaneHooks(api: OpenClawPluginApi, core: CoreRuntime, bridges: RuntimeBridges) {
  const { registry, router, ledger, workflowProposals, applyWorkflow, workshopMode, memoryStoreFor, listManifests, readHostConfig, run, callGateway, workboardSessionBoard } = core;

  const notifications = registerSquadNotifications(api, {
    registry, ledger, run, callGateway, readHostConfig,
    approveGate: (manifest, gate) => bridges.panel.get().approveGate(manifest, gate),
    denyGate: (manifest, gate) => bridges.panel.get().denyGate(manifest, gate),
    expireLive: (manifest) => bridges.panel.get().expireLive(manifest),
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
      workflowProposals.remove(manifest.id, workflowId, { only: (item) => proposalDigest(item) === digest }),
  });
  registerSquadWorkflowTool(api, { router, registry, store: workflowProposals, apply: applyWorkflow, mode: workshopMode, notifications, readHostConfig });
  registerSquadWorkflowRunTool(api, {
    router,
    workboardSessionBoard,
    captureSession: notifications.captureSession,
    startWorkflow: (manifest, workflowId, authorizeAssignment) => bridges.panel.get().startWorkflow(manifest, workflowId, authorizeAssignment),
    approveWorkflow: (manifest, input) => bridges.panel.get().approveWorkflow(manifest, input),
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
  });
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
      const coordWs = agentEntry(hostConfig, manifest.coordinator.id)?.workspace;
      return hostRuntimeSkillLookup(hostConfig, {
        manifest,
        manifestDir,
        ownerWs: typeof ownerWs === "string" ? ownerWs : undefined,
        callerWs: typeof callerWs === "string" ? callerWs : undefined,
        coordWs: typeof coordWs === "string" ? coordWs : undefined,
      });
    },
  });

  return { notifications, squadProposals, laneRegistry };
}

type MemoryAndLaneState = ReturnType<typeof registerMemoryAndLaneHooks>;

function registerGuardAndLedgerHooks<THostIdentity>(
  api: OpenClawPluginApi,
  core: CoreRuntime,
  state: MemoryAndLaneState,
  bridges: RuntimeBridges,
  controlUi: PluginControlUiDeps<THostIdentity>,
) {
  const { registry, router, ledger, listManifests, guardSquad, readHostConfig, run, callGateway, workboardSessionBoard } = core;
  const { notifications, squadProposals, laneRegistry } = state;

  const enforcement = registerOpenShellPolicyEnforcement(api, {
    resolveRuntime: resolveOpenShellRuntime,
    listManifests,
    readHostConfig,
    logger: api.logger,
    observeToolCompletion: (ctx) => bridges.toolCompletion.emit(ctx),
    recordDenials: (agentId, events, attempt) => {
      const recorded = ledger.recordGuardDenials(events);
      const observed = attempt && bridges.retry.get().observe(events, attempt);
      if (!recorded && !observed) return;
      const squad = guardSquad(agentId)?.id;
      if (squad) controlUi.expireGuard(recordingGuard, squad);
    },
  });
  const recordingGuard = createRecordingGuard({
    read: (memberIds) => readGuard({ run, exec: defaultExec, plugin: () => openshellPlugin(readHostConfig()), memberIds }),
    ledger,
    retryStatus: (denial) => bridges.retry.get().status(denial),
  });
  // One provisioning path for the tab's Approve and the system agent's squad_apply.
  const acceptsBindAllowlist = createBindAllowlistProbe(run, callGateway, readHostConfig);
  const squadUp = createSquadUpOps({
    registry, readHostConfig, runClawCommand: run, mutateConfig: mutateConfigFile,
    canWriteBindAllowlist: async (patch) => patchHasPendingBindAllowlist(patch) && (await acceptsBindAllowlist()),
    ledger, logger: { info: (message) => api.logger?.info?.(message) },
  });
  // The system agent asks the operator to approve a plan another agent filed; its turn outlasts the prompt.
  const squadApply = registerSquadApplyTool(api, {
    notifications,
    proposals: { proposals: squadProposals, registry, run, squadUp, hostConfig: readHostConfig },
    readHostConfig, callGateway,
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
  registerSquadProposalCapture(api, proposalCapture);
  // Token usage reaches the ledger through the host's `llm_output`/`agent_end` hooks.
  const ledgerHooks = registerLedgerHooks(api, {
    store: ledger,
    registerToolCompletion: (observer: ToolCompletionObserver) => { bridges.toolCompletion.connect(observer); },
    workboardSessionBoard,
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
    call: callGateway, run, ledger, workboardSessionBoard,
    squadForMember: (id) => registry.byMember(id)?.manifest ?? undefined,
    squadForId: (id) => registry.get(id)?.manifest ?? undefined,
    squadIds: () => router.squadIds(),
    readHostConfig,
  });
  // A finished member run triggers one board pass so dependent cards start without a click.
  registerBoardAdvanceHook(api, {
    checkBoard: notifications.checkBoard, listManifests, readHostConfig, run, callGateway, ledger,
    // A card that now waits for review, in a project that isolates work, gets its branch reviewed.
    afterPass: async (squadId) => {
      bridges.auditTrigger.emit(squadId);
      const manifest = registry.list().find((entry) => entry.manifest?.id === squadId)?.manifest;
      if (!manifest) return;
      const result = await reviewWaitingBranches({
        run, git: cliGitPort(), ledger, callGateway, readHostConfig,
        squadForMember: (id) => registry.byMember(id)?.manifest,
      }, manifest);
      for (const error of result.errors) api.logger.warn(`clawsquads: branch review for ${squadId}: ${error.slice(0, 300)}`);
    },
  });

  return { enforcement, recordingGuard, squadUp, ledgerHooks };
}

type GuardAndLedgerState = ReturnType<typeof registerGuardAndLedgerHooks>;

function registerPanelAndServices<THostIdentity>(
  api: OpenClawPluginApi,
  core: CoreRuntime,
  memoryState: MemoryAndLaneState,
  guardState: GuardAndLedgerState,
  bridges: RuntimeBridges,
  controlUi: PluginControlUiDeps<THostIdentity>,
) {
  const { pluginConfig, readHostConfig, run, callGateway, workboardSessionBoard, host, registry, router, ledger, workflowProposals, memoryStoreFor, closeMemoryStore, squadWriteMutex, rawApplyWorkflow, workshopMode, listManifests, guardSquad } = core;
  const { notifications, squadProposals } = memoryState;
  const { enforcement, recordingGuard, squadUp, ledgerHooks } = guardState;

  // Adds the "ClawSquads" tab to the control UI, served from a gateway HTTP route.
  const panel = bridges.panel.set(controlUi.registerControlUiPanel(api, {
    run, callGateway, host, registry, ledger, enforcement, workflowProposals, squadWriteMutex, workshopMode, squadProposals, squadUp,
    proposalOutcome: notifications.outcome, onBoardRead: notifications.onBoardRead, resolveWorkflowPrompt: notifications.resolveWorkflowPrompt,
    workboardSessionBoard, checkBoard: notifications.checkBoard, memoryDir: pluginConfig.memoryDir, closeMemoryStore,
    ledgerPath: pluginConfig.ledgerPath, hostIdentity: controlUi.createHostIdentityResolver(readHostConfig), hostConfig: api.config,
    readHostConfig, runActivity: ledgerHooks.inFlight, probeImage: dockerImageProbe(), probeOpenShell: openshellProbe(),
    readGuard: recordingGuard, queueGuardRetry: (denial) => bridges.retry.get().queue(denial), applyWorkflow: rawApplyWorkflow,
  }));
  registerOpenShellVerification(api, registry, enforcement, readHostConfig);
  bridges.retry.set(registerOpenShellRetry(api, {
    squadForMember: guardSquad, ledger, enforcement,
    hasSessionSandbox: (member) => agentSandboxScope(readHostConfig(), member) === "session",
    allow: (manifest, args) => panel.allowBlocked(manifest, args),
    logger: api.logger,
  }));
  // The Lobster seam: a pipeline step assigns work to a member as a Workboard card via openclaw.invoke.
  const sessionLookup = {
    workboardSessionBoard,
    squadForId: (id: string) => registry.get(id)?.manifest ?? null,
    isAuthorizedConsumer: (agentId: string, consumerSquadId: string) => isAuthorizedConsumer(registry, agentId, consumerSquadId),
    squadIds: () => router.squadIds(),
  };
  registerSquadWorkboardTools(api, {
    ...sessionLookup, run, readHostConfig, ledger, callGateway,
    onAssignment: notifications.onAssignment, canDecideCard: notifications.canDecideCard, decideCard: panel.decideCard,
    squadForMember: (member) => registry.byMember(member)?.manifest ?? null,
  });
  // A workflow step that needs approval is not assigned until the approval is recorded.
  registerWorkflowAssignGate(api, {
    ...sessionLookup, callGateway, readHostConfig, run, ledger,
    hasPendingApproval: notifications.hasPendingApproval,
    squadForMember: (member) => registry.byMember(member)?.manifest ?? undefined,
  });
  // Opt-in scheduled impartial workflow audits (disabled by default: `audit.schedule: "manual"`).
  const auditScheduler = registerWorkflowAuditService(api, {
    callGateway, readHostConfig, registry, listManifests, ledger, run,
    manifestPathFor: (squadId) => registry.get(squadId)?.path,
  });
  bridges.auditTrigger.connect((squadId) => { auditScheduler.trigger(squadId); });
  api.on("gateway_stop", () => {
    ledger.close();
    memoryStoreFor.closeAll?.();
  });
  // Skill Workshop feedback: stamps a skill revision change onto the squad ledger and records it
  // against the member whose workspace holds the skill.
  registerSkillWorkshopHooks(api, {
    listManifests,
    store: ledger,
    now: Date.now,
    onChanged: panel.invalidateSkillViews,
    agentForWorkspace: (workspaceDir) => {
      const wanted = path.resolve(workspaceDir);
      const cfg = readHostConfig();
      return listAgentIds(cfg).find((id) => path.resolve(resolveAgentWorkspaceDir(cfg, id)) === wanted);
    },
  });
}

export function registerClawsquadsPlugin<THostIdentity>(
  api: OpenClawPluginApi,
  controlUi: PluginControlUiDeps<THostIdentity>,
): void {
  const bridges: RuntimeBridges = {
    panel: createLateRef<PanelHandle>("panel"),
    retry: createLateRef<RetryHandle>("retry"),
    toolCompletion: createSignalBridge<[ctx: { agentId?: string; sessionKey?: string }], void | Promise<void>>(),
    auditTrigger: createSignalBridge<[squadId: string], void>(),
  };
  const core = createCoreRuntime(api, controlUi);
  const memoryState = registerMemoryAndLaneHooks(api, core, bridges);
  const guardState = registerGuardAndLedgerHooks(api, core, memoryState, bridges, controlUi);
  registerPanelAndServices(api, core, memoryState, guardState, bridges, controlUi);
}
