// The ClawClip browser extension ships as <packageRoot>/clawclip and is loaded unpacked from there.

import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The extension folder beside package.json, or undefined when this install carries none. */
export function resolveClipExtensionDir(startDir: string = path.dirname(fileURLToPath(import.meta.url))): string | undefined {
  let dir = startDir;
  while (dir !== path.dirname(dir)) {
    const candidate = path.join(dir, "clawclip");
    if (existsSync(path.join(dir, "package.json")) && existsSync(path.join(candidate, "manifest.json"))) return candidate;
    dir = path.dirname(dir);
  }
  return undefined;
}
