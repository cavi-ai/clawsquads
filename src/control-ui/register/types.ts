import type { IncomingMessage, ServerResponse } from "node:http";
import type { mutateConfigFile } from "openclaw/plugin-sdk/config-mutation";
import type { Archetype } from "../data/archetypes.js";
import type { Catalog } from "../data/catalog.js";
import type { CampStore } from "../data/stores/camp-store.js";
import type { ListDir } from "../../host/dir-listing.js";
import type { JobStore } from "../data/stores/job-store.js";
import type { createLastSquadStore } from "../data/stores/last-squad.js";
import type { LiveData } from "../data/live-data.js";
import type { NonceStore } from "../data/stores/nonce-store.js";
import type { EnforcementFailure } from "../../host/openshell/openshell-enforce.js";
import type { GuardData } from "../../host/openshell/openshell-guard.js";
import type { HostPort } from "../../host/host.js";
import type { BindAllowlistProbe } from "../../host/host-config-schema.js";
import type { ImageProbe, OpenShellProbe } from "../../host/run-readiness.js";
import type { RunActivity } from "../../ledger/hooks.js";
import type { Ledger } from "../../ledger/store.js";
import type { SquadManifest } from "../../manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../../runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "../../runners/gateway-rpc.js";
import type { setMemberIdentity } from "../../runners/identity-set.js";
import type { SquadProposalStore } from "../../squad/proposals/squad-proposals.js";
import type { SquadEntry, SquadRegistry } from "../../squad/squad-registry.js";
import type { SquadUpOps } from "../../squad/lifecycle/squad-up-exec.js";
import type { WorkshopMode } from "../../config.js";
import type { WorkflowApplier } from "../../workflow/workflow-apply.js";
import type { PendingWorkflowView, WorkflowProposalStore } from "../../workflow/workflow-proposals.js";
import type { WorkshopDeps } from "../../workshop/workshop.js";
import type { createSquadCard, upsertBoard as upsertWorkboardBoard } from "../../workboard/workboard-runner.js";
import type { AvatarResolution, HostMemberIdentity } from "../identity/identity-avatar.js";
import type { InferenceDeps } from "../inference/inference.js";
import type { LibraryPage, LibrarySnapshot } from "../library/library-data.js";
import type { listDashboardsForManifest } from "../panel/dashboards.js";
import type { buildDashboardSnapshot, PanelSnapshot, squadListItems } from "../panel/panel-data.js";
import type { SnapshotFor } from "./panel-request.js";
import type { writeManifestAtomic, writeSkinAtomic } from "../../manifest/manifest-write.js";
import type { NativeVoiceSetup } from "../../host/native-voice-setup.js";
import type { loadVoiceData } from "../voice/voice-data.js";
import type { KeyedMutex, SingleFlight } from "../../util/concurrency.js";
import type { Failure } from "../../values.js";

