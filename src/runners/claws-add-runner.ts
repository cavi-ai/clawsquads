// Host CLI commands the plugin cannot run in-process (`agents add`, `templates add`, `agents list`,
// `config get`): `openclawCliRunner` re-invokes this same OpenClaw CLI as a child. The command side
// is injected (ClawCommandRunner) so everything built on it is unit-tested without a subprocess.

import { spawn } from "node:child_process";

import { parseCliJsonValue, parseJsonOutput } from "../cli/cli-output.js";

export type ClawCommandResult = { code: number; stdout: string; stderr: string };
export type ClawCommandRunner = (args: string[], input?: string) => Promise<ClawCommandResult>;

/** Forward the caller's `--profile` to the child, so `up` installs into the same fleet it runs against. */
export function readProfileFlag(argv: readonly string[]): string | undefined {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--profile" && argv[index + 1]) {
      return argv[index + 1];
    }
    if (arg.startsWith("--profile=")) {
      const value = arg.slice("--profile=".length).trim();
      if (value) {
        return value;
      }
    }
  }
  return undefined;
}

type PlanBlocker = { level?: unknown; code?: unknown; message?: unknown };

/** The first error-level blocker's message from an add plan, with its code when it has one. */
function planBlockerMessage(blockers: unknown): string | undefined {
  if (!Array.isArray(blockers)) {
    return undefined;
  }
  const typed = blockers.filter((b): b is PlanBlocker => !!b && typeof b === "object");
  const blocker = typed.find((b) => b.level === "error") ?? typed[0];
  if (!blocker || typeof blocker.message !== "string" || !blocker.message.trim()) {
    return undefined;
  }
  return typeof blocker.code === "string" ? `${blocker.code}: ${blocker.message.trim()}` : blocker.message.trim();
}

/**
 * The most useful one-line error from a failed CLI run: a JSON message/error if present, else a
 * plan blocker, else the last raw line. A `templates add` plan that cannot proceed still prints
 * its whole plan on stdout with the reason under `blockers[]` and exits non-zero, while stderr may
 * carry only an unrelated config warning — the blocker is the error, never that last stderr line.
 */
export function commandErrorMessage(result: ClawCommandResult): string {
  // The CLI reports errors as JSON on either stream, sometimes pretty-printed and nested as
  // { error: { message } }; taking a raw "last line" of that would yield "}".
  for (const stream of [result.stdout, result.stderr]) {
    type CommandError = { message?: unknown; error?: unknown; blockers?: unknown };
    const obj = parseCliJsonValue<CommandError>(stream) ?? parseJsonOutput<CommandError>(stream);
    if (!obj) {
      continue;
    }
    const nested =
      obj.error && typeof obj.error === "object"
        ? (obj.error as { message?: unknown; type?: unknown })
        : undefined;
    for (const value of [obj.message, obj.error, nested?.message, nested?.type, planBlockerMessage(obj.blockers)]) {
      if (typeof value === "string" && value.trim()) {
        return value.trim();
      }
    }
  }
  const raw = result.stderr.trim() || result.stdout.trim() || `exit ${result.code}`;
  return raw.split("\n").map((line) => line.trim()).filter(Boolean).at(-1) ?? `exit ${result.code}`;
}

export type CliRunnerOptions = {
  /** Override the command's time limit in milliseconds. */
  timeoutMs?: number;
  /** Terminate the child process if stdout + stderr exceed this many bytes (default 16 MiB). */
  maxBytes?: number;
};

const DEFAULT_CLI_TIMEOUT_MS = 120_000;
const MODEL_GATEWAY_TIMEOUT_MS = 120_000;
const CLI_OVERHEAD_MS = 30_000;
const DEFAULT_CLI_MAX_BYTES = 16 * 1024 * 1024;
const SIGKILL_GRACE_MS = 2_000;

const AGENT_VALUE_FLAGS = new Set([
  "--agent", "-a",
  "--message", "-m",
  "--session-id",
  "--session-key",
  "--thinking",
  "--to", "-t",
  "--channel",
  "--reply-to",
  "--reply-channel",
  "--reply-account",
  "--account",
  "--message-id",
  "--model",
  "--cwd",
]);

