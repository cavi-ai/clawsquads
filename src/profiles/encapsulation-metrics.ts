// Deterministic tool-schema encapsulation benchmark engine.
//
// Measures real serialized UTF-8 JSON bytes for generic public MCP and core agent tool schemas,
// converts bytes to estimated tokens using the documented `Math.ceil(bytes / 4)` formula, and
// compares:
//   (a) 1-agent monolith (full 350-tool MCP catalog + core tools on every turn)
//   (b) unbounded directors + ephemerals (lead omits `tools.allow`, inheriting all 350 MCP tools)
//   (c) encapsulated 3-tier ClawSquads (lean director leads + profiled <=20-tool ephemerals)
//
// Provisioning grants (`MEMBER_GRANTED_TOOLS`, `COORDINATOR_DASHBOARD_TOOLS`, and
// `COORDINATOR_GRANTED_TOOLS`) are included honestly in the ClawSquads measurement so headline
// reductions reflect the real effective tool surface, not a stripped subset.
import {
  COORDINATOR_DASHBOARD_TOOLS,
  COORDINATOR_GRANTED_TOOLS,
  MEMBER_GRANTED_TOOLS,
} from "../squad/squad-tools.js";
import { DIRECTOR_ORCHESTRATOR_TOOLS } from "./director-profiles.js";
import { clusterMcpTools } from "./mcp-profiler.js";

/** Documented token estimation heuristic: 1 token per 4 UTF-8 bytes, rounded up. */
export const TOKEN_BYTES_DIVISOR = 4;

/** Default number of conversational turns per participating agent in fanout scenarios. */
export const DEFAULT_TURNS_PER_AGENT = 6;

/** Default average conversational history delta added per subsequent turn (bytes). */
export const DEFAULT_TURN_HISTORY_BYTES = 1_600;

/** Default conservative USD per 1M input tokens used for illustrative cost columns. */
export const DEFAULT_USD_PER_MILLION_INPUT = 3;

export type JsonToolSchema = {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, { type: string; description: string; enum?: readonly string[] }>;
    required: readonly string[];
  };
};

export type AgentLoadoutMeasurement = {
  role: string;
  tier: "monolith" | "coordinator" | "ephemeral";
  toolCount: number;
  toolSchemaBytes: number;
  toolSchemaTokens: number;
  promptOverheadBytes: number;
  promptOverheadTokens: number;
  startupInputTokens: number;
  perTurnToolTokens: number;
  perTurnAverageTokens: number;
  totalTokensForRun: number;
};

export type ArchitectureMeasurement = {
  id: "monolith-350" | "unbounded-directors" | "encapsulated-3-tier";
  label: string;
  agentCount: number;
  turnsPerAgent: number;
  agents: AgentLoadoutMeasurement[];
  peakAgentToolCount: number;
  peakAgentToolSchemaBytes: number;
  peakAgentToolSchemaTokens: number;
  peakAgentStartupInputTokens: number;
  totalStartupInputTokens: number;
  perTurnTotalOverheadTokens: number;
  totalRunInputTokens: number;
  estUsdInput: number;
  savingsVsMonolithPct: number;
  savingsVsMonolithTokens: number;
};

export type FanoutScenario = {
  agentCount: number;
  turnsPerAgent: number;
  architectures: ArchitectureMeasurement[];
};

export type EncapsulationBenchmarkReport = {
  catalogName: string;
  mcpToolCount: number;
  profileCount: number;
  maxToolsPerProfile: number;
  toolsDropped: number;
  tokenFormula: string;
  turnsPerAgent: number;
  turnHistoryBytes: number;
  usdPerMillionInputTokens: number;
  effectiveDirectorToolCount: number;
  fanouts: {
    threeAgent: FanoutScenario;
    fiveAgent: FanoutScenario;
  };
};

