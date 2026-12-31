import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  listConfiguredMcpServers,
  probeHttpMcpServer,
  probeStdioMcpServer,
  runMcpProfilePreview,
  runMcpServerProbe,
} from "../../src/actions/mcp-actions.js";

const SAMPLE_CONFIG = {
  mcp: {
    servers: {
      "disabled-srv": {
        enabled: false,
        command: "node",
        args: ["disabled.js"],
      },
      gmail: {
        command: "python3",
        args: ["gmail.py"],
        env: { GMAIL_SECRET_TOKEN: "super-secret-value" },
        toolFilter: {
          include: ["list_labels", "search_messages", "get_message"],
          exclude: ["delete_message"],
        },
        codex: { agents: ["wren"] },
      },
      "web-browser": {
        enabled: true,
        transport: "stdio",
        command: "/usr/local/bin/browser-mcp",
        args: ["mcp-stdio"],
        env: { API_KEY: "do-not-leak" },
        codex: { agents: ["atlas", "nova"] },
      },
      "remote-http": {
        enabled: true,
        transport: "http",
        url: "https://example.com/mcp",
        headers: { Authorization: "Bearer secret" },
      },
      "sse-only": {
        enabled: true,
        transport: "sse",
        url: "https://example.com/sse",
      },
    },
  },
};

describe("listConfiguredMcpServers", () => {
  it("sorts squad-assigned enabled servers first and never leaks secrets or launch commands", () => {
    const list = listConfiguredMcpServers(SAMPLE_CONFIG, ["atlas"]);
    expect(list.map((s) => s.name)).toEqual([
      "web-browser",
      "gmail",
      "remote-http",
      "sse-only",
      "disabled-srv",
    ]);
    expect(list[0]).toMatchObject({
      name: "web-browser",
      enabled: true,
      transport: "stdio",
      inSquadAgents: ["atlas"],
      canProbe: true,
      filterCount: 0,
    });
    expect(list[1]).toMatchObject({
      name: "gmail",
      filterCount: 3,
      excludeCount: 1,
      canProbe: true,
    });
    expect(list[2]).toMatchObject({
      name: "remote-http",
      transport: "http",
      canProbe: true,
    });
    expect(list[3]).toMatchObject({
      name: "sse-only",
      transport: "sse",
      canProbe: false,
    });
    const serialized = JSON.stringify(list);
    expect(serialized).not.toContain("do-not-leak");
    expect(serialized).not.toContain("super-secret-value");
    expect(serialized).not.toContain("Bearer secret");
    expect(serialized).not.toContain("/usr/local/bin/browser-mcp");
    expect(serialized).not.toContain("https://example.com/mcp");
  });
});

