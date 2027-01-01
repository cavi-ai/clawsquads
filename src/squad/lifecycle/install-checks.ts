// Checks of the install as a whole, in the host's Doctor contract (openclaw/plugin-sdk/health): the
// consent flag for this plugin's hooks, the ledger, each squad's memory directory, the host plugins
// squads lean on, and the build the gateway runs. A repair only sets a config key, and names it.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { constants as fsConstants } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { HealthCheck, HealthCheckContext, HealthFinding, HealthRepairContext, HealthRepairResult } from "openclaw/plugin-sdk/health";

import { formatBuildInfo, parseBuildInfo, type BuildInfo } from "../../build-info.js";
import { parseJsonOutput } from "../../cli/cli-output.js";
import { listFirstClassMembers, listWorkflows, type SquadManifest } from "../../manifest/squad-manifest.js";
import { commandErrorMessage, type ClawCommandRunner } from "../../runners/claws-add-runner.js";
import { usesOpenShell } from "../../host/host-sandbox.js";
import { shouldBypassWorkboardForWorkflow } from "../../workboard/dispatch-confinement.js";
import { lobsterGranted } from "../squad-config-patch.js";
import { SQUAD_HEALTH_SOURCE, squadHealthCheckId } from "../health/squad-health.js";
import { resolveSquadMemoryDir } from "../squad-memory.js";
import { applySkillInstalled, systemAgentAccess, systemAgentId } from "../system-agent.js";
import { asRecord } from "../../values.js";

/** The target of a finding about the install, where a squad finding carries the squad id. */
export const INSTALL_TARGET = "install";

export type HostPluginState = { id: string; enabled: boolean };

export type GatewayBuild = { build: BuildInfo } | { unreachable: string };

export type InstallHealthDeps = {
  /** Every squad whose manifest parsed. */
  listManifests: () => SquadManifest[];
  /** Why the ledger database did not open; undefined when it did. */
  ledgerUnavailable: () => string | undefined;
  ledgerPath: string;
  /** The plugin's configured memory directory, when one is set. */
  memoryDir?: string;
  /** The host's plugins; rejects when the host cannot list them. */
  hostPlugins: () => Promise<HostPluginState[]>;
  gatewayBuild: () => Promise<GatewayBuild>;
  /** The workspace of a host agent; undefined when the host does not list it. */
  agentWorkspace: (agentId: string) => Promise<string | undefined>;
  /** The build of this process, which is the installed one. */
  build: BuildInfo;
};

const CONSENT_KEYS = ["plugins", "entries", "clawsquads", "hooks", "allowConversationAccess"] as const;
const PROMPT_KEYS = ["plugins", "entries", "clawsquads", "hooks", "allowPromptModification"] as const;
const RESTART_HINT = "restart the gateway to load the installed build";

function configAt(config: unknown, keys: readonly string[]): unknown {
  let at: unknown = config;
  for (const key of keys) at = asRecord(at)?.[key];
  return at;
}

const oneLine = (error: unknown): string => formatErrorMessage(error).replace(/\s+/g, " ").trim();

/** The first line that says something: a host error's own "Fix:" and "Config:" lines stay out of a table row. */
const firstLine = (text: string): string => oneLine(text.split("\n").find((line) => line.trim()) ?? text);

function finding(code: string, severity: HealthFinding["severity"], message: string, extra: Partial<HealthFinding> = {}): HealthFinding {
  return { checkId: squadHealthCheckId(code), severity, message, source: SQUAD_HEALTH_SOURCE, target: INSTALL_TARGET, ...extra };
}

/** The repair that sets one config key to true: the next config, and the one change as a diff. */
function setTrue(ctx: HealthRepairContext, keys: readonly string[], why: string): HealthRepairResult {
  const dotted = keys.join(".");
  const before = configAt(ctx.cfg, keys);
  if (before === true) return { status: "skipped", reason: `${dotted} is already true`, changes: [] };
  const config = JSON.parse(JSON.stringify(ctx.cfg ?? {})) as typeof ctx.cfg;
  let at = config as unknown as Record<string, unknown>;
  keys.forEach((key, index) => {
    if (index === keys.length - 1) {
      at[key] = true;
      return;
    }
    const child = asRecord(at[key]) ?? {};
    at[key] = child;
    at = child;
  });
  return {
    status: "repaired",
    config,
    changes: [`Set ${dotted} to true: ${why}`],
    diffs: [{ kind: "config", path: dotted, ...(before === undefined ? {} : { before: JSON.stringify(before) }), after: "true" }],
    effects: [{ kind: "config", action: "set", target: dotted }],
  };
}

