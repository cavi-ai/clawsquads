// Where the plugin's packaged folders are. A module compiles to dist/src but runs from src under the
// test transformer, so a fixed relative depth would be wrong in one of the two.
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The plugin's own <packageRoot>/<name> folder: beside the nearest package.json upward from
 * startDir that has the folder next to it. A nested dependency carries its own package.json but
 * not the folder, so a package.json alone is not enough.
 */
export function resolvePackageDir(name: string, startDir: string = path.dirname(fileURLToPath(import.meta.url))): string {
  let dir = startDir;
  while (dir !== path.dirname(dir)) {
    const candidate = path.join(dir, name);
    if (existsSync(path.join(dir, "package.json")) && existsSync(candidate)) return candidate;
    dir = path.dirname(dir);
  }
  throw new Error(`Could not locate the clawsquads package root to resolve ${name}.`);
}
