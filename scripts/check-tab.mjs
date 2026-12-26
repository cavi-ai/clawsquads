// Type-checks the tab's browser modules (tsconfig.tab.json). The server modules they import are
// checked under tsconfig.json's stricter options, so only the tab modules' own diagnostics count here.
// Usage: node scripts/check-tab.mjs
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The tab modules' own diagnostics. `extra` adds modules that exist only for the check, keyed by
 * their path from the repo root.
 */
export function checkTab(extra = {}) {
  const read = ts.readConfigFile(path.join(root, "tsconfig.tab.json"), ts.sys.readFile);
  if (read.error) throw new Error(ts.flattenDiagnosticMessageText(read.error.messageText, "\n"));
  const config = ts.parseJsonConfigFileContent(read.config, ts.sys, root);
  const virtual = new Map(Object.entries(extra).map(([file, text]) => [path.join(root, file), text]));
  const host = ts.createCompilerHost(config.options);
  const readFile = host.readFile.bind(host);
  const fileExists = host.fileExists.bind(host);
  host.readFile = (file) => virtual.get(path.resolve(file)) ?? readFile(file);
  host.fileExists = (file) => virtual.has(path.resolve(file)) || fileExists(file);
  const files = [...config.fileNames, ...virtual.keys()];
  const program = ts.createProgram(files, config.options, host);
  const own = new Set(files.map((file) => path.resolve(file)));
  const diagnostics = [...config.errors, ...ts.getPreEmitDiagnostics(program)].filter((d) => !d.file || own.has(path.resolve(d.file.fileName)));
  return { files: files.length, diagnostics };
}

if (import.meta.main) {
  const { files, diagnostics } = checkTab();
  if (diagnostics.length) {
    const host = { getCanonicalFileName: (f) => f, getCurrentDirectory: () => root, getNewLine: () => "\n" };
    console.error(ts.formatDiagnostics(diagnostics, host));
    console.error(`check-tab: ${diagnostics.length} errors`);
    process.exit(1);
  }
  console.log(`check-tab: ${files} tab modules type-check`);
}
