// Builds the native OpenClaw Control UI plugin build: dist/control-ui/index.js, the modules it
// imports, and index.css. The gateway serves every .js file in that folder next to the entry, so
// each source module is transpiled to a file of its own and the entry reaches them by relative import.
// Uses TypeScript transpilation only and forbids bare imports so the browser loads zero external deps.
// Usage: node scripts/build-control-ui.mjs [outDir]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const nativeDir = path.join(root, "src/control-ui/native");
const cssPath = path.join(nativeDir, "index.css");
const defaultOutDir = path.join(root, "dist/control-ui");
const outDir = path.resolve(process.argv[2] ?? defaultOutDir);

const fail = (message) => {
  console.error(`build-control-ui: ${message}`);
  process.exit(1);
};

// entry.ts becomes index.js, the file the manifest names; every other module keeps its name.
const outName = (name) => (name === "entry.ts" ? "index.js" : name.replace(/\.ts$/, ".js"));
const sources = fs.readdirSync(nativeDir).filter((name) => name.endsWith(".ts")).sort();
// The notice contract also ships with the gateway. The browser may only load sibling assets.
const contract = "../../notice-contract.ts";
sources.push(contract);
if (sources.includes("index.ts")) fail("src/control-ui/native/index.ts would overwrite the entry");

function browserImports(name, output) {
  const source = ts.createSourceFile(name, output, ts.ScriptTarget.ES2022, false, ts.ScriptKind.JS);
  const imports = [];
  function visit(node) {
    let specifier;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      specifier = node.moduleSpecifier;
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      specifier = node.arguments[0];
      if (!specifier || !ts.isStringLiteralLike(specifier)) fail(`${name} contains a non-static module import`);
    }
    if (specifier && ts.isStringLiteralLike(specifier)) {
      if (!specifier.text.startsWith("./") && !specifier.text.startsWith("../")) {
        fail(`${name} contains a bare module import: ${specifier.text}`);
      }
      imports.push({ text: specifier.text, start: specifier.getStart(source), end: specifier.end });
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return imports;
}

const emitted = new Map();
const dependencies = new Map();
for (const name of sources) {
  const fileName = path.join(nativeDir, name);
  const result = ts.transpileModule(fs.readFileSync(fileName, "utf8"), {
    fileName,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      strict: true,
      removeComments: false,
    },
    reportDiagnostics: true,
  });
  const errors = (result.diagnostics ?? []).filter((d) => d.category === ts.DiagnosticCategory.Error);
  if (errors.length > 0) fail(errors.map((err) => ts.flattenDiagnosticMessageText(err.messageText, "\n")).join("\n"));
  // A module of types only leaves nothing for the browser to load.
  if (!/\S/.test(result.outputText.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "").replace("export {};", ""))) continue;
  const asset = path.basename(outName(name));
  if (emitted.has(asset)) fail(`duplicate browser asset: ${asset}`);
  let output = result.outputText;
  const imports = browserImports(asset, output);
  for (const specifier of imports.toReversed()) {
    if (specifier.text === outName(contract)) {
      output = output.slice(0, specifier.start) + '"./notice-contract.js"' + output.slice(specifier.end);
      specifier.text = "./notice-contract.js";
    }
  }
  dependencies.set(asset, imports.map((specifier) => specifier.text));
  emitted.set(asset, output);
}
for (const [name, imports] of dependencies) {
  for (const specifier of imports) {
    if (!emitted.has(path.posix.normalize(specifier))) fail(`${name} imports ${specifier}, which this build does not emit`);
  }
}

fs.mkdirSync(outDir, { recursive: true });
// The gateway serves every script in the folder, so one left from an earlier build would ship too.
if (outDir === defaultOutDir) {
  for (const stale of fs.readdirSync(outDir)) {
    if (/\.m?js$/.test(stale) && !emitted.has(stale)) fs.rmSync(path.join(outDir, stale));
  }
}
for (const [name, text] of emitted) fs.writeFileSync(path.join(outDir, name), text, "utf8");
fs.copyFileSync(cssPath, path.join(outDir, "index.css"));
console.log(`control-ui: wrote ${emitted.size} modules and index.css to ${path.relative(root, outDir) || outDir}`);
