// Read-only Streamable HTTP MCP live prober (`initialize` -> `notifications/initialized` -> `tools/list`)
// with strict URL validation, no redirects, bounded timeout, and 2 MiB response streaming limit.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";

export type HttpMcpServerSpec = {
  url: string;
  headers?: Record<string, string>;
};

export type ProbeHttpMcpOptions = {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  onToolObjects?: (tools: unknown[]) => void;
};

const DEFAULT_PROBE_TIMEOUT_MS = 8_000;
const MAX_PROBE_HTTP_BYTES = 2 * 1024 * 1024;
const MAX_PROBE_PAGES = 5;

function asPlainObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractHttpToolNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed) out.push(trimmed);
    } else if (item && typeof item === "object" && typeof (item as { name?: unknown }).name === "string") {
      const trimmed = (item as { name: string }).name.trim();
      if (trimmed) out.push(trimmed);
    }
  }
  return out;
}

async function readBoundedText(response: Response): Promise<string> {
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > MAX_PROBE_HTTP_BYTES) {
      throw new Error("MCP HTTP response exceeded 2 MiB limit");
    }
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_PROBE_HTTP_BYTES) {
        await reader.cancel().catch(() => {});
        throw new Error("MCP HTTP response exceeded 2 MiB limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseJsonRpcMessages(bodyText: string, contentType: string): Record<string, unknown>[] {
  const trimmed = bodyText.trim();
  if (!trimmed) return [];
  const isSse =
    contentType.toLowerCase().includes("text/event-stream") ||
    /^(?:data|event|id|retry):/m.test(trimmed);
  if (isSse) {
    const messages: Record<string, unknown>[] = [];
    for (const block of trimmed.split(/\r?\n\r?\n/)) {
      const dataLines = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""));
      if (!dataLines.length) continue;
      const joined = dataLines.join("\n").trim();
      if (!joined || joined === "[DONE]") continue;
      try {
        const parsed = asPlainObject(JSON.parse(joined));
        if (parsed) messages.push(parsed);
      } catch {
        for (const line of dataLines) {
          const candidate = line.trim();
          if (!candidate || candidate === "[DONE]") continue;
          try {
            const parsed = asPlainObject(JSON.parse(candidate));
            if (parsed) messages.push(parsed);
          } catch {
            // Ignore non-JSON SSE data line.
          }
        }
      }
    }
    return messages;
  }
  const parsed = JSON.parse(trimmed) as unknown;
  if (Array.isArray(parsed)) {
    return parsed.map(asPlainObject).filter((item): item is Record<string, unknown> => item !== null);
  }
  const obj = asPlainObject(parsed);
  return obj ? [obj] : [];
}

/** Performs a bounded read-only Streamable HTTP MCP JSON-RPC handshake (`initialize` -> `tools/list`). */
export async function probeHttpMcpServer(
  spec: HttpMcpServerSpec,
  options: ProbeHttpMcpOptions = {},
): Promise<string[]> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(spec.url);
  } catch {
    throw new Error(`Invalid MCP HTTP URL: ${spec.url}`);
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error(`Unsupported MCP HTTP URL protocol: ${parsedUrl.protocol}`);
  }

  const timeoutMs = Math.max(250, Math.min(30_000, Math.floor(options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS)));
  const fetchFn = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Timed out after ${timeoutMs}ms waiting for MCP HTTP response`));
  }, timeoutMs);
  timer.unref?.();

  let sessionId: string | undefined;

  const postRpc = async (
    payload: Record<string, unknown>,
    expectedId?: number,
  ): Promise<{ msg: Record<string, unknown> | null; response: Response }> => {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...spec.headers,
      ...(sessionId ? { "mcp-session-id": sessionId } : {}),
    };
    const response = await fetchFn(parsedUrl.toString(), {
      method: "POST",
      redirect: "error",
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      const statusText = response.statusText ? ` ${response.statusText}` : "";
      throw new Error(`MCP HTTP request failed (${response.status}${statusText})`);
    }
    if (expectedId === undefined) {
      await response.body?.cancel().catch(() => {});
      return { msg: null, response };
    }
    const contentType = response.headers?.get?.("content-type") ?? "";
    const text = await readBoundedText(response);
    const messages = parseJsonRpcMessages(text, contentType);
    const match =
      messages.find((m) => m.id === expectedId) ??
      messages.find((m) => asPlainObject(m.error) !== null);
    if (!match) {
      throw new Error(`MCP HTTP server returned no JSON-RPC response for ${String(payload.method)}`);
    }
    const rpcError = asPlainObject(match.error);
    if (rpcError) {
      const message = typeof rpcError.message === "string" ? rpcError.message : "MCP RPC error";
      throw new Error(message);
    }
    if (!("result" in match)) {
      throw new Error(`MCP HTTP server returned invalid JSON-RPC payload for ${String(payload.method)}`);
    }
    return { msg: match, response };
  };

  try {
    const initResp = await postRpc(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "clawsquads-profiler", version: "1.0.0" },
        },
      },
      1,
    );
    const rawSessionId = initResp.response.headers?.get?.("mcp-session-id")?.trim();
    if (rawSessionId) sessionId = rawSessionId;

    await postRpc({ jsonrpc: "2.0", method: "notifications/initialized" });

    const collected: string[] = [];
    let cursor: string | undefined;
    let nextId = 2;
    for (let page = 1; page <= MAX_PROBE_PAGES; page += 1) {
      const { msg } = await postRpc(
        {
          jsonrpc: "2.0",
          id: nextId++,
          method: "tools/list",
          params: cursor ? { cursor } : {},
        },
        nextId - 1,
      );
      const result = asPlainObject(msg?.result);
      if (Array.isArray(result?.tools)) {
        const toolObjects = result.tools.filter((t) => asPlainObject(t) !== null);
        if (toolObjects.length) options.onToolObjects?.(toolObjects);
      }
      collected.push(...extractHttpToolNames(result?.tools));
      const nextCursor = typeof result?.nextCursor === "string" && result.nextCursor ? result.nextCursor : undefined;
      if (!nextCursor) return [...new Set(collected)];
      if (page >= MAX_PROBE_PAGES) {
        throw new Error(`MCP tool catalog exceeds the ${MAX_PROBE_PAGES}-page probe limit`);
      }
      cursor = nextCursor;
    }
    return [...new Set(collected)];
  } catch (error) {
    if (controller.signal.aborted && controller.signal.reason instanceof Error) {
      throw controller.signal.reason;
    }
    if (error instanceof Error) throw error;
    throw new Error(formatErrorMessage(error));
  } finally {
    clearTimeout(timer);
  }
}
