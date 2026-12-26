import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import { afterEach, describe, expect, it } from "vitest";

import { INFERENCE_APP_SOURCE } from "../../src/control-ui/inference/inference-app.js";
import { LIBRARY_APP_SOURCE } from "../../src/control-ui/library/library-app.js";
import { PANEL_APP_SOURCE } from "../../src/control-ui/panel/panel-app.js";
import { readTabModules } from "../../src/control-ui/tab-chunks.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const dirs: string[] = [];
async function chunkDir(files: Record<string, string>): Promise<URL> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-tab-chunks-"));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) await fs.writeFile(path.join(dir, name), text);
  return pathToFileURL(dir + path.sep);
}
afterEach(async () => {
  while (dirs.length) await fs.rm(dirs.pop()!, { recursive: true, force: true });
});

describe("readTabModules", () => {
  it("joins the modules in the order named, without their imports and export keywords", async () => {
    const dir = await chunkDir({
      "a.js": 'import { b, c } from "./b.js";\nexport function a() {\n  return b + c();\n}\n',
      "b.js": 'export var b = "export var kept";\nexport async function c() {}\nvar local = 1;\n',
    });
    expect(readTabModules(dir, ["b", "a"])).toBe('var b = "export var kept";\nasync function c() {}\nvar local = 1;\nfunction a() {\n  return b + c();\n}\n');
  });

  it("loads tab modules with Windows line endings", async () => {
    const dir = await chunkDir({ "a.js": 'import { b } from "./b.js";\r\nexport var a = b;\r\n' });
    expect(readTabModules(dir, ["a"])).toBe("var a = b;\n");
  });

  it("refuses an import after the first statement, an export it cannot drop, and a missing module", async () => {
    const dir = await chunkDir({
      "late.js": 'export var a = 1;\nimport { b } from "./b.js";\n',
      "const.js": "export const a = 1;\n",
      "list.js": "var a = 1;\nexport { a };\n",
    });
    expect(() => readTabModules(dir, ["late"])).toThrow("late.js:2: a tab module's imports come first, one per line");
    expect(() => readTabModules(dir, ["const"])).toThrow("const.js:1: a tab module exports only function and var declarations");
    expect(() => readTabModules(dir, ["list"])).toThrow("list.js:2: a tab module exports only function and var declarations");
    expect(() => readTabModules(dir, ["absent"])).toThrow(/ENOENT/);
  });

  it("serves one classic script with no module syntax or server token left", () => {
    const served = PANEL_APP_SOURCE + LIBRARY_APP_SOURCE + INFERENCE_APP_SOURCE;
    expect(served).not.toMatch(/^(?:import|export)\b/m);
    expect(served).not.toMatch(/__TAB_[A-Z0-9_]+__/);
    expect(() => new vm.Script(served)).not.toThrow();
  });
});

describe("the build's chunk copy", () => {
  it("puts every chunk beside the compiled module that reads it, byte for byte", async () => {
    const dist = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-tab-dist-"));
    dirs.push(dist);
    execFileSync(process.execPath, [path.join(root, "scripts/copy-tab-runtime.mjs"), dist], { stdio: "pipe" });
    for (const folder of ["control-ui/panel/panel-app", "control-ui/library/library-app", "control-ui/inference/inference-app"]) {
      const names = (await fs.readdir(path.join(root, "src", folder), { recursive: true })).map(String).filter((name) => name.endsWith(".js"));
      expect(names.length).toBeGreaterThan(0);
      for (const name of names) {
        const copied = await fs.readFile(path.join(dist, "src", folder, name));
        expect(copied.equals(await fs.readFile(path.join(root, "src", folder, name)))).toBe(true);
      }
    }
  });
});
