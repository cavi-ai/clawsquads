// A squad's manifest history. Every manifest write goes through writeManifestText, which keeps the
// revision it replaces beside the manifest with who changed it and what changed.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import fs from "node:fs/promises";
import path from "node:path";

import { atomicWrite, viaTempFile, withWriteLock } from "../memory/fact-file.js";
import type { WorkboardPort } from "../host/host-port.js";
import { changedWorkflowIds, guardWorkflowEdit } from "../workflow/workflow-edit.js";
import { withWorkflowRunLock } from "../workflow/workflow-run.js";
import { manifestDigest, SquadManifestError } from "./squad-manifest-file.js";
import { parseSquadManifest, type SquadManifest } from "./squad-manifest.js";
import { bumpSquadVersion, type SquadVersionPart } from "./squad-version.js";

export const SQUAD_HISTORY_DIR = ".history";
export const SQUAD_HISTORY_MAX = 50;
const DEFAULT_ACTOR = "clawsquads";
const MAX_SUMMARY_CHARS = 160;

export type ManifestChange = {
  actor?: string;
  summary?: string;
  workboard?: Pick<WorkboardPort, "listCards">;
  /** The digest of the manifest this change was made from; the write is refused when the manifest on disk is another. */
  baseDigest?: string;
  /** Runs after revision checks and file staging, immediately before replacing the manifest. */
  beforeReplace?: () => Promise<void>;
};
export type ManifestRevisionMeta = { rev: number; digest: string; at: string; actor: string; summary: string };
export type ManifestRevision = ManifestRevisionMeta & { text: string };
export type ManifestHistory = { current?: ManifestRevisionMeta; revisions: ManifestRevisionMeta[] };
export type ManifestWriteOps = { writeFile: typeof fs.writeFile; rename: typeof fs.rename; rm: typeof fs.rm };
export type ManifestTextWriter = (text: string, change?: ManifestChange) => Promise<ManifestRevisionMeta>;

export { manifestDigest };

const stem = (manifestPath: string): string => path.basename(manifestPath, path.extname(manifestPath));
const historyDir = (manifestPath: string): string => path.join(path.dirname(manifestPath), SQUAD_HISTORY_DIR);
const revisionFile = (manifestPath: string, rev: number): string =>
  path.join(historyDir(manifestPath), `${stem(manifestPath)}.${String(rev).padStart(6, "0")}.json`);
const headFile = (manifestPath: string): string => path.join(historyDir(manifestPath), `${stem(manifestPath)}.head.json`);
const serialize = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const metaOf = ({ rev, digest, at, actor, summary }: ManifestRevisionMeta): ManifestRevisionMeta => ({ rev, digest, at, actor, summary });

function isMeta(value: unknown): value is ManifestRevisionMeta {
  if (typeof value !== "object" || value === null) return false;
  const meta = value as Record<string, unknown>;
  return (
    typeof meta.rev === "number" &&
    Number.isInteger(meta.rev) &&
    meta.rev > 0 &&
    typeof meta.digest === "string" &&
    typeof meta.at === "string" &&
    typeof meta.actor === "string" &&
    typeof meta.summary === "string"
  );
}

/** A history file that is missing or unreadable counts as not kept. */
async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch {
    // Missing or unreadable file.
    return undefined;
  }
}