export type ControlUiPanelDeps = {
  callGateway?: GatewayRpcCaller;
  /** The host port; built from run, callGateway and readHostConfig when absent. */
  host?: HostPort;
  checkBoard?: (squadId: string) => void;
  workboardSessionBoard?: import("../../host/host-port.js").WorkboardSessionBoardLookup;
  onBoardRead?: import("../../notifications.js").SquadNotifications["onBoardRead"];
  resolveWorkflowPrompt?: import("../../notifications.js").SquadNotifications["resolveWorkflowPrompt"];
  proposalOutcome?: (id: string, text: string, local: boolean) => Promise<void>;
  nativeVoiceSetup?: NativeVoiceSetup;
  nativeVoiceStatePath?: string;
  runtimeProfile?: string;
  /** Every squad this install serves; the request names one with `squad`. */
  registry: SquadRegistry;
  /** Operator override for the memory tree; passed straight through to the snapshot. */
  memoryDir?: string;
  /** Closes and evicts any cached memory store handle for a squad being disbanded. */
  closeMemoryStore?: (manifest: SquadManifest) => void;
  /** Command runner behind the live-data CLI calls; defaults to the real OpenClaw CLI. */
  run?: ClawCommandRunner;
  /** Builds (and caches) the live-data payload for a manifest; defaults to a 15s TTL cache. */
  getLive?: ((manifest: SquadManifest) => Promise<LiveData>) & { expire?: (manifest: SquadManifest) => void };
  /** Builds (and caches) the ADD wizard's catalog, for the viewed squad or `null` when none is
   * configured; defaults to a 60s TTL cache keyed by squad id. */
  getCatalog?: (manifest: SquadManifest | null) => Promise<Catalog>;
  /** The squad ledger behind card sampling; defaults to the real SQLite ledger at `ledgerPath`. */
  ledger?: Ledger;
  /** Operator override for the ledger path; only used to build the default `ledger` store. */
  ledgerPath?: string;
  /** Where the switcher's last pick is kept; defaults to `panel-last-squad.json` beside the ledger. */
  lastSquadPath?: string;
  /** Where each squad's last-seen time and trophies are kept; defaults to `panel-camp.json` beside the ledger. */
  campPath?: string;
  /** Where agent-submitted workflow proposals wait for approval; defaults to `workflow-proposals/` beside the ledger. */
  workflowProposalsDir?: string;
  /** The pending-proposal store itself; injected by a test, otherwise built over `workflowProposalsDir`. */
  workflowProposals?: WorkflowProposalStore;
  /** Saves a workflow into a squad's manifest; injected by the plugin entry so the tool and the tab share one writer, otherwise built over `registry`. */
  applyWorkflow?: WorkflowApplier;
  /** Per-squad write mutex shared with plugin-entry manifest writers; defaults to a panel-local mutex. */
  squadWriteMutex?: KeyedMutex;
  /** Where discarded Workshop suggestions are kept; defaults to `workshop/` beside the ledger. */
  workshopDir?: string;
  /** The plugin config's `workshop.mode`, which the Workshop view names; defaults to `propose`. */
  workshopMode?: WorkshopMode;
  /** Squads agents proposed through `squad_propose`; injected by the plugin entry so the tool and the tab share one store, otherwise built under the squads home. */
  squadProposals?: SquadProposalStore;
  /** Start the live-data and catalog builds for the squad the page opens on when the host runs this
   * plugin's `gateway_start` hook (fire-and-forget): at gateway boot, and again for the new plugin
   * generation after a live plugin replacement. Registration itself builds nothing. Default on;
   * `false` registers no hook. */
  prewarm?: boolean;
  archetypes?: () => Promise<Archetype[]>;
  /** Per-manifest single-use write capability; defaults to an in-process store. */
  nonces?: NonceStore;
  /** Jobs for the long actions; injectable so a test can drive the clock. */
  jobs?: JobStore;
  /** The plan and run behind `squad-up`; defaults to the CLI's own `execUp` over the host runner. */
  squadUp?: SquadUpOps;
  /** The host config mutation `squad-up` writes through; injected so a test never touches the real config. */
  mutateConfig?: typeof mutateConfigFile;
  /** Whether the host config schema accepts the docker bind allowlist; defaults to asking the host. */
  hostAcceptsBindAllowlist?: BindAllowlistProbe;
  /** Per-manifest cross-site read capability for `?live=1`; defaults to an in-process store with a longer TTL. */
  readTokens?: NonceStore;
  /** Writes the edited manifest to disk; defaults to the real atomic writer. */
  writeManifest?: typeof writeManifestAtomic;
  /** Writes a validated custom-skin draft to `resolveSkinsUserDir`; defaults to the real atomic writer. */
  writeSkin?: typeof writeSkinAtomic;
  /** Lists one folder for the Browse buttons' `browse-dir` action; defaults to the real filesystem listing. */
  listDir?: ListDir;
  /** Creates a directory recursively for `reconcile`'s memory-scope provisioning; defaults to the
   * real `fs.mkdir(dir, { recursive: true })`. */
  mkdir?: (dir: string) => Promise<string | undefined>;
  /** Host config identity for a member, `agents.entries.<id>.identity`; defaults to none configured. */
  hostIdentity?: (memberId: string) => HostMemberIdentity | undefined;
  /** Resolves `?avatar=<memberId>` to bytes, a URL, or none; defaults to the real file resolver. */
  resolveAvatar?: (params: { manifest: SquadManifest; manifestPath: string; memberId: string }) => Promise<AvatarResolution>;
  /** Writes a member's identity to the manifest and, when provisioned, to the host; defaults to the shared core. */
  identitySet?: typeof setMemberIdentity;
  /** Creates the Workboard card for `assign`; defaults to the real gateway-backed creator. */
  createCard?: typeof createSquadCard;
  /** Creates a workflow step's linked card for `workflow-start`; defaults to the real gateway-backed creator. */
  createLinkedCard?: typeof createSquadCard;
  /** Upserts the Workboard board's name for `assign` and `upsert-board`; defaults to the real CLI-backed upsert. */
  upsertBoard?: typeof upsertWorkboardBoard;
  /** Host config object (`api.config`), passed to `resolveWikiVault` to locate the memory-wiki
   * extension's compiled vault; defaults to `undefined`, which reads as "memory-wiki is not enabled". */
  hostConfig?: unknown;
  readHostConfig?: () => unknown;
  /** The member runs that have not ended; with it, each live read carries `activity` for its running cards. */
  runActivity?: () => RunActivity[];
  /** Asks whether a sandbox image exists on this machine; with it, live data carries `runs`. */
  probeImage?: ImageProbe;
  /** Asks whether the OpenShell gateway answers; with it, `runs` carries the OpenShell state. */
  probeOpenShell?: OpenShellProbe;
  /** Reads the actions OpenShell blocked for a squad's members; with it, live data carries `guard`. */
  readGuard?: (memberIds: string[]) => Promise<GuardData>;
  queueGuardRetry?: (denial: import("../../ledger/ledger-types.js").LedgerGuardDenial) => boolean;
  /** The OpenShell sessions that are not on their member's policy; with it, the doctor reports them. */
  enforcement?: { failures(): EnforcementFailure[]; invalidateAgents?: (agentIds: readonly string[]) => void };
  /** Builds (and caches) the LIBRARY snapshot for a manifest; defaults to a 60s TTL cache composing
   * wiki-vault.ts (via `hostConfig`) with library-data.ts. */
  getLibrary?: (manifest: SquadManifest) => Promise<LibrarySnapshot>;
  /** Resolves `&page=<vault-relative path>` to one wiki page's body; defaults to the same
   * `hostConfig`-driven wiki-vault.ts composition `getLibrary` uses. */
  readPage?: (
    manifest: SquadManifest,
    pagePath: unknown,
  ) => Promise<{ ok: true; body: string; page: LibraryPage } | Failure>;
};

