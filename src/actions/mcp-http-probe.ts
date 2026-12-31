// Read-only Streamable HTTP MCP live prober (`initialize` -> `notifications/initialized` -> `tools/list`)
// with strict URL validation, no redirects, bounded timeout, and 2 MiB response streaming limit.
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
const MCP_PROTOCOL_VERSION = "2025-11-25";
const STREAMABLE_HTTP_VERSIONS = new Set([MCP_PROTOCOL_VERSION, "2025-06-18", "2025-03-26"]);

class McpHttpProbeError extends Error {}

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

async function* responseTextChunks(response: Response): AsyncGenerator<string> {
  if (!response.body) return;
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_PROBE_HTTP_BYTES) {
        throw new McpHttpProbeError("MCP HTTP response exceeded 2 MiB limit");
      }
      yield decoder.decode(value, { stream: true });
    }
    yield decoder.decode();
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function rpcMatch(message: unknown, expectedId: number): Record<string, unknown> | undefined {
  const obj = asPlainObject(message);
  if (obj && (obj.id === expectedId || (obj.id == null && asPlainObject(obj.error)))) return obj;
}

async function readSseResponse(response: Response, expectedId: number) {
  let partial = "";
  let skipLeadingLf = false;
  const data: string[] = [];
  for await (const chunk of responseTextChunks(response)) {
    if (!chunk) continue;
    const text = skipLeadingLf && chunk.startsWith("\n") ? chunk.slice(1) : chunk;
    skipLeadingLf = chunk.endsWith("\r");
    const lines = (partial + text).split(/\r\n|[\n\r]/);
    partial = lines.pop()!;
    for (const line of lines) {
      if (line.startsWith("data:")) {
        data.push(line.slice(5).replace(/^ /, ""));
      }
      if (line !== "" || data.length === 0) continue;
      const payload = data.join("\n");
      data.length = 0;
      try {
        const match = rpcMatch(JSON.parse(payload), expectedId);
        if (match) return match;
      } catch {
        // Ignore events that do not carry a JSON-RPC message.
      }
    }
  }
}

async function readJsonResponse(response: Response, expectedId: number) {
  const chunks: string[] = [];
  for await (const chunk of responseTextChunks(response)) chunks.push(chunk);
  const body = chunks.join("").trim();
  if (!body) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new McpHttpProbeError("MCP HTTP server returned invalid JSON");
  }
  if (!Array.isArray(parsed)) return rpcMatch(parsed, expectedId);
  const matches = parsed.map((item) => rpcMatch(item, expectedId));
  return matches.find((item) => item?.id === expectedId) ?? matches.find(Boolean);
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
    throw new Error("Invalid MCP HTTP URL");
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error("Unsupported MCP HTTP URL protocol");
  }

  const timeoutMs = Math.max(250, Math.min(30_000, Math.floor(options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS)));
  const fetchFn = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Timed out after ${timeoutMs}ms waiting for MCP HTTP response`));
  }, timeoutMs);
  timer.unref?.();

  let sessionId: string | undefined;
  let protocolVersion: string | undefined;

  const postRpc = async (
    payload: Record<string, unknown>,
    expectedId?: number,
  ): Promise<{ msg: Record<string, unknown> | null; response: Response }> => {
    const headers = new Headers(spec.headers);
    headers.set("content-type", "application/json");
    headers.set("accept", "application/json, text/event-stream");
    if (sessionId) headers.set("mcp-session-id", sessionId);
    if (protocolVersion) headers.set("mcp-protocol-version", protocolVersion);
    const response = await fetchFn(parsedUrl.toString(), {
      method: "POST",
      redirect: "error",
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new McpHttpProbeError(`MCP HTTP request failed (${response.status})`);
    }
    if (expectedId === undefined) {
      await response.body?.cancel().catch(() => {});
      return { msg: null, response };
    }
    const contentType = response.headers.get("content-type")?.toLowerCase();
    const match = contentType?.includes("text/event-stream")
      ? await readSseResponse(response, expectedId)
      : await readJsonResponse(response, expectedId);
    if (!match) {
      throw new McpHttpProbeError(`MCP HTTP server returned no JSON-RPC response for ${String(payload.method)}`);
    }
    const rpcError = asPlainObject(match.error);
    if (rpcError) {
      const code = Number.isSafeInteger(rpcError.code) ? ` (${String(rpcError.code)})` : "";
      throw new McpHttpProbeError(`MCP RPC error for ${String(payload.method)}${code}`);
    }
    if (!("result" in match)) {
      throw new McpHttpProbeError(`MCP HTTP server returned invalid JSON-RPC payload for ${String(payload.method)}`);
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
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "clawsquads-profiler", version: "1.0.0" },
        },
      },
      1,
    );
    const negotiatedVersion = asPlainObject(initResp.msg?.result)?.protocolVersion;
    if (typeof negotiatedVersion !== "string" || !STREAMABLE_HTTP_VERSIONS.has(negotiatedVersion)) {
      throw new McpHttpProbeError("MCP HTTP server did not negotiate a supported protocol version");
    }
    protocolVersion = negotiatedVersion;
    const rawSessionId = initResp.response.headers.get("mcp-session-id")?.trim();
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
        throw new McpHttpProbeError(`MCP tool catalog exceeds the ${MAX_PROBE_PAGES}-page probe limit`);
      }
      cursor = nextCursor;
    }
    return [...new Set(collected)];
  } catch (error) {
    if (controller.signal.aborted && controller.signal.reason instanceof Error) {
      throw controller.signal.reason;
    }
    if (error instanceof McpHttpProbeError) throw error;
    throw new Error("MCP HTTP request failed. Check the server URL, network, and redirect settings.");
  } finally {
    clearTimeout(timer);
  }
}