const GENERIC_MCP_DOMAINS: ReadonlyArray<readonly [string, string, string]> = [
  ["audio", "track", "audio track and mixdown pipeline"],
  ["video", "clip", "video clip and timeline pipeline"],
  ["image", "frame", "image frame and compositing pipeline"],
  ["script", "scene", "script scene and beat-sheet pipeline"],
  ["captions", "cue", "caption cue and subtitle pipeline"],
  ["assets", "asset", "shared media asset registry"],
  ["library", "entry", "searchable library index"],
  ["publish", "release", "release packaging and approval pipeline"],
  ["qa", "check", "automated quality verification pipeline"],
  ["analytics", "metric", "delivery metrics and reporting pipeline"],
];

const GENERIC_MCP_OPS: readonly string[] = [
  "list", "get", "create", "update", "delete", "inspect", "validate",
  "export", "import", "preview", "render", "compare", "tag", "search",
  "sync", "verify", "score", "clone", "archive", "restore", "lock",
  "unlock", "batch", "format", "normalize", "analyze", "filter", "sort",
  "trim", "split", "merge", "publish", "schedule", "audit", "report",
];

/** Exact UTF-8 byte length of serialized JSON value. */
export function serializedJsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

/** Deterministic token estimate: `Math.ceil(bytes / 4)`. */
export function estimateTokensFromBytes(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  return Math.ceil(bytes / TOKEN_BYTES_DIVISOR);
}

function makeToolSchema(
  name: string,
  description: string,
  extraProps: Record<string, { type: string; description: string; enum?: readonly string[] }> = {},
  required: readonly string[] = ["id"],
): JsonToolSchema {
  return {
    name,
    description,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Target identifier or workspace-relative path." },
        ...extraProps,
      },
      required,
    },
  };
}

/**
 * Generates a deterministic, 100% generic 350-tool MCP catalog (10 domains x 35 operations)
 * with realistic JSON parameter schemas. Zero private names or host paths.
 */
export function buildGenericMcpCatalog350(): JsonToolSchema[] {
  const schemas: JsonToolSchema[] = [];
  for (const [domain, noun, desc] of GENERIC_MCP_DOMAINS) {
    for (const op of GENERIC_MCP_OPS) {
      schemas.push(
        makeToolSchema(
          `${domain}__${op}_${noun}`,
          `${op.charAt(0).toUpperCase()}${op.slice(1)} a ${noun} record in the ${desc}. Returns structured status, metadata, and output references.`,
          {
            workspace: { type: "string", description: "Scoped project workspace identifier." },
            format: { type: "string", description: "Output serialization format.", enum: ["json", "markdown", "summary"] },
            options: { type: "object", description: `Operation-specific flags for ${op} on ${noun}.` },
            dryRun: { type: "boolean", description: "Preview changes without committing artifacts." },
            limit: { type: "number", description: "Maximum number of items to process in one call." },
          },
          ["id", "workspace"],
        ),
      );
    }
  }
  return schemas;
}

const CORE_TOOLS: readonly string[] = [
  "read",
  "write",
  "edit",
  "exec",
  "memory_search",
  "memory_get",
  "sessions_spawn",
  "sessions_list",
  "sessions_history",
  "agents_wait",
  "view_image",
  ...MEMBER_GRANTED_TOOLS,
  ...COORDINATOR_DASHBOARD_TOOLS,
  ...COORDINATOR_GRANTED_TOOLS,
];

function buildCoreToolSchemaMap(): Map<string, JsonToolSchema> {
  const map = new Map<string, JsonToolSchema>();
  for (const name of new Set(CORE_TOOLS)) {
    map.set(
      name,
      makeToolSchema(
        name,
        `Built-in agent tool '${name}' for workspace file, memory, delegation, or Workboard card operations.`,
        {
          target: { type: "string", description: "File path, card id, session key, or query string." },
          payload: { type: "string", description: "Structured JSON or Markdown argument content." },
          timeoutSeconds: { type: "number", description: "Optional execution timeout in seconds." },
        },
        ["target"],
      ),
    );
  }
  return map;
}

