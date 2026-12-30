import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..", "..");

function readLibrarian() {
  const dir = path.join(ROOT, "templates", "librarian");
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as {
    name: string;
    openclaw: { template: string };
  };
  const claw = fs.readFileSync(path.join(dir, pkg.openclaw.template), "utf8");
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(claw);
  if (!match) throw new Error("CLAW.md has no frontmatter");
  const manifest = JSON.parse(match[1]!) as {
    agent: {
      id: string;
      identity: { name: string; emoji: string; theme?: string; avatar: string };
      model?: unknown;
      tools?: unknown;
    };
    workspace: { files: { source: string; path: string }[] };
  };
  return { dir, pkg, manifest, body: match[2]! };
}

describe("librarian template", () => {
  it("is the clawsquads-librarian package, Sage, with a 25 to 45 line second-person body", () => {
    const { pkg, manifest, body } = readLibrarian();
    expect(pkg.name).toBe("clawsquads-librarian");
    expect(manifest.agent.id).toBe("librarian");
    expect(manifest.agent.identity).toMatchObject({ name: "Sage", emoji: "📚" });
    expect("theme" in manifest.agent.identity).toBe(false);
    const lines = body.replace(/\n$/, "").split("\n");
    expect(lines.filter((line) => line.trim()).length).toBeGreaterThanOrEqual(25);
    expect(lines.length).toBeLessThanOrEqual(45);
    expect(body).toContain("You run the squad and fleet library");
  });

  it("ships a WebP avatar under 20 KB", () => {
    const { dir, manifest } = readLibrarian();
    const entry = manifest.workspace.files.find((file) => file.path === manifest.agent.identity.avatar);
    expect(entry).toBeDefined();
    const file = path.join(dir, entry!.source);
    const avatar = fs.readFileSync(file);
    expect(avatar.length).toBeLessThan(20 * 1024);
    expect(avatar.toString("ascii", 0, 4)).toBe("RIFF");
    expect(avatar.toString("ascii", 8, 12)).toBe("WEBP");
  });

  it("omits restrictive tools and model so provisioned agents inherit native OpenClaw tools", () => {
    const { manifest } = readLibrarian();
    expect("tools" in manifest.agent).toBe(false);
    expect("model" in manifest.agent).toBe(false);
  });
});

describe("squad-library skill", () => {
  it("declares a name matching its directory and a real description", () => {
    const text = fs.readFileSync(path.join(ROOT, "skills", "squad-library", "SKILL.md"), "utf8");
    const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
    expect(match).not.toBeNull();
    expect(match![1]).toMatch(/^name: squad-library$/m);
    expect(/^description:\s*(.+)$/m.exec(match![1]!)?.[1]?.length ?? 0).toBeGreaterThanOrEqual(40);
  });
});
