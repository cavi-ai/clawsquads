import { describe, expect, it } from "vitest";

import { checkTabRuntime } from "../helpers/tab-typecheck.js";

describe("the tab's script under the type checker", () => {
  it("has no error across its chunks and the rules it shares with the server", () => {
    const found = checkTabRuntime().map((d) => d.file + ":" + d.line + " TS" + d.code + " " + d.message);
    expect(found).toEqual([]);
  }, 120_000);

  it("reports a chunk that calls a name nothing declares, or passes more arguments than a function takes", () => {
    const found = checkTabRuntime({
      "zz-check.js": "function zzCheck() {\n  notDeclaredAnywhere();\n  return esc(1, 2, 3) + computeWaves({}, {}, {});\n}\n",
    }).filter((d) => d.file.endsWith("zz-check.js"));
    expect(found.map((d) => [d.line, d.code])).toEqual([[2, 2304], [3, 2554], [3, 2554]]);
  }, 120_000);
});
