import { describe, expect, it } from "vitest";
import { parseRawMcpToolInput, runMcpProfilePreview } from "../../../src/actions/mcp-actions.js";
import type { McpProfilePlan } from "../../../src/profiles/mcp-profiler.js";

function sample350Tools(): string[] {
  const domains = [
    ["audio", "track"],
    ["video", "clip"],
    ["image", "frame"],
    ["script", "scene"],
    ["captions", "cue"],
    ["assets", "asset"],
    ["library", "entry"],
    ["publish", "release"],
    ["qa", "check"],
    ["analytics", "metric"],
  ] as const;
  const ops = [
    "list", "get", "create", "update", "delete", "inspect", "validate",
    "export", "import", "preview", "render", "compare", "tag", "search",
    "sync", "verify", "score", "clone", "archive", "restore", "lock",
    "unlock", "batch", "format", "normalize", "analyze", "filter", "sort",
    "trim", "split", "merge", "publish", "schedule", "audit", "report",
  ];
  const out: string[] = [];
  for (const [domain, noun] of domains) {
    for (const op of ops) {
      out.push(`${domain}__${op}_${noun}`);
    }
  }
  return out;
}

describe("parseRawMcpToolInput", () => {
  it("accepts MCP tools/list objects, arrays of objects/strings, and newline/comma text", () => {
    expect(parseRawMcpToolInput(JSON.stringify({ tools: [{ name: "audio__list_track" }, { name: "video__cut_clip" }] }))).toEqual([
      "audio__list_track",
      "video__cut_clip",
    ]);
    expect(parseRawMcpToolInput(JSON.stringify(["assets__find_asset", { name: "qa__run_check" }]))).toEqual([
      "assets__find_asset",
      "qa__run_check",
    ]);
    expect(parseRawMcpToolInput("audio__get_track\nvideo__get_clip, assets__list_asset")).toEqual([
      "audio__get_track",
      "video__get_clip",
      "assets__list_asset",
    ]);
  });

  it("reads full tools/list responses and leaves empty or malformed JSON without tools", () => {
    expect(parseRawMcpToolInput(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools: [{ name: "audio__list_track" }] } })))
      .toEqual(["audio__list_track"]);
    expect(parseRawMcpToolInput('{"tools":[]}')).toEqual([]);
    expect(parseRawMcpToolInput('{"tools":[')).toEqual([]);
  });
});

describe("runMcpProfilePreview", () => {
  it("clusters a 350-tool catalog with zero dropped tools and >80% estimated token reduction", () => {
    const tools = sample350Tools();
    expect(tools).toHaveLength(350);

    const res = runMcpProfilePreview({ rawTools: tools.join("\n"), maxPerProfile: 20, prefix: "studio" });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const plan = res.plan as McpProfilePlan;
    expect(plan.summary.totalTools).toBe(350);
    expect(plan.summary.maxToolsPerProfile).toBeLessThanOrEqual(20);
    expect(plan.summary.reductionPct).toBeGreaterThan(80);
    expect(plan.profiles.every((p) => p.id.startsWith("studio-"))).toBe(true);

    const covered = new Set(plan.profiles.flatMap((p) => p.tools));
    expect(covered.size).toBe(350);
    expect(Array.isArray(res.ephemerals)).toBe(true);
    expect((res.ephemerals as unknown[]).length).toBe(plan.profiles.length);
  });

  it("refuses empty input and out-of-range maxPerProfile", () => {
    expect(runMcpProfilePreview({ rawTools: "   " })).toEqual({
      ok: false,
      errors: ["paste at least one MCP tool name or a JSON tools/list payload"],
    });
    expect(runMcpProfilePreview({ rawTools: "audio__list_track", maxPerProfile: 0 })).toEqual({
      ok: false,
      errors: ["maxPerProfile must be an integer from 1 to 100"],
    });
  });
});
