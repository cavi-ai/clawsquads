import path from "node:path";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "..");
const FIXTURES = "__tests__/fixtures/lint";

async function reports(fixture: string): Promise<string[]> {
  const eslint = new ESLint({
    cwd: ROOT,
    overrideConfig: [{ files: [`${FIXTURES}/*.ts`], languageOptions: { parserOptions: { project: [`./${FIXTURES}/tsconfig.json`] } } }],
  });
  const [result] = await eslint.lintFiles([`${FIXTURES}/${fixture}`]);
  return result!.messages.map((message) => `${message.line}: ${message.ruleId}`);
}

describe("the lint rules", () => {
  it("report a promise nothing awaits and a catch block with nothing in it", async () => {
    expect(await reports("unawaited-and-empty.ts")).toEqual(["6: @typescript-eslint/no-floating-promises", "9: no-empty"]);
  });

  it("report a caught error formatted by hand", async () => {
    expect(await reports("hand-formatted-error.ts")).toEqual(["2: no-restricted-syntax"]);
  });
});
