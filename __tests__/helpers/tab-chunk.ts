import { readFileSync } from "node:fs";

/** The text of one tab runtime chunk, named by its path under src/control-ui without the extension. */
export function tabChunk(name: string): string {
  return readFileSync(new URL("../../src/control-ui/" + name + ".js", import.meta.url), "utf8");
}
