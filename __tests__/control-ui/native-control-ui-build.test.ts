import { execFileSync } from "node:child_process";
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
});
