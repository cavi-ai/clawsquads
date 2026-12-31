// Pure Auto-MCP tool profiler: splits oversized MCP tool catalogs (e.g. 350+ audio/DAW/game tools)
// into domain-grouped <=maxPerProfile tool-scoped ephemeral profiles with token-savings estimates.
import type { ProposalEphemeral } from "../squad/proposals/squad-proposals.js";
import { kebab } from "../values.js";

export type ClusterMcpToolsOptions = {
  /** Maximum number of tools placed in any single profile. Default 20. */
  maxPerProfile?: number;
  /** Maximum total profiles. Refuses catalogs that cannot fit both limits. */
  maxProfiles?: number;
  /** Estimated prompt tokens consumed per tool schema declaration per turn. Default 180. */
  tokensPerTool?: number;
  /** Measured per-tool prompt token weights keyed by tool name. */
  toolTokenWeights?: Readonly<Record<string, number>>;
  /** Optional prefix prepended to generated profile ids. */
  prefix?: string;
};

export type McpProfileSuggestion = {
  id: string;
  server: string;
  domain: string;
  purpose: string;
  tools: string[];
  allowPatterns: string[];
  toolCount: number;
};

export type McpProfilerSummary = {
  totalTools: number;
  profileCount: number;
  maxToolsPerProfile: number;
  baselineTokensPerTurn: number;
  peakProfileTokensPerTurn: number;
  estimatedTokensSavedPerTurn: number;
  reductionPct: number;
  estimateBasis: "measured-bytes" | "heuristic-180";
};

export type McpProfilePlan = {
  profiles: McpProfileSuggestion[];
  summary: McpProfilerSummary;
};

const DEFAULT_MAX_PER_PROFILE = 20;
export const DEFAULT_TOKENS_PER_TOOL = 180;
const MAX_ID_LENGTH = 48;
export const MAX_PROFILE_TOOLS = 100;

const LEADING_ACTION_VERBS = new Set([
  "get", "list", "set", "create", "edit", "plan", "apply", "delete", "remove", "add", "update",
  "inspect", "read", "write", "run", "start", "stop", "analyze", "capture", "duplicate", "finish",
  "load", "recall", "rename", "save", "search", "export", "import", "check", "find", "open",
  "close", "copy", "move", "show", "toggle", "clear", "reset", "build", "render", "correct",
  "cancel", "bounce", "crop", "group", "ungroup", "arm", "disarm", "mute", "unmute", "solo",
  "unsolo", "bypass", "freeze", "flatten", "launch", "fire", "trigger", "record", "play", "pause",
  "resume", "describe", "preview", "select", "sync", "refresh", "verify", "validate", "resolve",
  "compute", "format", "convert", "generate", "make", "fetch", "send", "post", "put", "patch",
  "insert", "replace", "split", "merge", "join", "stitch", "reverse", "quantize", "transpose",
  "humanize", "adjust", "change", "configure", "enable", "disable", "prepare", "assign", "cast",
  "speak", "place", "pose", "perform", "pin", "refit", "scan", "approve", "lock", "unlock",
  "count", "compare", "probe", "test", "dump", "print", "emit", "register", "unregister",
  "install", "uninstall", "raise", "focus", "restore", "revert", "undo", "redo", "scale", "shift",
  "nudge", "trim", "slice", "chop", "resample", "warp", "monitor", "route", "unroute", "connect",
  "disconnect", "link", "unlink", "attach", "detach", "bind", "unbind", "map", "unmap", "clone",
  "fork", "archive", "publish", "submit", "withdraw", "abort", "retry", "poll", "wait", "watch",
  "query", "filter", "sort", "rank", "score", "tag", "label", "mark", "unmark", "flag", "claim",
  "release", "renew", "continue", "abandon", "begin", "end", "setup", "init", "closeout",
  "simplify", "transform", "evaluate", "detect", "extract", "collect", "browse", "audition",
  "ensure", "normalize", "pan", "fade", "quantise", "recolor", "color", "name", "reorder",
  "activate", "deactivate", "expand", "collapse", "hold", "jump", "seek", "scrub", "repeat",
  "loop", "unloop", "zoom", "scroll", "fit", "align", "center", "bake", "pack", "unpack",
  "compile", "lint", "fix", "audit", "report", "summarize", "explain", "suggest", "recommend",
  "propose", "switch", "swap", "promote", "demote", "prune", "clean", "sweep", "ensure",
  "handle", "process", "execute", "invoke", "call", "request", "ask", "answer", "reply",
  "comment", "note", "log", "flush", "drain", "keep", "drop", "skip", "hide", "unhide",
  "show", "pin", "unpin", "extend", "shorten", "lengthen", "stretch", "compress", "expand",
  "double", "halve", "invert", "randomize", "spread", "stack", "unstack", "flatten", "step",
]);

