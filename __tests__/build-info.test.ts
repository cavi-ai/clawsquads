import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { formatBuildInfo, readBuildInfo } from "../src/build-info.js";

function pluginRoot(files: { pkg?: unknown; stamp?: unknown }): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "cs-build-info-"));
  mkdirSync(path.join(root, "dist"));
  if (files.pkg !== undefined) writeFileSync(path.join(root, "package.json"), JSON.stringify(files.pkg));
  if (files.stamp !== undefined) writeFileSync(path.join(root, "dist", "build-info.json"), JSON.stringify(files.stamp));
  return path.join(root, "dist");
}

describe("readBuildInfo", () => {
  it("reads the stamp pnpm build writes", () => {
    const dist = pluginRoot({
      pkg: { name: "clawsquads", version: "9.9.9" },
      stamp: { name: "clawsquads", version: "0.2.0", commit: "75ab7237", dirty: true, builtAt: "2026-10-05T17:00:00.000Z" },
    });
    expect(readBuildInfo(dist)).toEqual({ name: "clawsquads", version: "0.2.0", commit: "75ab7237", dirty: true, builtAt: "2026-10-05T17:00:00.000Z" });
  });

  it("falls back to package.json when the dist was never stamped", () => {
    const dist = pluginRoot({ pkg: { name: "clawsquads", version: "0.2.0" } });
    expect(readBuildInfo(dist)).toEqual({ name: "clawsquads", version: "0.2.0", commit: "unknown", dirty: false });
  });

  it("never throws on a missing or corrupt stamp", () => {
    const dist = pluginRoot({});
    writeFileSync(path.join(dist, "build-info.json"), "{not json");
    expect(readBuildInfo(dist)).toEqual({ name: "clawsquads", version: "0.0.0", commit: "unknown", dirty: false });
  });
});

describe("formatBuildInfo", () => {
  it("labels version and commit, and says dirty", () => {
    expect(formatBuildInfo({ name: "clawsquads", version: "0.2.0", commit: "75ab7237", dirty: false })).toBe("0.2.0 (75ab7237)");
    expect(formatBuildInfo({ name: "clawsquads", version: "0.2.0", commit: "75ab7237", dirty: true })).toBe("0.2.0 (75ab7237, dirty)");
    expect(formatBuildInfo({ name: "clawsquads", version: "0.2.0", commit: "unknown", dirty: false })).toBe("0.2.0");
  });
});

describe("version sources", () => {
  it("package.json and openclaw.plugin.json carry the same version", () => {
    const repo = path.resolve(import.meta.dirname, "..");
    const pkg = JSON.parse(readFileSync(path.join(repo, "package.json"), "utf8"));
    const manifest = JSON.parse(readFileSync(path.join(repo, "openclaw.plugin.json"), "utf8"));
    expect(manifest.version).toBe(pkg.version);
  });
});
