import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

import { TAB_RULE_SETS } from "../../src/tab-rules/index.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CHUNK_DIRS = ["src/control-ui/panel/panel-app", "src/control-ui/library/library-app", "src/control-ui/inference/inference-app"];
const RULES_FILE = path.join(root, "src/tab-rules/served-rules.js");

/** The rules as the tab declares them: each function's own source, each constant as a name. */
function servedRules(): string {
  return TAB_RULE_SETS.flatMap((set) => [
    ...Object.keys(set.constants ?? {}).map((name) => "/** @type {any} */ var " + name + ";"),
    ...set.functions.map(String),
  ]).join("\n");
}

export type TabDiagnostic = { file: string; line: number; code: number; message: string };

/**
 * Type-checks the tab's script as the browser runs it: every chunk and the rules in one global
 * scope. `extra` adds chunks that exist only for the check, by file name.
 */
export function checkTabRuntime(extra: Record<string, string> = {}): TabDiagnostic[] {
  const virtual = new Map<string, string>([[RULES_FILE, servedRules()]]);
  for (const [name, text] of Object.entries(extra)) virtual.set(path.join(root, CHUNK_DIRS[0]!, name), text);
  const chunks = CHUNK_DIRS.flatMap((dir) =>
    readdirSync(path.join(root, dir), { recursive: true }).map(String).filter((name) => name.endsWith(".js")).sort().map((name) => path.join(root, dir, name)),
  );
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
    allowJs: true,
    checkJs: true,
    strict: false,
    alwaysStrict: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const readFile = host.readFile.bind(host);
  const fileExists = host.fileExists.bind(host);
  host.readFile = (file) => virtual.get(path.resolve(file)) ?? readFile(file);
  host.fileExists = (file) => virtual.has(path.resolve(file)) || fileExists(file);
  const program = ts.createProgram([...chunks, ...virtual.keys(), path.join(root, "__tests__/helpers/tab-globals.d.ts")], options, host);
  return ts.getPreEmitDiagnostics(program).map((diagnostic) => {
    const at = diagnostic.file && diagnostic.start !== undefined ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start) : undefined;
    return {
      file: diagnostic.file ? path.relative(root, diagnostic.file.fileName) : "",
      line: at ? at.line + 1 : 0,
      code: diagnostic.code,
      message: ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
    };
  });
}
