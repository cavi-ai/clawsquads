// The second adapter of a member folder: its files live in a map, so a test needs no disk. It
// answers the calls the plugin makes the way the guarded folder on disk does, refusals included.
import path from "node:path";

import { FsSafeError } from "openclaw/plugin-sdk/security-runtime";

import type { MemberFolder } from "./member-folder.js";

export type MemoryMemberFolder = MemberFolder & {
  /** Every file, by its path relative to the folder. */
  readonly files: Map<string, Buffer>;
};

type DirEntry = Awaited<ReturnType<MemberFolder["list"]>>[number] & object;
type FsSafeCode = ConstructorParameters<typeof FsSafeError>[0];

const refuse = (code: FsSafeCode, relativePath: string): never => {
  throw new FsSafeError(code, `${code}: ${relativePath}`);
};

/** `seed` is the folder's first content; `maxBytes` caps what one read returns. */
export function memoryMemberFolder(
  dir: string,
  seed: Record<string, string | Buffer> = {},
  options: { maxBytes?: number } = {},
): MemoryMemberFolder {
  const files = new Map<string, Buffer>();
  const dirs = new Set<string>([""]);
  let clock = 0;
  const written = new Map<string, number>();

  const locate = (relativePath: string, outside: FsSafeCode = "outside-workspace", absolute: FsSafeCode = "outside-workspace"): string => {
    if (path.isAbsolute(relativePath)) {
      const inside = path.relative(dir, relativePath);
      if (inside.startsWith("..") || path.isAbsolute(inside)) return refuse(absolute, relativePath);
      relativePath = inside;
    }
    const normal = path.posix.normalize(relativePath.split(path.sep).join("/"));
    if (normal === ".." || normal.startsWith("../")) return refuse(outside, relativePath);
    return normal === "." ? "" : normal.replace(/\/$/, "");
  };
  const parentOf = (key: string): string => (key.includes("/") ? key.slice(0, key.lastIndexOf("/")) : "");
  const makeDirs = (key: string, relativePath: string, onFile: FsSafeCode = "path-alias"): void => {
    const parts = key ? key.split("/") : [];
    for (let depth = 1; depth <= parts.length; depth++) {
      const at = parts.slice(0, depth).join("/");
      if (files.has(at)) refuse(depth === parts.length ? onFile : "path-alias", relativePath);
      dirs.add(at);
    }
  };
  const put = (key: string, data: string | Buffer): void => {
    files.set(key, Buffer.isBuffer(data) ? Buffer.from(data) : Buffer.from(data, "utf8"));
    written.set(key, ++clock);
  };
  const entry = (key: string): DirEntry => {
    const isFile = files.has(key);
    return {
      name: key.slice(key.lastIndexOf("/") + 1),
      isFile,
      isDirectory: !isFile,
      isSymbolicLink: false,
      size: isFile ? files.get(key)!.length : 0,
      mtimeMs: written.get(key) ?? 0,
      dev: 0,
      gid: 0,
      ino: 0,
      mode: isFile ? 0o100600 : 0o040700,
      nlink: 1,
      uid: 0,
    } as DirEntry;
  };
  const children = (key: string): string[] =>
    [...files.keys(), ...dirs].filter((other) => other !== "" && other !== key && parentOf(other) === key);

  for (const [relativePath, data] of Object.entries(seed)) {
    const key = locate(relativePath);
    makeDirs(parentOf(key), relativePath);
    put(key, data);
  }

  const readBytes: MemberFolder["readBytes"] = async (relativePath, readOptions) => {
    const key = locate(relativePath);
    if (dirs.has(key)) return refuse("not-file", relativePath);
    const data = files.get(key);
    if (!data) return refuse("not-found", relativePath);
    const cap = readOptions?.maxBytes ?? options.maxBytes;
    if (cap !== undefined && data.length > cap) return refuse("too-large", relativePath);
    return Buffer.from(data);
  };

  const list = (async (relativePath: string, listOptions?: { withFileTypes?: boolean }) => {
    const key = locate(relativePath, "invalid-path");
    if (!dirs.has(key)) return refuse("not-found", relativePath);
    const found = children(key);
    return listOptions?.withFileTypes ? found.map(entry) : found.map((child) => child.slice(child.lastIndexOf("/") + 1));
  }) as MemberFolder["list"];

  const stat = (async (relativePath: string) => {
    const key = locate(relativePath, "invalid-path", "invalid-path");
    if (!files.has(key) && !dirs.has(key)) return refuse("not-found", relativePath);
    return entry(key);
  }) as MemberFolder["stat"];

  return {
    rootDir: dir,
    rootReal: dir,
    files,
    readBytes,
    readText: async (relativePath, readOptions) => (await readBytes(relativePath, readOptions)).toString(readOptions?.encoding ?? "utf8"),
    list,
    stat,
    mkdir: async (relativePath) => {
      makeDirs(locate(relativePath, "invalid-path"), relativePath, "not-file");
    },
    write: async (relativePath, data, writeOptions) => {
      const key = locate(relativePath, "path-alias");
      if (key === "" || dirs.has(key)) return refuse("not-file", relativePath);
      if (writeOptions?.mkdir !== false) makeDirs(parentOf(key), relativePath);
      else if (!dirs.has(parentOf(key))) return refuse("not-found", relativePath);
      if (writeOptions?.overwrite === false && files.has(key)) return refuse("already-exists", relativePath);
      put(key, data);
    },
    remove: async (relativePath) => {
      const key = locate(relativePath, "invalid-path");
      if (files.delete(key)) return;
      if (!dirs.has(key) || key === "") return refuse("not-found", relativePath);
      if (children(key).length) return refuse("not-empty", relativePath);
      dirs.delete(key);
    },
  };
}