export type PanelRouteContext = {
  warn: (message: string) => void;
  deps: ControlUiPanelDeps;
  run: ClawCommandRunner;
  registry: SquadRegistry;
  scope: () => string;
  items: () => ReturnType<typeof squadListItems>;
  squadProposalStore: SquadProposalStore;
  workflowProposals: WorkflowProposalStore;
  workshop: WorkshopDeps;
  workshopMode: WorkshopMode;
  getWorkshop: (manifest: SquadManifest, refresh?: boolean) => Promise<import("../../workshop/workshop.js").WorkshopList>;
  expireWorkshop: (squadId: string) => void;
  readAgentSkills: (agentId: string) => Promise<import("../../host/catalog/host-catalog.js").CatalogSkills>;
  expireAgentSkills: (agentId: string) => void;
  directGateway?: GatewayRpcCaller;
  lastSquad: ReturnType<typeof createLastSquadStore>;
  camp: CampStore;
  nonces: NonceStore;
  readTokens: NonceStore;
  jobs: JobStore;
  squadUp: SquadUpOps;
  ledger: Ledger;
  writeManifest: typeof writeManifestAtomic;
  writeSkin: typeof writeSkinAtomic;
  mkdir: (dir: string) => Promise<string | undefined>;
  resolveAvatar: (params: { manifest: SquadManifest; manifestPath: string; memberId: string }) => Promise<AvatarResolution>;
  identitySet: typeof setMemberIdentity;
  createCard: typeof createSquadCard;
  createLinkedCard: typeof createSquadCard;
  upsertBoardAction: typeof upsertWorkboardBoard;
  getLive: ((manifest: SquadManifest, fresh?: boolean) => Promise<LiveData>) & { expire?: (manifest: SquadManifest) => void };
  expireLive: (manifest: SquadManifest) => void;
  expireBoard: (manifest: SquadManifest) => void;
  getLiveExtras: (manifest: SquadManifest) => Promise<{
    defs: Awaited<ReturnType<typeof listDashboardsForManifest>>["dashboards"];
    dashboardSnapshot: Awaited<ReturnType<typeof buildDashboardSnapshot>>;
    voices: Awaited<ReturnType<typeof loadVoiceData>>;
  }>;
  callGateway: GatewayRpcCaller;
  getCatalog: (manifest: SquadManifest | null) => Promise<Catalog>;
  modelLocality: () => import("../../ledger/report.js").ModelLocality | undefined;
  /** Makes the next catalog read of every squad wait for a fresh build. */
  expireCatalog: () => void;
  getLibrary: (manifest: SquadManifest) => Promise<LibrarySnapshot>;
  expireLibrary: (manifest: SquadManifest) => void;
  resetLibraryCache: () => void;
  readPage: (
    manifest: SquadManifest,
    pagePath: unknown,
  ) => Promise<{ ok: true; body: string; page: LibraryPage } | Failure>;
  inferenceDeps: (squadId?: string) => InferenceDeps;
  doctorFor: (manifest: SquadManifest, options?: { withSync?: boolean; hostContext?: import("../../squad/squad-method.js").DoctorContext }) => Promise<ReturnType<typeof import("../../squad/health/squad-doctor.js").runSquadDoctor>["findings"]>;
  saveDoctor: (squadId: string, refreshModels: boolean) => Promise<PanelRouteContext["doctorFor"]>;
  workflowProposalsFor: (manifest: SquadManifest) => Promise<PendingWorkflowView[]>;
  select: (requested: string | null) => { entry?: SquadEntry; unknown?: string; broken?: SquadEntry };
  reasonFor: (picked: { unknown?: string; broken?: SquadEntry }) => string | undefined;
  readAllowed: (req: IncomingMessage, url: URL) => boolean;
  stamp: (snapshot: PanelSnapshot) => PanelSnapshot;
  nativeVoiceSetup: NativeVoiceSetup | undefined;
  getVoices: (manifest: SquadManifest) => ReturnType<typeof loadVoiceData>;
  hostIdentity: (memberId: string) => HostMemberIdentity | undefined;
  snapshotFor: SnapshotFor;
  /** One while this action's own HTTP request is active, zero otherwise. */
  ownRootRequests: () => number;
  /** Per-squad async mutex shared across manifest edits and manifest-mutating panel actions. */
  squadWriteMutex: KeyedMutex;
  /** Single-flight coalescer for concurrent identical workflow-start / approve / grade calls. */
  workflowRunFlight: SingleFlight;
};

export type RouteHandler = (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;

/** The JSON body of a panel action request. */
export type PanelActionBody = { nonce?: unknown; squad?: unknown; action?: unknown; args?: unknown; async?: unknown };
/** A panel action's HTTP status and reply body. */
export type PanelActionReply = { status: number; body: Record<string, unknown> };