/** Allow the CLI to start up and deliver the final gateway reply. */
export function cliCommandTimeoutMs(args: readonly string[]): number {
  // The model command uses a fixed gateway timeout and has no timeout flag.
  if (args[0] === "infer" && args[1] === "model" && args[2] === "run") {
    return MODEL_GATEWAY_TIMEOUT_MS + CLI_OVERHEAD_MS;
  }
  if (args[0] !== "agent") return DEFAULT_CLI_TIMEOUT_MS;
  // OpenClaw owns the agent deadline, including a disabled timeout.
  let timeout = 0;
  for (let i = 1; i < args.length; i += 1) {
    const token = args[i]!;
    if (token === "--") break;
    if (token === "--timeout" || token.startsWith("--timeout=")) {
      const raw = token === "--timeout" ? args[++i] : token.slice("--timeout=".length);
      const seconds = Number(raw);
      if (!raw?.trim() || !Number.isSafeInteger(seconds) || seconds < 0) return DEFAULT_CLI_TIMEOUT_MS;
      const ms = seconds * 1000 + CLI_OVERHEAD_MS;
      timeout = seconds > 0 && ms <= 2_147_483_647 ? ms : 0;
      continue;
    }
    if (AGENT_VALUE_FLAGS.has(token)) {
      i += 1;
    }
  }
  return timeout;
}

/** The argv that runs this same OpenClaw CLI with `args`, carrying the active profile; undefined when the entry is unknown. */
export function openclawCliArgv(args: readonly string[], argv: readonly string[] = process.argv, execPath: string = process.execPath): string[] | undefined {
  const entry = argv[1];
  if (!entry) return undefined;
  const profile = readProfileFlag(argv);
  return [execPath, entry, ...(profile ? ["--profile", profile] : []), ...args];
}

/** The real runner: re-invoke this same OpenClaw CLI as a child, carrying the active profile and env. */
export function openclawCliRunner(
  argv: readonly string[] = process.argv,
  execPath: string = process.execPath,
  options: CliRunnerOptions = {},
): ClawCommandRunner {
  const entry = argv[1];
  const maxBytes = options.maxBytes ?? DEFAULT_CLI_MAX_BYTES;
  // Under the real CLI argv[1] is its entry script. With no entry there is nothing to re-invoke, and
  // spawning node with the bare args would only produce a cryptic "bad option" — say what is missing.
  if (!entry) {
    return async () => ({
      code: 1,
      stdout: "",
      stderr: "cannot locate the OpenClaw CLI entry to re-invoke (process.argv[1] is empty)",
    });
  }
  return (args, input) =>
    new Promise<ClawCommandResult>((resolve) => {
      const timeoutMs = options.timeoutMs ?? cliCommandTimeoutMs(args);
      const [, ...full] = openclawCliArgv(args, argv, execPath) as string[];
      const child = spawn(execPath, full, { env: process.env });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let totalBytes = 0;
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      let killTimer: NodeJS.Timeout | undefined;

      const finish = (code: number, message?: string) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        const output = Buffer.concat(stdout).toString("utf8");
        const errors = Buffer.concat(stderr).toString("utf8");
        resolve({ code, stdout: output, stderr: message ? [errors.trimEnd(), message].filter(Boolean).join("\n") : errors });
      };

      const terminate = (code: number, message: string) => {
        if (settled) return;
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGTERM");
          killTimer = setTimeout(() => child.kill("SIGKILL"), SIGKILL_GRACE_MS);
          killTimer.unref();
        }
        child.stdout.destroy();
        child.stderr.destroy();
        finish(code, message);
      };

      child.once("exit", () => {
        if (killTimer) clearTimeout(killTimer);
      });
      if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
        timer = setTimeout(() => terminate(124, `command timed out after ${timeoutMs}ms`), timeoutMs);
        timer.unref();
      }

      const append = (chunk: Buffer, stream: Buffer[]) => {
        if (settled) return;
        totalBytes += chunk.length;
        if (totalBytes > maxBytes) {
          terminate(1, `command output exceeded ${maxBytes} bytes`);
          return;
        }
        stream.push(chunk);
      };

      child.stdout.on("data", (chunk: Buffer) => append(chunk, stdout));
      child.stderr.on("data", (chunk: Buffer) => append(chunk, stderr));
      child.on("error", (error) => finish(1, String(error)));
      child.on("close", (code) => finish(code ?? 1));
      if (input !== undefined) {
        child.stdin.on("error", (error: NodeJS.ErrnoException) => {
          if (error.code !== "EPIPE") terminate(1, String(error));
        });
        child.stdin.end(input);
      }
    });
}
