// The host as the plugin reads it. Each read is answered in process when a gateway call or the
// runtime config is supplied, and by one CLI command otherwise.
import { hostLibraryConfigFromConfig, readHostLibraryConfig } from "../library/library-run.js";
import type { HostLibraryConfig } from "../library/knowledge-setup.js";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "../runners/gateway-rpc.js";
import { configGet, listAgentSkillFiles, listAgentSkills, type AgentSkillFile, type CatalogSkills } from "./catalog/host-catalog.js";
import { workboardPort, type WorkboardPort } from "./host-port.js";
import { listHostAgents, listHostAgentsFromConfig, type HostAgent } from "./host-roster.js";

export type HostPort = {
  workboard: WorkboardPort;
  /** Every agent the host knows. */
  listAgents(): Promise<HostAgent[]>;
  /** The per-agent entries of the host config, keyed by agent id. */
  agentEntries(): Promise<Record<string, unknown>>;
  /** One agent's skills as the host reports them. */
  agentSkills(agentId: string): Promise<CatalogSkills>;
  /** One agent's skills with the file each is read from, where the host names it. */
  agentSkillFiles(agentId: string): Promise<AgentSkillFile[]>;
  /** The Library settings the host holds. */
  libraryConfig(): Promise<HostLibraryConfig>;
};

function plainObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** Chooses the adapter once: gateway calls and the runtime config when supplied, the CLI otherwise. */
export function hostPort(
  run: ClawCommandRunner,
  options: { callGateway?: GatewayRpcCaller; readHostConfig?: () => unknown } = {},
): HostPort {
  const { callGateway, readHostConfig } = options;
  return {
    workboard: workboardPort(run, callGateway),
    listAgents: async () => listHostAgentsFromConfig(readHostConfig?.()) ?? (await listHostAgents(run)),
    agentEntries: async () => {
      const runtime = plainObject(plainObject(plainObject(readHostConfig?.())?.agents)?.entries);
      if (runtime) return runtime;
      if (callGateway) {
        try {
          const answer = plainObject(await callGateway<unknown>("config.get", {}, { fallbackToCli: false }));
          const entries = plainObject(plainObject(plainObject(answer?.config)?.agents)?.entries);
          if (entries) return entries;
        } catch {
          // The CLI answers when the gateway call is unavailable on this host.
        }
      }
      return plainObject(await configGet<unknown>(run, "agents.entries")) ?? {};
    },
    agentSkills: (agentId) => listAgentSkills(run, agentId, callGateway),
    agentSkillFiles: (agentId) => listAgentSkillFiles(run, agentId, callGateway),
    libraryConfig: async () => hostLibraryConfigFromConfig(readHostConfig?.()) ?? (await readHostLibraryConfig(run)),
  };
}
