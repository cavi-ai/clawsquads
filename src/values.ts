// Value helpers every part of the plugin shares. This module imports nothing from the rest of src.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import path from "node:path";

/** The value as a record when it is a plain object; undefined for null, an array or a primitive. */
export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** The value as a record, or an empty record when it is not a plain object. */
export function recordOrEmpty(value: unknown): Record<string, unknown> {
  return asRecord(value) ?? {};
}

/** The value when it is a string; undefined otherwise. */
export function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** The trimmed text of a string that is not blank; undefined otherwise. */
export function trimmedString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** A path with a leading "~" or "~/" replaced by the home directory. */
export function expandHome(inputPath: string, homedir: string): string {
  if (inputPath === "~") return homedir;
  if (inputPath.startsWith("~/")) return path.join(homedir, inputPath.slice(2));
  return inputPath;
}

/** Text of at most max characters: a longer one is cut and its last character is an ellipsis. */
export function clipText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;
}

/** Lower-kebab: every run of characters outside a-z and 0-9 becomes one dash, outer dashes dropped. */
export function kebab(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

/** How a function inside the plugin says it could not do its work: every reason, in order. */
export type Failure = { ok: false; errors: string[] };

export function fail(...errors: string[]): Failure {
  return { ok: false, errors };
}

/** A failure's reasons as one line. */
export function failureText(failure: Pick<Failure, "errors">): string {
  return failure.errors.join("; ");
}

const HANDLER_CAUSES: [RegExp, string][] = [
  [/\bJOB_CAPACITY\b/, "all job slots are busy, try again when a job finishes"],
  [/\bInvalid plugins\.(?:slots\.memory|entries\.knowledge)\b/, "the host returned invalid Knowledge settings"],
  [/\bconfig get plugins\.(?:slots\.memory|entries\.knowledge)\b.*returned no JSON/, "the host returned unreadable Knowledge settings"],
  [/\b(ENOSPC|EDQUOT)\b/, "the disk is full"],
  [/\b(EACCES|EPERM|EROFS)\b/, "the host refused access to a file"],
  [/\b(ENOENT|ENOTDIR)\b/, "a file or folder it needs is missing"],
  [/\b(ECONNREFUSED|ECONNRESET|ENOTFOUND|EHOSTUNREACH)\b/, "the host can't be reached right now"],
  [/\bETIMEDOUT\b|timed? ?out|timeout/i, "the host took too long to answer"],
  [/\bABORT_ERR\b|\boperation was aborted\b/i, "the operation was cancelled"],
];

/**
 * One plain sentence for a 5xx answer: what did not happen and the kind of cause. It never carries
 * the message's path, port, command or stack; the caller logs those.
 */
export function handlerError(what: string, error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  const text = `${typeof code === "string" ? code : ""} ${formatErrorMessage(error)}`;
  const cause = HANDLER_CAUSES.find(([pattern]) => pattern.test(text))?.[1] ?? "an internal error stopped it";
  return `${what}: ${cause}. The gateway log has the detail.`;
}

/** The provider of a "provider/model" key, lower-cased; "default" for a key that names none. */
export function modelProvider(key: string): string {
  const slash = key.indexOf("/");
  return slash > 0 ? key.slice(0, slash).toLowerCase() : "default";
}
