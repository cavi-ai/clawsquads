// Pure read-only panel action: parses a pasted MCP tool list (JSON tools/list object, array of tool
// objects/names, or newline/comma-separated text) and clusters it via clusterMcpTools so the operator
// can preview domain-scoped ephemeral profiles and token savings before adding them through the
// existing nonce-gated manifest route.
import { spawn } from "node:child_process";
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import {
  clusterMcpTools,
  MAX_PROFILE_TOOLS,
  measureMcpToolSchemaTokens,
  toProposalEphemerals,
} from "../profiles/mcp-profiler.js";
import { probeHttpMcpServer, type HttpMcpServerSpec } from "./mcp-http-probe.js";
import type { PanelActionResult } from "./types.js";

export { probeHttpMcpServer, type HttpMcpServerSpec } from "./mcp-http-probe.js";

export type McpServerSummary = {
  name: string;
  enabled: boolean;
  transport: "stdio" | "http" | "sse" | "unknown";
  agents: string[];
  inSquadAgents: string[];
  filterCount: number;
  excludeCount: number;
  canProbe: boolean;
  cachedToolCount?: number;
};

export type McpServerProbeEntry = {
  name: string;
  ok: boolean;
  source: "config-filter" | "live-probe" | "error";
  toolCount: number;
  tools: string[];
  error?: string;
};

export type StdioMcpServerSpec = {
  command: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
};

const MAX_PROBE_SERVERS = 10;
const DEFAULT_PROBE_TIMEOUT_MS = 8_000;
const MAX_PROBE_STDOUT_BYTES = 2 * 1024 * 1024;
const MAX_PROBE_PAGES = 5;

function asPlainObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed) out.push(trimmed);
    }
  }
  return out;
}

function readMcpServersConfig(hostConfig: unknown): Record<string, Record<string, unknown>> {
  const root = asPlainObject(hostConfig);
  const mcp = asPlainObject(root?.mcp);
  const servers = asPlainObject(mcp?.servers);
  if (!servers) return {};
  const out: Record<string, Record<string, unknown>> = {};
  for (const [name, raw] of Object.entries(servers)) {
    const entry = asPlainObject(raw);
    if (entry) out[name] = entry;
  }
  return out;
}

function serverTransport(entry: Record<string, unknown>): McpServerSummary["transport"] {
  const raw = typeof entry.transport === "string" ? entry.transport.trim().toLowerCase() : "";
  if (raw === "stdio" || raw === "http" || raw === "sse") return raw;
  if (raw === "streamable-http" || raw === "streamablehttp") return "http";
  if (typeof entry.command === "string" && entry.command.trim()) return "stdio";
  if (typeof entry.url === "string" && entry.url.trim()) return "http";
  return "unknown";
}

function expandHome(value: string): string {
  const home = process.env.HOME;
  if (!home) return value;
  let out = value;
  if (out === "~") out = home;
  else if (out.startsWith("~/")) out = `${home}${out.slice(1)}`;
  return out.replace(/\$\{HOME\}/g, home);
}

/** Lists OpenClaw-configured MCP servers without exposing secrets, commands, args, or env values. */
export function listConfiguredMcpServers(
  hostConfig: unknown,
  squadMemberIds: readonly string[],
): McpServerSummary[] {
  const servers = readMcpServersConfig(hostConfig);
  const squadSet = new Set(squadMemberIds);
  const list: McpServerSummary[] = [];
  for (const [name, entry] of Object.entries(servers)) {
    const enabled = entry.enabled !== false;
    const transport = serverTransport(entry);
    const codex = asPlainObject(entry.codex);
    const agents = readStringArray(codex?.agents);
    const inSquadAgents = agents.filter((id) => squadSet.has(id));
    const toolFilter = asPlainObject(entry.toolFilter);
    const filterCount = readStringArray(toolFilter?.include).length;
    const excludeCount = readStringArray(toolFilter?.exclude).length;
    const hasCommand = typeof entry.command === "string" && entry.command.trim().length > 0;
    const hasHttpUrl =
      transport === "http" && typeof entry.url === "string" && /^https?:\/\//i.test(entry.url.trim());
    const canProbe = enabled && (filterCount > 0 || (transport === "stdio" && hasCommand) || hasHttpUrl);
    list.push({
      name,
      enabled,
      transport,
      agents,
      inSquadAgents,
      filterCount,
      excludeCount,
      canProbe,
    });
  }
  const rank = (s: McpServerSummary): number => {
    if (s.enabled && s.inSquadAgents.length > 0) return 0;
    if (s.enabled) return 1;
    return 2;
  };
  list.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  return list;
}

