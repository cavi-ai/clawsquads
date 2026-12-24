import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "..");
const SRC = path.join(ROOT, "src");
const TAB = path.join(SRC, "control-ui") + path.sep;
/** Groups of files that load each other in a ring. A group leaves this list when its ring is cut; nothing is added to it. */
const KNOWN_RINGS: string[][] = [
  [
    "src/profiles/ephemeral/ephemeral-backing.ts",
    "src/profiles/ephemeral/ephemeral-profile.ts",
    "src/profiles/member/member-skill.ts",
    "src/profiles/profile-skills.ts",
    "src/squad/lifecycle/squad-plan.ts",
    "src/templates/template-package.ts",
  ],
];

const rel = (file: string) => path.relative(ROOT, file);

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return full.endsWith(".ts") && !full.endsWith(".d.ts") ? [full] : [];
  });
}

/** The files `file` names by relative path: every one, and those it loads when it loads (not a type-only or a deferred import). */
function importsOf(file: string): { all: string[]; loaded: string[] } {
  const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const all: string[] = [];
  const loaded: string[] = [];
  const add = (spec: ts.Node | undefined, lazy: boolean) => {
    if (!spec || !ts.isStringLiteralLike(spec) || !spec.text.startsWith(".")) return;
    const target = path.resolve(path.dirname(file), spec.text).replace(/\.js$/, ".ts");
    all.push(target);
    if (!lazy) loaded.push(target);
  };
  const typesOnly = (clause: ts.ImportClause | undefined) => {
    if (!clause) return false;
    if (clause.isTypeOnly) return true;
    const named = clause.namedBindings;
    return !clause.name && !!named && ts.isNamedImports(named) && named.elements.length > 0 && named.elements.every((element) => element.isTypeOnly);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) add(node.moduleSpecifier, typesOnly(node.importClause));
    else if (ts.isExportDeclaration(node)) add(node.moduleSpecifier, node.isTypeOnly);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) add(node.argument.literal, true);
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) add(node.arguments[0], true);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { all, loaded };
}

/** Groups of two or more files where each loads the others, directly or through the group. */
function rings(graph: Map<string, string[]>): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const found: string[][] = [];
  const visit = (file: string): void => {
    index.set(file, index.size);
    low.set(file, index.get(file)!);
    stack.push(file);
    onStack.add(file);
    for (const next of graph.get(file) ?? []) {
      if (!graph.has(next)) continue;
      if (!index.has(next)) {
        visit(next);
        low.set(file, Math.min(low.get(file)!, low.get(next)!));
      } else if (onStack.has(next)) {
        low.set(file, Math.min(low.get(file)!, index.get(next)!));
      }
    }
    if (low.get(file) !== index.get(file)) return;
    const group: string[] = [];
    for (let member = stack.pop()!; ; member = stack.pop()!) {
      onStack.delete(member);
      group.push(member);
      if (member === file) break;
    }
    if (group.length > 1) found.push(group.map(rel).sort());
  };
  for (const file of graph.keys()) if (!index.has(file)) visit(file);
  return found.sort((a, b) => a[0]!.localeCompare(b[0]!));
}

describe("import direction", () => {
  const files = sourceFiles(SRC);
  const imports = new Map(files.map((file) => [file, importsOf(file)]));

  it("lets nothing in src outside control-ui import from control-ui", () => {
    const reaching = files
      .filter((file) => !file.startsWith(TAB))
      .flatMap((file) => imports.get(file)!.all.filter((target) => target.startsWith(TAB)).map((target) => `${rel(file)} -> ${rel(target)}`));
    expect(files.length).toBeGreaterThan(100);
    expect(reaching).toEqual([]);
  });

  it("has no ring of files that load each other, apart from the listed one", () => {
    const graph = new Map(files.map((file) => [file, imports.get(file)!.loaded]));
    expect(rings(graph)).toEqual(KNOWN_RINGS);
  });
});
