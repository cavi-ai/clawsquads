import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { checkTab } from "../../scripts/check-tab.mjs";

const where = (d: ts.Diagnostic) => {
  const at = d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start) : undefined;
  return { file: d.file ? path.basename(d.file.fileName) : "", line: at ? at.line + 1 : 0, code: d.code, message: ts.flattenDiagnosticMessageText(d.messageText, " ") };
};

describe("the tab's modules under the type checker", () => {
  it("has no error across its modules and the rules they import from the server", () => {
    const { files, diagnostics } = checkTab();
    expect(files).toBeGreaterThan(50);
    expect(diagnostics.map(where).map((d) => d.file + ":" + d.line + " TS" + d.code + " " + d.message)).toEqual([]);
  }, 120_000);

  it("reports a module that calls a name nothing declares or imports, or passes more arguments than a function takes", () => {
    const { diagnostics } = checkTab({
      "src/control-ui/panel/panel-app/zz-check.js":
        'import { esc } from "./core/01-squad-query.js";\nimport { computeWaves } from "../../../tab-rules/workflow-waves.js";\nexport function zzCheck() {\n  notDeclaredAnywhere();\n  return esc(1, 2, 3) + computeWaves({}, {}, {});\n}\n',
    });
    expect(diagnostics.map(where).filter((d) => d.file === "zz-check.js").map((d) => [d.line, d.code])).toEqual([[4, 2304], [5, 2554], [5, 2554]]);
  }, 120_000);
});