function extractMessagesFromBuffer(buffer: Buffer): { messages: unknown[]; rest: Buffer } {
  const messages: unknown[] = [];
  let cursor = 0;
  while (cursor < buffer.length) {
    // Skip leading ASCII whitespace between newline-delimited frames.
    while (cursor < buffer.length) {
      const byte = buffer[cursor]!;
      if (byte === 0x20 || byte === 0x09 || byte === 0x0d || byte === 0x0a) cursor += 1;
      else break;
    }
    if (cursor >= buffer.length) break;

    const slice = buffer.subarray(cursor);
    const headerStart = slice.subarray(0, 16).toString("ascii").toLowerCase();
    if (headerStart.startsWith("content-length:")) {
      const sepIdx = slice.indexOf("\r\n\r\n");
      const lfSepIdx = sepIdx === -1 ? slice.indexOf("\n\n") : -1;
      const boundary = sepIdx !== -1 ? sepIdx : lfSepIdx;
      const boundaryLen = sepIdx !== -1 ? 4 : 2;
      if (boundary === -1) break;
      const headerText = slice.subarray(0, boundary).toString("ascii");
      const match = /content-length:\s*(\d+)/i.exec(headerText);
      if (!match) {
        cursor += boundary + boundaryLen;
        continue;
      }
      const len = Number(match[1]);
      if (!Number.isSafeInteger(len) || len < 0) {
        cursor += boundary + boundaryLen;
        continue;
      }
      if (slice.length < boundary + boundaryLen + len) break;
      const jsonText = slice.subarray(boundary + boundaryLen, boundary + boundaryLen + len).toString("utf8");
      cursor += boundary + boundaryLen + len;
      try {
        messages.push(JSON.parse(jsonText));
      } catch {
        // Ignore malformed frame.
      }
      continue;
    }

    const nlIdx = slice.indexOf(0x0a);
    if (nlIdx === -1) {
      // Only wait if it looks like an incomplete JSON message.
      const text = slice.toString("utf8").trim();
      if (text.startsWith("{")) break;
      cursor = buffer.length;
      break;
    }
    const line = slice.subarray(0, nlIdx).toString("utf8").trim();
    cursor += nlIdx + 1;
    if (!line.startsWith("{")) continue;
    try {
      messages.push(JSON.parse(line));
    } catch {
      // Ignore non-JSON stdout noise.
    }
  }
  return { messages, rest: buffer.subarray(cursor) };
}

function readStringRecord(value: unknown, expand = false): Record<string, string> {
  const obj = asPlainObject(value);
  if (!obj) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === "string") out[k] = expand ? expandHome(v) : v;
  }
  return out;
}

function readEnvStrings(value: unknown): Record<string, string> {
  return readStringRecord(value, true);
}

