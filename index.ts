import {
  definePluginEntry,
  type OpenClawPluginApi,
  type OpenClawPluginDefinition,
} from "./api.js";
import { CLAWSQUADS_PLUGIN_ID } from "./src/config.js";
import { registerClawsquadsPlugin } from "./src/plugin-runtime.js";
import { registerControlUiPanel } from "./src/control-ui/register.js";
import { expireGuard } from "./src/control-ui/data/live-data.js";
import { readRunReport } from "./src/control-ui/data/views/records-data.js";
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
    registerClawsquadsPlugin(api, {
      registerControlUiPanel,
      expireGuard,
      readRunReport,
      createHostIdentityResolver,
    });
  },
});

export default clawsquadsPlugin;
