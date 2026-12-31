// The manifest is read on demand and cached by (path, mtime, size), so a squad edit — from the CLI,
// an editor, or the control-UI tab — lands on the next call without a gateway restart, and a missing
// manifest never blocks plugin load. `invalidate()` exists for the one writer that knows it changed
// the file: the panel's manifest route.
import { statSync } from "node:fs";

import { readSquadManifestSync, type SquadManifestLogger } from "./squad-manifest-file-sync.js";
import type { SquadManifest } from "./squad-manifest.js";

export type ManifestStat = { mtimeMs: number; size: number; ino?: number; ctimeMs?: number };

export type ManifestReader = {
  get(): SquadManifest | null;
  invalidate(): void;
};

export type ManifestReaderDeps = {
  getPath: () => string | undefined;
  logger?: SquadManifestLogger;
  /** Injected in tests. Undefined means the file is absent. */
  stat?: (manifestPath: string) => ManifestStat | undefined;
};

function defaultStat(manifestPath: string): ManifestStat | undefined {
  try {
    const stat = statSync(manifestPath);
    return { mtimeMs: stat.mtimeMs, size: stat.size, ino: stat.ino, ctimeMs: stat.ctimeMs };
  } catch {
    // No such file.
    return undefined;
  }
}

export function createManifestReader(deps: ManifestReaderDeps): ManifestReader {
  const stat = deps.stat ?? defaultStat;
  let cached: { path: string; stat: ManifestStat | undefined; manifest: SquadManifest | null } | undefined;

  return {
    get() {
      const manifestPath = deps.getPath();
      if (!manifestPath) {
        return null;
      }
      const current = stat(manifestPath);
      const fresh =
        cached !== undefined &&
        cached.path === manifestPath &&
        cached.stat?.mtimeMs === current?.mtimeMs &&
        cached.stat?.size === current?.size &&
        cached.stat?.ino === current?.ino &&
        cached.stat?.ctimeMs === current?.ctimeMs;
      if (fresh) {
        return cached!.manifest;
      }
      const manifest = readSquadManifestSync(manifestPath, deps.logger);
      cached = { path: manifestPath, stat: current, manifest };
      return manifest;
    },
    invalidate() {
      cached = undefined;
    },
  };
}
