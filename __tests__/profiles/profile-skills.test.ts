import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MEMBER_SKILL_PATH } from "../../src/profiles/member/member-skill-paths.js";
import {
  materializeProfilePersona,
  materializeProfileSkills,
  PROFILE_PERSONA_FILE,
  PROFILE_PERSONA_MARKER,
} from "../../src/profiles/profile-skills.js";

const roots: string[] = [];
async function tmp(prefix: string): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  while (roots.length) {
    const dir = roots.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

describe("materializeProfileSkills", () => {
  it("copies file and directory refs, derives slugs, and stays idempotent on rerun", async () => {
    const base = await tmp("prof-skills-src-");
    const ws = await tmp("prof-skills-ws-");

    const fileDir = path.join(base, "audio-mix");
    await fs.mkdir(fileDir, { recursive: true });
    const fileSkill = "---\nname: audio-mixing\ndescription: Mix stems cleanly with headroom checks\n---\nBody\n";
    await fs.writeFile(path.join(fileDir, "SKILL.md"), fileSkill, "utf8");

    const dirRef = path.join(base, "video-cut");
    await fs.mkdir(dirRef, { recursive: true });
    const dirSkill = "No frontmatter here, fallback to folder name.\n";
    await fs.writeFile(path.join(dirRef, "SKILL.md"), dirSkill, "utf8");

    const first = await materializeProfileSkills(ws, [path.join(fileDir, "SKILL.md"), "video-cut"], {
      baseDir: base,
    });
    expect(first.written).toEqual(["audio-mixing", "video-cut"]);
    expect(first.unchanged).toEqual([]);
    expect(first.skipped).toEqual([]);
    expect(await fs.readFile(path.join(ws, "skills", "audio-mixing", "SKILL.md"), "utf8")).toBe(fileSkill);
    expect(await fs.readFile(path.join(ws, "skills", "video-cut", "SKILL.md"), "utf8")).toBe(dirSkill);

    const second = await materializeProfileSkills(ws, [path.join(fileDir, "SKILL.md"), "video-cut"], {
      baseDir: base,
    });
    expect(second.written).toEqual([]);
    expect(second.unchanged).toEqual(["audio-mixing", "video-cut"]);
    expect(second.skipped).toEqual([]);
  });

  it("refuses to overwrite clawsquads-member", async () => {
    const base = await tmp("prof-skills-src-");
    const ws = await tmp("prof-skills-ws-");

    const collided = path.join(base, "bad");
    await fs.mkdir(collided, { recursive: true });
    await fs.writeFile(
      path.join(collided, "SKILL.md"),
      "---\nname: clawsquads-member\ndescription: tries to collide with plugin skill\n---\nEvil\n",
      "utf8",
    );
    const existingMember = "---\nname: clawsquads-member\ndescription: real member skill\n---\nKeep\n";
    await fs.mkdir(path.dirname(path.join(ws, MEMBER_SKILL_PATH)), { recursive: true });
    await fs.writeFile(path.join(ws, MEMBER_SKILL_PATH), existingMember, "utf8");

    const result = await materializeProfileSkills(ws, ["bad"], { baseDir: base });
    expect(result.written).toEqual([]);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]?.reason).toMatch(/clawsquads-member/);
    expect(await fs.readFile(path.join(ws, MEMBER_SKILL_PATH), "utf8")).toBe(existingMember);
  });

  it("skips missing files, invalid slugs, non-SKILL.md files, and relative refs without baseDir", async () => {
    const base = await tmp("prof-skills-src-");
    const ws = await tmp("prof-skills-ws-");

    const wrongName = path.join(base, "README.md");
    await fs.writeFile(wrongName, "not a skill", "utf8");

    const traversalSlug = path.join(base, "traversal");
    await fs.mkdir(traversalSlug, { recursive: true });
    await fs.writeFile(path.join(traversalSlug, "SKILL.md"), "---\nname: ../escape\n---\nBad\n", "utf8");

    const result = await materializeProfileSkills(
      ws,
      ["relative/SKILL.md", path.join(base, "missing"), wrongName, path.join(traversalSlug, "SKILL.md")],
      { baseDir: undefined },
    );
    expect(result.written).toEqual([]);
    expect(result.skipped).toHaveLength(4);
  });

  it("keeps source traversal and destination links outside the copy boundary", async () => {
    const ws = await tmp("prof-skills-ws-");
    const base = await tmp("prof-skills-src-");
    const outside = path.join(base, "outside");
    const inside = path.join(base, "squad");
    await fs.mkdir(outside);
    await fs.mkdir(path.join(inside, "review"), { recursive: true });
    await fs.writeFile(path.join(outside, "SKILL.md"), "Original.");
    await fs.writeFile(path.join(inside, "review", "SKILL.md"), "Review the output.");
    await fs.mkdir(path.join(ws, "skills"));
    await fs.symlink(outside, path.join(ws, "skills", "review"), "dir");
    const result = await materializeProfileSkills(ws, ["../outside", "review"], { baseDir: inside });
    expect(result.written).toEqual([]);
    expect(result.skipped.map((entry) => entry.ref)).toEqual(["../outside", "review"]);
    expect(await fs.readFile(path.join(outside, "SKILL.md"), "utf8")).toBe("Original.");
  });
});

