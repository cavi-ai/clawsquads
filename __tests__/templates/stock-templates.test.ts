import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const TEMPLATES_DIR = path.resolve(__dirname, "..", "..", "templates");
const ROLES = ["coordinator", "builder", "reviewer", "researcher", "librarian"] as const;
const WORKER_TOOLS = ["workboard_heartbeat", "workboard_complete", "workboard_block"];

function readPackage(role: string) {
  const dir = path.join(TEMPLATES_DIR, role);
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as {
    name: string;
    openclaw: { template: string };
  };
  const claw = fs.readFileSync(path.join(dir, pkg.openclaw.template), "utf8");
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(claw);
  if (!match) throw new Error(`${role}: CLAW.md has no frontmatter`);
  const manifest = JSON.parse(match[1]!) as {
    agent: {
      id: string;
      identity: { avatar: string };
      model?: unknown;
      tools: { profile: string; allow: string[]; alsoAllow?: unknown };
    };
    workspace: { files: { source: string; path: string }[] };
  };
  return { dir, pkg, manifest, body: match[2]! };
}

describe("stock template instructions", () => {
  it("has the coordinator split work with the squad's own assign tool and read it back from the squad board", () => {
    const { body, manifest } = readPackage("coordinator");
    expect(body).toContain("create each piece with squad_assign");
    expect(body).toContain("lists each piece's card id and member");
    expect(body).toContain("read the pieces with squad_board");
    expect(body).not.toMatch(/workboard_decompose|workboard_list|Dispatch each child/);
    for (const tool of ["workboard_create", "workboard_link", "workboard_specify", "workboard_decompose", "workboard_dispatch"]) {
      expect(manifest.agent.tools.allow).not.toContain(tool);
    }
  });

  it.each(ROLES)("names no teammate by a role the squad may not have (%s)", (role) => {
    const others = ["builder", "reviewer", "researcher"].filter((other) => other !== role);
    expect(readPackage(role).body).not.toMatch(new RegExp(`\\bthe (${others.join("|")})\\b`));
  });
});

describe.each(ROLES)("stock template %s", (role) => {
  it("is a package named clawsquads-<role> with a parseable CLAW.md", () => {
    const { pkg, manifest, body } = readPackage(role);
    expect(pkg.name).toBe(`clawsquads-${role}`);
    expect(manifest.agent.id).toBe(role);
    expect(body.split("\n").filter((line) => line.trim()).length).toBeGreaterThanOrEqual(20);
  });

  it("ships its avatar file under 20 KB", () => {
    const { dir, manifest } = readPackage(role);
    const entry = manifest.workspace.files.find((file) => file.path === manifest.agent.identity.avatar);
    expect(entry).toBeDefined();
    const stat = fs.statSync(path.join(dir, entry!.source));
    expect(stat.isFile()).toBe(true);
    expect(stat.size).toBeLessThan(20 * 1024);
  });

  it("uses profile full with a concrete allowlist that carries the Workboard worker tools and no model", () => {
    const { manifest } = readPackage(role);
    const { tools } = manifest.agent;
    expect(tools.profile).toBe("full");
    expect(tools.allow.length).toBeGreaterThan(0);
    expect(tools.allow.some((name) => name.includes("*"))).toBe(false);
    expect(tools.alsoAllow).toBeUndefined();
    for (const tool of WORKER_TOOLS) expect(tools.allow).toContain(tool);
    expect("model" in manifest.agent).toBe(false);
  });
});
