import type { ListDir } from "../host/dir-listing.js";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";
import type { setMemberIdentity } from "../runners/identity-set.js";
import type { GitPort } from "../host/git-port.js";
import type { WorkboardPort } from "../host/host-port.js";
import type { ProbeExec } from "../host/run-readiness.js";
import type { SquadManifest } from "../manifest/squad-manifest.js";
import type { BoardAdapterRegistry } from "../workboard/board-adapter.js";
import type { LobsterRuntime } from "../workflow/lobster/lobster-runner.js";
import type { WorkflowEngineRegistry } from "../workflow/engine-adapter.js";
import type { WorkflowProposalStore } from "../workflow/workflow-proposals.js";
import type { WorkshopDeps } from "../workshop/workshop.js";
import type { SquadUpOps } from "../squad/lifecycle/squad-up-exec.js";
import type { SquadProposalStore } from "../squad/proposals/squad-proposals.js";
import type { SquadRegistry } from "../squad/squad-registry.js";
import type { CreateSquadResult } from "../squad/lifecycle/create-squad.js";
import type { Ledger } from "../ledger/store.js";
import type { NoticeTarget } from "../ledger/ports/notification-state.js";
import type { writeManifestAtomic } from "../manifest/manifest-write.js";
import type { createSquadCard, startSquadCardViaGateway, upsertBoard } from "../workboard/workboard-runner.js";

/** The cached live card fields a workshop-teach turn needs — a subset of live-data.ts's
 * `BoardCard`. */
export type LiveCardBrief = { id: string; title: string; status: string; /** The project folder the card runs in (a `dir` workspace), when it has one. */ workspacePath?: string };

