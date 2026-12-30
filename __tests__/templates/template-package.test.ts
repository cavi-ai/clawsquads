import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { exportSquadTemplates } from "../../src/templates/template-export.js";
import { resolveMemberAvatar } from "../../src/templates/template-package.js";

const roots: string[] = [];
const OPENCLAW_BIN = path.resolve(__dirname, "..", "..", "node_modules", ".bin", "openclaw");

async function tempRoot(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-template-")));
  roots.push(root);
  return root;
}

afterEach(async () => {
  while (roots.length) {
    const root = roots.pop();
    if (root) await fs.rm(root, { recursive: true, force: true });
  }
});

function manifestFor(root: string, overrides: Record<string, unknown> = {}): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    name: "Alpha",
    sharedDir: path.join(root, "shared"),
    privateRoot: path.join(root, "private"),
    coordinator: { id: "member-one", role: "planner", model: "acme/one", identity: { name: "Ada", emoji: "🦉" } },
    specialists: [{ id: "member-two", role: "builder" }],
    ...overrides,
  });
  if (!result.ok) throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
  return result.manifest;
}

async function frontmatterOf(packageDir: string): Promise<{ meta: Record<string, any>; body: string }> {
  const markdown = await fs.readFile(path.join(packageDir, "CLAW.md"), "utf8");
  const framed = markdown.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/) as RegExpMatchArray;
  return { meta: JSON.parse(framed[1]!), body: framed[2]! };
}