async function revisionNumbers(manifestPath: string): Promise<number[]> {
  const dir = historyDir(manifestPath);
  const prefix = `${stem(manifestPath)}.`;
  const names = await fs.readdir(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  return names.filter((name) => name.startsWith(prefix) && /^\d{6,}\.json$/.test(name.slice(prefix.length)))
    .map((name) => Number(name.slice(prefix.length, -5)))
    .filter((rev) => Number.isSafeInteger(rev) && rev > 0)
    .sort((a, b) => b - a);
}

/** Remove only the manifest's generated history entries. Other files in the folder stay. */
export async function removeManifestHistory(manifestPath: string): Promise<void> {
  const dir = historyDir(manifestPath);
  const stat = await fs.lstat(dir).catch(() => undefined);
  if (!stat?.isDirectory()) return;
  const files = [headFile(manifestPath), ...(await revisionNumbers(manifestPath)).map((revision) => revisionFile(manifestPath, revision))];
  for (const file of files) {
    if ((await fs.lstat(file).catch(() => undefined))?.isFile()) await fs.rm(file, { force: true });
  }
}

async function storedRevision(manifestPath: string, rev: number): Promise<ManifestRevision | undefined> {
  const value = await readJson(revisionFile(manifestPath, rev));
  return isMeta(value) && value.rev === rev && "text" in value && typeof value.text === "string"
    ? { ...metaOf(value), text: value.text } : undefined;
}

async function readRevisions(manifestPath: string, revisions: number[]): Promise<ManifestRevision[]> {
  const found = await Promise.all(revisions.map((rev) => storedRevision(manifestPath, rev)));
  return found.filter((value) => value !== undefined);
}

export async function storedRevisions(manifestPath: string): Promise<ManifestRevision[]> {
  return readRevisions(manifestPath, await revisionNumbers(manifestPath));
}

/** The kept revisions newest first, the highest revision number in use, and the manifest on disk as a revision. */
type HistoryState = { stored: number[]; lastRev: number; head?: ManifestRevisionMeta; current?: ManifestRevision };

async function readState(manifestPath: string): Promise<HistoryState> {
  const [stored, recorded] = await Promise.all([revisionNumbers(manifestPath), readJson(headFile(manifestPath))]);
  const head = isMeta(recorded) ? metaOf(recorded) : undefined;
  const lastRev = Math.max(stored[0] ?? 0, head?.rev ?? 0);
  let text: string;
  try {
    text = await fs.readFile(manifestPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { stored, lastRev, head };
    throw error;
  }
  const digest = manifestDigest(text);
  if (head?.digest === digest) return { stored, lastRev, head, current: { ...head, text } };
  // A write that kept its revision but failed before the rename leaves the manifest as the newest kept revision.
  const newest = stored.length ? await storedRevision(manifestPath, stored[0]!) : undefined;
  if (newest?.digest === digest) return { stored, lastRev, head, current: newest };
  const { mtime } = await fs.stat(manifestPath);
  const rev = lastRev + 1;
  return { stored, lastRev: rev, head, current: { rev, digest, at: mtime.toISOString(), actor: "unknown", summary: "not recorded", text } };
}

function idMap(value: unknown): Map<string, string> | undefined {
  if (!Array.isArray(value)) return undefined;
  const entries: Array<[string, string]> = [];
  for (const item of value) {
    const id = (item as { id?: unknown } | null)?.id;
    if (typeof id !== "string") return undefined;
    entries.push([id, JSON.stringify(item)]);
  }
  return new Map(entries);
}

/** One line naming the top-level keys a change touched, with the ids added (+), removed (-) and edited (~) in lists of entries. */
export function summarizeManifestChange(beforeText: string | undefined, afterText: string): string {
  if (beforeText === undefined) return "created";
  let before: unknown;
  let after: unknown;
  try {
    before = JSON.parse(beforeText);
    after = JSON.parse(afterText);
  } catch {
    // A revision that does not parse can only be described as rewritten.
    return "rewritten";
  }
  if (typeof before !== "object" || before === null || typeof after !== "object" || after === null) return "rewritten";
  const from = before as Record<string, unknown>;
  const to = after as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of new Set([...Object.keys(from), ...Object.keys(to)])) {
    if (JSON.stringify(from[key]) === JSON.stringify(to[key])) continue;
    const old = idMap(from[key] ?? []);
    const next = idMap(to[key] ?? []);
    if (!old || !next || (!Array.isArray(from[key]) && !Array.isArray(to[key]))) {
      parts.push(key);
      continue;
    }
    const marks = [
      ...[...next.keys()].filter((id) => !old.has(id)).map((id) => `+${id}`),
      ...[...old.keys()].filter((id) => !next.has(id)).map((id) => `-${id}`),
      ...[...next.keys()].filter((id) => old.has(id) && old.get(id) !== next.get(id)).map((id) => `~${id}`),
    ];
    parts.push(marks.length ? `${key} ${marks.join(" ")}` : `${key} reordered`);
  }
  if (!parts.length) return "formatting";
  const summary = parts.join("; ");
  return summary.length > MAX_SUMMARY_CHARS ? `${summary.slice(0, MAX_SUMMARY_CHARS - 1)}…` : summary;
}

/** Thrown by `createManifestText` when the manifest is already there. */
export class ManifestExistsError extends Error {
  constructor(readonly manifestPath: string) {
    super(`Squad manifest already exists: ${manifestPath}`);
    this.name = "ManifestExistsError";
  }
}

/** Thrown when a write names the manifest it was made from and the manifest on disk is another. */
export class ManifestConflictError extends Error {
  constructor(readonly manifestPath: string) {
    super(`Squad manifest changed since it was read: ${manifestPath}`);
    this.name = "ManifestConflictError";
  }
}

/**
 * The one manifest writer. Replaces the manifest through a temp file and a rename, after keeping the
 * revision it replaces. A failure before the rename leaves the manifest as it was.
 */
export async function writeManifestText(
  manifestPath: string,
  text: string,
  change: ManifestChange = {},
  ops: ManifestWriteOps = fs,
  now: () => Date = () => new Date(),
): Promise<ManifestRevisionMeta> {
  return withWriteLock(manifestPath, () => writeManifestTextLocked(manifestPath, text, change, ops, now));
}

/** Holds the manifest lock across a read, edit, and history write. */
export function withManifestUpdate<T>(manifestPath: string, update: (write: ManifestTextWriter) => Promise<T>): Promise<T> {
  return withWriteLock(manifestPath, () => update((text, change = {}) => writeManifestTextLocked(manifestPath, text, change, fs)));
}

function parseManifestWorkflowChange(before: string, after: string): { from: SquadManifest; to: SquadManifest; workflowIds: string[] } | undefined {
  let previous: unknown;
  try {
    previous = JSON.parse(before);
  } catch {
    // A corrupted file has no runnable definition. Keep history restore available.
    return undefined;
  }
  if (!previous || typeof previous !== "object" || !("workflows" in previous) ||
      !Array.isArray(previous.workflows) || !previous.workflows.length) return undefined;
  let next: unknown;
  try {
    next = JSON.parse(after);
  } catch (error) {
    throw new SquadManifestError("Invalid workflow manifest", [formatErrorMessage(error)]);
  }
  if (JSON.stringify(previous.workflows) === JSON.stringify((next as { workflows?: unknown } | null)?.workflows)) return undefined;
  const from = parseSquadManifest(previous);
  if (!from.ok) return undefined;
  const to = parseSquadManifest(next);
  if (!to.ok) throw new SquadManifestError("Invalid workflow manifest", to.errors);
  const workflowIds = changedWorkflowIds(from.manifest, to.manifest);
  return workflowIds.length ? { from: from.manifest, to: to.manifest, workflowIds } : undefined;
}

async function withWorkflowRunLocks<T>(squadId: string, workflowIds: readonly string[], run: () => Promise<T>): Promise<T> {
  const [first, ...rest] = workflowIds;
  if (!first) return run();
  return withWorkflowRunLock(squadId, first, () => withWorkflowRunLocks(squadId, rest, run));
}

async function writeManifestTextLocked(
  manifestPath: string,
  text: string,
  change: ManifestChange,
  ops: ManifestWriteOps,
  now: () => Date = () => new Date(),
  createOnly = false,
): Promise<ManifestRevisionMeta> {
  const { stored, lastRev, current, head: previousHead } = await readState(manifestPath);
  if (createOnly && current) throw new ManifestExistsError(manifestPath);
  if (change.baseDigest !== undefined && current?.digest !== change.baseDigest) throw new ManifestConflictError(manifestPath);
  if (current?.text === text) return metaOf(current);
  const workflowChange = current ? parseManifestWorkflowChange(current.text, text) : undefined;
  const commit = async (): Promise<ManifestRevisionMeta> => {
    const head: ManifestRevisionMeta = {
      rev: lastRev + 1,
      digest: manifestDigest(text),
      at: now().toISOString(),
      actor: change.actor ?? DEFAULT_ACTOR,
      summary: change.summary ?? summarizeManifestChange(current?.text, text),
    };
    const headPath = headFile(manifestPath);
    const written: { archive?: string; head: boolean } = { head: false };
    try {
      await viaTempFile(manifestPath, text, async (tmp) => {
        if (current && !stored.includes(current.rev)) {
          const archivePath = revisionFile(manifestPath, current.rev);
          await atomicWrite(archivePath, serialize(current));
          written.archive = archivePath;
        }
        await atomicWrite(headPath, serialize(head));
        written.head = true;
        if (!createOnly) {
          await change.beforeReplace?.();
          return ops.rename(tmp, manifestPath);
        }
        await fs.link(tmp, manifestPath).catch((error: NodeJS.ErrnoException) => {
          throw error.code === "EEXIST" ? new ManifestExistsError(manifestPath) : error;
        });
        await fs.rm(tmp, { force: true }).catch(() => undefined);
      }, { ops });
    } catch (error) {
      const cleanup: Promise<void>[] = [];
      if (written.head) cleanup.push(previousHead ? atomicWrite(headPath, serialize(previousHead)) : fs.rm(headPath, { force: true }));
      if (written.archive) cleanup.push(fs.rm(written.archive, { force: true }));
      const failures = (await Promise.allSettled(cleanup)).filter((result) => result.status === "rejected");
      if (failures.length) throw new AggregateError([error, ...failures.map((failure) => failure.reason)], "Manifest write and cleanup failed");
      throw error;
    }
    if (current) {
      for (const old of stored.filter((revision) => revision !== current.rev).slice(SQUAD_HISTORY_MAX - 1)) {
        await fs.rm(revisionFile(manifestPath, old), { force: true }).catch(() => undefined);
      }
    }
    return head;
  };
  if (!workflowChange) return commit();
  // Hold sorted workflow run locks across both active-run verification and manifest rename so a
  // concurrent start cannot allocate a run for the replaced revision in between.
  return withWorkflowRunLocks(workflowChange.from.id, workflowChange.workflowIds, async () => {
    await guardWorkflowEdit(workflowChange.from, workflowChange.to, change.workboard);
    return commit();
  });
}

/** Creates a manifest exclusively with its initial history metadata. */
export async function createManifestText(
  manifestPath: string,
  text: string,
  change: ManifestChange = {},
  now: () => Date = () => new Date(),
): Promise<ManifestRevisionMeta> {
  return withWriteLock(manifestPath, () => writeManifestTextLocked(manifestPath, text, change, fs, now, true));
}

/** The current revision and the kept ones before it, newest first. */
export async function listManifestHistory(manifestPath: string): Promise<ManifestHistory> {
  const { stored, current } = await readState(manifestPath);
  const revisions = (await readRevisions(manifestPath, stored.filter((rev) => !current || rev < current.rev))).map(metaOf);
  return { ...(current ? { current: metaOf(current) } : {}), revisions };
}

/** One revision with its text; without `rev`, the manifest on disk. */
export async function readManifestRevision(manifestPath: string, rev?: number): Promise<ManifestRevision | undefined> {
  const { stored, current } = await readState(manifestPath);
  if (rev === undefined || rev === current?.rev) return current;
  return stored.includes(rev) && (!current || rev < current.rev) ? storedRevision(manifestPath, rev) : undefined;
}

/** Makes a kept revision the manifest again. */
export async function restoreManifestRevision(
  manifestPath: string,
  rev: number,
  change: ManifestChange = {},
  now?: () => Date,
): Promise<ManifestRevisionMeta> {
  return withWriteLock(manifestPath, () => restoreManifestRevisionLocked(manifestPath, rev, change, now));
}

async function restoreManifestRevisionLocked(
  manifestPath: string,
  rev: number,
  change: ManifestChange,
  now?: () => Date,
): Promise<ManifestRevisionMeta> {
  const revision = await readManifestRevision(manifestPath, rev);
  if (!revision) throw new Error(`revision ${rev} is not kept for ${manifestPath}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(revision.text);
  } catch (error) {
    throw new SquadManifestError(`revision ${rev} is not valid JSON`, [formatErrorMessage(error)]);
  }
  const text = revision.text;
  const checked = parseSquadManifest(parsed);
  if (!checked.ok) throw new SquadManifestError(`revision ${rev} is not a valid squad manifest`, checked.errors);
  return writeManifestTextLocked(manifestPath, text, { ...change, summary: change.summary ?? `restored revision ${rev}` }, fs, now);
}

/** Restores the revision before the current one. */
export async function undoManifestChange(
  manifestPath: string,
  change: ManifestChange = {},
  now?: () => Date,
): Promise<{ restored: number; current: ManifestRevisionMeta }> {
  return withWriteLock(manifestPath, async () => {
    const { current, revisions } = await listManifestHistory(manifestPath);
    const previous = revisions[0];
    if (!current || !previous) throw new Error(`no earlier revision is kept for ${manifestPath}`);
    const head = await restoreManifestRevisionLocked(manifestPath, previous.rev, { ...change, summary: change.summary ?? `undid revision ${current.rev}` }, now);
    return { restored: previous.rev, current: head };
  });
}

/** Raises one part of the squad's version as one locked read and write; no other key of the manifest changes. */
export async function bumpManifestVersion(
  manifestPath: string,
  part: SquadVersionPart,
  change: ManifestChange = {},
): Promise<{ from: string; to: string; current: ManifestRevisionMeta }> {
  return withManifestUpdate(manifestPath, async (write) => {
    let raw: unknown;
    try {
      raw = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    } catch (error) {
      throw new SquadManifestError(`Squad manifest could not be read: ${manifestPath}`, [formatErrorMessage(error)]);
    }
    const checked = parseSquadManifest(raw);
    if (!checked.ok) throw new SquadManifestError(`Invalid squad manifest: ${manifestPath}`, checked.errors);
    const from = checked.manifest.version;
    const to = bumpSquadVersion(from, part);
    const source = raw as Record<string, unknown>;
    const next: Record<string, unknown> = { schemaVersion: source.schemaVersion, version: to };
    for (const [key, value] of Object.entries(source)) if (!(key in next)) next[key] = value;
    const current = await write(serialize(next), { ...change, summary: change.summary ?? `version ${from} to ${to}` });
    return { from, to, current };
  });
}
