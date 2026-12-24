import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "..");
const MAX_LINES = 700;
const SOURCE_DIRS = ["src", "scripts", "bin", "__tests__", "tour"];
const MAX_FUNCTION_LINES = 200;
/** The functions in src over the limit. A function leaves this list when it is split; nothing is added to it. */
const LONG_FUNCTIONS: string[] = [
  "src/cli/commands/cmd-host.ts: registerHostCommands",
  "src/cli/commands/cmd-ledger.ts: registerLedgerCommands",
  "src/cli/commands/cmd-ops.ts: registerOpsCommands",
  "src/cli/commands/cmd-profile.ts: registerProfileCommands",
  "src/cli/commands/cmd-setup.ts: registerSetupCommands",
  "src/control-ui/data/live-data.ts: buildLiveData",
  "src/control-ui/register/get-handler.ts: createPanelGetHandler",
  "src/control-ui/register/get-handler.ts: createPanelGetHandler > handler",
  "src/control-ui/register/manifest-handler.ts: createManifestPostHandler",
  "src/control-ui/register/manifest-handler.ts: createManifestPostHandler > (anonymous)",
  "src/control-ui/register/manifest-handler.ts: createManifestPostHandler > (anonymous) > (anonymous)",
  "src/host/git-port.ts: cliGitPort",
  "src/ledger/sampler.ts: createLedgerSampler",
  "src/notifications.ts: registerSquadNotifications",
  "src/squad/lifecycle/squad-apply-tool.ts: registerSquadApplyTool",
  "src/workboard/tools.ts: registerSquadWorkboardTools",
];

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? sourceFiles(full) : [full];
  });
}

function nameOf(node: ts.SignatureDeclaration, source: ts.SourceFile): string {
  const named = node.name ?? (ts.isVariableDeclaration(node.parent) || ts.isPropertyAssignment(node.parent) ? node.parent.name : undefined);
  return named ? named.getText(source) : "(anonymous)";
}

/** Every function in `file` with a body longer than the limit, as "path: name", an inner function named after the ones around it. */
function longFunctions(file: string): string[] {
  const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const line = (position: number) => source.getLineAndCharacterOfPosition(position).line;
  const found: string[] = [];
  const visit = (node: ts.Node, outer: string[]): void => {
    const names = ts.isFunctionLike(node) && "body" in node && node.body ? [...outer, nameOf(node, source)] : outer;
    if (names !== outer && line(node.end) - line(node.getStart(source)) + 1 > MAX_FUNCTION_LINES) {
      found.push(`${path.relative(ROOT, file)}: ${names.join(" > ")}`);
    }
    ts.forEachChild(node, (child) => visit(child, names));
  };
  visit(source, []);
  return found;
}

describe("file size", () => {
  it("keeps every function in src at 200 lines or fewer, apart from the listed ones", () => {
    const found = sourceFiles(path.join(ROOT, "src")).filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts")).flatMap(longFunctions);
    expect(found.sort()).toEqual([...LONG_FUNCTIONS].sort());
  });


  it("keeps every source, script and test file at 700 lines or fewer", () => {
    const files = [
      ...SOURCE_DIRS.flatMap((dir) => sourceFiles(path.join(ROOT, dir))),
      ...fs.readdirSync(ROOT).filter((name) => name.endsWith(".ts")).map((name) => path.join(ROOT, name)),
    ];
    const tooLong = files
      .map((file) => ({ file: path.relative(ROOT, file), lines: fs.readFileSync(file, "utf8").split("\n").length - 1 }))
      .filter(({ lines }) => lines > MAX_LINES)
      .map(({ file, lines }) => `${file}: ${lines}`);
    expect(files.length).toBeGreaterThan(100);
    expect(tooLong).toEqual([]);
  });
});