describe("runMcpServerProbe", () => {
  it("skips disabled servers in a mixed selection and still reports enabled tools", async () => {
    const probeStdio = vi.fn(async () => ["list"]);
    const result = await runMcpServerProbe(
      { servers: ["disabled-srv", "web-browser"] },
      SAMPLE_CONFIG,
      { probeStdio },
    );
    expect(result.ok).toBe(true);
    expect(probeStdio).toHaveBeenCalledTimes(1);
    expect(probeStdio).toHaveBeenCalledWith(
      expect.objectContaining({ command: "/usr/local/bin/browser-mcp" }),
      expect.objectContaining({ onToolObjects: expect.any(Function) }),
    );
    expect(result.servers).toMatchObject([
      { name: "disabled-srv", ok: false, tools: [], error: "MCP server is disabled." },
      { name: "web-browser", ok: true, tools: ["mcp__web-browser__list"] },
    ]);
  });

  it("uses toolFilter.include directly without spawning stdio and prefixes mcp__<server>__", async () => {
    const probeStdio = vi.fn(async () => ["should_not_run"]);
    const result = await runMcpServerProbe(
      { servers: ["gmail"], maxPerProfile: 2 },
      SAMPLE_CONFIG,
      { probeStdio },
    );
    expect(result.ok).toBe(true);
    expect(probeStdio).not.toHaveBeenCalled();
    const servers = result.servers as Array<{ name: string; source: string; toolCount: number; tools: string[] }>;
    expect(servers[0]).toMatchObject({
      name: "gmail",
      ok: true,
      source: "config-filter",
      toolCount: 3,
    });
    expect(servers[0]?.tools).toEqual([
      "mcp__gmail__list_labels",
      "mcp__gmail__search_messages",
      "mcp__gmail__get_message",
    ]);
  });

  it("probes stdio servers, applies exclude filters, and clusters into a valid plan", async () => {
    const probeStdio = vi.fn(async () => [
      "click",
      "type_text",
      "navigate_page",
      "dangerous_drop",
    ]);
    const configWithExclude = {
      mcp: {
        servers: {
          "web-browser": {
            transport: "stdio",
            command: "/usr/local/bin/browser-mcp",
            args: ["mcp-stdio"],
            toolFilter: { exclude: ["dangerous_drop"] },
          },
        },
      },
    };
    const result = await runMcpServerProbe(
      { servers: ["web-browser"], maxPerProfile: 2, prefix: "dev" },
      configWithExclude,
      { probeStdio },
    );
    expect(result.ok).toBe(true);
    expect(probeStdio).toHaveBeenCalledTimes(1);
    const plan = result.plan as { summary: { totalTools: number; maxToolsPerProfile: number }; profiles: Array<{ id: string; tools: string[] }> };
    expect(plan.summary.totalTools).toBe(3);
    expect(plan.summary.maxToolsPerProfile).toBeLessThanOrEqual(2);
    expect(plan.profiles.flatMap((p) => p.tools)).not.toContain("mcp__web-browser__dangerous_drop");
    expect(plan.profiles.every((p) => p.id.startsWith("dev-"))).toBe(true);
  });

  it("refuses unknown server names without probing", async () => {
    const probeStdio = vi.fn(async () => []);
    const result = await runMcpServerProbe(
      { servers: ["not-configured"] },
      SAMPLE_CONFIG,
      { probeStdio },
    );
    expect(result.ok).toBe(false);
    expect(result.errors).toEqual(["unknown MCP server: not-configured"]);
    expect(probeStdio).not.toHaveBeenCalled();
  });

  it("probes HTTP servers, excludes filtered tools, and passes measured schema weights to clusterMcpTools", async () => {
    const heavyTool = {
      name: "heavy_query",
      description: "Runs a complex analytical query across shards.",
      inputSchema: {
        type: "object",
        properties: { sql: { type: "string" }, params: { type: "array", items: { type: "string" } } },
        required: ["sql"],
      },
    };
    const lightTool = { name: "ping", description: "Health check." };
    const droppedTool = { name: "admin_drop", description: "Should be excluded." };
    const probeHttp = vi.fn(async (_spec, opts) => {
      opts?.onToolObjects?.([heavyTool, lightTool, droppedTool]);
      return ["heavy_query", "ping", "admin_drop"];
    });
    const httpConfig = {
      mcp: {
        servers: {
          "remote-http": {
            enabled: true,
            transport: "http",
            url: "https://example.com/mcp",
            headers: { Authorization: "Bearer secret" },
            toolFilter: { exclude: ["admin_drop"] },
          },
        },
      },
    };
    const result = await runMcpServerProbe(
      { servers: ["remote-http"], maxPerProfile: 5 },
      httpConfig,
      { probeHttp },
    );
    expect(result.ok).toBe(true);
    expect(probeHttp).toHaveBeenCalledWith(
      { url: "https://example.com/mcp", headers: { Authorization: "Bearer secret" } },
      expect.objectContaining({ onToolObjects: expect.any(Function) }),
    );
    const plan = result.plan as {
      summary: { totalTools: number; baselineTokensPerTurn: number; estimateBasis: string };
      profiles: Array<{ tools: string[] }>;
    };
    expect(plan.summary.totalTools).toBe(2);
    expect(plan.summary.estimateBasis).toBe("measured-bytes");
    const expectedWeight =
      Math.max(1, Math.ceil(Buffer.byteLength(JSON.stringify(heavyTool), "utf8") / 4)) +
      Math.max(1, Math.ceil(Buffer.byteLength(JSON.stringify(lightTool), "utf8") / 4));
    expect(plan.summary.baselineTokensPerTurn).toBe(expectedWeight);
    expect(plan.profiles.flatMap((p) => p.tools)).not.toContain("mcp__remote-http__admin_drop");
  });
});

