import type { CliContext } from "./helpers.js";

/** Read the JSON value printed by a CLI command after any line-oriented startup notices. */
export function parseCliJsonValue<T>(output: string): T | undefined {
  const trimmed = output.trim();
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    // Pretty-printed containers start on their own line. Scalars are printed on one line.
    const containerStart = trimmed.search(/^(?:\{|\[)[ \t]*\r?$/m);
    const start = containerStart >= 0 ? containerStart : trimmed.lastIndexOf("\n") + 1;
    try {
      return JSON.parse(trimmed.slice(start)) as T;
    } catch {
      return undefined;
    }
  }
}

/** A JSON object after optional prose or a plugin notice. */
export function parseJsonOutput<T = Record<string, unknown>>(output: string): T | undefined {
  const start = output.indexOf("{");
  if (start < 0) {
    return undefined;
  }
  try {
    return JSON.parse(output.slice(start)) as T;
  } catch {
    // The first brace can belong to a startup notice rather than the command result.
    if (!output.slice(0, start).includes("[plugins]")) return undefined;
    const reply = parseCliJsonValue<unknown>(output);
    return reply && typeof reply === "object" && !Array.isArray(reply) ? reply as T : undefined;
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