function buildSystemPromptText(tier: "monolith" | "coordinator" | "ephemeral", toolNames: readonly string[]): string {
  if (tier === "monolith") {
    return [
      "You are a single general-purpose assistant handling planning, creation, QA, and release.",
      "Select the right tool from the full connected MCP catalog and core runtime tools.",
      "Always verify outputs on disk, preserve asset provenance, and ask before publishing.",
      `Available tool surface: ${toolNames.length} declared tools across all connected domains.`,
    ].join("\n");
  }
  if (tier === "coordinator") {
    return [
      "You are the squad coordinator / domain director. Delegate execution to scoped ephemerals.",
      "Roster: brief-owner, audio-lane, visual-lane, captions-lane, release-lane.",
      "Workflow DAG: brief -> (audio, visuals, captions) -> release-packet -> human-approval.",
      "Check delivered manifests before completing cards. Never invent missing tool outputs.",
      `Available orchestration surface: ${toolNames.length} scoped tools.`,
    ].join("\n");
  }
  return [
    "You are a scoped ephemeral specialist executing one bounded workflow step.",
    "Read the specified brief, run only your assigned domain tools, save outputs in the target folder, and return a concise manifest.",
    `Available domain surface: ${toolNames.length} scoped tools.`,
  ].join("\n");
}

function measureLoadout(input: {
  role: string;
  tier: "monolith" | "coordinator" | "ephemeral";
  schemas: readonly JsonToolSchema[];
  turns: number;
  turnHistoryBytes: number;
}): AgentLoadoutMeasurement {
  const toolNames = input.schemas.map((s) => s.name);
  const toolSchemaBytes = serializedJsonBytes(input.schemas);
  const toolSchemaTokens = estimateTokensFromBytes(toolSchemaBytes);
  const promptText = buildSystemPromptText(input.tier, toolNames);
  const promptOverheadBytes = Buffer.byteLength(promptText, "utf8");
  const promptOverheadTokens = estimateTokensFromBytes(promptOverheadBytes);
  const startupInputTokens = toolSchemaTokens + promptOverheadTokens;
  const deltaTokens = estimateTokensFromBytes(input.turnHistoryBytes);
  let totalTokensForRun = 0;
  for (let turn = 0; turn < input.turns; turn += 1) {
    totalTokensForRun += startupInputTokens + turn * deltaTokens;
  }
  return {
    role: input.role,
    tier: input.tier,
    toolCount: input.schemas.length,
    toolSchemaBytes,
    toolSchemaTokens,
    promptOverheadBytes,
    promptOverheadTokens,
    startupInputTokens,
    perTurnToolTokens: toolSchemaTokens,
    perTurnAverageTokens: Math.round(totalTokensForRun / input.turns),
    totalTokensForRun,
  };
}

function roundPct(part: number, whole: number): number {
  if (whole <= 0) return 0;
  return Math.round((part / whole) * 1000) / 10;
}

function roundUsd(tokens: number, usdPerMillion: number): number {
  return Math.round((tokens / 1_000_000) * usdPerMillion * 10_000) / 10_000;
}

function summarizeArchitecture(
  id: ArchitectureMeasurement["id"],
  label: string,
  agentCount: number,
  turnsPerAgent: number,
  agents: AgentLoadoutMeasurement[],
  usdPerMillion: number,
  monolithTotalTokens?: number,
): ArchitectureMeasurement {
  const peakTool = agents.reduce((best, a) => (a.toolSchemaBytes > best.toolSchemaBytes ? a : best), agents[0]!);
  const totalStartupInputTokens = agents.reduce((sum, a) => sum + a.startupInputTokens, 0);
  const perTurnTotalOverheadTokens = agents.reduce((sum, a) => sum + a.startupInputTokens, 0);
  const totalRunInputTokens = agents.reduce((sum, a) => sum + a.totalTokensForRun, 0);
  const baseline = monolithTotalTokens ?? totalRunInputTokens;
  const savingsVsMonolithTokens = Math.max(0, baseline - totalRunInputTokens);
  return {
    id,
    label,
    agentCount,
    turnsPerAgent,
    agents,
    peakAgentToolCount: peakTool.toolCount,
    peakAgentToolSchemaBytes: peakTool.toolSchemaBytes,
    peakAgentToolSchemaTokens: peakTool.toolSchemaTokens,
    peakAgentStartupInputTokens: peakTool.startupInputTokens,
    totalStartupInputTokens,
    perTurnTotalOverheadTokens,
    totalRunInputTokens,
    estUsdInput: roundUsd(totalRunInputTokens, usdPerMillion),
    savingsVsMonolithPct: roundPct(savingsVsMonolithTokens, baseline),
    savingsVsMonolithTokens,
  };
}

