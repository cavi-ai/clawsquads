import type { CliContext } from "./helpers.js";

// One place to read a JSON document out of an OpenClaw CLI's output. The CLI prints state-migration
// notices before its JSON once agents exist, and the plugin logger prefixes lines with "[plugins]",
// so parse from the first brace rather than trusting the whole stream.

/** The JSON object in `output`, or undefined when there is none or it does not parse. */
export function parseJsonOutput<T = Record<string, unknown>>(output: string): T | undefined {
  const start = output.indexOf("{");
  if (start < 0) {
    return undefined;
  }
  try {
    return JSON.parse(output.slice(start)) as T;
  } catch {
    // The text after the first brace is not JSON.
    return undefined;
  }
}

/**
 * The JSON array in `output`, or undefined. `agents list --json` prints a top-level array, and the
 * first `[` in the stream is often a `[plugins]` log prefix, so every `[` is tried in order and the
 * first slice that parses as an array wins.
 */
export function parseJsonArrayOutput<T = unknown>(output: string): T[] | undefined {
  let start = output.indexOf("[");
  while (start >= 0) {
    try {
      const parsed: unknown = JSON.parse(output.slice(start));
      if (Array.isArray(parsed)) {
        return parsed as T[];
      }
    } catch {
      // not the array yet; try the next bracket
    }
    start = output.indexOf("[", start + 1);
  }
  return undefined;
}

/** Reports a refused command: its errors on stdout as JSON under `--json`, else one logger line each, and exit code 1. */
export function refuseCommand(ctx: Pick<CliContext, "api" | "writeJson">, opts: { json?: boolean }, errors: string[]): void {
  if (opts.json) {
    ctx.writeJson({ ok: false, errors });
  } else {
    for (const error of errors) ctx.api.logger.error(error);
  }
  process.exitCode = 1;
}

/** The refusal for a squad id the squads home does not hold, naming the ones it does. */
export function unknownSquadText(registry: CliContext["registry"], squadId: string): string {
  return `no squad ${JSON.stringify(squadId)} in the squads home (squads: ${registry.list().map((entry) => entry.id).join(", ") || "none"})`;
}