/** Checks the directory or, before it exists, whether its nearest ancestor allows creating it. */
async function memoryProblem(dir: string): Promise<string | undefined> {
  try {
    const stat = await fsp.stat(dir);
    if (!stat.isDirectory()) return "is not a directory";
    await fsp.access(dir, fsConstants.W_OK | fsConstants.X_OK);
    return undefined;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      const parent = path.dirname(dir);
      if (parent !== dir) {
        const problem = await memoryProblem(parent);
        return problem ? `cannot be created because ${parent} ${problem}` : undefined;
      }
    }
    return code === "EACCES" || code === "EPERM" ? "is not writable" : `cannot be read (${code ?? oneLine(error)})`;
  }
}

export const sameBuild = (a: BuildInfo, b: BuildInfo): boolean => a.version === b.version && a.commit === b.commit && a.dirty === b.dirty && a.builtAt === b.builtAt;

const describeBuild = (info: BuildInfo): string => `${formatBuildInfo(info)}${info.builtAt ? ` built ${info.builtAt}` : ""}`;

type PluginState = "on" | "off" | "blocked" | "missing";

function pluginBlocker(cfg: unknown, id: string): string | undefined {
  const plugins = asRecord(configAt(cfg, ["plugins"]));
  if (plugins?.enabled === false) return "plugins are disabled in the host config";
  if (Array.isArray(plugins?.deny) && plugins.deny.includes(id)) return `${id} is listed in plugins.deny`;
  if (Array.isArray(plugins?.allow) && plugins.allow.length && !plugins.allow.includes(id)) return `${id} is excluded by plugins.allow`;
  return undefined;
}