function effectiveDirectorToolNames(): string[] {
  return [...new Set([
    ...DIRECTOR_ORCHESTRATOR_TOOLS,
    ...MEMBER_GRANTED_TOOLS,
    ...COORDINATOR_DASHBOARD_TOOLS,
    ...COORDINATOR_GRANTED_TOOLS,
  ])];
}

function measureFanout(params: {
  agentCount: number;
  turnsPerAgent: number;
  turnHistoryBytes: number;
  usdPerMillion: number;
  mcpSchemas: readonly JsonToolSchema[];
  mcpByName: ReadonlyMap<string, JsonToolSchema>;
  coreByName: ReadonlyMap<string, JsonToolSchema>;
  profileSlices: ReadonlyArray<readonly string[]>;
}): FanoutScenario {
  const { agentCount, turnsPerAgent, turnHistoryBytes, usdPerMillion, mcpSchemas, mcpByName, coreByName, profileSlices } = params;
  const directorCoreNames = effectiveDirectorToolNames();
  const directorCoreSchemas = directorCoreNames.map((name) => coreByName.get(name)!).filter(Boolean);
  // The benchmark explicitly assigns these core tools to each ephemeral's allowlist.
  const ephemeralCoreSchemas = ["read", "write", "edit", ...MEMBER_GRANTED_TOOLS]
    .map((name) => coreByName.get(name)!)
    .filter(Boolean);

  // (a) 1-agent monolith carrying core tools + full 350-tool MCP catalog across all equivalent turns.
  const monolithAllSchemas = [...directorCoreSchemas, ...mcpSchemas];
  const monolithAgent = measureLoadout({
    role: "monolith",
    tier: "monolith",
    schemas: monolithAllSchemas,
    turns: agentCount * turnsPerAgent,
    turnHistoryBytes,
  });
  const monolith = summarizeArchitecture(
    "monolith-350",
    "1-agent monolith (all 350 MCP tools)",
    1,
    agentCount * turnsPerAgent,
    [monolithAgent],
    usdPerMillion,
  );

  // (b) Unbounded directors + ephemerals: lead omits `tools.allow` (inherits full 350 MCP catalog),
  // while ephemeral workers carry only their profiled <=20-tool MCP slices.
  const laneCount = Math.max(1, agentCount - 1);
  const pickedSlices = Array.from({ length: laneCount }, (_, idx) => profileSlices[idx % profileSlices.length] ?? []);
  const unboundedAgents: AgentLoadoutMeasurement[] = [
    measureLoadout({
      role: "unbounded-director",
      tier: "coordinator",
      schemas: monolithAllSchemas,
      turns: turnsPerAgent,
      turnHistoryBytes,
    }),
    ...pickedSlices.map((slice, idx) =>
      measureLoadout({
        role: `ephemeral-${idx + 1}`,
        tier: "ephemeral",
        schemas: [...ephemeralCoreSchemas, ...slice.map((n) => mcpByName.get(n)!).filter(Boolean)],
        turns: turnsPerAgent,
        turnHistoryBytes,
      }),
    ),
  ];
  const unbounded = summarizeArchitecture(
    "unbounded-directors",
    "Unbounded director + scoped ephemerals",
    agentCount,
    turnsPerAgent,
    unboundedAgents,
    usdPerMillion,
    monolith.totalRunInputTokens,
  );

  // (c) Encapsulated 3-tier ClawSquads: lean director (DIRECTOR_ORCHESTRATOR_TOOLS + auto-grants)
  // delegating to profiled <=20-tool ephemerals.
  const encapsulatedAgents: AgentLoadoutMeasurement[] = [
    measureLoadout({
      role: "lean-director",
      tier: "coordinator",
      schemas: directorCoreSchemas,
      turns: turnsPerAgent,
      turnHistoryBytes,
    }),
    ...pickedSlices.map((slice, idx) =>
      measureLoadout({
        role: `ephemeral-${idx + 1}`,
        tier: "ephemeral",
        schemas: [...ephemeralCoreSchemas, ...slice.map((n) => mcpByName.get(n)!).filter(Boolean)],
        turns: turnsPerAgent,
        turnHistoryBytes,
      }),
    ),
  ];
  const encapsulated = summarizeArchitecture(
    "encapsulated-3-tier",
    "Encapsulated 3-tier ClawSquads",
    agentCount,
    turnsPerAgent,
    encapsulatedAgents,
    usdPerMillion,
    monolith.totalRunInputTokens,
  );

  return {
    agentCount,
    turnsPerAgent,
    architectures: [monolith, unbounded, encapsulated],
  };
}

