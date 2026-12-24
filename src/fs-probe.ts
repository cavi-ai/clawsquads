// What is at a path. A file or folder that is absent is not the same as one that cannot be read:
// only the first may be created, replaced or reported as missing.
import type { Stats } from "node:fs";
import { readFile, stat } from "node:fs/promises";

export type PathState = { state: "missing" } | { state: "unreadable"; code: string } | { state: "present"; stat: Stats };

/** ENOENT and ENOTDIR mean nothing is there; every other failure means something is there that this process cannot read. */
export async function pathState(target: string): Promise<PathState> {
  try {
    return { state: "present", stat: await stat(target) };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "UNKNOWN";
    return code === "ENOENT" || code === "ENOTDIR" ? { state: "missing" } : { state: "unreadable", code };
  }
}

export type JsonState = { state: "missing" } | { state: "unreadable"; reason: string } | { state: "ok"; value: unknown; raw: string };

/** A JSON state file. A file over `maxBytes`, a failed read and text that is not JSON are all unreadable. */
export async function readJsonState(file: string, maxBytes?: number): Promise<JsonState> {
  const found = await pathState(file);
  if (found.state === "missing") return found;
  if (found.state === "unreadable") return { state: "unreadable", reason: `${file} could not be read (${found.code})` };
  if (!found.stat.isFile()) return { state: "unreadable", reason: `${file} is not a regular file` };
  if (maxBytes !== undefined && found.stat.size > maxBytes) {
    return { state: "unreadable", reason: `${file} is larger than ${maxBytes} bytes` };
  }
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "UNKNOWN";
    return code === "ENOENT" ? { state: "missing" } : { state: "unreadable", reason: `${file} could not be read (${code})` };
  }
  try {
    return { state: "ok", value: JSON.parse(raw) as unknown, raw };
  } catch {
    // The text is not JSON.
    return { state: "unreadable", reason: `${file} is not valid JSON` };
  }
}