export type PanelActionDeps = {
  run: ClawCommandRunner;
  approvalVia?: "prompt";
  resolveWorkflowPrompt?: (id: string, approved: boolean, target: NoticeTarget | undefined) => Promise<PanelActionResult>;
  /** Supplied only by a session-bound gateway request. */
  authorizeAssignment?: () => Promise<NoticeTarget | undefined>;
  queueGuardRetry?: (denial: import("../ledger/ledger-types.js").LedgerGuardDenial) => boolean;
  /** Set by the clip storage owner, never accepted from action arguments. */
  clipIngest?: { idempotencyKey: string; reconcile: boolean };
  callGateway?: import("../runners/gateway-rpc.js").GatewayRpcCaller;
  /** Shared per-agent skills reader (e.g. `createAgentSkillsCache`); defaults to `listAgentSkills`. */
  readAgentSkills?: (agentId: string) => Promise<import("../host/catalog/host-catalog.js").CatalogSkills>;
  readModelCatalog?: (agentId?: string) => Promise<readonly Omit<import("../host/catalog/model-catalog.js").HostModelFull, "tags">[]>;
  getManifest: () => SquadManifest | null;
  /** The manifest's on-disk path — `set-identity` writes it. */
  manifestPath: string;
  /** Defaults to the shared core in `../identity-set.js`. */
  identitySet: typeof setMemberIdentity;
  /** Defaults to `../workboard/workboard-runner.js`'s `upsertBoard`. */
  upsertBoard: typeof upsertBoard;
  /** Defaults to `../workboard/workboard-runner.js`'s `createSquadCard`. */
  createCard: typeof createSquadCard;
  /** Creates a workflow step's linked card via the gateway (`parents`, `idempotencyKey`); defaults
   * to `../workboard/workboard-runner.js`'s `createSquadCard`. */
  createLinkedCard: typeof createSquadCard;
  /** Starts one card through the gateway; defaults to `../workboard/workboard-runner.js`'s `startSquadCardViaGateway`. */
  startCard?: typeof startSquadCardViaGateway;
  /** Operator override for the memory tree's base directory; `reconcile` forwards it to
   * `resolveSquadMemoryDir`, exactly like `ControlUiPanelDeps.memoryDir` everywhere else. */
  memoryDir?: string;
  /** Creates a directory recursively for `reconcile`'s memory-scope provisioning; resolves to the
   * first directory actually created, or `undefined` when it already existed — the same contract as
   * `fs.mkdir(dir, { recursive: true })`, which is what register.ts wires by default. */
  mkdir: (dir: string) => Promise<string | undefined>;
  /** Writes a file that must not exist yet (`flag: "wx"`): a project card's Teach output never
   * overwrites a SKILL.md. Rejects with `code: "EEXIST"` when the file is there. */
  writeNewFile: (path: string, content: string) => Promise<void>;
  /** The squad board's cached live card list — the same guard `?card=` uses — so `workshop-teach`
   * refuses a card id that is not (yet) on this squad's board. */
  getLiveCards: () => Promise<LiveCardBrief[]>;
  /** Epoch milliseconds; defaults to `Date.now`. `workshop-teach` reads only changes made after it started. */
  now?: () => number;
  /** Lists one folder for `browse-dir`; defaults to the real filesystem listing (dir-listing.ts). */
  listDir?: ListDir;
  /** The pending workflow proposals agents submitted; `workflow-reject` removes one. */
  workflowProposals?: WorkflowProposalStore;
  /** The Workshop's list and its two writes; `workshop-item-apply` and `workshop-item-discard` are unavailable without it. */
  workshop?: WorkshopDeps;
  /** The plan and the run behind `squad-up`: the same `execUp` the CLI's `up` runs. */
  squadUp?: SquadUpOps;
  /** The host config mutation `library-setup` and `remove-squad` write through; `library-setup` is unavailable without it. */
  mutateConfig?: (params: { writeOptions?: { allowConfigSizeDrop?: boolean }; mutate: (draft: Record<string, unknown>) => void }) => Promise<unknown>;
  /** One line when the gateway has work in flight (a config write would stall it), else undefined. */
  liveSwapRefusal?: () => Promise<string | undefined>;
  /** What `squad-proposal-approve`, `-update`, and `-reject` need; they name no squad of their own. */
  squadProposals?: SquadProposalActionDeps;
  /** Squad registry for `remove-squad` path containment and invalidation. */
  registry?: SquadRegistry;
  /** Closes and evicts any cached memory store handle for a squad being disbanded. */
  closeMemoryStore?: (manifest: SquadManifest) => void;
  /** Optional host config reader for OpenShell policy lint/apply actions. */
  readHostConfig?: () => unknown;
  /** Optional exec runner for `openshell policy lint`/`set`/`update` actions. */
  exec?: ProbeExec;
  /** Writes the manifest; `openshell-allow` with scope `always` is unavailable without it. */
  writeManifest?: typeof writeManifestAtomic;
  /** The stored denials `openshell-allow` decides on and the workflow approval record; without it
   * nothing is allowed or approved. */
  ledger?: Ledger;
  /** The git commands behind a card's own worktree and its merge; defaults to the host's git. */
  git?: GitPort;
  /** Optional embedded Lobster runtime override (used by tests and custom embeddings). */
  lobsterRuntime?: LobsterRuntime;
  /** Optional pluggable workflow engine registry override (defaults to Workboard, Lobster, LangGraph). */
  workflowEngines?: WorkflowEngineRegistry;
  /** Optional injected Workboard/board port for this action. */
  workboard?: WorkboardPort;
  /** Optional pluggable board adapter registry override. */
  boardAdapters?: BoardAdapterRegistry;
  /** Optional state directory override for the squad-internal board store. */
  boardStateDir?: string;
  /** Optional fetch override for remote workflow engine adapters (e.g. LangGraph Server). */
  engineFetch?: typeof globalThis.fetch;
};

export type SquadProposalActionDeps = {
  proposals: SquadProposalStore;
  proposalOutcome?: (id: string, text: string, local: boolean) => Promise<void>;
  registry: SquadRegistry;
  run: ClawCommandRunner;
  squadUp: SquadUpOps;
  liveSwapRefusal?: () => Promise<string | undefined>;
  hostConfig?: () => unknown;
  /** Writes the approved squad's manifest; defaults to create-squad's own writer. */
  createSquad?: (manifestObject: unknown) => Promise<CreateSquadResult>;
};

export type PanelActionResult = { ok: true; [key: string]: unknown } | { ok: false; errors: string[]; sessionKey?: string; missing?: true; reviewRequired?: true; discardConfirmationRequired?: true };