/** Performs a read-only MCP stdio JSON-RPC handshake (`initialize` -> `tools/list`) with bounded timeout and guaranteed cleanup. */
export async function probeStdioMcpServer(
  spec: StdioMcpServerSpec,
  options: { timeoutMs?: number; onToolObjects?: (tools: unknown[]) => void } = {},
): Promise<string[]> {
  const timeoutMs = Math.max(250, Math.min(30_000, Math.floor(options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS)));
  const command = expandHome(spec.command);
  const args = spec.args.map(expandHome);
  const cwd = spec.cwd ? expandHome(spec.cwd) : undefined;
  const expandedEnv = readEnvStrings(spec.env);
  const child = spawn(command, args, {
    ...(cwd ? { cwd } : {}),
    env: { ...process.env, ...expandedEnv },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const cleanup = () => {
    if (child.killed || child.exitCode !== null) return;
    try {
      child.kill("SIGTERM");
    } catch {
      // Already gone.
    }
    killTimer = setTimeout(() => {
      if (child.exitCode === null) {
        try {
          child.kill("SIGKILL");
        } catch {
          // Already gone.
        }
      }
    }, 200);
    killTimer.unref?.();
  };

  try {
    return await new Promise<string[]>((resolve, reject) => {
      let settled = false;
      let stdoutBuf: Buffer = Buffer.alloc(0);
      let stderrTail = "";
      let nextId = 2;
      let pendingToolsId = 0;
      let pages = 0;
      const collected: string[] = [];

      const finish = (err: Error | null, tools?: string[]) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve(tools ?? []);
      };

      const timer = setTimeout(() => {
        const detail = stderrTail.trim();
        finish(new Error(detail ? `Timed out after ${timeoutMs}ms: ${detail.slice(0, 180)}` : `Timed out after ${timeoutMs}ms waiting for tools/list`));
      }, timeoutMs);
      timer.unref?.();

      child.stdin.on("error", (err) => {
        finish(new Error(`Could not write to MCP server stdin: ${formatErrorMessage(err)}`));
      });

      const writeMsg = (payload: Record<string, unknown>) => {
        if (settled) return;
        if (!child.stdin.writable) {
          finish(new Error("MCP server closed stdin before returning tools"));
          return;
        }
        child.stdin.write(`${JSON.stringify(payload)}\n`);
      };

      const requestToolsPage = (cursor?: string) => {
        pendingToolsId = nextId++;
        pages += 1;
        writeMsg({
          jsonrpc: "2.0",
          id: pendingToolsId,
          method: "tools/list",
          params: cursor ? { cursor } : {},
        });
      };

      child.stderr.on("data", (chunk: Buffer) => {
        if (stderrTail.length < 1024) stderrTail += chunk.toString("utf8").slice(0, 1024 - stderrTail.length);
      });

      child.stdout.on("data", (chunk: Buffer) => {
        if (settled) return;
        if (stdoutBuf.length + chunk.length > MAX_PROBE_STDOUT_BYTES) {
          finish(new Error("MCP server stdout exceeded 2 MiB limit during tools/list"));
          return;
        }
        stdoutBuf = Buffer.concat([stdoutBuf, chunk]);
        const parsed = extractMessagesFromBuffer(stdoutBuf);
        stdoutBuf = parsed.rest;
        for (const raw of parsed.messages) {
          const msg = asPlainObject(raw);
          if (!msg) continue;
          const id = msg.id;
          const rpcError = asPlainObject(msg.error);
          if ((id === 1 || id === pendingToolsId) && rpcError) {
            const message = typeof rpcError.message === "string" ? rpcError.message : "MCP RPC error";
            finish(new Error(message));
            return;
          }
          if (id === 1 && "result" in msg) {
            writeMsg({ jsonrpc: "2.0", method: "notifications/initialized" });
            requestToolsPage();
          } else if (id === pendingToolsId && "result" in msg) {
            const result = asPlainObject(msg.result);
            if (Array.isArray(result?.tools)) {
              const toolObjects = result.tools.filter((t) => asPlainObject(t) !== null);
              if (toolObjects.length) options.onToolObjects?.(toolObjects);
            }
            const names = extractToolNamesFromValue(result?.tools);
            collected.push(...names);
            const nextCursor = typeof result?.nextCursor === "string" && result.nextCursor ? result.nextCursor : undefined;
            if (!nextCursor) {
              finish(null, [...new Set(collected)]);
              return;
            }
            if (pages >= MAX_PROBE_PAGES) {
              finish(new Error(`MCP tool catalog exceeds the ${MAX_PROBE_PAGES}-page probe limit`));
              return;
            }
            requestToolsPage(nextCursor);
          }
        }
      });

      child.on("error", (err) => {
        finish(new Error(`Failed to spawn MCP server: ${formatErrorMessage(err)}`));
      });

      child.on("exit", (code, signal) => {
        if (!settled) {
          const detail = stderrTail.trim();
          const why = detail ? `: ${detail.slice(0, 180)}` : "";
          finish(new Error(`MCP server exited before returning tools (${signal ?? `code ${code}`})${why}`));
        }
      });

      writeMsg({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "clawsquads-profiler", version: "1.0.0" },
        },
      });
    });
  } finally {
    cleanup();
    if (killTimer) killTimer.unref?.();
  }
}

function prefixMcpTool(serverName: string, toolName: string): string {
  return toolName.startsWith("mcp__") ? toolName : `mcp__${serverName}__${toolName}`;
}

function parseClusterOptions(args: Record<string, unknown>):
  | { ok: true; maxPerProfile: number; maxProfiles?: number; prefix?: string }
  | { ok: false; errors: string[] } {
  let maxPerProfile = 20;
  if (args.maxPerProfile !== undefined && args.maxPerProfile !== null && args.maxPerProfile !== "") {
    const parsedMax = Number(args.maxPerProfile);
    if (!Number.isInteger(parsedMax) || parsedMax < 1 || parsedMax > MAX_PROFILE_TOOLS) {
      return { ok: false, errors: [`maxPerProfile must be an integer from 1 to ${MAX_PROFILE_TOOLS}`] };
    }
    maxPerProfile = parsedMax;
  }
  let maxProfiles: number | undefined;
  if (args.maxProfiles !== undefined && args.maxProfiles !== null && args.maxProfiles !== "") {
    const parsedCount = Number(args.maxProfiles);
    if (!Number.isSafeInteger(parsedCount) || parsedCount < 1) {
      return { ok: false, errors: ["maxProfiles must be a positive integer"] };
    }
    maxProfiles = parsedCount;
  }
  const prefix = typeof args.prefix === "string" && args.prefix.trim() ? args.prefix.trim() : undefined;
  return {
    ok: true,
    maxPerProfile,
    ...(maxProfiles !== undefined ? { maxProfiles } : {}),
    ...(prefix !== undefined ? { prefix } : {}),
  };
}

