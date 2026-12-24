// File primitives shared by every mutation: content-addressed ids, atomic writes, and an advisory
// cross-process lock. Deliberately codec-agnostic — the record format lives in fact-format.ts.

import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { withFileLock } from "openclaw/plugin-sdk/file-lock";
import { basename, dirname, join } from "node:path";
import { randomBytes, randomUUID, createHash } from "node:crypto";

import type { MemoryScope } from "./types.js";

/** Deterministic id over scope + text, which is what makes remember() idempotent by content. */
export function factId(text: string, scope: MemoryScope = {}): string {
  const scopeKey = `${scope.domain ?? ""} ${scope.member ?? ""}`;
  return createHash("sha256").update(`${scopeKey}\0${text.trim()}`).digest("hex").slice(0, 16);
}

export type AtomicWriteOptions = {
  /** Permission bits of the written file. */
  mode?: number;
  /** Permission bits of a parent directory this write has to create. */
  dirMode?: number;
};

export type TempFileOps = { writeFile: typeof writeFile; rm: typeof rm };

/**
 * Writes `content` to a new hidden temp file beside `target`, synced to disk, and hands its path to
 * `publish`. Removes the temp file if a later step throws, including after a partial write.
 */
export async function viaTempFile<T>(
  target: string,
  content: string | Uint8Array,
  publish: (tmp: string) => Promise<T>,
  options: { mode?: number; ops?: TempFileOps } = {},
): Promise<T> {
  const ops = options.ops ?? { writeFile, rm };
  const tmp = join(dirname(target), `.${basename(target)}.${randomBytes(6).toString("hex")}.tmp`);
  let written = false;
  try {
    await ops.writeFile(tmp, content, { flag: "wx", flush: true, ...(options.mode === undefined ? {} : { mode: options.mode }) });
    written = true;
    return await publish(tmp);
  } catch (error) {
    if (!written && (error as NodeJS.ErrnoException | null)?.code === "EEXIST") throw error;
    await ops.rm(tmp, { force: true }).catch((cleanup: unknown) => {
      throw new AggregateError([error, cleanup], "A write failed and its temp file was not removed");
    });
    throw error;
  }
}

/** temp → fsync → rename, so a lock-free reader never sees a half-written file. */
export async function atomicWrite(path: string, content: string, options: AtomicWriteOptions = {}): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: options.dirMode });
  await viaTempFile(path, content, (tmp) => rename(tmp, path), { mode: options.mode });
}

/** Independent calls in one gateway must contend too. Only reclaim a confirmed dead writer. */
export async function withWriteLock<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
  await mkdir(dirname(filePath), { recursive: true });
  return withFileLock(filePath, {
    retries: { retries: 200, factor: 1, minTimeout: 50, maxTimeout: 50 },
    stale: 30_000,
    staleRecovery: "remove-if-definitely-stale",
    reentrantOwner: randomUUID(),
  }, fn);
}
