import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

describe("native control UI build", () => {
  // The gateway loads a file from the entry's folder only when its path matches this (openclaw's isPluginControlUiAssetPath).
  const HOST_ASSET_PATH = /^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.(?:m?js|css)$/u;

  it("emits the entry and every module it imports as files the gateway serves", async () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "clawsquads-control-ui-"));
    try {
      execFileSync(process.execPath, [path.join(repoRoot, "scripts/build-control-ui.mjs"), out], { stdio: "pipe" });
      const files = fs.readdirSync(out);
      expect(files).toContain("index.js");
      expect(files).toContain("index.css");
      expect(files.length).toBeLessThanOrEqual(128);
      for (const name of files) expect(name).toMatch(HOST_ASSET_PATH);

      const reached = new Set(["index.js"]);
      for (const name of reached) {
        const text = fs.readFileSync(path.join(out, name), "utf8");
        expect(text).not.toMatch(/^\s*(?:import|export)\s+[^'"]*from\s+["'][^./]/m);
        for (const [, specifier] of text.matchAll(/^\s*(?:import|export)\s+[^'"]*from\s+["'](\.[^'"]*)["']/gm)) {
          const target = path.posix.normalize(specifier);
          expect(files).toContain(target);
          reached.add(target);
        }
      }
      expect(reached.size).toBeGreaterThan(1);
      expect([...reached].sort()).toEqual(files.filter((name) => name.endsWith(".js")).sort());

      const built = (await import(pathToFileURL(path.join(out, "index.js")).href)) as { activate: unknown; default: { id: string } };
      expect(typeof built.activate).toBe("function");
      expect(built.default.id).toBe("clawsquads");
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
    }
  });

  it("checks parsed imports, including dynamic imports with comments and template literals", () => {
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "clawsquads-control-ui-imports-"));
    try {
      const native = path.join(fixture, "src/control-ui/native");
      const script = path.join(fixture, "scripts/build-control-ui.mjs");
      fs.mkdirSync(native, { recursive: true });
      fs.mkdirSync(path.dirname(script));
      fs.copyFileSync(path.join(repoRoot, "scripts/build-control-ui.mjs"), script);
      fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(fixture, "node_modules"), "junction");
      fs.writeFileSync(path.join(native, "../../notice-contract.ts"), "export const notice = 1;\n");
      fs.writeFileSync(path.join(native, "index.css"), "");
      const build = (entry: string) => {
        fs.writeFileSync(path.join(native, "entry.ts"), entry);
        return spawnSync(process.execPath, [script, path.join(fixture, "out")], { encoding: "utf8" });
      };
      const clean = build("// import('example')\nexport const hint = \"import('example')\";\n");
      expect(clean.stderr).toBe("");
      expect(clean.status).toBe(0);
      for (const expr of ["import(/* chunk */ 'example')", "import(`example`)"]) {
        const blocked = build(`export const load = () => ${expr};\n`);
        expect(blocked.stderr).toContain("contains a bare module import");
        expect(blocked.status).toBe(1);
      }
    } finally {
      fs.rmSync(fixture, { recursive: true, force: true });
    }
  });
});
