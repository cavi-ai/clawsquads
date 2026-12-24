// Synchronous manifest read for the tool path. Tool execution needs the roster without awaiting a
// filesystem round trip per call, and a malformed manifest must degrade to "no squad" with a
// logged reason rather than throwing inside a tool.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { readFileSync } from "node:fs";
import { rememberManifestRead } from "./squad-manifest-file.js";
import { parseSquadManifest, type SquadManifest } from "./squad-manifest.js";

export {
  manifestReadDigest,
  resolveSquadManifestPath,
  SQUAD_MANIFEST_ENV_KEY,
  type ResolveSquadManifestPathParams,
} from "./squad-manifest-file.js";

/** A file read, JSON syntax or manifest validation problem. */
export type SquadManifestProblem = { kind: "missing" | "unreadable" | "not-json" | "invalid"; errors: string[]; settings: string[] };

export type SquadManifestLogger = {
  warn: (message: string, problem?: SquadManifestProblem) => void;
};

/** Returns null and logs once when the manifest is absent or invalid. */
export function readSquadManifestSync(
  manifestPath: string,
  logger?: SquadManifestLogger,
): SquadManifest | null {
  let text: string;
  try {
    text = readFileSync(manifestPath, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      logger?.warn(`ClawSquads manifest not found: ${manifestPath}`, { kind: "missing", errors: [], settings: [] });
    } else {
      const detail = formatErrorMessage(error);
      logger?.warn(`ClawSquads manifest cannot be read (${manifestPath}): ${detail}`, { kind: "unreadable", errors: [detail], settings: [] });
    }
    return null;
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text);
  } catch (error) {
    // V8 can quote invalid input. Keep its numeric position without echoing manifest values.
    const position = /\bat position \d+(?: \(line \d+ column \d+\))?$/.exec(formatErrorMessage(error))?.[0];
    const detail = position ? `Invalid JSON ${position}` : "Invalid JSON syntax";
    logger?.warn(`ClawSquads manifest is not valid JSON (${manifestPath}): ${detail}`, { kind: "not-json", errors: [detail], settings: [] });
    return null;
  }
  const result = parseSquadManifest(parsedJson);
  if (!result.ok) {
    logger?.warn(`ClawSquads manifest is invalid (${manifestPath}): ${result.errors.join("; ")}`, { kind: "invalid", errors: result.errors, settings: result.settings });
    return null;
  }
  return rememberManifestRead(result.manifest, text);
}