/** The install checks in the order they print: consent, the squad brief, ledger, memory, Workboard, Lobster, gateway build. */
export function createInstallHealthChecks(deps: InstallHealthDeps): HealthCheck[] {
  let listed: Promise<HostPluginState[]> | undefined;
  let unreadSaid = false;
  /** A host plugin's findings: none when it is on; a plugin list that cannot be read is said once a run. */
  const pluginFindings = async (ctx: HealthCheckContext, code: string, id: string, cost: string): Promise<HealthFinding[]> => {
    listed ??= Promise.resolve().then(deps.hostPlugins);
    let state: PluginState;
    try {
      const row = (await listed).find((plugin) => plugin.id === id);
      state = !row ? "missing" : row.enabled ? "on" : configAt(ctx.cfg, ["plugins", "entries", id, "enabled"]) === true ? "blocked" : "off";
    } catch (error) {
      if (unreadSaid) return [];
      unreadSaid = true;
      return [
        finding(code, "warning", `the host's plugin list could not be read, so the Workboard and Lobster plugins were not checked: ${oneLine(error)}`, {
          details: { state: "unread" },
        }),
      ];
    }
    if (state === "on") return [];
    const blocker = state !== "missing" && pluginBlocker(ctx.cfg, id);
    if (blocker) {
      return [finding(code, "warning", `the ${id} plugin is off because ${blocker}, so ${cost}`, { details: { state: "blocked" } })];
    }
    const said: Record<Exclude<PluginState, "on">, [what: string, fixHint: string]> = {
      off: [`the ${id} plugin is off`, `clawsquads doctor --all --fix, or openclaw plugins enable ${id}; then restart the gateway`],
      blocked: [`the ${id} plugin is enabled in the config but the host lists it as off`, "openclaw plugins list --json shows its status"],
      missing: [`the ${id} plugin is not installed on this host`, `install the ${id} plugin, then restart the gateway`],
    };
    const [what, fixHint] = said[state];
    return [finding(code, "warning", `${what}, so ${cost}`, { fixHint, details: { state } })];
  };
  /** Enables a plugin in the config, only for a finding that says the config leaves it off. */
  const enable =
    (id: string, why: string) =>
    (ctx: HealthRepairContext, findings: readonly HealthFinding[]): HealthRepairResult =>
      findings.some((entry) => entry.severity !== "info" && asRecord(entry.details)?.state === "off") && !pluginBlocker(ctx.cfg, id)
        ? setTrue(ctx, ["plugins", "entries", id, "enabled"], why)
        : { status: "skipped", reason: `no finding says the config leaves the ${id} plugin off`, changes: [] };
  const check = (
    code: string,
    description: string,
    detect: (ctx: HealthCheckContext) => Promise<HealthFinding[]>,
    repair?: (ctx: HealthRepairContext, findings: readonly HealthFinding[]) => HealthRepairResult,
  ): HealthCheck => ({
    id: squadHealthCheckId(code),
    kind: "plugin",
    source: SQUAD_HEALTH_SOURCE,
    description,
    detect,
    ...(repair ? { repair: async (ctx: HealthRepairContext, findings: readonly HealthFinding[]) => repair(ctx, findings) } : {}),
  });
  const consent = CONSENT_KEYS.join(".");
  return [
    check(
      "hooks-consent",
      "The host lets this plugin's conversation hooks run.",
      async (ctx) => {
        const current = configAt(ctx.cfg, CONSENT_KEYS);
        if (current === true) return [];
        const reason = current === undefined ? "is not set" : "does not grant access";
        return [
          finding("hooks-consent", "warning", `${consent} ${reason}, so the host will not run this plugin's Workshop and skill hooks`, {
            fixHint: current === undefined
              ? `clawsquads doctor --all --fix, or openclaw config set ${consent} true`
              : `if you want to grant conversation access, run openclaw config set ${consent} true`,
          }),
        ];
      },
      (ctx) => {
        const current = configAt(ctx.cfg, CONSENT_KEYS);
        return current === undefined || current === true
          ? setTrue(ctx, CONSENT_KEYS, "the host runs this plugin's Workshop and skill hooks")
          : { status: "skipped", reason: `${consent} has an explicit value`, changes: [] };
      },
    ),
    check("prompt-brief", "The host lets this plugin add the squad brief to a member's prompt.", async (ctx) => {
      if (configAt(ctx.cfg, PROMPT_KEYS) !== false) return [];
      const key = PROMPT_KEYS.join(".");
      return [
        finding("prompt-brief", "warning", `${key} is false, so the host drops the squad brief from every member's prompt and a new session does not know its squad`, {
          fixHint: `openclaw config set ${key} true`,
        }),
      ];
    }),
    check("ledger-open", "The ledger database opens.", async () => {
      const reason = deps.ledgerUnavailable();
      if (!reason) return [];
      return [
        finding("ledger-open", "warning", `the ledger at ${deps.ledgerPath} did not open, so tasks, tokens and results are not recorded: ${oneLine(reason)}`, {
          path: deps.ledgerPath,
          fixHint: "make the file and its directory writable, or set plugins.entries.clawsquads.config.ledgerPath",
        }),
      ];
    }),
    check("memory-store", "Every squad's memory directory can be written.", async () => {
      const findings: HealthFinding[] = [];
      for (const manifest of deps.listManifests()) {
        const dir = resolveSquadMemoryDir(manifest, deps.memoryDir);
        const problem = await memoryProblem(dir);
        if (!problem) continue;
        findings.push(
          finding("memory-store", "warning", `squad memory at ${dir} ${problem}, so this squad's members cannot store or recall memories`, {
            path: dir,
            target: manifest.id,
            fixHint: "make it a directory the gateway's user can write, or set plugins.entries.clawsquads.config.memoryDir",
          }),
        );
      }
      return findings;
    }),
    check(
      "plugin-workboard",
      "The host's Workboard plugin is on.",
      async (ctx) => {
        const findings = await pluginFindings(ctx, "plugin-workboard", "workboard", "squads cannot hand out cards, run workflows or record tasks");
        if (!findings.length) return findings;
        const manifests = deps.listManifests();
        const allInternalBoard = manifests.length > 0 && manifests.every((manifest) => manifest.board?.adapter === "internal" || usesOpenShell(manifest, ctx.cfg));
        const workflows = manifests.flatMap((manifest) => listWorkflows(manifest).map((workflow) => ({ manifest, workflow })));
        const allBypass = allInternalBoard || (workflows.length > 0 && workflows.every(({ manifest, workflow }) => {
          const explicit = (workflow.engine ?? manifest.workflowEngine)?.trim().toLowerCase();
          return explicit === "direct" || explicit === "swarm" || explicit === "langgraph" ||
            shouldBypassWorkboardForWorkflow(manifest, workflow, ctx.cfg).bypass;
        }));
        return allBypass
          ? findings.map((entry) => {
              const state = asRecord(entry.details)?.state;
              if (state !== "off" && state !== "missing") return entry;
              const label = state === "missing" ? "the workboard plugin is not installed" : "the workboard plugin is off";
              return {
                ...entry,
                severity: "info" as const,
                message: `${label} (optional for internal board / direct / OpenShell workflows; enable only if you want OpenClaw Workboard cards)`,
              };
            })
          : findings;
      },
      enable("workboard", "squads hand out cards and run workflows through Workboard; restart the gateway to load it"),
    ),
    check(
      "plugin-lobster",
      "The host's Lobster plugin is on when a member is granted its tool.",
      async (ctx) => {
        const granted = deps.listManifests().reduce((count, manifest) => count + listFirstClassMembers(manifest).filter((member) => lobsterGranted(member)).length, 0);
        if (!granted) return [];
        return pluginFindings(ctx, "plugin-lobster", "lobster", `the ${granted} ${granted === 1 ? "member" : "members"} granted the lobster tool cannot run pipelines`);
      },
      enable("lobster", "members granted the lobster tool run pipelines through Lobster; restart the gateway to load it"),
    ),
    check("gateway-build", "The gateway runs the installed build of this plugin.", async () => {
      const answer = await deps.gatewayBuild().catch((error: unknown): GatewayBuild => ({ unreachable: oneLine(error) }));
      const installed = describeBuild(deps.build);
      if ("unreachable" in answer) {
        return [finding("gateway-build", "info", `the gateway did not answer, so the build it runs was not compared with the installed ${installed}: ${firstLine(answer.unreachable)}`)];
      }
      if (sameBuild(answer.build, deps.build)) return [];
      return [finding("gateway-build", "warning", `the gateway runs ClawSquads ${describeBuild(answer.build)} and the installed build is ${installed}`, { fixHint: RESTART_HINT })];
    }),
    check("system-agent-missing", "A squad plan an agent files from chat can go to the gateway's system agent.", async (ctx) => {
      const waits = "so a squad plan an agent files from chat waits in the ClawSquads tab";
      const agentId = systemAgentId(ctx.cfg);
      if (!agentId) {
        return [
          finding("system-agent-missing", "info", `no system agent is set (agents.defaults.systemAgent.agentId), ${waits}`, {
            fixHint: "set agents.defaults.systemAgent.agentId to an agent id, then run clawsquads setup system-agent",
          }),
        ];
      }
      const workspace = await deps.agentWorkspace(agentId).catch(() => undefined);
      if (systemAgentAccess(ctx.cfg, agentId).ready && workspace !== undefined && (await applySkillInstalled(workspace))) return [];
      return [finding("system-agent-missing", "warning", `system agent ${agentId} is not set up to apply squad plans, ${waits}`, { fixHint: "clawsquads setup system-agent" })];
    }),
  ];
}

