import { describe, expect, it, vi } from "vitest";
import { fileURLToPath } from "node:url";
import {
  listConfiguredMcpServers,
  probeStdioMcpServer,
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
        codex: { agents: ["margaret"] },
      },
      "bobby-browser": {
        enabled: true,
        transport: "stdio",
        command: "/usr/local/bin/bobby",
        args: ["mcp-stdio"],
        env: { API_KEY: "do-not-leak" },
        codex: { agents: ["bobby-digital", "machine"] },
      },
      "remote-http": {
        enabled: true,
        transport: "http",
        url: "https://example.com/mcp",
        headers: { Authorization: "Bearer secret" },
      },
    },
  },
};

describe("listConfiguredMcpServers", () => {
  it("sorts squad-assigned enabled servers first and never leaks secrets or launch commands", () => {
    const list = listConfiguredMcpServers(SAMPLE_CONFIG, ["bobby-digital"]);
    expect(list.map((s) => s.name)).toEqual([
      "bobby-browser",
      "gmail",
      "remote-http",
      "disabled-srv",
    ]);
    expect(list[0]).toMatchObject({
      name: "bobby-browser",
      enabled: true,
      transport: "stdio",
      inSquadAgents: ["bobby-digital"],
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
      canProbe: false,
    });
    const serialized = JSON.stringify(list);
    expect(serialized).not.toContain("do-not-leak");
    expect(serialized).not.toContain("super-secret-value");
    expect(serialized).not.toContain("Bearer secret");
    expect(serialized).not.toContain("/usr/local/bin/bobby");
  });
});

describe("runMcpServerProbe", () => {
  it("skips disabled servers in a mixed selection and still reports enabled tools", async () => {
    const probeStdio = vi.fn(async () => ["list"]);
    const result = await runMcpServerProbe(
      { servers: ["disabled-srv", "bobby-browser"] },
      SAMPLE_CONFIG,
      { probeStdio },
    );
    expect(result.ok).toBe(true);
    expect(probeStdio).toHaveBeenCalledTimes(1);
    expect(probeStdio).toHaveBeenCalledWith(expect.objectContaining({ command: "/usr/local/bin/bobby" }));
    expect(result.servers).toMatchObject([
      { name: "disabled-srv", ok: false, tools: [], error: "MCP server is disabled." },
      { name: "bobby-browser", ok: true, tools: ["mcp__bobby-browser__list"] },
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
          "bobby-browser": {
            transport: "stdio",
            command: "/usr/local/bin/bobby",
            args: ["mcp-stdio"],
            toolFilter: { exclude: ["dangerous_drop"] },
          },
        },
      },
    };
    const result = await runMcpServerProbe(
      { servers: ["bobby-browser"], maxPerProfile: 2, prefix: "dev" },
      configWithExclude,
      { probeStdio },
    );
    expect(result.ok).toBe(true);
    expect(probeStdio).toHaveBeenCalledTimes(1);
    const plan = result.plan as { summary: { totalTools: number; maxToolsPerProfile: number }; profiles: Array<{ id: string; tools: string[] }> };
    expect(plan.summary.totalTools).toBe(3);
    expect(plan.summary.maxToolsPerProfile).toBeLessThanOrEqual(2);
    expect(plan.profiles.flatMap((p) => p.tools)).not.toContain("mcp__bobby-browser__dangerous_drop");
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
});