/** Probes selected configured MCP servers (using toolFilter.include or read-only stdio/http tools/list) and clusters results. */
export async function runMcpServerProbe(
  args: Record<string, unknown>,
  hostConfig: unknown,
  deps: { probeStdio?: typeof probeStdioMcpServer; probeHttp?: typeof probeHttpMcpServer } = {},
): Promise<PanelActionResult | { ok: false; errors: string[]; servers: McpServerProbeEntry[] }> {
  const requestedRaw = readStringArray(args.servers);
  const requested = [...new Set(requestedRaw)];
  if (!requested.length) {
    return { ok: false, errors: ["select at least one MCP server to inspect"] };
  }
  if (requested.length > MAX_PROBE_SERVERS) {
    return { ok: false, errors: [`select at most ${MAX_PROBE_SERVERS} MCP servers at a time`] };
  }
  const clusterOpts = parseClusterOptions(args);
  if (!clusterOpts.ok) return clusterOpts;

  const mcpServers = readMcpServersConfig(hostConfig);
  const unknown = requested.filter((name) => !Object.prototype.hasOwnProperty.call(mcpServers, name));
  if (unknown.length) {
    return { ok: false, errors: [`unknown MCP server: ${unknown.join(", ")}`] };
  }

  const probeStdio = deps.probeStdio ?? probeStdioMcpServer;
  const probeHttp = deps.probeHttp ?? probeHttpMcpServer;
  const results = await Promise.all(
    requested.map(async (name): Promise<{ entry: McpServerProbeEntry; weights: Record<string, number> }> => {
      const entry = mcpServers[name]!;
      if (entry.enabled === false) {
        return {
          entry: { name, ok: false, source: "error", toolCount: 0, tools: [], error: "MCP server is disabled." },
          weights: {},
        };
      }
      const toolFilter = asPlainObject(entry.toolFilter);
      const include = readStringArray(toolFilter?.include);
      const excludeSet = new Set(readStringArray(toolFilter?.exclude));

      if (include.length > 0) {
        const filtered = include
          .filter((tool) => !excludeSet.has(tool))
          .map((tool) => prefixMcpTool(name, tool));
        return {
          entry: {
            name,
            ok: true,
            source: "config-filter",
            toolCount: filtered.length,
            tools: filtered,
          },
          weights: {},
        };
      }

      const transport = serverTransport(entry);
      const command = typeof entry.command === "string" ? entry.command.trim() : "";
      const url = typeof entry.url === "string" ? entry.url.trim() : "";
      const capturedToolObjects: unknown[] = [];
      const onToolObjects = (toolObjects: unknown[]) => {
        capturedToolObjects.push(...toolObjects);
      };

      const collectMeasuredWeights = (tools: readonly string[]): Record<string, number> => {
        const allowedSet = new Set(tools);
        const measured = measureMcpToolSchemaTokens(capturedToolObjects, name);
        const kept: Record<string, number> = {};
        for (const [toolKey, weight] of Object.entries(measured)) {
          if (allowedSet.has(toolKey)) kept[toolKey] = weight;
        }
        return kept;
      };

      if (transport === "stdio" && command) {
        try {
          const spec: StdioMcpServerSpec = {
            command,
            args: readStringArray(entry.args),
            ...(typeof entry.cwd === "string" && entry.cwd.trim() ? { cwd: entry.cwd.trim() } : {}),
            ...(Object.keys(readEnvStrings(entry.env)).length ? { env: readEnvStrings(entry.env) } : {}),
          };
          const rawTools = await probeStdio(spec, { onToolObjects });
          const tools = [...new Set(rawTools)]
            .filter((tool) => !excludeSet.has(tool))
            .map((tool) => prefixMcpTool(name, tool));
          return {
            entry: {
              name,
              ok: true,
              source: "live-probe",
              toolCount: tools.length,
              tools,
            },
            weights: collectMeasuredWeights(tools),
          };
        } catch (error) {
          return {
            entry: {
              name,
              ok: false,
              source: "error",
              toolCount: 0,
              tools: [],
              error: formatErrorMessage(error),
            },
            weights: {},
          };
        }
      }

      if (transport === "http" && /^https?:\/\//i.test(url)) {
        try {
          const headers = readStringRecord(entry.headers);
          const spec: HttpMcpServerSpec = {
            url,
            ...(Object.keys(headers).length ? { headers } : {}),
          };
          const rawTools = await probeHttp(spec, { onToolObjects });
          const tools = [...new Set(rawTools)]
            .filter((tool) => !excludeSet.has(tool))
            .map((tool) => prefixMcpTool(name, tool));
          return {
            entry: {
              name,
              ok: true,
              source: "live-probe",
              toolCount: tools.length,
              tools,
            },
            weights: collectMeasuredWeights(tools),
          };
        } catch (error) {
          return {
            entry: {
              name,
              ok: false,
              source: "error",
              toolCount: 0,
              tools: [],
              error: formatErrorMessage(error),
            },
            weights: {},
          };
        }
      }

      return {
        entry: {
          name,
          ok: false,
          source: "error",
          toolCount: 0,
          tools: [],
          error: "Live probing is supported for stdio servers, HTTP/Streamable-HTTP servers, or servers with toolFilter.include.",
        },
        weights: {},
      };
    }),
  );

  const entries = results.map((r) => r.entry);
  const toolTokenWeights: Record<string, number> = {};
  for (const r of results) Object.assign(toolTokenWeights, r.weights);

  const allTools = [...new Set(entries.flatMap((entry) => (entry.ok ? entry.tools : [])))];
  if (!allTools.length) {
    const errors = entries
      .filter((entry) => !entry.ok && entry.error)
      .map((entry) => `${entry.name}: ${entry.error}`);
    return {
      ok: false,
      errors: errors.length ? errors : ["No MCP tools returned by selected servers."],
      servers: entries,
    };
  }

  try {
    const plan = clusterMcpTools(allTools, {
      maxPerProfile: clusterOpts.maxPerProfile,
      ...(clusterOpts.maxProfiles !== undefined ? { maxProfiles: clusterOpts.maxProfiles } : {}),
      ...(clusterOpts.prefix !== undefined ? { prefix: clusterOpts.prefix } : {}),
      ...(Object.keys(toolTokenWeights).length ? { toolTokenWeights } : {}),
    });
    const ephemerals = toProposalEphemerals(plan.profiles);
    return { ok: true, servers: entries, rawTools: allTools.join("\n"), plan, ephemerals };
  } catch (error) {
    return { ok: false, errors: [formatErrorMessage(error)], servers: entries };
  }
}