/** The host's plugins and whether each is enabled, from `openclaw plugins list --json`. */
export async function listHostPlugins(run: ClawCommandRunner): Promise<HostPluginState[]> {
  const result = await run(["plugins", "list", "--json"]);
  if (result.code !== 0) throw new Error(commandErrorMessage(result));
  const parsed = parseJsonOutput<{ plugins?: unknown }>(result.stdout);
  if (!parsed || !Array.isArray(parsed.plugins)) throw new Error("openclaw plugins list --json printed no plugin list");
  return parsed.plugins.flatMap((entry): HostPluginState[] => {
    const row = asRecord(entry);
    return typeof row?.id === "string" ? [{ id: row.id, enabled: row.enabled === true }] : [];
  });
}

/** The build the running gateway reports with the squad status. */
export async function readGatewayBuild(run: ClawCommandRunner): Promise<GatewayBuild> {
  const result = await run(["gateway", "call", "clawsquads.squad.status", "--params", "{}", "--json"]);
  if (result.code !== 0) return { unreachable: commandErrorMessage(result) };
  for (const output of [result.stdout, result.stderr]) {
    const payload = parseJsonOutput<{ build?: unknown; squads?: unknown }>(output);
    if (payload && Array.isArray(payload.squads)) {
      const build = parseBuildInfo(payload.build);
      return build ? { build } : { unreachable: "the squad status omitted valid build information" };
    }
  }
  return { unreachable: "its answer was not the squad status" };
}