/**
 * Runs the full deterministic encapsulation benchmark using real serialized JSON tool schemas
 * from a generic 350-tool MCP catalog clustered with `clusterMcpTools`.
 */
export function runEncapsulationBenchmark(options: {
  turnsPerAgent?: number;
  turnHistoryBytes?: number;
  usdPerMillionInputTokens?: number;
  maxToolsPerProfile?: number;
} = {}): EncapsulationBenchmarkReport {
  const turnsPerAgent = Math.max(1, Math.round(options.turnsPerAgent ?? DEFAULT_TURNS_PER_AGENT));
  const turnHistoryBytes = Math.max(0, Math.round(options.turnHistoryBytes ?? DEFAULT_TURN_HISTORY_BYTES));
  const usdPerMillion = options.usdPerMillionInputTokens ?? DEFAULT_USD_PER_MILLION_INPUT;
  const maxPerProfile = options.maxToolsPerProfile ?? 20;

  const mcpSchemas = buildGenericMcpCatalog350();
  const mcpByName = new Map(mcpSchemas.map((s) => [s.name, s] as const));
  const coreByName = buildCoreToolSchemaMap();
  const plan = clusterMcpTools(mcpSchemas.map((s) => s.name), { maxPerProfile });
  const assignedCount = new Set(plan.profiles.flatMap((p) => p.tools)).size;
  // Pick the largest profiled slices first so savings are conservative, not cherry-picked.
  const profileSlices = [...plan.profiles]
    .sort((a, b) => b.toolCount - a.toolCount || a.id.localeCompare(b.id))
    .map((p) => p.tools);

  const shared = {
    turnsPerAgent,
    turnHistoryBytes,
    usdPerMillion,
    mcpSchemas,
    mcpByName,
    coreByName,
    profileSlices,
  };

  return {
    catalogName: "Generic 350-tool MCP catalog (10 domains x 35 operations)",
    mcpToolCount: mcpSchemas.length,
    profileCount: plan.summary.profileCount,
    maxToolsPerProfile: plan.summary.maxToolsPerProfile,
    toolsDropped: mcpSchemas.length - assignedCount,
    tokenFormula: `Math.ceil(utf8Bytes / ${TOKEN_BYTES_DIVISOR})`,
    turnsPerAgent,
    turnHistoryBytes,
    usdPerMillionInputTokens: usdPerMillion,
    effectiveDirectorToolCount: effectiveDirectorToolNames().length,
    fanouts: {
      threeAgent: measureFanout({ agentCount: 3, ...shared }),
      fiveAgent: measureFanout({ agentCount: 5, ...shared }),
    },
  };
}