const DOMAIN_STOPWORDS = new Set([
  "a", "an", "the", "to", "from", "in", "on", "of", "by", "for", "with", "into", "out",
  "all", "one", "live", "current", "active", "selected", "extended", "state", "status",
  "context", "info", "metadata", "data", "details", "new", "existing", "single", "multi",
  "auto", "batch", "operation", "control",
]);

function slug(raw: string): string {
  return kebab(raw) || "tools";
}

function singularize(token: string): string {
  if (token.length <= 3) return token;
  if (/(?:ss|us|is|os)$/.test(token)) return token;
  if (token.endsWith("ies") && token.length > 4) return `${token.slice(0, -3)}y`;
  if (token.endsWith("buses")) return "bus";
  if (/(?:ches|shes|xes|zes)$/.test(token)) return token.slice(0, -2);
  if (token.endsWith("s") && !token.endsWith("ss")) return token.slice(0, -1);
  return token;
}

function serverInitials(server: string): string {
  const parts = server.split("-").filter(Boolean);
  return parts.length >= 2 ? parts.map((p) => p[0]!).join("") : "";
}

function isRedundantDomain(server: string, domain: string): boolean {
  if (!domain || domain === "general") return true;
  if (domain === server || domain === singularize(server)) return true;
  const initials = serverInitials(server);
  if (initials && domain === initials) return true;
  return false;
}

function extractDomain(server: string, rest: string): string {
  const tokens = rest
    .split(/[_.:/-]+/)
    .map((t) => slug(t))
    .filter((t) => Boolean(t) && t !== "tools");
  if (!tokens.length) return "general";

  const serverParts = new Set(server.split("-").filter(Boolean));
  const initials = serverInitials(server);
  let fallbackSelf: string | undefined;

  for (const token of tokens) {
    if (LEADING_ACTION_VERBS.has(token) || DOMAIN_STOPWORDS.has(token)) continue;
    const sing = singularize(token);
    if (token === server || sing === server || (initials && token === initials) || serverParts.has(token)) {
      fallbackSelf ??= sing;
      continue;
    }
    return sing;
  }
  if (fallbackSelf) return fallbackSelf;
  return "general";
}

function splitTool(name: string): { server: string; domain: string } {
  if (name.startsWith("mcp__")) name = name.slice("mcp__".length);
  const dunder = name.indexOf("__");
  if (dunder > 0) {
    const server = slug(name.slice(0, dunder));
    const rest = name.slice(dunder + 2);
    return { server, domain: extractDomain(server, rest) };
  }
  const dot = name.indexOf(".");
  if (dot > 0) {
    const server = slug(name.slice(0, dot));
    const rest = name.slice(dot + 1);
    return { server, domain: extractDomain(server, rest) };
  }
  const parts = name.split(/[_/-]+/).filter(Boolean);
  if (parts.length >= 2) {
    const server = slug(parts[0]!);
    return { server, domain: extractDomain(server, parts.slice(1).join("_")) };
  }
  return { server: slug(name), domain: "general" };
}

