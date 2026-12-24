// The tab's runtime is browser JavaScript kept in .js files beside the module that serves it. The
// server never runs those files: it reads them as text, and the build copies them next to the
// compiled module.
import { readFileSync } from "node:fs";

const TOKEN = /__TAB_([A-Z0-9_]+)__/g;

/**
 * The text of the chunks `names` in the folder `dir`, in that order. A chunk names a value the
 * server owns as `__TAB_NAME__`; each such token becomes the JSON of `values[NAME]`.
 */
export function readTabChunks(dir: URL, names: readonly string[], values: Readonly<Record<string, unknown>> = {}): string {
  const used = new Set<string>();
  const text = names
    .map((name) => readFileSync(new URL(name + ".js", dir), "utf8"))
    .join("")
    .replace(TOKEN, (token, key: string) => {
      if (!(key in values)) throw new Error("tab chunk names " + token + ", which the server does not provide");
      used.add(key);
      return JSON.stringify(values[key]);
    });
  const unused = Object.keys(values).filter((key) => !used.has(key));
  if (unused.length) throw new Error("no tab chunk names " + unused.map((key) => "__TAB_" + key + "__").join(", "));
  return text;
}
