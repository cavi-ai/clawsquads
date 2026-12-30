// The one list of this plugin's agent tools. A sandboxed member's Claw profile grants exactly these
// via `tools.alsoAllow`, so a squad member can call its own squad tools; `openclaw.plugin.json`
// declares the same names in `contracts.tools`, and a test holds the two in parity so a tool can
// never be registered without being granted, or granted without being registered.
export const SQUAD_TOOL_NAMES = [
  "squad_roster",
  "squad_ephemeral_profile",
  "squad_profile_mcp",
  "squad_memory_store",
  "squad_memory_recall",
  "squad_memory_forget",
  "squad_assign",
  "squad_card_status",
  "squad_handoff",
  "squad_board",
  "squad_workflow_propose",
  "squad_workflow_run",
  "squad_swarm_export",
  "squad_swarm_sync",
] as const;

export type SquadToolName = (typeof SQUAD_TOOL_NAMES)[number];

/** The plugin tools an agent needs before it can plan and propose a squad. */
export const PROPOSER_TOOLS = ["squad_plan_context", "squad_propose", "squad_profile_mcp"] as const;

/** The tool the gateway's system agent asks the operator to approve a filed squad plan with. */
export const SYSTEM_AGENT_TOOLS = ["squad_apply"] as const;

/**
 * The tools Workboard requires of a worker before it will dispatch a card to an agent
 * (upstream `extensions/workboard/src/workspace-access.ts`, WORKBOARD_REQUIRED_WORKER_TOOLS). They
 * are not exported by the workboard contract package, so they are named here; the rig's `card-run`
 * stage catches a rename, because dispatch then refuses with "blocks required tool <name>".
 */
export const WORKBOARD_WORKER_TOOLS = [
  "workboard_heartbeat",
  "workboard_complete",
  "workboard_block",
] as const;

/**
 * What a sandboxed member is granted beyond the sandbox defaults: its own squad tools, and the
 * Workboard worker tools so it can be dispatched a card and report on it.
 */
export const MEMBER_GRANTED_TOOLS = [...SQUAD_TOOL_NAMES, ...WORKBOARD_WORKER_TOOLS, "workboard_attachment_add"] as const;

/**
 * The host's own optional Lobster tool — not one of this plugin's tools, so it is
 * never in `SQUAD_TOOL_NAMES`/`contracts.tools`, but squad-config-patch.ts grants it the same way:
 * the coordinator by default, a specialist only when its manifest entry sets `lobster: true`.
 */
export const COORDINATOR_GRANTED_TOOLS = ["lobster"] as const;

/**
 * OpenClaw's core session `dashboard` tool is omitted from the sandbox default allowlist and from
 * narrow `tools.allow` loadouts. Coordinators always receive it (independent of `lobster: false`)
 * so they can arrange and theme the squad's Session Dashboard on request.
 */
export const COORDINATOR_DASHBOARD_TOOLS = ["dashboard"] as const;

/**
 * Memory-core plugin tools a sandboxed member needs but does not get from the sandbox default
 * allowlist (upstream `src/agents/sandbox/tool-policy.ts` `DEFAULT_TOOL_ALLOW`): a sandboxed agent
 * sees only that default plus contained tools and its own `alsoAllow`, so without this grant
 * `memory_search`/`memory_get` 404 as "Tool not available" for a sandboxed member even though an
 * unsandboxed one gets them for free. Granted at the sandbox layer only — an unsandboxed agent
 * already has every non-optional plugin tool, so adding these at the agent level would be a no-op
 * that just widens the written config.
 */
export const MEMORY_HOST_TOOLS = ["memory_search", "memory_get"] as const;

/**
 * OpenClaw's collector reader tool (`agents_wait`). Omitted from the sandbox default allowlist
 * (`src/agents/sandbox/constants.ts`), and `bindCollectorSpawnTool` hides `collect`,
 * `outputSchema`, and `groupId` whenever `agents_wait` is absent or uncallable.
 */
export const SWARM_COLLECTOR_TOOLS = ["agents_wait"] as const;