function uniqueId(base: string, used: Set<string>): string {
  const stem = slug(base).slice(0, MAX_ID_LENGTH).replace(/-+$/, "") || "mcp";
  if (!used.has(stem)) {
    used.add(stem);
    return stem;
  }
  for (let n = 2; ; n += 1) {
    const suffix = `-${n}`;
    const candidate = `${stem.slice(0, MAX_ID_LENGTH - suffix.length).replace(/-+$/, "")}${suffix}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
}

function packLabel(domains: readonly string[], server?: string): string {
  const unique = [...new Set(domains.filter((d) => Boolean(d) && (!server || !isRedundantDomain(server, d))))];
  if (!unique.length) return "misc";
  if (unique.length === 1) return unique[0]!;
  if (unique.length <= 3) {
    const joined = unique.join("-");
    if (joined.length <= 28) return joined;
  }
  return "misc";
}

function formatBaseId(idPrefix: string, server: string, domainLabel: string, singleBucket: boolean): string {
  if (singleBucket || isRedundantDomain(server, domainLabel)) {
    return `${idPrefix}${server}`;
  }
  return `${idPrefix}${server}-${domainLabel}`;
}

function mergeTwoProfiles(a: McpProfileSuggestion, b: McpProfileSuggestion): McpProfileSuggestion {
  const tools = [...new Set([...a.tools, ...b.tools])].sort();
  const sameServer = a.server === b.server;
  const server = sameServer ? a.server : a.server.split("+").concat(b.server.split("+")).filter((v, i, arr) => arr.indexOf(v) === i).sort().join("+");
  const domainParts = [...new Set([...a.domain.split("-"), ...b.domain.split("-")].filter((d) => d && d !== "misc" && d !== "general"))].sort();
  const domain = domainParts.length && domainParts.length <= 3 && domainParts.join("-").length <= 24 ? domainParts.join("-") : "misc";
  const purpose = sameServer
    ? `Scoped ${a.server} MCP profile for ${domain} (${tools.length} tools).`.slice(0, 280)
    : `Scoped MCP profile combining ${server.replace(/\+/g, ", ")} (${tools.length} tools).`.slice(0, 280);
  return {
    id: sameServer ? `${a.server}-${domain}` : `${a.server.split("+")[0]}-${b.server.split("+")[0]}`,
    server,
    domain,
    purpose,
    tools,
    allowPatterns: tools,
    toolCount: tools.length,
  };
}

/** Splits domain buckets only when whole-bucket packing cannot meet the cap. */
function repackProfiles(profiles: McpProfileSuggestion[], maxPerProfile: number): McpProfileSuggestion[] {
  const ordered = [...profiles].sort((a, b) => a.server.localeCompare(b.server) || a.domain.localeCompare(b.domain));
  const packed: McpProfileSuggestion[] = [];
  for (const profile of ordered) {
    let offset = 0;
    while (offset < profile.toolCount) {
      const last = packed.at(-1);
      const remaining = last && last.toolCount < maxPerProfile ? maxPerProfile - last.toolCount : 0;
      const tools = profile.tools.slice(offset, offset + (remaining || maxPerProfile));
      const part = {
        ...profile,
        purpose: `Scoped ${profile.server} MCP profile for ${profile.domain} (${tools.length} tools).`.slice(0, 280),
        tools,
        allowPatterns: [...tools],
        toolCount: tools.length,
      };
      if (last && remaining) packed[packed.length - 1] = mergeTwoProfiles(last, part);
      else packed.push(part);
      offset += tools.length;
    }
  }
  return packed;
}

function compactProfiles(
  profiles: McpProfileSuggestion[],
  maxPerProfile: number,
  maxProfiles: number,
  idPrefix: string,
): McpProfileSuggestion[] {
  let working: McpProfileSuggestion[] = [];
  for (const profile of [...profiles].sort((a, b) => b.toolCount - a.toolCount)) {
    const fits = (bucket: McpProfileSuggestion) => bucket.toolCount + profile.toolCount <= maxPerProfile;
    const sameServer = working.findIndex((bucket) => bucket.server === profile.server && fits(bucket));
    const index = sameServer >= 0 ? sameServer : working.findIndex(fits);
    if (index >= 0) {
      working[index] = mergeTwoProfiles(working[index]!, profile);
    } else if (working.length < maxProfiles) {
      working.push(profile);
    } else {
      working = repackProfiles(profiles, maxPerProfile);
      break;
    }
  }

  // Re-assign deterministic, collision-free ids after merging
  const countsByServer = new Map<string, number>();
  for (const p of working) {
    countsByServer.set(p.server, (countsByServer.get(p.server) ?? 0) + 1);
  }
  const usedIds = new Set<string>();
  return working.map((p) => {
    const serverKey = p.server.includes("+") ? p.server.split("+")[0]! : p.server;
    const single = (countsByServer.get(p.server) ?? 0) === 1;
    const base = p.server.includes("+")
      ? `${idPrefix}${p.server.split("+").slice(0, 2).join("-")}`
      : formatBaseId(idPrefix, serverKey, p.domain, single);
    return {
      ...p,
      id: uniqueId(base, usedIds),
    };
  });
}

function unwrapMcpToolsList(raw: unknown): unknown[] {
  let value: unknown = raw;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed || (!trimmed.startsWith("[") && !trimmed.startsWith("{"))) return [];
    try {
      value = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }
  if (value && typeof value === "object" && !Array.isArray(value) && "result" in value) {
    value = (value as { result?: unknown }).result;
  }
  if (value && typeof value === "object" && !Array.isArray(value) && "tools" in value) {
    value = (value as { tools?: unknown }).tools;
  }
  return Array.isArray(value) ? value : [];
}

/** Estimates per-tool prompt token cost from serialized UTF-8 schema bytes when tool objects carry metadata beyond `name`. */
export function measureMcpToolSchemaTokens(raw: unknown, prefixServer?: string): Record<string, number> {
  const items = unwrapMcpToolsList(raw);
  const out: Record<string, number> = {};
  const server = typeof prefixServer === "string" && prefixServer.trim() ? prefixServer.trim() : undefined;
  for (const item of items) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const toolObj = item as Record<string, unknown>;
    const rawName = typeof toolObj.name === "string" ? toolObj.name.trim() : "";
    if (!rawName) continue;
    const hasSchemaOrMeta = Object.keys(toolObj).some((key) => key !== "name" && toolObj[key] !== undefined);
    if (!hasSchemaOrMeta) continue;
    const key = server ? (rawName.startsWith("mcp__") ? rawName : `mcp__${server}__${rawName}`) : rawName;
    const bytes = Buffer.byteLength(JSON.stringify(toolObj), "utf8");
    out[key] = Math.max(1, Math.ceil(bytes / 4));
  }
  return out;
}

function computeProfilerSummary(
  uniqueTools: readonly string[],
  profiles: readonly McpProfileSuggestion[],
  tokensPerTool: number,
  useMeasuredWeights: boolean,
  toolTokenWeights?: Readonly<Record<string, number>>,
): McpProfilerSummary {
  const maxToolsPerProfile = Math.max(...profiles.map((p) => p.toolCount));
  const costOf = (tool: string): number => {
    const w = toolTokenWeights?.[tool];
    return typeof w === "number" && Number.isFinite(w) && w > 0 ? Math.max(1, Math.round(w)) : DEFAULT_TOKENS_PER_TOOL;
  };
  const baselineTokensPerTurn = useMeasuredWeights
    ? uniqueTools.reduce((sum, tool) => sum + costOf(tool), 0)
    : uniqueTools.length * tokensPerTool;
  const peakProfileTokensPerTurn = useMeasuredWeights
    ? Math.max(...profiles.map((p) => p.tools.reduce((sum, tool) => sum + costOf(tool), 0)))
    : maxToolsPerProfile * tokensPerTool;
  const estimatedTokensSavedPerTurn = Math.max(0, baselineTokensPerTurn - peakProfileTokensPerTurn);
  const reductionPct =
    baselineTokensPerTurn > 0
      ? Math.round((estimatedTokensSavedPerTurn / baselineTokensPerTurn) * 1000) / 10
      : 0;
  return {
    totalTools: uniqueTools.length,
    profileCount: profiles.length,
    maxToolsPerProfile,
    baselineTokensPerTurn,
    peakProfileTokensPerTurn,
    estimatedTokensSavedPerTurn,
    reductionPct,
    estimateBasis: useMeasuredWeights ? "measured-bytes" : "heuristic-180",
  };
}

/**
 * Deterministically partitions a large list of MCP tool names into focused domain profiles of at most
 * `maxPerProfile` tools each, guaranteeing zero dropped tools and estimating per-turn token savings.
 */
export function clusterMcpTools(
  toolNames: readonly string[],
  options: ClusterMcpToolsOptions = {},
): McpProfilePlan {
  const maxPerProfile = options.maxPerProfile ?? DEFAULT_MAX_PER_PROFILE;
  if (!Number.isInteger(maxPerProfile) || maxPerProfile < 1 || maxPerProfile > MAX_PROFILE_TOOLS) {
    throw new Error(`maxPerProfile must be an integer from 1 to ${MAX_PROFILE_TOOLS}`);
  }
  if (options.maxProfiles !== undefined && (!Number.isSafeInteger(options.maxProfiles) || options.maxProfiles < 1)) {
    throw new Error("maxProfiles must be a positive integer");
  }
  const tokensPerTool = Math.max(1, Math.floor(options.tokensPerTool ?? DEFAULT_TOKENS_PER_TOOL));
  const idPrefix = options.prefix ? `${slug(options.prefix)}-` : "";

  const uniqueTools = [...new Set(toolNames.map((t) => t.trim()).filter(Boolean))].sort();
  if (uniqueTools.some((tool) => !/^[a-zA-Z0-9_.:/-]{1,120}$/.test(tool))) {
    throw new Error("Expected individual tool names up to 120 characters.");
  }
  const minimumProfiles = Math.ceil(uniqueTools.length / maxPerProfile);
  if (options.maxProfiles !== undefined && minimumProfiles > options.maxProfiles) {
    throw new Error(`${uniqueTools.length} tools require at least ${minimumProfiles} profiles at ${maxPerProfile} tools per profile. Increase the profile limits or supply a smaller catalog.`);
  }
  if (!uniqueTools.length) {
    return {
      profiles: [],
      summary: {
        totalTools: 0,
        profileCount: 0,
        maxToolsPerProfile: 0,
        baselineTokensPerTurn: 0,
        peakProfileTokensPerTurn: 0,
        estimatedTokensSavedPerTurn: 0,
        reductionPct: 0,
        estimateBasis: "heuristic-180",
      },
    };
  }

  // Group by server -> domain
  const byServer = new Map<string, Map<string, string[]>>();
  for (const tool of uniqueTools) {
    const { server, domain } = splitTool(tool);
    let domains = byServer.get(server);
    if (!domains) {
      domains = new Map<string, string[]>();
      byServer.set(server, domains);
    }
    let list = domains.get(domain);
    if (!list) {
      list = [];
      domains.set(domain, list);
    }
    list.push(tool);
  }

  const usedIds = new Set<string>();
  let profiles: McpProfileSuggestion[] = [];

  for (const server of [...byServer.keys()].sort()) {
    const domains = byServer.get(server)!;
    const large: Array<{ domain: string; tools: string[] }> = [];
    const small: Array<{ domain: string; tools: string[] }> = [];
    for (const domain of [...domains.keys()].sort()) {
      const tools = domains.get(domain)!;
      if (tools.length >= Math.max(3, Math.floor(maxPerProfile / 4))) {
        large.push({ domain, tools });
      } else {
        small.push({ domain, tools });
      }
    }

    const serverBuckets: Array<{ domainLabel: string; tools: string[] }> = [];
    const queueChunks = (domainLabel: string, tools: string[]) => {
      const sorted = [...tools].sort();
      const parts = Math.ceil(sorted.length / maxPerProfile);
      for (let idx = 0; idx < parts; idx += 1) {
        serverBuckets.push({
          domainLabel,
          tools: sorted.slice(idx * maxPerProfile, (idx + 1) * maxPerProfile),
        });
      }
    };

    for (const entry of large) queueChunks(entry.domain, entry.tools);

    // Pack small sibling domains within the same server into <=maxPerProfile buckets
    let currentTools: string[] = [];
    let currentDomains: string[] = [];
    const flushSmall = () => {
      if (!currentTools.length) return;
      queueChunks(packLabel(currentDomains, server), currentTools);
      currentTools = [];
      currentDomains = [];
    };
    for (const entry of small) {
      if (currentTools.length && currentTools.length + entry.tools.length > maxPerProfile) {
        flushSmall();
      }
      currentTools.push(...entry.tools);
      if (!currentDomains.includes(entry.domain)) currentDomains.push(entry.domain);
    }
    flushSmall();

    const singleBucket = serverBuckets.length === 1;
    const domainCounts = new Map<string, number>();
    for (const b of serverBuckets) {
      domainCounts.set(b.domainLabel, (domainCounts.get(b.domainLabel) ?? 0) + 1);
    }
    const domainSeen = new Map<string, number>();
    for (const b of serverBuckets) {
      const total = domainCounts.get(b.domainLabel) ?? 1;
      const seen = (domainSeen.get(b.domainLabel) ?? 0) + 1;
      domainSeen.set(b.domainLabel, seen);
      const suffix = total > 1 ? `-${seen}` : "";
      const base = `${formatBaseId(idPrefix, server, b.domainLabel, singleBucket)}${suffix}`;
      const id = uniqueId(base, usedIds);
      profiles.push({
        id,
        server,
        domain: b.domainLabel,
        purpose: `Scoped ${server} MCP profile for ${b.domainLabel} (${b.tools.length} tools).`.slice(0, 280),
        tools: b.tools,
        allowPatterns: [...b.tools],
        toolCount: b.tools.length,
      });
    }
  }

  if (options.maxProfiles !== undefined && profiles.length > options.maxProfiles) {
    profiles = compactProfiles(profiles, maxPerProfile, options.maxProfiles, idPrefix);
  }

  const weights = options.toolTokenWeights;
  const useMeasuredWeights =
    options.tokensPerTool === undefined &&
    Boolean(
      weights &&
        uniqueTools.some(
          (tool) =>
            Object.prototype.hasOwnProperty.call(weights, tool) &&
            typeof weights[tool] === "number" &&
            Number.isFinite(weights[tool]) &&
            weights[tool]! > 0,
        ),
    );

  return {
    profiles,
    summary: computeProfilerSummary(uniqueTools, profiles, tokensPerTool, useMeasuredWeights, weights),
  };
}

/** Converts profiled MCP suggestions into `squad_propose` ephemeral entries. */
export function toProposalEphemerals(
  suggestions: readonly McpProfileSuggestion[],
  options: { model?: string; modelWhy?: string } = {},
): ProposalEphemeral[] {
  return suggestions.map((s) => ({
    id: s.id,
    purpose: s.purpose,
    ...(options.model ? { model: options.model } : {}),
    ...(options.modelWhy ? { modelWhy: options.modelWhy } : {}),
    tools: { allow: [...s.allowPatterns] },
    why: `Auto-split ${s.server}/${s.domain} (${s.toolCount} tools) to avoid overloading one agent.`.slice(0, 400),
  }));
}

export type FanoutCostProof = {
  fanoutAgents: number;
  turnsPerAgent: number;
  totalTools: number;
  profileToolCounts: number[];
  tokensPerTool: number;
  withoutClawSquadsTokens: number;
  withClawSquadsTokens: number;
  savedTokens: number;
  reductionPct: number;
  estUsdWithout: number;
  estUsdWith: number;
  estUsdSaved: number;
};

/** Deterministic token/cost comparison: un-scoped fanout vs lean scoped ClawSquads profiles. */
export function computeFanoutCostProof(input: {
  totalTools: number;
  profileToolCounts: readonly number[];
  fanoutAgents?: number;
  turnsPerAgent?: number;
  tokensPerTool?: number;
  contextTokensPerTurn?: number;
  usdPerMillionInputTokens?: number;
}): FanoutCostProof {
  const fanoutAgents = Math.max(1, Math.round(input.fanoutAgents ?? 3));
  const turnsPerAgent = Math.max(1, Math.round(input.turnsPerAgent ?? 6));
  const tokensPerTool = Math.max(1, Math.round(input.tokensPerTool ?? DEFAULT_TOKENS_PER_TOOL));
  const contextTokensPerTurn = Math.max(0, Math.round(input.contextTokensPerTurn ?? 1800));
  const usdPerMillion = input.usdPerMillionInputTokens ?? 3;
  const totalTools = Math.max(0, Math.round(input.totalTools));

  const sorted = [...input.profileToolCounts].filter((n) => Number.isFinite(n) && n >= 0).sort((a, b) => a - b).slice(-fanoutAgents);
  const chosen: number[] = [];
  for (let i = 0; i < fanoutAgents; i += 1) {
    chosen.push(sorted.length ? sorted[Math.min(i, sorted.length - 1)]! : totalTools);
  }

  const withoutClawSquadsTokens = fanoutAgents * turnsPerAgent * (totalTools * tokensPerTool + contextTokensPerTurn);
  const withClawSquadsTokens = chosen.reduce(
    (sum, toolCount) => sum + turnsPerAgent * (Math.round(toolCount) * tokensPerTool + contextTokensPerTurn),
    0,
  );
  const savedTokens = Math.max(0, withoutClawSquadsTokens - withClawSquadsTokens);
  const reductionPct =
    withoutClawSquadsTokens > 0 ? Math.round((savedTokens / withoutClawSquadsTokens) * 1000) / 10 : 0;
  const estUsdWithout = Math.round(((withoutClawSquadsTokens / 1_000_000) * usdPerMillion) * 10000) / 10000;
  const estUsdWith = Math.round(((withClawSquadsTokens / 1_000_000) * usdPerMillion) * 10000) / 10000;
  const estUsdSaved = Math.round((estUsdWithout - estUsdWith) * 10000) / 10000;

  return {
    fanoutAgents,
    turnsPerAgent,
    totalTools,
    profileToolCounts: chosen,
    tokensPerTool,
    withoutClawSquadsTokens,
    withClawSquadsTokens,
    savedTokens,
    reductionPct,
    estUsdWithout,
    estUsdWith,
    estUsdSaved,
  };
}
