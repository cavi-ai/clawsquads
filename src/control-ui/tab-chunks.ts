// The tab's runtime is browser JavaScript kept as ES modules beside the module that serves it. The
// server never runs them: it reads them as text and joins them into one classic script, and the build
// copies them next to the compiled module.
import { readFileSync } from "node:fs";

const IMPORT = /^import \{[^}]*\} from "[^"]+";$/;
const EXPORT = /^export (?=(?:async )?function |var )/;

/**
 * The modules `names` in the folder `dir`, in that order, as one script. A module opens with its
 * imports, one per line, and exports only function and var declarations; the script drops the
 * imports and the `export` keywords, so every module's names share the script's one scope.
 */
export function readTabModules(dir: URL, names: readonly string[]): string {
  return names.map((name) => moduleScript(name, readFileSync(new URL(name + ".js", dir), "utf8"))).join("");
}

function moduleScript(name: string, text: string): string {
  const lines = text.split(/\r?\n/);
  let body = 0;
  while (body < lines.length && IMPORT.test(lines[body]!)) body += 1;
  return lines
    .slice(body)
    .map((line, index) => {
      const at = `${name}.js:${body + index + 1}`;
      if (/^import\b/.test(line)) throw new Error(`${at}: a tab module's imports come first, one per line`);
      if (!/^export\b/.test(line)) return line;
      if (!EXPORT.test(line)) throw new Error(`${at}: a tab module exports only function and var declarations`);
      return line.replace(EXPORT, "");
    })
    .join("\n");
}
