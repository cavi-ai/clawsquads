// Pluggable board adapter contract so squads can use OpenClaw Workboard or ClawSquads' own
// durable internal board without tight coupling to either implementation.
import type { WorkboardPort } from "../host/host-port.js";
import type { AgentRunPort, LedgerStatus } from "../ledger/ledger-types.js";
import type { SquadManifest } from "../manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "../runners/gateway-rpc.js";

export const DEFAULT_BOARD_ADAPTER_ID = "openclaw";

export type BoardAdapterCapabilities = {
  cards: boolean;
  dispatch: boolean;
  approvalHolds: boolean;
  openshellCompatible: boolean;
  localOnly: boolean;
  attachments?: boolean;
};

export type BoardAdapterDescriptor = {
  id: string;
  label: string;
  description: string;
  isDefault?: boolean;
  capabilities: BoardAdapterCapabilities;
};

export type BoardAdapterContext = {
  run: ClawCommandRunner;
  manifest?: SquadManifest;
  callGateway?: GatewayRpcCaller;
  hostConfig?: unknown;
  readHostConfig?: () => unknown;
  squadForMember?: (agentId: string) => SquadManifest | null | undefined;
  /** Optional guard evaluated before an internal board transitions a queued card to running. */
  canStartCard?: (card: Record<string, unknown>) => Promise<{ ok: true } | { ok: false; reason: string }>;
  /** When true, read-only callers avoid side-effecting recovery dispatch passes. */
  readOnly?: boolean;
  /** Optional ledger handle used by default budget checks when dispatching internal board cards. */
  ledger?: AgentRunPort & LedgerStatus;
  stateDir?: string;
  now?: () => number;
};

export interface BoardAdapter {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly capabilities: BoardAdapterCapabilities;
  createPort(ctx: BoardAdapterContext): WorkboardPort;
}

const ADAPTER_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

export type BoardAdapterRegistry = {
  register(adapter: BoardAdapter): void;
  get(id: string): BoardAdapter | undefined;
  has(id: string): boolean;
  list(): BoardAdapterDescriptor[];
};

export function createBoardAdapterRegistry(
  initial: readonly BoardAdapter[] = [],
  defaultId: string = DEFAULT_BOARD_ADAPTER_ID,
): BoardAdapterRegistry {
  const adapters = new Map<string, BoardAdapter>();

  const register = (adapter: BoardAdapter): void => {
    const id = adapter.id.trim().toLowerCase();
    if (!ADAPTER_ID_RE.test(id)) {
      throw new Error(`Invalid board adapter id: ${JSON.stringify(adapter.id)}`);
    }
    adapters.set(id, adapter);
  };

  for (const adapter of initial) {
    register(adapter);
  }

  return {
    register,
    get(id: string): BoardAdapter | undefined {
      return adapters.get(id.trim().toLowerCase());
    },
    has(id: string): boolean {
      return adapters.has(id.trim().toLowerCase());
    },
    list(): BoardAdapterDescriptor[] {
      return [...adapters.values()].map((adapter) => ({
        id: adapter.id,
        label: adapter.label,
        description: adapter.description,
        isDefault: adapter.id === defaultId,
        capabilities: { ...adapter.capabilities },
      }));
    },
  };
}
