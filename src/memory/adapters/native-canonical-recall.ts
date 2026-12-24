import { getActiveMemoryProvider } from "openclaw/plugin-sdk/memory-host-search";
import type { OpenClawPluginApi, OpenClawPluginToolContext } from "../../../api.js";
import type { CanonicalMemorySearchResult } from "../memory-adapter.js";

/** Use the host's memory provider with the authority of this tool invocation. */
export async function searchNativeCanonicalMemory(
  ctx: OpenClawPluginToolContext, config: OpenClawPluginApi["config"], query: string, maxResults: number,
): Promise<CanonicalMemorySearchResult[] | undefined> {
  const { agentId, sessionKey, assertInvocationCurrent, assertMemoryAudienceCurrent, memoryAudience } = ctx;
  if (!agentId || !sessionKey || !assertInvocationCurrent || (memoryAudience && !assertMemoryAudienceCurrent)) return;
  const assertCurrent = () => {
    assertInvocationCurrent();
    assertMemoryAudienceCurrent?.();
  };
  const { provider } = await getActiveMemoryProvider({
    cfg: ctx.getRuntimeConfig?.() ?? ctx.runtimeConfig ?? ctx.config ?? config,
    agentId,
    context: {
      authority: {
        kind: "session", sessionKey, sandboxed: ctx.sandboxed !== false,
        sessionId: ctx.sessionId, audience: memoryAudience, conversationRecall: ctx.conversationRecall,
      },
      assertCurrent,
    },
  });
  if (!provider) return;
  try {
    const result = await provider.search({ query, maxResults, sources: ["memory"], activeProjectKeys: ctx.activeProjectKeys });
    assertCurrent();
    return result.hits.map(({ reference, excerpt, score, source }) => ({
      corpus: reference.providerId, path: reference.id, snippet: excerpt, score: score ?? 0, source,
    }));
  } finally {
    await provider.close();
  }
}
