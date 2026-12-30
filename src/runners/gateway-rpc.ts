// OpenClaw's SDK connects to the gateway without launching a child CLI.
import { callGatewayFromCli, createOperatorApprovalsGatewayClient } from "openclaw/plugin-sdk/gateway-runtime";
import { createDeferred } from "openclaw/plugin-sdk/extension-shared";
import { getRuntimeConfigSnapshot, readRuntimeConfig } from "openclaw/plugin-sdk/runtime-config-snapshot";
import { parseJsonOutput } from "../cli/cli-output.js";
import type { ClawCommandRunner } from "./claws-add-runner.js";

export type DirectGatewayCall = typeof callGatewayFromCli;

/** The operator scopes a call asks the gateway for; without them the host's defaults apply. */
export type GatewayRpcScopes = NonNullable<NonNullable<Parameters<DirectGatewayCall>[3]>["scopes"]>;

export type GatewayRpcCaller = <T = unknown>(
  method: string,
  params?: Record<string, unknown>,
  options?: { timeoutMs?: number; scopes?: GatewayRpcScopes; fallbackToCli?: boolean },
) => Promise<T>;

export type GatewayRpcCallerDeps = {
  run: ClawCommandRunner;
  directCall?: DirectGatewayCall;
  useDirect?: boolean;
  defaultTimeoutMs?: number;
};

const DEFAULT_GATEWAY_RPC_TIMEOUT_MS = 15_000;

// Request IDs belong to a connection or an authorized reviewer. A fresh CLI connection
// cannot observe a pending decision. Use the host's approvals identity for that lifetime.
async function connectApprovals() {
  const ready = createDeferred<void>();
  const client = await createOperatorApprovalsGatewayClient({
    config: getRuntimeConfigSnapshot() ?? readRuntimeConfig(),
    clientDisplayName: "ClawSquads",
    onHelloOk: () => ready.resolve(),
    onConnectError: ready.reject,
    onClose: () => ready.reject(new Error("Approval connection closed")),
  });
  try {
    client.start();
    await ready.promise;
    return client;
  } catch (error) {
    client.stop();
    throw error;
  }
}

/** A config edit must be based on the exact gateway document the caller checked. */
export async function gatewayConfigLease<T extends object = Record<string, unknown>>(call: GatewayRpcCaller) {
  const snapshot = await call<{ hash: string; config: T }>("config.get", undefined, { fallbackToCli: false });
  if (typeof snapshot?.hash !== "string" || !snapshot.hash || !snapshot.config ||
      typeof snapshot.config !== "object" || Array.isArray(snapshot.config)) {
    throw new Error("gateway configuration snapshot is invalid");
  }
  return snapshot;
}

export function createGatewayRpcCaller(deps: GatewayRpcCallerDeps): GatewayRpcCaller {
  const directCall = deps.directCall ?? callGatewayFromCli;
  const useDirect = deps.useDirect === true;
  const defaultTimeoutMs = deps.defaultTimeoutMs ?? DEFAULT_GATEWAY_RPC_TIMEOUT_MS;
  let approvals: ReturnType<typeof connectApprovals> | undefined;
  let pending = 0;

  return async <T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    options?: { timeoutMs?: number; scopes?: GatewayRpcScopes; fallbackToCli?: boolean },
  ): Promise<T> => {
    const timeoutMs = options?.timeoutMs ?? defaultTimeoutMs;
    if (method === "plugin.approval.waitDecision" || (method === "approval.resolve" && params?.kind === "plugin")) {
      if (!options?.scopes?.includes("operator.approvals")) throw new Error("Missing operator.approvals scope");
      pending++;
      const connection = approvals ??= connectApprovals();
      try {
        return await (await connection).request<T>(method, params, { timeoutMs });
      } finally {
        if (--pending === 0) {
          approvals = undefined;
          void connection.then(client => client.stop(), () => {});
        }
      }
    }
    if (useDirect) {
      try {
        const result = await directCall(
          method,
          { json: true, timeout: String(timeoutMs) },
          params ?? {},
          { progress: false, ...(options?.scopes ? { scopes: options.scopes } : {}) },
        );
        return result as T;
      } catch (error) {
        // A timeout can follow a successful commit. Never replay a write, a scoped
        // request or a new method whose idempotency we don't know.
        if (options?.scopes || options?.fallbackToCli === false || !["status", "chat.history", "workboard.cards.list"].includes(method)) throw error;
      }
    }
    const args = [
      "gateway",
      "call",
      method,
      ...(params !== undefined ? ["--params", JSON.stringify(params)] : []),
      "--json",
      ...(options?.timeoutMs !== undefined ? ["--timeout", String(timeoutMs)] : []),
    ];
    const res = await deps.run(args);
    if (res.code !== 0) {
      throw new Error(res.stderr.trim() || res.stdout.trim() || `gateway call ${method} failed`);
    }
    const parsed = parseJsonOutput<T>(res.stdout) ?? parseJsonOutput<T>(res.stderr);
    if (parsed === undefined) {
      throw new Error(`gateway call ${method} returned no JSON`);
    }
    return parsed;
  };
}
