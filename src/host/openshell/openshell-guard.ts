// The actions OpenShell blocked for a squad's members: sandbox registry from the host CLI, denial lines from each sandbox's log.
import { commandErrorMessage, type ClawCommandRunner } from "../../runners/claws-add-runner.js";
import { parseJsonOutput } from "../../cli/cli-output.js";
import { OPENSHELL_BINARY_PATH_RE, OPENSHELL_HOST_RE } from "../../manifest/squad-manifest.js";
import { buildOpenShellBaseArgs, type OpenShellPluginInfo } from "../host-sandbox.js";
import type { ProbeExec } from "../run-readiness.js";
import { listOpenShellSandboxes } from "./openshell-policy.js";

/** One connection or HTTP request OpenShell refused; `at` is epoch milliseconds. An HTTP refusal names no program
 * (`binary` is empty) and carries the request's `method` and `path`. */
export type Denial = { at: number; binary: string; host: string; port: number; reason: string; method?: string; path?: string };
export type GuardEvent = Denial & {
  member: string;
  sandbox: string;
  sessionKey?: string;
  /** True when `buildOpenShellAllowArgs` can build an allow rule for this denial. */
  allowable?: boolean;
  denialId?: string;
  retry?: "available" | "queued";
  decision?: "allowed-once" | "allowed-always";
  decidedAt?: number;
};
export type GuardData = { events: GuardEvent[]; sandboxes: number };
type GuardPlugin = Pick<OpenShellPluginInfo, "command" | "gateway" | "gatewayEndpoint" | "workspace">;
export type GuardDeps = {
  run: ClawCommandRunner;
  exec: ProbeExec;
  plugin: GuardPlugin | (() => GuardPlugin | Promise<GuardPlugin>);
  memberIds: string[];
};

/** A repeat of the same binary, host and port within this many ms of the kept denial is one action. */
export const DENIAL_REPEAT_WINDOW_MS = 2000;
const MAX_SANDBOXES = 8;
const MAX_EVENTS = 50;
const LOG_TIMEOUT_MS = 4000;
const SANDBOX_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
const DENIED_LINE = /^\[(\d+)(?:\.(\d+))?\].*?NET:OPEN \[[^\]]*\] DENIED (\S+?)\(\d+\) -> (\S+):(\d+)(?=\s|$)(.*)$/;
const REASON = /\[reason:([^\]]*)\]/;
const HTTP_DENIED_LINE = /^\[(\d+)(?:\.(\d+))?\].*?HTTP:\S+ \[[^\]]*\] DENIED (\S+) (https?:\/\/\S+) \[policy:[^\]]*engine:l7\](.*)$/;
/** The method and path in OpenShell's L7 reason text ("L7_REQUEST deny POST host:443/path ..."). */
const L7_REASON_REQUEST = /\bdeny (\S+) [^\s/]+:\d+(\/\S*)/;

