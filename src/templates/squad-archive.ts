// One squad export as a single file: a gzip-compressed tar of squad-export.json and each member's
// Template package. The reader accepts plain files with plain relative paths and nothing else.
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";

import type { TemplateExportResult } from "./template-export.js";

const BLOCK = 512;
const MAX_UNPACKED_BYTES = 64 * 1024 * 1024;
export const MAX_SQUAD_ARCHIVE_BYTES = MAX_UNPACKED_BYTES + 64 * 1024;
const MAX_FILES = 2000;

export type ArchiveFile = { path: string; contents: Buffer };
export type ArchiveEntry = { path: string; bytes: number; sha256: string };
export type SquadArchiveInfo = { path: string; sha256: string; bytes: number; files: number };
export type SquadArchiveRead = { ok: true; sha256: string; files: ArchiveFile[] } | { ok: false; errors: string[] };

export const sha256Hex = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex");

/** Why a path may not be in an archive: it must be relative, use forward slashes and hold no empty, "." or ".." part. */
export function archivePathError(name: string): string | undefined {
  const unsafe =
    !name || /[\x00-\x1f\\:<>"|?*]/.test(name) ||
    name.split("/").some((part) => !part || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
  return unsafe ? `unsafe path ${JSON.stringify(name)}` : undefined;
}

type SeenPaths = { files: Set<string>; folders: Set<string> };
const seenPaths = (): SeenPaths => ({ files: new Set(), folders: new Set() });

/** Why `name` cannot join the paths seen so far, compared without case or Unicode form; otherwise records it. */
function pathClash(seen: SeenPaths, name: string): string | undefined {
  const parts = name.split("/");
  const key = (count: number): string => parts.slice(0, count).join("/").normalize("NFC").toLowerCase();
  const whole = key(parts.length);
  if (seen.files.has(whole)) return `duplicate path ${JSON.stringify(name)}`;
  const parents = parts.slice(0, -1).map((_, index) => index + 1);
  const blocked = seen.folders.has(whole) ? parts.length : parents.find((count) => seen.files.has(key(count)));
  if (blocked !== undefined) return `${JSON.stringify(parts.slice(0, blocked).join("/"))} is a file and a folder in the same archive`;
  seen.files.add(whole);
  for (const count of parents) seen.folders.add(key(count));
  return undefined;
}

function splitName(name: string): { name: string; prefix: string } | undefined {
  if (Buffer.byteLength(name) <= 100) return { name, prefix: "" };
  for (let at = name.indexOf("/"); at >= 0; at = name.indexOf("/", at + 1)) {
    const prefix = name.slice(0, at);
    const rest = name.slice(at + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(rest) <= 100) return { name: rest, prefix };
  }
  return undefined;
}

function headerSum(block: Buffer): number {
  let sum = 0;
  for (let index = 0; index < BLOCK; index += 1) sum += index >= 148 && index < 156 ? 32 : block[index]!;
  return sum;
}

function header(file: ArchiveFile): Buffer {
  const split = splitName(file.path);
  if (!split) throw new Error(`path too long for the archive: ${file.path}`);
  const block = Buffer.alloc(BLOCK);
  block.write(split.name, 0, 100, "utf8");
  block.write("0000644\0", 100, 8, "ascii");
  block.write("0000000\0", 108, 8, "ascii");
  block.write("0000000\0", 116, 8, "ascii");
  block.write(`${file.contents.length.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
  block.write("00000000000\0", 136, 12, "ascii");
  block.write("0", 156, 1, "ascii");
  block.write("ustar\0", 257, 6, "ascii");
  block.write("00", 263, 2, "ascii");
  block.write(split.prefix, 345, 155, "utf8");
  block.write(`${headerSum(block).toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return block;
}

/** Packs the files in path order with fixed times and modes, so the same files always give the same bytes. */
export function packSquadArchive(files: readonly ArchiveFile[]): { bytes: Buffer; sha256: string } {
  if (!files.length || files.length > MAX_FILES) throw new Error(`a squad archive holds between 1 and ${MAX_FILES} files`);
  const size = files.reduce((total, file) => total + BLOCK + Math.ceil(file.contents.length / BLOCK) * BLOCK, 2 * BLOCK);
  if (size > MAX_UNPACKED_BYTES) throw new Error("a squad archive holds at most 64 MiB before compression");
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const parts: Buffer[] = [];
  const seen = seenPaths();
  for (const file of sorted) {
    const unsafe = archivePathError(file.path) ?? pathClash(seen, file.path);
    if (unsafe) throw new Error(unsafe);
    parts.push(header(file), file.contents, Buffer.alloc((BLOCK - (file.contents.length % BLOCK)) % BLOCK));
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  const bytes = gzipSync(Buffer.concat(parts), { level: 9 });
  return { bytes, sha256: sha256Hex(bytes) };
}

function field(block: Buffer, start: number, length: number): string {
  const slice = block.subarray(start, start + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end < 0 ? length : end).toString("utf8");
}

/** A header number: octal digits and nothing else. */
function octal(block: Buffer, start: number, length: number): number | undefined {
  const text = field(block, start, length).trim();
  return /^[0-7]+$/.test(text) ? Number.parseInt(text, 8) : undefined;
}

/** Reads an archive into memory, or says why it is not one this plugin wrote. Nothing is written. */
export function readSquadArchive(bytes: Buffer): SquadArchiveRead {
  const refuse = (error: string): SquadArchiveRead => ({ ok: false, errors: [error] });
  if (bytes.length > MAX_SQUAD_ARCHIVE_BYTES) return refuse("the compressed squad archive is too large");
  let tar: Buffer;
  try {
    tar = gunzipSync(bytes, { maxOutputLength: MAX_UNPACKED_BYTES });
  } catch (error) {
    return refuse(`not a squad archive: ${formatErrorMessage(error)}`);
  }
  const files: ArchiveFile[] = [];
  const seen = seenPaths();
  let at = 0;
  let ended = false;
  while (at + BLOCK <= tar.length) {
    const block = tar.subarray(at, at + BLOCK);
    if (block.every((byte) => byte === 0)) {
      if (at + 2 * BLOCK > tar.length) return refuse("the archive is cut off before its end");
      if (tar.subarray(at + BLOCK).some((byte) => byte !== 0)) return refuse("the archive contains data after its end");
      ended = true;
      break;
    }
    if (octal(block, 148, 8) !== headerSum(block)) return refuse(`not a squad archive: bad header at byte ${at}`);
    const prefix = field(block, 345, 155);
    const name = prefix ? `${prefix}/${field(block, 0, 100)}` : field(block, 0, 100);
    const type = block[156];
    if (type !== 0x30 && type !== 0) return refuse(`${JSON.stringify(name)}: a squad archive holds plain files only`);
    const unsafe = archivePathError(name);
    if (unsafe) return refuse(unsafe);
    const size = octal(block, 124, 12);
    if (size === undefined) return refuse(`${JSON.stringify(name)}: the size field is not a number`);
    if (at + BLOCK + size > tar.length) return refuse(`${JSON.stringify(name)}: the archive ends before the file does`);
    if (files.length >= MAX_FILES) return refuse(`a squad archive holds at most ${MAX_FILES} files`);
    const clash = pathClash(seen, name);
    if (clash) return refuse(clash);
    files.push({ path: name, contents: Buffer.from(tar.subarray(at + BLOCK, at + BLOCK + size)) });
    at += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
  }
  if (!ended) return refuse("the archive is cut off before its end");
  if (!files.length) return refuse("the archive holds no file");
  return { ok: true, sha256: sha256Hex(bytes), files };
}

export const archiveEntries = (files: readonly ArchiveFile[]): ArchiveEntry[] =>
  files.map((file) => ({ path: file.path, bytes: file.contents.length, sha256: sha256Hex(file.contents) }));

/** Writes files under `targetDir`; a file that is already there is an error, never overwritten. */
export async function writeArchiveFiles(files: readonly ArchiveFile[], targetDir: string): Promise<void> {
  for (const file of files) {
    const target = path.join(targetDir, ...file.path.split("/"));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, file.contents, { flag: "wx" });
  }
}

/** Packs what an export wrote, the squad file and each member's package, into one archive file. */
export async function archiveSquadExport(exported: Pick<TemplateExportResult, "squadFile" | "members">, archivePath: string): Promise<SquadArchiveInfo> {
  const files: ArchiveFile[] = [{ path: path.basename(exported.squadFile), contents: await fs.readFile(exported.squadFile) }];
  for (const member of exported.members) {
    for (const file of member.files) {
      files.push({ path: `${member.id}/${file.split(path.sep).join("/")}`, contents: await fs.readFile(path.join(member.packageDir, file)) });
    }
  }
  const packed = packSquadArchive(files);
  const target = path.resolve(archivePath);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, packed.bytes, { flag: "wx" });
  return { path: target, sha256: packed.sha256, bytes: packed.bytes.length, files: files.length };
}
