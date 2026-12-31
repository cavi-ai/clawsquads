import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SHIPPED_ROOTS = ["src", "presets", "templates", "skills", "skills-operator", "clawclip", "dashboards", "skins", "assets"];
const SHIPPED_SINGLE_FILES = ["openclaw.plugin.json", "package.json", "README.md", "index.ts", "api.ts", "docs/principles.md"];
const ROOTS = [...SHIPPED_ROOTS, "__tests__", "docs", "bin", "scripts"];
const SINGLE_FILES = [...SHIPPED_SINGLE_FILES, "CHANGELOG.md"];
const TEXT_EXT = /\.(ts|js|mjs|cjs|json|md|css|svg|sh)$/;
const FORBIDDEN_PATTERNS: Array<{ label: string; re: RegExp }> = [
  { label: "local volume path", re: new RegExp("/Vol" + "umes/", "i") },
  { label: "private handle", re: new RegExp("\\b" + "mir" + "za" + "\\b", "i") },
  { label: "private squad id", re: new RegExp("\\b" + "career" + "-ops" + "\\b", "i") },
  { label: "private cli", re: new RegExp("\\b" + "career" + "ctl" + "\\b", "i") },
  { label: "private user name", re: new RegExp("\\b" + "fra" + "nco" + "\\b", "i") },
  { label: "private agent name", re: new RegExp("\\b" + "mar" + "garet" + "\\b", "i") },
  { label: "private workflow id", re: new RegExp("\\b" + "apply" + "-batch" + "\\b", "i") },
  { label: "private workflow id 2", re: new RegExp("\\b" + "high-volume" + "-batch" + "\\b", "i") },
];
const SHIPPED_HOME_PATH_RE = /(?:^|[\s"'`(=:])\/(?:Users|home)\/[A-Za-z0-9._-]+\//;

function collectFiles(entry: string, out: string[] = []): string[] {
  if (!fs.existsSync(entry)) return out;
  const stat = fs.statSync(entry);
  if (stat.isFile()) {
    out.push(entry);
    return out;
  }
  for (const d of fs.readdirSync(entry, { withFileTypes: true })) {
    const p = path.join(entry, d.name);
    if (d.isDirectory()) collectFiles(p, out);
    else if (TEXT_EXT.test(d.name) || entry === "bin") out.push(p);
  }
  return out;
}

describe("repo hygiene", () => {
  it("contains zero personal paths or private workspace identifiers", () => {
    const files = [...new Set([...ROOTS.flatMap((root) => collectFiles(root)), ...SINGLE_FILES.filter((f) => fs.existsSync(f))])];
    const shipped = new Set([...SHIPPED_ROOTS.flatMap((root) => collectFiles(root)), ...SHIPPED_SINGLE_FILES.filter((f) => fs.existsSync(f))]);
    const hits: string[] = [];
    for (const file of files) {
      if (file.endsWith("repo-hygiene.test.ts")) continue;
      const content = fs.readFileSync(file, "utf8");
      const lines = content.split("\n");
      for (let i = 0; i < lines.length; i++) {
        for (const { label, re } of FORBIDDEN_PATTERNS) {
          if (re.test(lines[i]!)) hits.push(`${file}:${i + 1} (${label})`);
        }
        if (shipped.has(file) && SHIPPED_HOME_PATH_RE.test(lines[i]!)) {
          hits.push(`${file}:${i + 1} (home directory path)`);
        }
      }
    }
    expect(hits).toEqual([]);
  });

  it("declares every runtime surface entry in package.json files", () => {
    const surface = JSON.parse(fs.readFileSync("scripts/runtime-surface.json", "utf8")) as { dirs: string[]; files: string[] };
    const pkg = JSON.parse(fs.readFileSync("package.json", "utf8")) as { files: string[] };
    const declared = new Set(pkg.files.map((f) => f.replace(/\/$/, "")));
    const missing = [...surface.dirs, ...surface.files].filter((name) => !declared.has(name));
    expect(missing).toEqual([]);
  });
});