/** The refused request an HTTP denial's reason names; undefined for a refused connection. */
export function httpRequestOf(reason: string): { method: string; path: string } | undefined {
  const m = L7_REASON_REQUEST.exec(reason);
  return m ? { method: m[1]!, path: m[2]!.split(/[?#]/, 1)[0]! } : undefined;
}

export function httpDenialReason(host: string, port: number, request: { method: string; path: string }): string {
  return `L7_REQUEST deny ${request.method} ${host}:${port}${request.path}`;
}

function epochMs(seconds: string, fraction: string | undefined): number {
  return Number(seconds) * 1000 + Number((fraction ?? "").padEnd(3, "0").slice(0, 3));
}

function httpDenial(line: string): Denial | undefined {
  const m = HTTP_DENIED_LINE.exec(line);
  if (!m) return undefined;
  let url: URL;
  try {
    url = new URL(m[4]!);
  } catch {
    // Not a URL.
    return undefined;
  }
  const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  const request = { method: m[3]!, path: url.pathname };
  return {
    at: epochMs(m[1]!, m[2]),
    binary: "",
    host: url.hostname,
    port,
    reason: httpDenialReason(url.hostname, port, request),
    ...request,
  };
}

const sameAction = (a: Denial, b: Denial): boolean =>
  a.binary === b.binary && a.host === b.host && a.port === b.port && a.method === b.method && a.path === b.path;

const ALLOWED_ACCESS = new Set(["read-only", "read-write"]);
const ALLOWED_PROTOCOLS = new Set(["rest", "websocket"]);
const ALLOWED_HTTP_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const RULE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const HTTP_PATH_RE = /^\/(?:[A-Za-z0-9._~\/:@!$&'()+,;=-]|%[A-Fa-f0-9]{2}){0,255}$/;

export type OpenShellAllowOptions = {
  access?: "read-only" | "read-write";
  protocol?: "rest" | "websocket";
};

/** The `openshell` arguments that allow one blocked endpoint on a running sandbox; null when the event is not safe to allow. */
export function buildOpenShellAllowArgs(
  event: Pick<GuardEvent, "sandbox" | "host" | "port" | "binary" | "reason">,
  plugin: GuardPlugin,
  options: OpenShellAllowOptions = {},
): string[] | null {
  if (!SANDBOX_NAME.test(event.sandbox)) return null;
  if (!OPENSHELL_HOST_RE.test(event.host)) return null;
  if (!OPENSHELL_BINARY_PATH_RE.test(event.binary)) return null;
  if (!Number.isInteger(event.port) || event.port < 1 || event.port > 65535) return null;
  if (event.reason !== "transparent_tcp_policy_denied" &&
    event.reason !== `endpoint ${event.host}:${event.port} is not allowed by any policy`) return null;
  const access = options.access ?? "read-only";
  const protocol = options.protocol ?? "rest";
  if (!ALLOWED_ACCESS.has(access) || !ALLOWED_PROTOCOLS.has(protocol)) return null;
  return [
    ...buildOpenShellBaseArgs(plugin),
    "policy",
    "update",
    event.sandbox,
    "--binary",
    event.binary,
    "--add-endpoint",
    `${event.host}:${event.port}:${access}:${protocol}:enforce`,
    "--wait",
  ];
}

export type OpenShellHttpAllowOptions = {
  ruleName: string;
  binaries?: readonly string[];
  anyBinary?: boolean;
};

/** The `openshell` arguments that append an L7 HTTP allow rule on a running sandbox; null if unsafe or incomplete. */
export function buildOpenShellHttpAllowArgs(
  event: Pick<GuardEvent, "sandbox" | "host" | "port" | "method" | "path" | "reason">,
  plugin: GuardPlugin,
  options: OpenShellHttpAllowOptions,
): string[] | null {
  if (!SANDBOX_NAME.test(event.sandbox)) return null;
  if (!OPENSHELL_HOST_RE.test(event.host)) return null;
  if (!Number.isInteger(event.port) || event.port < 1 || event.port > 65535) return null;
  if (!RULE_NAME_RE.test(options.ruleName)) return null;
  const method = typeof event.method === "string" ? event.method.toUpperCase() : "";
  if (!ALLOWED_HTTP_METHODS.has(method)) return null;
  const reqPath = typeof event.path === "string" ? event.path : "";
  if (!HTTP_PATH_RE.test(reqPath) || reqPath.includes("..")) return null;
  if (event.reason !== httpDenialReason(event.host, event.port, { method, path: reqPath })) return null;
  const anyBinary = options.anyBinary === true;
  const binaries = options.binaries ?? [];
  if (!anyBinary) {
    if (!binaries.length || !binaries.every((bin) => OPENSHELL_BINARY_PATH_RE.test(bin))) return null;
  }
  return [
    ...buildOpenShellBaseArgs(plugin),
    "policy",
    "update",
    event.sandbox,
    "--rule-name",
    options.ruleName,
    ...(anyBinary ? ["--any-binary"] : binaries.flatMap((bin) => ["--binary", bin])),
    "--add-allow",
    `${event.host}:${event.port}:${method}:${reqPath}`,
    "--wait",
  ];
}

/** Every denied connection and HTTP request in an `openshell logs` dump; lines of any other shape are ignored. */
export function parseDenials(logText: string): Denial[] {
  const out: Denial[] = [];
  if (typeof logText !== "string") return out;
  for (const raw of logText.replace(ANSI, "").split("\n")) {
    const line = raw.trim();
    const m = DENIED_LINE.exec(line);
    const denial: Denial | undefined = m
      ? { at: epochMs(m[1]!, m[2]), binary: m[3]!, host: m[4]!, port: Number(m[5]), reason: REASON.exec(m[6] ?? "")?.[1] ?? "" }
      : httpDenial(line);
    if (!denial) continue;
    if (out.some((d) => sameAction(d, denial) && denial.at >= d.at && denial.at - d.at <= DENIAL_REPEAT_WINDOW_MS)) continue;
    out.push(denial);
  }
  return out;
}

type Container = { containerName?: unknown; backendId?: unknown; sessionKey?: unknown; lastUsedAtMs?: unknown };

/** What one sandbox's log says OpenShell refused, tagged with the member and session the sandbox belongs to. */
export async function readSandboxDenials(
  deps: { exec: ProbeExec; plugin: GuardPlugin },
  sandbox: { name: string; member: string; sessionKey: string },
): Promise<GuardEvent[]> {
  const args = [...buildOpenShellBaseArgs(deps.plugin), "logs", sandbox.name, "--source", "sandbox", "--since", "24h", "-n", "400"];
  const { stdout } = await deps.exec(deps.plugin.command, args, { timeout: LOG_TIMEOUT_MS });
  return parseDenials(stdout).map((denial) => {
    const event = { ...denial, member: sandbox.member, sandbox: sandbox.name, sessionKey: sandbox.sessionKey };
    return { ...event, allowable: buildOpenShellAllowArgs(event, deps.plugin) !== null };
  });
}

/** The denials from the last day in the OpenShell sandboxes that belong to `memberIds`, newest first. */
export async function readGuard(deps: GuardDeps): Promise<GuardData> {
  const listed = await listOpenShellSandboxes(deps.run);
  if (listed.code !== 0) throw new Error(commandErrorMessage(listed));
  const parsed = parseJsonOutput<{ containers?: Container[] }>(listed.stdout) ?? parseJsonOutput<{ containers?: Container[] }>(listed.stderr);
  if (!Array.isArray(parsed?.containers)) throw new Error("OpenClaw returned an invalid sandbox list");
  const kept: Array<{ name: string; member: string; sessionKey: string; lastUsed: number }> = [];
  for (const c of parsed.containers) {
    if (c?.backendId !== "openshell" || typeof c.containerName !== "string" || !SANDBOX_NAME.test(c.containerName)) continue;
    const key = typeof c.sessionKey === "string" ? c.sessionKey : "";
    const member = deps.memberIds.find((id) => key === `agent:${id}` || key.startsWith(`agent:${id}:`));
    if (member === undefined) continue;
    kept.push({ name: c.containerName, member, sessionKey: key, lastUsed: typeof c.lastUsedAtMs === "number" ? c.lastUsedAtMs : 0 });
  }
  if (!kept.length) return { events: [], sandboxes: 0 };
  const pluginInfo = typeof deps.plugin === "function" ? await deps.plugin() : deps.plugin;
  const recent = [...kept].sort((a, b) => b.lastUsed - a.lastUsed).slice(0, MAX_SANDBOXES);
  const perSandbox = await Promise.allSettled(
    recent.map((s) => readSandboxDenials({ exec: deps.exec, plugin: pluginInfo }, s)),
  );
  if (perSandbox.every((result) => result.status === "rejected")) throw new Error("OpenShell sandbox logs are unavailable");
  const events = perSandbox.flatMap((result) => result.status === "fulfilled" ? result.value : [])
    .sort((a, b) => b.at - a.at).slice(0, MAX_EVENTS);
  return { events, sandboxes: kept.length };
}
