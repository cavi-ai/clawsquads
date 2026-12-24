// Whether the host's config schema accepts a key this plugin wants to write.
//
// The docker bind allowlist (`agents.entries.<id>.sandbox.docker.allowedBindSources`) is a config field
// on some hosts and an "Unrecognized key" validation failure on others.
// Ask the host schema for the agent Docker settings before writing the key.
import { parseJsonOutput } from "../cli/cli-output.js";
import type { ClawCommandRunner } from "../runners/claws-add-runner.js";
import type { GatewayRpcCaller } from "../runners/gateway-rpc.js";

export const BIND_ALLOWLIST_KEY = "allowedBindSources";

type SchemaNode = { properties?: Record<string, unknown>; additionalProperties?: unknown };

function asNode(value: unknown): SchemaNode | undefined {
  return value && typeof value === "object" ? (value as SchemaNode) : undefined;
}

function property(parent: SchemaNode | undefined, name: string): SchemaNode | undefined {
  return asNode(parent?.properties?.[name]);
}

/** The schema node for one agent entry's `sandbox.docker`, or undefined when the schema has no such shape. */
export function agentDockerSchema(schema: unknown): SchemaNode | undefined {
  const entries = property(property(asNode(schema), "agents"), "entries");
  const entry = asNode(entries?.additionalProperties);
  return property(property(entry, "sandbox"), "docker");
}

/**
 * True when the host schema accepts `agents.entries.<id>.sandbox.docker.<key>`: the key is listed, or
 * the docker object is open. An unrecognisable schema answers false — an unknown host gets the
 * conservative write, never a rejected one.
 */
export function schemaAcceptsAgentDockerKey(schema: unknown, key: string): boolean {
  const docker = agentDockerSchema(schema);
  if (!docker) {
    return false;
  }
  if (docker.properties && Object.hasOwn(docker.properties, key)) {
    return true;
  }
  return docker.additionalProperties === true;
}

export type BindAllowlistProbe = () => Promise<boolean>;

/** Share one probe per runtime configuration. A failed read fails closed for this attempt only. */
export function createBindAllowlistProbe(run: ClawCommandRunner, gateway?: GatewayRpcCaller, source?: () => unknown): BindAllowlistProbe {
  let answer: Promise<boolean> | undefined;
  let snapshot: unknown;
  async function probe() {
    if (gateway) {
      const path = "agents.entries.*.sandbox.docker";
      const result = await gateway<{ path: string; children: { key: string }[]; schema: SchemaNode }>(
        "config.schema.lookup", { path }, { fallbackToCli: false });
      if (result?.path !== path || !Array.isArray(result.children)) throw new Error("Invalid Docker schema");
      return result.children.some(({ key }) => key === BIND_ALLOWLIST_KEY) || result.schema?.additionalProperties === true;
    }
    const result = await run(["config", "schema", "--json"]);
    const schema = result.code === 0 && parseJsonOutput<unknown>(result.stdout);
    if (!agentDockerSchema(schema)) throw new Error("Missing Docker schema");
    return schemaAcceptsAgentDockerKey(schema, BIND_ALLOWLIST_KEY);
  }
  return () => {
    const current = source?.();
    if (answer && snapshot === current) return answer;
    snapshot = current;
    const pending = probe().catch(() => {
      if (answer === pending) answer = undefined;
      return false;
    });
    answer = pending;
    return pending;
  };
}