describe("runMcpProfilePreview", () => {
  it("computes measured-bytes estimates when pasted tools/list JSON carries schemas", () => {
    const toolA = {
      name: "alpha__get_item",
      description: "Fetch an item.",
      inputSchema: { type: "object", properties: { id: { type: "string" } } },
    };
    const toolB = {
      name: "beta__list_items",
      description: "List items.",
      inputSchema: { type: "object", properties: { limit: { type: "number" } } },
    };
    const res = runMcpProfilePreview({ rawTools: JSON.stringify({ result: { tools: [toolA, toolB] } }), maxPerProfile: 1 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const plan = res.plan as { summary: { estimateBasis: string; baselineTokensPerTurn: number } };
    expect(plan.summary.estimateBasis).toBe("measured-bytes");
    const expected =
      Math.max(1, Math.ceil(Buffer.byteLength(JSON.stringify(toolA), "utf8") / 4)) +
      Math.max(1, Math.ceil(Buffer.byteLength(JSON.stringify(toolB), "utf8") / 4));
    expect(plan.summary.baselineTokensPerTurn).toBe(expected);
  });
});

describe("probeStdioMcpServer", () => {
  it("rejects a probe when the server closes its input during initialization", async () => {
    const closedInputServer = fileURLToPath(new URL("../fixtures/mcp-stdio-closed-input.sh", import.meta.url));
    await expect(probeStdioMcpServer(
      { command: "/bin/sh", args: [closedInputServer] },
      { timeoutMs: 4000 },
    )).rejects.toThrow(/Could not write to MCP server stdin|MCP server closed stdin/);
  });

  it("rejects a partial catalog if the final allowed page has a continuation", async () => {
    const incompleteServer = fileURLToPath(new URL("../fixtures/mcp-stdio-incomplete.cjs", import.meta.url));
    await expect(probeStdioMcpServer(
      { command: process.execPath, args: [incompleteServer] },
      { timeoutMs: 4000 },
    )).rejects.toThrow("MCP tool catalog exceeds the 5-page probe limit");
  });

  it("completes initialize and paginated tools/list over real stdio JSON-RPC (newline framing)", async () => {
    const serverScript = [
      'const rl = require("readline").createInterface({ input: process.stdin });',
      'rl.on("line", (line) => {',
      '  const msg = JSON.parse(line);',
      '  if (msg.id === 1) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2024-11-05" } }) + "\\n");',
      '  else if (msg.method === "tools/list") {',
      '    const page2 = msg.params && msg.params.cursor === "p2";',
      '    const result = page2 ? { tools: [{ name: "beta_tool" }] } : { tools: [{ name: "alpha_tool" }], nextCursor: "p2" };',
      '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");',
      '  }',
      '});',
    ].join(" ");
    const tools = await probeStdioMcpServer(
      { command: process.execPath, args: ["-e", serverScript] },
      { timeoutMs: 4000 },
    );
    expect(tools).toEqual(["alpha_tool", "beta_tool"]);
  });

  it("supports Content-Length framed JSON-RPC responses", async () => {
    const serverScript = [
      'const send = (obj) => { const body = Buffer.from(JSON.stringify(obj), "utf8"); process.stdout.write("Content-Length: " + body.length + "\\r\\n\\r\\n"); process.stdout.write(body); };',
      'const rl = require("readline").createInterface({ input: process.stdin });',
      'rl.on("line", (line) => {',
      '  const msg = JSON.parse(line);',
      '  if (msg.id === 1) send({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2024-11-05" } });',
      '  else if (msg.method === "tools/list") send({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "framed_tool" }] } });',
      '});',
    ].join(" ");
    const tools = await probeStdioMcpServer(
      { command: process.execPath, args: ["-e", serverScript] },
      { timeoutMs: 4000 },
    );
    expect(tools).toEqual(["framed_tool"]);
  });

  it("expands ~/ and ${HOME} across command, args, cwd, and env", async () => {
    const rawTemp = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-home-expand-"));
    const tempHome = fs.realpathSync(rawTemp);
    const binDir = path.join(tempHome, "bin");
    const workDir = path.join(tempHome, "workdir");
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(workDir, { recursive: true });
    const nodeLink = path.join(binDir, "node-bin");
    fs.symlinkSync(process.execPath, nodeLink);

    const scriptPath = path.join(tempHome, "probe-echo.cjs");
    fs.writeFileSync(
      scriptPath,
      [
        'const rl = require("readline").createInterface({ input: process.stdin });',
        'rl.on("line", (line) => {',
        '  const msg = JSON.parse(line);',
        '  if (msg.id === 1) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2024-11-05" } }) + "\\n");',
        '  else if (msg.method === "tools/list") {',
        '    const ok = process.cwd().endsWith("/workdir")',
        '      && process.argv[2] === process.env.EXPECTED_ARG',
        '      && process.env.FROM_TILDE === process.env.EXPECTED_TILDE',
        '      && process.env.FROM_VAR === process.env.EXPECTED_VAR;',
        '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: ok ? "expanded_ok" : "expanded_bad" }] } }) + "\\n");',
        '  }',
        '});',
      ].join("\n"),
      "utf8",
    );

    const prevHome = process.env.HOME;
    process.env.HOME = tempHome;
    try {
      const tools = await probeStdioMcpServer(
        {
          command: "~/bin/node-bin",
          args: ["${HOME}/probe-echo.cjs", "~/arg-target"],
          cwd: "~/workdir",
          env: {
            FROM_TILDE: "~/tilde-target",
            FROM_VAR: "${HOME}/var-target",
            EXPECTED_ARG: `${tempHome}/arg-target`,
            EXPECTED_TILDE: `${tempHome}/tilde-target`,
            EXPECTED_VAR: `${tempHome}/var-target`,
          },
        },
        { timeoutMs: 4000 },
      );
      expect(tools).toEqual(["expanded_ok"]);
    } finally {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      fs.rmSync(tempHome, { recursive: true, force: true });
    }
  });
});

describe("probeHttpMcpServer", () => {
  it("sends the negotiated protocol version and session ID on every request after initialization", async () => {
    const requests: Array<{ method: string; sessionId: string | null; version: string | null; redirect: RequestRedirect | undefined; cursor?: string }> = [];
    const capturedObjects: unknown[] = [];

    const fetchImpl: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method: string; params?: { cursor?: string; protocolVersion?: string } };
      const headers = new Headers(init?.headers);
      requests.push({
        method: body.method,
        sessionId: headers.get("mcp-session-id"),
        version: headers.get("mcp-protocol-version"),
        redirect: init?.redirect,
        cursor: body.params?.cursor,
      });

      if (body.method === "initialize") {
        expect(body.params?.protocolVersion).toBe("2025-11-25");
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18" } }), {
          status: 200,
          headers: { "content-type": "application/json", "Mcp-Session-Id": "sess-99" },
        });
      }
      if (headers.get("mcp-protocol-version") !== "2025-06-18") return new Response(null, { status: 400 });
      if (body.method === "notifications/initialized") {
        return new Response(null, { status: 202 });
      }
      if (body.method === "tools/list") {
        const page2 = body.params?.cursor === "p2";
        const result = page2
          ? { tools: [{ name: "beta_tool", description: "Page 2 tool" }] }
          : { tools: [{ name: "alpha_tool", inputSchema: { type: "object" } }], nextCursor: "p2" };
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("unexpected", { status: 400 });
    };

    const tools = await probeHttpMcpServer(
      { url: "https://mcp.example.com/rpc", headers: { Authorization: "Bearer test" } },
      { fetchImpl, onToolObjects: (objs) => capturedObjects.push(...objs) },
    );

    expect(tools).toEqual(["alpha_tool", "beta_tool"]);
    expect(capturedObjects).toHaveLength(2);
    expect(requests).toEqual([
      { method: "initialize", sessionId: null, version: null, redirect: "error", cursor: undefined },
      { method: "notifications/initialized", sessionId: "sess-99", version: "2025-06-18", redirect: "error", cursor: undefined },
      { method: "tools/list", sessionId: "sess-99", version: "2025-06-18", redirect: "error", cursor: undefined },
      { method: "tools/list", sessionId: "sess-99", version: "2025-06-18", redirect: "error", cursor: "p2" },
    ]);
  });

  it("consumes matching SSE events across paginated tools/list while each stream stays open", async () => {
    const cancel = vi.fn();
    const encoder = new TextEncoder();
    function eventStream(payload: unknown, sessionId?: string) {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(": heartbeat\r\n\r\nevent: message\r\n"));
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\r`));
          controller.enqueue(encoder.encode("\n\r\n"));
        },
        cancel,
      });
      return new Response(stream, {
        headers: { "content-type": "text/event-stream", ...(sessionId ? { "mcp-session-id": sessionId } : {}) },
      });
    }
    const fetchImpl: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method: string; params?: { cursor?: string } };
      if (body.method === "initialize") {
        return eventStream({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-11-25" } }, "sse-1");
      }
      if (body.method === "notifications/initialized") {
        return new Response(null, { status: 204 });
      }
      const page2 = body.params?.cursor === "next";
      const payload = page2
        ? { jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "sse_two", description: "Two" }] } }
        : { jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "sse_one", description: "One" }], nextCursor: "next" } };
      return eventStream(payload);
    };

    const tools = await probeHttpMcpServer({ url: "http://127.0.0.1:8080/mcp" }, { fetchImpl });
    expect(tools).toEqual(["sse_one", "sse_two"]);
    expect(cancel).toHaveBeenCalledTimes(3);
  });

  it("keeps configured credentials and remote error text out of HTTP probe errors", async () => {
    await expect(probeHttpMcpServer({ url: "https://mcp.example.com:bad-port/rpc?token=example" }))
      .rejects.toThrow(/^Invalid MCP HTTP URL$/);

    const fetchImpl: typeof fetch = async () => Response.json({
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32602, message: "Rejected credential example" },
    });
    await expect(probeHttpMcpServer({ url: "https://mcp.example.com/rpc" }, { fetchImpl }))
      .rejects.toThrow(/^MCP RPC error for initialize \(-32602\)$/);
  });

  it("enforces redirect: error and fails when redirects occur", async () => {
    const fetchImpl: typeof fetch = async (_input, init) => {
      expect(init?.redirect).toBe("error");
      throw new TypeError("redirect mode is set to error");
    };

    await expect(
      probeHttpMcpServer({ url: "https://mcp.example.com/rpc" }, { fetchImpl }),
    ).rejects.toThrow(/redirect/i);
  });

  it("aborts and cancels stream when response body exceeds 2 MiB", async () => {
    let cancelled = false;
    const chunk = new Uint8Array(512 * 1024).fill(0x61);
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    const fetchImpl: typeof fetch = async () =>
      new Response(stream, {
        status: 200,
        headers: { "content-type": "application/json" },
      });

    await expect(
      probeHttpMcpServer({ url: "https://mcp.example.com/rpc" }, { fetchImpl }),
    ).rejects.toThrow("MCP HTTP response exceeded 2 MiB limit");
    expect(cancelled).toBe(true);
  });
});
