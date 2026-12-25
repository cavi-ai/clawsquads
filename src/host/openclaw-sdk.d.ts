// OpenClaw exports these SDK modules as JavaScript only.
declare module "openclaw/plugin-sdk/text-utility-runtime" {
  export function resolveConfigDir(env?: NodeJS.ProcessEnv): string;
  export function resolveUserPath(input: string, env?: NodeJS.ProcessEnv): string;
}
declare module "openclaw/plugin-sdk/acp-runtime" {
  export function resolveAcpSessionAvailability(params: {
    config: import("../../api.js").OpenClawPluginApi["config"];
    agentId: string;
    backendId?: string;
  }): { available: boolean; message?: string };
}
declare module "openclaw/plugin-sdk/concurrency-runtime" {
  export function runTasksWithConcurrency<T>(params: {
    tasks: Array<() => Promise<T>>;
    limit: number;
    throwOnError?: boolean;
  }): Promise<{ results: T[]; firstError: unknown; hasError: boolean }>;
}
declare module "openclaw/plugin-sdk/provider-model-shared" {
  export function normalizeProviderId(provider: string): string;
}
declare module "openclaw/plugin-sdk/file-lock" {
  export function withFileLock<T>(file: string, options: {
    retries: { retries: number; factor: number; minTimeout: number; maxTimeout: number };
    stale: number;
    staleRecovery: "remove-if-definitely-stale";
    reentrantOwner: string;
  }, operation: () => Promise<T>): Promise<T>;
}
declare module "openclaw/plugin-sdk/memory-host-search" {
  type ToolContext = import("../../api.js").OpenClawPluginToolContext;
  export function getActiveMemoryProvider(params: {
    cfg: import("../../api.js").OpenClawPluginApi["config"];
    agentId: string;
    context: {
      authority: {
        kind: "session";
        sessionKey: string;
        sandboxed: boolean;
        sessionId?: string;
        audience?: ToolContext["memoryAudience"];
        conversationRecall?: ToolContext["conversationRecall"];
      };
      assertCurrent(): void;
    };
  }): Promise<{ provider: {
    search(request: { query: string; maxResults: number; sources: ["memory"]; activeProjectKeys?: readonly string[] }): Promise<{
      hits: { reference: { providerId: string; id: string }; excerpt: string; score?: number; source?: string }[];
    }>;
    close(): Promise<void>;
  } | null }>;
}
