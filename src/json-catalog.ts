// A catalog of JSON files, one entry per file: the folder the plugin ships, then the squad's own.
import path from "node:path";

import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";

export type JsonCatalogSkip = { file: string; reason: string };

export type JsonCatalogDeps = {
  shippedDir: string;
  userDir?: string;
  readDir: (dir: string) => Promise<string[]>;
  readFile: (path: string) => Promise<string>;
};

type EntrySchema<T> = {
  safeParse(value: unknown):
    | { success: true; data: T }
    | { success: false; error: { issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }> } };
};

/**
 * Every valid entry of the shipped folder, then of the user folder, whose entry replaces a shipped
 * one with the same id. Never throws. A folder that does not exist adds nothing; a folder that
 * cannot be listed, and a file that cannot be read, is not JSON or fails the schema, is recorded
 * in skipped.
 */
export async function loadJsonCatalog<T extends { id: string }>(
  schema: EntrySchema<T>,
  deps: JsonCatalogDeps,
): Promise<{ entries: T[]; shipped: T[]; skipped: JsonCatalogSkip[] }> {
  const byId = new Map<string, T>();
  const skipped: JsonCatalogSkip[] = [];
  async function mergeDir(dir: string): Promise<void> {
    let names: string[];
    try {
      names = await deps.readDir(dir);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") skipped.push({ file: dir, reason: formatErrorMessage(error) });
      return;
    }
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const file = path.join(dir, name);
      let parsed: unknown;
      try {
        parsed = JSON.parse(await deps.readFile(file));
      } catch (error) {
        skipped.push({ file, reason: formatErrorMessage(error) });
        continue;
      }
      const result = schema.safeParse(parsed);
      if (!result.success) {
        skipped.push({
          file,
          reason: result.error.issues
            .map((issue) => (issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message))
            .join("; "),
        });
        continue;
      }
      byId.set(result.data.id, result.data);
    }
  }
  await mergeDir(deps.shippedDir);
  const shipped = [...byId.values()];
  if (deps.userDir) await mergeDir(deps.userDir);
  return { entries: [...byId.values()], shipped, skipped };
}