describe("template export", () => {
  it("writes a Template package per agent member without bundling per-squad clawsquads-member skill", async () => {
    const root = await tempRoot();
    const outDir = path.join(root, "templates");
    const result = await exportSquadTemplates(manifestFor(root), { manifestDir: root, outDir });
    expect(result.members.map((member) => member.id)).toEqual(["member-one", "member-two"]);

    const packageDir = path.join(outDir, "member-one");
    const packageJson = JSON.parse(await fs.readFile(path.join(packageDir, "package.json"), "utf8"));
    expect(packageJson).toMatchObject({ name: "squad-alpha-member-one", version: "0.1.0", openclaw: { template: "CLAW.md" } });
    expect(packageJson.openclaw.claw).toBeUndefined();

    const { meta, body } = await frontmatterOf(packageDir);
    expect(meta.agent).toEqual({
      id: "member-one",
      name: "Ada",
      description: "planner",
      identity: { name: "Ada", emoji: "🦉" },
      model: "acme/one",
    });
    expect(meta.skills).toEqual([]);
    expect(body).toContain("# member-one");
    expect(body).toContain("`clawsquads-member` skill");
    expect(body).not.toContain("skills/clawsquads-member/SKILL.md");
    expect(body).not.toMatch(/Alpha|planner|coordinator/);
    await expect(fs.stat(path.join(packageDir, "skills/clawsquads-member/SKILL.md"))).rejects.toThrow();
    await expect(fs.stat(path.join(packageDir, "profiles"))).rejects.toThrow();
  });

  it("declares a sandbox block only when the squad enables sandboxing", async () => {
    const root = await tempRoot();
    const outDir = path.join(root, "templates");
    await exportSquadTemplates(manifestFor(root, { sandbox: { enabled: true } }), { manifestDir: root, outDir });
    expect((await frontmatterOf(path.join(outDir, "member-one"))).meta.agent.sandbox).toEqual({
      mode: "all",
      scope: "session",
      workspaceAccess: "rw",
    });
    await exportSquadTemplates(manifestFor(root, { sandbox: { enabled: false } }), { manifestDir: root, outDir });
    expect((await frontmatterOf(path.join(outDir, "member-one"))).meta.agent.sandbox).toBeUndefined();
  });

  it("includes the persona file referenced by an exported member", async () => {
    const root = await tempRoot();
    const outDir = path.join(root, "templates");
    const manifest = manifestFor(root, {
      coordinator: { id: "member-one", role: "planner", persona: "Verify the sources first." },
    });
    await exportSquadTemplates(manifest, { manifestDir: root, outDir });
    const packageDir = path.join(outDir, "member-one");
    const { meta, body } = await frontmatterOf(packageDir);
    expect(meta.workspace.files).toContainEqual({ source: "PERSONA.md", path: "PERSONA.md" });
    expect(body).toContain("If your workspace has a `PERSONA.md`, read it");
    expect(await fs.readFile(path.join(packageDir, "PERSONA.md"), "utf8")).toBe("Verify the sources first.\n");
  });

  it("copies a file avatar into the package and maps it into the workspace", async () => {
    const root = await tempRoot();
    await fs.writeFile(path.join(root, "ada.png"), "png-bytes");
    const outDir = path.join(root, "templates");
    await exportSquadTemplates(
      manifestFor(root, { coordinator: { id: "member-one", identity: { avatar: "ada.png" } } }),
      { manifestDir: root, outDir },
    );
    const packageDir = path.join(outDir, "member-one");
    await expect(fs.readFile(path.join(packageDir, "assets", "avatar.png"), "utf8")).resolves.toBe("png-bytes");
    const { meta } = await frontmatterOf(packageDir);
    expect(meta.agent.identity.avatar).toBe("avatars/avatar.png");
    expect(meta.workspace.files).toEqual([{ source: "assets/avatar.png", path: "avatars/avatar.png" }]);
  });

  it("rejects out-of-directory absolute avatar paths and symlinks escaping manifestDir", async () => {
    const root = await tempRoot();
    const manifestDir = path.join(root, "squad");
    const outsideDir = path.join(root, "outside");
    await fs.mkdir(manifestDir, { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });
    const outsidePng = path.join(outsideDir, "secret.png");
    await fs.writeFile(outsidePng, "secret");
    await fs.symlink(outsidePng, path.join(manifestDir, "link.png"));
    const insidePng = path.join(manifestDir, "inside.png");
    await fs.writeFile(insidePng, "ok");

    expect(() => resolveMemberAvatar("member-one", outsidePng, undefined)).toThrow(/outside any manifest directory/);
    expect(() => resolveMemberAvatar("member-one", outsidePng, manifestDir)).toThrow(/escapes manifest directory/);
    expect(() => resolveMemberAvatar("member-one", "link.png", manifestDir)).toThrow(/escapes manifest directory/);
    expect(resolveMemberAvatar("member-one", insidePng, manifestDir)).toMatchObject({
      kind: "file",
      sourcePath: insidePng,
    });
    const remoteUrl = "https://cdn.example.com/avatar?id=member-one";
    expect(resolveMemberAvatar("member-one", remoteUrl, manifestDir)).toEqual({
      kind: "url",
      avatarValue: remoteUrl,
    });
    const exportedRemote = await exportSquadTemplates(
      manifestFor(root, { coordinator: { id: "member-one", identity: { avatar: remoteUrl } } }),
      { manifestDir: root, outDir: path.join(root, "remote-templates") },
    );
    expect(exportedRemote.members.map((m) => m.id)).toContain("member-one");
    const { meta } = await frontmatterOf(path.join(root, "remote-templates", "member-one"));
    expect(meta.agent.identity.avatar).toBe(remoteUrl);
  });

  it("skips host and template members, naming why", async () => {
    const root = await tempRoot();
    const result = await exportSquadTemplates(
      manifestFor(root, {
        specialists: [
          { id: "member-two", source: "host" },
          { id: "member-three", source: "template", template: "@publisher/writer" },
        ],
      }),
      { manifestDir: root, outDir: path.join(root, "templates") },
    );
    expect(result.members.map((member) => member.id)).toEqual(["member-one"]);
    expect(result.skipped).toEqual([
      { id: "member-two", reason: "host agent, not created by this squad" },
      { id: "member-three", reason: "added from template @publisher/writer" },
    ]);
  });

  it("gives each package the squad's version", async () => {
    const root = await tempRoot();
    const outDir = path.join(root, "templates");
    const built = await exportSquadTemplates(manifestFor(root, { version: "1.4.0" }), {
      manifestDir: root,
      outDir,
      build: async (): Promise<ClawCommandResult> => ({ code: 0, stdout: "", stderr: "" }),
    });
    expect(JSON.parse(await fs.readFile(path.join(outDir, "member-two", "package.json"), "utf8")).version).toBe("1.4.0");
    expect(built.members.map((member) => member.artifact)).toEqual([path.join(outDir, "member-one-1.4.0.tgz"), path.join(outDir, "member-two-1.4.0.tgz")]);
  });

  it("rewrites an earlier export, so it always reflects the manifest as it is now", async () => {
    const root = await tempRoot();
    const outDir = path.join(root, "templates");
    await exportSquadTemplates(manifestFor(root), { manifestDir: root, outDir });
    await exportSquadTemplates(
      manifestFor(root, { version: "2.0.0", coordinator: { id: "member-one", role: "architect" } }),
      { manifestDir: root, outDir },
    );
    const { meta } = await frontmatterOf(path.join(outDir, "member-one"));
    expect(meta.agent.description).toBe("architect");
    expect(JSON.parse(await fs.readFile(path.join(outDir, "member-one", "package.json"), "utf8")).version).toBe("2.0.0");
  });

  it("builds each package with templates build when asked, and throws the host's refusal", async () => {
    const root = await tempRoot();
    const outDir = path.join(root, "templates");
    const calls: string[][] = [];
    const built = await exportSquadTemplates(manifestFor(root), {
      manifestDir: root,
      outDir,
      build: async (args): Promise<ClawCommandResult> => (calls.push(args), { code: 0, stdout: "", stderr: "" }),
    });
    expect(built.members[0]?.artifact).toBe(path.join(outDir, "member-one-0.1.0.tgz"));
    expect(calls[0]).toEqual(["templates", "build", path.join(outDir, "member-one"), "--out", path.join(outDir, "member-one-0.1.0.tgz")]);

    await expect(
      exportSquadTemplates(manifestFor(root), {
        manifestDir: root,
        outDir,
        build: async () => ({ code: 1, stdout: '{"message":"project_manifest_must_be_template_markdown"}', stderr: "" }),
      }),
    ).rejects.toThrow("templates build member-one failed: project_manifest_must_be_template_markdown");
  });
});

describe("template export: the host accepts it", () => {
  it("passes the host's own templates validate", async () => {
    const root = await tempRoot();
    await fs.writeFile(path.join(root, "ada.png"), "png-bytes");
    const outDir = path.join(root, "templates");
    await exportSquadTemplates(
      manifestFor(root, { coordinator: { id: "member-one", role: "planner", identity: { name: "Ada", avatar: "ada.png" } } }),
      { manifestDir: root, outDir },
    );
    const stateDir = path.join(root, "state");
    await fs.mkdir(stateDir);
    // The host CLI writes no output under a test runner's environment, so the child gets a plain one.
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => key !== "NODE_ENV" && !key.startsWith("VITEST")),
    );
    const { stdout } = await promisify(execFile)(
      OPENCLAW_BIN,
      ["templates", "validate", path.join(outDir, "member-one"), "--json"],
      { env: { ...env, OPENCLAW_STATE_DIR: stateDir, OPENCLAW_CONFIG_PATH: path.join(stateDir, "openclaw.json") } },
    );
    expect(JSON.parse(stdout.slice(stdout.indexOf("{")))).toMatchObject({ ok: true });
  }, 60_000);
});