function extractToolNamesFromValue(value: unknown): string[] {
  // A pasted tools/list may be either the result object or the full JSON-RPC response.
  if (value && typeof value === "object" && "result" in value) value = value.result;
  if (value && typeof value === "object" && "tools" in value) value = value.tools;
  if (Array.isArray(value)) {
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
  return [];
}

/** Parses raw MCP tool input into individual tool names without silently dropping valid formats. */
export function parseRawMcpToolInput(raw: unknown): string[] {
  if (Array.isArray(raw) || (raw && typeof raw === "object")) {
    return extractToolNamesFromValue(raw);
  }
  if (typeof raw !== "string") return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      return extractToolNamesFromValue(JSON.parse(trimmed));
    } catch {
      // Not JSON: the output names no tools.
      return [];
    }
  }
  return trimmed
    .split(/[\r\n,]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/** Clusters an operator-supplied MCP tool catalog into scoped ephemeral profile proposals. */
export function runMcpProfilePreview(args: Record<string, unknown>): PanelActionResult {
  const rawInput = args.rawTools ?? args.tools;
  const tools = parseRawMcpToolInput(rawInput);
  if (!tools.length) {
    return { ok: false, errors: ["paste at least one MCP tool name or a JSON tools/list payload"] };
  }
  const clusterOpts = parseClusterOptions(args);
  if (!clusterOpts.ok) return clusterOpts;
  const toolTokenWeights = measureMcpToolSchemaTokens(rawInput);
  try {
    const plan = clusterMcpTools(tools, {
      maxPerProfile: clusterOpts.maxPerProfile,
      ...(clusterOpts.maxProfiles !== undefined ? { maxProfiles: clusterOpts.maxProfiles } : {}),
      ...(clusterOpts.prefix !== undefined ? { prefix: clusterOpts.prefix } : {}),
      ...(Object.keys(toolTokenWeights).length ? { toolTokenWeights } : {}),
    });
    const ephemerals = toProposalEphemerals(plan.profiles);
    return { ok: true, plan, ephemerals };
  } catch (error) {
    return { ok: false, errors: [formatErrorMessage(error)] };
  }
}
