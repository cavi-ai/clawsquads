// One directory listing for the panel's Browse buttons: sub-folders only, hidden ones last, with the
// parent and the home folder. Read-only. The shape mirrors the host's own `fs.listDir` result
// (src/infra/host-directory-listing.ts), but runs in this process: `openclaw gateway call fs.listDir`
// carries only the write scope (the CLI asks for the least privilege a method needs), and the host
// then clamps a write-scoped caller to configured agent workspaces and refuses every other folder with
// "missing scope: operator.admin" — a project folder is rarely inside one.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type DirEntry = { name: string; path: string; hidden?: true };
export type DirListing = { path: string; parent?: string; home: string; entries: DirEntry[] };
export type ListDir = (dir: string) => Promise<DirListing>;

/** Lists one absolute directory; an empty `dir` lists the home folder. Rejects with the fs error
 * (ENOENT, ENOTDIR, EACCES) when it cannot be read. */
export async function listDirectories(dir: string): Promise<DirListing> {
  const home = os.homedir();
  const resolved = path.resolve(dir || home);
  const dirents = await fs.readdir(resolved, { withFileTypes: true });
  const entries: DirEntry[] = [];
  for (const dirent of dirents) {
    const entryPath = path.join(resolved, dirent.name);
    let isDirectory = dirent.isDirectory();
    if (dirent.isSymbolicLink()) {
      // A linked checkout stays pickable; an unreadable target drops out.
      isDirectory = await fs.stat(entryPath).then(
        (stat) => stat.isDirectory(),
        () => false,
      );
    }
    if (isDirectory) {
      entries.push({ name: dirent.name, path: entryPath, ...(dirent.name.startsWith(".") ? { hidden: true as const } : {}) });
    }
  }
  entries.sort((a, b) => {
    if (Boolean(a.hidden) !== Boolean(b.hidden)) {
      return a.hidden ? 1 : -1;
    }
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
  const parent = path.dirname(resolved);
  return { path: resolved, ...(parent !== resolved ? { parent } : {}), home, entries };
}