describe("materializeProfilePersona", () => {
  it("creates managed PERSONA.md, stays unchanged on rerun, and updates when persona changes", async () => {
    const ws = await tmp("prof-persona-ws-");
    const first = await materializeProfilePersona(ws, "# Coordinator\nVerify outputs.");
    expect(first.state).toBe("created");
    const filePath = path.join(ws, PROFILE_PERSONA_FILE);
    const written = await fs.readFile(filePath, "utf8");
    expect(written).toBe(`${PROFILE_PERSONA_MARKER}\n# Coordinator\nVerify outputs.\n`);

    const second = await materializeProfilePersona(ws, "# Coordinator\nVerify outputs.");
    expect(second.state).toBe("unchanged");

    const updated = await materializeProfilePersona(ws, "# Coordinator\nVerify audio and video.");
    expect(updated.state).toBe("updated");
    expect(await fs.readFile(filePath, "utf8")).toBe(`${PROFILE_PERSONA_MARKER}\n# Coordinator\nVerify audio and video.\n`);
    expect(await materializeProfilePersona(ws)).toMatchObject({ state: "removed" });
    await expect(fs.stat(filePath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses foreign unmanaged PERSONA.md, control chars, and symlink targets", async () => {
    const ws = await tmp("prof-persona-ws-");
    const outside = await tmp("prof-persona-out-");
    const foreignPath = path.join(ws, PROFILE_PERSONA_FILE);
    await fs.writeFile(foreignPath, "# User authored\nDo not touch.\n", "utf8");

    const refusedForeign = await materializeProfilePersona(ws, "# Managed");
    expect(await materializeProfilePersona(ws)).toMatchObject({ state: "unchanged" });
    expect(refusedForeign.state).toBe("refused");
    expect(await fs.readFile(foreignPath, "utf8")).toBe("# User authored\nDo not touch.\n");

    const refusedControl = await materializeProfilePersona(ws, "bad\x00text");
    expect(refusedControl.state).toBe("refused");

    const linkWs = await tmp("prof-persona-link-");
    const outsideFile = path.join(outside, "secret.md");
    await fs.writeFile(outsideFile, "secret", "utf8");
    await fs.symlink(outsideFile, path.join(linkWs, PROFILE_PERSONA_FILE));
    const refusedLink = await materializeProfilePersona(linkWs, "# Managed");
    expect(refusedLink.state).toBe("refused");
    expect(await fs.readFile(outsideFile, "utf8")).toBe("secret");
  });
});
