// Pure read-only panel action: parses a pasted MCP tool list (JSON tools/list object, array of tool
// objects/names, or newline/comma-separated text) and clusters it via clusterMcpTools so the operator
// can preview domain-scoped ephemeral profiles and token savings before adding them through the
// existing nonce-gated manifest route.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { clusterMcpTools, MAX_PROFILE_TOOLS, toProposalEphemerals } from "../profiles/mcp-profiler.js";
import type { PanelActionResult } from "./types.js";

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
  const tools = parseRawMcpToolInput(args.rawTools ?? args.tools);
  if (!tools.length) {
    return { ok: false, errors: ["paste at least one MCP tool name or a JSON tools/list payload"] };
  }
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
  try {
    const plan = clusterMcpTools(tools, {
      maxPerProfile,
      ...(maxProfiles !== undefined ? { maxProfiles } : {}),
      ...(prefix !== undefined ? { prefix } : {}),
    });
    const ephemerals = toProposalEphemerals(plan.profiles);
    return { ok: true, plan, ephemerals };
  } catch (error) {
    return { ok: false, errors: [formatErrorMessage(error)] };
  }
}
